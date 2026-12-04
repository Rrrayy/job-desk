/**
 * sources/ats/location.mjs —— 判断一条海外 ATS 岗位「中国学生投得到吗」。纯函数。
 *
 * 为什么必须过滤：Greenhouse 一家公司就有 761 条，73% 在旧金山/纽约/伦敦 ——
 * 没有工作签证的本科生投了也没意义。实测 stripe 761 条里真正可用的只有 171 条。
 *
 * 默认口径（保守）：
 * 1. 中国城市 → 收
 * 2. 新加坡 / 香港 / 台湾 → 收（地理近、中文有机会）
 * 3. 远程**且不限地区** → 收
 * 4. 远程但限定美国/英国/欧洲 → 不收（要当地工作许可）
 * 5. 日本 / 韩国 / 印度 / 其他海外固定办公点 → 不收（默认，可用 --all-locations 放开）
 *
 * 宁可漏收，不可把一个「要求美国工作许可」的岗位塞进池子让人白高兴一场。
 */

/** 明确在中国大陆的城市（中英文写法都有）。 */
const CHINA = /(china|shanghai|beijing|shenzhen|hangzhou|guangzhou|chengdu|wuhan|nanjing|suzhou|xi'?an|中国|上海|北京|深圳|杭州|广州|成都|武汉|南京|苏州|西安)/i;

/** 近场亚太：默认收。 */
const NEAR_APAC = /(hong ?kong|taiwan|taipei|singapore|香港|台湾|新加坡)/i;

/** 远程相关的词。 */
const REMOTE_WORDS = /(remote|anywhere|distributed|wfh|workfromhome)/i;

/**
 * 「不限地区」的修饰词。把一个地点串拆成词之后，**除了这些词以外还剩东西就是有限制**。
 *
 * 这样处理的原因是反例太多：`Remote, US`、`United States - Remote`、`Remote - California`、
 * `Remote (EMEA)` —— 用「remote 后面跟什么」去匹配永远漏。反过来数「剩下什么」更稳。
 */
const NEUTRAL = new Set(['remote', 'anywhere', 'distributed', 'wfh', 'work', 'from', 'home', 'fully', 'global', 'worldwide', 'apac', 'asia', 'asian', 'international', 'or', 'and', 'based', 'first', 'friendly']);

/**
 * @param {string} location 岗位地点原文（可能为空）
 * @returns {{ allowed: boolean, reason: string }}
 */
export function checkLocation(location) {
  const text = String(location ?? '').trim();
  if (!text || text === 'N/A' || text === '-') return { allowed: true, reason: '没写地点' };

  if (CHINA.test(text)) return { allowed: true, reason: '中国城市' };
  if (NEAR_APAC.test(text)) return { allowed: true, reason: '港澳台/新加坡' };

  if (!REMOTE_WORDS.test(text)) return { allowed: false, reason: '海外固定办公点' };

  // 拆词后看还剩什么：只剩中性词才是「真·不限地区」
  const rest = text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 1);
  const unknown = rest.filter((word) => !NEUTRAL.has(word));
  if (unknown.length) return { allowed: false, reason: `远程但限定地区（${unknown.slice(0, 2).join('/')}）` };

  return { allowed: true, reason: '不限地区远程' };
}

export function locationAllowed(location) {
  return checkLocation(location).allowed;
}