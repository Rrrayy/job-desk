import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendHealth, readHealth, summarizeHealth, describeHealth } from '../store/health.mjs';

function temp() {
  return mkdtempSync(join(tmpdir(), 'jobdesk-health-'));
}

function report(ok, extra = {}) {
  return [{ id: 'a', label: '甲站', ok, count: ok ? 10 : 0, ms: 100, stale: 0, error: ok ? null : 'HTTP 502', warning: null, ...extra }];
}

test('记录与读取：一轮一条，字段完整', () => {
  const dir = temp();
  try {
    appendHealth(dir, report(true), { at: '2026-12-01T09:00:00.000Z' });
    const rounds = readHealth(dir);
    assert.equal(rounds.length, 1);
    assert.equal(rounds[0].at, '2026-12-01T09:00:00.000Z');
    assert.equal(rounds[0].sources[0].ok, true);
    assert.equal(rounds[0].sources[0].count, 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('汇总：连续失败要能数出来，成功一次就归零', () => {
  const summary = summarizeHealth([
    { at: '1', sources: [{ id: 'a', label: '甲', ok: true, count: 5, ms: 100 }] },
    { at: '2', sources: [{ id: 'a', label: '甲', ok: false, count: 0, ms: 10, error: 'E1' }] },
    { at: '3', sources: [{ id: 'a', label: '甲', ok: false, count: 0, ms: 10, error: 'E2' }] },
  ]);
  assert.equal(summary.a.runs, 3);
  assert.equal(summary.a.okRuns, 1);
  assert.equal(summary.a.consecutiveFailures, 2);
  assert.equal(summary.a.lastError, 'E2');
  assert.equal(Math.round(summary.a.okRate * 100), 33);
});

test('汇总：成功后 lastError 不再影响结论（但保留在记录里）', () => {
  const summary = summarizeHealth([
    { at: '1', sources: [{ id: 'a', label: '甲', ok: false, count: 0, ms: 10, error: 'E1' }] },
    { at: '2', sources: [{ id: 'a', label: '甲', ok: true, count: 8, ms: 90 }] },
  ]);
  assert.equal(summary.a.consecutiveFailures, 0);
  assert.equal(describeHealth(summary.a).level, 'ok');
});

test('汇总：warning 只在成功轮里保留 —— 失败的轮次它已经被 error 覆盖', () => {
  const summary = summarizeHealth([
    { at: '1', sources: [{ id: 'a', label: '甲', ok: true, count: 3, ms: 50, warning: '字形表降级' }] },
  ]);
  assert.equal(summary.a.lastWarning, '字形表降级');
  assert.equal(describeHealth(summary.a).level, 'warn');
});

test('三次连续失败才判「坏了」，一两次只是「本轮失败」', () => {
  const one = summarizeHealth([{ at: '1', sources: [{ id: 'a', label: '甲', ok: false, error: 'E' }] }]);
  assert.equal(describeHealth(one.a).level, 'warn');

  const three = summarizeHealth([
    { at: '1', sources: [{ id: 'a', label: '甲', ok: false, error: 'E' }] },
    { at: '2', sources: [{ id: 'a', label: '甲', ok: false, error: 'E' }] },
    { at: '3', sources: [{ id: 'a', label: '甲', ok: false, error: 'E' }] },
  ]);
  assert.equal(describeHealth(three.a).level, 'bad');
  assert.match(describeHealth(three.a).text, /连续失败 3 次/);
});

test('平均耗时只统计成功轮 —— 失败的 5ms 会把平均值拉得毫无意义', () => {
  const summary = summarizeHealth([
    { at: '1', sources: [{ id: 'a', label: '甲', ok: true, count: 1, ms: 1000 }] },
    { at: '2', sources: [{ id: 'a', label: '甲', ok: true, count: 1, ms: 2000 }] },
    { at: '3', sources: [{ id: 'a', label: '甲', ok: false, ms: 1, error: 'E' }] },
  ]);
  assert.equal(summary.a.avgMs, 1500);
});

test('坏行跳过，不整段打不开', () => {
  const dir = temp();
  try {
    appendHealth(dir, report(true), { at: '2026-12-01T09:00:00.000Z' });
    writeFileSync(join(dir, 'health.jsonl'), `${readFileSync(join(dir, 'health.jsonl'), 'utf8')}{坏行\n`, 'utf8');
    assert.equal(readHealth(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('没记录时不炸，返回空', () => {
  const dir = temp();
  try {
    assert.deepEqual(readHealth(dir), []);
    assert.deepEqual(summarizeHealth([]), {});
    assert.equal(describeHealth(undefined).level, 'unknown');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});