/**
 * sources/woff.mjs —— wOFF 字体解析：从字体里还原「PUA 码位 → 真字符」。
 *
 * 为什么必须每次跑都解析，不能把表烤进代码：
 * 实测同一个字体的 URL 带随机参数（`?rand=0.948…`），**每次请求的码位分配都不一样** ——
 * 同一批 98 个字符，映射到 98 个不同的 PUA 位置。所以签入的表只对「生成它那一次」有效，
 * 换一次页面就全错。这不是表过期，是表本身就不该存在。
 *
 * 解析链：wOFF 表目录 → cmap format 4 → post 2.0 字形名（`uni7A0B` 这种）。
 * ★ `uni` 后面的十六进制是 **2~4 位，不是固定 4 位**（这份字体混用）：
 *   `uni30`→`0`、`uni58`→`X`、`uni4E00`→`一`、`uni7AEF`→`端`。只认 4 位会得到假失败。
 */

import { inflateSync } from 'node:zlib';

const PUA_MIN = 0xe000;
const PUA_MAX = 0xf8ff;

/** 读 wOFF 的表目录 → Map<表名, Uint8Array>。 */
export function readWoffTables(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 44) {
    throw new Error(`文件太短（${bytes?.byteLength ?? 0} B），不是 wOFF`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  if (signature !== 'wOFF') {
    throw new Error(`不是 wOFF（签名="${signature}"）。TTF/OTF 表目录格式不同，需另写解析`);
  }
  const numTables = view.getUint16(12, false);
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const base = 44 + i * 20;
    const name = String.fromCharCode(...bytes.subarray(base, base + 4));
    const offset = view.getUint32(base + 4, false);
    const compLength = view.getUint32(base + 8, false);
    const origLength = view.getUint32(base + 12, false);
    if (offset + compLength > bytes.byteLength) throw new Error(`表 ${name} 越界`);
    const raw = bytes.subarray(offset, offset + compLength);
    tables.set(name, compLength < origLength ? new Uint8Array(inflateSync(raw)) : raw);
  }
  return tables;
}

/** cmap format 4 → Map<codepoint, glyphId>。 */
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
    return mappings;
  }
  return mappings;
}

/** post 2.0 → 字形名数组（下标 = glyphId）。 */
export function parsePostNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(0, false);
  if (version !== 0x00020000) throw new Error(`post 表版本 0x${version.toString(16)}，不是 2.0`);

  const numberOfGlyphs = view.getUint16(32, false);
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

/** wOFF 字节 → `{ "e2f6": "端" }`。 */
export function buildGlyphTable(bytes) {
  const tables = readWoffTables(bytes);
  const cmapTable = tables.get('cmap');
  const postTable = tables.get('post');
  if (!cmapTable) throw new Error('wOFF 里没有 cmap 表');
  if (!postTable) throw new Error('wOFF 里没有 post 表');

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
    const match = /^uni([0-9A-Fa-f]{2,6})$/.exec(name);
    if (!match) {
      unnamed += 1;
      continue;
    }
    const decoded = parseInt(match[1], 16);
    // 解成代理区、或又落回 PUA 的，等于「解了个寂寞」——算未解出
    if ((decoded >= 0xd800 && decoded <= 0xdfff) || (decoded >= PUA_MIN && decoded <= PUA_MAX)) {
      unnamed += 1;
      continue;
    }
    named += 1;
    table[codePoint.toString(16).padStart(4, '0').toLowerCase()] = String.fromCodePoint(decoded);
  }

  return { table, stats: { cmap: mappings.size, pua, named, unnamed } };
}

/** 从页面 HTML 里找 @font-face 的字体 URL。 */
export function findFontUrl(html, base = 'https://www.shixiseng.com') {
  const match = /font-family:\s*myFont;\s*src:\s*url\((['"]?)([^)'"]+)\1\)/.exec(html);
  if (!match) throw new Error('页面里没找到 @font-face 的 myFont src（页面结构变了？）');
  const raw = match[2].trim();
  return raw.startsWith('http') ? raw : `${base}${raw}`;
}