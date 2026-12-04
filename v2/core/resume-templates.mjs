/**
 * core/resume-templates.mjs —— 固定几个方向的简历模板。
 *
 * 为什么不是「每条岗位生成一份」：池子里两千多条岗位，一人一投 →
 * 简历会碎成几百份互不一致的文件，改一处要改几百处，也回答不了
 * 「我现在的主力简历是哪份」。
 *
 * ## 方向到底改变了什么（这是第一版最大的错误）
 *
 * 第一版只按方向关键词**重排** bullet，结果六份模板 26 行里只差 2–4 行（94% 相同）——
 * 因为当画像里只有后端项目时，重排根本改变不了内容。
 *
 * 真实做法（参考各岗位简历要点与 ATS 模板库）是**方向决定结构**：
 *
 *   1. **求职意向**：写死这个方向投什么岗，而不是「技术类岗位」
 *   2. **章节与顺序**：算法岗要论文/竞赛在前，后端岗项目在前
 *   3. **取舍不是排序**：不相关的项目**直接不出现**，而不是排到后面
 *   4. **技能围绕主栈**：投后端时不要把前端栈顶上去（技术超市是负信号）
 *   5. **素材不够就说不够**：宁可给一份短而诚实的简历，也不给一份看起来一样的假简历
 */

/** 技能分组：用来判断某个技能属于哪个方向，从而决定排序与取舍。 */
const SKILL_GROUPS = [
  { key: 'lang', pattern: /^(c\+\+|c#|java|go|golang|python|rust|javascript|typescript|php|ruby|kotlin|swift|sql)$/i },
  { key: 'backend', pattern: /(spring|django|flask|fastapi|express|muduo|rpc|grpc|protobuf|服务端|接口|并发|多线程|线程池|epoll|内存|连接池)/i },
  { key: 'data', pattern: /(mysql|postgres|postgresql|redis|sqlite|mongo|kafka|rabbit|mq|elasticsearch|pgvector|数仓|etl)/i },
  { key: 'infra', pattern: /(linux|docker|k8s|kubernetes|nginx|cmake|gdb|git|ci|cd|github actions|jenkins|内核|网络)/i },
  { key: 'frontend', pattern: /(vue|react|angular|svelte|tailwind|css|html|webpack|vite|小程序|组件|前端|typescript)/i },
  { key: 'ai', pattern: /(pytorch|tensorflow|llm|大模型|rag|embedding|向量|推理|微调|lora|transformer|nlp|cv)/i },
  { key: 'test', pattern: /(测试|jest|pytest|selenium|playwright|junit|用例|自动化|质量)/i },
];

/**
 * 简历方向。
 *
 * `sections` 是章节顺序 —— 这是方向之间最本质的差别，不是装饰。
 * `keywords` 会被当成伪 JD 参与相关度计算（复用 buildResume 的排序能力）。
 */
export const RESUME_DIRECTIONS = [
  {
    key: 'backend',
    label: '后端 / 服务端',
    target: '后端开发工程师',
    focus: '服务端接口、数据库、缓存、并发',
    keywords: '后端 服务端 微服务 API 高并发 C++ Java Go 分布式 数据库 Redis 缓存 消息队列 接口 线程池',
    // 打分用的技术词（和 JD 用语分开）：投后端时，bullet 里写「服务发现/请求/校验」才算数
    terms: ['接口', '服务发现', '请求', '校验', 'API', 'FastAPI', '数据库', '缓存', '一致性哈希', '异步', '回调'],
    sections: ['education', 'projects', 'skills'],
  },
  {
    key: 'infra',
    label: '基础架构 / 中间件',
    target: '基础架构 / 中间件工程师',
    focus: '内核、网络、存储、性能优化',
    keywords: '基础架构 中间件 分布式 存储 内核 网络 协议 RPC 内存池 线程池 epoll 性能优化 编译器 连接池',
    terms: ['协议', '连接池', 'TCP', '粘包', '内存', '锁', 'CAS', '线程', '基准', 'tcmalloc', 'size class', 'epoll'],
    sections: ['education', 'projects', 'skills'],
  },
  {
    key: 'llm',
    label: '大模型 / AI 应用',
    target: '大模型 / AI 应用工程师',
    focus: 'RAG、Agent、推理与评测',
    keywords: '大模型 LLM RAG Agent 推理优化 向量检索 Prompt 微调 多模态 embedding 模型评测',
    terms: ['LLM', 'RAG', 'Agent', '向量', 'embedding', '推理', '模型', 'prompt', '检索'],
    // 算法/AI 岗先把项目放出来，教育背景往后
    sections: ['projects', 'education', 'skills'],
  },
  {
    key: 'algorithm',
    label: '算法',
    target: '算法工程师',
    focus: '模型、数据、实验指标',
    keywords: '算法 机器学习 深度学习 推荐 搜索 NLP 视觉 模型训练 特征工程 pytorch 指标',
    terms: ['算法', '模型', '训练', '特征', '指标', 'pytorch', 'AUC', '准确率', '数据集'],
    sections: ['projects', 'education', 'skills'],
  },
  {
    key: 'frontend',
    label: '前端 / 全栈',
    target: '前端 / 全栈工程师',
    focus: '组件、工程化、性能优化',
    keywords: '前端 全栈 Vue React 小程序 Node.js TypeScript 组件 页面性能 工程化 webpack vite',
    terms: ['Vue', 'React', '组件', '页面', '样式', '交互', '小程序', 'webpack', 'vite', 'TypeScript'],
    sections: ['projects', 'skills', 'education'],
  },
  {
    key: 'test',
    label: '测试 / 质量',
    target: '测试 / 质量工程师',
    focus: '自动化、用例设计、质量保障',
    keywords: '测试 自动化测试 测开 质量保障 用例 压测 缺陷 回归 pytest selenium 工具链',
    terms: ['压测', '基准', '用例', '回归', '缺陷', 'ASan', '校验', '验证', 'QPS', '评测'],
    sections: ['projects', 'skills', 'education'],
  },
];

const MAX_BULLETS = 6;
/** 一个项目里最多留几条 bullet（相关度高的项目多留，其余少留）。 */
const BULLETS_PER_PROJECT = [3, 2, 2, 1];
/** 项目相关度低于这个值就不进简历 —— 宁可短，也不凑。 */
const MIN_PROJECT_SCORE = 1;

export function findDirection(key) {
  return RESUME_DIRECTIONS.find((item) => item.key === key) ?? null;
}

/**
 * 一个词是否出现在文本里。
 *
 * 中文按子串匹配；**英文/数字必须按词边界匹配** —— 纯子串会出灾难：
 * 「React」会命中「多 Reactor」（muduo 的 Reactor 模式），
 * 于是纯后端项目被算成前端素材。这是实测踩到的。
 */
function matchesTerm(text, word) {
  const haystack = String(text ?? '').toLowerCase();
  const needle = String(word ?? '').toLowerCase();
  if (!needle) return false;
  // 含非 ASCII（中文/日文等）：子串匹配
  if (/[^\x00-\x7f]/.test(needle)) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack);
}

/** 统计一段文本里命中多少个方向关键词。 */
function scoreText(text, words) {
  // 注意：不能写成 `sum + 1 : 0` —— 那样不命中时会把累加值清零，
  // 结果是「只有最后一个关键词命中才算分」。这个 bug 让所有方向都判成 0 个项目。
  return words.reduce((sum, word) => sum + (matchesTerm(text, word) ? 1 : 0), 0);
}

/** 把扁平技能列表按方向重排：相关组优先，语言类始终靠前。 */
function orderSkillsByDirection(skills, words) {
  const scored = skills.map((skill, index) => {
    const groups = SKILL_GROUPS.filter((group) => group.pattern.test(skill)).map((group) => group.key);
    const hit = scoreText(skill, words);
    const langFirst = groups.includes('lang') ? 2 : 0;
    return { skill, index, score: hit * 10 + langFirst };
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.skill);
}

/** 联系方式一行；缺字段就明说缺。 */
function contactLine(contact) {
  const parts = [contact?.phone, contact?.email, contact?.city].filter(Boolean);
  return parts.length ? parts.join('　|　') : '';
}

/** 教育背景一行。 */
function educationLine(contact) {
  const parts = [contact?.school, contact?.major, contact?.degree, contact?.graduation ? `${contact.graduation} 毕业` : '']
    .filter(Boolean);
  return parts.join(' · ');
}

/**
 * 按方向渲染一份简历（markdown）。
 *
 * 返回 { markdown, notice, keptProjects, bullets }。
 */
export function renderDirectionResume(profile, direction, { maxBullets = MAX_BULLETS } = {}) {
  // 打分用技术词（terms），展示用 JD 用语（keywords）—— 两者不能混
  const words = (direction.terms ?? direction.keywords.split(/\s+/)).filter(Boolean);
  const contact = profile?.contact ?? {};
  const name = profile?.name || contact?.name || '（姓名未填）';

  const lines = [];

  // ── 头部：姓名 + 求职意向 + 联系方式 ──────────────
  lines.push(`# ${name}`);
  const intent = [direction.target, contact.city ? `期望城市：${contact.city}` : '', contact.graduation ? `${contact.graduation} 毕业` : '']
    .filter(Boolean)
    .join('　|　');
  lines.push(intent);
  const contactText = contactLine(contact);
  if (contactText) lines.push(contactText);

  // ── 项目：先算相关度，再取舍 ─────────────────────
  const projects = (profile?.projects ?? []).map((project) => {
    const text = [project.name, ...(project.stack ?? []), ...(project.bullets ?? [])].join(' ');
    const score = scoreText(text, words);
    const rankedBullets = (project.bullets ?? [])
      .map((bullet, index) => ({ bullet, index, hit: scoreText(bullet, words) }))
      .sort((a, b) => b.hit - a.hit || a.index - b.index)
      .map((item) => item.bullet);
    return { ...project, score, rankedBullets };
  });

  const kept = projects
    .filter((project) => project.score >= MIN_PROJECT_SCORE)
    .sort((a, b) => b.score - a.score);

  const projectBlocks = [];
  let bulletBudget = maxBullets;
  kept.forEach((project, index) => {
    if (bulletBudget <= 0) return;
    const take = Math.min(BULLETS_PER_PROJECT[index] ?? 1, bulletBudget, project.rankedBullets.length);
    if (take <= 0) return;
    const bullets = project.rankedBullets.slice(0, take);
    bulletBudget -= take;
    projectBlocks.push({ project, bullets });
  });

  const keptBullets = projectBlocks.reduce((sum, block) => sum + block.bullets.length, 0);

  // ── 按方向给的章节顺序拼装 ─────────────────────
  const sectionBuilders = {
    education: () => {
      const line = educationLine(contact);
      return line ? [`## 教育背景`, '', line, ''] : [];
    },
    projects: () => {
      if (!projectBlocks.length) {
        return [
          '## 项目经历',
          '',
          // 素材不够就说清楚，不要拿别的方向的项目凑数
          `> 画像里没有与「${direction.label}」对得上的项目。这份简历只剩教育与技能，` +
            `投这个方向前先补一个相关项目，否则会被当成「什么都投」。`,
          '',
        ];
      }
      const out = ['## 项目经历', ''];
      for (const { project, bullets } of projectBlocks) {
        const stack = (project.stack ?? []).length ? `（${project.stack.join(' / ')}）` : '';
        out.push(`### ${project.name}${stack}`, '');
        for (const bullet of bullets) out.push(`- ${bullet}`);
        out.push('');
      }
      return out;
    },
    skills: () => {
      const skills = orderSkillsByDirection(profile?.skills ?? [], words);
      if (!skills.length) return [];
      // 主栈：命中方向关键词的技能，单独提一行 —— 招聘方第一眼看的就是它
      const main = skills.filter((skill) => scoreText(skill, words) > 0).slice(0, 6);
      const out = ['## 技能', ''];
      if (main.length) out.push(`**主栈**：${main.join(' · ')}`, '');
      out.push(skills.join(' · '), '');
      return out;
    },
  };

  const emitted = new Set();
  for (const key of direction.sections) {
    if (emitted.has(key)) continue;
    emitted.add(key);
    lines.push(...sectionBuilders[key]?.() ?? []);
  }

  if (!contactText) {
    lines.push('> 画像里没有联系方式。投出去没人能联系你 —— 先补 profile 的 contact 段。');
  }

  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  return {
    markdown,
    keptProjects: projectBlocks.map((block) => block.project.name),
    bullets: keptBullets,
    notice: projectBlocks.length
      ? ''
      : `画像里没有「${direction.label}」相关的项目，这份简历只剩教育与技能 —— 别拿它去投这个方向。`,
  };
}

/**
 * 用画像生成某个方向的模板。
 */
export function buildTemplate(profile, directionKey, { maxBullets = MAX_BULLETS, now = new Date() } = {}) {
  const direction = findDirection(directionKey);
  if (!direction) throw new Error(`没有这个简历方向：${directionKey}`);
  if (!profile || typeof profile !== 'object') throw new Error('缺少画像，生成不了简历模板');

  const rendered = renderDirectionResume(profile, direction, { maxBullets });

  // 方向相关性：画像文本里出现这个方向关键词的个数
  const profileText = JSON.stringify(profile).toLowerCase();
  const words = direction.keywords.split(/\s+/).filter(Boolean);
  const hits = words.filter((word) => profileText.includes(word.toLowerCase()));

  return {
    id: direction.key,
    direction: direction.key,
    name: direction.label,
    target: direction.target,
    markdown: rendered.markdown,
    keepProjects: rendered.keptProjects,
    bullets: rendered.bullets,
    relevance: { hits: hits.length, total: words.length, words: hits.slice(0, 6) },
    notice: rendered.notice,
    updatedAt: now.toISOString(),
    edited: false,
  };
}

/** 一次生成全部方向。 */
export function buildAllTemplates(profile, opts = {}) {
  const now = opts.now ?? new Date();
  return RESUME_DIRECTIONS.map((direction) => buildTemplate(profile, direction.key, { ...opts, now }));
}

/**
 * 合并「已存的模板」和「按画像重新生成的模板」。
 *
 * 规则：**用户手改过的优先**。`edited: true` 的模板不会被自动覆盖 ——
 * 后台重新生成一次就把人改的内容冲掉，是最不能接受的行为之一。
 */
export function mergeTemplates(existing, generated) {
  const byId = new Map((existing ?? []).map((item) => [item.id, item]));
  return generated.map((fresh) => {
    const old = byId.get(fresh.id);
    if (old?.edited && typeof old.markdown === 'string' && old.markdown.trim()) {
      return { ...old, stale: old.bullets !== fresh.bullets };
    }
    return fresh;
  });
}