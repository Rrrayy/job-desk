/**
 * sources/beisen.mjs —— 北森招聘 SaaS（校招通道，多租户）。
 *
 * 一家公司 = tenants.json 里 beisen 数组的一行 `{subdomain, portalId, homeUrl}`。
 * 加一家公司只改 JSON，不改解析器 —— 这是「各厂官网汇总」能扩的前提。
 *
 * 三个坑：
 * 1. 不传 DisplayFields 也能 200 / Count 正常，但 LocNames / CashText 全空。
 *    城市是可空字段，留空不猜。
 * 2. `PostDate` / `EndTime` 恒为 `0001-01-01` —— 这不是日期，是占位符。
 *    拿它当发布时间会把每一条都算成两千年前。
 * 3. 接口不给岗位级 URL（`/campus/position/<id>` 是 SPA 空壳，真 ID 与瞎编 ID 返回字节相同）。
 *    所以链接写公司校招主页 —— **宁给主页，不给假入口**。
 */

import { httpJson } from './net.mjs';
import { makeLead, staleReason } from './common.mjs';
import tenantsFile from './tenants.json' with { type: 'json' };

export const id = 'beisen';
export const label = '北森校招（多租户）';
export const channel = '官网';

export const TENANTS = Array.isArray(tenantsFile?.beisen) ? tenantsFile.beisen : [];

const PAGE_SIZE = 50;
const MAX_PAGES = 4;

/**
 * 解析一页（纯函数）。
 * @param {any} json
 * @param {{ subdomain: string, label: string, homeUrl: string }} tenant
 * @param {Date} now
 */
export function parseList(json, tenant, now = new Date()) {
  const list = json?.Data;
  if (!Array.isArray(list)) {
    throw new Error(`北森响应缺少 Data（tenant=${tenant?.subdomain}，拿到 ${json === null ? 'null' : typeof json}）`);
  }

  const leads = [];
  let stale = 0;
  for (const item of list) {
    const title = typeof item?.JobAdName === 'string' ? item.JobAdName : '';
    if (!title) continue;

    if (staleReason({ title, updatedAt: item?.ChangeDate }, now)) {
      stale += 1;
      continue;
    }

    // JobId 恒 0，只能用 JobAdId（稳定数字 ID）
    const jobId = Number(item?.JobAdId);
    if (!Number.isFinite(jobId) || jobId <= 0) continue;

    const locs = Array.isArray(item?.LocNames) ? item.LocNames : [];
    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: tenant.label,
        title,
        city: locs.length > 0 ? String(locs[0]) : '',
        salary: typeof item?.CashText === 'string' ? item.CashText : '',
        url: tenant.homeUrl,
        channel,
        kind: 'campus',
        postedAt: null, // PostDate 是占位符，真实发布时间拿不到
      }),
    );
  }

  return { leads, cards: list.length, stale };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const merged = new Map();
  let cards = 0;
  let stale = 0;

  for (const tenant of TENANTS) {
    const url = `https://${tenant.subdomain}.zhiye.com/api/Jobad/GetJobAdPageList`;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const { json } = await httpJson(url, {
        method: 'POST',
        fetchImpl,
        headers: { Referer: tenant.homeUrl },
        body: { PageIndex: page, PageSize: PAGE_SIZE, Category: ['2'], PortalId: tenant.portalId },
      });

      const parsed = parseList(json, tenant, now);
      cards += parsed.cards;
      stale += parsed.stale;
      for (const lead of parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);

      const total = Number(json?.Count);
      const returned = Array.isArray(json?.Data) ? json.Data.length : 0;
      if (!Number.isFinite(total) || (page + 1) * PAGE_SIZE >= total || returned < PAGE_SIZE) break;
    }
  }

  return { leads: [...merged.values()], cards, stale };
}
