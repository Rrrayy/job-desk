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
  // 投出去的简历上必须有这些，否则 HR 没法联系你 —— 这不是可选项
  contact: {
    name: '【姓名】',
    email: '【you@example.com】',
    phone: '【手机号】',
    school: '【学校】',
    major: '【专业】',
    degree: '【本科 / 硕士】',
    graduation: '【毕业年月，例如 2028-06】',
    city: '【现居城市】',
    links: ['【GitHub / 博客，一行一个】'],
  },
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

/**
 * 联系方式是否填全。
 *
 * 邮箱和手机至少要有一个 —— 没有它，简历生成得再漂亮也是废纸。
 * 学校和毕业年月在筛简历时经常是硬门槛，所以也一起算进「填全」。
 *
 * @param {object} profile
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function checkContact(profile) {
  const c = profile?.contact ?? {};
  /** 填了 = 非空且不是模板占位符。 */
  const filled = (value) => {
    const text = String(value ?? '').trim();
    return text.length > 0 && !text.includes('【');
  };

  const missing = [];
  if (!filled(c.name)) missing.push('姓名');
  if (!filled(c.email) && !filled(c.phone)) missing.push('邮箱或手机');
  if (!filled(c.school)) missing.push('学校');
  if (!filled(c.graduation)) missing.push('毕业年月');

  return { ok: missing.length === 0, missing };
}

/** 把画像压成一段给模型看的口语化描述。 */
export function profileToText(profile) {
  if (!profile) return '';
  const lines = [];
  const c = profile.contact ?? {};
  const head = [c.name, c.school, c.major, c.degree, c.graduation ? `${c.graduation} 毕业` : ''].filter(Boolean).join(' · ');
  if (head) lines.push(`背景：${head}`);
  if (profile.headline) lines.push(`方向：${profile.headline}`);
  if (profile.skills?.length) lines.push(`技能：${profile.skills.join('、')}`);
  for (const project of profile.projects ?? []) {
    const title = `项目：${project.name}${project.stack?.length ? `（${project.stack.join(' / ')}）` : ''}`;
    lines.push(title);
    for (const bullet of project.bullets ?? []) lines.push(`  · ${bullet}`);
  }
  const k = profile.constraints ?? {};
  const limits = [
    k.graduationYear ? `${k.graduationYear} 届` : '',
    k.availableFrom ? `${k.availableFrom} 起可实习` : '',
    k.months ? `${k.months} 个月` : '',
    k.cities?.length ? `城市：${k.cities.join('、')}` : '',
    k.note ?? '',
  ].filter(Boolean);
  if (limits.length) lines.push(`约束：${limits.join('；')}`);
  return lines.join('\n');
}