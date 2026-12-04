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

import { readZip, writeZip } from './zip.mjs';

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