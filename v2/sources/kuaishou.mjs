/**
 * sources/kuaishou.mjs —— 快手校园招聘（校招 + 实习，同一个接口一次拉全）。
 *
 * 契约（2026-12 实测）：POST `.../open/positions/simple`，body `{pageNum, pageSize}`，
 * 返回 `{code:0, result:{total, list:[...]}}`。免登录、无 WAF。
 *
 * 与其它源的关键差别：**校招/实习共用接口**，靠 `positionNatureCode`
 * （`fulltime` / `intern`）区分，不用发两遍请求。
 *
 * 三个坑：
 * 1. 详情页是 SPA hash 路由，真 id 与瞎编 id 返回**字节完全相同**的空壳
 *    ⇒ 链接给校招主页，不给假详情页。
 * 2. `releaseTime` 是字符串不是时间戳；陈旧判定要用「更新时间三者取最近」，
 *    否则一个被重新上架的岗会因为首发时间老而被误杀。
 * 3. `description` / `positionDemand` 是完整 JD，绝不塞进岗位名。
 */

import { httpJson } from './net.mjs';
import { makeLead, staleReason, stripHtml } from './common.mjs';

export const id = 'kuaishou';
export const label = '快手招聘（校招+实习）';
export const channel = '官网';

const LIST_URL = 'https://campus.kuaishou.cn/recruit/campus/e/api/v1/open/positions/simple';
const HOME_URL = 'https://campus.kuaishou.cn/#/campus/jobs';
const COMPANY = '快手';
const PAGE_SIZE = 100;
const MAX_PAGES = 7;

/** `YYYY-MM-DD HH:mm:ss` / 10 位秒 / 13 位毫秒 → 毫秒。认不出返回 NaN。 */
export function toEpochMs(value) {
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

function toKind(nature) {
  if (nature === 'fulltime') return 'campus';
  if (nature === 'intern') return 'intern';
  return '';
}

/**
 * 陈旧判定：先用标题届别；读不出就用「更新时间三者里最新的那个」再按 270 天判。
 */
export function staleForKuaishou(item, now = new Date()) {
  const title = typeof item?.name === 'string' ? item.name : '';
  const byCohort = staleReason({ title }, now);
  if (byCohort) return byCohort;

  let newest = NaN;
  for (const candidate of [item?.updateTime, item?.releaseTime, item?.ifRecruitWebsiteHot]) {
    const at = toEpochMs(candidate);
    if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1) && (!Number.isFinite(newest) || at > newest)) newest = at;
  }
  if (Number.isFinite(newest) && (now.getTime() - newest) / 86400000 > 270) return 'STALE_AGE';
  return null;
}

/**
 * 解析一页（纯函数）。
 * @param {any} json
 * @param {Date} now
 */
export function parseList(json, now = new Date()) {
  if (json?.code !== 0 || !Array.isArray(json?.result?.list)) {
    throw new Error(`快手响应异常：code=${json?.code ?? '—'}，result.list 不是数组`);
  }

  const leads = [];
  let stale = 0;
  for (const item of json.result.list) {
    const title = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!title) continue;

    if (staleForKuaishou(item, now)) {
      stale += 1;
      continue;
    }

    const jobId = item?.id === null || item?.id === undefined ? '' : String(item.id);
    if (!jobId) continue;

    const locations = Array.isArray(item?.workLocationDicts) ? item.workLocationDicts : [];
    const city = locations
      .map((entry) => (typeof entry?.name === 'string' ? entry.name.trim() : ''))
      .filter(Boolean)
      .join('/');

    leads.push(
      makeLead({
        sourceId: id,
        jobId,
        company: COMPANY,
        title,
        city,
        salary: '',
        url: HOME_URL,
        channel,
        kind: toKind(item?.positionNatureCode),
        postedAt: null,
        // 快手接口直接给完整 JD —— 顺手存下来，用户不用再去页面复制粘贴
        jd: [stripHtml(item?.description), stripHtml(item?.positionDemand)].filter(Boolean).join('\n\n'),
      }),
    );
  }

  return { leads, cards: json.result.list.length, stale };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const merged = new Map();
  let cards = 0;
  let stale = 0;

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { json } = await httpJson(LIST_URL, {
      method: 'POST',
      fetchImpl,
      headers: { Referer: 'https://campus.kuaishou.cn/campus/jobs' },
      body: { pageNum: page, pageSize: PAGE_SIZE },
    });

    const parsed = parseList(json, now);
    cards += parsed.cards;
    stale += parsed.stale;
    for (const lead of parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);

    const total = Number(json?.result?.total);
    const returned = Array.isArray(json?.result?.list) ? json.result.list.length : 0;
    const pages = Number.isFinite(total) ? Math.ceil(total / PAGE_SIZE) : Number.POSITIVE_INFINITY;
    if (page >= pages || returned < PAGE_SIZE) break;
  }

  return { leads: [...merged.values()], cards, stale };
}
