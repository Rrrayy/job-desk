/**
 * feed/sources/beisen.mjs —— 北森招聘 SaaS（校招通道，多租户）。
 *
 * 一家公司 = tenants.json 里的一行 `{subdomain, portalId, homeUrl}`。
 * 用户裁决（2026-12-01）：**降级为情报源** —— 链接列写站点校招主页。原因：
 *
 *   · 北森接口 77 个字段里没有岗位级 URL；
 *   · `/campus/position/<JobAdId>` 看着 200，其实是 SPA 空壳 ——
 *     真 ID `430045372` 与瞎编的 `999999999` 返回**字节完全相同**（MD5 b49e2893…），
 *     页面里搜不到任何岗位名。这正是美团详情页踩过的坑：200 ≠ 链接能用。
 *
 * 两个必记的坑：
 * 1. **不传 DisplayFields 也能 200 / Count 正常 / 10 行都在，但 LocNames/Degree/
 *    Station/DetailAddress/CashText 全空**（实测 `LocNames` 空 10/10）。
 *    城市是可空字段 ⇒ 档 1 留空，不为了填空去逆向 DisplayFields。
 * 2. `PostDate`/`EndTime` 恒为 `0001-01-01` ⇒ 发布日期拿不到，
 *    `postedAt` 留 null，发现日走 firstSeenDate（§5.1）。
 * 3. 校招池混陈旧岗（10 行里 1 条 2026 届，而今天是 2026-11）——必须按届别过滤。
 */

import { requestJson } from '../net.mjs';
import { MIN_COMPLETENESS } from '../normalize.mjs';
import tenantFile from './tenants.json' with { type: 'json' };

/** 租户清单：从 JSON 读，不在代码里硬编码公司名。放在 readOnlyEndpoints 之前，避免那里出现 `[]`。 */
export const TENANTS = Array.isArray(tenantFile?.beisen) ? tenantFile.beisen : [];

export const id = 'beisen';
export const label = '北森校招（多租户）';
export const channel = '官网';

/** 每小时一轮：R7 门禁要求 ≥1；校招池按天变化，1 h 足够，单租户每天仅 24 次请求。 */
export const intervalHours = 1;

/** 只有 POST 接口（查询岗位，无服务端写入）。 */
export const endpoints = [];
// 字面量数组 + spread：R6 门禁要求读到 `readOnlyEndpoints = [ ... method: ... url: ... ]`，
// 直接 `= (...).map(...)` 它认不出来（会误判成「POST 没声明只读端点」）。
// 租户仍是唯一数据源：加一家公司只改 tenants.json，这里自动多一条声明。
export const readOnlyEndpoints = [
  ...TENANTS.map((tenant) => ({
    method: 'POST',
    url: `https://${tenant.subdomain}.zhiye.com/api/Jobad/GetJobAdPageList`,
    readOnly: true,
    reason: `查询 ${tenant.label} 的公开岗位列表；无登录态、无写入，同 body 连发两次返回同一批岗位（实测）`,
  })),
];

export const keywords = [{ q: 'campus', expectIntern: false }];
export const filters = {
  jobTypeAllow: null,
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|VP)/,
  titleAllow: null,
};
export const expect = { minRows: 3, minCompleteness: MIN_COMPLETENESS };
export const statusNote = '情报源：链接为公司校招主页；PostDate 恒 0001-01-01，按发现日入库';

const PAGE_SIZE = 50;
const MAX_PAGES = 4;

/**
 * 陈旧岗判定：与 Moka 同一条硬规则（ARCH §6）。
 * 届别从标题读（`20\d{2}届` / `【\d{2}届】` / 裸 `27届`，实测三种都有）；读不出则用 `ChangeDate` 超 270 天兜底。
 * 注意 `PostDate` 恒 0001-01-01，**不能**拿它当发布时间用。
 *
 * @param {object} row 北森原始行
 * @param {Date} now
 * @returns {'STALE_COHORT'|'STALE_AGE'|null}
 */
export function isStale(row, now = new Date()) {
  const title = typeof row?.JobAdName === 'string' ? row.JobAdName : '';
  const cohortYear = now.getFullYear() + 1;
  const full = title.match(/(20\d{2})届/);
  const short = title.match(/(?<!\d)(\d{2})届/);
  const num = full ? Number(full[1]) : short ? 2000 + Number(short[1]) : null;
  if (num !== null && Number.isFinite(num) && num < cohortYear) return 'STALE_COHORT';

  const stamp = row?.ChangeDate;
  const at = stamp ? Date.parse(stamp) : NaN;
  // 0001-01-01 这类占位值是合法日期字符串，但减出来是 2000 年 ⇒ 必须当「无信号」，
  // 否则一条没有真实变更时间的岗会被误判成陈旧岗（测试 ⑧ 钉死这条）。
  if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) {
    const ageDays = (now.getTime() - at) / 86400000;
    if (ageDays > 270) return 'STALE_AGE';
  }
  return null;
}

/** 北森字段 → 统一原始行。ID 用 `JobAdId`（稳定数字 ID，`JobId` 恒 0 不能用）。 */
function toRow(item, tenant, now) {
  if (isStale(item, now)) return null;
  const jobAdId = Number(item?.JobAdId);
  const title = typeof item?.JobAdName === 'string' ? item.JobAdName : '';
  const cash = item?.CashText;
  return {
    jobId: Number.isFinite(jobAdId) && jobAdId > 0 ? `beisen-${jobAdId}` : '',
    company: tenant.label,
    jobTitle: title,
    // 不传 DisplayFields ⇒ LocNames 空数组。城市是可空字段，留空不猜。
    city: Array.isArray(item?.LocNames) && item.LocNames.length > 0 ? String(item.LocNames[0]) : '',
    salary: typeof cash === 'string' ? cash : '',
    url: tenant.homeUrl,
    jobType: null,
    // 请求体 Category=['2'] 固定为校招（源码实证）⇒ 全部是校招
    kind: 'campus',
    // PostDate 恒 0001-01-01，当发布时间是假信息 ⇒ 一律 null
    postedAt: null,
  };
}

/**
 * 解析接口响应（纯函数）。
 * @param {any} json
 * @param {object} tenant
 * @param {Date} [now]
 */
export function parseList(json, tenant, now = new Date()) {
  const list = json?.Data;
  if (!Array.isArray(list)) {
    throw new Error(`北森响应缺少 Data（拿到的是 ${json === null ? 'null' : typeof json}）`);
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

export async function fetchJobs(ctx = {}) {
  const verbose = ctx.verbose === true;
  const now = new Date();
  const merged = new Map();
  let stale = 0;

  for (const tenant of TENANTS) {
    const url = `https://${tenant.subdomain}.zhiye.com/api/Jobad/GetJobAdPageList`;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await requestJson(url, {
        method: 'POST',
        sourceId: id,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/plain, */*',
          Referer: tenant.homeUrl,
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
        body: {
          PageIndex: page,
          PageSize: PAGE_SIZE,
          Category: ['2'], // 2 = 校招（源码实证）；1 = 社招；本源只做校招
          PortalId: tenant.portalId,
        },
      });
      const json = result.json ?? {};
      if (!Array.isArray(json.Data)) {
        throw new Error(`北森响应缺少 Data（tenant=${tenant.subdomain}, status=${result.status}）：${JSON.stringify(json).slice(0, 200)}`);
      }
      const parsed = parseList(json, tenant, now);
      stale += parsed.stale;
      for (const row of parsed.rows) if (!merged.has(row.jobId)) merged.set(row.jobId, row);

      if (verbose) {
        console.log(`[beisen] ${tenant.subdomain} page=${page} → ${result.status} rows=${json.Data.length} Count=${json.Count ?? '?'} ${result.elapsedMs}ms`);
      }
      const total = Number(json.Count);
      if (!Number.isFinite(total) || (page + 1) * PAGE_SIZE >= total || json.Data.length < PAGE_SIZE) break;
    }
  }

  const rows = [...merged.values()];
  if (stale > 0) console.log(`[beisen] STALE_* 剔除 ${stale} 条陈旧岗（届别已过 / 更新超 270 天）`);
  return { cards: rows.length, rows, glyphMisses: 0, sourceId: id };
}
