import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitScan, readLeads } from '../store/leads.mjs';
import { appendEvents, readEvents } from '../store/log.mjs';
import { validateEvent } from '../server.mjs';

/**
 * 这一批全部来自「全面强化」时的审计发现：
 * 都是「不会崩、但会悄悄毁数据」的类型 —— 静默丢失比报错难查得多。
 */

const tempDir = () => mkdtempSync(join(tmpdir(), 'jobdesk-hard-'));

const lead = (sourceId, n) => ({
  key: `${sourceId}:${n}`,
  sourceId,
  company: `${sourceId}公司${n}`,
  title: '后端开发实习生',
  city: '南京',
  salary: '',
  url: '',
  channel: '官网',
  kind: 'intern',
});

test('某个源本轮失败时，它已有的岗位必须保留（不能因子站抖动清空）', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead('meituan', 1), lead('moka', 1)], {
      now: '2026-12-01T00:00:00.000Z',
      report: [{ id: 'meituan', ok: true }, { id: 'moka', ok: true }],
    });
    assert.equal(readLeads(dir).total, 2);

    // 第二轮 moka 挂了：report 里有它，但 ok:false
    commitScan(dir, [lead('meituan', 1)], {
      now: '2026-12-02T00:00:00.000Z',
      report: [{ id: 'meituan', ok: true }, { id: 'moka', ok: false }],
    });

    const after = readLeads(dir);
    assert.equal(after.total, 2, 'moka 失败的这一轮不该把它的旧岗位删掉');
    assert.ok(after.leads.some((item) => item.sourceId === 'moka'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('全部源都失败时拒绝写盘，池子保持不变', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead('meituan', 1)], { now: '2026-12-01T00:00:00.000Z', report: [{ id: 'meituan', ok: true }] });
    const before = readLeads(dir).total;

    assert.throws(
      () => commitScan(dir, [], { now: '2026-12-02T00:00:00.000Z', report: [{ id: 'meituan', ok: false }] }),
      /没有任何成功的数据源/,
    );
    assert.equal(readLeads(dir).total, before, '抛错后池子必须原样保留');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capture 不允许复用已存在的 appId（否则能把别人的投递推成已投）', () => {
  const dir = tempDir();
  try {
    const logFile = join(dir, 'events.jsonl');
    appendEvents(logFile, [{ at: '2026-12-01T00:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } }]);

    const error = validateEvent({ type: 'capture', appId: 'a1', applied: true, data: { company: '乙', title: '前端' } }, logFile);
    assert.match(error ?? '', /appId 已存在/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('待办终态不可重复操作；不存在的待办要报错', () => {
  const dir = tempDir();
  try {
    const logFile = join(dir, 'events.jsonl');
    appendEvents(logFile, [
      { at: '2026-12-01T00:00:00.000Z', type: 'todo', todoId: 't1', data: { title: '改简历', date: '2026-12-05' } },
      { at: '2026-12-02T00:00:00.000Z', type: 'todoDone', todoId: 't1' },
    ]);

    assert.match(validateEvent({ type: 'todoDone', todoId: 't1' }, logFile) ?? '', /已经结束/);
    assert.match(validateEvent({ type: 'todoDrop', todoId: 't1' }, logFile) ?? '', /已经结束/);
    assert.match(validateEvent({ type: 'todoDone', todoId: '不存在' }, logFile) ?? '', /找不到待办/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('appendEvents：一次写入多行，失败不留半截（capture + transition 原子）', () => {
  const dir = tempDir();
  try {
    const logFile = join(dir, 'events.jsonl');
    appendEvents(logFile, [
      { at: '2026-12-01T00:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } },
      { at: '2026-12-01T00:00:00.001Z', type: 'transition', appId: 'a1', from: 'inbox', to: 'applied' },
    ]);
    const { events, bad } = readEvents(logFile);
    assert.equal(bad, 0);
    assert.equal(events.length, 2, '两条必须一起落盘');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('部分子租户失败（partial）时，本轮的旧岗位要保留，不能整体替换', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead('moka', 1), lead('moka', 2), lead('moka', 3)], {
      now: '2026-12-01T00:00:00.000Z',
      report: [{ id: 'moka', ok: true }],
    });
    assert.equal(readLeads(dir).total, 3);

    // 第二轮 moka 只拉到了 1 号租户的岗位，另外两家失败
    commitScan(dir, [lead('moka', 1)], {
      now: '2026-12-02T00:00:00.000Z',
      report: [{ id: 'moka', ok: true, partial: true }],
    });

    const after = readLeads(dir);
    assert.equal(after.total, 3, 'partial 不能把没拉到的子租户岗位删掉');
    assert.ok(after.leads.some((item) => item.key === 'moka:2'));
    assert.ok(after.leads.some((item) => item.key === 'moka:3'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('源完全成功（非 partial）时仍然整体替换，删除已下线的岗位', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead('moka', 1), lead('moka', 2)], {
      now: '2026-12-01T00:00:00.000Z',
      report: [{ id: 'moka', ok: true }],
    });
    commitScan(dir, [lead('moka', 1)], {
      now: '2026-12-02T00:00:00.000Z',
      report: [{ id: 'moka', ok: true }],
    });
    assert.equal(readLeads(dir).total, 1, '完整成功的一轮要如实反映下线');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('无效 --only 在 registry 层就报错，而不是返回空结果去清空池子', async () => {
  const { scanAll } = await import('../sources/registry.mjs');
  await assert.rejects(() => scanAll({ only: ['不存在的源'] }), /没有匹配的数据源/);
});