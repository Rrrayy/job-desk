/**
 * feed/sources/xiaohongshu.mjs —— 小红书自建招聘站（job.xiaohongshu.com）校招 + 实习双通道。
 *
 * 第 6 个源，第二个**大厂自建**源（第一个是 B站）。与 B站同档：岗位详情页是真的——
 * SPA 是 history 路由，路由表里实打实有 `position/:id`（campus 与 intern 各一条），
 * `https://job.xiaohongshu.com/campus/position/<id>` 与 `/intern/position/<id>` 实测 200。
 * 这不是北森那种假绿：北森的路径在路由表里根本不存在，这里的是真实路由。
 *
 * 接口一步到位（2026-12-02 主理人从 main.78840e4.js + 51 个懒加载 chunk 里挖出后纯 Node 实测）：
 * POST https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition
 * body `{"pageNum":1,"pageSize":100,"recruitType":"campus"}` →
 * `{"statusCode":200,"data":{"total":533,"totalPage":6,"list":[...]}}`，免登录、无 WAF、无 Set-Cookie。
 *
 * 五个必须记住的事实：
 * 1. **`recruitType` 是通道枚举（不是岗位属性）**：`"campus"` 533 / `"intern"` 291 /
 *    `"social"` 899 / `"top_intern"` 该接口不认（statusCode 999 参数异常）。前端枚举定义在
 *    main bundle：`Social="social", Campus="campus", Intern="intern", TopIntern="top_intern"`。
 *    校招池里混着实习岗（如【28届实习】xx，详情里 `recruitType:"intern_recruit"`）——
 *    这是站点自己的组织方式，两个通道都抓、按 `positionId` 去重（campus 在前、campus 优先）。
 * 2. **headers 零特殊**：accept / user-agent / content-type / referer 全是 net.mjs 原有白名单，
 *    不需要 B站那种自造头。
 * 3. 接口**没有薪资字段**，`salary` 恒空（missingSalary 计数等于 cards，预期行为）；
 *    `duty` / `qualification` 是完整 JD，档 1 不落库，绝不塞进岗位名。
 * 4. `publishTime` 是**纯日期** `2026-12-02`（没有时间部分），原样透传，不补 T00:00:00。
 * 5. 主包（main.js 2.2 MB）里只有反爬接口（`/api/p/pj` = getHoneypot，响应会被 eval），
 *    岗位 API 全部住在懒加载 chunk 里——静态分析要认准 `q.ok.request(R({path:...}))`
 *    这个封装形态，别再主包里大海捞针。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';

/** 源 id：注册表键 + seen.json 的 key 前缀。 */
export const id = 'xiaohongshu';
export const label = '小红书招聘（校招+实习）';

/** 岗位 hosted 在小红书自己的招聘站上 ⇒ `官网`。 */
export const channel = '官网';

/** 每小时一轮：R7 门禁要求 ≥1；岗位池按天变化，1 h 足够。 */
export const intervalHours = 1;

/** 本源没有 GET 请求（列表与详情都是 POST/GET 且详情不抓），声明为空数组。 */
export const endpoints = [];

/**
 * 唯一的非 GET 端点：查询公开岗位列表。
 *
 * R6 门禁靠正则认字面量，所以这里必须是**字面量数组**，数组内部不能出现 `]`
 * （否则正则会在第一个 `]` 处提前截断，误判成「POST 没声明只读端点」）。
 */
export const readOnlyEndpoints = [
  {
    method: 'POST',
    url: 'https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition',
    readOnly: true,
    reason: '查询小红书公开招聘岗位列表；无登录态、无写入，同 body 连发两次返回同一批岗位（实测）',
  },
];

/** 校招 + 实习双通道；`filters` 仍按情报源口径，不在标题上做岗位方向筛选。 */
export const keywords = [
  { q: 'campus', expectIntern: false },
  { q: 'intern', expectIntern: true },
];

export const filters = {
  jobTypeAllow: null,
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|VP)/,
  titleAllow: null,
};

export const expect = { minRows: 3, minCompleteness: MIN_COMPLETENESS };

export const statusNote =
  '大厂自建源：history 路由详情页（实测路由表有 position/:id，200 可打开），比 SaaS 情报源强一档；无薪资字段；校招池混有实习岗，双通道按 positionId 去重';

const LIST_URL = 'https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition';
const SITE_BASE = 'https://job.xiaohongshu.com';
const COMPANY = '小红书';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * 抓取口径：`pageSize=100` 实测被接口完整接受——campus 533 条 6 页、intern 291 条 3 页，
 * 真跑共 9 次请求；翻页在 `list.length < PAGE_SIZE` 或 `pageNum >= totalPage` 时立刻停。
 * MAX_PAGES=8 是防御性上限：最坏 2 × 8 = 16 次，仍低于 MAX_REQUESTS_PER_SOURCE=20。
 */
const PAGE_SIZE = 100;
const MAX_PAGES = 8;

/** `recruitType` 的两个通道值与详情页路由段（路由表实测：campus/intern 各有 `position/:id`）。 */
const CHANNELS = [
  { recruitType: 'campus', label: '校招', path: 'campus' },
  { recruitType: 'intern', label: '实习', path: 'intern' },
];

/**
 * `2026-12-02` 纯日期校验。小红书只给日期不给时间，原样透传（不补 T00:00:00）。
 * @param {unknown} value
 * @returns {string|null}
 */
function toPostedAt(value) {
  if (typeof value !== 'string') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : null;
}

/**
 * 陈旧岗判定（ARCH §6 硬规则，与 B站/Moka/北森同款）。
 *
 * ① 标题能读出届别 N（`20\d{2}届` / `【\d{2}届】` / 裸 `\d{2}届`）⇒ N < 当前年份就丢；
 *    当前年份按校招季语义取 `now.getFullYear() + 1`（2026-12 时 2027 届在招）。
 *    lookbehind 防止把 `2027届` 里的 `27届` 当成短届别重复匹配。
 * ② 读不出届别 ⇒ `publishTime` 超 270 天丢（纯日期，Date.parse 按 UTC 零点解析，够用）。
 *
 * @param {{ positionName?: string, publishTime?: string }} row
 * @param {Date} [now]
 * @returns {'STALE_COHORT'|'STALE_AGE'|null}
 */
export function isStale(row, now = new Date()) {
  const title = typeof row?.positionName === 'string' ? row.positionName : '';
  const cohortYear = now.getFullYear() + 1;
  const full = title.match(/(20\d{2})届/);
  const short = title.match(/(?<!\d)(\d{2})届/);
  const num = full ? Number(full[1]) : short ? 2000 + Number(short[1]) : null;
  if (num !== null && Number.isFinite(num) && num < cohortYear) return 'STALE_COHORT';

  const stamp = typeof row?.publishTime === 'string' ? row.publishTime.trim() : '';
  const at = stamp ? Date.parse(stamp) : NaN;
  // 0001-01-01 这类占位值能被 Date.parse，但代表「没有真实时间」，不能当陈旧岗证据。
  if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) {
    const ageDays = (now.getTime() - at) / 86400000;
    if (ageDays > 270) return 'STALE_AGE';
  }
  return null;
}

/**
 * `recruitType` → 契约里的 kind。只认 `campus` / `intern` 两个字面量；
 * 站点自己还有 `social` / `intern_recruit` 等值，都不在契约里，归 `''` 让调用方兜底。
 * @param {unknown} value
 * @returns {'campus'|'intern'|''}
 */
function toKind(value) {
  if (value === 'campus' || value === 'intern') return value;
  return '';
}

/**
 * 一条接口行 → 统一原始行。岗位名只 trim，不加「校招/实习」前缀（normalize 规定不许改写）。
 * @param {object} item
 * @param {{ label: string, path: string, recruitType?: string }} channelInfo 当前通道
 * @param {Date} now
 * @returns {object|null} null = 陈旧岗，已剔除
 */
function toRow(item, channelInfo, now) {
  if (isStale(item, now)) return null;
  const rawId = item?.positionId;
  const jobId = rawId === null || rawId === undefined ? '' : String(rawId);
  const title = typeof item?.positionName === 'string' ? item.positionName.trim() : '';
  // 单条自带 recruitType 优先；站点值（如 intern_recruit）不在契约里时用本页请求的 body 值。
  // channelInfo.path 与 body.recruitType 同值（campus / intern），供只传路由段的调用方兜底。
  const kind = toKind(item?.recruitType) || toKind(channelInfo?.recruitType) || toKind(channelInfo?.path);
  return {
    jobId,
    company: COMPANY,
    jobTitle: title,
    city: typeof item?.workplace === 'string' ? item.workplace : '',
    salary: '',
    url: jobId ? `${SITE_BASE}/${channelInfo.path}/position/${jobId}` : '',
    jobType: null,
    kind,
    postedAt: toPostedAt(item?.publishTime),
  };
}

/**
 * 解析一批接口响应（纯函数，测试喂 fixture）。
 * @param {any} json
 * @param {{ label: string, path: string }} channelInfo 通道（label 报错定位、path 决定 URL）
 * @param {Date} [now]
 * @returns {{ cards: number, rows: Array<object>, stale: number, sourceId: string }}
 */
export function parseList(json, channelInfo, now = new Date()) {
  const label = channelInfo?.label ?? '?';
  if (json?.statusCode !== 200 || !Array.isArray(json?.data?.list)) {
    throw new Error(
      `小红书响应(${label})异常：statusCode=${json?.statusCode ?? '—'}，alertMsg=${json?.alertMsg ?? '—'}，data.list 不是数组（拿到的是 ${
        json?.data === null ? 'null' : typeof json?.data
      }）`,
    );
  }
  let stale = 0;
  const rows = [];
  for (const item of json.data.list) {
    const row = toRow(item, channelInfo, now);
    if (row === null) stale += 1;
    else if (row.jobId) rows.push(row);
  }
  return { cards: rows.length + stale, rows, stale, sourceId: id };
}

/**
 * 抓一轮：两个通道各自分页，按 `jobId` 合并去重（campus 在前，campus 优先保留）。
 * @param {{ verbose?: boolean }} [ctx]
 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const now = new Date();
  const headers = {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'user-agent': USER_AGENT,
    referer: `${SITE_BASE}/campus`,
    'content-type': 'application/json',
  };

  const merged = new Map();
  let stale = 0;
  for (const ch of CHANNELS) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const result = await requestJson(LIST_URL, {
        method: 'POST',
        sourceId: id,
        headers,
        body: {
          pageNum: page,
          pageSize: PAGE_SIZE,
          recruitType: ch.recruitType,
        },
      });
      const json = result.json ?? {};
      if (json.statusCode !== 200 || !Array.isArray(json?.data?.list)) {
        throw new Error(
          `小红书响应(${ch.label} page=${page})异常：statusCode=${json.statusCode ?? '—'} alertMsg=${json.alertMsg ?? '—'} status=${result.status}，body=${JSON.stringify(json).slice(0, 200)}`,
        );
      }
      const parsed = parseList(json, ch, now);
      stale += parsed.stale;
      for (const row of parsed.rows) if (!merged.has(row.jobId)) merged.set(row.jobId, row);

      if (verbose) {
        console.log(
          `[xiaohongshu] ${ch.label} page=${page} → ${result.status} rows=${json.data.list.length} total=${json.data.total ?? '?'} ${result.elapsedMs}ms`,
        );
      }
      const totalPage = Number(json.data.totalPage);
      if (!Number.isFinite(totalPage) || page >= totalPage || json.data.list.length < PAGE_SIZE) break;
    }
  }

  const rows = [...merged.values()];
  if (stale > 0) console.log(`[xiaohongshu] STALE_* 剔除 ${stale} 条陈旧岗（届别已过 / 发布超 270 天）`);
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
