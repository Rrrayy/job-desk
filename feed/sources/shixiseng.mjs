/**
 * feed/sources/shixiseng.mjs —— 实习僧（GET HTML + PUA 字形解码）。
 *
 * 这个源比美团脆得多，脆弱点逐条写在下面；每一条都对应一种「看起来正常、其实已经错了」的失效：
 *
 * 1. **卡片靠 `data-intern-id="…"` 切**。不要用 `.intern-wrap` —— 那个子串整页出现 44 次，
 *    其中 24 次在 CSS 里；按 44 定 `minRows` 会永远触发「整批丢弃」，而表象是「这个源没数据」。
 * 2. **岗位名/薪资/城市/公司名是 PUA 码位**。页面把「数字、大写字母、约 30 个高频汉字」换成了
 *    `&#xe2f6` 这种实体，靠 `@font-face` 里那份 wOFF 渲染。不查表的话岗位名是 `后&#xe2f6开发`，
 *    渲染出来是「后□开发」；薪资是 `&#xef77&#xe007&#xe007` 这种不可读码位。
 *    98 条映射已完整解出（附录 C），签入 `shixiseng-glyphs.json` —— 不每次跑都拉字体。
 * 3. **链接必须是页面给的绝对 URL**。取不到就丢该行（`MISSING_URL`），**绝不拼一个 `/intern/inn_xxx`**。
 * 4. **限流悬崖**：同一 URL 短时间约 6 次后返 403（实测）。所以 `intervalHours = 6`（4 次/天）。
 *    **不是 4 小时**：4 小时 = 6 次/天，正好贴在观测到的临界值上；承诺值必须低于临界值，
 *    贴着悬崖的间隔不是「快一点」，是「赌一次」。
 *
 * 没有 `jobType` 字段（整站只有实习）⇒ `filters.jobTypeAllow = null`，那是「跳过这一步」，不是「过滤 0 条」。
 */

import { MIN_COMPLETENESS } from '../normalize.mjs';
import { requestText } from '../net.mjs';
import glyphTable from './shixiseng-glyphs.json' with { type: 'json' };

/** 源 id：注册表键 + `seen.json` 的 key 前缀。小写，**永不变**。 */
export const id = 'shixiseng';

/** 人看的名字（STATUS.md / health.json）。 */
export const label = '实习僧';

/**
 * `来源` 列的值。必须是 `app/src/lib/csvImport.ts` 认识的 `Channel`：
 * `normalizeChannel('实习僧') === 'shixiseng'`（读码 `csvImport.ts:116`）。
 * 超出枚举会落 `other` 并给每行一条 rowIssue，所以这里不能随手写。
 */
export const channel = '实习僧';

/**
 * 最小抓取间隔（小时）。**实验值，不是最优值**（PRD §3.3）：
 * 观测到「同一 URL 约 6 次后 403」；6 小时 = 4 次/天，低于临界值。
 * 4 小时 = 6 次/天，正好贴在悬崖上 —— 那是赌，不是承诺。
 */
export const intervalHours = 6;

/** 列表页（GET）。用 `urlPrefix` 而不是精确 URL，因为要带 query。 */
const LIST_BASE = 'https://www.shixiseng.com/interns';

export const endpoints = [
  {
    urlPrefix: LIST_BASE,
    reason: '未登录可见的公开列表页（清空 cookie 打开内容相同）',
  },
];

/** 该源不发非 GET 请求。 */
export const readOnlyEndpoints = [];

/**
 * 搜索词。**只有一条**：该源没有「后端实习」这类可窄化的站内搜索词，且每多一条 = 多 1 次请求，
 * 而它的请求预算是本轮最硬的上限（6 次/URL 就 403）。
 *
 * 形状与美团不同（这里是字符串数组而不是 `{ q, expectIntern }`）：`expectIntern` 是为
 * 「接口会混社招」准备的，而实习僧整站只有实习、没有 `jobType` 字段可比对 —— 加了只会是空断言。
 */
export const keywords = ['后端'];

/**
 * 过滤声明。顺序仍由 `normalize.applyFilters` 定死（jobTypeAllow → titleDeny → titleAllow）。
 *
 * - `jobTypeAllow: null` ⇒ 跳过第一步（该源没有这个字段），不是「过滤 0 条」；
 * - `titleDeny` 与美团**同一条正则** —— 两个源用同一套过滤语义，以后加学校就业网不用再想「这个源要不要滤」；
 * - `titleAllow: null` ⇒ 宽口。该源没有可窄化的搜索词，先用「不漏」那一支，宁多几条由用户删。
 */
export const filters = {
  jobTypeAllow: null,
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|经理|主管|VP)/,
  titleAllow: null,
};

/**
 * 批量护栏参数。`minRows: 5` —— 实测 20 条/页、`total:105`，首屏不会空；给 75% 余量（该源标 fragile）。
 */
export const expect = { minRows: 5, minCompleteness: MIN_COMPLETENESS };

/** `STATUS.md` 备注列：这个源的自述（fragile 是事实，不是自谦）。 */
export const statusNote = '字形表 98 条（PUA 解码）；fragile，403 后 24 h 不重试';

/**
 * 列表页 URL。keyword 与城市都要编码（中文直接拼会在某些 UA 上被拒）。
 * @param {string} keyword
 * @param {string} [city] 默认「全国」
 * @returns {string}
 */
export function listUrl(keyword, city = '全国') {
  return `${LIST_BASE}?keyword=${encodeURIComponent(keyword)}&city=${encodeURIComponent(city)}`;
}

/**
 * PUA 实体 → 真字符。
 *
 * 三条实测事实决定了这段代码的形状：
 * - 411 处实体**全部没有结尾分号** ⇒ 正则 `;?` 兼容两种写法；
 *   **位数固定写成 `{4}`，不用 `{4,6}` 贪婪**：正因为没有分号，贪婪会把紧跟其后的
 *   `a-f/0-9` 文本一并吃进实体（`&#xe007abc` → 解错）—— 这份页面的实体永远是 4 位 PUA，
 *   而 5 位以上的实体（emoji 之类）页面**不会**产生（它只把数字/大写字母/约 30 个高频汉字换成码位）；
 * - 45 处是**双重转义** `&amp;#x…`（在属性里）⇒ 先还原成 `&#x…` 再解；
 * - 只有 PUA 区间（U+E000–U+F8FF）需要查表，其它码位是正常字符 ⇒ 原样输出（所以「改成真字符输出」
 *   的站点也不会把这段解码弄坏）。
 *
 * 查不到就输出 `\uFFFD` 并 `missing += 1` —— **绝不留原码位冒充原文**：
 * 留原码位的话，界面上是一串豆腐块，而 `missing` 是 0，护栏不会响。
 *
 * @param {string} literal 页面里的原始片段
 * @param {Record<string, string>} [table] 默认签入的 98 条
 * @returns {{ text: string, missing: number }}
 */
export function decodeGlyphs(literal, table = glyphTable) {
  const dictionary = table ?? {};
  const source = String(literal ?? '').replace(/&amp;#x/gi, '&#x');
  const entity = /&#x([0-9a-fA-F]{4});?/g;
  let text = '';
  let last = 0;
  let missing = 0;

  for (const match of source.matchAll(entity)) {
    text += source.slice(last, match.index);
    const hex = match[1].toLowerCase();
    const codePoint = parseInt(hex, 16);
    if (codePoint >= 0xe000 && codePoint <= 0xf8ff) {
      if (dictionary[hex]) {
        text += dictionary[hex];
      } else {
        text += '\uFFFD';
        missing += 1;
      }
    } else {
      text += String.fromCodePoint(codePoint);
    }
    last = match.index + match[0].length;
  }
  text += source.slice(last);
  return { text, missing };
}

/**
 * 解析列表页 HTML → `{ cards, rows, glyphMisses, sourceId }`（`guardBatch` 的入参形状）。
 *
 * 纯函数：不吃网络、不读时钟。`cards` 是**卡片数**（含字段缺失的卡），不是「成功解析的行数」——
 * `guardBatch` 的完整率护栏要用它当分母，用错的话「改版」会变成「今天没岗」。
 *
 * @param {string} html
 * @param {Record<string, string>} [table]
 * @returns {{ cards: number, rows: Array<object>, glyphMisses: number, sourceId: string }}
 */
export function parseList(html, table = glyphTable) {
  if (typeof html !== 'string' || html === '') {
    return { cards: 0, rows: [], glyphMisses: 0, sourceId: id };
  }

  // 1) 切卡片：按 data-intern-id 切，天然一卡一段（比配对 <div> 稳）
  const starts = [...html.matchAll(/data-intern-id="([^"]+)"/g)].map((match) => ({
    id: match[1],
    index: match.index ?? 0,
  }));

  const rows = [];
  let glyphMisses = 0;

  for (let n = 0; n < starts.length; n += 1) {
    const current = starts[n];
    const end = n + 1 < starts.length ? starts[n + 1].index : Math.min(html.length, current.index + 6000);
    const block = html.slice(current.index, end);

    const hrefMatch = /href="(https:\/\/www\.shixiseng\.com\/intern\/inn_[0-9a-z]+)/.exec(block);
    const titleMatch = /class="title ellipsis font"[^>]*>([^<]*)</.exec(block);
    const salaryMatch = /class="day font"[^>]*>([^<]*)</.exec(block);
    const cityMatch = /class="city ellipsis"[^>]*>([^<]*)</.exec(block);
    // ★ 公司名锚点：`class="title ellipsis"` 后面**紧跟一个双引号**。
    //   岗位名那一段是 `class="title ellipsis font"`，"ellipsis" 后面是空格，天然不命中。
    const companyMatch = /class="title ellipsis"[^>]*>([^<]*)</.exec(block);

    const title = decodeGlyphs(titleMatch ? titleMatch[1] : '', table);
    const salary = decodeGlyphs(salaryMatch ? salaryMatch[1] : '', table);
    const city = decodeGlyphs(cityMatch ? cityMatch[1] : '', table);
    const company = decodeGlyphs(companyMatch ? companyMatch[1] : '', table);
    glyphMisses += title.missing + salary.missing + city.missing + company.missing;

    rows.push({
      jobId: current.id,
      company: company.text.trim(),
      // 岗位名只 trim 首尾，不改写（ARCH §5.1）
      jobTitle: title.text.trim(),
      city: city.text.trim(),
      salary: salary.text.trim(),
      // 不猜 URL：拿不到绝对链接就空着，由 normalize 判 MISSING_URL 丢行
      url: hrefMatch ? hrefMatch[1] : '',
      // 该源没有结构化实习标记（整站只有实习），jobTypeAllow: null 已跳过那一步
      jobType: null,
      // 整站只有实习 ⇒ kind 是站点事实，不需要从标题推断
      kind: 'intern',
      postedAt: null,
    });
  }

  return { cards: starts.length, rows, glyphMisses, sourceId: id };
}

/**
 * 抓一轮（每个关键词 1 个请求；该源只有一个关键词，所以 1 请求/轮）。
 *
 * @param {{ verbose?: boolean }} [ctx]
 * @returns {Promise<{ cards: number, rows: Array<object>, glyphMisses: number, sourceId: string }>}
 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const merged = new Map();
  let glyphMisses = 0;

  for (const keyword of keywords) {
    const url = listUrl(keyword);
    const response = await requestText(url, {
      sourceId: id,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Referer: 'https://www.shixiseng.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });

    const parsed = parseList(response.text);
    glyphMisses += parsed.glyphMisses;

    if (verbose) {
      console.log(
        `[shixiseng] GET ${url} → ${response.status} bytes=${response.text.length} cards=${parsed.cards} glyphMisses=${parsed.glyphMisses} ${response.elapsedMs}ms`,
      );
    }

    for (const row of parsed.rows) {
      if (!row.jobId || merged.has(row.jobId)) continue;
      merged.set(row.jobId, row);
    }
  }

  const rows = [...merged.values()];
  return { cards: rows.length, rows, glyphMisses, sourceId: id };
}
