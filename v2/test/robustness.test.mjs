import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitScan, readLeads, readSeen, sortLeads } from '../store/leads.mjs';
import { readEvents, appendEvent } from '../store/log.mjs';
import { readHealth, appendHealth, summarizeHealth } from '../store/health.mjs';
import { fold } from '../core/model.mjs';
import { todayView, funnel } from '../core/views.mjs';

/**
 * 健壮性：数据文件被人手改过、写了一半、或者根本不是 JSON。
 *
 * 这类问题的共同点是「不报错但结果不对」，比崩溃难查得多。
 * 原则：**读不出来就退化成空/跳过坏行，但绝不悄悄按错的解释继续跑。**
 */

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-robust-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('岗位池文件被写坏：退化成空池，不抛栈', () => {
  const { dir, cleanup } = temp();
  try {
    mkdirSync(join(dir, 'leads'), { recursive: true });
    writeFileSync(join(dir, 'leads', 'latest.json'), '{"leads": [ 坏掉了', 'utf8');
    const result = readLeads(dir);
    assert.deepEqual(result.leads, []);
    assert.equal(result.generatedAt, null);
  } finally {
    cleanup();
  }
});

test('岗位池带 BOM（记事本保存）也能读', () => {
  const { dir, cleanup } = temp();
  try {
    mkdirSync(join(dir, 'leads'), { recursive: true });
    const payload = { generatedAt: 'x', sources: [], total: 1, leads: [{ key: 'a:1', sourceId: 'a', company: '甲', title: '后端', city: '', salary: '', url: '', channel: '', kind: '' }] };
    writeFileSync(join(dir, 'leads', 'latest.json'), `\uFEFF${JSON.stringify(payload)}`, 'utf8');
    assert.equal(readLeads(dir).total, 1);
  } finally {
    cleanup();
  }
});

test('seen 文件坏了：按「全都没见过」处理，不会把整批标成新增', () => {
  const { dir, cleanup } = temp();
  try {
    mkdirSync(join(dir, 'leads'), { recursive: true });
    writeFileSync(join(dir, 'leads', 'seen.json'), 'not json', 'utf8');
    const result = commitScan(dir, [{ key: 'a:1', sourceId: 'a', company: '甲', title: '后端', city: '', salary: '', url: '', channel: '', kind: '' }]);
    assert.equal(result.added, 1);
    assert.ok(Object.keys(readSeen(dir)).length >= 1, '坏文件应被重建');
  } finally {
    cleanup();
  }
});

test('事件文件里混入坏行：跳过坏行，其余照常', () => {
  const { dir, cleanup } = temp();
  try {
    const file = join(dir, 'events.jsonl');
    writeFileSync(
      file,
      [
        JSON.stringify({ at: '2026-12-01T00:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } }),
        '{"at":"2026-12-01T00:00:00.000Z","type":',        // 写了一半
        '',
        '不是 JSON 的一行',
        JSON.stringify({ at: '2026-12-02T00:00:00.000Z', type: 'transition', appId: 'a1', to: 'applied' }),
      ].join('\n'),
      'utf8',
    );
    const { events, bad } = readEvents(file);
    assert.equal(events.length, 2);
    assert.equal(bad, 2);
    const apps = fold(events);
    assert.equal(apps.length, 1);
    assert.equal(apps[0].status, 'applied');
  } finally {
    cleanup();
  }
});

test('未知事件类型被丢掉，不参与 fold —— 但要和「坏行」分开计数', () => {
  const { dir, cleanup } = temp();
  try {
    const file = join(dir, 'events.jsonl');
    appendEvent(file, { type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } });
    writeFileSync(file, `${readFileSync(file, 'utf8')}${JSON.stringify({ at: 'now', type: '神秘事件', appId: 'a1' })}\n`, 'utf8');
    const { events, bad, unknown } = readEvents(file);
    assert.equal(events.length, 1);
    assert.equal(bad, 0, '能解析、只是类型不认识 —— 不算坏行');
    assert.equal(unknown, 1, '单独计数：否则「写了但读不到」会被当成数据丢失');
  } finally {
    cleanup();
  }
});

test('真正的坏行（不是 JSON）仍算 bad', () => {
  const { dir, cleanup } = temp();
  try {
    const file = join(dir, 'events.jsonl');
    appendEvent(file, { type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } });
    writeFileSync(file, `${readFileSync(file, 'utf8')}{这不是 JSON\n`, 'utf8');
    const { events, bad, unknown } = readEvents(file);
    assert.equal(events.length, 1);
    assert.equal(bad, 1);
    assert.equal(unknown, 0);
  } finally {
    cleanup();
  }
});

test('事件里的时间戳乱序：fold 前排序，结果与顺序无关', () => {
  const events = [
    { at: '2026-12-03T00:00:00.000Z', type: 'transition', appId: 'a1', to: 'applied' },
    { at: '2026-12-01T00:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } },
  ].sort((a, b) => (a.at < b.at ? -1 : 1));
  const apps = fold(events);
  assert.equal(apps[0].status, 'applied');
  assert.equal(apps[0].appliedAt, '2026-12-03T00:00:00.000Z');
});

test('超长字段与 emoji 不会撑坏数据或排序', () => {
  const { dir, cleanup } = temp();
  try {
    const long = '很长的岗位名'.repeat(200);
    const result = commitScan(dir, [
      { key: 'a:1', sourceId: 'a', company: '🚀 火箭公司', title: long, city: '南京', salary: '', url: '', channel: '', kind: 'intern' },
    ]);
    assert.equal(result.total, 1);
    const read = readLeads(dir);
    assert.equal(read.leads[0].company, '🚀 火箭公司');
    assert.equal(read.leads[0].title.length, long.length);
  } finally {
    cleanup();
  }
});

test('健康记录里有坏行：跳过，不影响其它轮次', () => {
  const { dir, cleanup } = temp();
  try {
    appendHealth(dir, [{ id: 'a', label: '甲', ok: true, count: 1, ms: 10 }], { at: '2026-12-01T00:00:00.000Z' });
    writeFileSync(join(dir, 'health.jsonl'), `${readFileSync(join(dir, 'health.jsonl'), 'utf8')}{坏\n`, 'utf8');
    appendHealth(dir, [{ id: 'a', label: '甲', ok: false, count: 0, ms: 5, error: 'E' }], { at: '2026-12-02T00:00:00.000Z' });
    const rounds = readHealth(dir);
    assert.equal(rounds.length, 2);
    assert.equal(summarizeHealth(rounds).a.consecutiveFailures, 1);
  } finally {
    cleanup();
  }
});

test('岗位池规模：5000 条时排序与派生视图仍是毫秒级', () => {
  const leads = Array.from({ length: 5000 }, (_, index) => ({
    key: `k:${index}`,
    sourceId: 'a',
    company: `公司${index}`,
    title: index % 3 === 0 ? '后端实习' : '后端开发',
    city: index % 2 ? '南京' : '上海',
    salary: '',
    url: '',
    channel: '',
    kind: index % 3 === 0 ? 'intern' : 'campus',
    firstSeenAt: new Date(Date.UTC(2026, 11, 1, 0, 0, index % 60)).toISOString(),
    isNew: index % 10 === 0,
  }));

  const started = Date.now();
  const ordered = sortLeads(leads);
  const elapsed = Date.now() - started;
  assert.equal(ordered.length, 5000);
  assert.ok(elapsed < 500, `排序 5000 条耗时 ${elapsed}ms，太慢`);

  // 派生视图也要在可接受范围内
  const apps = fold(
    Array.from({ length: 500 }, (_, index) => ({
      at: new Date(Date.UTC(2026, 10, 1 + (index % 28))).toISOString(),
      type: 'capture',
      appId: `a${index}`,
      data: { company: `公司${index}`, title: '后端' },
    })),
  );
  const viewStart = Date.now();
  todayView(apps, { now: '2026-12-04T00:00:00.000Z' });
  funnel(apps);
  assert.ok(Date.now() - viewStart < 200, '派生视图太慢');
});