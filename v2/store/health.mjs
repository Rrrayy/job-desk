/**
 * store/health.mjs —— 每个源的历史健康记录。
 *
 * 为什么需要「历史」而不只是「上一轮」：
 * 一个源偶尔失败一次是正常的（限流、502、对方抽风）；连续失败才是真坏了。
 * 只看最新快照，你分不清这两件事 —— 而它们的处置完全不同。
 *
 * 落盘形态：`data/health.jsonl`，一行一轮扫描。只追加，天然可 diff。
 * 文件超过上限时从头部截断（保留最近的），否则一年下来会有几万行。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 保留最近的多少轮。一天一轮 ≈ 4 个月。 */
const MAX_ROUNDS = 120;

function file(dataDir) {
  return join(dataDir, 'health.jsonl');
}

/**
 * 记一轮扫描。
 *
 * @param {string} dataDir
 * @param {Array<object>} report scanAll 的 report
 * @param {{ at?: string }} opts
 */
export function appendHealth(dataDir, report, { at = new Date().toISOString(), scanned, added } = {}) {
  if (!Array.isArray(report) || !report.length) return;

  const target = file(dataDir);
  mkdirSync(dirname(target), { recursive: true });

  const record = {
    at,
	scanned, // 保留本轮去重后的抓取数量。
	added, // 保留本轮新增岗位数量。
    sources: report.map((item) => ({
      id: item.id,
      label: item.label,
      ok: Boolean(item.ok),
      count: item.count ?? 0,
      stale: item.stale ?? 0,
      ms: item.ms ?? 0,
      error: item.error ?? null,
      warning: item.warning ?? null,
	  partial:item.partial===true, // 区分完整成功和部分成功。
    })),
  };

  appendFileSync(target, `${JSON.stringify(record)}\n`, 'utf8');

  // 超上限就从头部砍掉最老的。读全文再写回在 120 轮 × 7 源时是几十 KB，不值得上流式。
  const lines = readFileSync(target, 'utf8').split('\n').filter((line) => line.trim());
  if (lines.length > MAX_ROUNDS) {
    writeFileSync(target, `${lines.slice(lines.length - MAX_ROUNDS).join('\n')}\n`, 'utf8');
  }
}

/**
 * 读历史（旧→新）。
 * @param {string} dataDir
 * @param {{ limit?: number }} opts
 * @returns {Array<{ at: string, sources: Array<object> }>}
 */
export function readHealth(dataDir, { limit = MAX_ROUNDS } = {}) {
  const target = file(dataDir);
  if (!existsSync(target)) return [];

  const rounds = [];
  for (const line of readFileSync(target, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed);
      if (value && Array.isArray(value.sources)) rounds.push(value);
    } catch {
      // 坏行跳过：一条写坏的记录不该让整段健康历史打不开
    }
  }
  return rounds.slice(Math.max(0, rounds.length - limit));
}

/**
 * 汇总成「每个源现在什么状态」。纯函数，喂数组就能测。
 *
 * 三个字段回答三个不同的问题：
 * - `consecutiveFailures`：现在是不是坏了（这才是要报警的）
 * - `okRate`：整体靠不靠得住（限流型源会低）
 * - `lastWarning`：还活着但有隐患（比如字形表解码降级）
 *
 * @param {Array<{ at: string, sources: Array<object> }>} rounds 旧→新
 * @returns {Record<string, object>}
 */
export function summarizeHealth(rounds) {
  const byId = new Map();

  for (const round of rounds) {
    for (const item of round.sources ?? []) {
      const id = item.id;
      if (!id) continue;
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          label: item.label ?? id,
          runs: 0,
          okRuns: 0,
          consecutiveFailures: 0,
          lastAttemptAt: null,
          lastOkAt: null,
          lastError: null,
          lastWarning: null,
          lastCount: 0,
          avgMs: 0,
        });
      }
      const entry = byId.get(id);
      entry.label = item.label ?? entry.label;
      entry.runs += 1;
      entry.lastAttemptAt = round.at;

      if (item.ok) {
        entry.okRuns += 1;
        entry.consecutiveFailures = 0;
        entry.lastOkAt = round.at;
        entry.lastWarning = item.warning ?? null;
        entry.lastCount = item.count ?? 0;
        entry.avgMs = Math.round((entry.avgMs * (entry.okRuns - 1) + (item.ms ?? 0)) / entry.okRuns);
      } else {
        entry.consecutiveFailures += 1;
        entry.lastError = item.error ?? '失败';
      }
    }
  }

  const result = {};
  for (const [id, entry] of byId) {
    result[id] = { ...entry, okRate: entry.runs ? entry.okRuns / entry.runs : 0 };
  }
  return result;
}

/** 一句话结论，给 CLI / 网页直接用，避免两处各写一遍判断。 */
export function describeHealth(entry) {
  if (!entry) return { level: 'unknown', text: '还没有记录' };
  if (entry.consecutiveFailures >= 3) {
    return { level: 'bad', text: `连续失败 ${entry.consecutiveFailures} 次：${entry.lastError ?? ''}` };
  }
  if (entry.consecutiveFailures > 0) {
    return { level: 'warn', text: `本轮失败（已连续 ${entry.consecutiveFailures} 次）：${entry.lastError ?? ''}` };
  }
  if (entry.lastWarning) return { level: 'warn', text: entry.lastWarning };
  return { level: 'ok', text: `成功率 ${Math.round(entry.okRate * 100)}% · 平均 ${entry.avgMs}ms` };
}
