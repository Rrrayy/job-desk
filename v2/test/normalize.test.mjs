import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeCity, normalizeSalary, monthlyPay, describePay } from '../core/normalize.mjs';

/* ------------------------------ 城市 ------------------------------ */

test('城市：直辖市带不带「市」是同一个地方', () => {
  assert.deepEqual(normalizeCity('北京').cities, ['北京']);
  assert.deepEqual(normalizeCity('北京市').cities, ['北京']);
  assert.deepEqual(normalizeCity('上海市').cities, ['上海']);
});

test('城市：多城市写法要拆开（真实数据里有 49 种）', () => {
  assert.deepEqual(normalizeCity('北京市，上海市').cities, ['北京', '上海']);
  assert.deepEqual(normalizeCity('深圳/北京').cities, ['深圳', '北京']);
  assert.deepEqual(normalizeCity('杭州、深圳、北京').cities, ['杭州', '深圳', '北京']);
  assert.deepEqual(normalizeCity('北京|上海').cities, ['北京', '上海']);
});

test('城市：省级要单独归类，不能混进城市', () => {
  const result = normalizeCity('广东');
  assert.deepEqual(result.cities, []);
  assert.deepEqual(result.provinces, ['广东']);
});

test('城市：直辖市同时算省与市', () => {
  const result = normalizeCity('北京');
  assert.deepEqual(result.cities, ['北京']);
  assert.deepEqual(result.provinces, ['北京']);
});

test('城市：带区县的写法只留城市', () => {
  assert.deepEqual(normalizeCity('北京-朝阳').cities, ['北京']);
  assert.deepEqual(normalizeCity('深圳市南山区').cities, ['深圳'], '区县要截掉，但城市要留下');
  assert.deepEqual(normalizeCity('苏州市工业园区').cities, ['苏州']);
});

test('城市：空值与纯空白不产生内容', () => {
  assert.deepEqual(normalizeCity('').cities, []);
  assert.deepEqual(normalizeCity(undefined).cities, []);
  assert.deepEqual(normalizeCity('   ').cities, []);
});

test('城市：同一城市重复出现要去重', () => {
  assert.deepEqual(normalizeCity('北京/北京').cities, ['北京']);
});

/* ------------------------------ 薪资 ------------------------------ */

test('薪资：K/月', () => {
  const pay = normalizeSalary('18-26K/月');
  assert.equal(pay.min, 18000);
  assert.equal(pay.max, 26000);
  assert.equal(pay.unit, 'month');
  assert.equal(pay.months, 12);
});

test('薪资：·14薪 要记下来', () => {
  const pay = normalizeSalary('18-26K/月·14薪');
  assert.equal(pay.months, 14);
  assert.equal(pay.max, 26000);
});

test('薪资：日薪', () => {
  const pay = normalizeSalary('250-400/天');
  assert.equal(pay.unit, 'day');
  assert.equal(pay.min, 250);
  assert.equal(pay.max, 400);
});

test('薪资：万', () => {
  const pay = normalizeSalary('1-1.5万');
  assert.equal(pay.min, 10000);
  assert.equal(pay.max, 15000);
});

test('薪资：元', () => {
  const pay = normalizeSalary('4000-5000元');
  assert.equal(pay.min, 4000);
  assert.equal(pay.max, 5000);
});

test('薪资：裸数字按 K 处理（招聘站默认口径）', () => {
  const pay = normalizeSalary('20-30K');
  assert.equal(pay.min, 20000);
  assert.equal(pay.max, 30000);
});

test('薪资：认不出来就返回 null，绝不猜', () => {
  assert.equal(normalizeSalary('面议'), null);
  assert.equal(normalizeSalary('薪资面谈'), null);
  assert.equal(normalizeSalary(''), null);
  assert.equal(normalizeSalary('1'), null, '单个太小且无单位的数字不该硬猜');
});

test('薪资：min > max 视为脏数据，返回 null', () => {
  assert.equal(normalizeSalary('30-20K/月'), null);
});

test('薪资：折算月薪用于排序', () => {
  assert.equal(monthlyPay(normalizeSalary('18-26K/月')), 22000);
  assert.equal(monthlyPay(normalizeSalary('250-400/天')), Math.round(325 * 22));
  assert.equal(monthlyPay(null), null);
});

test('薪资：describePay 给人看的一行，解析不出回原文', () => {
  assert.equal(describePay('18-26K/月·14薪'), '18-26K/月·14薪');
  assert.equal(describePay('面议'), '面议');
});

/* ------------------------------ 真实数据回归 ------------------------------ */

test('真实样本：我们池子里出现过的写法都要能吃', () => {
  const samples = [
    ['18-26K/月', 'month'],
    ['1-1.5万', 'month'],
    ['250-400/天', 'day'],
    ['1.8-3万·14薪', 'month'],
    ['5000-7000元', 'month'],
    ['200-400元/天', 'day'],
  ];
  for (const [raw, unit] of samples) {
    const pay = normalizeSalary(raw);
    assert.ok(pay, `${raw} 应该能解析`);
    assert.equal(pay.unit, unit, `${raw} 单位应为 ${unit}`);
  }
});