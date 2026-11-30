#!/usr/bin/env node
/**
 * `feed/tools/refresh-glyphs.mjs` —— 手工跑的字形表重生成工具（**不进 verify**）。
 *
 * 什么时候跑它：看到 `GLYPH_DECAY`（或 `--verbose` 里有 `glyphMisses`）时。
 * 正确处置是**跑这个工具 → diff 新表 → 人工确认 → 提交新 JSON**，
 * **不是**把 §4.2 的 0.2 阈值调高。调阈值等于把体温计砸了。
 *
 * 算法（规格附录 C 末，每一步都对着一份 10,396 B 的真实 wOFF 跑过）：
 * ```
 * 1) GET 列表页 → 正则取 @font-face 里的 url(/interns/iconfonts/file?rand=…)
 * 2) GET 该 url → ArrayBuffer → 解 wOFF：44 字节头 + numTables×20 字节表目录，
 *    compLength < origLength 的表用 zlib.inflateSync 解
 * 3) cmap format 4：endCode/startCode/idDelta/idRangeOffset → codepoint → glyphId
 * 4) post 2.0：numberOfGlyphs + glyphNameIndex[] + Pascal 字符串表，
 *    glyphNameIndex[gid] - 258 的字符串形如 "uni7A0B"
 * 5) 输出 { PUA码位小写hex: String.fromCodePoint(该码位) }
 * ```
 *
 * ★ `uni` 后面的十六进制位数**是 2~4 位，不是固定 4 位**（这份字体实测）：
 *   `uni30`→`0`、`uni58`→`X`、`uni65`→`e`、`uni4E00`→`一`、`uni7AEF`→`端`。
 *   只认 4 位会得到「36/98」这种假失败 —— 我一开始就是按 4 位写的，工具正确地拒绝覆盖，
 *   但报错信息看起来像字体坏了。真凶是这里的正则，不是字体。
 *
 * **失败就必须 exit 非 0 且不覆盖现有 JSON**：现有那 98 条是资产，
 * 一次「解析到一半」的重生成把它写坏，等于把唯一能用的对照表毁了。
 *
 * 用法：
 *   node feed/tools/refresh-glyphs.mjs                  # 走列表页发现字体 URL（消耗 1 次列表页请求）
 *   node feed/tools/refresh-glyphs.mjs --font=<url>     # 直接拉字体，不碰列表页（推荐，限流友好）
 *   node feed/tools/refresh-glyphs.mjs --dry-run        # 只解析 + diff，不写文件
 *   node feed/tools/refresh-glyphs.mjs --out=<file>     # 默认 feed/sources/shixiseng-glyphs.json
 */

import { exists, inflate, isMainModule, joinPath, readJson, repoRoot, writeJsonAtomic } from '../io.mjs';
import { requestBuffer, requestText } from '../net.mjs';

/** 与 `sources/shixiseng.mjs#endpoints` 保持一致（工具不 import 源模块，保持 `tools → {net, io}` 的依赖方向）。 */
const LIST_URL = 'https://www.shixiseng.com/interns?keyword=%E5%90%8E%E7%AB%AF&city=%E5%85%A8%E5%9B%BD';

/** 源 id：只用于错误信息与请求预算计数。 */
const SOURCE_ID = 'shixiseng';

/** 至少解出这么多条才允许覆盖（实测 98；给 8 条余量，但少一条就值得人看一眼）。 */
const MIN_ENTRIES = 90;

/** 最大合理条数：超过这个数说明解析错了（把非 PUA 也当成字形了）。 */
const MAX_ENTRIES = 400;

/** `uniXXXX` 允许的 PUA 区间。 */
const PUA_MIN = 0xe000;
const PUA_MAX = 0xf8ff;

/** 浏览器 UA（与源一致；不带它页面可能给降级版）。 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * 读 wOFF 的表目录，返回 `{ 表名: Uint8Array }`。
 * @param {Uint8Array} bytes
 * @returns {Map<string, Uint8Array>}
 */
export function readWoffTables(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44) {
    throw new Error(`文件太短（${bytes?.byteLength ?? 0} B），不是 wOFF`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  if (signature !== 'wOFF') {
    throw new Error(`不是 wOFF（签名="${signature}"）。TTF/OTF 的表目录格式不同，需要另写解析，请人工处理`);
  }
  const numTables = view.getUint16(12, false);
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const base = 44 + i * 20;
    const name = String.fromCharCode(...bytes.subarray(base, base + 4));
    const offset = view.getUint32(base + 4, false);
    const compLength = view.getUint32(base + 8, false);
    const origLength = view.getUint32(base + 12, false);
    if (offset + compLength > bytes.byteLength) {
      throw new Error(`表 ${name} 越界（offset=${offset}, compLength=${compLength}）`);
    }
    const raw = bytes.subarray(offset, offset + compLength);
    tables.set(name, compLength < origLength ? new Uint8Array(inflate(raw)) : raw);
  }
  return tables;
}

/**
 * 解 cmap 的 format 4 子表 → `Map<codepoint, glyphId>`。
 * @param {Uint8Array} bytes
 * @returns {Map<number, number>}
 */
export function parseCmapFormat4(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(2, false);
  const mappings = new Map();

  for (let i = 0; i < numTables; i += 1) {
    const record = 4 + i * 8;
    const offset = view.getUint32(record + 4, false);
    if (offset + 2 > bytes.byteLength) continue;
    if (view.getUint16(offset, false) !== 4) continue;

    const segCountX2 = view.getUint16(offset + 6, false);
    const segCount = segCountX2 / 2;
    const endBase = offset + 14;
    const startBase = endBase + segCountX2 + 2;
    const deltaBase = startBase + segCountX2;
    const rangeBase = deltaBase + segCountX2;

    for (let s = 0; s < segCount; s += 1) {
      const end = view.getUint16(endBase + s * 2, false);
      const start = view.getUint16(startBase + s * 2, false);
      const delta = view.getInt16(deltaBase + s * 2, false);
      const rangeOffset = view.getUint16(rangeBase + s * 2, false);
      for (let cp = start; cp <= end; cp += 1) {
        if (cp === 0xffff) break;
        let gid;
        if (rangeOffset === 0) {
          gid = (cp + delta) & 0xffff;
        } else {
          const pos = rangeBase + s * 2 + rangeOffset + (cp - start) * 2;
          if (pos + 1 >= bytes.byteLength) continue;
          gid = view.getUint16(pos, false);
          if (gid !== 0) gid = (gid + delta) & 0xffff;
        }
        if (gid !== 0) mappings.set(cp, gid);
      }
    }
    return mappings; // 第一个 format 4 就够（该字体只有一张）
  }

  return mappings;
}

/**
 * 解 post 2.0 的字形名 → `string[]`（下标 = glyphId）。
 * @param {Uint8Array} bytes
 * @returns {Array<string|null>}
 */
export function parsePostNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(0, false);
  if (version !== 0x00020000) {
    throw new Error(`post 表版本是 0x${version.toString(16)}，不是 2.0 —— 字形名不可用，此工具无法重生成`);
  }
  const numberOfGlyphs = view.getUint16(32, false);

  // Pascal 字符串表：紧跟 glyphNameIndex[] 之后，一路读到结尾。
  // 实测这份字体的 post 表 899 B / 100 个字形 / 解出 102 个串 —— 多出来的是表尾对齐填充
  // 被读成空串（长度字节 0），无害；下标只用到 index-258，越界的一律 null。
  const indexBase = 34;
  const names = [];
  let cursor = indexBase + numberOfGlyphs * 2;
  while (cursor < bytes.byteLength) {
    const length = view.getUint8(cursor);
    cursor += 1;
    if (length === 0) {
      names.push('');
      continue;
    }
    if (cursor + length > bytes.byteLength) break;
    names.push(String.fromCharCode(...bytes.subarray(cursor, cursor + length)));
    cursor += length;
  }

  const glyphNames = new Array(numberOfGlyphs).fill(null);
  for (let gid = 0; gid < numberOfGlyphs; gid += 1) {
    const index = view.getUint16(indexBase + gid * 2, false);
    if (index >= 258) glyphNames[gid] = names[index - 258] ?? null;
  }
  return glyphNames;
}

/**
 * 由 wOFF 字节生成 `{ "e2f6": "端", ... }`。
 * @param {Uint8Array} bytes
 * @returns {{ table: Record<string, string>, stats: { cmap: number, pua: number, named: number, unnamed: number } }}
 */
export function buildGlyphTable(bytes) {
  const tables = readWoffTables(bytes);
  const cmapTable = tables.get('cmap');
  const postTable = tables.get('post');
  if (!cmapTable) throw new Error('wOFF 里没有 cmap 表');
  if (!postTable) throw new Error('wOFF 里没有 post 表（拿不到字形名）');

  const mappings = parseCmapFormat4(cmapTable);
  const glyphNames = parsePostNames(postTable);

  const table = {};
  let pua = 0;
  let named = 0;
  let unnamed = 0;

  for (const [codePoint, gid] of mappings) {
    if (codePoint < PUA_MIN || codePoint > PUA_MAX) continue;
    pua += 1;
    const name = glyphNames[gid] ?? '';
    // ★ 2~6 位十六进制都收（实测这份字体混用 2 位与 4 位，见文件头注释）
    const match = /^uni([0-9A-Fa-f]{2,6})$/.exec(name);
    if (!match) {
      unnamed += 1;
      continue;
    }
    const decoded = parseInt(match[1], 16);
    // 名字解析成代理区或又落回 PUA 的，等于「解了个寂寞」——直接算未解出，
    // 让下游照常走 GLYPH_MISS / GLYPH_DECAY，而不是把 PUA 私用字符混进 CSV。
    if (decoded >= 0xd800 && decoded <= 0xdfff) {
      unnamed += 1;
      continue;
    }
    if (decoded >= PUA_MIN && decoded <= PUA_MAX) {
      unnamed += 1;
      continue;
    }
    named += 1;
    const hex = codePoint.toString(16).padStart(4, '0').toLowerCase();
    table[hex] = String.fromCodePoint(decoded);
  }

  return { table, stats: { cmap: mappings.size, pua, named, unnamed } };
}

/**
 * 把表序列化成与签入文件一致的格式（一条一行，便于 diff）。
 * @param {Record<string, string>} table
 * @returns {string}
 */
export function serializeGlyphTable(table) {
  const keys = Object.keys(table).sort((a, b) => parseInt(a, 16) - parseInt(b, 16));
  const body = keys.map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(table[key])}`).join(',\n');
  return `{\n${body}\n}\n`;
}

/**
 * 从列表页 HTML 里找 @font-face 的字体 URL。
 * @param {string} html
 * @returns {string} 绝对 URL
 */
export function findFontUrl(html) {
  const match = /font-family:\s*myFont;\s*src:\s*url\((['"]?)([^)'"]+)\1\)/.exec(html);
  if (!match) throw new Error('列表页里没找到 @font-face 的 myFont src（页面结构变了？）');
  const raw = match[2].trim();
  return raw.startsWith('http') ? raw : `https://www.shixiseng.com${raw}`;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const options = { font: null, out: null, dryRun: false, help: false };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--font=')) options.font = arg.slice('--font='.length);
    else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length);
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`✗ ${error.message}`);
    console.error('用法：node feed/tools/refresh-glyphs.mjs [--font=<url>] [--out=<file>] [--dry-run]');
    return 2;
  }
  if (options.help) {
    console.log('用法：node feed/tools/refresh-glyphs.mjs [--font=<url>] [--out=<file>] [--dry-run]');
    console.log('');
    console.log('  --font=<url>  直接拉字体，不碰列表页（限流友好，推荐）');
    console.log('  --out=<file>  输出文件，默认 feed/sources/shixiseng-glyphs.json');
    console.log('  --dry-run     只解析 + diff，不写文件');
    return 0;
  }

  const outFile = options.out
    ? options.out
    : joinPath(repoRoot(), 'feed', 'sources', 'shixiseng-glyphs.json');

  try {
    let fontUrl = options.font;
    if (!fontUrl) {
      console.log('→ 从列表页发现字体 URL（这会消耗 1 次列表页请求；下次可用 --font=<url> 跳过）');
      const page = await requestText(LIST_URL, {
        sourceId: SOURCE_ID,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Referer: 'https://www.shixiseng.com/',
          'User-Agent': UA,
        },
      });
      fontUrl = findFontUrl(page.text);
    }
    console.log(`字体 URL：${fontUrl}`);

    const response = await requestBuffer(fontUrl, {
      sourceId: SOURCE_ID,
      headers: {
        Accept: '*/*',
        Referer: 'https://www.shixiseng.com/',
        'User-Agent': UA,
      },
    });
    const bytes = new Uint8Array(response.buffer);
    console.log(`字节：${bytes.byteLength}（status=${response.status}, ${response.elapsedMs}ms）`);

    const { table, stats } = buildGlyphTable(bytes);
    console.log(`cmap 点位：${stats.cmap}（其中 PUA ${stats.pua}）｜post 解出名字：${stats.named}，无名 ${stats.unnamed}`);

    const entries = Object.entries(table);
    if (entries.length < MIN_ENTRIES || entries.length > MAX_ENTRIES) {
      throw new Error(
        `解出 ${entries.length} 条，不在 [${MIN_ENTRIES}, ${MAX_ENTRIES}] 区间 —— 拒绝覆盖现有表（现有表是资产）`,
      );
    }
    const badValues = entries.filter(([, char]) => [...char].length !== 1);
    if (badValues.length > 0) {
      throw new Error(`有 ${badValues.length} 条的值不是单字符（例：${JSON.stringify(badValues[0])}），拒绝写入`);
    }
    if (stats.unnamed / Math.max(1, stats.pua) > 0.05) {
      throw new Error(
        `PUA 点位里有 ${stats.unnamed}/${stats.pua} 个解不出 uniXXXX 名，超过 5% —— post 表可能变形了，拒绝写入`,
      );
    }
    console.log(`解出：${entries.length} 条`);

    const previous = exists(outFile) ? readJson(outFile, {}) : {};
    const added = entries.filter(([key]) => !(key in previous));
    const removed = Object.keys(previous).filter((key) => !(key in table));
    const changed = entries.filter(([key, value]) => key in previous && previous[key] !== value);
    console.log(
      `与现有表对比（${exists(outFile) ? outFile : '（文件不存在）'}）：新增 ${added.length} / 移除 ${removed.length} / 变更 ${changed.length}`,
    );
    for (const [key] of changed) console.log(`  ~ ${key}: ${previous[key]} → ${table[key]}`);
    for (const [key, value] of added) console.log(`  + ${key}: ${value}`);
    for (const key of removed) console.log(`  - ${key}: ${previous[key]}`);

    if (options.dryRun) {
      console.log('— dry-run：没有写文件 —');
      return 0;
    }

    writeJsonAtomic(outFile, Object.fromEntries(entries.sort((a, b) => parseInt(a[0], 16) - parseInt(b[0], 16))));
    console.log(`✓ 已写入 ${outFile}（${entries.length} 条）`);
    console.log('下一步：git diff 人工确认 → 提交。不要在没有 diff 的情况下直接覆盖。');
    return 0;
  } catch (error) {
    console.error(`✗ 重生成失败：${error instanceof Error ? error.message : String(error)}`);
    console.error('  （现有 shixiseng-glyphs.json 未被改动）');
    return 1;
  }
}

// 只有被当脚本直接跑才执行（`isMainModule` 与 cli.mjs 同一套）：
// 这样 `readWoffTables` / `parsePostNames` / `buildGlyphTable` 可以被单独 import 出来
// 做离线核对（拿缓存字节比对已签入的 98 条），不用再联网。
if (isMainModule(import.meta.url)) {
  const exitCode = await main(process.argv.slice(2));
  process.exit(exitCode);
}
