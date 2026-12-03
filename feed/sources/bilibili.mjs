/**
 * feed/sources/bilibili.mjs —— B站自建招聘站（jobs.bilibili.com）校招 + 实习双通道。
 *
 * 这是第 5 个源，也是第一个**大厂自建**源：岗位接口自己维护，不经过 Moka/北森那类 SaaS。
 * 与那两个「情报源」的关键差别：**岗位详情页是真的**——
 * `https://jobs.bilibili.com/campus/positions/<id>` 实测 200，且页面内容与 id 对应
 * （不像北森的 SPA 空壳：真 ID 与瞎编 ID 返回字节完全相同）。所以链接列直接给详情页。
 *
 * 接口是两步（2026-12-01 主理人用真实浏览器 + 纯 Node 双双实测，纯 Node 即可，无需浏览器）：
 * ① GET  /api/auth/v1/csrf/token 取公开 csrf token；
 * ② POST /api/campus/position/positionList 分页拉岗位。
 *
 * 三个必须记住的坑：
 * 1. **`lunar-id` 是命门**：缺它直接 `{"code":-101,"message":"ajSessionId不能为空"}`。
 *    值可以自造 `lunar-<ms>-<13位随机数>`，不需要真浏览器；csrf 响应也没有 Set-Cookie。
 *    该头以及 `x-appkey` / `x-usertype` / `x-channel` / `x-csrf` 都是**无身份**头，
 *    已在 net.mjs 的 ALLOWED_HEADERS 里显式放行（见那里的理由注释）。
 * 2. **两个通道都要抓**：`workTypeList: ["3"]` 校招、`["0"]` 实习，各自翻页。
 * 3. 接口**没有薪资字段**，`salary` 恒空（missingSalary 计数等于 cards，预期行为）；
 *    `positionDescription` 是完整 JD，档 1 不落库，绝不塞进岗位名。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';

/** 源 id：注册表键 + seen.json 的 key 前缀。 */
export const id = 'bilibili';
export const label = 'B站招聘（校招+实习）';

/** 岗位 hosted 在 B站自己的招聘站上 ⇒ `官网`。 */
export const channel = '官网';

/** 每小时一轮：R7 门禁要求 ≥1；岗位池按天变化，1 h 足够。 */
export const intervalHours = 1;

/** GET 端点：csrf token 路径固定，无 query，按前缀声明。 */
export const endpoints = [
  {
    urlPrefix: 'https://jobs.bilibili.com/api/auth/v1/csrf/token',
    reason: 'B站公开 csrf token 接口，免登录、无 Set-Cookie；纯 Node 实测 200',
  },
];

/**
 * 唯一的非 GET 端点：查询公开岗位列表。
 *
 * R6 门禁靠正则认字面量，所以这里必须是**字面量数组**，数组内部不能出现 `[]`
 * （否则正则会在第一个 `]` 处提前截断，误判成「POST 没声明只读端点」）。
 */
export const readOnlyEndpoints = [
  {
    method: 'POST',
    url: 'https://jobs.bilibili.com/api/campus/position/positionList',
    readOnly: true,
    reason: '查询 B站公开的校园招聘岗位列表；无登录态、无写入，同 body 连发两次返回同一批岗位（实测）',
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

export const statusNote = '大厂自建源：链接为真实岗位详情页（实测可打开），比 SaaS 情报源强一档；无薪资字段';

const CSRF_URL = 'https://jobs.bilibili.com/api/auth/v1/csrf/token';
const LIST_URL = 'https://jobs.bilibili.com/api/campus/position/positionList';
const REFERER = 'https://jobs.bilibili.com/campus/positions';
const DETAIL_URL_PREFIX = `${REFERER}/`;
const COMPANY = '哔哩哔哩';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * 抓取口径（2026-12-01 主理人裁决改为拿满，不再按 pageSize=10 抽样）：
 * `pageSize=100` 实测被接口完整接受 —— 校招 83 条 1 页拿全，实习 293 条 3 页拿全，
 * 真跑共 5 次请求（1 csrf + 1 校招 + 3 实习）；翻页在 `list.length < PAGE_SIZE`
 * 或 `pageNum >= pages` 时立刻停，不会多发第 4 页空请求。
 * MAX_PAGES=5 是防御性上限：最坏 1 + 2×5 = 11 次，仍远低于 MAX_REQUESTS_PER_SOURCE=20。
 */
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

/**
 * `workTypeList` 的代码值：3 = 校招，0 = 实习（站点 banner `?type=3` / `?type=0` 实证）。
 * `kind` 直接跟着当前通道走：同一岗位若在两个通道都出现，campus 先抓先留（见 fetchJobs）。
 */
const CHANNELS = [
  { workType: '3', label: '校招', kind: 'campus' },
  { workType: '0', label: '实习', kind: 'intern' },
];

/**
 * 解析函数被单测直接调用时可能只传通道中文名，这里给出同样的映射；
 * 真抓时 `fetchJobs` 传 `ch.kind`（直接由 workType 决定），不走这个兜底。
 * @param {string} channelLabel
 * @param {unknown} explicit
 * @returns {'campus'|'intern'|''}
 */
function channelKind(channelLabel, explicit) {
  if (explicit === 'campus' || explicit === 'intern') return explicit;
  if (channelLabel === '实习') return 'intern';
  if (channelLabel === '校招') return 'campus';
  return '';
}

/**
 * 自造设备会话 ID。接口只要这个头非空，不校验真伪，也不需要浏览器指纹。
 * @returns {string}
 */
function makeLunarId() {
  return `lunar-${Date.now()}-${Math.floor(Math.random() * 1e13)}`;
}

/**
 * `2026-11-09 10:49:06` → `2026-11-09T10:49:06`（本地时间，不带 Z，与项目其它源一致）。
 * @param {unknown} value
 * @returns {string|null}
 */
function toPostedAt(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(value.trim());
  return match ? `${match[1]}T${match[2]}` : null;
}

/**
 * 陈旧岗判定（ARCH §6 硬规则，与 Moka/北森同款）。
 *
 * ① 标题能读出届别 N（`20\d{2}届` / `【\d{2}届】` / 裸 `\d{2}届`）⇒ N < 当前年份就丢；
 *    当前年份按校招季语义取 `now.getFullYear() + 1`（2026-11 时 2027 届在招）。
 *    lookbehind 防止把 `2027届` 里的 `27届` 当成短届别重复匹配。
 * ② 读不出届别 ⇒ `pushTime` 超 270 天丢；`0001-01-01` 这类占位日期当「无信号」。
 *
 * @param {{ positionName?: string, pushTime?: string }} row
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

  const stamp = typeof row?.pushTime === 'string' ? row.pushTime.replace(' ', 'T') : '';
  const at = stamp ? Date.parse(stamp) : NaN;
  // 0001-01-01 这类占位值能被 Date.parse，但代表「没有真实时间」，不能当陈旧岗证据。
  if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) {
    const ageDays = (now.getTime() - at) / 86400000;
    if (ageDays > 270) return 'STALE_AGE';
  }
  return null;
}

/**
 * 一条接口行 → 统一原始行。岗位名只 trim，不加「校招/实习」前缀（normalize 规定不许改写）。
 * @param {object} item
 * @param {Date} now
 * @param {'campus'|'intern'|''} kind 当前请求通道（不是岗位标题推断）
 * @returns {object|null} null = 陈旧岗，已剔除
 */
function toRow(item, now, kind) {
  if (isStale(item, now)) return null;
  const rawId = item?.id;
  const jobId = rawId === null || rawId === undefined ? '' : String(rawId);
  const title = typeof item?.positionName === 'string' ? item.positionName.trim() : '';
  return {
    jobId,
    company: COMPANY,
    jobTitle: title,
    city: typeof item?.workLocation === 'string' ? item.workLocation : '',
    salary: '',
    url: jobId ? `${DETAIL_URL_PREFIX}${jobId}` : '',
    jobType: null,
    // 接口行的 recruitType 是数字（1），不是契约里的 campus/intern ⇒ 只认请求通道
    kind,
    postedAt: toPostedAt(item?.pushTime),
  };
}

/**
 * 解析一批接口响应（纯函数，测试喂 fixture）。
 * @param {any} json
 * @param {string} [channelLabel] 报错定位（校招 / 实习）；缺省时也给 kind 一个兜底映射
 * @param {Date} [now]
 * @param {'campus'|'intern'|''} [kind] 当前通道，真抓时由 workType 决定
 * @returns {{ cards: number, rows: Array<object>, stale: number, sourceId: string }}
 */
export function parseList(json, channelLabel = '校招', now = new Date(), kind) {
  if (json?.code !== 0 || !Array.isArray(json?.data?.list)) {
    throw new Error(
      `B站响应(${channelLabel})异常：code=${json?.code ?? '—'}，data.list 不是数组（拿到的是 ${
        json?.data === null ? 'null' : typeof json?.data
      }）`,
    );
  }
  let stale = 0;
  const rows = [];
  const rowKind = channelKind(channelLabel, kind);
  for (const item of json.data.list) {
    const row = toRow(item, now, rowKind);
    if (row === null) stale += 1;
    else if (row.jobId) rows.push(row);
  }
  return { cards: rows.length + stale, rows, stale, sourceId: id };
}

/**
 * 抓一轮：一次 csrf + 两个通道各自分页，按 `jobId` 合并去重。
 * @param {{ verbose?: boolean }} [ctx]
 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const now = new Date();
  // 一次运行只生成一个 lunar-id，csrf 与所有列表请求全程复用同一个。
  const lunarId = makeLunarId();
  const commonHeaders = {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'user-agent': USER_AGENT,
    'x-appkey': 'ops.ehr-api.auth',
    'x-usertype': '2',
    'lunar-id': lunarId,
    referer: REFERER,
  };

  const csrfResult = await requestJson(CSRF_URL, { method: 'GET', sourceId: id, headers: commonHeaders });
  const csrfJson = csrfResult.json ?? {};
  if (csrfJson.code !== 0 || typeof csrfJson.data !== 'string' || csrfJson.data.length === 0) {
    throw new Error(
      `B站 csrf 响应异常：code=${csrfJson.code ?? '—'} status=${csrfResult.status}，body=${JSON.stringify(csrfJson).slice(0, 200)}`,
    );
  }
  const csrfToken = csrfJson.data;
  if (verbose) console.log(`[bilibili] csrf ok status=${csrfResult.status} ${csrfResult.elapsedMs}ms`);

  const merged = new Map();
  let stale = 0;
  for (const ch of CHANNELS) {
    const headers = {
      ...commonHeaders,
      'x-channel': 'campus',
      'x-csrf': csrfToken,
      'content-type': 'application/json',
    };
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const result = await requestJson(LIST_URL, {
        method: 'POST',
        sourceId: id,
        headers,
        body: {
          pageSize: PAGE_SIZE,
          pageNum: page,
          positionName: '',
          postCode: [],
          postCodeList: [],
          workLocationList: [],
          workTypeList: [ch.workType],
          // 这条保持站点实测 body 的原值，只有 workTypeList 随通道切换。
          positionTypeList: ['3'],
          deptCodeList: [],
          recruitType: null,
          practiceTypes: [],
          onlyHotRecruit: 0,
        },
      });
      const json = result.json ?? {};
      if (json.code !== 0 || !Array.isArray(json?.data?.list)) {
        throw new Error(
          `B站响应(${ch.label} page=${page})异常：code=${json.code ?? '—'} status=${result.status}，body=${JSON.stringify(json).slice(0, 200)}`,
        );
      }
      const parsed = parseList(json, ch.label, now, ch.kind);
      stale += parsed.stale;
      for (const row of parsed.rows) if (!merged.has(row.jobId)) merged.set(row.jobId, row);

      if (verbose) {
        console.log(
          `[bilibili] ${ch.label} page=${page} → ${result.status} rows=${json.data.list.length} total=${json.data.total ?? '?'} ${result.elapsedMs}ms`,
        );
      }
      const pages = Number(json.data.pages);
      if (!Number.isFinite(pages) || page >= pages || json.data.list.length < PAGE_SIZE) break;
    }
  }

  const rows = [...merged.values()];
  if (stale > 0) console.log(`[bilibili] STALE_* 剔除 ${stale} 条陈旧岗（届别已过 / 更新超 270 天）`);
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
