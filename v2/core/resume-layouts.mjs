/**
 * core/resume-layouts.mjs —— 简历版式。
 *
 * ## 为什么要有这一层
 *
 * 之前只有一种排版：单栏、宋体、细线分节。内容再好，看起来也只有一种样子。
 * 真实产品（求职方舟、超级简历、WonderCV）都是「内容一份 + 版式多套」：
 * 用户填一次内容，换模板只换壳。这里也是这个结构：
 *
 *   markdown（唯一内容来源） → parseResume() → 结构化模型 → renderLayout(模型, 版式) → HTML
 *
 * ## 一条必须说清的取舍
 *
 * 双栏/侧边栏好看，但 **ATS 解析会按视觉顺序读，容易串行**。
 * 所以每个版式都带 `atsSafe` 标记，投递建议用单栏；双栏留给打印/邮件附件场景。
 */

/** 版式清单：key 用于存储，label 给人看。 */
export const RESUME_LAYOUTS = [
  {
    key: 'classic',
    label: '经典单栏',
    note: '最稳：细线分节、左对齐。ATS 友好，投递默认用这个。',
    atsSafe: true,
    accent: '#1c1f23',
  },
  {
    key: 'accent',
    label: '单栏带强调色',
    note: '单栏 + 一处强调色（标题下的短横线）。比经典版有辨识度，仍然 ATS 友好。',
    atsSafe: true,
    accent: '#b03a2b',
  },
  {
    key: 'timeline',
    label: '时间轴单栏',
    note: '每条经历左侧一条竖线 + 圆点。适合项目/实习多的简历。',
    atsSafe: true,
    accent: '#1c1f23',
  },
  {
    key: 'sidebar',
    label: '双栏（左窄栏）',
    note: '左栏放联系方式与技能，右栏放经历。好看，但 ATS 可能读串行 —— 投递慎用。',
    atsSafe: false,
    accent: '#1c1f23',
  },
  {
    key: 'compact',
    label: '紧凑单页',
    note: '字号和行距收紧，把内容压进一页。适合经历多、又不想删的简历。',
    atsSafe: true,
    accent: '#1c1f23',
  },
];

export function findLayout(key) {
  return RESUME_LAYOUTS.find((item) => item.key === key) ?? RESUME_LAYOUTS[0];
}

const escapeHtml = (text) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const inline = (text) =>
  escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

/**
 * Markdown → 结构化简历模型。
 *
 * 只认简历会用到的那几种结构：一级标题（姓名）、二级标题（分区）、
 * 三级标题（条目）、无序列表（要点）、普通段落（副标题/联系方式）。
 */
export function parseResume(markdown) {
  const lines = String(markdown ?? '').split('\n');
  const model = {
    name: '',
    subtitleLines: [],
    contacts: [],
    sections: [],
  };

  let currentSection = null;
  let currentItem = null;

  const flushItem = () => {
    if (currentItem && currentSection) {
      currentSection.items.push(currentItem);
      currentItem = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1) {
      model.name = h1[1].trim();
      continue;
    }

    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2) {
      flushItem();
      currentSection = { heading: h2[1].trim(), items: [] };
      model.sections.push(currentSection);
      continue;
    }

    const h3 = /^###\s+(.*)$/.exec(line);
    if (h3) {
      if (!currentSection) {
        currentSection = { heading: '', items: [] };
        model.sections.push(currentSection);
      }
      flushItem();
      currentItem = { title: h3[1].trim(), meta: '', bullets: [] };
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (currentItem) currentItem.bullets.push(bullet[1].trim());
      else if (currentSection) {
        // 分区下直接列要点：当成一个无标题条目
        if (!currentItem) currentItem = { title: '', meta: '', bullets: [] };
        currentItem.bullets.push(bullet[1].trim());
      }
      continue;
    }

    const quote = /^>\s+(.*)$/.exec(line);
    if (quote) {
      if (currentItem) currentItem.meta = quote[1].trim();
      else if (currentSection) currentSection.note = quote[1].trim();
      else model.subtitleLines.push(quote[1].trim());
      continue;
    }

    // 普通段落：头部算副标题/联系方式，条目里算 meta，分区里算说明
    if (!model.name && !model.sections.length) {
      model.subtitleLines.push(line);
    } else if (currentItem) {
      currentItem.meta = currentItem.meta ? `${currentItem.meta}　${line}` : line;
    } else if (currentSection) {
      currentSection.note = currentSection.note ? `${currentSection.note}　${line}` : line;
    } else {
      model.subtitleLines.push(line);
    }
  }

  flushItem();

  // 联系方式：把「手机 / 邮箱 / 城市」这类短行从副标题里挑出来
  const contactPattern = /[@|·]|1[3-9]\d{9}|电话|邮箱|微信|GitHub|github/;
  const rest = [];
  for (const line of model.subtitleLines) {
    if (contactPattern.test(line)) model.contacts.push(line);
    else rest.push(line);
  }
  model.subtitleLines = rest;

  return model;
}

/** 通用区块：标题 + 条目 */
function renderItems(section, { variant = 'plain' } = {}) {
  const parts = [];
  for (const item of section.items) {
    if (!item.title && !item.bullets.length) continue;
    if (item.title) {
      parts.push(
        `<div class="entry"><div class="entry-head"><span class="entry-title">${inline(item.title)}</span>` +
          `${item.meta ? `<span class="entry-meta">${inline(item.meta)}</span>` : ''}</div>` +
          `${item.bullets.length ? `<ul>${item.bullets.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>` : ''}</div>`,
      );
    } else {
      parts.push(`<ul class="flat">${item.bullets.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>`);
    }
  }
  if (variant === 'timeline' && !parts.length && section.note) {
    parts.push(`<p class="note">${inline(section.note)}</p>`);
  }
  return parts.join('\n');
}

/** 头部：姓名 + 副标题 + 联系方式 */
function renderHead(model, { align = 'left' } = {}) {
  return `<header class="head head-${align}">
  <h1>${inline(model.name || '姓名')}</h1>
  ${model.subtitleLines.length ? `<p class="subtitle">${model.subtitleLines.map(inline).join('　·　')}</p>` : ''}
  ${model.contacts.length ? `<p class="contacts">${model.contacts.map(inline).join('　|　')}</p>` : ''}
</header>`;
}

/**
 * 内容 → 完整 HTML。
 *
 * @param {object} model parseResume() 的结果
 * @param {string} layoutKey
 * @param {{ title?: string }} [opts]
 */
export function renderLayout(model, layoutKey = 'classic', { title = '简历' } = {}) {
  const layout = findLayout(layoutKey);

  // 双栏：把「技能/证书/语言/联系方式」这类短分区挪到侧栏
  const sideKeys = /技能|证书|语言|荣誉|奖项|联系方式|个人信息/i;
  const isSidebar = layout.key === 'sidebar';
  const sideSections = isSidebar ? model.sections.filter((s) => sideKeys.test(s.heading)) : [];
  const mainSections = isSidebar ? model.sections.filter((s) => !sideKeys.test(s.heading)) : model.sections;

  const sectionHtml = (sections, variant) =>
    sections
      .map(
        (section) => `<section class="sec">
  <h2>${inline(section.heading)}</h2>
  ${section.note ? `<p class="note">${inline(section.note)}</p>` : ''}
  ${renderItems(section, { variant })}
</section>`,
      )
      .join('\n');

  const body = isSidebar
    ? `<div class="columns">
  <aside class="side">
    ${renderHead(model, { align: 'left' })}
    ${sectionHtml(sideSections, 'plain')}
  </aside>
  <main class="main">
    ${sectionHtml(mainSections, 'plain')}
  </main>
</div>`
    : layout.key === 'timeline'
      ? `${renderHead(model)}
${sectionHtml(mainSections, 'timeline')}`
      : `${renderHead(model, { align: layout.key === 'accent' ? 'accent' : 'left' })}
${sectionHtml(mainSections, 'plain')}`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>${layoutCss(layout)}</style>
</head>
<body class="layout-${layout.key}">
${body}
</body>
</html>`;
}

/** 各版式的 CSS。共用一套排版基线，只改布局骨架与强调处。 */
function layoutCss(layout) {
  const accent = layout.accent;
  const base = `
  @page { size: A4; margin: 15mm 16mm; }
  html { color-scheme: light; }
  body {
    margin: 0 auto;
    max-width: 190mm;
    font-family: "Songti SC", "SimSun", "Noto Serif CJK SC", serif;
    font-size: 12.6px;
    line-height: 1.66;
    color: #17191d;
    background: #fff;
    padding: 6mm 0;
  }
  h1 { font-size: 21px; margin: 0 0 4px; letter-spacing: 0.02em; }
  h2 { font-size: 13.5px; margin: 15px 0 6px; }
  .subtitle { margin: 0 0 2px; color: #3c4148; }
  .contacts { margin: 2px 0 0; color: #4a5057; font-size: 12px; }
  .entry { margin: 0 0 8px; }
  .entry-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .entry-title { font-weight: 620; }
  .entry-meta { color: #5b6168; font-size: 11.6px; }
  ul { margin: 3px 0 0; padding-left: 17px; }
  li { margin: 2px 0; }
  li::marker { color: #8d939a; }
  .note { margin: 3px 0; color: #5b6168; }
  code { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; }
  @media print { body { max-width: none; padding: 0; } }
`;

  if (layout.key === 'classic') {
    return `${base}
  h1 { padding-bottom: 6px; border-bottom: 2px solid #17191d; }
  h2 { padding-bottom: 3px; border-bottom: 1px solid #cfcabf; letter-spacing: 0.06em; }`;
  }

  if (layout.key === 'accent') {
    return `${base}
  h1 { padding-bottom: 6px; border-bottom: 2px solid ${accent}; }
  h1::after { content: ""; display: block; width: 34px; height: 3px; background: ${accent}; margin-top: 6px; }
  h2 { color: ${accent}; letter-spacing: 0.06em; }
  h2::before { content: "— "; color: ${accent}; }
  .entry-title strong { color: ${accent}; }`;
  }

  if (layout.key === 'timeline') {
    return `${base}
  h1 { padding-bottom: 6px; border-bottom: 2px solid #17191d; }
  h2 { letter-spacing: 0.06em; border-left: 3px solid #17191d; padding-left: 8px; }
  .sec { position: relative; }
  .entry { position: relative; padding-left: 16px; border-left: 1px solid #d8d3c8; margin-left: 3px; }
  .entry::before {
    content: ""; position: absolute; left: -3.5px; top: 0.62em;
    width: 6px; height: 6px; border-radius: 50%; background: ${accent};
  }
  .entry:last-child { border-left-color: transparent; }`;
  }

  if (layout.key === 'sidebar') {
    return `${base}
  body { padding: 0; }
  .columns { display: grid; grid-template-columns: 62mm minmax(0, 1fr); gap: 0; }
  .side { background: #f4f1ea; padding: 10mm 7mm; }
  .main { padding: 10mm 8mm; }
  .side h1 { font-size: 19px; border-bottom: 2px solid ${accent}; padding-bottom: 6px; }
  .side h2 { font-size: 12px; color: ${accent}; letter-spacing: 0.08em; margin-top: 13px; }
  .main h2 { font-size: 13.5px; padding-bottom: 3px; border-bottom: 1px solid #cfcabf; }
  .side .entry-title { display: block; }
  .side ul { padding-left: 14px; }
  @media print { .columns { grid-template-columns: 62mm minmax(0, 1fr); } }`;
  }

  // compact
  return `${base}
  body { font-size: 11.8px; line-height: 1.5; }
  h1 { font-size: 19px; padding-bottom: 4px; border-bottom: 1.5px solid #17191d; }
  h2 { font-size: 12.6px; margin: 10px 0 4px; padding-bottom: 2px; border-bottom: 1px solid #ded9cf; }
  .entry { margin-bottom: 5px; }
  ul { margin-top: 2px; padding-left: 15px; }
  li { margin: 1px 0; }`;
}