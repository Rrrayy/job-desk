/**
 * sources/ats/greenhouse.mjs —— Greenhouse 招聘板（一个 token = 一家公司）。
 *
 * 接口：`GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=false`
 * 免鉴权、无风控、返回全量岗位（实测 stripe 761 条）。
 *
 * 字段（2026-12-04 实测）：
 *   id / title / location.name / absolute_url / updated_at / first_published / company_name
 *
 * 不加 `content=true`：那会把每条岗位的完整 HTML JD 一起拉回来，一家公司就几十 MB。
 * 需要 JD 的场景由 `jobdesk jd <序号> <文件>` 手动补，或者以后单独做按需抓取。
 */

import { httpJson } from '../net.mjs';
import { TITLE_DENY, makeLead, titleAllowed } from '../common.mjs';
import { checkLocation } from './location.mjs';
import catalog from './companies.json' with { type: 'json' };

export const id = 'greenhouse';
export const label = 'Greenhouse 招聘板';
export const channel = '官网';

const BASE = 'https://boards-api.greenhouse.io/v1/boards';

/** 当前目录里注册的公司。 */
export const COMPANIES = Array.isArray(catalog?.greenhouse) ? catalog.greenhouse : [];

/**
 * 解析一家公司的响应（纯函数）。
 *
 * @param {any} payload
 * @param {{ token: string, label: string }} company
 * @param {{ now?: Date, allLocations?: boolean }} opts
 */
export function parseBoard(payload, company, { now = new Date(), allLocations = false } = {}) {
  const jobs = payload?.jobs;
  if (!Array.isArray(jobs)) throw new Error(`Greenhouse 响应里没有 jobs（${company?.token}）`);

  const leads = [];
  let filtered = 0;

  for (const job of jobs) {
    const title = typeof job?.title === 'string' ? job.title.trim() : '';
    if (!title) continue;

    // 这些 board 是全公司岗位：销售、市场、法务都在里面。
    // 对一个技术岗求职者，方向过滤比地点过滤更能决定这条数据有没有用。
    if (TITLE_DENY.test(title) || !titleAllowed(title)) {
      filtered += 1;
      continue;
    }

    const location = job?.location?.name ?? '';
    if (!allLocations) {
      const verdict = checkLocation(location);
      if (!verdict.allowed) {
        filtered += 1;
        continue;
      }
    }

    const jobId = job?.id;
    if (jobId === undefined || jobId === null) continue;

    // updated_at 是 ISO（带时区），first_published 是日期；有前者用前者
    const posted = job?.first_published ?? null;

    leads.push(
      makeLead({
        sourceId: id,
        jobId: String(jobId),
        company: company?.label ?? job?.company_name ?? company?.token ?? '',
        title,
        city: location,
        // Greenhouse 的 board 接口不给薪资
        salary: '',
        url: typeof job?.absolute_url === 'string' ? job.absolute_url : '',
        channel,
        // 这些是海外全职岗，判不出校招/实习就不猜
        kind: '',
        postedAt: typeof posted === 'string' ? posted : null,
      }),
    );
  }

  return { leads, cards: jobs.length, filtered, now };
}

/**
 * 并发上限。
 *
 * 20 家公司串行要 10 秒以上（实测 10.7s），而它们互不依赖。
 * 但也不能全放 —— 一次 20 个请求对别人的 board 接口不礼貌，也容易触发限流。
 */
const CONCURRENCY = 4;

/** 按并发上限跑一组任务，结果按原顺序返回。 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    const index = cursor;
    cursor += 1;
    if (index >= items.length) return;
    results[index] = await worker(items[index], index);
    await next();
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}

export async function fetchAll({ fetchImpl, now = new Date(), allLocations = false } = {}) {
  const merged = new Map();
  let cards = 0;
  let filtered = 0;
  const failed = [];

  const outcomes = await mapLimit(COMPANIES, CONCURRENCY, async (company) => {
    try {
      const { json } = await httpJson(`${BASE}/${encodeURIComponent(company.token)}/jobs?content=false`, {
        fetchImpl,
        headers: { Accept: 'application/json' },
      });
      return { company, parsed: parseBoard(json, company, { now, allLocations }) };
    } catch (error) {
      return { company, error: String(error?.message ?? error).slice(0, 40) };
    }
  });

  for (const outcome of outcomes) {
    if (outcome?.error) {
      failed.push(`${outcome.company.token}: ${outcome.error}`);
      continue;
    }
    cards += outcome.parsed.cards;
    filtered += outcome.parsed.filtered;
    for (const lead of outcome.parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);
  }

  return {
    leads: [...merged.values()],
    cards,
    stale: 0,
    filtered,
    // 个别公司挂掉不该让整个源失败；但要说出来是哪几家
    warning: failed.length ? `${failed.length} 家公司拉取失败（${failed.slice(0, 3).join('；')}${failed.length > 3 ? '…' : ''}）` : null,
    // 部分子租户/公司失败：这一轮数据不完整，commitScan 会与旧数据合并而不是整体替换
    partial: failed.length > 0,
  };
}