/**
 * core/resume-import.mjs —— 把用户上传的文件变成 markdown。
 *
 * 四种入口收敛到同一个出口（markdown），后面的编辑、导出、ATS 检查都只认 markdown。
 *
 * 保真度是分级的，界面上要如实说明（别让人以为 docx 能原样搬过来）：
 *   md     100%
 *   html   高（去标签，保留 h1-h3 / li / p 层级）
 *   docx   中高（段落与标题能读，表格/文本框/图片读不出）
 *   pdf    中（文字型可读；扫描件没有文字层，读不出）
 */

import { docxToMarkdown } from './docx.mjs';
import { extractPdfText } from './pdf-text.mjs';

/** 从文件名取扩展名（小写，不含点）。 */
export function extOf(name) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(name ?? ''));
  return match ? match[1].toLowerCase() : '';
}

/** HTML → markdown：只保留结构，样式一律丢弃。 */
export function htmlToMarkdown(html) {
  let text = String(html ?? '');

  // 去掉脚本、样式、注释
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');

  // 标题 / 列表 / 段落
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => `\n${'#'.repeat(Math.min(Number(level), 3))} ${stripTags(inner)}\n`);
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${stripTags(inner)}\n`);
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|tr|section|article)>/gi, '\n');
  text = text.replace(/<[^>]+>/g, '');

  return normalizeMarkdown(decodeEntities(text));
}

function stripTags(html) {
  return decodeEntities(String(html).replace(/<[^>]+>/g, '')).trim();
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 收掉多余空行与行尾空格。 */
export function normalizeMarkdown(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 把上传的文件转成 markdown。
 *
 * @param {{ name: string, buffer: Buffer }} file
 * @returns {{ markdown: string, format: string, notice: string }}
 *   notice 用来如实告知保真度或降级原因（例如「PDF 是扫描件」）。
 */
export function importToMarkdown(file) {
  const name = String(file?.name ?? '');
  const buffer = Buffer.isBuffer(file?.buffer) ? file.buffer : Buffer.from(file?.buffer ?? '');
  const ext = extOf(name);

  if (!buffer.length) throw new Error('这个文件是空的');

  if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
    return { markdown: normalizeMarkdown(buffer.toString('utf8')), format: ext, notice: '' };
  }

  if (ext === 'html' || ext === 'htm') {
    return {
      markdown: htmlToMarkdown(buffer.toString('utf8')),
      format: 'html',
      notice: 'HTML 只保留了标题、列表和段落，样式已丢弃。',
    };
  }

  if (ext === 'docx') {
    return {
      markdown: normalizeMarkdown(docxToMarkdown(buffer)),
      format: 'docx',
      notice: 'docx 只保留了文字与层级：表格、文本框里的内容读不出来。',
    };
  }

  if (ext === 'pdf') {
    const result = extractPdfText(buffer);
    if (!result.hasTextLayer) {
      throw new Error('这个 PDF 里没有文字层（可能是扫描件或图片），读不出内容。请改用 docx / md，或直接粘贴文字。');
    }
    return {
      markdown: normalizeMarkdown(result.text),
      format: 'pdf',
      notice: 'PDF 只拿到文字，段落和标题层级可能不准；多栏排版的顺序也可能乱，导入后请自己校对。',
    };
  }

  throw new Error(`不支持的文件类型：${ext ? `.${ext}` : '（没有扩展名）'}。支持 md / html / docx / pdf。`);
}