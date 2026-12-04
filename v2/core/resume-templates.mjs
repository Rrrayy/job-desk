/**
 * core/resume-templates.mjs —— 固定几个方向的简历模板。
 *
 * 为什么不是「每条岗位生成一份」：池子里两千多条岗位，一人一投 →
 * 简历会碎成几百份互不一致的文件，改一处要改几百处，也没法回答
 * 「我现在的主力简历长什么样」。
 *
 * 正确结构（这也是求职里的通行做法）：
 *   · 固定 4–6 个**方向模板**（后端 / 基础架构 / 大模型 / 算法 / 前端 / 测试…）
 *   · 每份模板都从同一份画像生成，只是**取舍不同**（哪些 bullet 进、技能怎么排）
 *   · 面对具体 JD 时，不新建简历，而是产出「针对这条 JD 该怎么调」的诊断
 *
 * 生成方式复用了 buildResume 的排序能力：把方向关键词当成一份「伪 JD」喂进去，
 * 同一套打分逻辑就会把该方向相关的 bullet 排到前面 —— 不需要另写一套排序。
 */

import { buildResume, toMarkdown } from './resume.mjs';

/**
 * 简历方向。故意只收「真的会单独投递」的方向 ——
 * 管培 / 运营 / 市场这些不是技术简历的主战场，不在这里。
 *
 * keywords 会被当成伪 JD 参与排序，所以它写的应该是**这个方向 JD 里真会出现的词**。
 */
export const RESUME_DIRECTIONS = [
  {
    key: 'backend',
    label: '后端 / 服务端',
    keywords: '后端 服务端 微服务 API 高并发 C++ Java Go 分布式 数据库 Redis 缓存 消息队列',
  },
  {
    key: 'infra',
    label: '基础架构 / 中间件',
    keywords: '基础架构 中间件 分布式 存储 内核 网络 协议 RPC 内存池 线程池 epoll 性能优化 编译器',
  },
  {
    key: 'llm',
    label: '大模型 / AI 应用',
    keywords: '大模型 LLM RAG Agent 推理 向量检索 Prompt 微调 多模态 应用开发',
  },
  {
    key: 'algorithm',
    label: '算法',
    keywords: '算法 机器学习 深度学习 推荐 搜索 NLP 视觉 模型训练 特征工程',
  },
  {
    key: 'frontend',
    label: '前端 / 全栈',
    keywords: '前端 全栈 Vue React 小程序 Node.js TypeScript 组件 页面性能',
  },
  {
    key: 'test',
    label: '测试 / 质量',
    keywords: '测试 自动化测试 测开 质量保障 用例 压测 缺陷 回归',
  },
];

const MAX_BULLETS = 6;

/** 按 key 取方向定义。 */
export function findDirection(key) {
  return RESUME_DIRECTIONS.find((item) => item.key === key) ?? null;
}

/**
 * 用画像生成某个方向的模板。
 *
 * 除了按方向排序，还要解决一个更根本的问题：
 * **如果画像里根本没有这个方向的东西，这份模板就是自欺欺人。**
 * 所以额外算一个 relevance（方向关键词在画像里命中几个），
 * 一个都没命中时给 notice，前端会明确说「这份模板基本等于通用版」。
 *
 * @param {object} profile 画像
 * @param {string} directionKey 方向 key
 * @param {{ maxBullets?: number, now?: Date }} [opts]
 */
export function buildTemplate(profile, directionKey, { maxBullets = MAX_BULLETS, now = new Date() } = {}) {
  const direction = findDirection(directionKey);
  if (!direction) throw new Error(`没有这个简历方向：${directionKey}`);
  if (!profile || typeof profile !== 'object') throw new Error('缺少画像，生成不了简历模板');

  // 伪 JD：只用来给 bullet 排序，不会出现在简历里
  const resume = buildResume({ profile, lead: null, jd: direction.keywords, maxBullets });

  // 方向相关性：画像文本里出现这个方向关键词的次数
  const profileText = JSON.stringify(profile).toLowerCase();
  const words = direction.keywords.split(/\s+/).filter(Boolean);
  const hits = words.filter((word) => profileText.includes(word.toLowerCase()));

  // 标题里的方向：六份模板要能一眼看出区别，不能被同一个 headline 抹平
  const markdown = toMarkdown({ ...resume, headline: direction.label }).replace(
    /^#\s(.+?)\s·\s.*$/m,
    `# $1 · ${direction.label}`,
  );

  return {
    id: direction.key,
    direction: direction.key,
    name: direction.label,
    markdown,
    bullets: resume.projects.reduce((sum, project) => sum + project.bullets.length, 0),
    // 命中几个方向关键词 / 一共几个 —— 前端据此提示「这份模板有多少料」
    relevance: { hits: hits.length, total: words.length, words: hits.slice(0, 6) },
    notice:
      hits.length === 0
        ? `画像里没有「${direction.label}」相关的内容，这份模板基本等于通用版 —— 别拿它去投这个方向。`
        : '',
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