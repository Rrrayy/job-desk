/**
 * state.mjs 的测试（6 条，规格 §9）。
 *
 * 这里钉的是整条链路最贵的一条不变量：`firstSeenDate` **永不覆盖**。
 * 它一旦松掉，表现是「库里越长越多，测试全绿，界面正常」—— 所以必须有测试，
 * 而不是靠 code review。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { appendText, exists, joinPath, listDir, readText, removeDir, resolveOut, todayLocal } from './io.mjs';
import { loadSeen, recordSeen, saveSeen } from './state.mjs';

/**
 * 干净的临时目录 + 文件路径。
 * @param {string} name
 * @returns {{ dir: string, file: string }}
 */
function freshState(name) {
  const dir = joinPath(resolveOut(), '.tmp', name);
  removeDir(dir);
  return { dir, file: joinPath(dir, 'seen.json') };
}

/** 造一个 job（key 由 cli 用 normalize.jobKey 算，这里直接给字符串）。 */
function job(overrides = {}) {
  return { key: 'meituan:4697320043', sourceId: 'meituan', jobId: '4697320043', jobTitle: 'AI全栈工程师', ...overrides };
}

/** 等 5 ms，确保两次 nowIso() 不会撞在同一毫秒上。 */
function tick() {
  return new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
}

describe('state · seen.json', () => {
  it('① 新 job 写入：firstSeenDate = 注入的 today，lastTitle 落库', () => {
    const { dir, file } = freshState('state-new');
    const seen = loadSeen(file);
    const outcome = recordSeen(seen, [job()], '2026-11-30');

    assert.equal(outcome.added, 1);
    assert.equal(outcome.touched, 1);
    const entry = seen.jobs['meituan:4697320043'];
    assert.equal(entry.sourceId, 'meituan');
    assert.equal(entry.jobId, '4697320043');
    assert.equal(entry.firstSeenDate, '2026-11-30');
    assert.equal(entry.lastTitle, 'AI全栈工程师');
    assert.ok(entry.firstSeenAt.endsWith('Z'));
    removeDir(dir);
  });

  it('② 次日重跑：firstSeenDate 不变（幂等的基石）', async () => {
    const { dir, file } = freshState('state-idem-date');
    const seen = loadSeen(file);
    recordSeen(seen, [job()], '2026-11-30');
    const firstSeenAt = seen.jobs['meituan:4697320043'].firstSeenAt;
    saveSeen(file, seen);

    await tick();
    // 模拟「第二天」：重新从磁盘读一遍，注入 D+1
    const reloaded = loadSeen(file);
    const outcome = recordSeen(reloaded, [job({ jobTitle: 'AI全栈工程师（改名了）' })], '2026-12-01');

    assert.equal(outcome.added, 0); // 不是新岗
    assert.equal(reloaded.jobs['meituan:4697320043'].firstSeenDate, '2026-11-30');
    assert.equal(reloaded.jobs['meituan:4697320043'].firstSeenAt, firstSeenAt);
    assert.equal(reloaded.jobs['meituan:4697320043'].lastTitle, 'AI全栈工程师（改名了）');
    removeDir(dir);
  });

  it('② 次日重跑：lastSeenAt 变（哪怕内容没变）', async () => {
    const { dir, file } = freshState('state-idem-seen');
    const seen = loadSeen(file);
    recordSeen(seen, [job()], '2026-11-30');
    const firstLastSeenAt = seen.jobs['meituan:4697320043'].lastSeenAt;

    await tick();
    recordSeen(seen, [job()], '2026-12-01');
    const secondLastSeenAt = seen.jobs['meituan:4697320043'].lastSeenAt;

    assert.notEqual(secondLastSeenAt, firstLastSeenAt);
    assert.ok(Date.parse(secondLastSeenAt) > Date.parse(firstLastSeenAt));
    removeDir(dir);
  });

  it('③ todayLocal 用本地分量拼：UTC 还是前一天时也必须是今天（UTC+8 的坑）', () => {
    // 本机 getTimezoneOffset() = -480（UTC+8）。这一时刻的 UTC 日期是 2026-11-29。
    assert.equal(todayLocal(new Date('2026-11-30T00:30:00+08:00')), '2026-11-30');
    assert.equal(todayLocal(new Date('2026-11-29T16:30:00Z')), '2026-11-30');
    // 反证：toISOString().slice(0,10) 会给出前一天 —— 所以不能用它
    assert.equal(new Date('2026-11-30T00:30:00+08:00').toISOString().slice(0, 10), '2026-11-29');
  });

  it('④ 坏 JSON → 返回空骨架 + 原文件被改名 .corrupt-*（保留证据）', () => {
    const { dir, file } = freshState('state-corrupt');
    appendText(file, '{"schemaVersion":1,"jobs":{"meituan:1":{'); // 半截 JSON

    const seen = loadSeen(file);
    assert.deepEqual(seen.jobs, {});
    assert.equal(exists(file), false); // 原文件已被改名搬走

    const backups = listDir(dir).filter((name) => /^seen\.json\.corrupt-\d+$/.test(name));
    assert.equal(backups.length, 1);
    removeDir(dir);
  });

  it('⑤ writeJsonAtomic 后文件可被 JSON.parse（没有 .tmp 残留）', () => {
    const { dir, file } = freshState('state-atomic');
    const seen = loadSeen(file);
    recordSeen(seen, [job()], '2026-11-30');
    saveSeen(file, seen);

    const parsed = JSON.parse(readText(file));
    assert.equal(parsed.schemaVersion, 1);
    assert.ok(parsed.updatedAt.endsWith('Z'));
    assert.equal(parsed.jobs['meituan:4697320043'].firstSeenDate, '2026-11-30');
    assert.deepEqual(
      listDir(dir).filter((name) => name.endsWith('.tmp')),
      [],
    );
    removeDir(dir);
  });
});
