#!/usr/bin/env node
/**
 * feed/cli.mjs —— 唯一入口，也是**唯一调用 `process.exit` 的地方**。
 *
 * 一轮的形状（规格 §3.3，顺序写死）：
 *   1. 抓取 → parseList → rows
 *   2. guardBatch（不合格整批丢弃，直接跳到 8）
 *   3. toRecord 逐行归一化（required 缺 → 丢行计数）
 *   4. 两步过滤（jobTypeAllow → titleDeny → titleAllow）
 *   5. 用【本次 seen 快照】判定 new
 *   6. appendCsv            ← ★ 先写 CSV
 *   7. recordSeen → saveSeen ← ★ 后写 seen
 *   8. markSource → saveHealth
 *
 * 第 6 步必须在第 7 步之前，这是有意的：万一在第 7 步崩了，下次会**重复输出**同一批行，
 * 导库时被 app 的去重键吃掉（`added=0`）—— 可见、可撤回。反过来（先 seen 后 CSV）崩了，
 * 这批岗位**永远不会再输出**，用户永远看不到，且没有任何报错。这是档 1 唯一不可接受的失败方向。
 *
 * 每个源独立 try/catch 且**抓完立刻落盘**：不许「全部抓完再统一写」，
 * 那样一个源抛错会把另一个源已经拿到的成果一起丢掉。
 */

import { ensureDir, isMainModule, joinPath, nowIso, readJson, repoRoot, resolveOut, todayLocal, writeJsonAtomic, writeTextAtomic } from './io.mjs';
import { appendCsv, toCsvRow, writeJobFeed } from './emit.mjs';
import { FeedError } from './net.mjs';
import { applyFilters, guardBatch, jobKey, toRecord } from './normalize.mjs';
import { getSource, SOURCES } from './sources/index.mjs';
import { loadHealth, loadSeen, markSource, recordSeen, saveHealth, saveSeen } from './state.mjs';

/** 心跳 / health 里的 cli 版本号。改了输出格式就加一，方便回头看是哪一版写的产物。 */
const CLI_VERSION = '1';

/** 心跳兜底阈值（小时）：ARCH §6「now - heartbeat.ranAt > 36 h 就认为中间漏了几轮」。 */
const HEARTBEAT_STALE_HOURS = 36;

/** FILTER_SUSPECT 的样本下限：少于这么多条实习岗进来，`kept=0` 不足以说明问题。 */
const FILTER_SUSPECT_MIN_CANDIDATES = 5;

/* ------------------------------ 告警判定（纯函数） ------------------------------ */

/**
 * 从一轮的 `lastResult` 判定该报哪些告警。
 *
 * **为什么不再用 `filtered > 15` 这种绝对阈值**：`filtered` 大是**设计选择**
 * （默认取「不烦」那一支，白名单本来就故意狠），不是异常。把设计选择做成告警，
 * 结果是每轮都响 —— 第一次看会紧张，第三次就不看了，真出事那次也不会看。
 * 判据改成「**有实习岗进来，但一条都没留下**」：那才说明白名单或搜索词写错了。
 *
 * 抽成纯函数是为了能用 `cli.test.mjs` 直接喂今天的真实数字（`jobType2=22, kept=4`），
 * 不必为了测一个布尔值去跑整个 CLI（那会真发请求）。
 *
 * @param {{ jobType2?: number, kept?: number, filtered?: number }} [lastResult]
 * @returns {{ filterSuspect: boolean, text: string|null }} `text` 是给人看的一句话，只在命中时非空
 */
export function judgeAlerts(lastResult) {
  const result = lastResult ?? {};
  const jobType2 = Number(result.jobType2 ?? 0);
  const kept = Number(result.kept ?? 0);
  const filterSuspect = jobType2 >= FILTER_SUSPECT_MIN_CANDIDATES && kept === 0;
  return {
    filterSuspect,
    text: filterSuspect
      ? `有 ${jobType2} 条实习岗进来、kept=0 —— 白名单或搜索词可能写错了，也可能是这批真的都不对`
      : null,
  };
}

/** 用法错误（退出码 2，什么都不写）。 */
class UsageError extends Error {}

/* ------------------------------ 小工具 ------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 本地时间戳，给人看：`2026-11-30 20:20`。
 * @param {Date} [date]
 * @returns {string}
 */
function stampLocal(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 距某个 ISO 时刻过去了多少小时（无则 null）。
 * @param {string|null|undefined} iso
 * @param {Date} now
 * @returns {number|null}
 */
function hoursSince(iso, now) {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return (now.getTime() - at) / 3600000;
}

/**
 * 秒级耗时（一位小数）。
 * @param {number} ms
 * @returns {string}
 */
function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * `health.lastResult` 的单行形状。顺序固定，便于 `| tee` 后肉眼扫。
 * @param {object} result
 * @returns {string}
 */
function formatResult(result) {
  return `cards=${result.cards} jobType2=${result.jobType2} kept=${result.kept} filteredSocial=${result.filteredSocial} filtered=${result.filtered} new=${result.new}`;
}

/**
 * 把任意异常收敛成 FeedError（日志只消费这一套字段，不 `Object.keys(error)` 猜）。
 * @param {unknown} error
 * @param {string} sourceId
 * @param {string} url
 * @returns {FeedError}
 */
function toFeedError(error, sourceId, url) {
  if (error instanceof FeedError) return error;
  const message = error instanceof Error ? error.message : String(error);
  // parseList 抛错 / 返回非预期结构 ⇒ BAD_BODY（与网络层自己抛的 BAD_BODY 同一个码）
  return new FeedError({
    code: 'BAD_BODY',
    message,
    detail: message.slice(0, 200),
    sourceId,
    url,
  });
}

/* ------------------------------ 参数 ------------------------------ */

/**
 * @typedef {{ once: boolean, source: string|null, dryRun: boolean, out: string|null,
 *   force: boolean, verbose: boolean, help: boolean }} CliOptions
 */

/**
 * 解析 argv。未知参数 / 未知源 ⇒ `UsageError`（退出码 2）。
 * @param {string[]} argv
 * @returns {CliOptions}
 */
function parseArgs(argv) {
  const options = {
    once: false,
    source: null,
    dryRun: false,
    out: null,
    force: false,
    verbose: false,
    help: false,
  };

  const list = Array.isArray(argv) ? [...argv] : [];
  while (list.length > 0) {
    const arg = list.shift();
    if (arg === '--once') options.once = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--source=')) options.source = arg.slice('--source='.length);
    else if (arg === '--source') {
      const next = list.shift();
      if (!next || next.startsWith('--')) throw new UsageError('--source 需要一个源 id，例如 --source=meituan');
      options.source = next;
    } else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length);
    else if (arg === '--out') {
      const next = list.shift();
      if (!next || next.startsWith('--')) throw new UsageError('--out 需要一个目录，例如 --out=feed-out');
      options.out = next;
    } else {
      throw new UsageError(`未知参数：${arg}`);
    }
  }

  if (options.source !== null) {
    if (!options.source.trim()) throw new UsageError('--source 不接受空值');
    if (!getSource(options.source)) {
      throw new UsageError(`未知的源 id：${options.source}。可用：${SOURCES.map((s) => s.id).join('、') || '（无）'}`);
    }
  }
  if (options.out !== null && !options.out.trim()) throw new UsageError('--out 不接受空值');

  return options;
}

function usage() {
  return [
    '用法：node feed/cli.mjs [--once] [--source=<id>] [--dry-run] [--out=<dir>] [--force] [--verbose]',
    '',
    `可用源：${SOURCES.map((s) => `${s.id}（${s.label}，intervalHours=${s.intervalHours}）`).join('、') || '（无）'}`,
    '',
    '  --once        跑一轮「到期」的源（默认行为）',
    '  --source=<id> 只跑这一个源，忽略到期判断',
    '  --force       忽略到期判断，跑所有源',
    '  --dry-run     不写任何文件，只打印会做什么',
    '  --out=<dir>   产物根目录，默认 <repo>/feed-out',
    '  --verbose     打印每个请求的 URL / 状态码 / 耗时',
  ].join('\n');
}

/* ------------------------------ 到期判断 ------------------------------ */

/**
 * 该源这一轮该不该跑。
 *
 * 这是**护栏，不是定时器**：它保证你把计划任务设成每 2 h 时，实习僧（intervalHours=6）
 * 不会被每 2 h 打一次。`--source` / `--force` 会绕过它（人工触发就该跑）。
 *
 * @param {object} source
 * @param {object|null} entry health 里该源的记录
 * @param {Date} now
 * @returns {{ due: boolean, reason: string }}
 */
function dueState(source, entry, now) {
  const lastOkHours = hoursSince(entry?.lastOkAt, now);
  if (lastOkHours === null) return { due: true, reason: '从未成功过' };
  if (lastOkHours >= source.intervalHours) {
    return { due: true, reason: `上次成功 ${lastOkHours.toFixed(1)} h 前（intervalHours=${source.intervalHours}）` };
  }
  // 被封的源 24 h 内不重试（重试会直接升级成封号，规格 §2.4 / §6.1）
  const lastBlockedAt = entry?.lastError?.code === 'BLOCKED' ? Date.parse(entry.lastError.at ?? '') : NaN;
  if (Number.isFinite(lastBlockedAt) && (now.getTime() - lastBlockedAt) / 3600000 < 24) {
    return {
      due: false,
      reason: `BLOCKED 24 h 内不重试（上次 ${((now.getTime() - lastBlockedAt) / 3600000).toFixed(1)} h 前）`,
    };
  }
  return { due: false, reason: `未到期：上次成功 ${lastOkHours.toFixed(1)} h 前（intervalHours=${source.intervalHours}）` };
}

/* ------------------------------ 一轮处理 ------------------------------ */

/**
 * 纯计算部分：护栏之后的归一化 + 两步过滤 + 新增判定。不碰磁盘。
 *
 * @param {{ cards: number, rows: Array<object> }} parsed
 * @param {object} source
 * @param {{ jobs: Record<string, object> }} seen
 * @param {string} today
 * @param {string} fetchedAt
 * @returns {{ result: object, newRecords: Array<object>, matchedRecords: Array<object>, dropReasons: string[] }}
 */
function processParsed(parsed, source, seen, today, fetchedAt) {
  const rows = parsed.rows;
  const filterOutcome = applyFilters(rows, source.filters);

  const recordsByJobId = new Map();
  const dropReasons = [];
  let dropped = 0;
  let missingCity = 0;
  let missingSalary = 0;

  for (const raw of rows) {
    const outcome = toRecord(raw, source);
    missingCity += outcome.missingCity;
    missingSalary += outcome.missingSalary;
    if (!outcome.ok) {
      dropped += 1;
      dropReasons.push(`${outcome.reason}:${outcome.jobId || '(no-id)'}`);
      continue;
    }
    outcome.record.fetchedAt = fetchedAt;
    if (!recordsByJobId.has(outcome.record.jobId)) recordsByJobId.set(outcome.record.jobId, outcome.record);
  }

  const matchedRecords = [];
  for (const row of filterOutcome.matched) {
    const record = recordsByJobId.get(String(row.jobId));
    if (record) matchedRecords.push(record);
  }

  const fresh = matchedRecords.filter((record) => !seen.jobs[jobKey(source.id, record.jobId)]);
  const newRecords = fresh.map((record) => {
    // ★ appliedAt 只来自 seen 的 firstSeenDate，不来自「现在」：写错就会每天多一行
    const known = seen.jobs[jobKey(source.id, record.jobId)];
    return { ...record, appliedAt: known?.firstSeenDate ?? today };
  });

  const result = {
    cards: parsed.cards,
    // 通过 ①（jobType）的行数；名字沿用美团字段值，不是「过滤掉 2」
    jobType2: parsed.cards - filterOutcome.filteredSocial,
    filteredSocial: filterOutcome.filteredSocial,
    kept: matchedRecords.length,
    dropped,
    filtered: filterOutcome.filtered,
    denied: filterOutcome.denied,
    allowMiss: filterOutcome.allowMiss,
    missingCity,
    missingSalary,
    new: fresh.length,
  };

  return { result, newRecords, matchedRecords, dropReasons };
}

/**
 * 算术自洽检查（规格 §4.3）：`cards = jobType2 + filteredSocial`，`jobType2 = kept + filtered + dropped`。
 * 只打日志不抛错 —— 它是「计数漏了一行」的早期信号，不是运行失败。
 * @param {object} result
 * @returns {string[]} 不自洽的描述
 */
function counterMismatches(result) {
  const problems = [];
  if (result.cards !== result.jobType2 + result.filteredSocial) {
    problems.push(
      `cards(${result.cards}) ≠ jobType2(${result.jobType2}) + filteredSocial(${result.filteredSocial})`,
    );
  }
  if (result.jobType2 !== result.kept + result.filtered + result.dropped) {
    problems.push(
      `jobType2(${result.jobType2}) ≠ kept(${result.kept}) + filtered(${result.filtered}) + dropped(${result.dropped})`,
    );
  }
  return problems;
}

/* ------------------------------ STATUS.md ------------------------------ */

/**
 * `STATUS.md`：给人看的那一份（≤ 20 行），出问题第一眼看这个。
 *
 * 必须出现「上一次成功距今几小时」—— 这是心跳兜底的落点（ARCH §6：
 * `now - heartbeat.ranAt > 36 h` 说明中间漏了几轮，而机器不会自己报警）。
 *
 * @param {{ now: Date, outLabel: string, today: string, health: object, heartbeat: object|null,
 *   totalNew: number, filterSuspects: Array<{ label: string, text: string }>,
 *   staleHours: number|null, mismatches: string[] }} ctx
 * @returns {string}
 */
function buildStatus(ctx) {
  const { now, outLabel, today, health, heartbeat, totalNew, filterSuspects, staleHours, mismatches } = ctx;
  const lines = [];
  lines.push('# feed 运行状态');
  lines.push('');
  lines.push(`- 本次运行：${stampLocal(now)}（本地）`);
  lines.push(`- 输出：${outLabel}/jobs-${today}.csv（新增 ${totalNew} 行）`);

  const lastOkTimes = Object.values(health.sources ?? {})
    .map((entry) => (entry?.lastOkAt ? Date.parse(entry.lastOkAt) : NaN))
    .filter((value) => Number.isFinite(value));
  if (lastOkTimes.length > 0) {
    const latest = new Date(Math.max(...lastOkTimes));
    // clamp 到 0：lastOkAt 是本次运行的 fetchedAt（略早于 now），直接相减会打出「-0.0 小时前」
    const hours = Math.max(0, (now.getTime() - latest.getTime()) / 3600000).toFixed(1);
    lines.push(`- 上次成功：${stampLocal(latest)}（${hours} 小时前）`);
  } else {
    lines.push('- 上次成功：（无记录）');
  }

  if (staleHours !== null && staleHours > HEARTBEAT_STALE_HOURS) {
    lines.push(`- ⚠ 上次成功是 ${staleHours.toFixed(1)} 小时前，中间可能漏了几轮（心跳 ${heartbeat ? '文件存在' : '缺失'}）`);
  }
  if (filterSuspects.length > 0) {
    for (const suspect of filterSuspects) {
      lines.push(`- FILTER_SUSPECT：${suspect.label} ${suspect.text}`);
    }
  }
  for (const problem of mismatches) lines.push(`- COUNTER_MISMATCH：${problem}`);

  lines.push('');
  lines.push('| 源 | 状态 | 上次成功 | 连续失败 | 本次 | 备注 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');

  for (const source of SOURCES) {
    const entry = health.sources?.[source.id];
    if (!entry) {
      lines.push(`| ${source.label} | unknown | — | — | 本轮未跑 | 无记录 |`);
      continue;
    }
    const lastOk = entry.lastOkAt ? stampLocal(new Date(entry.lastOkAt)).slice(5) : '—';
    const attempts = entry.lastResult ? formatResult(entry.lastResult) : entry.lastError ? `${entry.lastError.code} ${entry.lastError.detail}` : '—';
    const note = entry.lastError ? '失败原因见「本次」列；BLOCKED 时 24 h 内不重试' : (source.statusNote ?? '');
    lines.push(
      `| ${entry.label ?? source.label} | ${entry.status} | ${lastOk} | ${entry.consecutiveFailures} | ${attempts} | ${note} |`,
    );
  }

  lines.push('');
  return `${lines.join('\n')}`;
}

/* ------------------------------ 主流程 ------------------------------ */

/**
 * @param {string[]} argv
 * @returns {Promise<number>} 退出码：0 全 ok / 1 至少一个源失败 / 2 用法错误
 */
async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`✗ ${error.message}`);
      console.error(usage());
      return 2;
    }
    throw error;
  }

  if (options.help) {
    console.log(usage());
    return 0;
  }

  const now = new Date();
  const today = todayLocal(now);
  const outDir = resolveOut(options.out);
  const seenFile = joinPath(outDir, 'state', 'seen.json');
  const healthFile = joinPath(outDir, 'health.json');
  const heartbeatFile = joinPath(outDir, 'heartbeat.json');
  const statusFile = joinPath(outDir, 'STATUS.md');
  const outLabel = options.out ? outDir : 'feed-out';

  if (!options.dryRun) {
    try {
      ensureDir(outDir);
    } catch (error) {
      console.error(`✗ --out 目录不可写：${outDir}（${error instanceof Error ? error.message : String(error)}）`);
      return 2;
    }
  }

  const seen = loadSeen(seenFile);
  const health = loadHealth(healthFile);
  const heartbeat = readJson(heartbeatFile, null);
  const staleHours = hoursSince(heartbeat?.ranAt, now);
  if (staleHours !== null && staleHours > HEARTBEAT_STALE_HOURS) {
    console.log(`⚠ 上次成功运行是 ${staleHours.toFixed(1)} 小时前，中间可能漏了几轮（阈值 ${HEARTBEAT_STALE_HOURS} h）`);
  }

  const targets = options.source ? [getSource(options.source)] : [...SOURCES];
  const force = options.force || options.source !== null;

  let okCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let totalNew = 0;
  const filterSuspects = [];
  const mismatches = [];
  const plannedRows = [];
  // v2.1：本轮全部岗位（不是仅新增），末尾写成 job-feed.js 供网页直接加载
  const allMatched = [];
  const okSources = [];

  for (const source of targets) {
    if (!source) continue;
    const entry = health.sources?.[source.id] ?? null;
    const due = force ? { due: true, reason: '人工触发（忽略到期判断）' } : dueState(source, entry, now);

    if (!due.due) {
      skippedCount += 1;
      console.log(`[${source.id}] skip      ${due.reason}`);
      continue;
    }

    const startedAt = Date.now();
    try {
      const parsed = await source.fetchJobs({ verbose: options.verbose });
      const guard = guardBatch(parsed, source.expect);
      if (!guard.ok) {
        throw new FeedError({
          code: guard.reason,
          message: `${guard.reason} ${guard.detail}`,
          detail: guard.detail,
          sourceId: source.id,
        });
      }

      const fetchedAt = nowIso();
      const { result, newRecords, matchedRecords, dropReasons } = processParsed(
        parsed,
        source,
        seen,
        today,
        fetchedAt,
      );

      for (const problem of counterMismatches(result)) {
        mismatches.push(`${source.id}: ${problem}`);
      }
      const alerts = judgeAlerts(result);
      if (alerts.filterSuspect) {
        filterSuspects.push({ label: source.label ?? source.id, text: alerts.text });
        console.log(`⚠ FILTER_SUSPECT [${source.id}] ${alerts.text}`);
      }

      if (options.dryRun) {
        plannedRows.push(...newRecords.slice(0, 3));
      } else {
        // ★ 先写 CSV，再写 seen（顺序见文件头注释）
        if (newRecords.length > 0) appendCsv(outDir, today, newRecords);
        recordSeen(
          seen,
          matchedRecords.map((record) => ({
            key: jobKey(source.id, record.jobId),
            sourceId: source.id,
            jobId: record.jobId,
            jobTitle: record.jobTitle,
          })),
          today,
        );
        saveSeen(seenFile, seen);
      }

      markSource(health, source.id, {
        label: source.label,
        ok: true,
        result,
        at: fetchedAt,
      });
      okCount += 1;
      totalNew += newRecords.length;
      allMatched.push(...matchedRecords);
      okSources.push(source.id);
      console.log(`[${source.id}] due  ok    ${formatResult(result)}  (${seconds(Date.now() - startedAt)})`);
      if (options.verbose) {
        console.log(
          `[${source.id}]        denied=${result.denied} allowMiss=${result.allowMiss} dropped=${result.dropped} missingCity=${result.missingCity} missingSalary=${result.missingSalary}`,
        );
        if (dropReasons.length > 0) console.log(`[${source.id}]        丢行：${dropReasons.join(', ')}`);
      }
    } catch (error) {
      const feedError = toFeedError(error, source.id, source.readOnlyEndpoints?.[0]?.url ?? '');
      failedCount += 1;
      const detail = feedError.detail ?? feedError.message;
      console.log(`[${source.id}] due  FAIL  ${feedError.code} ${detail}`);
      if (options.verbose) {
        console.log(
          `[${source.id}]        status=${feedError.status ?? '—'} retries=${feedError.retries} consecutiveRequests=${feedError.consecutiveRequests} elapsed=${feedError.elapsedMs}ms`,
        );
      }
      markSource(health, source.id, {
        label: source.label,
        ok: false,
        error: { code: feedError.code, detail },
      });
    }
  }

  if (!options.dryRun) {
    saveHealth(healthFile, health);
    writeTextAtomic(
      statusFile,
      buildStatus({ now, outLabel, today, health, heartbeat, totalNew, filterSuspects, staleHours, mismatches }),
    );
    // 心跳只在「至少一个源 ok」时写 —— 全源失败还写心跳，下一次运行会被它骗
    if (okCount > 0) {
      writeJsonAtomic(heartbeatFile, {
        ranAt: nowIso(),
        sourceCount: targets.length,
        okCount,
        rows: totalNew,
        outFile: `jobs-${today}.csv`,
        cliVersion: CLI_VERSION,
      });
    }
    if (totalNew > 0) {
      console.log(`→ 写 ${outLabel}/jobs-${today}.csv（新增 ${totalNew} 行）`);
    } else {
      console.log(`→ 没有新增，${outLabel}/jobs-${today}.csv 未改动`);
    }

    // v2.1：把本轮全部岗位写成网页可直接加载的数据文件（与 index.html 同目录）。
    // 只写 feed-out 也写 app/dist：前者是产物留档，后者是网页真正读的那份。
    // 全源都失败时不写 —— 否则会拿一份空快照覆盖掉上一次的好数据。
    if (okCount > 0) {
      const meta = { generatedAt: nowIso(), sources: okSources };
      const webDir = joinPath(repoRoot(), 'app', 'dist');
      const localDir = joinPath(outDir);
      const webOut = writeJobFeed(webDir, allMatched, meta);
      writeJobFeed(localDir, allMatched, meta);
      console.log(`→ 写 岗位情报：${webOut.count} 条 → app/dist/job-feed.js（${Math.round(webOut.bytes / 1024)} KB，网页打开即见）`);
    }
  } else {
    console.log('');
    console.log('— dry-run：不写 CSV / seen / health / STATUS / heartbeat —');
    if (plannedRows.length === 0) {
      console.log('（本次没有会新增的行）');
    } else {
      console.log('CSV 预览（最多 3 行，含表头）：');
      console.log(`  公司,岗位,城市,薪资,链接,来源,投递日期`);
      for (const record of plannedRows) console.log(`  ${toCsvRow(record)}`);
    }
  }

  for (const problem of mismatches) console.log(`⚠ COUNTER_MISMATCH ${problem}`);

  if (failedCount > 0) {
    console.log(`→ ${failedCount} 个源失败，${okCount} 个成功，${skippedCount} 个跳过（退出码 1；已成功源的结果已落盘）`);
    return 1;
  }
  console.log(`→ ${okCount} 个源 ok，${skippedCount} 个跳过`);
  return 0;
}

// 只在 `node feed/cli.mjs` 直接执行时跑主流程。
// 被 `cli.test.mjs` import（为了复用一个纯函数 `judgeAlerts`）时**绝不能**跑 —— 那会真发请求、
// 真写盘，最后还被 `process.exit` 把测试进程一起带走。
if (isMainModule(import.meta.url)) {
  const exitCode = await main(process.argv.slice(2));
  process.exit(exitCode);
}
