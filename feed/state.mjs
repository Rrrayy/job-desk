/**
 * feed/state.mjs —— `seen.json` / `health.json` 的读写与迁移。
 *
 * 这一层是**幂等的基座**。`seen.json` 里只记「见过没见过、第一次是哪天」，
 * 不做第二份数据库（规格 §3.1）：app 侧已经有一份真相，这里再存一份只会产生两份真相。
 *
 * `seen.json` 的半截损坏 = 幂等塌掉（下次重跑判定不出「见过」，同一批岗位再输出一次）。
 * 所以写入一律走 `io.writeJsonAtomic`（tmp + rename）。
 */

import { nowIso, readJson, writeJsonAtomic } from './io.mjs';

/** `seen.json` / `health.json` 的 schema 版本（与 app 的 `schemaVersion` 无关，别混）。 */
export const STATE_SCHEMA_VERSION = 1;
export const HEALTH_SCHEMA_VERSION = 1;

/** `status` 的封闭枚举（规格 §6.1：不许出现第四种）。 */
export const SOURCE_STATUSES = Object.freeze(['ok', 'degraded', 'failed', 'blocked', 'unknown']);

/* ------------------------------ seen.json ------------------------------ */

/**
 * @typedef {{ schemaVersion: number, updatedAt: string, jobs: Record<string, {
 *   sourceId: string, jobId: string, firstSeenDate: string, firstSeenAt: string,
 *   lastSeenAt: string, lastTitle: string }> }} SeenFile
 */

/**
 * 读 `seen.json`。文件缺失 / 坏掉 / 形状不对 ⇒ 返回一个空骨架（**不抛**）。
 *
 * 形状不对也按「坏文件」处理而不是直接信：`jobs` 不是对象时后面 `seen.jobs[key]` 会炸在
 * 一个离现场很远的地方，且只会在某台机器上炸。
 *
 * @param {string} file
 * @returns {SeenFile}
 */
export function loadSeen(file) {
  const empty = { schemaVersion: STATE_SCHEMA_VERSION, updatedAt: nowIso(), jobs: {} };
  const parsed = readJson(file, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const jobs = parsed.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    return { ...empty, schemaVersion: Number(parsed.schemaVersion) || STATE_SCHEMA_VERSION };
  }
  return {
    schemaVersion: Number(parsed.schemaVersion) || STATE_SCHEMA_VERSION,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso(),
    jobs: { ...jobs },
  };
}

/**
 * 写 `seen.json`（全量覆盖 + 刷新 `updatedAt`）。
 * @param {string} file
 * @param {SeenFile} seen
 */
export function saveSeen(file, seen) {
  const next = {
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAt: nowIso(),
    jobs: seen?.jobs && typeof seen.jobs === 'object' ? seen.jobs : {},
  };
  writeJsonAtomic(file, next);
  seen.updatedAt = next.updatedAt;
  return next;
}

/**
 * 把本次**通过过滤**的岗位记进 seen。
 *
 * 三条字段规则（规格 §3.1），每一条都对应一种会静默长草的事故：
 * - `firstSeenDate` / `firstSeenAt`：**只在第一次见到时写，此后永不覆盖** —— 幂等的唯一基石；
 * - `lastSeenAt`：每次都更新（哪怕内容没变），用来判断「这个岗还在不在」；
 * - `lastTitle`：每次都更新（人工核对 + 将来跨源模糊比对）。
 *
 * @param {SeenFile} seen
 * @param {Array<{ key: string, sourceId: string, jobId: string, jobTitle: string }>} jobs
 * @param {string} today 本地日期 `YYYY-MM-DD`
 * @returns {{ added: number, touched: number }}
 */
export function recordSeen(seen, jobs, today) {
  if (!seen || typeof seen !== 'object') throw new Error('recordSeen 需要 seen 对象');
  if (!seen.jobs || typeof seen.jobs !== 'object') seen.jobs = {};
  const at = nowIso();
  let added = 0;
  let touched = 0;

  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || !job.key) continue;
    touched += 1;
    const existing = seen.jobs[job.key];
    if (!existing) {
      seen.jobs[job.key] = {
        sourceId: job.sourceId,
        jobId: job.jobId,
        firstSeenDate: today,
        firstSeenAt: at,
        lastSeenAt: at,
        lastTitle: job.jobTitle,
      };
      added += 1;
      continue;
    }
    existing.lastSeenAt = at;
    existing.lastTitle = job.jobTitle;
  }

  return { added, touched };
}

/* ------------------------------ health.json ------------------------------ */

/**
 * @typedef {{ schemaVersion: number, updatedAt: string, sources: Record<string, {
 *   sourceId: string, label: string, status: string, lastAttemptAt: string|null,
 *   lastOkAt: string|null, consecutiveFailures: number,
 *   lastError: { code: string, detail: string, at: string }|null, lastResult: object|null }> }} HealthFile
 */

/**
 * 读 `health.json`（缺失 / 坏掉 ⇒ 空骨架）。
 * @param {string} file
 * @returns {HealthFile}
 */
export function loadHealth(file) {
  const empty = { schemaVersion: HEALTH_SCHEMA_VERSION, updatedAt: nowIso(), sources: {} };
  const parsed = readJson(file, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const sources = parsed.sources;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return empty;
  return {
    schemaVersion: Number(parsed.schemaVersion) || HEALTH_SCHEMA_VERSION,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso(),
    sources: { ...sources },
  };
}

/**
 * 写 `health.json`（全量覆盖；它是汇总视图，所有源跑完后统一写一次）。
 * @param {string} file
 * @param {HealthFile} health
 */
export function saveHealth(file, health) {
  const next = {
    schemaVersion: HEALTH_SCHEMA_VERSION,
    updatedAt: nowIso(),
    sources: health?.sources && typeof health.sources === 'object' ? health.sources : {},
  };
  writeJsonAtomic(file, next);
  health.updatedAt = next.updatedAt;
  return next;
}

/**
 * 更新一个源的健康状态。
 *
 * `status` 判定按规格 §6.1 的顺序（先命中先定）：
 * `blocked`（本次 BLOCKED）→ `degraded`（连续失败 ≥ 2）→ `failed`（本次失败且失败数 = 1）→ `ok`（本次成功）。
 * `consecutiveFailures` 只在成功时清零，且**只由 CLI 累计**（PRD F2：app 只是显示器）。
 *
 * @param {HealthFile} health
 * @param {string} id
 * @param {{ label?: string, ok: boolean, result?: object|null, error?: { code?: string, detail?: string }|null, at?: string }} patch
 * @returns {object} 更新后的源状态
 */
export function markSource(health, id, patch) {
  if (!health.sources || typeof health.sources !== 'object') health.sources = {};
  const prev = health.sources[id] ?? {};
  const at = patch?.at ?? nowIso();
  const next = {
    sourceId: id,
    label: patch?.label ?? prev.label ?? id,
    status: 'unknown',
    lastAttemptAt: at,
    lastOkAt: prev.lastOkAt ?? null,
    consecutiveFailures: Number(prev.consecutiveFailures ?? 0),
    lastError: prev.lastError ?? null,
    lastResult: prev.lastResult ?? null,
  };

  if (patch?.ok) {
    next.status = 'ok';
    next.lastOkAt = at;
    next.consecutiveFailures = 0;
    next.lastError = null;
    next.lastResult = patch.result ?? null;
  } else {
    next.consecutiveFailures += 1;
    const code = patch?.error?.code ?? 'UNKNOWN';
    next.lastError = {
      code,
      detail: patch?.error?.detail ?? patch?.error?.message ?? '',
      at,
    };
    if (code === 'BLOCKED') next.status = 'blocked';
    else if (next.consecutiveFailures >= 2) next.status = 'degraded';
    else next.status = 'failed';
  }

  health.sources[id] = next;
  return next;
}
