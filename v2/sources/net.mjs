/**
 * sources/net.mjs —— 唯一的出网点。
 *
 * 三条纪律：
 * 1. 只发 GET / POST 查询，不带 Cookie、不带 Authorization、不带你任何身份。
 * 2. 每个请求超时 12s，失败重试 2 次（指数退避），仍失败就抛 —— 让上层把该源标成 down。
 * 3. `fetchImpl` 可注入，所以测试不发真请求。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export class HttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/**
 * @param {string} url
 * @param {{ method?: string, headers?: object, body?: unknown, timeoutMs?: number, retries?: number, fetchImpl?: Function }} opts
 * @returns {Promise<{ json: any, status: number, elapsedMs: number }>}
 */
export async function httpJson(url, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 12000,
    retries = 2,
    fetchImpl = globalThis.fetch,
  } = opts;

  if (typeof fetchImpl !== 'function') throw new HttpError('这个 Node 没有全局 fetch（需要 Node 18+）', 0);

  const payload = body === undefined ? undefined : JSON.stringify(body);
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method,
        signal: controller.signal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'User-Agent': UA,
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(payload ? { body: payload } : {}),
      });
      const elapsedMs = Date.now() - started;
      if (!res.ok) throw new HttpError(`HTTP ${res.status} ${url}`, res.status);
      const text = await res.text();
      try {
        return { json: JSON.parse(text), status: res.status, elapsedMs };
      } catch {
        throw new HttpError(`响应不是 JSON（${text.slice(0, 80)}）`, res.status);
      }
    } catch (error) {
      lastError = error;
      // 4xx 不重试：改版/封禁重试也没用，快速失败比拖时间好
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new HttpError(`请求失败 ${url}`, 0);
}

/**
 * 要 HTML 的版本（实习僧这种只能解析页面结构的源用）。
 *
 * 和 `httpJson` 的区别只有两点：不 `JSON.parse`，以及默认带 `Accept: text/html`。
 * 重试策略、超时、User-Agent 完全一致 —— 两套逻辑各写一遍，早晚会不一致。
 */
export async function httpText(url, opts = {}) {
  const { method = 'GET', headers = {}, timeoutMs = 15000, retries = 1, fetchImpl = globalThis.fetch } = opts;

  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method,
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'User-Agent': UA,
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(payload ? { body: payload } : {}),
      });
      const elapsedMs = Date.now() - started;
      if (!res.ok) throw new HttpError(`HTTP ${res.status} ${url}`, res.status);
      return { text: await res.text(), status: res.status, elapsedMs };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new HttpError(`请求失败 ${url}`, 0);
}
