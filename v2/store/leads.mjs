/**
 * store/leads.mjs —— 岗位池的落盘层。
 *
 * 两个文件，两个语义，不混：
 *   leads/latest.json —— 此刻在招什么（全量覆盖，过期岗自然消失）
 *   leads/seen.json   —— 我第一次见到它是什么时候（只增不减，用来算「新增」）
 *
 * 岗位池**不进事件流**：那是「我看到的」，不是「我做的」。
 * 每天几千条机器数据混进投递事件里，这条时间线就没人看得懂了。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { cohortYear, dedupeLeads } from '../sources/common.mjs';
import { classifyDirection } from '../core/direction.mjs';
import { NORM_VERSION, normalizeCity, normalizeSalary, monthlyPay } from '../core/normalize.mjs';
import { appendHealth } from './health.mjs';
import { trackLifecycle } from './lifecycle.mjs';

const DIR = 'leads';

function paths(dataDir) {
  const dir = join(dataDir, DIR);
  return { dir, latest: join(dir, 'latest.json'), seen: join(dir, 'seen.json') };
}

function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    // 容忍 BOM：用户在记事本里手改过的文件几乎都带 BOM
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function readLeads(dataDir) {
  const { latest } = paths(dataDir);
  const payload = readJson(latest, null);
  if (!payload || !Array.isArray(payload.leads)) {
    return { generatedAt: null, sources: [], leads: [] };
  }
  return payload;
}

export function readSeen(dataDir) {
  const { seen } = paths(dataDir);
  const value = readJson(seen, null);
  return value && typeof value === 'object' ? value : {};
}

/**
 * 岗位池的**唯一排序**：新增优先，其次按首次发现时间倒序。
 * CLI 的「序号」和「打分」必须共用这一个排序，否则 `jobs` 里看到第 3 条、
 * `score 3` 打的却是另一条 —— 这种错不会报错，只会让人以为自己点错了。
 */
export function sortLeads(leads) {
  return leads
    .slice()
    .sort((a, b) => {
      if (a.isNew !== b.isNew) return a.isNew ? -1 : 1;
      return a.firstSeenAt < b.firstSeenAt ? 1 : -1;
    });
}

/**
 * 补齐归一化字段。
 *
 * 老数据（这次改动之前抓的）没有 `cities` / `pay`，而 CLI 与网页都开始依赖它们了。
 * 与其写一个迁移脚本，不如在**每次落盘时补齐** —— 扫描一次就自动升级，不需要用户操作。
 */
function withNormalized(lead, jdMap = {}) {
  if (lead.normV === NORM_VERSION && Array.isArray(lead.cities) && lead.pay !== undefined && lead.direction) return lead;
  const place = normalizeCity(lead.city);
  const pay = normalizeSalary(lead.salary);
  return {
    ...lead,
    cities: place.cities,
    provinces: place.provinces,
    pay,
    payMonthly: monthlyPay(pay),
    cohort: lead.cohort ?? cohortYear(lead.title),
    owner: String(lead.owner ?? ''),
    // 方向优先用标题，判不出再用 JD —— JD 存在另外一个文件里，所以要从 map 取
    direction: classifyDirection(lead.title, lead.jd || jdMap[lead.key] || '').key,
    normV: NORM_VERSION,
  };
}

/**
 * 保存一条岗位的 JD 正文。
 *
 * 单独暴露出来的理由：`match` / `score` / `resume` 都接受「临时传一段 JD」。
 * 如果传完就丢，用户为了接着用 resume 得再贴一遍。传过就留下，下次直接用。
 *
 * @param {string} dataDir
 * @param {string} key 岗位 key
 * @param {string} text JD 正文
 * @returns {boolean} 是否真的写了
 */
export function saveJd(dataDir, key, text) {
  const body = String(text ?? '').trim();
  if (!key || !body) return false;
	const file=join(dataDir,DIR,'jd-manual.json'); // 手工资料优先，后续扫描不会覆盖。
	const map=existsSync(file)?JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')):{}; // 写入时保护已有资料。
	if(!map||typeof map!=='object'||Array.isArray(map)) throw new Error('本地职位描述文件无法读取'); // 不用空数据覆盖坏文件。
	const stored=body.slice(0,20000); // 与现有整条正文的容量一致。
	if(Object.hasOwn(map,key)&&map[key]===stored) return false; // 重复提交不会产生新写入。
	const temporary=file+'.'+randomUUID()+'.tmp'; // 在同一目录安全替换。
	try{
		writeJson(temporary,{...map,[key]:stored}); // 写完整的手工正文映射。
		renameSync(temporary,file); // 一次落盘，避免读到半个文件。
	}finally{rmSync(temporary,{force:true});} // 清除失败时的暂存文件。
  return true;
}

export function readManualJd(dataDir){
	return readJson(join(dataDir,DIR,'jd-manual.json'),{})??{}; // 旧安装没有手工文件时仍可读取扫描正文。
}

export function readJdMap(dataDir){
	return {...readJson(join(dataDir,DIR,'jd.json'),{}),...readManualJd(dataDir)}; // 网页、CLI 和 MCP 同时采用手工正文。
}

/** 读一条岗位已保存的 JD。 */
export function readJd(dataDir, key) {
	return String(readJdMap(dataDir)[key]??''); // 保留原有单条读取入口。
}

/**
 * 把一轮扫描结果落盘，并标出「这一轮新出现的」。
 *
 * @param {string} dataDir
 * @param {Array<object>} rawLeads
 * @param {{ now?: string, report?: Array<object> }} opts
 * @returns {{ total: number, added: number, dropped: number, generatedAt: string }}
 */
export function commitScan(dataDir, rawLeads, { now = new Date().toISOString(), report = [] } = {}) {
  const { latest, seen: seenFile } = paths(dataDir);

  // 只把「本轮确实成功抓完」的源从旧池中替换。
  // 两个致命边界要分开：
  // 1. `--only typo` → targets/report 为空：这是无效扫描，不能当全量成功清空池子。
  // 2. 某源 `ok:false` → 保留这个源的旧岗位；站点临时故障不能让岗位消失。
  const successfulIds = new Set(report.filter((item) => item.ok === true && item.id).map((item) => item.id));
  // 部分失败（有子租户/公司没拉到）的源：这一轮数据不完整，不能整体替换。
  const partialIds = new Set(report.filter((item) => item.ok === true && item.partial === true && item.id).map((item) => item.id));
  const previous = readLeads(dataDir).leads ?? [];
  const roundKeys = new Set(rawLeads.map((lead) => lead?.key).filter(Boolean));
  // 失败源、没扫到的源都保留历史；成功但只成功了一部分的源，保留那些这一轮没出现的旧岗位。
  const kept = previous.filter((lead) => {
    if (!successfulIds.has(lead.sourceId)) return true;
    if (partialIds.has(lead.sourceId) && !roundKeys.has(lead.key)) return true;
    return false;
  });

  // 所有源失败时只记录诊断，岗位池及下线状态原样保留。
  if (report.length > 0 && successfulIds.size === 0) {
		appendHealth(dataDir,report,{at:now,scanned:0,added:0}); // 失败结果在刷新后仍可查阅。
		const error=new Error('本轮没有任何成功的数据源，已保留现有岗位。'); // 继续让 CLI 和 MCP 识别失败。
		error.code='SCAN_ALL_FAILED'; // 网页读取持久化报告展示原因。
		throw error;
  }

  // 这一轮自己的去重结果要先算出来：rawLeads 里有跨源重复（同一岗位在多个平台发布），
  // 「本轮抓到 N 条」如果说的是去重前的数，就会出现「本轮 2095、池子 1995」这种自相矛盾。
  const roundLeads = dedupeLeads(rawLeads);

  // JD 单独存一份：有的源（快手、Moka）接口直接给正文，别的源不给。
  // 混在 latest.json 里会让那份文件从几百 KB 涨到几 MB，而且每次全量重写。
  // 先读出来：归一化时要用它补「标题判不出方向」的岗位。
  const jdFile = join(dataDir, 'leads', 'jd.json');
  const jdMap = readJson(jdFile, {});

	const effective_jd={...jdMap,...readManualJd(dataDir)}; // 方向识别也可使用手工资料。
	const leads=dedupeLeads([...kept,...roundLeads]).map((lead)=>withNormalized(lead,effective_jd)); // 沿用扫描归类流程。

  const seen = readSeen(dataDir);

  let jdAdded = 0;
  for (const lead of leads) {
    const body = String(lead.jd ?? '').trim();
    delete lead.jd;
    if (body && !(jdMap[lead.key]?.length >= body.length)) {
      jdMap[lead.key] = body.slice(0, 20000);
      jdAdded += 1;
    }
  }
  if (jdAdded) writeJson(jdFile, jdMap);

  let added = 0;
  for (const lead of leads) {
    if (!seen[lead.key]) {
      seen[lead.key] = now;
      added += 1;
    }
    lead.firstSeenAt = seen[lead.key];
    lead.isNew = seen[lead.key] === now;
  }

  // seen 只增不减，但也要防止无限膨胀：超过 20 万条时按时间砍掉最老的一半
  const entries = Object.entries(seen);
  let trimmed = seen;
  if (entries.length > 200000) {
    entries.sort((a, b) => (a[1] < b[1] ? -1 : 1));
    trimmed = Object.fromEntries(entries.slice(Math.floor(entries.length / 2)));
  }

  writeJson(latest, { generatedAt: now, sources: report, total: leads.length, leads });
  writeJson(seenFile, trimmed);

  // 健康历史在这里记，而不是让三个调用方（CLI / 服务端 / MCP）各自记得记一次。
  // 「每轮扫描都要留痕」这件事，最可靠的实现是放进「每轮扫描都必然经过的那个函数」。
  appendHealth(dataDir,report,{at:now,scanned:roundLeads.length,added}); // 记录与页面一致的本轮总数。

  // 生命周期：记「第一次/最后一次见到」，用来算下线与久挂
  const lifecycle = trackLifecycle(dataDir, leads, { now, scannedSourceIds: [...successfulIds] });

  return {
    // 本轮收到的原始条数（去重前）
    received: rawLeads.length,
    // 本轮去重后的条数（只含本次扫的源）
    scanned: roundLeads.length,
    // 合并之后池子的总条数
    total: leads.length,
    added,
    generatedAt: now,
    jd: jdAdded,
    // 本轮之后新下线 / 新出现
    gone: lifecycle.gone.length,
    lifecycleCreated: lifecycle.created,
  };
}
