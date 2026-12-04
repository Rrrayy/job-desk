import test from 'node:test';
import assert from 'node:assert/strict';

import { DIRECTIONS, classifyDirection } from '../core/direction.mjs';

/** 来自真实池子的误判样本——添加分类规则之前的 red team 回归集。 */
const GOLDEN = [
  ['27届-安全工程师（渗透测试 & 安全运营方向）', 'security'],
  ['27届-助理Linux内核开发工程师', 'infra'],
  ['27届-助理软件工程师（Linux应用方向）', 'infra'],
  ['数据工程师实习生', 'data'],
  ['国内/海外售前技术工程师', 'sales'],
  ['海外售前技术工程师', 'sales'],
  ['研发质量工程师', 'test'],
  ['党群专员', 'support'],
  ['2027届校招-AI产品市场经理', 'marketing'],
  ['数据产品经理', 'product'],
  ['AI Agent 全栈工程师-音视频方向', 'fullstack'],
  ['多模态大模型算法工程师', 'llm'],
  ['外展实习生（英语）', 'other'],
];

test('真实岗位标题 golden set：以前出现过的误判不能回归', () => {
  for (const [title, expected] of GOLDEN) {
    assert.equal(classifyDirection(title).key, expected, `${title} 应为 ${expected}`);
  }
});

test('分类规则 key 唯一，所有方向都能被查到', () => {
  const keys = DIRECTIONS.map((entry) => entry.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const entry of DIRECTIONS) {
    assert.ok(entry.label);
    assert.ok(entry.pattern instanceof RegExp);
  }
});