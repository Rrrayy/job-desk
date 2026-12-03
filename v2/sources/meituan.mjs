/**
 * sources/meituan.mjs —— 美团招聘官网（公开 JSON 接口，免登录）。
 *
 * 踩过的三个坑，原样继承（都是实测出来的，不是推测）：
 *
 * 1. body 必须是复数 `keywords` + 嵌套 `page`。写成 `keyword` / 顶层 `pageNo`
 *    会被服务端**静默忽略**，返回全站最新 20 条（含产品经理、社招）。
 * 2. `jobType` 不能塞进请求体 —— 塞了返回 200 但 `data.list = []`。实习过滤只能在本地做。
 * 3. 没有可靠的分页信号（排序不是纯发布时间倒序），所以只取第 1 页。
 *    想做全量就得按关键词切片，而不是翻页。
 */

import { httpJson } from './net.mjs';
import { TITLE_ALLOW, TITLE_DENY, makeLead } from './common.mjs';

export const id = 'meituan';
export const label = '美团招聘官网';
export const channel = '官网';

const ENDPOINT = 'https://zhaopin.meituan.com/api/official/job/getJobList';
const DETAIL = 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=';
const COMPANY = '美团';
const PAGE_SIZE = 20;

/** 每个关键词 = 1 个请求。'后端实习' 实测 20/20 都是实习；'后端' 混社招，靠 jobType 本地滤。 */
export const KEYWORDS = [
  { q: '后端实习', expectIntern: true },
  { q: '后端', expectIntern: false },
];

/**
 * 解析列表响应（纯函数，测试喂 fixtures/meituan-list.json）。
 * 结构不对就抛 —— 返回空数组会让上层误判成「今天没有新岗位」。
 * @param {any} json
 */
export function parseList(json) {
  const list = json?.data?.list;
  if (!Array.isArray(list)) {
    throw new Error(`美团响应缺少 data.list（拿到 ${json === null ? 'null' : typeof json}）`);
  }

  const leads = [];
  for (const item of list) {
    // jobType: 2 = 实习，1/3 = 社招。只做实习，所以别的直接丢。
    if (Number(item?.jobType) !== 2) continue;

    const title = typeof item?.name === 'string' ? item.name : '';
    if (!title) continue;
    if (TITLE_DENY.test(title)) continue;
    if (!TITLE_ALLOW.test(title)) continue;

    const jobId = item?.jobUnionId === null || item?.jobUnionId === undefined ? '' : String(item.jobUnionId);
    if (!jobId) continue;

    const cities = Array.isArray(item?.cityList) ? item.cityList : [];
    const city = cities[0] && typeof cities[0].name === 'string' ? cities[0].name : '';
    const refreshed = Number(item?.refreshTime);

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: COMPANY,
        title,
        city,
        // 这个接口没有薪资字段 —— 恒空是预期，不是解析坏了
        salary: '',
        url: `${DETAIL}${encodeURIComponent(jobId)}`,
        channel,
        kind: 'intern',
        postedAt: Number.isFinite(refreshed) && refreshed > 0 ? new Date(refreshed).toISOString() : null,
      }),
    );
  }
  return leads;
}

/** 抓一轮：关键词逐个请求，合并去重。 */
export async function fetchAll({ fetchImpl } = {}) {
  const merged = new Map();
  let cards = 0;

  for (const keyword of KEYWORDS) {
    const { json } = await httpJson(ENDPOINT, {
      method: 'POST',
      fetchImpl,
      headers: { Referer: 'https://zhaopin.meituan.com/web/position', Origin: 'https://zhaopin.meituan.com' },
      body: { page: { pageNo: 1, pageSize: PAGE_SIZE }, keywords: keyword.q },
    });
    const list = json?.data?.list;
    cards += Array.isArray(list) ? list.length : 0;
    for (const lead of parseList(json)) if (!merged.has(lead.key)) merged.set(lead.key, lead);
  }

  return { leads: [...merged.values()], cards };
}
