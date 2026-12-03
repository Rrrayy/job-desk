/**
 * feed/normalize.mjs —— 归一化 + 批量护栏。
 *
 * **零 import 的纯函数模块**（规格 §1 末）：不碰 IO、不碰网络、不读时钟。
 * 字形表由 source 当参数传进来（第二步才会用到），不在这里 import JSON。
 * 这样做的收益很直接：这一层的测试不需要临时目录、不需要 mock、不受时区影响。
 */

/**
 * 字段完整率红线（ARCH v2 §6）。**当常量导出，不许散落在代码里** ——
 * 散落之后第一次「临时调低一点」就会变成永久的静默漏抓。
 */
export const MIN_COMPLETENESS = 0.8;

/**
 * `kind`（校招/实习）的合法值。只有这两种是「有信号」，其余一律归 `''`（未知）。
 *
 * 未知必须是空串而不是猜一个值：网页侧用它做分类筛选，猜错的代价比缺失大 ——
 * 缺失只会让那条岗位落在「未知」，猜错会让它永久出现在错误的分类里。
 */
const VALID_JOB_KINDS = new Set(['intern', 'campus']);

/**
 * 去重基座：`sourceId:jobId`。
 *
 * 绝不拿 URL 或岗位名当 key（ARCH §5.2）：URL 会加追踪参数、岗位名会改字，
 * 两者都会让「同一个岗位」在 seen 里变成两条，于是每天多导一行。
 *
 * @param {string} sourceId
 * @param {string|number} jobId
 * @returns {string}
 */
export function jobKey(sourceId, jobId) {
  if (!sourceId || jobId === null || jobId === undefined || jobId === '') {
    throw new Error('jobKey 需要 sourceId 与 jobId');
  }
  return `${sourceId}:${jobId}`;
}

/**
 * 批量护栏：抓到的**整页**有没有塌。判定顺序写死（规格 §4.2）。
 *
 * 顺序为什么重要：`minRows` 与完整率都在**未过滤的原始行**上算，
 * 标题过滤在护栏之后跑。否则「过滤把我们不想投的岗筛掉」会被误读成「源站改版了」，
 * 或者反过来 —— 过滤太狠时把整批判成 decay。
 *
 * @param {{ cards: number, rows: Array<object>, glyphMisses?: number, sourceId?: string }} parsed
 * @param {{ minRows: number, minCompleteness?: number }} expect
 * @returns {{ ok: true, rows: Array<object> } | { ok: false, reason: string, detail: string }}
 */
export function guardBatch(parsed, expect) {
  const cards = Number(parsed?.cards ?? 0);
  const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
  const glyphMisses = Number(parsed?.glyphMisses ?? 0);
  const minRows = Number(expect?.minRows ?? 1);
  const minCompleteness = Number(expect?.minCompleteness ?? MIN_COMPLETENESS);

  // ① 卡片数护栏：先看「抓到的整页」有没有塌
  if (cards === 0) {
    return { ok: false, reason: 'SELECTOR_DECAY', detail: 'cards=0' };
  }
  if (cards < minRows) {
    return { ok: false, reason: 'SELECTOR_DECAY', detail: `cards=${cards} < minRows=${minRows}` };
  }

  // ② 字形护栏（只有实习僧会用到；美团 glyphMisses 恒 0，这一条自然不触发）
  if (cards > 0 && glyphMisses / cards > 0.2) {
    return { ok: false, reason: 'GLYPH_DECAY', detail: `glyphMisses=${glyphMisses}/${cards}` };
  }

  // ③ 字段完整率护栏：required 三件套（company / jobTitle / url）都非空的行 / 卡片数
  const complete = rows.filter((row) => row && row.company && row.jobTitle && row.url).length;
  const rate = cards === 0 ? 0 : complete / cards;
  if (rate < minCompleteness) {
    return {
      ok: false,
      reason: 'FIELD_DECAY',
      detail: `completeness=${rate.toFixed(2)} < ${minCompleteness}`,
    };
  }

  return { ok: true, rows };
}

/**
 * 两步过滤（规格 §4.3）。内部顺序**固定**：
 * ① `jobTypeAllow`（为 null 则跳过）→ ② `titleDeny` → ③ `titleAllow`（为 null 则跳过）。
 *
 * 两个计数器分开，因为含义完全不同：
 * - `filteredSocial` = 「口径不对」（社招岗被结构化字段挡掉）；
 * - `filtered = denied + allowMiss` = 「我们不想投」。
 * 混成一个数之后，日志里 `kept` 变小就分不清是接口变了还是过滤太狠。
 *
 * 参数是**原始行**（含 `jobType` / `jobTitle`），不是 toRecord 之后的记录 ——
 * 这样 `filteredSocial` 的分母是全部卡片，`jobType2 = cards - filteredSocial` 才成立。
 *
 * @param {Array<{ jobType?: number|null, jobTitle?: string }>} rows
 * @param {{ jobTypeAllow?: number[]|null, titleDeny?: RegExp|null, titleAllow?: RegExp|null }} [filters]
 * @returns {{ matched: Array<object>, filteredSocial: number, denied: number, allowMiss: number, filtered: number }}
 */
export function applyFilters(rows, filters) {
  const config = filters ?? {};
  const jobTypeAllow = Array.isArray(config.jobTypeAllow) ? config.jobTypeAllow : null;
  const titleDeny = config.titleDeny instanceof RegExp ? config.titleDeny : null;
  const titleAllow = config.titleAllow instanceof RegExp ? config.titleAllow : null;

  const source = Array.isArray(rows) ? rows : [];
  const matched = [];
  let filteredSocial = 0;
  let denied = 0;
  let allowMiss = 0;

  for (const row of source) {
    // ① 结构化字段（美团 jobType：2 = 实习，1/3 = 社招）
    if (jobTypeAllow && !jobTypeAllow.includes(row?.jobType)) {
      filteredSocial += 1;
      continue;
    }
    const title = typeof row?.jobTitle === 'string' ? row.jobTitle.trim() : '';
    // ② 标题 deny 词（启发式，兜住 ① 漏掉的那一天）
    if (titleDeny && titleDeny.test(title)) {
      denied += 1;
      continue;
    }
    // ③ 标题 allow 白名单（取「不烦」那一支；设成 null 就是「不漏」）
    if (titleAllow && !(title && titleAllow.test(title))) {
      allowMiss += 1;
      continue;
    }
    matched.push(row);
  }

  return { matched, filteredSocial, denied, allowMiss, filtered: denied + allowMiss };
}

/**
 * 一条原始行 → 统一记录（**内部形状，不是 CSV 形状**，规格 §4.1）。
 *
 * required 缺失 ⇒ 丢该行并给出 `reason`（`MISSING_COMPANY` / `MISSING_TITLE` / `MISSING_URL` /
 * `MISSING_JOB_ID` / `MISSING_CHANNEL`）；optional 缺失 ⇒ 留空并计数。
 *
 * `missingCity` / `missingSalary` 的**分母是 cards**：本函数对每一张卡片都跑一次
 * （在过滤之前），所以美团的 `missingSalary` 恒等于 `cards` —— 该源根本没有薪资字段。
 * 这是**预期行为，不是解析坏了**；哪天它小于 `cards`，才说明美团开始返回薪资了。
 *
 * `岗位` 不许改写（ARCH §5.1）：只 `trim()` 首尾，不加后缀、不去括号、不动中间空白。
 *
 * `kind` 是可选的校招/实习标记：只接受 `intern` / `campus`，其余（含大小写不符、
 * 数字、对象、null、缺失）一律归 `''`，绝不因为标题里写了「实习」就猜。
 *
 * @param {object} raw
 * @param {{ id: string, channel: string }} source
 * @returns {{ ok: boolean, reason: string|null, record: object|null, jobId: string,
 *   missingCity: number, missingSalary: number }}
 */
export function toRecord(raw, source) {
  const pick = (value) => (typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value).trim());

  const jobId = raw?.jobId === null || raw?.jobId === undefined ? '' : String(raw.jobId).trim();
  const company = pick(raw?.company);
  const jobTitle = pick(raw?.jobTitle);
  const city = pick(raw?.city);
  const salary = pick(raw?.salary);
  const url = pick(raw?.url);
  const kind = VALID_JOB_KINDS.has(raw?.kind) ? raw.kind : '';

  const missingCity = city ? 0 : 1;
  const missingSalary = salary ? 0 : 1;
  const base = { jobId, missingCity, missingSalary };

  if (!company) return { ok: false, reason: 'MISSING_COMPANY', record: null, ...base };
  if (!jobTitle) return { ok: false, reason: 'MISSING_TITLE', record: null, ...base };
  if (!url) return { ok: false, reason: 'MISSING_URL', record: null, ...base };
  if (!jobId) return { ok: false, reason: 'MISSING_JOB_ID', record: null, ...base };
  if (!source || !source.id || !source.channel) {
    return { ok: false, reason: 'MISSING_CHANNEL', record: null, ...base };
  }

  return {
    ok: true,
    reason: null,
    ...base,
    record: {
      company,
      jobTitle,
      city,
      salary,
      url,
      channel: source.channel,
      sourceId: source.id,
      jobId,
      kind,
      postedAt: raw?.postedAt ?? null,
      fetchedAt: raw?.fetchedAt ?? null,
    },
  };
}
