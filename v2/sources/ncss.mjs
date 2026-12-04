/**
 * sources/ncss.mjs —— 国家大学生就业服务平台（教育部主管）。
 *
 * 这是一个**公开无需鉴权**的接口，覆盖全国高校毕业生的校招与实习岗位，
 * 也是目前唯一能稳定拿到「央国企 / 机关事业单位」技术岗的渠道。
 *
 * 接口（2026-12-04 实测）：
 *   GET https://job.ncss.cn/student/jobs/jobslist/ajax/?<筛选>&offset=<页码从1>&limit=<≤20>
 *   返回 { flag, data: { list: [...] }, errors }
 *
 * 字段：jobName / recName / areaCodeName / lowMonthPay / highMonthPay / degreeName /
 *       publishDate / recruitType / recProperty（单位性质）/ jobId
 *
 * 两点限制，写在代码里而不是等人踩：
 * 1. `limit` 实际上限 20，传 100 也只回 20 条 —— 所以靠 offset 翻页。
 * 2. **详情与 JD 需要登录**（`/student/jobs/<id>/ajax/` 返回「无操作权限」），
 *    所以只收列表字段，JD 留空，链接给真实的详情页。
 */

import { httpJson } from './net.mjs';
import { TITLE_DENY, makeLead, staleReason, titleAllowed } from './common.mjs';

export const id = 'ncss';
export const label = '国家大学生就业服务平台';
export const channel = '国家大学生就业服务平台';

const BASE = 'https://job.ncss.cn/student/jobs/jobslist/ajax/';
const PAGE_SIZE = 20;

/** 按方向检索。平台没有「按技术方向」筛，只能关键词。 */
const KEYWORDS = ['后端', '算法', '测试', '嵌入式', 'C++', '数据', '运维', '前端', 'Java', '软件'];

/**
 * 两轮扫：
 * 1. **央国企/机关专扫** —— `property` 参数直接按单位性质筛（值就是中文本身，实测有效）。
 *    这是这个源的核心价值：国企技术岗在通用检索里只占 5%，专扫能到 100%。
 * 2. **通用扫** —— 不带 property，补充民营/外企岗位，1 页就够（池子不靠它撑）。
 */
const SWEEPS = [
  { property: '国有企业', pages: 3 },
  { property: '机关/事业单位/非营利机构', pages: 2 },
  { property: '', pages: 1 },
];

/** 并发上限：这是教育部的公共服务，别打太狠。 */
const CONCURRENCY = 3;

function buildQuery({ keyword, offset, property = '' }) {
  const params = new URLSearchParams({
    jobType: '',
    areaCode: '',
    jobName: keyword,
    monthPay: '',
    industrySectors: '',
    property,
    categoryCode: '',
    memberLevel: '',
    recruitType: '',
    keyUnits: '',
    degreeCode: '',
    sourcesName: '',
    sourcesType: '',
    offset: String(offset),
    limit: String(PAGE_SIZE),
  });
  return params.toString();
}

/** 把「低-高（单位：千元/月）」拼回一个能被人看懂的薪资串。0 表示未公开。 */
export function formatSalary(low, high) {
  const lo = Number(low) || 0;
  const hi = Number(high) || 0;
  if (!lo && !hi) return '';
  if (lo && hi && lo !== hi) return `${lo}-${hi}K/月`;
  const only = lo || hi;
  return `${only}K/月`;
}

/**
 * 解析一页结果（纯函数，便于用夹具测）。
 *
 * @param {any} payload 接口响应
 * @param {{ now?: Date }} opts
 */
export function parseList(payload, { now = new Date() } = {}) {
  const list = payload?.data?.list;
  if (!Array.isArray(list)) throw new Error('NCSS 响应里没有 data.list（接口结构变了？）');

  const leads = [];
  let stale = 0;
  let filtered = 0;

  for (const item of list) {
    const title = String(item?.jobName ?? '').trim();
    const company = String(item?.recName ?? '').trim();
    if (!title || !company) continue;

    // 与其它源同一套方向白名单：池子是为技术岗服务的
    if (TITLE_DENY.test(title) || !titleAllowed(title)) {
      filtered += 1;
      continue;
    }

    const jobId = String(item?.jobId ?? '').trim();
    if (!jobId) continue;

    // publishDate 是毫秒时间戳；没有就当没有时间信号
    const published = Number(item?.publishDate);
    const postedAt = Number.isFinite(published) && published > 0 ? new Date(published).toISOString() : null;
    if (staleReason({ title, updatedAt: postedAt ?? undefined }, now)) {
      stale += 1;
      continue;
    }

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company,
        title,
        city: String(item?.areaCodeName ?? ''),
        salary: formatSalary(item?.lowMonthPay, item?.highMonthPay),
        url: `https://job.ncss.cn/student/jobs/${encodeURIComponent(jobId)}/detail.html`,
        channel,
        // 平台不直接给「实习/校招」字段，标题里写了实习才算实习
        kind: /实习/.test(title) ? 'intern' : '',
        postedAt,
        // 单位性质是这一源最有价值的信息：国企 / 机关事业单位 / 民营
        owner: String(item?.recProperty ?? '').trim(),
      }),
    );
  }

  return { leads, cards: list.length, stale, filtered };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const jobs = [];
  for (const sweep of SWEEPS) {
    for (const keyword of KEYWORDS) {
      for (let page = 1; page <= sweep.pages; page += 1) jobs.push({ keyword, page, property: sweep.property });
    }
  }

  const merged = new Map();
  let cards = 0;
  let stale = 0;
  let filtered = 0;
  const failed = [];

  const outcomes = await mapLimit(jobs, CONCURRENCY, async ({ keyword, page, property }) => {
    try {
      const { json } = await httpJson(`${BASE}?${buildQuery({ keyword, offset: page, property })}`, {
        fetchImpl,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: 'https://job.ncss.cn/student/jobs/index.html',
        },
        timeoutMs: 20000,
      });
      return { keyword, page, property, parsed: parseList(json, { now }) };
    } catch (error) {
      return { keyword, page, property, error: String(error?.message ?? error).slice(0, 40) };
    }
  });

  for (const outcome of outcomes) {
    if (outcome?.error) {
      failed.push(`${outcome.keyword}#${outcome.page}: ${outcome.error}`);
      continue;
    }
    cards += outcome.parsed.cards;
    stale += outcome.parsed.stale;
    filtered += outcome.parsed.filtered;
    for (const lead of outcome.parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);
  }

  return {
    leads: [...merged.values()],
    cards,
    stale,
    filtered,
    // 部分关键词/分页失败时这一轮数据不完整，交给 commitScan 合并而不是整体替换
    partial: failed.length > 0,
    warning: failed.length ? `${failed.length} 个检索失败（${failed.slice(0, 2).join('；')}）` : null,
  };
}