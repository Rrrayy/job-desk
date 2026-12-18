import test from 'node:test';
import assert from 'node:assert/strict';

import { canCorrectStage, canTransition, checkInvariants, fold, nextStates, STATES } from '../core/model.mjs';
import { funnel, todayView, silenceList, daysBetween } from '../core/views.mjs';

const T0 = '2026-12-01T09:00:00.000Z';

function capture(appId, company = '字节', title = '后端实习', at = T0) {
  return { type: 'capture', appId, at, data: { company, title } };
}

function move(appId, to, at = T0) {
  return { type: 'transition', appId, to, at };
}

test('capture 建一条 inbox', () => {
  const apps = fold([capture('a1')]);
  assert.equal(apps.length, 1);
  assert.equal(apps[0].status, 'inbox');
  assert.equal(apps[0].appliedAt, '');
});

test('只有进 applied 才产生投递日期，且不会被后续状态覆盖', () => {
  const apps = fold([
    capture('a1'),
    move('a1', 'shortlisted', '2026-12-02T09:00:00.000Z'),
    move('a1', 'applied', '2026-12-03T09:00:00.000Z'),
    move('a1', 'interviewing', '2026-12-10T09:00:00.000Z'),
  ]);
  assert.equal(apps[0].status, 'interview_1');
  assert.equal(apps[0].appliedAt, '2026-12-03T09:00:00.000Z');
  assert.equal(apps[0].rounds, 1);
});

test('旧的 interviewing 事件映射为一面，旧状态名仍可用于迁移', () => {
	const apps = fold([
		capture('legacy'),
		move('legacy', 'applied', '2026-12-02T09:00:00.000Z'),
		move('legacy', 'interviewing', '2026-12-03T09:00:00.000Z'),
	]);
	assert.equal(apps[0].status, 'interview_1');
	assert.equal(apps[0].rounds, 1);
	assert.equal(canTransition('interviewing', 'interview_2'), true);
});

test('招聘流程可以跳过不适用阶段并继续到 Offer', () => {
	const apps = fold([
		capture('skip'),
		move('skip', 'applied', '2026-12-02T09:00:00.000Z'),
		move('skip', 'interview_2', '2026-12-03T09:00:00.000Z'),
		move('skip', 'offer', '2026-12-04T09:00:00.000Z'),
	]);
	assert.equal(apps[0].status, 'offer');
	assert.equal(apps[0].rounds, 1);
	assert.equal(checkInvariants(apps).length, 0);
});

test('想投状态永远没有投递日期 —— 这就是旧版假投递的根', () => {
  const apps = fold([capture('a1'), move('a1', 'shortlisted')]);
  assert.equal(apps[0].status, 'shortlisted');
  assert.equal(apps[0].appliedAt, '');
  assert.deepEqual(checkInvariants(apps), []);
});

test('已沟通阶段与正式投递分开记录，推进后才生成投递日期', () => {
	const apps=fold([capture('contacted'),move('contacted','contacted','2026-12-02T09:00:00.000Z'),move('contacted','applied','2026-12-03T09:00:00.000Z')]);
	assert.equal(apps[0].status,'applied');
	assert.equal(apps[0].appliedAt,'2026-12-03T09:00:00.000Z');
	assert.equal(canTransition('inbox','contacted'),true);
	assert.equal(canTransition('contacted','applied'),true);
	assert.deepEqual(checkInvariants(apps),[]);
});

test('非法迁移被忽略，不写坏状态', () => {
  const apps = fold([capture('a1'), move('a1', 'offer')]);
  assert.equal(apps[0].status, 'inbox');
});

test('重复 capture 不覆盖已有历史', () => {
  const apps = fold([capture('a1'), move('a1', 'applied'), capture('a1')]);
  assert.equal(apps.length, 1);
  assert.equal(apps[0].status, 'applied');
});

test('指向不存在投递的事件被忽略，不炸', () => {
  const apps = fold([move('ghost', 'applied'), capture('a1')]);
  assert.equal(apps.length, 1);
});

test('缺公司或岗位的 capture 被丢弃', () => {
  const apps = fold([{ type: 'capture', appId: 'x', at: T0, data: { company: '', title: '后端' } }]);
  assert.equal(apps.length, 0);
});

test('状态机完整：归档只能通过记录的原阶段恢复', () => {
  for (const status of STATES) {
    if (status === 'archived') {
      assert.equal(nextStates(status).length, 0);
      continue;
    }
    assert.ok(nextStates(status).length > 0, `${status} 没有出口`);
  }
	assert.deepEqual(nextStates('archived', 'offer'), ['offer']);
	assert.equal(canTransition('archived', 'offer', 'offer'), true);
	assert.equal(canTransition('archived', 'applied', 'offer'), false);
});

test('归档后可恢复到原阶段，投递时间与面试轮数不变', () => {
	const apps = fold([
		capture('restore'),
		move('restore', 'applied', '2026-12-02T09:00:00.000Z'),
		move('restore', 'interview_2', '2026-12-03T09:00:00.000Z'),
		move('restore', 'offer', '2026-12-04T09:00:00.000Z'),
		move('restore', 'archived', '2026-12-05T09:00:00.000Z'),
	]);
	assert.equal(apps[0].status, 'archived');
	assert.equal(apps[0].restoreStatus, 'offer');
	const restored = fold([
		capture('restore'),
		move('restore', 'applied', '2026-12-02T09:00:00.000Z'),
		move('restore', 'interview_2', '2026-12-03T09:00:00.000Z'),
		move('restore', 'offer', '2026-12-04T09:00:00.000Z'),
		move('restore', 'archived', '2026-12-05T09:00:00.000Z'),
		move('restore', 'offer', '2026-12-06T09:00:00.000Z'),
	]);
	assert.equal(restored[0].status, 'offer');
	assert.equal(restored[0].restoreStatus, '');
	assert.equal(restored[0].appliedAt, '2026-12-02T09:00:00.000Z');
	assert.equal(restored[0].rounds, 1);
	assert.deepEqual(checkInvariants(restored), []);
});

test('误推进后可撤销或更正，面试统计按更正后的轨迹计算', () => {
	const apps = fold([
		capture('correction'),
		move('correction', 'applied', '2026-12-02T09:00:00.000Z'),
		move('correction', 'ai_interview', '2026-12-03T09:00:00.000Z'),
		{ type: 'stageCorrection', appId: 'correction', to: 'applied', stageVersion: 2, undo: true, at: '2026-12-04T09:00:00.000Z' },
	]);
	assert.equal(canCorrectStage(apps[0], 'applied'), false);
	assert.equal(apps[0].status, 'applied');
	assert.equal(apps[0].rounds, 0);
	assert.equal(apps[0].appliedAt, '2026-12-02T09:00:00.000Z');
});

test('所有迁移目标都是合法状态', () => {
  for (const status of STATES) {
    for (const target of nextStates(status)) {
      assert.ok(STATES.includes(target), `${status} → ${target} 不是合法状态`);
      assert.ok(canTransition(status, target));
    }
  }
});

test('沉默天数按投递日算，不按创建日', () => {
  const apps = fold([
    capture('a1', 'A', 'X', '2026-11-01T09:00:00.000Z'),
    move('a1', 'applied', '2026-11-20T09:00:00.000Z'),
  ]);
  const list = silenceList(apps, { now: '2026-12-01T09:00:00.000Z', silenceDays: 7 });
  assert.equal(list.length, 1);
  assert.equal(list[0].quiet, 11);
});

test('沉默阈值以下不进待办', () => {
  const apps = fold([capture('a1'), move('a1', 'applied', '2026-11-29T09:00:00.000Z')]);
  const list = silenceList(apps, { now: '2026-12-01T09:00:00.000Z', silenceDays: 7 });
  assert.equal(list.length, 0);
});

test('终态不进今天待办', () => {
  const apps = fold([
    capture('a1'),
    move('a1', 'applied', '2026-11-01T09:00:00.000Z'),
    move('a1', 'rejected', '2026-11-02T09:00:00.000Z'),
  ]);
  const view = todayView(apps, { now: '2026-12-01T09:00:00.000Z' });
  assert.equal(view.silence.length, 0);
});

test('漏斗：投递率与简历→面试分开算', () => {
  const apps = fold([
    capture('a1'), move('a1', 'applied'), move('a1', 'interviewing'),
    capture('a2'), move('a2', 'shortlisted'),
    capture('a3'),
  ]);
  const f = funnel(apps);
  assert.equal(f.total, 3);
  assert.equal(f.applied, 1);
  assert.equal(f.interviewed, 1);
  assert.equal(f.interviewRate, 1);
});

test('事件顺序错乱时按 at 排序后仍然正确', () => {
  const apps = fold([
    move('a1', 'applied', '2026-12-03T09:00:00.000Z'),
    capture('a1', '字节', '后端实习', '2026-12-01T09:00:00.000Z'),
  ].sort((a, b) => (a.at < b.at ? -1 : 1)));
  assert.equal(apps[0].status, 'applied');
});

test('天数计算跨月正确', () => {
  assert.equal(daysBetween('2026-11-28T00:00:00.000Z', '2026-12-01T00:00:00.000Z'), 3);
});
