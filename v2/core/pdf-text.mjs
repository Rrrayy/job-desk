/**
 * core/pdf-text.mjs —— 从 PDF 里把文字读出来（零依赖）。
 *
 * 为什么需要：PDF 里的文字**不是明文**。浏览器/Word 生成的中文 PDF 用字体子集，
 * 文字被编码成字形编号，必须解析 ToUnicode CMap 才能还原成汉字。
 *
 * ## 两个必须按「字体」处理的地方（踩过）
 *
 * 1. **不能把所有字体的 CMap 合成一张表**：不同字体的编号会撞车，
 *    结果就是「林知远」读成「服知远」。必须按 `/F1 Tf` 切换当前字体。
 * 2. **字形码宽度不统一**：CID 字体每个字形 2 字节（4 位十六进制），
 *    简单字体 1 字节（2 位十六进制）。按单一宽度解会整篇读空。
 *
 * 能力边界：
 * · ✅ 文字型 PDF（Chrome / Word / LaTeX 导出的都算）
 * · ❌ 扫描件（纯图片）：没有文字层，调用方必须明确告知用户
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

/** 解析 ToUnicode CMap：字形码 → 字符 */
function parseToUnicode(text) {
  const map = new Map();

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const code = parseInt(pair[1], 16);
      const hex = pair[2];
      let value = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) value += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      map.set(code, value);
    }
  }

  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(range[1], 16);
      const to = parseInt(range[2], 16);
      const base = parseInt(range[3], 16);
      for (let code = from; code <= to; code += 1) map.set(code, String.fromCharCode(base + (code - from)));
    }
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

/** 一个字体表：map + 字形码宽度（由最大键推断） */
function makeCodec(map) {
  const maxCode = map.size ? Math.max(...map.keys()) : 0;
  const width = maxCode > 255 ? 4 : 2;
  return {
    map,
    width,
    decode(hex) {
      let out = '';
      for (let i = 0; i + width <= hex.length; i += width) {
        out += map.get(parseInt(hex.slice(i, i + width), 16)) ?? '';
      }
      return out;
    },
  };
}

/**
 * 提取 PDF 文字。
 *
 * @param {Buffer} buffer
 * @returns {{ text: string, hasTextLayer: boolean, pages: number, fonts: number }}
 *   hasTextLayer=false 表示一个字符都没读到 —— 大概率扫描件，调用方要明确告知用户。
 */
export function extractPdfText(buffer) {
  const source = buffer.toString('latin1');
  const objects = parseObjects(source);

  // 1) 每个字体对象各自的 CMap
  const codecByFontNum = new Map();
  for (const [num, object] of objects) {
    if (!/\/Type\s*\/Font/.test(object.dict)) continue;
    const ref = /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(object.dict);
    if (!ref) continue;
    const bytes = streamBytes(source, buffer, objects, Number(ref[1]));
    if (!bytes) continue;
    codecByFontNum.set(num, makeCodec(parseToUnicode(bytes.toString('latin1'))));
  }

  // 2) 字体名（/F1…）→ 字体对象编号：从 Resources 的 /Font 字典里找
  const codecByName = new Map();
  for (const object of objects.values()) {
    const fontDict = /\/Font\s*<<([\s\S]*?)>>/.exec(object.dict);
    if (!fontDict) continue;
    for (const pair of fontDict[1].matchAll(/\/([A-Za-z0-9]+)\s+(\d+)\s+0\s+R/g)) {
      const codec = codecByFontNum.get(Number(pair[2]));
      if (codec) codecByName.set(pair[1], codec);
    }
  }

  // 兜底：认不出字体名时用「唯一可信」的那套（只有一个字体时不会串码）
  const soloCodec = codecByFontNum.size === 1 ? [...codecByFontNum.values()][0] : null;

  // 3) 扫内容流，按 Tf 切换当前字体
  const pieces = [];
  let pages = 0;
  let currentCodec = soloCodec;

  for (const [num, object] of objects) {
    if (object.streamStart < 0) continue;
    if (/\/Type\s*\/(Font|Metadata|ObjStm|XRef)/.test(object.dict)) continue;
    if (/\/Type\s*\/Page\b/.test(object.dict)) pages += 1;

    const bytes = streamBytes(source, buffer, objects, num);
    if (!bytes) continue;
    const text = bytes.toString('latin1');
    if (!/\bT[Jj]\b/.test(text)) continue;

    // 按 PDF 绘制顺序读取字体、坐标和文字，尽量恢复真实换行。
    const number = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)';
    const tokenRe = new RegExp([
      `\\/([A-Za-z0-9]+)\\s+${number}\\s+Tf`,
      `(${number})\\s+(${number})\\s+Td`,
      `(${number})\\s+(${number})\\s+TD`,
      `(${number})\\s+(${number})\\s+(${number})\\s+(${number})\\s+(${number})\\s+(${number})\\s+Tm`,
      `(${number})\\s+TL`,
      `(T\\*)`,
      `<([0-9A-Fa-f]+)>\\s*Tj`,
      `\\[((?:[^\\]])*?)\\]\\s*TJ`,
      `\\(((?:\\\\.|[^)])*)\\)\\s*Tj`,
    ].join('|'), 'g');
    let match;
    let text_y = null;
    let text_leading = 0;
    let previous_text_y = null;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match[1]) {
        const codec = codecByName.get(match[1]);
        if (codec) currentCodec = codec;
        continue;
      }
      if (match[2] && match[3]) {
        text_y = (text_y ?? 0) + Number(match[3]);
        continue;
      }
      if (match[4] && match[5]) {
        text_y = (text_y ?? 0) + Number(match[5]);
        text_leading = -Number(match[5]);
        continue;
      }
      if (match[6] && match[11]) {
        text_y = Number(match[11]);
        continue;
      }
      if (match[12]) {
        text_leading = Number(match[12]);
        continue;
      }
      if (match[13]) {
        if (text_y !== null) text_y -= text_leading;
        continue;
      }

      let value = '';
      if (match[14]) {
        value = currentCodec ? currentCodec.decode(match[14]) : '';
      } else if (match[15]) {
        value = [...match[15].matchAll(/<([0-9A-Fa-f]+)>/g)].map((inner) => currentCodec ? currentCodec.decode(inner[1]) : '').join('');
      } else if (match[16]) {
        value = match[16].replace(/\\([()\\])/g, '$1');
      }
      if (!value) continue;
      if (text_y !== null && previous_text_y !== null && Math.abs(text_y - previous_text_y) > 0.5) pieces.push('\n');
      pieces.push(value);
      if (text_y !== null) previous_text_y = text_y;
    }
  }

  // NFKC：有些 PDF 把「目」编码成康熙部首（U+2F6C），不归一化会变成「⽬」，
  // ATS 按字匹配时就会漏。归一化后是正常汉字。
  const text = pieces
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .normalize('NFKC')
    .trim();

  return {
    text,
    hasTextLayer: text.replace(/\s/g, '').length > 0,
    pages: Math.max(pages, 1),
    fonts: codecByFontNum.size,
  };
}
