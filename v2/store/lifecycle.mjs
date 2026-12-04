/**
 * store/lifecycle.mjs —— 岗位的生命周期：第一次见到、最后一次见到、见过几轮。
 *
 * 为什么需要它：现在的岗位池只回答「此刻在招什么」。它答不了三个真问题：
 *   · 这条岗位是不是已经下线了？（池子里还剩着，其实早就招满了）
 *   · 它是不是重新上架过？（下架再上架，往往意味着没人投）
 *   · 它挂了多少轮了？（挂得久 = 可能一直招不到，或者一直在挑）
 *
 * 落盘形态：`leads/lifecycle.json`，key → { first, last, runs }。
 * 只记账，不参与「这条岗位是什么」——那是 latest.json 的事。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function file(dataDir) {
  return join(dataDir, 'leads', 'lifecycle.json');
}

function readJson(target, fallback) {
  try {
    if (!existsSync(target)) return fallback;
    return JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

/** 读全量生命周期表。 */
export function readLifecycle(dataDir) {
  const value = readJson(file(dataDir), {});
  return value && typeof value === 'object' ? value : {};
}

/**
 * 用「本轮见到的岗位」更新生命周期表。
 *
 * @param {string} dataDir
 * @param {Array<{ key: string }>} leads 本轮合并后的完整池子（不是只新增的）
 * @param {{ now?: string, scannedSourceIds?: string[] }} opts
 * @returns {{ created: number, updated: number, gone: string[] }}
 */
export function trackLifecycle(dataDir, leads, { now = new Date().toISOString(), scannedSourceIds = null } = {}) {
  const table = readLifecycle(dataDir);
  const scanned = scannedSourceIds?.length ? new Set(scannedSourceIds) : null;

  let created = 0;
  let updated = 0;

  for (const lead of leads) {
    const entry = table[lead.key];
    if (!entry) {
      table[lead.key] = {
        first: now,
        last: now,
        runs: 1,
        sourceId: lead.sourceId ?? '',
        // 存一份最小可读信息：岗位下线之后 latest.json 里就没有它了，
        // 但「哪条下线了」这个列表得能让人看懂，光有 key 没用。
        company: lead.company ?? '',
        title: String(lead.title ?? '').slice(0, 80),
        city: lead.city ?? '',
      };
      created += 1;
      continue;
    }
    if (entry.last !== now) {
      entry.last = now;
      entry.runs = (entry.runs ?? 1) + 1;
      // 标题或城市变了也顺手更新（公司改标题是常见的重新上架信号）
      if (lead.title) entry.title = String(lead.title).slice(0, 80);
      if (lead.city) entry.city = lead.city;
      updated += 1;
    }
  }

  // 「消失」= 本轮扫了它的源，但它没出现在这一轮的结果里。
  // 只扫了一部分源时，别的源的岗位当然不在结果里 —— 那种情况不能算消失。
  const gone = [];
  for (const [key, entry] of Object.entries(table)) {
    if (scanned && entry.sourceId && !scanned.has(entry.sourceId)) continue;
    if (entry.last !== now) gone.push(key);
  }

  const target = file(dataDir);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(table, null, 0)}\n`, 'utf8');

  return { created, updated, gone };
}

/**
 * 已下线的岗位（最后一次见到早于池子的生成时间）。
 * @param {string} dataDir
 * @param {string} poolGeneratedAt
 * @returns {Array<{ key: string, last: string, runs: number }>}
 */
export function readGone(dataDir, poolGeneratedAt) {
  const table = readLifecycle(dataDir);
  return Object.entries(table)
    .filter(([, entry]) => entry.last && poolGeneratedAt && entry.last < poolGeneratedAt)
    .map(([key, entry]) => ({
      key,
      company: entry.company ?? '',
      title: entry.title ?? '',
      city: entry.city ?? '',
      sourceId: entry.sourceId ?? '',
      last: entry.last,
      runs: entry.runs ?? 1,
    }))
    .sort((a, b) => (a.last < b.last ? 1 : -1));
}

/** 挂了至少 N 轮的岗位（久挂未招满的信号）。 */
export function readLongRunning(dataDir, minRuns = 3) {
  const table = readLifecycle(dataDir);
  return Object.entries(table)
    .filter(([, entry]) => (entry.runs ?? 0) >= minRuns)
    .map(([key, entry]) => ({ key, runs: entry.runs, first: entry.first, last: entry.last }))
    .sort((a, b) => b.runs - a.runs);
}