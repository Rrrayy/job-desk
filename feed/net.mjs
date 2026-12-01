/**
 * feed/net.mjs —— **唯一**的网络出口。
 *
 * 不变量（由 `app/scripts/check-feed-boundary.mjs` 的 R1/R2 守着）：
 * `fetch(` / `XMLHttpRequest` / `new WebSocket` / `node:http(s)` 只允许出现在本文件。
 * 这条不是形式主义：`ARCH-v2-FEED.md` §2.5 的可逆性论证押在「换传输层只改一个文件」上，
 * 只要有人在 `sources/*.mjs` 里直接 fetch 一次，那个论证就作废了，而所有测试照样绿。
 *
 * 本文件**不 import io.mjs**（规格 §1 末）：它只需要 `fetch` 与 `AbortSignal.timeout`，
 * `sleep` 自己写 3 行。依赖面越小，「换传输层」的成本越低。
 */

import { allEndpoints } from './sources/index.mjs';

/** 单次请求超时。实测美团 0.45 s、实习僧列表 1.15 s / 详情 2.38 s，15 s 是 6 倍余量。 */
export const DEFAULT_TIMEOUT_MS = 15000;

/** 重试上限。只对 NETWORK / TIMEOUT 重试 —— 重试风暴是「个人脚本被封」最常见原因。 */
export const MAX_RETRIES = 1;

/** 同一 host 两次请求的最小间隔。按 host 记，不按源 id：同 host 的两个源也受约束。 */
export const MIN_GAP_MS = 5000;

/** 每源单轮请求预算（档 1 只发 1 个请求；留着这条是为了将来加分页时不至于失控）。 */
export const MAX_REQUESTS_PER_SOURCE = 20;

/**
 * 允许的请求头白名单（PRD §4 边界①：不带身份）。出现白名单外的键一律 NOT_ALLOWED。
 *
 * 后 5 个是 B站自建招聘源专用（2026-12-01 纯 Node 实测）：
 * - `x-appkey`   站点公开发布的应用标识（不是账号密钥）；
 * - `x-usertype` / `x-channel`  只是通道枚举（2 / campus）；
 * - `lunar-id`   前端自造的设备会话 ID，可自行生成，不是登录态；
 * - `x-csrf`     从公开 csrf 接口取回的令牌，不含任何用户身份。
 * 四者都不是用户凭据，因此仍守住「不带 cookie / authorization / 任何身份头」的承诺；
 * Cookie / Authorization / X-Api-Key / x-*-token 依旧天然被拒。
 */
const ALLOWED_HEADERS = new Set([
  'accept',
  'accept-language',
  'user-agent',
  'content-type',
  'referer',
  'origin',
  'x-appkey',
  'x-usertype',
  'x-channel',
  'x-csrf',
  'lunar-id',
]);

/**
 * feed 的统一错误类型。
 *
 * **字段名固定**（规格 §2.1）：`code` / `message` / `sourceId` / `url` / `status` /
 * `retries` / `consecutiveRequests` / `elapsedMs`。`cli.mjs` 只消费这几个字段拼日志，
 * 不许 `Object.keys(error)` 猜 —— 那样第一次加字段就会把日志搞乱。
 */
export class FeedError extends Error {
  /**
   * @param {{ code: string, message?: string, sourceId?: string|null, url?: string|null,
   *   status?: number|null, retries?: number, consecutiveRequests?: number, elapsedMs?: number,
   *   reason?: string|null, detail?: string|null, cause?: unknown }} init
   */
  constructor(init = {}) {
    const code = typeof init.code === 'string' && init.code ? init.code : 'UNKNOWN';
    super(init.message || code);
    this.name = 'FeedError';
    this.code = code;
    this.sourceId = init.sourceId ?? null;
    this.url = init.url ?? null;
    this.status = init.status ?? null;
    this.retries = init.retries ?? 0;
    this.consecutiveRequests = init.consecutiveRequests ?? 0;
    this.elapsedMs = init.elapsedMs ?? 0;
    this.reason = init.reason ?? null;
    this.detail = init.detail ?? null;
    if (init.cause !== undefined) this.cause = init.cause;
  }
}

/* ------------------------------ 并发与限速 ------------------------------ */

/**
 * 全局 1 并发（模块级 promise 链）。
 *
 * 语义：同一进程内任何时刻最多 1 个请求在飞，与源数无关，跨源也串行。
 * 为什么不用信号量：档 1 只有 2 个源，串行总耗时上限 ≈ 2×(1 次请求 + 5 s)，
 * 简单到不需要并发原语。
 */
let chain = Promise.resolve();
let pending = 0;

/**
 * 把任务排进唯一的串行队列。
 * 调用方拿到的 promise **保留错误**（`run` 本身不被吞），队列本体（`chain`）被吞成 resolved，
 * 否则一次失败会让后面所有排队请求跟着 reject。
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function enqueue(task) {
  pending += 1;
  const run = chain.then(task);
  const settled = () => {
    pending -= 1;
  };
  chain = run.then(settled, settled);
  return run;
}

/**
 * 当前排队数（含正在跑的那一个）。测试钩子，规格 §2.2 要求导出。
 * @returns {number}
 */
export function __queueDepth() {
  return pending;
}

/** host → 上次请求时刻（epoch ms）。 */
const lastAt = new Map();

/** 每源已发请求数（进程内，一次 CLI 运行 = 一个进程）。 */
const requestCounts = new Map();

/**
 * 睡一会儿。自己写而不用 io.mjs，是为了让 net 的依赖面只有 fetch/AbortSignal。
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 同一 host 的最小间隔（≥ 5 s）。**在真正发请求前**调用。
 * 跨进程不生效（两个 `--source=` 并行跑会各算各的），所以 README 写死「一次只跑一个进程」。
 * @param {string} host
 */
async function respectHostGap(host) {
  const gap = Date.now() - (lastAt.get(host) ?? 0);
  if (gap < MIN_GAP_MS) await sleep(MIN_GAP_MS - gap);
  lastAt.set(host, Date.now());
}

/**
 * 记一次请求并校验预算。
 * @param {string} sourceId
 * @returns {number} 本次是第几个请求
 */
function takeBudget(sourceId) {
  const count = (requestCounts.get(sourceId) ?? 0) + 1;
  requestCounts.set(sourceId, count);
  if (count > MAX_REQUESTS_PER_SOURCE) {
    throw new FeedError({
      code: 'BUDGET',
      message: `源 ${sourceId} 本轮请求数超过 ${MAX_REQUESTS_PER_SOURCE}`,
      sourceId,
      consecutiveRequests: count,
    });
  }
  return count;
}

/* ------------------------------ 白名单 ------------------------------ */

/**
 * 请求头硬校验（PRD §4 边界①的机器断言：不带身份）。
 *
 * 只允许 `Accept` / `Accept-Language` / `User-Agent` / `Content-Type` / `Referer` / `Origin`；
 * `Cookie` / `Authorization` / `X-...token` 因此天然被拒 —— 不需要单独列黑名单，
 * 但错误信息要能指认（用户/未来的我一看就知道是哪一行）。
 *
 * @param {Record<string, string>} headers
 * @param {{ url?: string, sourceId?: string }} ctx
 */
function assertHeaders(headers, ctx) {
  if (headers == null) return;
  if (typeof headers !== 'object') {
    throw new FeedError({
      code: 'NOT_ALLOWED',
      message: 'headers 必须是普通对象',
      sourceId: ctx.sourceId ?? null,
      url: ctx.url ?? null,
      reason: 'headers 类型不对',
    });
  }
  for (const key of Object.keys(headers)) {
    const lower = key.trim().toLowerCase();
    if (ALLOWED_HEADERS.has(lower)) continue;
    const isCredential = /^(cookie|authorization|proxy-authorization|x-api-key)$/.test(lower) || /^x-.*token$/.test(lower);
    throw new FeedError({
      code: 'NOT_ALLOWED',
      message: `请求头 ${key} 不在白名单内（抓取侧不带身份）`,
      sourceId: ctx.sourceId ?? null,
      url: ctx.url ?? null,
      reason: isCredential ? `credential header: ${key}` : `header not allowed: ${key}`,
    });
  }
}

/**
 * 白名单判定（三条，按顺序；规格 §2.5）。
 *
 * ① URL 能解析且 protocol ∈ {http:, https:}（顺带把 `file:`/`data:`/`javascript:` 挡掉）；
 * ② 必须命中**某个源声明**的端点：GET 用前缀，非 GET 用**精确相等**（避免
 *    `/getJobList` 命中 `/getJobListEvil`）；
 * ③ 非 GET 必须命中该源 `readOnlyEndpoints` 里 `readOnly === true` 且 `reason` 长度 ≥ 10 的条目。
 *
 * @param {string} url
 * @param {string} [method]
 * @param {string} [sourceId]
 * @param {readonly object[]|null} [sources] 仅测试注入假源用（生产永远传 null）
 * @returns {{ url: string, method: string, endpoint: object }}
 */
export function allowFetch(url, method = 'GET', sourceId, sources = null) {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  const fail = (reason, message) => {
    throw new FeedError({
      code: 'NOT_ALLOWED',
      message: message || reason,
      sourceId: sourceId ?? null,
      url: String(url ?? ''),
      reason,
    });
  };

  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    fail('URL 无法解析', `URL 无法解析：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(`protocol ${parsed.protocol} 不允许`, `只允许 http/https，收到 ${parsed.protocol}`);
  }

  const endpoints = allEndpoints(sources ?? undefined);

  if (normalizedMethod === 'GET') {
    const hit = endpoints.find((ep) => ep.kind === 'get' && String(url).startsWith(ep.urlPrefix));
    if (!hit) fail('GET 未命中任何源声明的 urlPrefix', `GET ${url} 不在任何源的订阅清单里`);
    return { url: String(url), method: normalizedMethod, endpoint: hit };
  }

  const entry = endpoints.find(
    (ep) => ep.kind === 'readOnly' && ep.url === String(url) && ep.method === normalizedMethod,
  );
  if (!entry) {
    fail(
      `非 GET ${normalizedMethod} 未命中源声明的 readOnlyEndpoints`,
      `${normalizedMethod} ${url} 未在源的 readOnlyEndpoints 里声明`,
    );
  }
  if (entry.readOnly !== true) fail('端点未标 readOnly: true', `${url} 的声明缺少 readOnly: true`);
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10) {
    fail('端点缺少 ≥10 字的 reason', `${url} 的声明必须写明「为什么这是只读端点」`);
  }
  return { url: String(url), method: normalizedMethod, endpoint: entry };
}

/* ------------------------------ 请求 ------------------------------ */

/** 响应体里的 WAF 特征（命中即视为被封，立刻停止，不重试）。 */
const WAF_MARKERS = [/aliyun_waf_aa/, /"error_code"\s*:\s*40003/];

/** 这些状态码意味着「不要再来了」，重试只会升级成封号。 */
const BLOCKED_STATUS = new Set([401, 403, 429, 503]);

/**
 * 把 fetch 抛出来的一坨东西收敛成封闭错误码。
 * @param {unknown} error
 * @param {{ url: string, sourceId: string, timeoutMs: number }} ctx
 * @returns {FeedError}
 */
function classifyThrow(error, ctx) {
  if (error instanceof FeedError) return error;
  const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new FeedError({
      code: 'TIMEOUT',
      message: `请求超时（>${ctx.timeoutMs} ms）`,
      sourceId: ctx.sourceId,
      url: ctx.url,
      detail: `timeoutMs=${ctx.timeoutMs}`,
      cause: error,
    });
  }
  const causeMessage = error instanceof Error ? error.message : String(error);
  return new FeedError({
    code: 'NETWORK',
    message: `网络错误：${causeMessage}`,
    sourceId: ctx.sourceId,
    url: ctx.url,
    detail: causeMessage,
    cause: error,
  });
}

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, sourceId: string,
 *   timeoutMs?: number, retries?: number }} opts
 * @returns {Promise<{ status: number, json: unknown, elapsedMs: number }>}
 */
export async function requestJson(url, opts = {}) {
  return request(url, opts, 'json');
}

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, sourceId: string,
 *   timeoutMs?: number, retries?: number }} opts
 * @returns {Promise<{ status: number, text: string, elapsedMs: number }>}
 */
export async function requestText(url, opts = {}) {
  return request(url, opts, 'text');
}

/**
 * 二进制响应（字体文件这类）。
 *
 * 为什么必须单独一个函数：`response.text()` 会按 UTF-8 解码，wOFF 是二进制，
 * 解一次就不可逆地烂掉（非法字节变 U+FFFD）。`refresh-glyphs.mjs` 要读 `post` 表，
 * 拿到的必须是原始字节。
 *
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, sourceId: string,
 *   timeoutMs?: number, retries?: number }} opts
 * @returns {Promise<{ status: number, buffer: ArrayBuffer, elapsedMs: number }>}
 */
export async function requestBuffer(url, opts = {}) {
  return request(url, opts, 'buffer');
}

/**
 * 两个 request* 的共同实现。
 *
 * 执行顺序写死：**先校验头、再校验白名单、再排队**。
 * 顺序的意义：头里有 `Authorization` 这种「带了身份」的错，必须在发出任何字节之前就红，
 * 而且不许进队列（否则会白等一个 5 s 的 host 间隔）。
 *
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, sourceId?: string,
 *   timeoutMs?: number, retries?: number }} opts
 * @param {'json'|'text'} kind
 * @returns {Promise<any>}
 */
async function request(url, opts, kind) {
  const {
    method = 'GET',
    body,
    headers = {},
    sourceId = 'unknown',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = MAX_RETRIES,
  } = opts ?? {};

  assertHeaders(headers, { url, sourceId });
  const allowed = allowFetch(url, method, sourceId);

  const outgoing = { ...headers };
  let payload;
  if (body !== undefined && body !== null) {
    if (typeof body === 'string') {
      payload = body;
    } else {
      payload = JSON.stringify(body);
      if (!Object.keys(outgoing).some((key) => key.toLowerCase() === 'content-type')) {
        outgoing['Content-Type'] = 'application/json';
      }
    }
  }

  const host = new URL(allowed.url).host;
  const maxAttempts = Math.max(1, Number(retries) + 1);

  return enqueue(async () => {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      await respectHostGap(host);
      const consecutiveRequests = takeBudget(sourceId);
      const startedAt = Date.now();
      try {
        const response = await fetch(allowed.url, {
          method: allowed.method,
          headers: outgoing,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'follow',
        });
        const rawBody = kind === 'buffer' ? await response.arrayBuffer() : await response.text();
        const elapsedMs = Date.now() - startedAt;

        if (!response.ok) {
          const blocked = BLOCKED_STATUS.has(response.status);
          throw new FeedError({
            code: blocked ? 'BLOCKED' : 'HTTP_STATUS',
            message: `HTTP ${response.status}`,
            sourceId,
            url: allowed.url,
            status: response.status,
            retries: attempt - 1,
            consecutiveRequests,
            elapsedMs,
            detail: `status=${response.status}`,
          });
        }

        if (kind === 'buffer') {
          return { status: response.status, buffer: rawBody, elapsedMs };
        }
        const text = rawBody;

        if (WAF_MARKERS.some((marker) => marker.test(text))) {
          throw new FeedError({
            code: 'BLOCKED',
            message: '响应体命中 WAF 特征（aliyun_waf_aa / error_code 40003）',
            sourceId,
            url: allowed.url,
            status: response.status,
            retries: attempt - 1,
            consecutiveRequests,
            elapsedMs,
            detail: 'waf-marker',
          });
        }

        if (kind === 'json') {
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            throw new FeedError({
              code: 'BAD_BODY',
              message: '响应不是合法 JSON',
              sourceId,
              url: allowed.url,
              status: response.status,
              retries: attempt - 1,
              consecutiveRequests,
              elapsedMs,
              detail: `snippetHead=${text.slice(0, 200)}`,
            });
          }
          return { status: response.status, json, elapsedMs };
        }
        return { status: response.status, text, elapsedMs };
      } catch (error) {
        const feedError = classifyThrow(error, { url: allowed.url, sourceId, timeoutMs });
        feedError.retries = attempt - 1;
        feedError.consecutiveRequests = consecutiveRequests;
        if (feedError.elapsedMs === 0) feedError.elapsedMs = Date.now() - startedAt;
        feedError.status = feedError.status ?? null;
        const retryable = feedError.code === 'NETWORK' || feedError.code === 'TIMEOUT';
        if (!retryable || attempt >= maxAttempts) throw feedError;
        lastError = feedError;
      }
    }
    // 逻辑上到不了（循环最后一次要么 return、要么 throw），留着是为了不让函数末尾悬空
    throw lastError ?? new FeedError({ code: 'NETWORK', message: '未取得响应', sourceId, url: allowed.url });
  });
}
