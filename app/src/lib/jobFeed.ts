/**
 * lib/jobFeed.ts —— 「岗位情报」的加载器与归一化（v2.1）。
 *
 * 这是「看招聘信息不用手动导大表」的关键：
 * `feed/` 抓完把全部岗位写成 `app/dist/job-feed.js`（与 index.html 同目录），
 * 网页用 `<script src>` 加载它 —— `file://` 下 `fetch()` 会被同源策略拦掉，
 * 而 `<script>` 不会（2026-12-03 实测：静态引用与动态注入都能读到数据）。
 *
 * **岗位情报绝不写进 DB、绝不进 localStorage**：
 * - 它是「此刻在招的机会」，每天全量刷新，存下来只会越长越大且越来越旧；
 * - 它不参与「本周投递 / 漏斗」任何统计 —— 那不是你投的，是你看到的。
 * 用户点「想投」时才生成一条真正的 Application（走 api.addApplication）。
 *
 * 网页零网络承诺不破：这里只加载本地同目录的一个 .js 文件，不发任何请求。
 */

/** 一条岗位情报（字段**顺序**与 `feed/emit.mjs` 的 `JOB_FEED_FIELDS` 一致，按位置解析）。 */
export interface JobLead {
  company: string;
  jobTitle: string;
  city: string;
  salary: string;
  url: string;
  channel: string;
  /** 首次被发现的日期（YYYY-MM-DD） */
  discoveredAt: string;
  /**
   * 通道标记（feed 侧结构化给出）：'intern' | 'campus' | ''。
   * v2.2 起第 8 个字段、**末尾追加**；旧数据没有这一位，解析时归一成 ''
   * （空值交给 `lib/jobCategories.ts::classifyKind` 按渠道/标题兜底）。
   */
  kind: string;
}

/** 加载结果。`missing` = 还没跑过 feed，网页要给出明确的下一步指引。 */
export interface JobFeedState {
  status: 'ready' | 'missing';
  generatedAt: string | null;
  sources: string[];
  leads: JobLead[];
}

const FEED_FILE = './job-feed.js';

/** 全局变量名，与 `feed/emit.mjs::writeJobFeed` 一致。 */
const GLOBAL_KEY = '__JOB_FEED__';

/** 字段**顺序**必须与 `feed/emit.mjs` 的 `JOB_FEED_FIELDS` 一致（按位置解析）；
 *  名字可以不同：emit 侧叫 appliedAt（CSV 沿用的字段名），这边叫 discoveredAt（语义更准）。 */
const FIELDS: Array<keyof JobLead> = [
  'company',
  'jobTitle',
  'city',
  'salary',
  'url',
  'channel',
  'discoveredAt',
  'kind',
];

interface RawFeed {
  generatedAt?: unknown;
  sources?: unknown;
  total?: unknown;
  jobs?: unknown;
}

/**
 * 把 `window.__JOB_FEED__` 的原始载荷还原成 `JobLead[]`。
 *
 * 容错原则：**单个坏行跳过，不整批丢弃** —— 一条字段缺失不该让你看不到另外 2,000 条。
 * 但 `jobs` 不是数组时直接判 missing：那说明文件本身就是坏的，装作有数据更糟。
 *
 * @param {unknown} raw
 * @returns {JobFeedState}
 */
export function parseJobFeed(raw: unknown): JobFeedState {
  const missing: JobFeedState = { status: 'missing', generatedAt: null, sources: [], leads: [] };
  if (!raw || typeof raw !== 'object') return missing;
  const payload = raw as RawFeed;
  if (!Array.isArray(payload.jobs)) return missing;

  const leads: JobLead[] = [];
  for (const row of payload.jobs) {
    if (!Array.isArray(row)) continue;
    const record = {} as JobLead;
    FIELDS.forEach((field, index) => {
      const value = row[index];
      record[field] = value === null || value === undefined ? '' : String(value);
    });
    // 没有公司和岗位名的行没有意义（点进去也不知道投什么）
    if (!record.company || !record.jobTitle) continue;
    // v2.2：kind 归一 —— 只认 'intern' / 'campus'，其余（含旧数据缺位时的 undefined）归 ''
    if (record.kind !== 'intern' && record.kind !== 'campus') record.kind = '';
    leads.push(record);
  }

  return {
    status: 'ready',
    generatedAt: typeof payload.generatedAt === 'string' && payload.generatedAt ? payload.generatedAt : null,
    sources: Array.isArray(payload.sources) ? payload.sources.map((item) => String(item)) : [],
    leads,
  };
}

/**
 * 从已挂到 window 上的全局变量读（供测试与已注入场景直接用）。
 * @returns {JobFeedState}
 */
export function readGlobalJobFeed(): JobFeedState {
  const scope = globalThis as unknown as Record<string, unknown>;
  return parseJobFeed(scope[GLOBAL_KEY]);
}

/**
 * 动态注入 `<script src="./job-feed.js">` 并读取数据。
 *
 * 不写在 index.html 里是刻意的：`vite-plugin-singlefile` 会把模板里的 script 内联，
 * 而这份数据每天全量刷新、体积几百 KB，内联进 index.html 会直接撞穿 1 MB 红线。
 * 运行时注入则完全绕开构建期，且文件缺失时能优雅降级（status: 'missing'）。
 *
 * @param {number} [timeoutMs] 超时兜底：文件不存在时 script 的 error 事件在部分浏览器不触发
 * @returns {Promise<JobFeedState>}
 */
export function loadJobFeed(timeoutMs = 4000): Promise<JobFeedState> {
  const existing = readGlobalJobFeed();
  if (existing.status === 'ready') return Promise.resolve(existing);

  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (state: JobFeedState): void => {
      if (settled) return;
      settled = true;
      resolvePromise(state);
    };

    const target = document.createElement('script');
    target.src = FEED_FILE;
    target.async = true;
    target.onload = () => finish(readGlobalJobFeed());
    target.onerror = () => finish({ status: 'missing', generatedAt: null, sources: [], leads: [] });
    document.head.appendChild(target);

    // 兜底：file:// 下文件不存在时 onerror 有时不触发，别让界面永远转圈
    window.setTimeout(() => finish(readGlobalJobFeed()), timeoutMs);
  });
}

/**
 * 生成去重键：同一家公司 + 同一岗位名 = 同一条情报（feed 侧多源可能重复）。
 * @param {JobLead} lead
 * @returns {string}
 */
export function leadKey(lead: JobLead): string {
  return `${lead.company.trim().toLowerCase()}|${lead.jobTitle.trim().toLowerCase()}`;
}

/**
 * 情报里是否「已经投过」——按 公司 + 岗位名 比对已有投递，用来在列表上打「已投」标记。
 *
 * 刻意不比 `appliedAt`：情报的 discoveredAt 是「发现日」，投递的 appliedAt 是「你投的日子」，
 * 两者本来就不该相等；拿日期参与比对会让同一个岗位每天变一次「已投/未投」。
 *
 * @param {JobLead} lead
 * @param {Array<{ companyName: string, jobTitle: string }>} applied
 * @returns {boolean}
 */
export function isAlreadyApplied(lead: JobLead, applied: Array<{ companyName: string; jobTitle: string }>): boolean {
  const key = leadKey(lead);
  return applied.some((item) => leadKey({ ...lead, company: item.companyName, jobTitle: item.jobTitle }) === key);
}
