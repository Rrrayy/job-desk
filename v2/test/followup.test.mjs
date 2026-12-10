import test from 'node:test';
import assert from 'node:assert/strict';

import { fold } from '../core/model.mjs';
import { followUpScript, todayView } from '../core/views.mjs';

const NOW = '2026-12-03T09:00:00.000Z';

function app(overrides = {}) {
  return {
    id: 'a1',
    company: '示例公司',
    title: '后端开发实习生',
    status: 'applied',
    appliedAt: '2026-11-20T09:00:00.000Z',
    lastEventAt: '2026-11-20T09:00:00.000Z',
    rounds: 0,
    due: '',
    ...overrides,
  };
}

test('话术里必须有岗位名，不能是通用模板', () => {
  const script = followUpScript(app(), NOW);
  assert.match(script, /后端开发实习生/);
});

test('有投递日期就写进去，没有就不写', () => {
  assert.match(followUpScript(app(), NOW), /2026-11-20/);
  assert.ok(!followUpScript(app({ appliedAt: '' }), NOW).includes('投递「'));
});

test('面过的写面试环节数，没面的写「两周多」', () => {
  assert.match(followUpScript(app({ rounds: 2 }), NOW), /已记录 2 个面试环节/);
  assert.match(followUpScript(app({ lastEventAt: '2026-11-01T09:00:00.000Z' }), NOW), /两周多/);
});

test('同样的输入永远同样的输出（可复制、可 diff）', () => {
  assert.equal(followUpScript(app(), NOW), followUpScript(app(), NOW));
});

test('沉默项自带话术，快到点的不带', () => {
  const apps = fold([
    { type: 'capture', appId: 'a1', at: '2026-11-01T09:00:00.000Z', data: { company: '沉默公司', title: '后端' } },
    { type: 'transition', appId: 'a1', to: 'applied', at: '2026-11-20T09:00:00.000Z' },
    { type: 'capture', appId: 'a2', at: '2026-11-01T09:00:00.000Z', data: { company: '快到了', title: '后端' } },
    { type: 'transition', appId: 'a2', to: 'applied', at: '2026-11-20T09:00:00.000Z' },
    { type: 'schedule', appId: 'a2', data: { at: '2026-12-04' }, at: '2026-12-01T09:00:00.000Z' },
  ]);
  const view = todayView(apps, { now: NOW, silenceDays: 7 });
  assert.equal(view.silence.length, 1);
  assert.match(view.silence[0].script, /后端/);
  assert.equal(view.due.length, 1);
  assert.equal(view.due[0].script, undefined);
});

test('过期截止日不能吞掉沉默提醒（due 与 silence 是两个独立维度）', () => {
  const apps = fold([
    { type: 'capture', appId: 'a1', at: '2026-11-01T09:00:00.000Z', data: { company: '逾期公司', title: '后端' } },
    { type: 'transition', appId: 'a1', to: 'applied', at: '2026-11-01T09:00:00.000Z' },
    // 截止日已经过了两个月
    { type: 'schedule', appId: 'a1', data: { at: '2026-10-01' }, at: '2026-09-01T09:00:00.000Z' },
  ]);
  const view = todayView(apps, { now: NOW, silenceDays: 7 });
  assert.equal(view.due.length, 0, '过期的 due 不该再算「快到点」');
  assert.equal(view.silence.length, 1, '该催还是要催 —— 不能因为有个过期截止日就不提醒');
});
