import test from 'node:test';
import assert from 'node:assert/strict';

import { DIRECTIONS, classifyDirection, countDirections, directionLabel } from '../core/direction.mjs';

/**
 * 方向分类是给人「筛掉一半岗位」用的，顺序就是知识：
 * 「数据产品经理」是产品，不是数据开发；「AI Agent 全栈工程师」落点在全栈。
 */

test('技术方向要分得开', () => {
  const cases = [
    ['后端开发工程师（实习）', 'backend'],
    ['27届-java应用开发工程师', 'backend'],
    ['C++开发工程师', 'backend'],
    ['服务端开发', 'backend'],
    ['前端开发工程师', 'frontend'],
    ['iOS 开发工程师', 'client'],
    ['Android 开发', 'client'],
    ['【2027校招】中间件研发工程师', 'infra'],
    ['数据分析实习生', 'data'],
    ['数据开发工程师', 'data'],
    ['测试开发工程师', 'test'],
    ['运维工程师（北京）-2027校招', 'sre'],
    ['安全工程师', 'security'],
    ['嵌入式软件工程师', 'embedded'],
  ];
  for (const [title, expected] of cases) {
    assert.equal(classifyDirection(title).key, expected, `${title} 应为 ${expected}`);
  }
});

test('复合标题按优先级归类，不是拼关键词', () => {
  assert.equal(classifyDirection('数据产品经理').key, 'product', '产品经理优先于数据');
  assert.equal(classifyDirection('AI Agent 全栈工程师-音视频方向').key, 'fullstack', '全栈优先于大模型');
  assert.equal(classifyDirection('大模型推理/训练优化工程师').key, 'llm');
  assert.equal(classifyDirection('【快Star】多模态大模型算法工程师').key, 'llm', '带大模型的算法岗归大模型');
  assert.equal(classifyDirection('【27届】算法工程师（机器人运动控制）').key, 'algorithm');
});

test('非技术岗也要有位置', () => {
  const cases = [
    ['市场专员', 'marketing'],
    ['27届校招-销售代表(浙闽区)', 'sales'],
    ['【留用实习】海外用户增长运营', 'operation'],
    ['杭州-主讲老师', 'content'],
    ['HR-招聘类', 'support'],
    ['【留用实习】交互设计师', 'design'],
    ['2027届校招-软件交付经理', 'delivery'],
    ['27届校招-助理采购工程师', 'supply'],
    ['【长沙27届校招】储备干部', 'trainee'],
  ];
  for (const [title, expected] of cases) {
    assert.equal(classifyDirection(title).key, expected, `${title} 应为 ${expected}`);
  }
});

test('标题判不出才看 JD，且只看开头', () => {
  assert.equal(classifyDirection('技术岗（编号 A1）', '岗位职责：负责服务端接口开发').key, 'backend');
  // JD 末尾的「其他职责」不该把标题判出的结果改掉
  assert.equal(classifyDirection('市场专员', '任职要求：了解后端开发').key, 'marketing');
});

test('什么都判不出来就是 other，不硬塞', () => {
  assert.equal(classifyDirection('外展实习生（英语）').key, 'other');
  assert.equal(classifyDirection('').key, 'other');
  assert.equal(classifyDirection(undefined).key, 'other');
});

test('规则表本身要合法：key 唯一、label 非空', () => {
  const keys = DIRECTIONS.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length, 'key 不能重复');
  for (const item of DIRECTIONS) {
    assert.ok(item.label?.trim(), `${item.key} 缺 label`);
    assert.ok(item.pattern instanceof RegExp, `${item.key} 的 pattern 必须是 RegExp`);
  }
});

test('英文关键词不分大小写（真实标题里 java 是小写）', () => {
  assert.equal(classifyDirection('27届-java应用开发工程师').key, 'backend');
  assert.equal(classifyDirection('QA Engineer').key, 'test');
});

test('directionLabel 与 countDirections', () => {
  assert.equal(directionLabel('backend'), '后端');
  assert.equal(directionLabel('other'), '其他');
  assert.equal(directionLabel('不存在的'), '不存在的', '未知 key 原样返回，方便排查');

  const rows = countDirections([
    { direction: 'backend' },
    { direction: 'backend' },
    { direction: 'other' },
    { direction: undefined },
  ]);
  assert.deepEqual(rows[0], { key: 'backend', label: '后端', count: 2 });
  assert.equal(rows.find((row) => row.key === 'other').count, 2, '没方向的算 other');
});