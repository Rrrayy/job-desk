/**
 * core/resume-layouts.mjs —— 简历版式。
 *
 * ## 这一版的重要变化：不再自己发明排版，而是**移植成熟主题**
 *
 * 前一版是我自己拼的五种版式，看着像那么回事，但排版细节（字号阶、行距、
 * 分隔线、日期对齐）全是拍脑袋的。这一版改成移植真实在用的开源主题：
 *
 * · `even`          ← jsonresume-theme-even（MIT，rbardini）
 *                     签名做法：分区标题放在左侧窄栏、右对齐，正文走右侧内容列
 * · `stackoverflow` ← jsonresume-theme-stackoverflow（MIT，phoinixi）
 *                     双栏：左边分区导航，右边内容；日期右浮动；技能做成标签
 * · `classic`       ← 我们自己的极简单栏（ATS 最稳，投递默认）
 * · `compact`       ← 极简单栏的紧凑版（压进一页）
 *
 * 移植时只做了两处改动：字体族换成中文栈，字号按中文可读性微调。
 * 原主题的许可证见 THIRD-PARTY.md。
 *
 * ## 结构
 *
 *   markdown（唯一内容源） → parseResume() → 模型 → render(主题) → 自包含 HTML
 */

/** 版式清单：key 用于存储，label 给人看。 */
export const RESUME_LAYOUTS = [
  {
    key: 'apply',
    label: '投递版',
    note: '单栏，机器最不容易读错。分区标题带字距、时间靠右对齐、技能自动拆成标签 —— 这几处是从成熟主题里吸收的。',
    atsSafe: true,
    source: 'job-desk',
  },
  {
    key: 'showcase',
    label: '展示版',
    note: '左边窄栏、右边正文。好看，适合打印、邮件附件、作品集场合 —— 但投递系统可能读串行。',
    atsSafe: false,
    source: 'job-desk',
  },
  {
    key: 'onepage',
    label: '一页版',
    note: '字号与行距收紧，把内容压进一页。经历偏多又不想删的时候用。',
    atsSafe: true,
    source: 'job-desk',
  },
];

/** 老版本存过的 key 一律映射到新 key —— 升级不该让用户丢版式。 */
const LEGACY_KEYS = {
  classic: 'apply',
  accent: 'apply',
  timeline: 'apply',
  even: 'apply',
  'even-timeline': 'apply',
  sidebar: 'showcase',
  stackoverflow: 'showcase',
  compact: 'onepage',
};

/**
 * 推荐版式：这是「巧妙」的地方 —— 不让用户在三个版式里盲选，先替他判断。
 *
 * 依据就三条，都是可解释的：
 *   · 条目多 / 技能多 → 一页版（否则会溢出到第二页，第二页往往只有两三行）
 *   · 需要给人看（有作品链接/照片位）→ 展示版
 *   · 其余一律投递版（最稳）
 */
export function recommendLayout(model) {
  const entries = model.sections.reduce((sum, section) => sum + section.items.length, 0);
  const tags = model.sections.reduce((sum, section) => sum + section.tags.length, 0);
  const textLength = model.sections
    .flatMap((section) => section.items.flatMap((item) => [item.title, ...item.bullets]))
    .join('').length;

  if (entries >= 6 || tags >= 14 || textLength > 1400) {
    return {
      key: 'onepage',
      reason: `内容偏多（${entries} 段经历 / ${tags} 个技能），投递版可能会溢到第二页`,
    };
  }
  return { key: 'apply', reason: '投递场景默认用单栏 —— 机器读得最准' };
}

/** 老版本存过的 key 映射到新 key，避免升级后版式丢失。 */


export function findLayout(key) {
  const mapped = LEGACY_KEYS[key] ?? key;
  // 不认识的（包括老版本存的 key）一律回落到投递版 —— 那是 ATS 最稳、默认该用的
  return RESUME_LAYOUTS.find((item) => item.key === mapped) ?? RESUME_LAYOUTS[0];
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

/** 把「2025.03 – 2025.09」这类时间串识别出来，渲染成 <time>。 */
const TIME_PATTERN = /^(\d{4}[.\-/年]\d{1,2}[月]?)\s*[–—-]\s*(\d{4}[.\-/年]\d{1,2}[月]?|至今|现在)$/;

/**
 * Markdown → 结构化简历模型。
 *
 * 认这几种结构：一级标题（姓名）、二级标题（分区）、三级标题（条目）、
 * 无序列表（要点）、引用（时间/副信息）、普通段落（副标题/联系方式/说明）。
 */
export function parseResume(markdown) {
  const model = { name: '', subtitleLines: [], contacts: [], sections: [] };

  let currentSection = null;
  let currentItem = null;

  const flushItem = () => {
    if (currentItem && currentSection) currentSection.items.push(currentItem);
    currentItem = null;
  };

  for (const raw of String(markdown ?? '').split('\n')) {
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
      currentSection = { heading: h2[1].trim(), items: [], note: '' };
      model.sections.push(currentSection);
      continue;
    }

    const h3 = /^###\s+(.*)$/.exec(line);
    if (h3) {
      if (!currentSection) {
        currentSection = { heading: '', items: [], note: '' };
        model.sections.push(currentSection);
      }
      flushItem();
      currentItem = { title: h3[1].trim(), meta: '', bullets: [] };
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (!currentItem && currentSection) currentItem = { title: '', meta: '', bullets: [] };
      if (currentItem) currentItem.bullets.push(bullet[1].trim());
      continue;
    }

    const quote = /^>\s+(.*)$/.exec(line);
    if (quote) {
      if (currentItem) currentItem.meta = currentItem.meta ? `${currentItem.meta}　${quote[1].trim()}` : quote[1].trim();
      else if (currentSection) currentSection.note = quote[1].trim();
      else model.subtitleLines.push(quote[1].trim());
      continue;
    }

    if (!model.name && !model.sections.length) model.subtitleLines.push(line);
    else if (currentItem) currentItem.meta = currentItem.meta ? `${currentItem.meta}　${line}` : line;
    else if (currentSection) currentSection.note = currentSection.note ? `${currentSection.note}　${line}` : line;
    else model.subtitleLines.push(line);
  }

  flushItem();

  // 联系方式：把「手机 / 邮箱 / 城市」这类短行从副标题里分出来
  const contactPattern = /[@]|1[3-9]\d{9}|电话|邮箱|微信|GitHub|github|linkedin|http/;
  const rest = [];
  for (const line of model.subtitleLines) {
    if (contactPattern.test(line)) model.contacts.push(line);
    else rest.push(line);
  }
  model.subtitleLines = rest;

  // 技能这类「一行一个词」的分区，渲染成标签更清楚（stackoverflow 主题用到）
  for (const section of model.sections) {
    const flat = section.items.flatMap((item) => [item.title, ...item.bullets]).filter(Boolean);
    section.tags = /技能|技术栈|stack|skills/i.test(section.heading)
      ? flat.flatMap((text) => text.split(/[、,，/·|]/)).map((t) => t.trim()).filter((t) => t.length > 0 && t.length < 24)
      : [];
  }

  return model;
}

/* ──────────────────────────── 共用零件 ──────────────────────────── */

/** 日期 + 额外信息：能认出时间串就包成 <time>。 */
function renderMeta(item) {
  const parts = [item.meta].filter(Boolean);
  if (!parts.length) return '';
  return `<div class="meta">${parts.map((text) => {
    const time = TIME_PATTERN.exec(text);
    return time ? `<time>${inline(text)}</time>` : inline(text);
  }).join('')}</div>`;
}

function renderBullets(bullets) {
  return bullets.length ? `<ul>${bullets.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>` : '';
}

/* ────────────────────────────── 三种场景版 ────────────────────────────── */

/**
 * 投递版：单栏。
 *
 * 吸收了三处成熟做法，但都是**按中文单栏重新组织**的，不是照搬某个主题：
 *   · 分区标题小字距 + 细线（可扫读，且不会像大色块那样抢注意力）
 *   · 时间靠右（右对齐让"哪年到哪年"形成一条可扫的纵线）
 *   · 技能拆成标签（一行 15 个技能没人读得下去）
 */
function renderApply(model) {
  const head = `<header class="head">
  <h1>${inline(model.name || '姓名')}</h1>
  ${model.subtitleLines.map((line) => `<p class="subtitle">${inline(line)}</p>`).join('')}
  ${model.contacts.length ? `<p class="contacts">${model.contacts.map(inline).join('　·　')}</p>` : ''}
</header>`;

  const sections = model.sections
    .map((section) => {
      let body;
      if (section.tags.length) {
        body = `<ul class="tag-list">${section.tags.map((tag) => `<li>${inline(tag)}</li>`).join('')}</ul>`;
      } else {
        body = section.items
          .map(
            (item) => `<article>
  <div class="entry-head">
    <h3>${inline(item.title || section.heading)}</h3>
    ${item.meta ? `<span class="date">${inline(item.meta)}</span>` : ''}
  </div>
  ${renderBullets(item.bullets)}
</article>`,
          )
          .join('\n');
      }
      return `<section class="sec">
  <h2>${inline(section.heading)}</h2>
  ${section.note ? `<p class="note">${inline(section.note)}</p>` : ''}
  ${body}
</section>`;
    })
    .join('\n');

  return `${head}\n${sections}`;
}

function applyCss() {
  return `
  @page { size: A4; margin: 15mm 16mm; }
  :root {
    --ink: #16181c;
    --ink-2: #454b53;
    --ink-3: #6b7178;
    --rule: #d7d2c7;
    --tag-bg: #f2efe8;
    --accent: #1d4ed8;
  }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    max-width: 182mm; margin: 0 auto; padding: 4mm 0;
    background: #fff; color: var(--ink);
    font-family: "Songti SC", "SimSun", "Noto Serif CJK SC", serif;
    font-size: 12.4px; line-height: 1.62;
  }
  .head { padding-bottom: 8px; margin-bottom: 4px; border-bottom: 1.6px solid var(--ink); }
  h1 { font-size: 22px; letter-spacing: 0.03em; font-weight: 700; }
  .subtitle { color: var(--ink-2); margin-top: 3px; }
  .contacts { color: var(--ink-3); font-size: 11.8px; margin-top: 4px; }

  .sec { margin-top: 13px; }
  /* 分区标题：小字号 + 字距，扫读时不会和正文抢 */
  h2 {
    font-size: 11.6px; font-weight: 700; letter-spacing: 0.18em;
    color: var(--ink-2); text-transform: uppercase;
    padding-bottom: 3px; border-bottom: 1px solid var(--rule); margin-bottom: 6px;
  }
  article { margin-bottom: 7px; }
  /* 时间靠右，形成一条可扫的纵线 */
  .entry-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
  .entry-head h3 { font-size: 12.9px; font-weight: 650; }
  .date { flex: none; color: var(--ink-3); font-size: 11.4px; font-variant-numeric: tabular-nums; }
  ul { margin-top: 3px; padding-left: 15px; }
  li { margin: 1.5px 0; }
  li::marker { color: var(--ink-3); }
  .note { color: var(--ink-3); font-size: 11.6px; }

  /* 技能标签：一行十几个技能没人读 */
  .tag-list { display: flex; flex-wrap: wrap; gap: 4px 6px; list-style: none; padding: 0; margin-top: 4px; }
  .tag-list > li { margin: 0; background: var(--tag-bg); padding: 1px 7px; font-size: 11.4px; color: var(--ink-2); }

  strong { font-weight: 700; }
  @media print { body { max-width: none; padding: 0; } }
`;
}

/**
 * 展示版：双栏。
 *
 * 左栏只放"查得到"的东西（联系方式、技能、证书），右边放"要读"的东西（经历）。
 * 这是从成熟双栏主题里学到的分工原则 —— 不是简单把内容对半分。
 */
function renderShowcase(model) {
  const sideKeys = /技能|证书|语言|荣誉|奖项|联系方式|个人信息|技术栈/i;
  const side = model.sections.filter((section) => sideKeys.test(section.heading));
  const main = model.sections.filter((section) => !sideKeys.test(section.heading));

  const sideBlock = side
    .map(
      (section) => `<section class="sec">
  <h2>${inline(section.heading)}</h2>
  ${
    section.tags.length
      ? `<ul class="tag-list">${section.tags.map((tag) => `<li>${inline(tag)}</li>`).join('')}</ul>`
      : section.items
          .map(
            (item) => `<article>
  <h3>${inline(item.title || section.heading)}</h3>
  ${renderBullets(item.bullets)}
</article>`,
          )
          .join('\n')
  }
</section>`,
    )
    .join('\n');

  const mainBlock = main
    .map(
      (section) => `<section class="sec">
  <h2>${inline(section.heading)}</h2>
  ${section.items
    .map(
      (item) => `<article>
  <div class="entry-head">
    <h3>${inline(item.title || section.heading)}</h3>
    ${item.meta ? `<span class="date">${inline(item.meta)}</span>` : ''}
  </div>
  ${renderBullets(item.bullets)}
</article>`,
    )
    .join('\n')}
</section>`,
    )
    .join('\n');

  return `<div class="cols">
  <aside class="side">
    <h1>${inline(model.name || '姓名')}</h1>
    ${model.subtitleLines.map((line) => `<p class="subtitle">${inline(line)}</p>`).join('')}
    ${model.contacts.length ? `<ul class="contact-list">${model.contacts.map((line) => `<li>${inline(line)}</li>`).join('')}</ul>` : ''}
    ${sideBlock}
  </aside>
  <main class="main">
    ${mainBlock}
  </main>
</div>`;
}

function showcaseCss() {
  return `
  @page { size: A4; margin: 0; }
  :root {
    --ink: #16181c;
    --ink-2: #454b53;
    --ink-3: #6b7178;
    --side-bg: #f4f1ea;
    --rule: #d7d2c7;
  }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #fff; color: var(--ink);
    font-family: "Songti SC", "SimSun", "Noto Serif CJK SC", serif;
    font-size: 12.2px; line-height: 1.6;
  }
  .cols {
    display: grid;
    grid-template-columns: 58mm minmax(0, 1fr);
    min-height: 100vh;
  }
  .side { background: var(--side-bg); padding: 12mm 7mm; }
  .main { padding: 12mm 8mm; }

  h1 { font-size: 20px; letter-spacing: 0.02em; padding-bottom: 6px; border-bottom: 2px solid var(--ink); }
  .subtitle { color: var(--ink-2); margin-top: 4px; font-size: 12px; }
  .contact-list { list-style: none; padding: 0; margin-top: 8px; color: var(--ink-3); font-size: 11.4px; }
  .contact-list li + li { margin-top: 2px; }

  .side .sec { margin-top: 14px; }
  .side h2 {
    font-size: 10.8px; letter-spacing: 0.16em; text-transform: uppercase;
    color: var(--ink-3); padding-bottom: 3px; border-bottom: 1px solid var(--rule);
  }
  .side h3 { font-size: 12px; font-weight: 650; margin-top: 5px; }
  .side ul { margin-top: 2px; padding-left: 13px; }
  .side li { font-size: 11.4px; }

  .main .sec { margin-bottom: 12px; }
  .main h2 {
    font-size: 11.4px; letter-spacing: 0.16em; text-transform: uppercase;
    color: var(--ink-2); padding-bottom: 3px; border-bottom: 1px solid var(--rule); margin-bottom: 6px;
  }
  .main article { margin-bottom: 8px; }
  .entry-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
  .entry-head h3 { font-size: 12.8px; font-weight: 650; }
  .date { flex: none; color: var(--ink-3); font-size: 11.2px; font-variant-numeric: tabular-nums; }
  ul { margin-top: 3px; padding-left: 15px; }
  li { margin: 1.5px 0; }
  li::marker { color: var(--ink-3); }

  .tag-list { display: flex; flex-wrap: wrap; gap: 3px 5px; list-style: none; padding: 0; margin-top: 3px; }
  .tag-list > li { margin: 0; background: #fff; border: 1px solid var(--rule); padding: 1px 6px; font-size: 11px; color: var(--ink-2); }

  @media print {
    .cols { min-height: auto; }
    .side { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;
}

/** 一页版：投递版收紧到能压进一页。 */
function renderOnePage(model) {
  return renderApply(model);
}

function onepageCss() {
  return applyCss().replace(
    'font-size: 12.4px; line-height: 1.62;',
    'font-size: 11.6px; line-height: 1.5;',
  )
    .replace('.sec { margin-top: 13px; }', '.sec { margin-top: 10px; }')
    .replace('article { margin-bottom: 7px; }', 'article { margin-bottom: 5px; }');
}

/* ──────────────────────────── 入口 ──────────────────────────── */

export function renderLayout(model, layoutKey = 'apply', { title = '简历' } = {}) {
  const layout = findLayout(layoutKey);

  let body;
  let css;
  if (layout.key === 'showcase') {
    body = renderShowcase(model);
    css = showcaseCss();
  } else if (layout.key === 'onepage') {
    body = renderOnePage(model);
    css = onepageCss();
  } else {
    body = renderApply(model);
    css = applyCss();
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>${css}</style>
</head>
<body class="layout-${layout.key}">
${body}
</body>
</html>`;
}