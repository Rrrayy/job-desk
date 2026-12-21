/**
 * core/resume-layouts.mjs —— 简历版式。
 *
 * ## 版式从哪来
 *
 * 不是我自己拍的。参考了 jianli.kamacoder.com 的三套简历模板的**版式结构**
 * （登录页之外它把模板 CSS 直接打在 bundle 里，能看到每套的骨架）：
 *
 *   · clean   单栏、分区标题左侧一道 3px 竖条、时间右对齐、条目间虚线
 *   · sidebar 深色左侧栏（姓名块 / 分区 / 联系方式）+ 右侧彩色块状分区标题
 *   · modern  居中抬头、头像固定在右上、分区标题下一条主题色细线
 *
 * 实现上 CSS 是我们自己写的（没有逐字复制），字号/间距按中文阅读微调过。
 * 结构参考记录在 THIRD-PARTY.md。
 *
 * 另有一个 onepage：clean 的紧凑版，用来把内容压进一页。
 *
 * ## 结构
 *
 *   markdown（唯一内容源） → parseResume() → 模型 → render(版式) → 自包含 HTML
 */

/** 版式清单：key 用于存储，label 给人看。 */
export const RESUME_LAYOUTS = [
  {
    key: 'clean',
    label: '简洁单栏',
    note: '分区标题左侧一道竖条，时间靠右，条目间用虚线分隔。校招投递默认用这个。',
    atsSafe: true,
    columns: 1,
  },
  {
    key: 'modern',
    label: '居中抬头',
    note: '姓名居中、头像在右上，分区标题下一条主题色细线。投技术岗也可以用。',
    atsSafe: true,
    columns: 1,
  },
  {
    key: 'sidebar',
    label: '深色侧栏',
    note: '左边深色栏放联系方式与技能，右边放经历，分区标题是彩色块。好看，但投递系统可能读串行。',
    atsSafe: false,
    columns: 2,
  },
  {
    key: 'onepage',
    label: '紧凑一页',
    note: '简洁单栏收紧字号与间距，把内容压进一页。经历偏多又不想删时用。',
    atsSafe: true,
    columns: 1,
  },
];

/** 老 key → 新 key：升级不该让用户丢版式。 */
const LEGACY_KEYS = {
  apply: 'clean',
  classic: 'clean',
  accent: 'clean',
  timeline: 'clean',
  even: 'clean',
  'even-timeline': 'clean',
  showcase: 'sidebar',
  stackoverflow: 'sidebar',
  compact: 'onepage',
};

export function findLayout(key) {
  const mapped = LEGACY_KEYS[key] ?? key;
  return RESUME_LAYOUTS.find((item) => item.key === mapped) ?? RESUME_LAYOUTS[0];
}

/**
 * 这个 key 认不认识（含老 key 映射）。
 *
 * 模板库需要区分「用户在深链/请求里写了个不存在的版式」和「老 key 正常映射」：
 * 前者要回 `fallback: true` + 一句「版式 xxx 不认识，已回落 clean」，后者不该吓人。
 */
export function isKnownLayout(key) {
  const text = String(key ?? '');
  if (!text) return false;
  return RESUME_LAYOUTS.some((item) => item.key === text) || Object.hasOwn(LEGACY_KEYS, text);
}

/**
 * 推荐版式：不让用户在四个版式里盲选，先替他判断。
 * 依据只有三条，都可解释：内容量、是否需要给人看、是否投递。
 */
export function recommendLayout(model) {
  const entries = model.sections.reduce((sum, section) => sum + section.items.length, 0);
  const textLength = model.sections
    .flatMap((section) => section.items.flatMap((item) => [item.title, ...item.bullets]))
    .join('').length;

  if (entries >= 6 || textLength > 1400) {
    return { key: 'onepage', reason: `内容偏多（${entries} 段经历），单栏会溢到第二页` };
  }
  return { key: 'clean', reason: '投递场景默认单栏 —— 机器读得最准' };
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

/** 「2025.03 – 2025.09」这类时间串。 */
const TIME_PATTERN = /^(\d{4}[.\-/年]\d{1,2}[月]?)\s*[–—-]\s*(\d{4}[.\-/年]\d{1,2}[月]?|至今|现在)$/;

/* ───────────────────────────── 解析 ───────────────────────────── */

/**
 * Markdown → 结构化简历模型。
 *
 * 认这几种结构：一级标题（姓名）、二级标题（分区）、三级标题（条目）、
 * 无序列表（要点）、引用（时间/副信息）、普通段落（求职意向/联系方式/说明）。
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
	  else if(currentSection) currentSection.note=[currentSection.note,quote[1].trim()].filter(Boolean).join('\n'); // 保留每个分区引用段。
      else model.subtitleLines.push(quote[1].trim());
      continue;
    }

    if (!model.name && !model.sections.length) model.subtitleLines.push(line);
    else if (currentItem) currentItem.meta = currentItem.meta ? `${currentItem.meta}　${line}` : line;
	else if(currentSection) currentSection.note=[currentSection.note,line].filter(Boolean).join('\n'); // 在导入表单时保留段落边界。
    else model.subtitleLines.push(line);
  }

  flushItem();

  // 联系方式：把「手机 / 邮箱 / 城市」这类短行从副标题里分出来
  const contactPattern = /[@]|1[3-9]\d{9}|电话|邮箱|微信|GitHub|github|linkedin|http|[:：]/;
  const rest = [];
  for (const line of model.subtitleLines) {
    if (contactPattern.test(line)) model.contacts.push(line);
    else rest.push(line);
  }
  model.subtitleLines = rest;

  // 技能这类「一行一个词」的分区，拆成标签/条目更好读
  for (const section of model.sections) {
    const flat = section.items.flatMap((item) => [item.title, ...item.bullets]).filter(Boolean);
    section.tags = /技能|技术栈|stack|skills/i.test(section.heading)
      ? flat.flatMap((text) => text.split(/[、,，/·|]/)).map((t) => t.trim()).filter((t) => t && t.length < 24)
      : [];
  }

  return model;
}

/* ───────────────────────────── 公共零件 ───────────────────────────── */

function entryMeta(item) {
  if (!item.meta) return '';
  const time = TIME_PATTERN.exec(item.meta);
  return `<span class="meta">${time ? `<time>${inline(item.meta)}</time>` : inline(item.meta)}</span>`;
}

function bullets(list) {
  return list.length ? `<ul>${list.map((b) => `<li>${inline(b)}</li>`).join('')}</ul>` : '';
}

/** 姓名 + 求职意向 + 联系方式（各版式结构不同，但数据来源一样）。 */
function headerParts(model) {
  return {
    name: model.name || '姓名',
    jobTitle: model.subtitleLines[0] ?? '',
    contacts: model.contacts,
  };
}

/* ───────────────────────────── 简洁单栏 ───────────────────────────── */

function renderClean(model, { compact = false } = {}) {
  const { name, jobTitle, contacts } = headerParts(model);

  const contactRow = contacts.length
    ? `<div class="contact-row">${contacts
        .map((line, index) => `<span class="contact-item">${inline(line)}${index < contacts.length - 1 ? '<span class="contact-sep"></span>' : ''}</span>`)
        .join('')}</div>`
    : '';

  const sections = model.sections
    .map((section) => {
      const body = section.tags.length
        ? `<div class="content">${section.tags.map((tag) => `<span class="tag">${inline(tag)}</span>`).join('')}</div>`
        : section.items
            .filter((item) => item.title || item.bullets.length)
            .map(
              (item) => `<div class="item">
  <div class="item-head">
    <div class="item-title">${inline(item.title || section.heading)}</div>
    ${entryMeta(item)}
  </div>
  <div class="content">${bullets(item.bullets)}</div>
</div>`,
            )
            .join('\n');

      return `<section class="section">
  <div class="section-title"><span class="bar"></span>${inline(section.heading)}</div>
  ${body}
</section>`;
    })
    .join('\n');

  return `<div class="resume${compact ? ' compact' : ''}">
  <header class="head">
    <div class="head-inner">
      <div class="name">${inline(name)}</div>
      ${jobTitle ? `<div class="job-title">求职意向：${inline(jobTitle)}</div>` : ''}
      ${contactRow}
    </div>
  </header>
  ${sections}
</div>`;
}

function cleanCss({ compact = false } = {}) {
  return `
  @page { size: A4; margin: 14mm 15mm; }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #fff; color: #1a1a1a;
    font-family: "Source Han Sans CN", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
    font-size: ${compact ? '12.2px' : '13px'}; line-height: 1.62;
  }
  .resume { max-width: 180mm; margin: 0 auto; }

  .head { margin-bottom: ${compact ? '12px' : '18px'}; padding-bottom: ${compact ? '9px' : '14px'}; border-bottom: 1.5px solid #d0d0d0; }
  .name { font-size: ${compact ? '20px' : '22px'}; font-weight: 700; color: #111; letter-spacing: 0.02em; line-height: 1.2; margin-bottom: 5px; }
  .job-title { font-size: 13px; color: #555; margin-bottom: 7px; }
  .contact-row { display: flex; flex-wrap: wrap; align-items: center; font-size: 12px; color: #555; }
  .contact-item { display: inline-flex; align-items: center; }
  .contact-sep { display: inline-block; width: 1px; height: 10px; background: #ccc; margin: 0 8px; }

  .section { margin-bottom: ${compact ? '9px' : '13px'}; }
  /* 分区标题：左侧一道竖条，扫读时的锚点 */
  .section-title { display: flex; align-items: center; gap: 8px; font-weight: 700; color: #1a1a1a; margin-bottom: ${compact ? '6px' : '9px'}; }
  .section-title .bar { width: 3px; align-self: stretch; border-radius: 2px; background: #2f6feb; }
  .item { margin-bottom: ${compact ? '7px' : '10px'}; }
  .item:last-child { margin-bottom: 0; }
  .item-head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin-bottom: 3px; }
  .item-title { font-weight: 600; color: #1a1a1a; }
  .meta { font-size: 12px; color: #888; white-space: nowrap; flex: none; font-variant-numeric: tabular-nums; }
  .content { color: #333; }
  .content ul { margin: 2px 0; padding-left: 16px; }
  .content li { margin-bottom: 1px; }
  .content li::marker { color: #999; }
  .tag { display: inline-block; margin: 0 6px 3px 0; padding: 0 6px; border: 1px solid #e2e2e2; border-radius: 3px; font-size: 12px; color: #333; }

  .compact .item { margin-bottom: 7px; }
  @media print { .resume { max-width: none; } }
`;
}

/* ───────────────────────────── 深色侧栏 ───────────────────────────── */

function renderSidebar(model) {
  const { name, jobTitle, contacts } = headerParts(model);

  const sideKeys = /技能|证书|语言|荣誉|奖项|个人|联系|技术栈/i;
  const sideSections = model.sections.filter((section) => sideKeys.test(section.heading));
  const mainSections = model.sections.filter((section) => !sideKeys.test(section.heading));

  const sideBlock = sideSections
    .map((section) => {
      const body = section.tags.length
        ? `<div class="side-markdown">${section.tags.map((tag) => `<span class="side-tag">${inline(tag)}</span>`).join('')}</div>`
        : section.items
            .map(
              (item) => `<div class="side-info-row">
  <div class="side-info-label">${inline(item.title || section.heading)}</div>
  <div class="side-info-value">${item.bullets.length ? item.bullets.map(inline).join('　') : inline(item.meta || '')}</div>
</div>`,
            )
            .join('\n');
      return `<div class="side-section">
  <div class="side-section-title">${inline(section.heading)}</div>
  ${body}
</div>`;
    })
    .join('\n');

  const contactBlock = contacts.length
    ? `<div class="side-contact">
  ${contacts
    .map((line) => `<div class="side-contact-row"><span class="side-icon">·</span><span>${inline(line)}</span></div>`)
    .join('\n')}
</div>`
    : '';

  const mainBlock = mainSections
    .map(
      (section) => `<div class="module">
  <div class="section-header">
    <span class="section-title-block">
      <span class="section-title-zh">${inline(section.heading)}</span>
    </span>
    <span class="double-pipe">‖</span>
  </div>
  ${section.items
    .map(
      (item) => `<div class="sub-module">
    <div class="sub-head">
      <div class="sub-title">${inline(item.title || section.heading)}</div>
      ${entryMeta(item)}
    </div>
    <div class="sub-content">${bullets(item.bullets)}</div>
  </div>`,
    )
    .join('\n')}
</div>`,
    )
    .join('\n');

  return `<div class="layout">
  <aside class="side">
    <div class="side-name-block">
      <div class="side-name">${inline(name)}</div>
      ${jobTitle ? `<div class="side-subtitle">${inline(jobTitle)}</div>` : ''}
    </div>
    <div class="side-divider"></div>
    ${sideBlock}
    ${contactBlock}
  </aside>
  <main class="main">
    <div class="name-header">
      <span class="main-name">${inline(name)}</span>
      ${jobTitle ? `<span class="main-sep">/</span><span class="main-job">${inline(jobTitle)}</span>` : ''}
    </div>
    <div class="main-content">
      ${mainBlock}
    </div>
  </main>
</div>`;
}

function sidebarCss() {
  return `
  @page { size: A4; margin: 0; }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #fff; color: #1a1a1a;
    font-family: "Source Han Sans CN", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", Arial, sans-serif;
    font-size: 13px;
  }
  .layout { display: flex; min-height: 297mm; }

  /* 左栏：深色底上的一切都要有对比度，所以文字统一走半透明白 */
  .side { width: 64mm; flex: none; display: flex; flex-direction: column; background: #22304a; color: #fff; }
  .side-name-block { padding: 14px 18px; background: rgba(0, 0, 0, 0.22); }
  .side-name { font-size: 20px; font-weight: 700; letter-spacing: 3px; }
  .side-subtitle { font-size: 9px; letter-spacing: 3px; margin-top: 3px; text-transform: uppercase; color: rgba(255, 255, 255, 0.6); }
  .side-divider { height: 1px; background: rgba(255, 255, 255, 0.18); margin: 0 18px; }
  .side-section { padding: 14px 18px 6px; }
  .side-section-title { font-size: 14px; font-weight: 700; letter-spacing: 1px; margin-bottom: 10px; }
  .side-info-row { display: flex; align-items: flex-start; margin-bottom: 7px; }
  .side-info-label { font-size: 12px; width: 48px; flex: none; color: rgba(255, 255, 255, 0.5); }
  .side-info-value { font-size: 12px; color: rgba(255, 255, 255, 0.88); flex: 1; word-break: break-word; }
  .side-markdown { font-size: 12px; line-height: 1.7; color: rgba(255, 255, 255, 0.85); }
  .side-tag { display: inline-block; margin: 0 5px 4px 0; padding: 0 6px; border: 1px solid rgba(255, 255, 255, 0.28); border-radius: 3px; }
  .side-contact { margin-top: auto; padding: 14px 18px 18px; }
  .side-contact-row { display: flex; align-items: flex-start; margin-bottom: 8px; font-size: 12px; color: rgba(255, 255, 255, 0.85); word-break: break-word; }
  .side-icon { width: 20px; height: 20px; border-radius: 50%; background: rgba(255, 255, 255, 0.16); display: inline-flex; align-items: center; justify-content: center; margin-right: 9px; flex: none; font-size: 11px; }

  /* 右栏：浅灰底，分区标题做成彩色块 */
  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: #f5f6f8; }
  .name-header { padding: 18px 22px 14px; background: #fff; border-bottom: 1px solid #e8eaee; display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 4px; }
  .main-name { font-size: 25px; font-weight: 800; color: #111827; letter-spacing: 2px; }
  .main-sep { font-size: 20px; color: #c0c8d5; font-weight: 300; margin: 0 10px; }
  .main-job { font-size: 14px; color: #6b7280; }
  .main-content { padding: 14px 22px 18px; flex: 1; }

  .module { margin-bottom: 16px; }
  .section-header { display: flex; align-items: center; margin-bottom: 9px; }
  .section-title-block { display: inline-flex; align-items: center; gap: 9px; background: #22304a; color: #fff; padding: 5px 13px 5px 11px; }
  .section-title-zh { font-size: 13.5px; font-weight: 700; letter-spacing: 1px; }
  .double-pipe { margin-left: 7px; color: #b0b8c5; font-size: 19px; letter-spacing: -2px; }

  .sub-module { margin-bottom: 9px; font-size: 13px; }
  .sub-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .sub-title { font-weight: 700; color: #1f2937; }
  .sub-content { margin-top: 4px; color: #374151; line-height: 1.7; }
  .sub-content ul { margin: 0; padding-left: 17px; }
  .sub-content li { margin-bottom: 2px; }
  .sub-content li::marker { color: #9aa3af; }
  .meta { font-size: 12px; color: #9ca3af; white-space: nowrap; flex: none; font-variant-numeric: tabular-nums; }

  @media print {
    .side { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .section-title-block { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;
}

/* ───────────────────────────── 居中抬头 ───────────────────────────── */

function renderModern(model) {
  const { name, jobTitle, contacts } = headerParts(model);

  const contactRow = contacts.length
    ? `<div class="contact-row">${contacts
        .map((line, index) => `${index ? '<span class="contact-sep"></span>' : ''}<span class="contact-item">${inline(line)}</span>`)
        .join('')}</div>`
    : '';

  const sections = model.sections
    .map((section) => {
      const body = section.tags.length
        ? `<div class="sub-content">${section.tags.map((tag) => `<span class="tag">${inline(tag)}</span>`).join('')}</div>`
        : section.items
            .map(
              (item) => `<div class="sub-module">
  <div class="sub-title">${inline(item.title || section.heading)}${item.meta ? `<span class="sub-meta">${inline(item.meta)}</span>` : ''}</div>
  <div class="sub-content">${bullets(item.bullets)}</div>
</div>`,
            )
            .join('\n');
      return `<div class="module">
  <div class="module-title">${inline(section.heading)}</div>
  <div class="module-divider"></div>
  ${body}
</div>`;
    })
    .join('\n');

  return `<div class="modern">
  <header class="head">
    <div class="head-inner">
      <div class="name">${inline(name)}</div>
      ${jobTitle ? `<div class="job-title">${inline(jobTitle)}</div>` : ''}
      ${contactRow}
    </div>
  </header>
  ${sections}
</div>`;
}

function modernCss() {
  return `
  @page { size: A4; margin: 15mm 16mm; }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #fff; color: #333;
    font-family: "Source Han Sans CN", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", Arial, sans-serif;
    font-size: 13px; line-height: 1.62;
  }
  .modern { max-width: 178mm; margin: 0 auto; }

  .head { margin-bottom: 16px; }
  .head-inner { text-align: center; }
  .name { font-size: 21px; font-weight: 700; color: #212121; }
  .job-title { font-size: 13px; color: #555; margin-top: 3px; }
  .contact-row { margin-top: 6px; font-size: 12px; color: #555; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; }
  .contact-sep { display: inline-block; width: 1px; height: 11px; background: #ccc; margin: 0 10px; vertical-align: middle; }

  .module { margin-bottom: 16px; }
  /* 分区标题 + 一条主题色细线：居中版式的主要识别点 */
  .module-title { font-size: 15px; font-weight: 700; color: #2f6feb; }
  .module-divider { height: 1px; background: #2f6feb; opacity: 0.8; margin: 4px 0 8px; }

  .sub-module { margin-bottom: 8px; }
  .sub-title { font-weight: 600; color: #212121; display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; }
  .sub-meta { font-size: 12px; color: #888; font-weight: 400; }
  .sub-content { margin-top: 3px; color: #333; }
  .sub-content ul { margin: 2px 0; padding-left: 16px; }
  .sub-content li { margin-bottom: 1px; }
  .sub-content li::marker { color: #999; }
  .tag { display: inline-block; margin: 0 6px 3px 0; padding: 0 6px; border: 1px solid #e2e2e2; border-radius: 3px; font-size: 12px; color: #333; }
  @media print { .modern { max-width: none; } }
`;
}

/* ───────────────────────────── 入口 ───────────────────────────── */

/**
 * 版式零件：把「CSS」和「body 片段」拆开返回，不拼成整份文档。
 *
 * 为什么需要拆开：模板库的缩略图要把同一份 CSS + body 塞进 Shadow DOM
 * （`<style>` 在 shadow root 里生效），而整份 `<html>` 文档只能进 iframe。
 * 拆开之后缩略图与真实导出**走同一条渲染路径**，不会出现「预览和导出的不一样」。
 *
 * `renderLayout` 仍然输出原来的整份文档（字节不变），它只是改为调用这个函数。
 *
 * @returns {{ layout: object, css: string, body: string }}
 */
export function renderLayoutParts(model, layoutKey = 'clean') {
  const layout = findLayout(layoutKey);

  if (layout.key === 'sidebar') return { layout, css: sidebarCss(), body: renderSidebar(model) };
  if (layout.key === 'modern') return { layout, css: modernCss(), body: renderModern(model) };
  if (layout.key === 'onepage') return { layout, css: cleanCss({ compact: true }), body: renderClean(model, { compact: true }) };
  return { layout, css: cleanCss(), body: renderClean(model) };
}

export function renderLayout(model, layoutKey = 'clean', { title = '简历' } = {}) {
  const { layout, css, body } = renderLayoutParts(model, layoutKey);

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
