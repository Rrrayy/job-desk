/**
 * sources/moka.mjs —— Moka 招聘 SaaS（校招通道，多租户）。
 *
 * 一家公司 = tenants.json 里 moka 数组的一行 `{orgId, label, homeUrl}`。
 *
 * 三个坑：
 * 1. `mode` 只有 `social` / `campus`，**没有 intern**。传 `mode=intern` 直接 403。
 *    所以 Moka 只能覆盖校招，不能替代实习岗。
 * 2. 接口 31 个字段里没有 url，岗位级 URL 需要 siteId（无公开接口），
 *    拼出来的 `#/job/<uuid>` 是打不开的假链接 ⇒ 链接给公司校招主页。
 * 3. 校招池不清理陈旧岗：尾页还挂着 2024 年的实习岗、status 仍 open。
 *    必须按届别/更新时间过滤，否则「新增」天天虚高。
 */

import { httpJson } from './net.mjs';
import { TITLE_DENY, makeLead, mapLimit, staleReason, stripHtml, titleAllowed } from './common.mjs';
import tenantsFile from './tenants.json' with { type: 'json' };

export const id = 'moka';
export const label = 'Moka 校招（多租户）';
export const channel = '官网';

export const TENANTS = Array.isArray(tenantsFile?.moka) ? tenantsFile.moka : [];

const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/**
 * 解析一页（纯函数）。
 * @param {any} json
 * @param {{ orgId: string, label: string, homeUrl: string }} tenant
 * @param {Date} now
 */
export function parseList(json, tenant, now = new Date()) {
  const list = json?.jobs;
  if (!Array.isArray(list)) {
    throw new Error(`Moka 响应缺少 jobs（orgId=${tenant?.orgId}，拿到 ${json === null ? 'null' : typeof json}）`);
  }

  const leads = [];
  let stale = 0;
  let filtered = 0;
  for (const item of list) {
    const title = typeof item?.title === 'string' ? item.title : '';
    if (!title) continue;

    // 有些公司的岗位池很杂（吉利 2189 条里绝大多数是生产/质量岗）。
    // tenants.json 里标 `only: "tech"` 的，入库前按方向白名单过一遍。
    if (tenant?.only === 'tech' && (TITLE_DENY.test(title) || !titleAllowed(title))) {
      filtered += 1;
      continue;
    }

    if (staleReason({ title, updatedAt: item?.updatedAt || item?.openedAt }, now)) {
      stale += 1;
      continue;
    }

    const jobId = String(item?.id ?? '');
    if (!jobId) continue;

    const locs = Array.isArray(item?.locations) ? item.locations : [];
    const city = locs[0] && typeof locs[0].province === 'string' ? locs[0].province : '';
    const min = Number(item?.minSalary);
    const max = Number(item?.maxSalary);
    let salary = '';
    if (Number.isFinite(min) && min > 0) {
      salary = Number.isFinite(max) && max > min ? `${min}-${max}K/月` : `${min}K/月`;
    }

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: tenant.label,
        title,
        city,
        salary,
        url: tenant.homeUrl,
        channel,
        kind: 'campus',
        postedAt: item?.openedAt ?? null,
        // Moka 的 description 是整段 JD HTML —— 剥成纯文本存下来，供 match / score 用
        jd: stripHtml(item?.description),
      }),
    );
  }

  return { leads, cards: list.length, stale, filtered };
}

/** 并发上限：23 个租户串行要 8.8 秒（实测），并发 4 路后约 2.5 秒。 */
const CONCURRENCY = 4;

/** 拉一个租户的全部分页。 */
async function fetchTenant(tenant, { fetchImpl, now }) {
  const leads = [];
  let cards = 0;
  let stale = 0;
  let filtered = 0;
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url =
      `https://api.mokahr.com/api-platform/v1/jobs/${encodeURIComponent(tenant.orgId)}` +
      `?mode=campus&limit=${PAGE_SIZE}&offset=${offset}`;

    const { json } = await httpJson(url, {
      fetchImpl,
      headers: { Referer: `https://app.mokahr.com/campus_apply/${tenant.orgId}` },
    });

    const parsed = parseList(json, tenant, now);
    cards += parsed.cards;
    stale += parsed.stale;
    filtered += parsed.filtered ?? 0;
    leads.push(...parsed.leads);

    offset += PAGE_SIZE;
    const total = Number(json?.total);
    const returned = Array.isArray(json?.jobs) ? json.jobs.length : 0;
    if (!Number.isFinite(total) || offset >= total || returned < PAGE_SIZE) break;
  }

  return { leads, cards, stale, filtered };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const merged = new Map();
  let cards = 0;
  let stale = 0;
  let filtered = 0;
  const failed = [];

  const outcomes = await mapLimit(TENANTS, CONCURRENCY, async (tenant) => {
    try {
      return { tenant, result: await fetchTenant(tenant, { fetchImpl, now }) };
    } catch (error) {
      return { tenant, error: String(error?.message ?? error).slice(0, 40) };
    }
  });

  for (const outcome of outcomes) {
    if (outcome?.error) {
      // 单个租户挂掉不该让整个源失败，但要说出来是哪家
      failed.push(`${outcome.tenant.label}: ${outcome.error}`);
      continue;
    }
    cards += outcome.result.cards;
    stale += outcome.result.stale;
    filtered += outcome.result.filtered;
    for (const lead of outcome.result.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);
  }

  return {
    leads: [...merged.values()],
    cards,
    stale,
    filtered,
    warning: failed.length ? `${failed.length} 家租户拉取失败（${failed.slice(0, 2).join('；')}）` : null,
    // 部分子租户/公司失败：这一轮数据不完整，commitScan 会与旧数据合并而不是整体替换
    partial: failed.length > 0,
  };
}
