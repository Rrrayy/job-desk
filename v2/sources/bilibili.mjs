/**
 * sources/bilibili.mjs —— B站招聘（校招 + 实习）。
 *
 * 这个源比另外几个麻烦，因为它有三道前置：
 * 1. 先 GET `/api/auth/v1/csrf/token` 拿 token，后续列表请求要带 `x-csrf`；
 * 2. 要自造一个 `lunar-id` 头（接口只要非空，不校验真伪，也不需要浏览器指纹）；
 * 3. 要带 `x-appkey` / `x-usertype` / `x-channel` 三件套。
 *
 * 通道用 `workTypeList`：`3` = 校招，`0` = 实习（站点 banner `?type=3` / `?type=0` 实证）。
 * 接口行自带的 `recruitType` 是数字（1），不在我们的枚举里，所以 kind 只认**请求通道**。
 *
 * 详情页是真的：`/campus/positions/<id>` 实测可打开，这点比 SaaS 情报源强一档。
 */

import { httpJson } from './net.mjs';
import { makeLead, staleReason } from './common.mjs';

export const id = 'bilibili';
export const label = 'B站招聘（校招+实习）';
export const channel = '官网';

const CSRF_URL = 'https://jobs.bilibili.com/api/auth/v1/csrf/token';
const LIST_URL = 'https://jobs.bilibili.com/api/campus/position/positionList';
const REFERER = 'https://jobs.bilibili.com/campus/positions';
const COMPANY = '哔哩哔哩';
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/** `workTypeList` 的代码值 → 我们的 kind。 */
export const CHANNELS = [
  { workType: '3', label: '校招', kind: 'campus' },
  { workType: '0', label: '实习', kind: 'intern' },
];

function makeLunarId() {
  return `lunar-${Date.now()}-${Math.floor(Math.random() * 1e13)}`;
}

/** `2026-11-09 10:49:06` → `2026-11-09T10:49:06`（本地时间，不带 Z）。 */
export function toPostedAt(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(value.trim());
  return match ? `${match[1]}T${match[2]}` : null;
}

/**
 * 解析一页（纯函数）。
 * @param {any} json
 * @param {{ label?: string, kind?: string }} channelInfo
 * @param {Date} now
 */
export function parseList(json, channelInfo = {}, now = new Date()) {
  if (json?.code !== 0 || !Array.isArray(json?.data?.list)) {
    throw new Error(`B站响应(${channelInfo?.label ?? '?'})异常：code=${json?.code ?? '—'}，data.list 不是数组`);
  }

  const kind = channelInfo?.kind === 'intern' || channelInfo?.kind === 'campus' ? channelInfo.kind : '';
  const leads = [];
  let stale = 0;

  for (const item of json.data.list) {
    const title = typeof item?.positionName === 'string' ? item.positionName.trim() : '';
    if (!title) continue;

    if (staleReason({ title, updatedAt: item?.pushTime }, now)) {
      stale += 1;
      continue;
    }

    const jobId = item?.id === null || item?.id === undefined ? '' : String(item.id);
    if (!jobId) continue;

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: COMPANY,
        title,
        city: typeof item?.workLocation === 'string' ? item.workLocation : '',
        salary: '',
        url: `${REFERER}/${jobId}`,
        channel,
        kind,
        postedAt: toPostedAt(item?.pushTime),
      }),
    );
  }

  return { leads, cards: json.data.list.length, stale };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const lunarId = makeLunarId();
  const baseHeaders = {
    Referer: REFERER,
    'x-appkey': 'ops.ehr-api.auth',
    'x-usertype': '2',
    'lunar-id': lunarId,
  };

  const { json: csrfJson } = await httpJson(CSRF_URL, { fetchImpl, headers: baseHeaders });
  if (csrfJson?.code !== 0 || typeof csrfJson?.data !== 'string' || !csrfJson.data) {
    throw new Error(`B站 csrf 响应异常：code=${csrfJson?.code ?? '—'}`);
  }
  const csrfToken = csrfJson.data;

  const merged = new Map();
  let cards = 0;
  let stale = 0;

  for (const ch of CHANNELS) {
    const headers = { ...baseHeaders, 'x-channel': 'campus', 'x-csrf': csrfToken };
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { json } = await httpJson(LIST_URL, {
        method: 'POST',
        fetchImpl,
        headers,
        body: {
          pageSize: PAGE_SIZE,
          pageNum: page,
          positionName: '',
          postCode: [],
          postCodeList: [],
          workLocationList: [],
          workTypeList: [ch.workType],
          positionTypeList: ['3'],
          deptCodeList: [],
          recruitType: null,
          practiceTypes: [],
          onlyHotRecruit: 0,
        },
      });

      const parsed = parseList(json, ch, now);
      cards += parsed.cards;
      stale += parsed.stale;
      for (const lead of parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);

      const pages = Number(json?.data?.pages);
      const returned = Array.isArray(json?.data?.list) ? json.data.list.length : 0;
      if (!Number.isFinite(pages) || page >= pages || returned < PAGE_SIZE) break;
    }
  }

  return { leads: [...merged.values()], cards, stale };
}
