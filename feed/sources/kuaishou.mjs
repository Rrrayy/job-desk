/**
 * feed/sources/kuaishou.mjs —— 快手校园招聘（校招 + 实习，同接口一次拉全）。
 *
 * 2026-12-02 实测接口契约：
 * POST https://campus.kuaishou.cn/recruit/campus/e/api/v1/open/positions/simple
 * body `{"pageNum":1,"pageSize":100}`（pageNum 从 1 开始；空 body 会 code:-1，
 * 缺 pageNum/pageSize 会 code:40014）→ `{"code":0,"result":{"total":693,"list":[...]}}`。
 * 免登录、无 WAF、无 403；7 页拿完 693 条（校招 465 / 实习 228）。
 *
 * 与 B站源的关键差别：**校招/实习共用同一个接口**，靠 `positionNatureCode` 区分
 * `fulltime` / `intern`，不需要发两遍请求。解析时两种都保留，只做分通道计数。
 *
 * 详情页：快手是 SPA hash 路由，实测真 id 与瞎编 id 的候选 URL 返回**字节完全相同**的
 * 32924 字节空壳（MD5 80ab4b15…），且 `/campus/jobs`（非 hash）直接 404。
 * 按档 1.5 铁律「宁给主页，不给假入口」，链接列写 `https://campus.kuaishou.cn/#/campus/jobs`。
 *
 * 其它坑：
 * - `description` / `positionDemand` 是完整 JD，档 1 不落库，绝不塞进岗位名；
 * - `releaseTime` 实测是字符串（不是 epoch ms），`updateTime` / `ifRecruitWebsiteHot` 才是
 *   epoch ms；陈旧岗时间兜底优先用 `updateTime`，字符串时间也能解析；
 * - `workLocationDicts` 是 `{name, code}` 数组（1–5 项），多城市用 `/` 连接，取不到留空。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';

/** 源 id：注册表键 + seen.json 的 key 前缀。 */
export const id = 'kuaishou';
export const label = '快手招聘（校招+实习）';

/** 岗位 hosted 在快手自己的校招站上 ⇒ `官网`。 */
export const channel = '官网';

/** 每小时一轮：R7 门禁要求 ≥1；岗位池按天变化，1 h 足够。 */
export const intervalHours = 1;

/** 只有 POST 接口（查询岗位，无服务端写入）；GET 不走这个源。 */
export const endpoints = [];

/**
 * 唯一的非 GET 端点：查询公开校园岗位列表。
 * R6 门禁靠正则认字面量，所以数组内部不能出现 `[]`，否则会被提前截断误判。
 */
export const readOnlyEndpoints = [
  {
    method: 'POST',
    url: 'https://campus.kuaishou.cn/recruit/campus/e/api/v1/open/positions/simple',
    readOnly: true,
    reason: '查询快手公开的校园招聘岗位列表；免登录、无写入，同 body 连发两次返回同一批岗位（实测）',
  },
];

export const keywords = [
  { q: 'schoolr', expectIntern: false },
  { q: 'intern', expectIntern: true },
];

/** 情报源口径：B站/Kuaishou 都没有结构化 jobType 字段，不按岗位方向筛标题。 */
export const filters = {
  jobTypeAllow: null,
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|VP)/,
  titleAllow: null,
};

export const expect = { minRows: 3, minCompleteness: MIN_COMPLETENESS };

export const statusNote = '情报源：链接为快手校招主页（SPA hash 路由，真 id 与瞎编 id 返回字节相同，不给假详情页）';

const LIST_URL = 'https://campus.kuaishou.cn/recruit/campus/e/api/v1/open/positions/simple';
const HOME_URL = 'https://campus.kuaishou.cn/#/campus/jobs';
const COMPANY = '快手';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** 693 条实测 7 页；上限 7 页时最坏 7 次请求，远低于 MAX_REQUESTS_PER_SOURCE=20。 */
const PAGE_SIZE = 100;
const MAX_PAGES = 7;

/**
 * 把 epoch ms（或纯数字字符串）与 `YYYY-MM-DD HH:mm:ss` 统一成毫秒时刻。
 * 0 / 极小值代表「没有真实时间」，交给 isStale 里的 2000 年下界挡掉。
 * @param {unknown} value
 * @returns {number}
 */
function toEpochMs(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    if (value > 1e12) return value;
    return value > 1e9 ? value * 1000 : NaN;
  }
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  if (/^\d{10,13}$/.test(text)) return toEpochMs(Number(text));
  return Date.parse(text.replace(' ', 'T'));
}

/**
 * epoch ms → UTC ISO（无歧义所以带 Z；Moka 同款）。
 * @param {unknown} value
 * @returns {string|null}
 */
function toPostedAt(value) {
  const ms = toEpochMs(value);
  return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) ? new Date(ms).toISOString() : null;
}

/**
 * 陈旧岗判定（ARCH §6 硬规则，与 Moka/北森/B站同款）。
 * ① 标题届别 N < 当前校招季年份（now 年份 + 1）⇒ STALE_COHORT；
 * ② 无届别 ⇒ `updateTime`（epoch ms，退化到 `releaseTime` / `ifRecruitWebsiteHot`）超 270 天 ⇒ STALE_AGE。
 * lookbehind 防止把 `2027届` 读成 `27届`；2000 年前的占位值当无信号。
 *
 * @param {object} row 快手原始岗位行
 * @param {Date} [now]
 * @returns {'STALE_COHORT'|'STALE_AGE'|null}
 */
export function isStale(row, now = new Date()) {
  const title = typeof row?.name === 'string' ? row.name : '';
  const cohortYear = now.getFullYear() + 1;
  const full = title.match(/(20\d{2})届/);
  const short = title.match(/(?<!\d)(\d{2})届/);
  const num = full ? Number(full[1]) : short ? 2000 + Number(short[1]) : null;
  if (num !== null && Number.isFinite(num) && num < cohortYear) return 'STALE_COHORT';

  // 三个时间信号取**最近**的一个：岗位后来被更新过就说明还在招，不能因为首发时间老就误杀。
  const candidates = [row?.updateTime, row?.releaseTime, row?.ifRecruitWebsiteHot];
  let newest = NaN;
  for (const candidate of candidates) {
    const at = toEpochMs(candidate);
    if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1) && (!Number.isFinite(newest) || at > newest)) {
      newest = at;
    }
  }
  if (Number.isFinite(newest)) {
    const ageDays = (now.getTime() - newest) / 86400000;
    if (ageDays > 270) return 'STALE_AGE';
  }
  return null;
}

/**
 * `positionNatureCode` → 契约里的 kind。只认这两个字面量，其余归 `''` 不猜。
 * @param {unknown} nature
 * @returns {'campus'|'intern'|''}
 */
function toKind(nature) {
  if (nature === 'fulltime') return 'campus';
  if (nature === 'intern') return 'intern';
  return '';
}

/**
 * 一条接口行 → 统一原始行。岗位名只 trim，JD 不进 CSV，链接给主页。
 * @param {object} item
 * @param {Date} now
 * @returns {object|null} null = 陈旧岗，已剔除
 */
function toRow(item, now) {
  if (isStale(item, now)) return null;
  const rawId = item?.id;
  const jobId = rawId === null || rawId === undefined ? '' : String(rawId);
  const name = typeof item?.name === 'string' ? item.name.trim() : '';
  const locations = Array.isArray(item?.workLocationDicts) ? item.workLocationDicts : [];
  const city = locations
    .map((entry) => (typeof entry?.name === 'string' ? entry.name.trim() : ''))
    .filter(Boolean)
    .join('/');
  return {
    jobId,
    company: COMPANY,
    jobTitle: name,
    city,
    salary: '',
    url: HOME_URL,
    jobType: null,
    kind: toKind(item?.positionNatureCode),
    postedAt: toPostedAt(item?.updateTime),
  };
}

/**
 * 解析一批接口响应（纯函数，测试喂 fixture）。
 * @param {any} json
 * @param {string} [pageLabel] 仅用于报错定位
 * @param {Date} [now]
 * @returns {{ cards: number, rows: Array<object>, stale: number, sourceId: string,
 *   channels: { campus: number, intern: number, other: number } }}
 */
export function parseList(json, pageLabel = 'page=1', now = new Date()) {
  if (json?.code !== 0 || !Array.isArray(json?.result?.list)) {
    throw new Error(
      `快手响应(${pageLabel})异常：code=${json?.code ?? '—'}，result.list 不是数组（拿到的是 ${
        json?.result === null ? 'null' : typeof json?.result
      }）`,
    );
  }
  let stale = 0;
  const rows = [];
  const channels = { campus: 0, intern: 0, other: 0 };
  for (const item of json.result.list) {
    const kind = toKind(item?.positionNatureCode);
    if (kind === 'campus') channels.campus += 1;
    else if (kind === 'intern') channels.intern += 1;
    else channels.other += 1;
    const row = toRow(item, now);
    if (row === null) stale += 1;
    else if (row.jobId) rows.push(row);
  }
  return { cards: rows.length + stale, rows, stale, sourceId: id, channels };
}

/**
 * 抓一轮：pageNum 从 1 开始，按 response.total 翻页，按 jobId 去重。
 * @param {{ verbose?: boolean }} [ctx]
 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const now = new Date();
  const merged = new Map();
  let stale = 0;
  const channels = { campus: 0, intern: 0, other: 0 };

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await requestJson(LIST_URL, {
      method: 'POST',
      sourceId: id,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/plain, */*',
        referer: 'https://campus.kuaishou.cn/campus/jobs',
        'user-agent': USER_AGENT,
      },
      body: { pageNum: page, pageSize: PAGE_SIZE },
    });
    const json = result.json ?? {};
    if (json.code !== 0 || !Array.isArray(json?.result?.list)) {
      throw new Error(
        `快手响应(page=${page})异常：code=${json.code ?? '—'} status=${result.status}，body=${JSON.stringify(json).slice(0, 200)}`,
      );
    }
    const parsed = parseList(json, `page=${page}`, now);
    stale += parsed.stale;
    channels.campus += parsed.channels.campus;
    channels.intern += parsed.channels.intern;
    channels.other += parsed.channels.other;
    for (const row of parsed.rows) if (!merged.has(row.jobId)) merged.set(row.jobId, row);

    if (verbose) {
      console.log(
        `[kuaishou] page=${page} → ${result.status} rows=${json.result.list.length} total=${json.result.total ?? '?'} ${result.elapsedMs}ms`,
      );
    }
    const total = Number(json.result.total);
    const pages = Number.isFinite(total) ? Math.ceil(total / PAGE_SIZE) : Infinity;
    if (page >= pages || json.result.list.length < PAGE_SIZE) break;
  }

  const rows = [...merged.values()];
  if (verbose) console.log(`[kuaishou] 通道分布：校招=${channels.campus} 实习=${channels.intern} 其它=${channels.other}`);
  if (stale > 0) console.log(`[kuaishou] STALE_* 剔除 ${stale} 条陈旧岗（届别已过 / 更新超 270 天）`);
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
