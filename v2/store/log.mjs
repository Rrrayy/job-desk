/**
 * store/log.mjs —— 唯一真相的落盘层：一个只追加的 JSONL 文件。
 *
 * 为什么是 JSONL 而不是 SQLite：这个项目要"人能直接打开看"。
 * 一行一个事件，`git diff` 可读，AI 可读，坏了只坏一行。
 *
 * 为什么不做原子写：append 单行（< 4KB）在现代文件系统上是原子的，
 * 而且这里只有一个写者。之前那套 writeTextAtomic + .tmp 目录，
 * 解决的是一次并发写——那从来不是问题，只带来了新的失败模式。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const EVENT_TYPES = new Set(['capture', 'transition', 'note', 'schedule']);

export function ensureLog(file) {
  const dir = dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  if (!existsSync(file)) appendFileSync(file, '', 'utf8');
}

/**
 * 读全部事件。坏行跳过并计数 —— 一条写坏的记录不该让整库打不开。
 * @returns {{ events: Array<object>, bad: number }}
 */
export function readEvents(file) {
  if (!existsSync(file)) return { events: [], bad: 0 };
  const text = readFileSync(file, 'utf8');
  const events = [];
  let bad = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed);
      if (!value || typeof value !== 'object' || !EVENT_TYPES.has(value.type)) {
        bad += 1;
        continue;
      }
      events.push(value);
    } catch {
      bad += 1;
    }
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { events, bad };
}

/** 追加一条事件。返回写入的那条（已补 at）。 */
export function appendEvent(file, event, now = new Date().toISOString()) {
  ensureLog(file);
  const record = { at: now, ...event };
  appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

/** 生成一个短 id（不引入 uuid 依赖，碰撞概率足够低）。 */
export function newId(prefix = 'a') {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${t}${r}`;
}
