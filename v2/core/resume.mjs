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
    name: profile?.name ?? '',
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
  @media print { body { padding: 0; } }
</style></head>
<body>
  <h1>${escapeHtml(resume.name || '（姓名）')}</h1>
  <p class="muted">${escapeHtml(resume.headline)}</p>
  ${target}
  <h2>技能</h2>
  <p>${skills}</p>
  ${projects}
</body></html>
`;
}
