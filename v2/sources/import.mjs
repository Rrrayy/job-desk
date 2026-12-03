/**
 * sources/import.mjs —— 手动导入：把从任何平台复制出来的数据灌进岗位池。
 *
 * 为什么需要它：BOSS直聘 / 猎聘 / 前程无忧 / 牛客 这四家都有登录态与风控，
 * 不登录抓不到（实测证据见 docs/PLATFORMS.md）。但它们页面上是能看见岗位的 ——
 * 所以给一条「你复制、我解析」的路，比假装能抓更诚实，也比让你手敲十几条强。
 *
 * 支持两种输入，自动识别：
 * - JSON：数组，或 `{ jobs: [...] }`
 * - 分隔符文本：CSV / TSV（Excel、飞书、石墨复制出来的都是 TSV）
 *
 * 表头中英文都认，列顺序无所谓 —— 这是「粘贴进来的东西」能用的前提。
 */

import { makeLead } from './common.mjs';

/** 表头别名。键是我们内部字段，值是可能出现的写法（小写比较）。 */
const ALIASES = {
  company: ['公司', '公司名', '公司名称', '企业', 'company', 'employer'],
  title: ['岗位', '职位', '岗位名', '岗位名称', '职位名称', 'jobtitle', 'title', 'position'],
  city: ['城市', '地点', '工作城市', '工作地点', 'city', 'location'],
  salary: ['薪资', '月薪', '待遇', 'salary', 'pay'],
  url: ['链接', '地址', '详情', '详情链接', 'url', 'link'],
  kind: ['类型', '通道', '性质', 'kind', 'type'],
  channel: ['来源', '平台', '渠道', 'source', 'channel'],
};

const HEADER_LOOKUP = new Map();
for (const [field, aliases] of Object.entries(ALIASES)) {
  for (const alias of aliases) HEADER_LOOKUP.set(alias.toLowerCase(), field);
}

/** 猜通道：判不出就留空，不猜。 */
function inferKind(title) {
  if (/实习|intern/i.test(title)) return 'intern';
  if (/校招|应届|20\d{2}\s*届|\d{2}\s*届/.test(title)) return 'campus';
  return '';
}

/**
 * 拍平一条外来记录：支持中文键、英文键、嵌套 `data`。
 * @param {object} raw
 */
function normalizeRow(raw) {
  const flat = { ...(raw?.data ?? {}), ...raw };
  const pick = (...keys) => {
    for (const key of keys) {
      const value = flat[key] ?? flat[key.toLowerCase()] ?? flat[key.toUpperCase()];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
    }
    return '';
  };
  return {
    company: pick('company', '公司', 'companyName'),
    title: pick('title', '职位', '岗位', 'jobTitle', 'name', 'positionName'),
    city: pick('city', '城市', 'workCity', 'location'),
    salary: pick('salary', '薪资', 'salary60'),
    url: pick('url', '链接', 'positionURL', 'link'),
    kind: pick('kind', '类型'),
    channel: pick('channel', '来源', '平台'),
  };
}

/** 手写 CSV 解析：支持引号、引号内分隔符、`""` 转义、CRLF。 */
function splitDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((item) => item.some((value) => value.trim() !== ''));
}

/**
 * 解析导入内容。纯函数，不发请求。
 *
 * @param {string} text
 * @param {{ channel?: string, sourceId?: string }} opts
 * @returns {{ leads: Array<object>, skipped: number, format: 'json'|'csv' }}
 */
export function parseImport(text, { channel = '导入', sourceId = 'import' } = {}) {
  const source = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!source) return { leads: [], skipped: 0, format: 'csv' };

  const looksJson = source.startsWith('[') || source.startsWith('{');
  if (looksJson) {
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw new Error('看起来是 JSON，但解析失败（检查引号与逗号）');
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.jobs) ? parsed.jobs : Array.isArray(parsed?.leads) ? parsed.leads : null;
    if (!list) throw new Error('JSON 里找不到数组（支持顶层数组，或 { jobs: [...] }）');

    const leads = [];
    let skipped = 0;
    list.forEach((raw, index) => {
      const row = normalizeRow(raw);
      if (!row.company || !row.title) {
        skipped += 1;
        return;
      }
      leads.push(
        makeLead({
          sourceId,
          jobId: row.url ? `u${index}:${row.url.slice(-18)}` : `r${index}:${row.company}:${row.title}`,
          company: row.company,
          title: row.title,
          city: row.city,
          salary: row.salary,
          url: row.url,
          channel: row.channel || channel,
          kind: row.kind || inferKind(row.title),
          postedAt: null,
        }),
      );
    });
    return { leads, skipped, format: 'json' };
  }

  const delimiter = source.includes('\t') ? '\t' : ',';
  const rows = splitDelimited(source, delimiter);
  if (!rows.length) return { leads: [], skipped: 0, format: 'csv' };

  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const columns = header.map((cell) => HEADER_LOOKUP.get(cell) ?? null);

  if (!columns.includes('company') || !columns.includes('title')) {
    throw new Error('表头里至少要能找到「公司」和「岗位」两列（中英文都行）');
  }

  const leads = [];
  let skipped = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const row = {};
    columns.forEach((field, index) => {
      if (field) row[field] = (rows[i][index] ?? '').trim();
    });
    if (!row.company || !row.title) {
      skipped += 1;
      continue;
    }
    leads.push(
      makeLead({
        sourceId,
        jobId: row.url ? `u${i}:${row.url.slice(-18)}` : `r${i}:${row.company}:${row.title}`,
        company: row.company,
        title: row.title,
        city: row.city ?? '',
        salary: row.salary ?? '',
        url: row.url ?? '',
        channel: row.channel || channel,
        kind: row.kind || inferKind(row.title),
        postedAt: null,
      }),
    );
  }

  return { leads, skipped, format: 'csv' };
}