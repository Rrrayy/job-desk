import test from 'node:test';
import assert from 'node:assert/strict';

import { checkInvariants, fold, foldDetailed } from '../core/model.mjs';
import { foldTodos } from '../core/todo.mjs';

/**
 * 数据兼容契约。
 *
 * 用户的问题是「以后版本迭代会不会影响我存的数据」。答案是：
 * **数据文件本身不会被升级动**（重打包只替换代码），真正会变的是「新代码怎么读老事件」。
 *
 * 所以这里把读老数据的语义钉死。任何重构只要破坏下面任何一条，CI 就会红 ——
 * 而不是等用户在某个早上发现投递全没了。
 */

/** 一份「老版本写的」事件流：字段少、类型旧、还混着一条将来才会有的类型。 */
const LEGACY = [
  { at: '2026-01-01T09:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲公司', title: '后端开发' } },
  { at: '2026-01-02T09:00:00.000Z', type: 'transition', appId: 'a1', to: 'applied' },
  { at: '2026-01-03T09:00:00.000Z', type: 'note', appId: 'a1', data: { text: 'HR 说下周回复' } },
  { at: '2026-01-04T09:00:00.000Z', type: 'schedule', appId: 'a1', data: { at: '2026-01-10' } },
  { at: '2026-01-05T09:00:00.000Z', type: 'capture', appId: 'a2', data: { company: '乙公司', title: '算法' } },
];

test('老事件流照旧能折叠出正确的投递状态', () => {
  const apps = fold(LEGACY);
  assert.equal(apps.length, 2);

  const first = apps.find((app) => app.id === 'a1');
  assert.equal(first.company, '甲公司');
  assert.equal(first.status, 'applied', 'transition 要依然生效');
  assert.equal(first.appliedAt, '2026-01-02T09:00:00.000Z');
  assert.equal(first.due, '2026-01-10', 'schedule 要依然生效');
  assert.equal(first.notes.length, 1);
  assert.equal(first.notes[0].text, 'HR 说下周回复');

  // 不变量在「读老数据」时同样成立
  assert.deepEqual(checkInvariants(apps), []);
});

test('将来新增的事件类型：不影响老数据（但它的效果也不会生效）', () => {
  const withFutureType = [
    ...LEGACY,
    { at: '2026-02-01T09:00:00.000Z', type: 'offerLetter', appId: 'a1', data: { salary: '30K' } },
  ];
  const apps = fold(withFutureType);
  assert.equal(apps.length, 2, '认不出的类型不能把已有投递弄没');
  assert.equal(apps.find((app) => app.id === 'a1').status, 'applied');
});

test('给事件加字段是安全的（老代码读新数据也不炸）', () => {
  const extra = [{ ...LEGACY[0], brandNewField: 42, data: { ...LEGACY[0].data, extra: 'x' } }];
  assert.equal(fold(extra).length, 1);
});

test('capture 缺字段不会静默消失：foldDetailed 要报出来', () => {
  const broken = [
    { at: '2026-01-01T00:00:00.000Z', type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } },
    // 典型的不兼容场景：字段改名（company → employer）
    { at: '2026-01-02T00:00:00.000Z', type: 'capture', appId: 'a2', data: { employer: '乙', position: '前端' } },
  ];

  const { apps, skipped } = foldDetailed(broken);
  assert.equal(apps.length, 1);
  assert.equal(skipped.length, 1, '被跳过的必须报告，不能一声不响');
  assert.match(skipped[0].reason, /缺少公司或岗位名/);
});

test('待办：老事件流（含未知类型）依然能读', () => {
  const events = [
    { at: '2026-01-01T00:00:00.000Z', type: 'todo', todoId: 't1', data: { title: '改简历', date: '2026-01-05', time: '', note: '' } },
    { at: '2026-01-02T00:00:00.000Z', type: 'todoSnooze', todoId: 't1', data: {} },
    { at: '2026-01-03T00:00:00.000Z', type: 'todoDone', todoId: 't1' },
  ];
  const todos = foldTodos(events);
  assert.equal(todos.length, 1);
  assert.equal(todos[0].title, '改简历');
  assert.ok(todos[0].doneAt, 'todoDone 要依然生效');
});