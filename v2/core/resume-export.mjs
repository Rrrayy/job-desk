/**
 * core/resume-export.mjs —— 从 markdown 导出 md / html / docx（pdf 在服务端用浏览器打印）。
 *
 * 为什么 markdown 是唯一来源：四种导入都收敛到它，四种导出都从它渲染；
 * 这样「编辑一次，四种格式同时更新」，不会出现「Word 版和 PDF 版内容不一样」。
 */

import { markdownToDocx } from './docx.mjs';
import { findLayout, parseResume, renderLayout } from './resume-layouts.mjs';

/** 极简 markdown 渲染成 HTML（标题 / 列表 / 段落 / 粗体 / 代码）。 */
export function markdownToHtmlBody(markdown) {
  const escape = (text) =>
    String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const inline = (text) =>
    escape(text)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

  const out = [];
  let listOpen = false;

  const closeList = () => {
    if (listOpen) {
      out.push('</ul>');
      listOpen = false;
    }
  };

  for (const raw of String(markdown ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) {
      closeList();
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }

    const quote = /^>\s+(.*)$/.exec(line);
    if (quote) {
      closeList();
      out.push(`<blockquote>${inline(quote[1])}</blockquote>`);
      continue;
    }

    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return out.join('\n');
}

/**
 * 可打印的自包含 HTML。
 *
 * 版式按 A4 单栏：这是投递简历的事实标准，也是 ATS 最不容易读错的结构。
 */
export function markdownToHtml(markdown, { title = '简历', layout = 'classic' } = {}) {
  // 版式：先解析成结构化模型，再交给对应模板渲染（内容只有一份）
  return renderLayout(parseResume(markdown), layout, { title });
}

/** 旧的单栏渲染，保留给不做版式选择的调用方 */
function legacyMarkdownToHtml(markdown, { title = '简历' } = {}) {
  const body = markdownToHtmlBody(markdown);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${String(title).replace(/[<>]/g, '')}</title>
<style>
  @page { size: A4; margin: 16mm; }
  html { color-scheme: light; }
  body {
    margin: 0 auto;
    max-width: 190mm;
    font-family: "Songti SC", "SimSun", "Noto Serif CJK SC", serif;
    font-size: 13px;
    line-height: 1.72;
    color: #16181c;
    background: #fff;
  }
  h1 { font-size: 20px; margin: 0 0 6px; padding-bottom: 6px; border-bottom: 2px solid #16181c; }
  h2 { font-size: 15px; margin: 16px 0 6px; padding-bottom: 4px; border-bottom: 1px solid #cfcabf; }
  h3 { font-size: 13.5px; margin: 12px 0 4px; }
  p { margin: 4px 0; }
  ul { margin: 4px 0; padding-left: 18px; }
  li { margin: 2px 0; }
  strong { font-weight: 700; }
  code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
  blockquote { margin: 6px 0; padding: 6px 10px; border-left: 3px solid #b03a2b; background: #f7f4ee; }
  @media print { body { max-width: none; } }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

/**
 * 导出成指定格式。
 *
 * @param {string} markdown
 * @param {'md'|'html'|'docx'} format
 * @returns {{ buffer: Buffer, mime: string, ext: string }}
 *   pdf 不在这里做：它需要跑一次浏览器打印，放在服务端。
 */
export function exportResume(markdown, format, { title = '简历', layout = 'classic' } = {}) {
  const text = String(markdown ?? '');
  if (!text.trim()) throw new Error('简历内容为空，导出没有意义');

  if (format === 'md') {
    return { buffer: Buffer.from(text, 'utf8'), mime: 'text/markdown; charset=utf-8', ext: 'md' };
  }
  if (format === 'html') {
    return { buffer: Buffer.from(markdownToHtml(text, { title, layout }), 'utf8'), mime: 'text/html; charset=utf-8', ext: 'html' };
  }
  if (format === 'docx') {
    return {
      buffer: markdownToDocx(text),
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: 'docx',
    };
  }
  throw new Error(`不支持的导出格式：${format}（支持 md / html / docx / pdf）`);
}