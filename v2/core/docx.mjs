/**
 * core/docx.mjs —— 零依赖读写 .docx。
 *
 * docx 本质是一个 zip（里面是 WordprocessingML）。Node 自带 zlib，
 * 所以只要手写 zip 容器就够了，不需要任何 npm 包。
 *
 * 能力边界（写清楚，别让人以为能保真）：
 * · 读：段落文字、标题级别（`w:pStyle` 是 Heading1/2/3 时算标题）
 * · 写：标题 / 正文 / 列表——**内容等价，不是像素还原**
 * · 表格、文本框、图片、批注一律不处理（读不出来，也不会写）
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';

// ── zip ────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** { name: Buffer|string } → zip Buffer */
export function writeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 文件名用 UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, end]);
}

/** zip Buffer → { name: Buffer } */
export function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('不是有效的 zip（docx 解包失败）');

  const count = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  const out = {};

  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLen = buffer.readUInt16LE(pointer + 28);
    const extraLen = buffer.readUInt16LE(pointer + 30);
    const commentLen = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLen).toString('utf8');

    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    out[name] = method === 0 ? Buffer.from(raw) : inflateRawSync(raw);

    pointer += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ── docx → markdown ────────────────────────────────────

const XML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

function decodeXml(text) {
  return String(text).replace(/&(amp|lt|gt|quot|apos);/g, (match) => XML_ENTITIES[match]);
}

/** 把 WordprocessingML 拆成段落，每段带上「是几级标题」。 */
export function parseDocumentsXml(xml) {
  const paragraphs = [];
  for (const block of String(xml).matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
    const body = block[0];
    const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(body)?.[1] ?? '';
    const level = /^Heading(\d)$/i.exec(style)?.[1];
    const isList = /<w:numPr\b/.test(body) || /ListParagraph|ListBullet|ListNumber/i.test(style);
    const text = [...body.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXml(m[1])).join('');
    if (!text.trim()) continue;
    paragraphs.push({ text: text.replace(/\s+/g, ' ').trim(), level: level ? Number(level) : 0, isList });
  }
  return paragraphs;
}

/** docx Buffer → markdown */
export function docxToMarkdown(buffer) {
  const entries = readZip(buffer);
  const xml = entries['word/document.xml'];
  if (!xml) throw new Error('这个 docx 里没有 word/document.xml，可能不是 Word 文件');

  const paragraphs = parseDocumentsXml(xml.toString('utf8'));
  if (!paragraphs.length) throw new Error('docx 里读不到文字（可能全是图片或表格）');

  const lines = [];
  for (const item of paragraphs) {
    // 我们自己写出的列表会用「• 」开头；读回来要还原成 markdown 的 `- `
    const bullet = /^[•·]\s+(.*)$/.exec(item.text);
    if (item.level) lines.push(`${'#'.repeat(Math.min(item.level, 3))} ${item.text}`);
    else if (bullet) lines.push(`- ${bullet[1]}`);
    else if (item.isList) lines.push(`- ${item.text}`);
    else lines.push(item.text);
  }
  return `${lines.join('\n')}\n`;
}

// ── markdown → docx ────────────────────────────────────

const escapeXml = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** markdown（标题 / 列表 / 段落）→ docx Buffer */
export function markdownToDocx(markdown) {
  const body = [];
  for (const raw of String(markdown).split('\n')) {
    const line = raw.trim();
    if (!line) continue;

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      body.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(heading[2])}</w:t></w:r></w:p>`,
      );
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      body.push(`<w:p><w:r><w:t xml:space="preserve">• ${escapeXml(bullet[1])}</w:t></w:r></w:p>`);
      continue;
    }

    const numbered = /^(\d+)[.、]\s+(.*)$/.exec(line);
    if (numbered) {
      body.push(`<w:p><w:r><w:t xml:space="preserve">${numbered[1]}. ${escapeXml(numbered[2])}</w:t></w:r></w:p>`);
      continue;
    }

    body.push(`<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`);
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
${body.join('\n')}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>
  </w:body>
</w:document>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="21"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="23"/></w:rPr></w:style>
</w:styles>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return writeZip({
    '[Content_Types].xml': contentTypes,
    '_rels/.rels': rootRels,
    'word/document.xml': documentXml,
    'word/styles.xml': styles,
    'word/_rels/document.xml.rels': docRels,
  });
}