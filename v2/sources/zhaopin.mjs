/**
 * sources/zhaopin.mjs —— 智联招聘（服务端渲染，无需登录）。
 *
 * 这是目前唯一一个**平台级**、且不登录就能抓的源。其它四家（BOSS / 猎聘 /
 * 前程无忧 / 牛客）都过不去，原因写在 docs/PLATFORMS.md 里，附实测证据。
 *
 * 抓取方式：搜索页 HTML 里内嵌了一段 `__INITIAL_STATE__={...}`（裸赋值，没有 window 前缀），
 * 职位数组在 `positionList`。不是公开 API，但也不是破解 —— 就是它自己渲染页面用的数据。
 *
 * 三个必须本地做的过滤（智联是社招为主，不筛的话会灌进一堆 5-10 年的岗）：
 * 1. 方向：只要后端 / 服务端 / C++ / 基础架构 / 中间件这类；
 * 2. 资历：工作年限出现 3-5 年及以上的一律丢（学生投不了）；
 * 3. 职级：标题含资深 / 高级 / 专家 / 经理的一律丢。
 *
 * 通道（校招 / 实习 / 社招）从标题判断，判不出就留空 —— 不猜。
 */

import { httpText } from './net.mjs';
import { TITLE_DENY, makeLead, titleAllowed, staleReason } from './common.mjs';

export const id = 'zhaopin';
export const label = '智联招聘';
export const channel = '智联';

const SEARCH = 'https://sou.zhaopin.com/';

/**
 * 搜索词。每个词 1 个请求。
 *
 * `实习` 与 `校招` 两条是刻意加的：智联主站以社招为主，但实习/校招岗确实在同一个站里，
 * 用这两个词能把它们捞出来（再用本地规则把资历不符的剔掉）。
 */
export const KEYWORDS = ['后端', '后端 实习', '后端 校招'];

/** 每个词取几页。实测每页 20 条，3 页足够看到大部分新增。 */
const MAX_PAGES = 2;

/** 学生投不了的工作年限表述。`经验不限` / `1-3年` / `在校/应届` 保留。 */
const TOO_SENIOR = /(3-5年|5-10年|10年以上|3年及以上|5年以上)/;

/** 学生投不了的学历要求。本科及以下、学历不限都保留。 */
const TOO_HIGH = /(硕士|研究生|博士|MBA)/;

/**
 * 从 HTML 里抠出 `__INITIAL_STATE__` 那段 JSON。
 *
 * 三个容易踩的点：
 * - 是裸赋值 `__INITIAL_STATE__=`，**没有 `window.` 前缀**（按 window 找会一个都找不到）；
 * - JSON 后面紧跟 `</script>`，可能带一个分号；
 * - 这页里还有别的 `<script>`，所以必须从赋值处往后找第一个 `</script>`，不能从头找。
 *
 * @param {string} html
 * @returns {object|null}
 */
export function extractState(html) {
  const text = String(html ?? '');
  const marker = text.indexOf('__INITIAL_STATE__=');
  if (marker < 0) return null;
  const from = text.indexOf('{', marker);
  if (from < 0) return null;
  const close = text.indexOf('</script>', from);
  if (close < 0) return null;

  try {
    return JSON.parse(text.slice(from, close).trim().replace(/;\s*$/, ''));
  } catch {
    return null;
  }
}

function toKind(title) {
  if (/实习|intern/i.test(title)) return 'intern';
  if (/校招|应届|20\d{2}\s*届|\d{2}\s*届/.test(title)) return 'campus';
  return '';
}

/**
 * 解析一页（纯函数，测试喂 fixtures/zhaopin-page.html）。
 *
 * @param {string} html
 * @param {Date} now
 */
export function parseList(html, now = new Date()) {
  const state = extractState(html);
  if (!state) throw new Error('智联页面里没有 __INITIAL_STATE__（页面结构变了？）');
  if (!Array.isArray(state.positionList)) throw new Error('智联 __INITIAL_STATE__ 里没有 positionList');

  const leads = [];
  let stale = 0;
  let filtered = 0;

  for (const item of state.positionList) {
    const title = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!title) continue;

    if (TITLE_DENY.test(title)) {
      filtered += 1;
      continue;
    }
    if (!titleAllowed(title)) {
      filtered += 1;
      continue;
    }
    if (TOO_SENIOR.test(String(item?.workingExp ?? ''))) {
      filtered += 1;
      continue;
    }
    // 学历：智联的 education 是「硕士」「本科」「学历不限」。本科生死在硕士岗上没有意义。
    if (TOO_HIGH.test(String(item?.education ?? ''))) {
      filtered += 1;
      continue;
    }
    if (staleReason({ title, updatedAt: item?.publishTime }, now)) {
      stale += 1;
      continue;
    }

    const jobId = item?.number ?? item?.jobId;
    if (!jobId) continue;
    const key = String(jobId);

    leads.push(
      makeLead({
        sourceId: id,
        jobId: key,
        company: typeof item?.companyName === 'string' ? item.companyName : '',
        title,
        city: typeof item?.workCity === 'string' ? item.workCity : '',
        // salary60 是站点给的展示串（`1-1.5万` / `4000-5000元`），原样保留不换算
        salary: typeof item?.salary60 === 'string' ? item.salary60 : '',
        url: typeof item?.positionURL === 'string' ? item.positionURL : '',
        channel,
        kind: toKind(title),
        postedAt: typeof item?.publishTime === 'string' ? item.publishTime.replace(' ', 'T') : null,
        // 智联的列表接口**直接给 JD 正文**（实测 jobDescription 有内容），顺手存下来，
        // 用户就不用去详情页复制粘贴了。jobSkillTags 也有，但 match 吃的是正文。
        jd: typeof item?.jobDescription === 'string' ? item.jobDescription : '',
      }),
    );
  }

  return { leads, cards: state.positionList.length, stale, filtered };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const merged = new Map();
  let cards = 0;
  let stale = 0;
  let filtered = 0;

  for (const keyword of KEYWORDS) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = `${SEARCH}?kw=${encodeURIComponent(keyword)}&p=${page}`;
      const { text } = await httpText(url, {
        fetchImpl,
        headers: { Referer: 'https://www.zhaopin.com/' },
      });

      const parsed = parseList(text, now);
      cards += parsed.cards;
      stale += parsed.stale;
      filtered += parsed.filtered;
      for (const lead of parsed.leads) if (!merged.has(lead.key)) merged.set(lead.key, lead);

      // 页数信号不可靠（hasMore 是客户端状态），用「本页不足 20 条」当终止条件
      if (parsed.cards < 20) break;
    }
  }

  return { leads: [...merged.values()], cards, stale, filtered };
}