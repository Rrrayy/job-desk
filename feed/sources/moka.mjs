/**
 * feed/sources/moka.mjs —— Moka 招聘 SaaS（校招通道，多租户）。
 *
 * 一家公司 = tenants.json 里的一行 `orgId`。解析器一份，换公司只填参数。
 * 用户裁决（2026-12-01）：**降级为情报源** —— 岗位名/城市/薪资照抓，
 * 但「链接」列写该公司的校招主页，不是岗位详情页。原因：
 *
 *   · Moka 接口 31 个字段里**没有 url/link**（实测全字段清单）；
 *   · 岗位级 URL 形如 `campus-recruitment/<orgId>/<siteId>#/job/<jobId>`，
 *     siteId 无公开接口、且部分租户（如 transwarp）无登录态时 302 循环。
 *
 * 所以拼 `#/job/<uuid>` 会得到打不开的假链接。**宁给主页，不给假入口。**
 *
 * 三个必须保留的坑：
 * 1. `mode` 只有 `social` / `campus`，**没有 intern**。`?mode=intern` → 403
 *    `{"message":"招聘模式 应该是其中一个 social, campus","code":3}`；
 *    `mode=social` 里标题含「实习」的是 0 条（实测）。所以 Moka 不能替代实习僧。
 * 2. 校招池**不清理陈旧岗**：transwarp 尾页有 2024-08 的实习岗、status 仍 open。
 *    不按届别/更新时间过滤，`new=N` 会天天虚高。见 `isStale` / `STALE_*`。
 * 3. `description` 是完整 JD HTML —— 档 1 不落库（CSV 无此列），别把 HTML 塞进岗位名。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';
import tenantFile from './tenants.json' with { type: 'json' };

/** 源 id：注册表键 + seen.json 的 key 前缀。 */
export const id = 'moka';
export const label = 'Moka 校招（多租户）';

/**
 * `来源` 列：这些岗位 hosted 在公司自己的校招站上 ⇒ `官网`。
 * 不是 `other`（那会给每行加一条 rowIssue）。
 */
export const channel = '官网';

/** 每小时一轮：R7 门禁要求 ≥1；校招池按天变化，1 h 足够，单租户每天仅 24 次请求。 */
export const intervalHours = 1;

/** GET 端点：`orgId` 在路径段里，所以按前缀声明。 */
export const endpoints = [
  {
    urlPrefix: 'https://api.mokahr.com/api-platform/v1/jobs/',
    reason: 'Moka 公开岗位列表接口，按 orgId 拼接；免鉴权，实测 200',
  },
];
export const readOnlyEndpoints = [];

/** 校招通道固定；不设 titleAllow（情报源，不筛岗位方向，由用户自己在列表里删）。 */
export const keywords = [{ q: 'campus', expectIntern: false }];

export const filters = {
  jobTypeAllow: null,
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|VP)/,
  titleAllow: null,
};

export const expect = { minRows: 3, minCompleteness: MIN_COMPLETENESS };

export const statusNote = '情报源：链接为公司校招主页（接口不给岗位级详情页）';

/** 租户清单：从 JSON 读，不在代码里硬编码公司名。 */
export const TENANTS = Array.isArray(tenantFile?.moka) ? tenantFile.moka : [];

const PAGE_SIZE = 100;
const MAX_PAGES = 5; // 单租户最多 500 条；校招池通常 < 100（实测 transwarp 34 / kehua 66）

/**
 * 陈旧岗判定（ARCH §6 硬规则，档 1.5 必须实现）。
 *
 * 两步，先届别后时间：
 * ① 标题能读出届别 N（`20\d{2}届` / `【\d{2}届】` / 裸 `27届`，实测三种都有）⇒ N < 当前年份就丢（STALE_COHORT）；
 * ② 读不出届别 ⇒ openedAt/updatedAt 超过 270 天丢（STALE_AGE）。
 *
 * 判定用的「当前年份」按**校招季**语义：2026-11 时 2026 届已毕业，2027 届在招，
 * 所以 N < 2027 丢。传入 `now` 让测试可控。
 *
 * @param {{ title?: string, openedAt?: string, updatedAt?: string }} row
 * @param {Date} now
 * @returns {'STALE_COHORT'|'STALE_AGE'|null}
 */
export function isStale(row, now = new Date()) {
  const title = typeof row?.title === 'string' ? row.title : '';
  const cohortYear = now.getFullYear() + 1; // 当前在招的是「明年毕业」那一届
  const full = title.match(/(20\d{2})届/);
  const short = title.match(/(?<!\d)(\d{2})届/);
  const num = full ? Number(full[1]) : short ? 2000 + Number(short[1]) : null;
  if (num !== null && Number.isFinite(num) && num < cohortYear) return 'STALE_COHORT';

  const stamp = row?.updatedAt || row?.openedAt;
  const at = stamp ? Date.parse(stamp) : NaN;
  // 0001-01-01 这类占位值虽能被 Date.parse，但代表「没有真实时间」，不能当陈旧岗证据。
  if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) {
    const ageDays = (now.getTime() - at) / 86400000;
    if (ageDays > 270) return 'STALE_AGE';
  }
  return null;
}

/**
 * 一条接口行 → 统一原始行。链接取租户主页（降级为情报源），不猜岗位 URL。
 * @param {object} item
 * @param {{ orgId: string, label: string, homeUrl: string }} tenant
 * @param {Date} now
 * @returns {object|null} null = 陈旧岗，已剔除
 */
function toRow(item, tenant, now) {
  const title = typeof item?.title === 'string' ? item.title : '';
  if (isStale(item, now)) return null;
  const locations = Array.isArray(item?.locations) ? item.locations : [];
  const city = locations.length > 0 && typeof locations[0]?.province === 'string' ? locations[0].province : '';
  const min = Number(item?.minSalary);
  const max = Number(item?.maxSalary);
  const salary = Number.isFinite(min) && min > 0
    ? Number.isFinite(max) && max > min ? `${min}-${max}K/月` : `${min}K/月`
    : '';
  return {
    jobId: String(item?.id ?? ''),
    company: tenant.label,
    jobTitle: title,
    city,
    salary,
    url: tenant.homeUrl,
    jobType: null,
    // 该源只有 mode=campus 通道（mode=intern 实测 403）⇒ 全部是校招
    kind: 'campus',
    postedAt: item?.openedAt ?? null,
  };
}

/**
 * 解析一批接口响应（纯函数，测试喂 fixture）。
 * @param {any} json
 * @param {object} tenant
 * @param {Date} [now]
 * @returns {{ cards: number, rows: Array<object>, stale: number, sourceId: string }}
 */
export function parseList(json, tenant, now = new Date()) {
  const list = json?.jobs;
  if (!Array.isArray(list)) {
    throw new Error(`Moka 响应缺少 jobs（拿到的是 ${json === null ? 'null' : typeof json}）`);
  }
  let stale = 0;
  const rows = [];
  for (const item of list) {
    const row = toRow(item, tenant, now);
    if (row === null) stale += 1;
    else if (row.jobId) rows.push(row);
  }
  return { cards: rows.length + stale, rows, stale, sourceId: id };
}

/** 抓一轮：每个租户分页拉完，合并去重（`jobId` 全局唯一 UUID）。 */
export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const now = new Date();
  const merged = new Map();
  let stale = 0;

  for (const tenant of TENANTS) {
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = `https://api.mokahr.com/api-platform/v1/jobs/${encodeURIComponent(tenant.orgId)}`
        + `?mode=campus&limit=${PAGE_SIZE}&offset=${offset}`;
      const result = await requestJson(url, {
        method: 'GET',
        sourceId: id,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Referer: `https://app.mokahr.com/campus_apply/${tenant.orgId}`,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      });
      const json = result.json ?? {};
      if (!Array.isArray(json.jobs)) {
        throw new Error(`Moka 响应缺少 jobs（orgId=${tenant.orgId}, status=${result.status}）：${JSON.stringify(json).slice(0, 200)}`);
      }
      const parsed = parseList(json, tenant, now);
      stale += parsed.stale;
      for (const row of parsed.rows) if (!merged.has(row.jobId)) merged.set(row.jobId, row);

      if (verbose) {
        console.log(`[moka] ${tenant.orgId} offset=${offset} → ${result.status} jobs=${json.jobs.length} total=${json.total ?? '?'} ${result.elapsedMs}ms`);
      }
      offset += PAGE_SIZE;
      const total = Number(json.total);
      if (!Number.isFinite(total) || offset >= total || json.jobs.length < PAGE_SIZE) break;
    }
  }

  const rows = [...merged.values()];
  if (stale > 0) console.log(`[moka] STALE_* 剔除 ${stale} 条陈旧岗（届别已过 / 更新超 270 天）`);
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
