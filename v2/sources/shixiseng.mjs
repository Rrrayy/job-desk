/**
 * sources/shixiseng.mjs —— 实习僧（HTML 抓取 + PUA 字形解码）。
 *
 * 这是全部源里最脆的一个。四条实测结论，每一条都对应一种「看起来正常、其实已经错了」的失效：
 *
 * 1. **卡片靠 `data-intern-id="…"` 切**。别用 `.intern-wrap` —— 那个子串整页出现 44 次，
 *    其中 24 次在 CSS 里。按它定数量会永远误判「这个源没数据」。
 * 2. **岗位名/薪资/城市/公司名是 PUA 码位**（`&#xe2f6` 这种），靠 @font-face 渲染。
 *    不查表的话岗位名是 `后&#xe2f6开发`，浏览器里显示成「后□开发」。
 *    98 条映射已解出并签入 `shixiseng-glyphs.json` —— 不每次跑都拉字体。
 * 3. **链接必须是页面给的绝对 URL**。拿不到就丢该行，**绝不拼一个看起来像的**。
 * 4. **限流悬崖**：同一 URL 短时间约 6 次后 403。所以这个源建议 6 小时一轮，不是「越快越好」。
 *
 * 最危险的不是 403（那是响的），是字形表过期：
 * 站点换字体后，解码仍然「成功」，只是输出一串 ，而程序不报错。
 * 所以 `glyphMisses` 必须一路冒到扫描报告里 —— 见 registry 的 warning 字段。
 */

import { httpText } from './net.mjs';
import { makeLead, staleReason } from './common.mjs';
import { buildGlyphTable, findFontUrl } from './woff.mjs';
import fallbackTable from './shixiseng-glyphs.json' with { type: 'json' };

export const id = 'shixiseng';
export const label = '实习僧';
export const channel = '实习僧';

const LIST_BASE = 'https://www.shixiseng.com/interns';
const REFERER = 'https://www.shixiseng.com/';

/** 该源最硬的约束是请求预算（6 次/URL 就 403），所以只有一个关键词、一页。 */
export const KEYWORD = '后端';

export function listUrl(keyword = KEYWORD, city = '全国') {
  return `${LIST_BASE}?keyword=${encodeURIComponent(keyword)}&city=${encodeURIComponent(city)}`;
}

/**
 * PUA 实体 → 真字符。
 *
 * 三条实测事实决定了这段代码的形状：
 * - 实体**全部没有结尾分号** ⇒ 正则 `;?` 兼容两种写法；
 * - 位数固定 `{4}`，**不用 `{4,6}` 贪婪**：因为没有分号，贪婪会把紧跟的 `a-f/0-9` 文本吃进实体；
 * - 有双重转义 `&amp;#x…`（在属性里）⇒ 先还原再解。
 *
 * 查不到就输出 `\uFFFD` 并计数 —— **绝不留原码位冒充原文**。
 * 留原码位的话界面是一串豆腐块，而「缺失 0」不会报警，那才是最坏的情况。
 *
 * @param {string} literal
 * @param {Record<string, string>} [table]
 * @returns {{ text: string, missing: number }}
 */
export function decodeGlyphs(literal, table = fallbackTable) {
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
 * 解析列表页 HTML（纯函数）。
 *
 * `cards` 是**卡片数**（含字段缺失的卡），不是成功解析的行数 ——
 * 完整率护栏要用它当分母，用错的话「站点改版」会被当成「今天没岗位」。
 *
 * @param {string} html
 * @param {Record<string, string>} [table]
 * @param {Date} now
 */
export function parseList(html, table = fallbackTable, now = new Date()) {
  if (typeof html !== 'string' || html === '') {
    return { cards: 0, leads: [], glyphMisses: 0, stale: 0 };
  }

  const starts = [...html.matchAll(/data-intern-id="([^"]+)"/g)].map((match) => ({ id: match[1], index: match.index ?? 0 }));

  const leads = [];
  let glyphMisses = 0;
  let stale = 0;

  for (let n = 0; n < starts.length; n += 1) {
    const current = starts[n];
    const end = n + 1 < starts.length ? starts[n + 1].index : Math.min(html.length, current.index + 6000);
    const block = html.slice(current.index, end);

    const href = /href="(https:\/\/www\.shixiseng\.com\/intern\/inn_[0-9a-z]+)/.exec(block);
    const titleMatch = /class="title ellipsis font"[^>]*>([^<]*)</.exec(block);
    const salaryMatch = /class="day font"[^>]*>([^<]*)</.exec(block);
    const cityMatch = /class="city ellipsis"[^>]*>([^<]*)</.exec(block);
    // 公司名锚点：`class="title ellipsis"` 后面紧跟双引号；岗位名那段是 `... ellipsis font"`，天然不命中
    const companyMatch = /class="title ellipsis"[^>]*>([^<]*)</.exec(block);

    const title = decodeGlyphs(titleMatch ? titleMatch[1] : '', table);
    const salary = decodeGlyphs(salaryMatch ? salaryMatch[1] : '', table);
    const city = decodeGlyphs(cityMatch ? cityMatch[1] : '', table);
    const company = decodeGlyphs(companyMatch ? companyMatch[1] : '', table);
    glyphMisses += title.missing + salary.missing + city.missing + company.missing;

    if (!title.text.trim()) continue;
    if (staleReason({ title: title.text }, now)) {
      stale += 1;
      continue;
    }

    leads.push(
      makeLead({
        sourceId: id,
        jobId: current.id,
        company: company.text.trim(),
        title: title.text.trim(),
        city: city.text.trim(),
        salary: salary.text.trim(),
        // 不猜 URL：拿不到绝对链接就留空，绝不拼一个看起来像的
        url: href ? href[1] : '',
        channel,
        kind: 'intern',
        postedAt: null,
      }),
    );
  }

  return { cards: starts.length, leads, glyphMisses, stale };
}

export async function fetchAll({ fetchImpl, now = new Date() } = {}) {
  const url = listUrl();
  const { text } = await httpText(url, { fetchImpl, headers: { Referer: REFERER } });

  // 字形表必须**每次重新解**：字体 URL 带随机参数，每次的码位分配都不一样。
  // 签入的那份表只对「生成它那一次」有效 —— 拿它硬解，得到的是稳定的乱码。
  let table = fallbackTable;
  let tableNote = null;
  try {
    const fontUrl = findFontUrl(text);
    const res = await (fetchImpl ?? globalThis.fetch)(fontUrl, {
      headers: {
        Referer: REFERER,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) throw new Error(`字体 GET ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const built = buildGlyphTable(bytes);
    if (Object.keys(built.table).length >= 40) {
      table = built.table;
    } else {
      tableNote = `字体只解出 ${Object.keys(built.table).length} 个码位，改用内置表`;
    }
  } catch (error) {
    tableNote = `字形表解不出来（${String(error?.message ?? error).slice(0, 60)}），改用内置表`;
  }

  const parsed = parseList(text, table, now);

  const warnings = [];
  if (tableNote) warnings.push(tableNote);
  if (parsed.glyphMisses > 0) warnings.push(`字形表缺 ${parsed.glyphMisses} 个码位，输出里会出现 （站点可能换字体了）`);

  return {
    leads: parsed.leads,
    cards: parsed.cards,
    stale: parsed.stale,
    warning: warnings.length ? warnings.join('；') : null,
  };
}