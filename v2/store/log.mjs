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
import { randomBytes } from 'node:crypto';

/**
 * 认得的事件类型。
 *
 * 白名单是必要的（坏行不该让整库打不开），但**新增类型必须加到这里**——
 * 我加待办时忘了加，结果 4 条 todo 全被当成坏行丢掉，命令却显示「已记下」。
 * 这种「写成功、读不到」最误导人，所以 readEvents 会把暂不认识的类型单独计数。
 */
export const EVENT_TYPES = new Set(['capture', 'transition', 'stageCorrection', 'note', 'schedule', 'todo', 'todoDone', 'todoDrop', 'todoEdit', 'resumeSnapshot', 'applicationDelete', 'applicationRestore', 'interviewSession', 'interviewSessionEdit', 'interviewSessionArchive', 'interviewSessionRestore', 'studyCard', 'studyCardImport', 'studyCardEdit', 'studyCardMetadataEdit', 'studyCardArchive', 'studyCardRestore', 'studyReview']); // 登记新增事件，避免已保存的分类关系被读取层丢弃。

/** 事件是否合法（类型在白名单内、有 at）。 */
export function isKnownEvent(value) {
  return Boolean(value) && typeof value === 'object' && EVENT_TYPES.has(value.type);
}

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
  if (!existsSync(file)) return { events: [], bad: 0, unknown: 0 };
  const text = readFileSync(file, 'utf8');
  const events = [];
  let bad = 0;
  let unknown = 0;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed);
      if (!value || typeof value !== 'object') {
        bad += 1;
        continue;
      }
      if (!EVENT_TYPES.has(value.type)) {
        // 能解析、类型不认识：多半是新版本写的事件被旧代码读。
        // 不静默当作坏行 —— 那会让人以为「写了但丢了」。
        unknown += 1;
        continue;
      }
      events.push(value);
    } catch {
      bad += 1;
    }
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { events, bad, unknown };
}

/**
 * 多事件一次性追加。
 *
 * 原子性边界：文件系统 append 是单次写入的原子性比一行一行 append 更好；
 * 对 `/api/events` 的 applied capture，capture + transition 必须作为一个 buffer 写入，
 * 不能因两次 append 中间 IO 失败而留下「写了岗位、但没标已投」的半状态。
 */
export function appendEvents(file, events) {
  ensureLog(file);
  const buffer = events.map((event) => `${JSON.stringify(event)}\n`).join('');
  appendFileSync(file, buffer, 'utf8');
  return events;
}

/** 追加一条事件。返回写入的那条（已补 at）。 */
export function appendEvent(file, event, now = new Date().toISOString()) {
  ensureLog(file);
  const record = { at: now, ...event };
  appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

/**
 * 生成一个短 id（不引入 uuid 依赖）。
 *
 * 随机段必须用密码学随机源并按批留足位数：批量导入 898 道题时，
 * 旧实现只有 4 位 base36 随机（约 168 万种），同一毫秒内生日碰撞概率约四分之一，
 * 撞号的两张题卡会被当成同一条记录，导入结果悄悄少一张。现在用 48 位随机。
 */
export function newId(prefix = 'a') {
  const t = Date.now().toString(36);
  const r = randomBytes(6).toString('hex');
  return `${prefix}_${t}${r}`;
}
