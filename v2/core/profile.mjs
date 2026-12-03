/**
 * core/profile.mjs —— 「我的事实库」。
 *
 * 为什么单独搞一个结构化的 profile，而不是每次把简历贴进 prompt：
 * 1. `match` 要算关键词覆盖，得有可遍历的技能列表，不能是散文；
 * 2. 简历改版时只改一处，打分和匹配同时生效；
 * 3. 这份东西是你的，不进仓库、不上传，只在本地 data/ 里。
 *
 * 它是**模板**，里面全是占位符 —— 项目自带的示例数据一律虚构，
 * 不放任何一家真实公司、任何一个真人的学校。
 */

export const PROFILE_TEMPLATE = {
  headline: '【换成你的方向，例如：C++ 后端 / 基础架构】',
  skills: ['【技能，一条一项：C++17 / epoll / RPC / PostgreSQL …】'],
  projects: [
    {
      name: '【项目名】',
      stack: ['【这个项目真正用到的技术】'],
      bullets: ['【一句话讲清：做了什么 + 多大规模 + 什么结果】'],
    },
  ],
  constraints: {
    graduationYear: 0,
    availableFrom: '【YYYY-MM】',
    months: 0,
    cities: ['【城市】'],
    note: '【比如：可异地、可远程、每周 5 天】',
  },
};

/** 判断画像还是不是模板（用来在打分时提醒，而不是让人拿着假数据算分）。 */
export function isTemplate(profile) {
  const text = JSON.stringify(profile ?? {});
  return text.includes('【');
}

/** 把画像压成一段给模型看的口语化描述。 */
export function profileToText(profile) {
  if (!profile) return '';
  const lines = [];
  if (profile.headline) lines.push(`方向：${profile.headline}`);
  if (profile.skills?.length) lines.push(`技能：${profile.skills.join('、')}`);
  for (const project of profile.projects ?? []) {
    const head = `项目：${project.name}${project.stack?.length ? `（${project.stack.join(' / ')}）` : ''}`;
    lines.push(head);
    for (const bullet of project.bullets ?? []) lines.push(`  · ${bullet}`);
  }
  const c = profile.constraints ?? {};
  const limits = [
    c.graduationYear ? `${c.graduationYear} 届` : '',
    c.availableFrom ? `${c.availableFrom} 起可实习` : '',
    c.months ? `${c.months} 个月` : '',
    c.cities?.length ? `城市：${c.cities.join('、')}` : '',
    c.note ?? '',
  ].filter(Boolean);
  if (limits.length) lines.push(`约束：${limits.join('；')}`);
  return lines.join('\n');
}
