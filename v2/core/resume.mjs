/**
 * core/resume.mjs —— 按 JD 从事实库里挑证据，生成一版定向简历。
 *
 * 原则：**只重组，不编造**。
 * 它不会给你写「精通高并发」这种你没写过的话；它只做三件事：
 *   1. 把技能按 JD 提到的顺序重排（HR 从上往下看，前面三行决定印象）
 *   2. 每个项目只保留与 JD 最相关的 N 条 bullet，其余折叠
 *   3. 把 JD 里出现的词标出来，让你自己核对「这条算不算证据」
 *
 * 为什么不用模型生成：简历是会被追问的东西。模型写出来的句子你答不上来，
 * 那是负资产。要润色可以，但**挑选**这件事必须可解释、可复现。
 */

import { TERMS, containsTerm, extractRequirements } from './match.mjs';

/** 一条 bullet 与 JD 的共同技术词。 */
export function bulletHits(bullet, jd) {
  const text = String(bullet ?? '');
  const source = String(jd ?? '');
  if (!source.trim()) return [];
  const hits = [];
  for (const term of TERMS) {
    const inBullet = term.alias.some((alias) => containsTerm(text, alias));
    const inJd = term.alias.some((alias) => containsTerm(source, alias));
    if (inBullet && inJd) hits.push(term.key);
  }
  return hits;
}

/**
 * 排序：命中越多越靠前；命中相同保持原顺序（简历里的顺序本身是作者定的重点）。
 *
 * @param {object} profile
 * @param {string} jd
 * @returns {{ project: string, bullet: string, hits: string[], index: number }[]}
 */
export function rankBullets(profile, jd) {
  const rows = [];
  for (const project of profile?.projects ?? []) {
    for (const [index, bullet] of (project?.bullets ?? []).entries()) {
      rows.push({ project: project.name, bullet, hits: bulletHits(bullet, jd), index });
    }
  }
  if (!String(jd ?? '').trim()) return rows;

  return rows
    .map((row, order) => ({ ...row, order }))
    .sort((a, b) => (b.hits.length - a.hits.length) || (a.order - b.order))
    .map(({ order, ...row }) => row);
}

/** 技能按「JD 提到 → 没提到」两段排，段内保持原顺序。 */
export function orderSkills(profile, jd) {
  const skills = profile?.skills ?? [];
  if (!String(jd ?? '').trim()) return [...skills];
  const mentioned = [];
  const rest = [];
  for (const skill of skills) {
    const hit = TERMS.some((term) => term.alias.some((alias) => containsTerm(skill, alias)) && term.alias.some((alias) => containsTerm(jd, alias)));
    (hit ? mentioned : rest).push(skill);
  }
  return [...mentioned, ...rest];
}

/**
 * 按项目分配名额：先每项保底 1 条，剩下的名额再按命中数全局排序。
 *
 * 为什么不能直接取全局前 N：简历上只有一个项目有内容、其余项目空着，
 * 读起来像「我只做过一个东西」。实测就是这样 —— 4 条名额被一个项目吃满。
 * 保底 1 条保证每个项目都被看见，多出来的名额才给最相关的那些。
 *
 * @param {ReturnType<typeof rankBullets>} ranked
 * @param {string[]} projects 项目名（保持原顺序）
 * @param {number} maxBullets
 */
function allocate(ranked, projects, maxBullets) {
  const limit = Math.max(1, maxBullets);
  const picked = [];
  const used = new Set();

  // 第一轮：每个有内容的项目保底 1 条（取它自己最相关的那条）
  for (const project of projects) {
    if (picked.length >= limit) break;
    const best = ranked.find((row) => row.project === project && !used.has(row));
    if (!best) continue;
    picked.push(best);
    used.add(best);
  }

  // 第二轮：剩余名额按全局相关度补
  for (const row of ranked) {
    if (picked.length >= limit) break;
    if (used.has(row)) continue;
    picked.push(row);
    used.add(row);
  }

  // 输出顺序回到「项目原顺序 + 项目内原顺序」，而不是按相关度的顺序 ——
  // 简历不是搜索结果的排序列表，跳着读会很难受。
  return picked.sort((a, b) => {
    const pa = projects.indexOf(a.project);
    const pb = projects.indexOf(b.project);
    if (pa !== pb) return pa - pb;
    return a.index - b.index;
  });
}

/**
 * 组装简历数据（不含排版）。
 *
 * @param {{ profile: object, lead?: object, jd?: string, maxBullets?: number }} input
 */
export function buildResume({ profile, lead = null, jd = '', maxBullets = 6 }) {
  const ranked = rankBullets(profile, jd);
  const projectNames = (profile?.projects ?? []).map((project) => project.name);
  const picked = allocate(ranked, projectNames, maxBullets);
  const pickedSet = new Set(picked);
  const dropped = ranked.filter((row) => !pickedSet.has(row));

  const required = extractRequirements(jd).map((item) => item.key);

  return {
    name: profile?.name ?? profile?.contact?.name ?? '',
    // 简历头部那一行：HR 第一眼看的就是它，没有就是废纸
    contact: {
      name: profile?.contact?.name ?? '',
      email: profile?.contact?.email ?? '',
      phone: profile?.contact?.phone ?? '',
      school: profile?.contact?.school ?? '',
      major: profile?.contact?.major ?? '',
      degree: profile?.contact?.degree ?? '',
      graduation: profile?.contact?.graduation ?? '',
      city: profile?.contact?.city ?? '',
      links: (profile?.contact?.links ?? []).filter(Boolean),
    },
    headline: profile?.headline ?? '',
    target: lead ? { company: lead.company, title: lead.title, city: lead.city } : null,
    skills: orderSkills(profile, jd),
    projects: (profile?.projects ?? []).map((project) => ({
      name: project.name,
      stack: project.stack ?? [],
      bullets: picked.filter((row) => row.project === project.name).map((row) => row.bullet),
    })),
    dropped: dropped.map((row) => `${row.project}：${row.bullet}`),
    required,
    hits: picked.filter((row) => row.hits.length).map((row) => ({ bullet: row.bullet, hits: row.hits })),
  };
}

/** 简历头部的那一行联系方式。空的自动跳过，不会留一堆 ` · `。 */
export function contactLine(resume) {
  const c = resume?.contact ?? {};
  return [c.email, c.phone, c.city].filter((value) => String(value ?? '').trim()).join(' · ');
}

/** 第二行：学校 / 专业 / 学历 / 毕业时间 + 链接。 */
export function educationLine(resume) {
  const c = resume?.contact ?? {};
  const left = [c.school, c.major, c.degree, c.graduation ? `${c.graduation.replace('-', '.')} 毕业` : '']
    .filter((value) => String(value ?? '').trim())
    .join(' · ');
  const links = (c.links ?? []).filter(Boolean);
  return [left, links.join(' · ')].filter(Boolean).join('　|　');
}

/**
 * 简历可解析性检查（ATS 友好度）。
 *
 * 为什么能做成确定性检查而不是靠模型打分：这些问题的答案在文本里是客观的 ——
 * 关键词在不在、字数多少、有没有占位符残留。给一个「ATS 评分 87」不如给 7 条能改的具体项。
 *
 * 不做的事：不检查排版（我们生成的 HTML 结构固定，没有表格与图片，天然可解析）。
 *
 * @param {object} resume buildResume 的结果
 * @param {{ jd?: string, maxChars?: number }} opts
 * @returns {{ score: number, checks: Array<{ name: string, ok: boolean, detail: string }> }}
 */
export function checkAts(resume, { jd = '', maxChars = 1200 } = {}) {
  const checks = [];
  const push = (name, ok, detail) => checks.push({ name, ok, detail });

  const bullets = (resume?.projects ?? []).flatMap((project) => project.bullets ?? []);
  const text = [
    resume?.name ?? '',
    resume?.headline ?? '',
    ...(resume?.skills ?? []),
    ...(resume?.projects ?? []).flatMap((project) => [project.name, ...(project.stack ?? []), ...(project.bullets ?? [])]),
  ].join('\n');

  // 1. 基本信息
  push('姓名与方向', Boolean(resume?.name?.trim()) && Boolean(resume?.headline?.trim()), resume?.name ? `${resume.name} · ${resume.headline}` : '缺姓名或方向行');

  // 2. 技能段
  push('技能段非空', (resume?.skills ?? []).length > 0, `${(resume?.skills ?? []).length} 项技能`);

  // 3. 项目证据
  push('至少一个项目有内容', bullets.length > 0, `${bullets.length} 条证据`);

  // 4. 篇幅：中文一页 A4 大概 700–1100 字。太少说明证据不够，太多压不住一页
  const chars = [...text.replace(/\s/g, '')].length;
  const lengthDetail =
    chars <= 250 ? `${chars} 字，太短 —— 一页都填不满，说明证据太少`
      : chars > maxChars ? `${chars} 字，超过 ${maxChars}，压不到一页`
        : `${chars} 字`;
  push('篇幅适配一页', chars > 250 && chars <= maxChars, lengthDetail);

  // 5. 关键词覆盖：JD 要求的技术词，简历里出现了几个
  const required = extractRequirements(jd).map((item) => item.key);
  const hit = required.filter((key) => {
    const term = TERMS.find((item) => item.key === key);
    return term?.alias.some((alias) => containsTerm(text, alias));
  });
  const coverage = required.length ? hit.length / required.length : 1;
  push(
    'JD 关键词覆盖',
    required.length === 0 || coverage >= 0.6,
    !String(jd).trim()
      ? '没有提供 JD，跳过'
      : required.length === 0
        ? '这段 JD 里没有识别到技术词，跳过'
        : `${hit.length}/${required.length}（${Math.round(coverage * 100)}%）${hit.length < required.length ? `，缺 ${required.filter((k) => !hit.includes(k)).join('、')}` : ''}`,
  );

  // 6. 单条证据别太长：超过 60 字，HR 会跳读，机器也可能截断
  const tooLong = bullets.filter((bullet) => [...String(bullet)].length > 60);
  push('单条证据 ≤ 60 字', tooLong.length === 0, tooLong.length ? `${tooLong.length} 条过长，例如「${String(tooLong[0]).slice(0, 30)}…」` : `${bullets.length} 条都合格`);

  // 7. 占位符残留：模板痕迹留在投出去的简历上是硬伤
  const placeholders = (text.match(/【[^】]*】/g) ?? []).length;
  push('没有占位符残留', placeholders === 0, placeholders ? `${placeholders} 处还有【…】没填` : '干净');

  // 8. 联系方式：优先看结构化字段，退回正则扫文本
  //    （先看字段是因为文本里出现 @ 未必是邮箱——比如 CSS 里的 @page）
  const contact = resume?.contact ?? {};
  const structured = [contact.email, contact.phone].filter((value) => String(value ?? '').trim() && !String(value).includes('【'));
  const hasContact = structured.length > 0 || /[\w.+-]+@[\w-]+\.[\w.]+|1[3-9]\d{9}/.test(text);
  push(
    '联系方式',
    hasContact,
    hasContact
      ? [contact.email, contact.phone].filter((v) => String(v ?? '').trim()).join(' · ') || '文本里有邮箱或手机'
      : '缺邮箱/手机号 —— 补 profile.json 的 contact 段，否则投了也联系不上',
  );

  const passed = checks.filter((item) => item.ok).length;
  return { score: Math.round((passed / checks.length) * 100), checks };
}

/** 把检查结果渲染成终端文本（CLI 与 MCP 共用，避免两处各写一遍）。 */
export function formatAts(report) {
  const lines = [`ATS 检查：${report.score} 分（${report.checks.filter((c) => c.ok).length}/${report.checks.length} 通过）`];
  for (const check of report.checks) {
    lines.push(`  ${check.ok ? '✔' : '✖'} ${check.name}：${check.detail}`);
  }
  return lines.join('\n');
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 纯文本 markdown：能直接贴进任何文档，也能被 diff。 */
export function toMarkdown(resume) {
  const lines = [];
  const title = resume.target ? `${resume.name || '（姓名）'} · ${resume.headline} —— 投递 ${resume.target.company} / ${resume.target.title}` : `${resume.name || '（姓名）'} · ${resume.headline}`;
  lines.push(`# ${title}`, '');

  // 联系方式与教育背景：HR 第一眼看的是这两行，没有就是废纸
  const contact = contactLine(resume);
  if (contact) lines.push(contact, '');
  const education = educationLine(resume);
  if (education) lines.push(education, '');
  if (!contact && !education) {
    lines.push('> ⚠️ 画像里没有联系方式。投出去没人能联系你 —— 先补 data/profile.json 的 contact 段。', '');
  }

  if (resume.skills.length) {
    lines.push('## 技能', resume.skills.join(' · '), '');
  }

  for (const project of resume.projects) {
    // 一条相关证据都没有的项目不进正文 —— 空标题会让面试官问「这个项目你到底做了什么」
    if (!project.bullets.length) continue;
    const head = project.stack.length ? `${project.name}（${project.stack.join(' / ')}）` : project.name;
    lines.push(`## ${head}`);
    for (const bullet of project.bullets) lines.push(`- ${bullet}`);
    lines.push('');
  }

  if (!resume.projects.some((project) => project.bullets.length)) {
    lines.push('> 没有任何项目证据与这条 JD 相关。要么补项目，要么这条不值得投。', '');
  }

  if (resume.dropped.length) {
    lines.push('---', '', '## 被折叠的内容（自己核对，不要直接删）');
    for (const item of resume.dropped) lines.push(`- ${item}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 单栏 A4 HTML：打开就能打印成 PDF，不依赖任何前端框架。 */
export function toHtml(resume) {
  const skills = resume.skills.map(escapeHtml).join(' · ');
  const projects = resume.projects
    .filter((project) => project.bullets.length)
    .map((project) => {
      const head = project.stack.length ? `${escapeHtml(project.name)}<span class="stack">${escapeHtml(project.stack.join(' / '))}</span>` : escapeHtml(project.name);
      const bullets = `<ul>${project.bullets.map((bullet) => `<li>${escapeHtml(bullet)}</li>`).join('')}</ul>`;
      return `<section><h2>${head}</h2>${bullets}</section>`;
    })
    .join('\n');

  const target = resume.target
    ? `<p class="target">投递：${escapeHtml(resume.target.company)} · ${escapeHtml(resume.target.title)}${resume.target.city ? `（${escapeHtml(resume.target.city)}）` : ''}</p>`
    : '';

  // 联系方式 + 教育背景：打印出来最上面两行，HR 第一眼看的就是它们
  const contact = contactLine(resume);
  const education = educationLine(resume);
  const contactBlock = contact ? `<p class="contact">${escapeHtml(contact)}</p>` : '<p class="contact missing">⚠️ 缺联系方式：补 data/profile.json 的 contact 段</p>';
  const educationBlock = education ? `<p class="education">${escapeHtml(education)}</p>` : '';

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<title>${escapeHtml(resume.name || '简历')} — ${escapeHtml(resume.headline)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0 auto; max-width: 210mm; padding: 16mm; color: #111; font: 13.5px/1.65 "PingFang SC", "Microsoft YaHei", sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .target { color: #555; margin: 0 0 18px; font-size: 12.5px; }
  h2 { font-size: 13.5px; margin: 18px 0 6px; padding-bottom: 4px; border-bottom: 1px solid #ddd; }
  .stack { color: #777; font-weight: 400; margin-left: 8px; font-size: 12px; }
  ul { margin: 4px 0 0; padding-left: 18px; }
  li { margin: 3px 0; }
  .muted { color: #999; font-size: 12px; }
  .contact { margin: 2px 0 2px; font-size: 12.5px; color: #222; }
  .contact.missing { color: #b00; font-weight: 600; }
  .education { margin: 0 0 10px; font-size: 12px; color: #555; }
  @media print { body { padding: 0; } }
</style></head>
<body>
  <h1>${escapeHtml(resume.contact?.name || resume.name || '（姓名）')}</h1>
  <p class="muted">${escapeHtml(resume.headline)}</p>
  ${contactBlock}
  ${educationBlock}
  ${target}
  <h2>技能</h2>
  <p>${skills}</p>
  ${projects}
</body></html>
`;
}
