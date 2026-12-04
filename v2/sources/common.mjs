/**
 * sources/common.mjs —— 三个源共用的判定与归一。纯函数。
 *
 * 校招池里混着已经毕业的届别，这是中文校招站的通病：
 * 2026 年 11 月打开任何一家校招页，都能看到 2026 届、2025 届甚至 2024 届的岗位。
 * 不过滤的话「新增岗位」天天虚高。
 */

/**
 * 从标题里读届别。
 *
 * 实测的写法远不止「XX届」一种：
 *   `2027届校招-后端`、`【27届】后端`、`27届java后端`、`2027校招-AI开发`、`【2027】AI应用开发`、`28届实习`
 * 只认 `\d{2}届` 会漏掉一大半 —— 我一开始就漏了 `2027校招` 这种，导致 370 条 2027 届的岗没被标出来。
 *
 * @param {string} title
 * @returns {number|null} 4 位年份
 */
export function cohortYear(title) {
  const text = String(title ?? '');

  // 1. 20XX 届 / 20XX 校招 / 20XX 秋季校园招聘 / 20XX 春招 …
  const full = text.match(/(20\d{2})\s*(?:届|校招|校园招聘|秋招|春招|秋季|春季|实习)/);
  if (full) return Number(full[1]);

  // 2. 【2027】这种方括号里的四位数
  const bracketed = text.match(/[【[(]\s*(20\d{2})\s*[】\])]/);
  if (bracketed) return Number(bracketed[1]);

  // 3. 短写：27届 / 【27届】/ 27校招
  const short = text.match(/(?<!\d)(\d{2})\s*(?:届|校招|秋招|春招)/);
  if (short) return 2000 + Number(short[1]);

  return null;
}

/**
 * 陈旧岗位判定。
 *
 * 语义按校招季：当前在招的是「明年毕业」那一届。2026-11 时 2027 届在招，
 * 所以标题里写 2026 届/2025 届的一律算陈旧。
 *
 * 标题读不出届别时，退回「最后更新时间超过 270 天」。
 * 但 `0001-01-01` 这种占位值能被 Date.parse，必须当成「没有时间信号」而不是「两千年前」。
 *
 * @param {{ title?: string, updatedAt?: string }} row
 * @param {Date} now
 * @returns {'STALE_COHORT'|'STALE_AGE'|null}
 */
export function staleReason(row, now = new Date()) {
  const year = cohortYear(row?.title);
  if (year !== null && year < now.getFullYear() + 1) return 'STALE_COHORT';

  const at = row?.updatedAt ? Date.parse(row.updatedAt) : NaN;
  if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) {
    if ((now.getTime() - at) / 86400000 > 270) return 'STALE_AGE';
  }
  return null;
}

/** 岗位方向白名单：这一层决定「汇总」是不是噪声。 */
/** 职级/资历词：命中就丢。中文用包含判断，英文必须按词边界。
 *
 * 词边界不是洁癖：`Go` 会命中 `Government`，`Agent` 会命中 `Agents`（这个还行），
 * 而 `Senior Named Account Executive, Federal Government` 就是被 `Go` 误放进来的
 * —— 一条销售岗混进了技术岗池子，而它长得完全像技术岗。
 */
export const TITLE_DENY =
  /(资深|高级|专家|总监|架构师|负责人|经理|主管|合伙人|(?<![a-z])(senior|sr\.?|staff|principal|director|head|manager|chief|lead)(?![a-z]))/i;

/** 方向白名单（中文）：包含判断即可。 */
export const TITLE_ALLOW_CN =
  /(后端|服务端|全栈|大模型|数据开发|数据科学|数仓|大数据|基础架构|中间件|运维研发|研发工程师|软件开发|软件工程师|技术)/;

/** 方向白名单（英文）：必须按词边界，否则 `Go` 会吃掉 `Government`。 */
export const TITLE_ALLOW_EN =
  /(?<![a-z])(java|golang|go|python|c\+\+|cpp|rust|llm|agent|ai|backend|back-end|frontend|full-?stack|infra|infrastructure|middleware|devops|sre|platform|data engineer|software engineer|software developer|developer|engineer)(?![a-z])/i;

/**
 * 这条岗位标题是否属于我们要的方向。
 * @param {string} title
 */
export function titleAllowed(title) {
  const text = String(title ?? '');
  return TITLE_ALLOW_CN.test(text) || TITLE_ALLOW_EN.test(text);
}

import { NORM_VERSION, normalizeCity, normalizeSalary, monthlyPay } from '../core/normalize.mjs';
import { classifyDirection } from '../core/direction.mjs';

/**
 * 统一的一条岗位。所有源都必须产出这个形状。
 *
 * `city` / `salary` 保留**原文**（用于显示与核对），同时算一份归一化结果：
 * - `cities` / `provinces`：`北京市，上海市` → `['北京','上海']`
 * - `pay` / `payMonthly`：`18-26K/月·14薪` → 元为单位的对象与月薪中位数
 *
 * 归一化放在这里而不是显示层：每个源都经过 makeLead，一处算，四处（CLI / 网页 /
 * 审计 / 日报）受益，也不会出现「CLI 能筛、网页筛不了」这种不一致。
 */
export function makeLead({ sourceId, jobId, company, title, city = '', salary = '', url = '', channel = '官网', kind = 'campus', postedAt = null, jd = '', owner = '' }) {
  const place = normalizeCity(city);
  const pay = normalizeSalary(salary);
  const direction = classifyDirection(String(title ?? ''), String(jd ?? ''));
  return {
    key: `${sourceId}:${jobId}`,
    sourceId: String(sourceId),
    company: String(company ?? '').trim(),
    title: String(title ?? '').trim(),
    city: String(city ?? ''),
    cities: place.cities,
    // 归一化规则的版本号：规则变了要让老数据重算，否则新旧混在一起
    normV: NORM_VERSION,
    provinces: place.provinces,
    // 届别：标题里写了 `27届` / `2027届` 就抽出来，没写就是 null。
    // 「我该不该看这条」一半取决于它 —— 2027 届的校招岗对 2028 届就是废数据。
    cohort: cohortYear(String(title ?? '')),
    // 岗位方向：产品/算法/后端/运营… 只靠标题，判不出就是 other
    direction: direction.key,
    salary: String(salary ?? ''),
    pay,
    payMonthly: monthlyPay(pay),
    url: String(url ?? ''),
    channel: String(channel),
    kind: String(kind),
    // 单位性质（国企 / 机关事业单位 / 民营…）。目前只有国家大学生就业服务平台给这个字段。
    owner: String(owner ?? '').trim(),
    postedAt: postedAt ?? null,
    // JD 正文：有的源接口直接给（快手、Moka），有的不给（北森、页面类）。
    // 给了就顺手存下来 —— 用户省掉「打开页面、全选、复制、粘贴」这一整步。
    jd: String(jd ?? ''),
  };
}

/**
 * 有限并发地跑一组任务，结果按**原顺序**返回。
 *
 * 多租户与 ATS 目录都是「一组互不依赖的请求」。串行太慢（Moka 23 家要 8.8 秒），
 * 全放又对别人的接口不礼貌。这个helper 让两处用同一套并发策略。
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, worker) {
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
/** 把 JD 里的 HTML 去掉，留纯文本。Moka 的 description 是整段 HTML。 */
export function stripHtml(text) {
  return String(text ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 归一化：去空白、去常见分隔符、转小写。
 *
 * 为什么要把分隔符也去掉：同一个岗位在不同源里写成
 * `后端开发（实习）` / `后端开发(实习)` / `后端开发 - 实习`，
 * 只去空白的话它们会被当成三个岗位 —— 实测七个源重复率约 7%。
 */
function normKey(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\-–—_/\\（）()【】\[\]、,，.。·:：|]+/g, '');
}

/** 内容键：公司 + 岗位名 + 城市。同城同名同公司 = 同一条，不管来自哪个源。 */
export function contentKey(lead) {
  return `${normKey(lead.company)}|${normKey(lead.title)}|${normKey(lead.city)}`;
}

/**
 * 链接的具体程度：详情页 > 主页。
 * 合并时保留更具体的那条 —— 用户点进去要能直接看到岗位，而不是再翻一遍列表。
 */
function urlScore(url) {
  const text = String(url ?? '');
  if (!text) return 0;
  if (/(position\/|jobs\/\d|inn_[0-9a-z]{6,}|jobUnionId=|\/\d{4,})/i.test(text)) return 2;
  if (/campus|recruit|jobs/i.test(text)) return 1;
  return 0;
}

/**
 * 合并多源结果。
 *
 * 两层去重：
 * 1. 同源同 id（`key`）—— 翻页重叠、同一条被两个关键词捞到；
 * 2. 跨源同内容（公司+岗位+城市）—— 一家公司在北森和 Moka 都有站点、或同一岗位在多个渠道发布。
 *
 * 第 2 层是实测需要的：七个源跑一轮 2074 条，内容重复约 140 组。
 * 只做第 1 层的话，列表里会出现同一个岗位连着两条，你分不清是自己看错了还是数据重复了。
 *
 * @param {Array<object>} leads
 * @returns {Array<object>}
 */
export function dedupeLeads(leads) {
  const byKey = new Map();
  for (const lead of leads) {
    if (!lead || !lead.key || !lead.company || !lead.title) continue;
    if (!byKey.has(lead.key)) byKey.set(lead.key, lead);
  }

  const byContent = new Map();
  for (const lead of byKey.values()) {
    const ck = contentKey(lead);
    const existing = byContent.get(ck);
    if (!existing) {
      byContent.set(ck, lead);
      continue;
    }

    // 保留链接更具体的那条；同分则保留先到的（先到的那条 firstSeenAt 更早）
    const winner = urlScore(lead.url) > urlScore(existing.url) ? lead : existing;
    const loser = winner === lead ? existing : lead;
    byContent.set(ck, {
      ...winner,
      // 赢家缺的字段用输家补，别因为「赢的那条没写薪资」就把薪资丢了
      salary: winner.salary || loser.salary,
      city: winner.city || loser.city,
      postedAt: winner.postedAt || loser.postedAt,
      // JD 尤其要补：赢的源可能不给正文，而输的源给了
      jd: winner.jd || loser.jd,
      firstSeenAt: [
        winner.firstSeenAt,
        loser.firstSeenAt,
      ].filter(Boolean).sort()[0] ?? winner.firstSeenAt,
      alsoFrom: [...new Set([...(winner.alsoFrom ?? []), winner.sourceId, loser.sourceId].filter(Boolean))],
    });
  }

  return [...byContent.values()];
}
