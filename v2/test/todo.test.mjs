import test from 'node:test';
import assert from 'node:assert/strict';

import { foldTodos, monthGrid, openTodos, parseTodo, shiftDay, todoDigest, todosOn } from '../core/todo.mjs';

/**
 * 待办是「用户主动记的事」，跟投递推算出来的三类待办是两回事。
 * v1 有独立日历，v2 迁移时丢了；这里的测试保证它不会再悄悄消失。
 */

const ev = (at, type, todoId, data) => ({ at, type, todoId, data });

test('解析：缺标题或日期不合法要给出人话', () => {
  assert.match(parseTodo({ date: '2026-12-06' }).error, /不能为空/);
  assert.match(parseTodo({ title: '改简历', date: '12/06' }).error, /YYYY-MM-DD/);
  assert.match(parseTodo({ title: '一面', date: '2026-12-09', time: '25:00' }).error, /HH:MM/);
});

test('解析：时间可以不填', () => {
  const { todo } = parseTodo({ title: '改简历', date: '2026-12-06' });
  assert.equal(todo.time, '');
});

test('折叠：todo 事件变成待办，done 与 drop 都能生效', () => {
  const todos = foldTodos([
    ev('2026-12-04T10:00:00Z', 'todo', 't1', { title: '改简历', date: '2026-12-06' }),
    ev('2026-12-04T10:00:01Z', 'todo', 't2', { title: '一面', date: '2026-12-09', time: '14:00' }),
    ev('2026-12-04T11:00:00Z', 'todoDone', 't1'),
    ev('2026-12-04T11:00:01Z', 'todoDrop', 't2'),
  ]);
  assert.equal(todos.length, 2);
  assert.ok(todos.find((t) => t.id === 't1').doneAt);
  assert.ok(todos.find((t) => t.id === 't2').droppedAt);
  assert.equal(openTodos(todos).length, 0, '完成和删掉的都不该算未完成');
});

test('折叠：坏数据跳过，不写坏表', () => {
  const todos = foldTodos([
    ev('2026-12-04T10:00:00Z', 'todo', 'bad', { title: '', date: '2026-12-06' }),
    ev('2026-12-04T10:00:01Z', 'todo', 'ok', { title: '好的', date: '2026-12-06' }),
  ]);
  assert.equal(todos.length, 1);
  assert.equal(todos[0].id, 'ok');
});

test('编辑：只改传进来的字段', () => {
  const todos = foldTodos([
    ev('2026-12-04T10:00:00Z', 'todo', 't1', { title: '一面', date: '2026-12-09', time: '14:00' }),
    ev('2026-12-04T12:00:00Z', 'todoEdit', 't1', { date: '2026-12-10' }),
  ]);
  assert.equal(todos[0].date, '2026-12-10');
  assert.equal(todos[0].time, '14:00', '没传的字段保留原值');
});

test('同一时间点：事项要能互相看见（日历按天取）', () => {
  const todos = foldTodos([
    ev('2026-12-04T10:00:00Z', 'todo', 't1', { title: '一面', date: '2026-12-09', time: '14:00' }),
    ev('2026-12-04T10:00:01Z', 'todo', 't2', { title: '二面', date: '2026-12-09', time: '09:00' }),
  ]);
  const day = todosOn(todos, '2026-12-09');
  assert.deepEqual(day.map((t) => t.time), ['09:00', '14:00'], '按时间排序');
});

test('摘要：逾期 / 今天 / 未来七天分开', () => {
  const todos = foldTodos([
    ev('2026-12-04T10:00:00Z', 'todo', 'a', { title: '逾期', date: '2026-12-01' }),
    ev('2026-12-04T10:00:00Z', 'todo', 'b', { title: '今天', date: '2026-12-04' }),
    ev('2026-12-04T10:00:00Z', 'todo', 'c', { title: '后天', date: '2026-12-06' }),
    ev('2026-12-04T10:00:00Z', 'todo', 'd', { title: '下个月', date: '2027-01-20' }),
  ]);
  const digest = todoDigest(todos, '2026-12-04');
  assert.deepEqual(digest.overdue.map((t) => t.title), ['逾期']);
  assert.deepEqual(digest.today.map((t) => t.title), ['今天']);
  assert.deepEqual(digest.upcoming.map((t) => t.title), ['后天'], '只算未来 7 天');
});

test('日期加减：跨月跨年都要对', () => {
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2026-01-01', -1), '2025-12-31');
  assert.equal(shiftDay('2028-02-28', 1), '2028-02-29', '闰年');
});

test('月视图：42 格、周一起、本月天数正确', () => {
  const grid = monthGrid(2026, 12);
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((cell) => cell.inMonth).length, 31);
  // 2026-12-01 是周二，所以第一格应该是周一 11-30
  assert.equal(grid[0].date, '2026-11-30');
  assert.equal(grid[0].weekday, 0, '第一列是周一');
});

test('月视图：2 月也要凑满 42 格并可跨年', () => {
  const grid = monthGrid(2027, 2);
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((cell) => cell.inMonth).length, 28);
});