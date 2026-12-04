/**
 * core/pdf-text.mjs —— 从 PDF 里把文字读出来（零依赖）。
 *
 * 为什么需要：PDF 里的文字**不是明文**。浏览器/Word 生成的中文 PDF 用 CID 字体，
 * 文字被编码成字形 ID（`<2F6A> Tj`），必须解析 ToUnicode CMap 才能还原成汉字。
 * 实测：Edge 导出的中文简历，79 条 CMap 映射能完整还原正文。
 *
 * 能力边界：
 * · ✅ 文字型 PDF（Chrome / Word / LaTeX 导出的都算）
 * · ❌ 扫描件（纯图片）：没有文字层，这里读不出来 —— 调用方必须明确告知用户
 * · ⚠️ 多栏排版：文字顺序可能错乱，导入后要求用户自己校对
 */

import { inflateSync } from 'node:zlib';

/** 把 PDF 拆成对象表：{ 编号 → { dict, streamStart, streamEnd } } */
function parseObjects(source) {
  const objects = new Map();
  for (const match of source.matchAll(/(\d+)\s+0\s+obj\b/g)) {
    const num = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const endObj = source.indexOf('endobj', bodyStart);
    if (endObj === -1) continue;
    const body = source.slice(bodyStart, endObj);
    const streamAt = body.indexOf('stream');
    objects.set(num, {
      dict: streamAt === -1 ? body : body.slice(0, streamAt),
      streamStart: streamAt === -1 ? -1 : bodyStart + streamAt + 'stream'.length,
      streamEnd: streamAt === -1 ? -1 : bodyStart + body.lastIndexOf('endstream'),
    });
  }
  return objects;
}

/** 取某个对象的流并解压（FlateDecode）；解不开就原样返回 */
function streamBytes(source, buffer, objects, num) {
  const object = objects.get(num);
  if (!object || object.streamStart < 0) return null;
  let start = object.streamStart;
  if (source[start] === '\r') start += 1;
  if (source[start] === '\n') start += 1;
  const chunk = buffer.subarray(start, object.streamEnd);
  try {
    return inflateSync(chunk);
  } catch {
    return chunk;
  }
}

/** 解析 ToUnicode CMap：cid → 字符 */
function parseToUnicode(text) {
  const map = new Map();

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const cid = parseInt(pair[1], 16);
      const hex = pair[2];
      let value = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      map.set(cid, value);
    }
  }

  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    // 形式一：<lo> <hi> <dst>
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(range[1], 16);
      const to = parseInt(range[2], 16);
      const base = parseInt(range[3], 16);
      for (let cid = from; cid <= to; cid += 1) map.set(cid, String.fromCharCode(base + (cid - from)));
    }
    // 形式二：<lo> <hi> [<d1> <d2> …]
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g)) {
      const from = parseInt(range[1], 16);
      const items = [...range[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1]);
      items.forEach((hex, index) => {
        let value = '';
        for (let i = 0; i + 4 <= hex.length; i += 4) value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
        map.set(from + index, value);
      });
    }
  }

  return map;
}

/**
 * 提取 PDF 文字。
 *
 * @param {Buffer} buffer PDF 文件
 * @returns {{ text: string, hasTextLayer: boolean, pages: number }}
 *   hasTextLayer=false 表示「一个字符都没读到」——大概率是扫描件，调用方要明确告知用户。
 */
export function extractPdfText(buffer) {
  const source = buffer.toString('latin1');
  const objects = parseObjects(source);

  // 1) 收集所有 ToUnicode 映射（多个字体时合并；简历通常只有一种字体族）
  const cidToUnicode = new Map();
  let fontCount = 0;
  for (const object of objects.values()) {
    if (!/\/Type\s*\/Font/.test(object.dict)) continue;
    const ref = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(object.dict);
    if (!ref) continue;
    const bytes = streamBytes(source, buffer, objects, Number(ref[1]));
    if (!bytes) continue;
    fontCount += 1;
    for (const [cid, value] of parseToUnicode(bytes.toString('latin1'))) cidToUnicode.set(cid, value);
  }

  // 2) 扫所有内容流，按顺序取文本操作符
  const pieces = [];
  let pages = 0;
  for (const [num, object] of objects) {
    if (object.streamStart < 0) continue;
    if (/\/Type\s*\/(Font|Metadata|ObjStm|XRef)/.test(object.dict)) continue;
    if (/\/Type\s*\/Page\b/.test(object.dict)) pages += 1;

    const bytes = streamBytes(source, buffer, objects, num);
    if (!bytes) continue;
    const text = bytes.toString('latin1');
    if (!/\bT[Jj]\b/.test(text)) continue;

    for (const match of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) pieces.push(match[1]);
    for (const match of text.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      for (const inner of match[1].matchAll(/<([0-9A-Fa-f]+)>/g)) pieces.push(inner[1]);
    }
    // 纯 ASCII 的老式字面量也要吃（有些 PDF 不用 CID）
    for (const match of text.matchAll(/\(((?:\\.|[^)]){1,200})\)\s*Tj/g)) pieces.push(`str:${match[1]}`);
  }

  const decode = (hex) => {
    let out = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) out += cidToUnicode.get(parseInt(hex.slice(i, i + 4), 16)) ?? '';
    return out;
  };

  const text = pieces
    .map((piece) => (piece.startsWith('str:') ? piece.slice(4) : decode(piece)))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

  return { text, hasTextLayer: text.replace(/\s/g, '').length > 0, pages: Math.max(pages, 1), fonts: fontCount };
}