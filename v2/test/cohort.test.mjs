import test from 'node:test';
import assert from 'node:assert/strict';

import { cohortYear } from '../sources/common.mjs';

/**
 * 届别抽取是这个项目里最容易漏的一处：
 * 它不参与「这条岗位好不好」的判断，只决定「它跟你有不有关系」——
 * 抽错了，池子里就会堆着几百条你根本投不了的岗位（实测 647 条）。
 */

test('20XX 届', () => {
  assert.equal(cohortYear('2027届校招-后端'), 2027);
  assert.equal(cohortYear('2028届 软件工程师'), 2028);
});

test('短写 XX 届', () => {
  assert.equal(cohortYear('【27届】后端开发'), 2027);
  assert.equal(cohortYear('27届java后端'), 2027);
  assert.equal(cohortYear('后端开发工程师(27届)'), 2027);
});

test('20XX 校招 / 秋招 / 春招 —— 原来只认「届」，漏了这一整类', () => {
  assert.equal(cohortYear('-2027校招'), 2027, '真实标题：后端开发工程师（广州）-2027校招');
  assert.equal(cohortYear('2027校招-AI软件开发工程师'), 2027);
  assert.equal(cohortYear('2028 秋季校园招聘'), 2028);
  assert.equal(cohortYear('2028春招-后端'), 2028);
});

test('方块/圆括号里的年份', () => {
  assert.equal(cohortYear('【2027】AI应用开发工程师'), 2027);
  assert.equal(cohortYear('[2028] 后端'), 2028);
});

test('短写校招', () => {
  assert.equal(cohortYear('28届实习-C++'), 2028);
});

test('没有届别就返回 null —— 不猜', () => {
  assert.equal(cohortYear('后端开发工程师'), null);
  assert.equal(cohortYear('C++ 软件开发'), null);
  assert.equal(cohortYear(''), null);
  assert.equal(cohortYear(undefined), null);
});

test('别被无关数字骗到：年份要跟「届/校招/秋招/春招/实习」或方括号一起出现', () => {
  assert.equal(cohortYear('后端开发 2024 天'), null);
  assert.equal(cohortYear('薪资 2027 元'), null);
  assert.equal(cohortYear('J14861'), null);
});

test('不把 4 位年份里的后两位再当短届别', () => {
  // 「2027届」里也有「27届」，不能返回 2027 之后再被短写规则覆盖成 2027（相同）或误读
  assert.equal(cohortYear('2027届'), 2027);
  assert.equal(cohortYear('2028校招'), 2028);
});