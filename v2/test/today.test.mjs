import test from 'node:test';
import assert from 'node:assert/strict';

import { todayView } from '../core/views.mjs';

/**
 * 「今天」这一页只回答一件事：今天该动哪几家。
 *
 * 它最容易出的问题不是算错，而是**空着的时候说不清为什么空**——
 * 用户刚记完一条投递，看到「今天没有待办」会以为页面坏了。
 */

const NOW = '2026-12-04T12:00:00.000Z';
const day = (offset) => new Date(Date.parse(NOW) - offset * 86400000).toISOString();

test('刚投出去的不会立刻变成待办（还没到沉默阈值）', () => {
  const view = todayView([{ id: 'a', company: '甲', title: '后端', status: 'applied', appliedAt: day(1), lastEventAt: day(1) }], { now: NOW });
  assert.equal(view.silence.length, 0);
  assert.equal(view.due.length + view.follow.length, 0);
});

test('投出去满 7 天进「投出没动静」', () => {
  const view = todayView(
    [
      { id: 'a', company: '甲', title: '后端', status: 'applied', appliedAt: day(8), lastEventAt: day(8) },
      { id: 'b', company: '乙', title: '前端', status: 'applied', appliedAt: day(3), lastEventAt: day(3) },
    ],
    { now: NOW },
  );
  assert.equal(view.silence.length, 1);
  assert.equal(view.silence[0].company, '甲');
  assert.equal(view.silence[0].quiet, 8);
});

test('设了时间点且在 3 天内 → 进「快到点」', () => {
  const view = todayView(
    [
      { id: 'a', company: '甲', status: 'applied', due: '2026-12-06', appliedAt: day(2), lastEventAt: day(2) },
      { id: 'b', company: '乙', status: 'applied', due: '2026-12-20', appliedAt: day(2), lastEventAt: day(2) },
    ],
    { now: NOW },
  );
  assert.equal(view.due.length, 1);
  assert.equal(view.due[0].company, '甲');
});

test('招聘流程中的任一面试阶段都进入跟进提醒', () => {
  const view = todayView([
    { id: 'a', company: '甲', status: 'interview_1', appliedAt: day(20), lastEventAt: day(9) },
    { id: 'b', company: '乙', status: 'hr_interview', appliedAt: day(20), lastEventAt: day(8) },
  ], { now: NOW });
  assert.equal(view.follow.length, 2);
  assert.equal(view.follow[0].quiet, 9);
});

test('笔试阶段不会显示“投递后暂无进展”提醒', () => {
	const view = todayView([{ id: 'exam', status: 'screening', appliedAt: day(10), lastEventAt: day(10) }], { now: NOW });
	assert.equal(view.silence.length, 0);
});

test('笔试状态不进入首页空状态的已投等待列表口径', () => {
	const view = todayView([{ id: 'exam', status: 'screening', appliedAt: day(10), lastEventAt: day(10) }], { now: NOW });
	assert.equal(view.silence.some((app) => app.status !== 'applied'), false);
});

test('已投静默天数与看板最后活动使用同一时间基准', () => {
	const view = todayView([{ id: 'replied', status: 'applied', appliedAt: day(20), lastEventAt: day(2) }], { now: NOW });
	assert.equal(view.silence.length, 0, '最近有状态或跟进活动时重新计算静默天数');
});

test('已结束的投递不产生任何待办', () => {
  const view = todayView(
    [
      { id: 'a', status: 'rejected', appliedAt: day(30), lastEventAt: day(20) },
      { id: 'b', status: 'withdrawn', appliedAt: day(30), lastEventAt: day(20) },
      { id: 'c', status: 'archived', appliedAt: day(30), lastEventAt: day(20) },
    ],
    { now: NOW },
  );
  assert.equal(view.due.length + view.follow.length + view.silence.length, 0);
});

test('三类同时存在时各自归类，不重复计数', () => {
  const view = todayView(
    [
      { id: 'a', status: 'applied', due: '2026-12-05', appliedAt: day(2), lastEventAt: day(2) },
      { id: 'b', status: 'interview_1', appliedAt: day(20), lastEventAt: day(10) },
      { id: 'c', status: 'applied', appliedAt: day(15), lastEventAt: day(15) },
    ],
    { now: NOW },
  );
  assert.equal(view.due.length, 1);
  assert.equal(view.follow.length, 1);
  assert.equal(view.silence.length, 1);
});

test('每条待办都自带话术草稿（网页与 CLI 共用，不各拼一遍）', () => {
  const view = todayView([{ id: 'a', company: '甲', title: '后端', status: 'applied', appliedAt: day(9), lastEventAt: day(9) }], { now: NOW });
  const script = view.silence[0].script;
  assert.ok(script.includes('贵司「后端」'), '要说清是哪家的哪个岗位');
  assert.ok(script.includes(day(9).slice(0, 10)), '要带上投递日期，对方好查');
  assert.ok(script.includes('名额已满'), '要给对方一个不回复也体面的出口');
});
