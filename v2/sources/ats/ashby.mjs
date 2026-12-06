/**
 * sources/ats/ashby.mjs —— Ashby 招聘板（一个 token = 一家公司）。
 *
 * 接口：`GET https://api.ashbyhq.com/posting-api/job-board/{org}` 免鉴权。
 *
 * ⚠️ 响应很大：OpenAI 一家 885 条、**单次 14.6 MB**（每条都带 descriptionHtml）。
 * 所以这里只取需要的字段，且**不把 JD 塞进岗位**（否则 latest.json 会炸）。
 *
 * 字段（2026-12-04 实测）：
 *   id / title / location / isRemote / workplaceType / publishedAt / jobUrl /
 *   employmentType / department / descriptionPlain
 */

import { httpJson } from '../net.mjs';
import { TITLE_DENY, makeLead, titleAllowed } from '../common.mjs';
import { checkLocation } from './location.mjs';
import catalog from './companies.json' with { type: 'json' };

export const id = 'ashby';
export const label = 'Ashby 招聘板';
export const channel = '官网';

const BASE = 'https://api.ashbyhq.com/posting-api/job-board';

export const COMPANIES = Array.isArray(catalog?.ashby) ? catalog.ashby : [];

/**
 * `employmentType` → 我们的 kind。
 *
 * ⚠️ FullTime **不是** campus：那是「社招全职」。只有明确的 Intern 才算实习，
 * 其余一律留空 —— 把 885 条美国全职岗标成「校招」会让整个通道筛选失去意义。
 */
export function toKind(employmentType) {
  const text = String(employmentType ?? '').toLowerCase();
  if (text.includes('intern')) return 'intern';
  return '';
}

/**
 * 判断这条岗位的地点串。
 *
 * ⚠️ 不能信 `isRemote`：实测 OpenAI 的岗位里 `isRemote: true` 但 `workplaceType: "Hybrid"`，
 * 直接拼一个 "Remote " 前缀会把「旧金山混合办公」当成「不限地区远程」放进池子。
 * 只有 workplaceType 明确是 Remote，或地点本身写着 remote，才算远程。
 */
export function locationOf(job) {
  const location = String(job?.location ?? '').trim();
  const workplace = String(job?.workplaceType ?? '').toLowerCase();
  if (workplace === 'remote' && !/remote/i.test(location)) {
    return location ? `${location} (Remote)` : 'Remote';
  }
  return location;
}

/**
 * 解析一家公司的响应（纯函数）。
 *
 * @param {any} payload
 * @param {{ token: string, label: string }} company
 * @param {{ now?: Date, allLocations?: boolean }} opts
 */
export function parseBoard(payload, company, { now = new Date(), allLocations = false } = {}) {
  const jobs = payload?.jobs;
  if (!Array.isArray(jobs)) throw new Error(`Ashby 响应里没有 jobs（${company?.token}）`);

  const leads = [];
  let filtered = 0;

  for (const job of jobs) {
    const title = typeof job?.title === 'string' ? job.title.trim() : '';
    if (!title) continue;
    if (job?.isListed === false) continue;

    // 同 Greenhouse：这些 board 混着销售/市场/法务，先按方向筛一遍
    if (TITLE_DENY.test(title) || !titleAllowed(title)) {
      filtered += 1;
      continue;
    }

    // location 是给人看的串；remote 只在 workplaceType 明确时才算
    const location = locationOf(job);
    if (!allLocations) {
      const verdict = checkLocation(location);
      if (!verdict.allowed) {
        filtered += 1;
        continue;
      }
    }

    const jobId = job?.id;
    if (!jobId) continue;

    leads.push(
      makeLead({
        sourceId: id,
        jobId: String(jobId),
        company: company?.label ?? company?.token ?? '',
        title,
        city: location,
        salary: '',
        url: typeof job?.jobUrl === 'string' ? job.jobUrl : '',
        channel,
        kind: toKind(job?.employmentType),
        postedAt: typeof job?.publishedAt === 'string' ? job.publishedAt : null,
		jd:typeof job.descriptionPlain==='string'?job.descriptionPlain.trim().slice(0,12000):'', // 只保留入选岗位的纯文本，复用已下载的数据。
      }),
    );
  }

  return { leads, cards: jobs.length, filtered, now };
}

/** 并发上限。Ashby 单家响应最大 14MB，并发压到 3 免得把内存和对方接口都打爆。 */
const CONCURRENCY = 3;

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
      const { json } = await httpJson(`${BASE}/${encodeURIComponent(company.token)}`, {
        fetchImpl,
        headers: { Accept: 'application/json' },
        timeoutMs: 40000,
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
    warning: failed.length ? `${failed.length} 家公司拉取失败（${failed.slice(0, 3).join('；')}${failed.length > 3 ? '…' : ''}）` : null,
    // 部分子租户/公司失败：这一轮数据不完整，commitScan 会与旧数据合并而不是整体替换
    partial: failed.length > 0,
  };
}
