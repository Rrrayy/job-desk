/**
 * lib/jobCategories.ts —— 「岗位」页四维分类的纯函数层（v2.2）。
 *
 * 四个维度：岗位方向（classifyJob）· 校招/实习（classifyKind）· 城市分组（countByCity）
 * · 公司聚合（groupByCompany）。全部只读、可单测 —— UI（JobsView）不重复实现判定。
 *
 * 两条口径：
 * 1. 方向判定**从特殊到一般**：AI 最先（否则「AI 平台后端开发」会被后端先吃掉），
 *    设计最后；都不中归 other。不猜、不降级 —— 归 other 是诚实，硬塞是污染。
 * 2. 通道判定 unknown 只进「全部」，**绝不**被 UI 硬塞进校招或实习：
 *    假分类比没分类更糟（用户会照着筛出的「校招」去投已经截止的岗）。
 */

import type { JobLead } from './jobFeed';

/* ------------------------------ 维度一：岗位方向 ------------------------------ */

/** 岗位方向。顺序即 UI 展示顺序（other 固定垫底）。 */
export type JobCategory =
  | 'backend'
  | 'frontend'
  | 'ai'
  | 'data'
  | 'qa'
  | 'product'
  | 'ops'
  | 'design'
  | 'other';

/** 方向的固定展示顺序（不含 other —— other 在 UI 上永远排最后） */
export const JOB_CATEGORY_ORDER: readonly JobCategory[] = [
  'backend',
  'frontend',
  'ai',
  'data',
  'qa',
  'product',
  'ops',
  'design',
  'other',
];

/** 方向 → 中文标签（UI 标签行 / 行内 badge 共用，别在组件里各写一遍） */
export const JOB_CATEGORY_LABEL: Record<JobCategory, string> = {
  backend: '后端',
  frontend: '前端',
  ai: '算法·AI',
  data: '数据',
  qa: '测试',
  product: '产品',
  ops: '运营',
  design: '设计',
  other: '其他',
};

/**
 * 方向关键词表，**数组顺序即匹配优先级**（从特殊到一般）。
 * 关键词全部小写：匹配前先把标题 toLowerCase。
 */
const CATEGORY_KEYWORDS: ReadonlyArray<{ category: JobCategory; keywords: readonly string[] }> = [
  {
    category: 'ai',
    keywords: ['大模型', 'llm', 'agent', '机器学习', '深度学习', '算法', 'nlp', 'cv', '推荐', '搜索', 'ai'],
  },
  {
    category: 'backend',
    keywords: ['后端', '后台', '服务端', 'java', 'c++', 'golang', 'go', 'python', 'node.js', '全栈', '研发工程师'],
  },
  {
    category: 'frontend',
    keywords: ['前端', 'web', 'h5', '小程序', 'react', 'vue', '客户端', 'android', 'ios'],
  },
  { category: 'data', keywords: ['数据开发', '数据分析', '数仓', 'etl', 'bi'] },
  { category: 'qa', keywords: ['测试', 'qa', '质量'] },
  { category: 'product', keywords: ['产品经理', '产品策划'] },
  { category: 'ops', keywords: ['运营', '内容', '用户运营', '活动'] },
  { category: 'design', keywords: ['设计', 'ui', 'ux', '视觉', '交互'] },
];

/**
 * 单个关键词命中判定。
 *
 * 纯 ASCII 关键词按**独立 token** 匹配（前后不能是字母数字）：'go' / 'ai' / 'cv' /
 * 'bi' 这类短词若用朴素 includes 会吞掉 'golang' 之外的英文单词（如 domain、
 * candidate），产生荒谬分类；中文关键词没有这个问题，直接包含匹配。
 */
function matchesKeyword(title: string, keyword: string): boolean {
  if (!/^[\x21-\x7e]+$/.test(keyword)) return title.includes(keyword);
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(title);
}

/**
 * 岗位方向判定。按 CATEGORY_KEYWORDS 的顺序取**第一个**命中的类别；
 * `/` 分隔的多方向标题（如「后端/前端」）按优先级命中任一即可。
 *
 * @param {string} title 岗位名（原始大小写均可，内部统一小写）
 * @returns {JobCategory} 不中任何关键词时返回 'other'
 */
export function classifyJob(title: string): JobCategory {
  const normalized = title.toLowerCase();
  for (const { category, keywords } of CATEGORY_KEYWORDS) {
    for (const keyword of keywords) {
      if (matchesKeyword(normalized, keyword)) return category;
    }
  }
  return 'other';
}

/* ------------------------------ 维度二：校招 / 实习 ------------------------------ */

export type JobKind = 'intern' | 'campus' | 'unknown';

/** JobKind → 中文标签（unknown 不进筛选行，只在「全部」里） */
export const JOB_KIND_LABEL: Record<Exclude<JobKind, 'unknown'>, string> = {
  campus: '校招',
  intern: '实习',
};

/** 结构化 kind 能直接判定就不再兜底（feed 侧的信息永远比猜测可信） */
function kindOf(lead: Pick<JobLead, 'kind'>): 'intern' | 'campus' | '' {
  if (lead.kind === 'intern' || lead.kind === 'campus') return lead.kind;
  return '';
}

/** 渠道兜底：实习僧 / 美团 源全是实习，Moka / 北森 源全是校招（feed 源的固有语义） */
function kindOfChannel(channel: string): 'intern' | 'campus' | '' {
  const name = channel.trim();
  if (name === '实习僧' || name === '美团') return 'intern';
  if (name === 'Moka' || name === '北森') return 'campus';
  return '';
}

/** 标题兜底：实习/intern → 实习；校招/应届/届/管培 → 校招（「27届」这类届数写法也命中） */
function kindOfTitle(jobTitle: string): 'intern' | 'campus' | '' {
  const title = jobTitle.toLowerCase();
  if (title.includes('实习') || title.includes('intern')) return 'intern';
  if (title.includes('校招') || title.includes('应届') || title.includes('届') || title.includes('管培')) {
    return 'campus';
  }
  return '';
}

/**
 * 校招 / 实习判定：结构化 kind → 渠道 → 标题，三层兜底，
 * 都不中返回 'unknown'（UI 只让它进「全部」，不硬塞）。
 */
export function classifyKind(lead: Pick<JobLead, 'kind' | 'channel' | 'jobTitle'>): JobKind {
  return kindOf(lead) || kindOfChannel(lead.channel) || kindOfTitle(lead.jobTitle) || 'unknown';
}

/* ------------------------------ 维度三/四：计数与分组 ------------------------------ */

/** 各方向的岗位数（UI 标签行直接消费；键齐全，未出现的方向为 0） */
export function countByCategory(leads: JobLead[]): Record<JobCategory, number> {
  const counts: Record<JobCategory, number> = {
    backend: 0,
    frontend: 0,
    ai: 0,
    data: 0,
    qa: 0,
    product: 0,
    ops: 0,
    design: 0,
    other: 0,
  };
  for (const lead of leads) counts[classifyJob(lead.jobTitle)] += 1;
  return counts;
}

/** 校招 / 实习 / unknown 的岗位数（unknown 计数保留给调试与测试，UI 不展示） */
export function countByKind(leads: JobLead[]): Record<JobKind, number> {
  const counts: Record<JobKind, number> = { intern: 0, campus: 0, unknown: 0 };
  for (const lead of leads) counts[classifyKind(lead)] += 1;
  return counts;
}

/** 公司聚合组：按公司名排序（zh 拼音序），组内保持原顺序 */
export interface CompanyGroup {
  company: string;
  leads: JobLead[];
}

export function groupByCompany(leads: JobLead[]): CompanyGroup[] {
  const map = new Map<string, JobLead[]>();
  for (const lead of leads) {
    const bucket = map.get(lead.company);
    if (bucket) bucket.push(lead);
    else map.set(lead.company, [lead]);
  }
  return [...map.entries()]
    .map(([company, grouped]) => ({ company, leads: grouped }))
    .sort((a, b) => a.company.localeCompare(b.company, 'zh'));
}

export interface CityCount {
  city: string;
  count: number;
}

/**
 * 城市计数。一条情报的 city 可能是「上海市,北京」多值串 —— 沿用 JobsView 既有
 * 拆分正则（[，,、/]），每个城市各计一次；按数量降序（同数按名称 zh 序）。
 */
export function countByCity(leads: JobLead[]): CityCount[] {
  const counts = new Map<string, number>();
  for (const lead of leads) {
    for (const part of lead.city.split(/[，,、/]/)) {
      const name = part.trim();
      if (!name) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([city, count]) => ({ city, count }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, 'zh'));
}
