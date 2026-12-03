/**
 * feed/emit.mjs —— CSV 序列化与追加写。表头常量住在这里（`app/scripts/feed-contract.test.mjs` 也 import 它）。
 *
 * 两条容易静默出错的规矩，都写在这里而不是调用方：
 *
 * 1. **追加，不是重写**。同一天第二次跑只把新增行追加到当天文件末尾（第一次创建时写表头）。
 *    否则 10:00 那次的新行会把 08:00 那次的 20 行抹掉，而那 20 行已经在 seen 里、
 *    永远不会再出现 —— 用户永远看不到，且没有任何报错。
 * 2. **`投递日期` 只来自 seen 的 `firstSeenDate`**（由 cli 填进 `record.appliedAt`）。
 *    本文件绝不读 `Date.now()`：一旦这里自己算日期，同一岗位每天都会多出一行，
 *    而测试全绿、界面正常，只能靠用户自己发现库里越长越多。
 */

import { appendText, ensureDir, exists, joinPath, readText, writeTextAtomic } from './io.mjs';

/**
 * 7 列表头，顺序固定，**一字不改**。
 * 全部命中 `app/src/lib/csvImport.ts` 的 `FIELD_ALIASES`（实测 7/7）。
 */
export const CSV_HEADERS = ['公司', '岗位', '城市', '薪资', '链接', '来源', '投递日期'];

/** UTF-8 BOM：Excel 双击打开不乱码；`parseCSV` 会自己 `replace(/^\uFEFF/,'')`。 */
const BOM = '\uFEFF';

/** 表头 → 记录字段。加列必须同时改 `csvImport.ts` 的别名表，否则 `check:feed-contract` 会红。 */
const HEADER_FIELDS = {
  公司: 'company',
  岗位: 'jobTitle',
  城市: 'city',
  薪资: 'salary',
  链接: 'url',
  来源: 'channel',
  投递日期: 'appliedAt',
};

/**
 * @returns {string} `公司,岗位,城市,薪资,链接,来源,投递日期`
 */
export function csvHeaderLine() {
  return CSV_HEADERS.join(',');
}

/**
 * 单个字段的编码：仅当含 `,` `"` `\n` `\r` 时用 `"` 包裹，内部 `"` → `""`。
 * 空值输出空串（不带引号）—— 与 `csvImport.ts` 的 `parseCSV` 规则一致。
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvField(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (!/[,",\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * 一条记录 → 一行 CSV（不含换行）。
 * @param {object} record
 * @returns {string}
 */
export function toCsvRow(record) {
  return CSV_HEADERS.map((header) => escapeCsvField(record?.[HEADER_FIELDS[header]])).join(',');
}

/**
 * 追加写当天的 CSV。
 *
 * @param {string} dir 产物根目录（`feed-out`）
 * @param {string} dateIso 本地日期 `YYYY-MM-DD`（与 `投递日期` 同源）
 * @param {Array<object>} records 要追加的记录（`appliedAt` 必须已经填好）
 * @returns {{ file: string, appended: number }}
 */
export function appendCsv(dir, dateIso, records) {
  const list = Array.isArray(records) ? records : [];
  const file = joinPath(dir, `jobs-${dateIso}.csv`);
  const lines = list.map((record) => toCsvRow(record));

  if (!exists(file) || (readText(file) ?? '') === '') {
    // 第一次写：BOM + 表头 + 行
    ensureDir(dir);
    const body = `${BOM}${csvHeaderLine()}\n${lines.length ? `${lines.join('\n')}\n` : ''}`;
    writeTextAtomic(file, body);
    return { file, appended: lines.length };
  }

  // 后续写：只追加，表头不再写
  if (lines.length) appendText(file, `${lines.join('\n')}\n`);
  return { file, appended: lines.length };
}

/**
 * 写「岗位情报」数据文件，供网页用 `<script src>` 直接加载（v2.1）。
 *
 * 为什么是独立 `.js` 而不是 JSON：`file://` 下 `fetch('job-feed.json')` 会被
 * CORS/同源策略拦掉，而 `<script src>` 不会 —— 这是「网页零网络 + 自动看到岗位」
 * 能同时成立的唯一路子（2026-12-03 实测：静态与动态注入均能读到数据）。
 *
 * 为什么是**全量快照**而不是追加：岗位池是"此刻在招的有什么"，过期岗要消失；
 * CSV 那份是"我发现了哪些新岗位"（只追加、去重基线在 seen.json），两者语义不同。
 *
 * 字段用定长数组而不是对象：2,000+ 条时对象键名会白占几十 KB。
 * 顺序与 `JOB_FEED_FIELDS` 一致，网页侧按同一张表还原。第 8 列 `kind` 是校招/实习
 * 结构化标记（`intern` / `campus` / `''`），**只能追加在末尾**：网页侧按位置解析旧快照，
 * 前 7 列的位置一动，历史数据的公司/岗位就会错位。
 *
 * @param {string} dir 目标目录（通常是 `app/dist`，与 index.html 同目录）
 * @param {Array<object>} records 本轮全部岗位记录（不是仅新增）
 * @param {{ generatedAt: string, sources?: Array<string> }} meta
 * @returns {{ file: string, count: number, bytes: number }}
 */
export function writeJobFeed(dir, records, meta = {}) {
  const list = Array.isArray(records) ? records : [];
  const jobs = list.map((record) => JOB_FEED_FIELDS.map((field) => {
    const value = record?.[field];
    return value === null || value === undefined ? '' : String(value);
  }));
  const payload = {
    generatedAt: typeof meta.generatedAt === 'string' ? meta.generatedAt : '',
    sources: Array.isArray(meta.sources) ? meta.sources : [],
    fields: JOB_FEED_FIELDS,
    total: jobs.length,
    jobs,
  };
  const body = `window.__JOB_FEED__=${JSON.stringify(payload)};\n`;
  const file = joinPath(dir, 'job-feed.js');
  ensureDir(dir);
  writeTextAtomic(file, body);
  return { file, count: jobs.length, bytes: body.length };
}

/**
 * `job-feed.js` 里每条岗位的字段顺序，网页 `lib/jobFeed.ts` 必须与此一致。
 *
 * 前 7 列是历史契约，**永远不许改位置**：旧快照没有第 8 列，网页按位置读取，
 * 一改动就会把「链接」读成「岗位」。`kind` 只能追加在末尾，取值仅
 * `intern` / `campus` / `''`（未知）。CSV 表头（CSV_HEADERS）仍是 7 列，不含 kind。
 */
export const JOB_FEED_FIELDS = ['company', 'jobTitle', 'city', 'salary', 'url', 'channel', 'appliedAt', 'kind'];
