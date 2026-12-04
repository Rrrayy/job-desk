import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { trackLifecycle, readLifecycle, readGone, readLongRunning } from '../store/lifecycle.mjs';

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-life-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const lead = (key, extra = {}) => ({ key, sourceId: 'demo', company: '甲', title: '后端', city: '南京', ...extra });

test('第一次见到就记账；第二轮更新 last 与 runs', () => {
  const { dir, cleanup } = temp();
  try {
    const first = trackLifecycle(dir, [lead('a:1')], { now: '2026-12-01T00:00:00.000Z' });
    assert.equal(first.created, 1);
    assert.equal(first.updated, 0);

    const second = trackLifecycle(dir, [lead('a:1')], { now: '2026-12-02T00:00:00.000Z' });
    assert.equal(second.created, 0);
    assert.equal(second.updated, 1);

    const table = readLifecycle(dir);
    assert.equal(table['a:1'].first, '2026-12-01T00:00:00.000Z', 'first 不该被覆盖');
    assert.equal(table['a:1'].last, '2026-12-02T00:00:00.000Z');
    assert.equal(table['a:1'].runs, 2);
  } finally {
    cleanup();
  }
});

test('下线：本轮没出现的 key 进 gone，并且记得它叫什么', () => {
  const { dir, cleanup } = temp();
  try {
    trackLifecycle(dir, [lead('a:1'), lead('a:2', { company: '乙', title: 'C++ 校招' })], { now: '2026-12-01T00:00:00.000Z' });
    const round = trackLifecycle(dir, [lead('a:1')], { now: '2026-12-02T00:00:00.000Z' });

    assert.deepEqual(round.gone, ['a:2']);
    const gone = readGone(dir, '2026-12-02T00:00:00.000Z');
    assert.equal(gone.length, 1);
    assert.equal(gone[0].company, '乙');
    assert.equal(gone[0].title, 'C++ 校招');
    assert.equal(gone[0].city, '南京');
  } finally {
    cleanup();
  }
});

test('只扫了一部分源时，别的源的岗位不算下线', () => {
  const { dir, cleanup } = temp();
  try {
    trackLifecycle(dir, [lead('a:1', { sourceId: 'a' }), lead('b:1', { sourceId: 'b' })], { now: '2026-12-01T00:00:00.000Z' });
    const round = trackLifecycle(dir, [lead('a:1', { sourceId: 'a' })], {
      now: '2026-12-02T00:00:00.000Z',
      scannedSourceIds: ['a'], // 只扫了 a
    });
    assert.deepEqual(round.gone, [], 'b 的岗位这条路径下不该被判定为下线');
  } finally {
    cleanup();
  }
});

test('久挂：挂了 N 轮的岗位能被挑出来', () => {
  const { dir, cleanup } = temp();
  try {
    for (let round = 0; round < 3; round += 1) {
      trackLifecycle(dir, [lead('a:1')], { now: `2026-12-0${round + 1}T00:00:00.000Z` });
    }
    const longRunning = readLongRunning(dir, 3);
    assert.equal(longRunning.length, 1);
    assert.equal(longRunning[0].runs, 3);
  } finally {
    cleanup();
  }
});

test('同一轮重复记账不会把 runs 刷上去（幂等）', () => {
  const { dir, cleanup } = temp();
  try {
    trackLifecycle(dir, [lead('a:1')], { now: '2026-12-01T00:00:00.000Z' });
    trackLifecycle(dir, [lead('a:1')], { now: '2026-12-01T00:00:00.000Z' });
    assert.equal(readLifecycle(dir)['a:1'].runs, 1);
  } finally {
    cleanup();
  }
});

test('标题变了要跟着更新（重新上架的常见信号）', () => {
  const { dir, cleanup } = temp();
  try {
    trackLifecycle(dir, [lead('a:1', { title: '后端开发' })], { now: '2026-12-01T00:00:00.000Z' });
    trackLifecycle(dir, [lead('a:1', { title: '后端开发（2028 届）' })], { now: '2026-12-02T00:00:00.000Z' });
    assert.equal(readLifecycle(dir)['a:1'].title, '后端开发（2028 届）');
  } finally {
    cleanup();
  }
});