/**
 * sources/xiaohongshu.mjs —— 小红书自建招聘站，校招 + 实习双通道。
 *
 * 契约（2026-12 实测）：POST `.../position/pageQueryPosition`，
 * body `{pageNum, pageSize, recruitType}` → `{statusCode:200, data:{total, totalPage, list}}`。
 *
 * 这个源比 SaaS 那两家强一档：**详情页是真的**。站点是 history 路由，
 * 路由表里实打实有 `position/:id`，`/campus/position/<id>` 与 `/intern/position/<id>` 都 200。
 * 北森那种是假绿——路径根本不在路由表里，真 id 和瞎编 id 返回字节相同。
 *
 * 三个坑：
 * 1. `recruitType` 是**通道**不是岗位属性：campus 533 / intern 291 / social 899；
 *    `top_intern` 这个接口不认（statusCode 999）。校招池里还会混着实习岗（站点自己的组织方式），
 *    所以两个通道都抓，按 positionId 去重。
 * 2. 没有薪资字段，`salary` 恒空是预期，不是解析坏了。
 * 3. `publishTime` 是纯日期（`2026-12-02`），原样透传，不补 `T00:00:00`。
 */

import { httpJson } from './net.mjs';
import { makeLead, staleReason } from './common.mjs';

export const id = 'xiaohongshu';
export const label = '小红书招聘（校招+实习）';
export const channel = '官网';

const LIST_URL = 'https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition';
const SITE_BASE = 'https://job.xiaohongshu.com';
const COMPANY = '小红书';
const PAGE_SIZE = 100;
const MAX_PAGES = 8;

/** 两个通道；`path` 同时用于详情页路由与 kind 兜底。 */
export const CHANNELS = [
  { recruitType: 'campus', label: '校招', path: 'campus' },
  { recruitType: 'intern', label: '实习', path: 'intern' },
];

function toKind(value) {
  if (value === 'campus' || value === 'intern') return value;
  return '';
}

function toPostedAt(value) {
  if (typeof value !== 'string') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : null;
}

/**
 * 解析一页（纯函数）。
 *
 * @param {any} json
 * @param {{ label: string, path: string, recruitType?: string }} channelInfo
 * @param {Date} now
 */
export function parseList(json, channelInfo, now = new Date()) {
  if (json?.statusCode !== 200 || !Array.isArray(json?.data?.list)) {
    throw new Error(`小红书响应(${channelInfo?.label ?? '?'})异常：statusCode=${json?.statusCode ?? '—'}，data.list 不是数组`);
  }

  const leads = [];
  let stale = 0;
  for (const item of json.data.list) {
    const title = typeof item?.positionName === 'string' ? item.positionName.trim() : '';
    if (!title) continue;

    if (staleReason({ title, updatedAt: item?.publishTime }, now)) {
      stale += 1;
      continue;
    }

    const jobId = item?.positionId === null || item?.positionId === undefined ? '' : String(item.positionId);
    if (!jobId) continue;

    // 单条自带 recruitType 优先；站点值（如 intern_recruit）不在契约里时，用本页请求的通道兜底
    const kind = toKind(item?.recruitType) || toKind(channelInfo?.recruitType) || toKind(channelInfo?.path);

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: COMPANY,
        title,
        city: typeof item?.workplace === 'string' ? item.workplace : '',
        salary: '',
        url: `${SITE_BASE}/${channelInfo.path}/position/${jobId}`,
        channel,
        kind,
        postedAt: toPostedAt(item?.publishTime),
      }),
    );
  }

  return { leads, cards: json.data.list.length, stale };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const merged = new Map();
  let cards = 0;
  let stale = 0;

  for (const ch of CHANNELS) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { json } = await httpJson(LIST_URL, {
        method: 'POST',
        fetchImpl,
        headers: { Referer: `${SITE_BASE}/campus` },
        body: { pageNum: page, pageSize: PAGE_SIZE, recruitType: ch.recruitType },
      });

      const parsed = parseList(json, ch, now);
      cards += parsed.cards;
      stale += parsed.stale;
      for (const lead of parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);

      const totalPage = Number(json?.data?.totalPage);
      const returned = Array.isArray(json?.data?.list) ? json.data.list.length : 0;
      if (!Number.isFinite(totalPage) || page >= totalPage || returned < PAGE_SIZE) break;
    }
  }

  return { leads: [...merged.values()], cards, stale };
}
