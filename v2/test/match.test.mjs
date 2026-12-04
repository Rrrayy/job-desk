import test from 'node:test';
import assert from 'node:assert/strict';

import { containsTerm, extractRequirements, matchJd, describeMatch } from '../core/match.mjs';
import { profileToText, isTemplate, PROFILE_TEMPLATE } from '../core/profile.mjs';

test('边界：go 不能命中 google，c 不能命中 c++', () => {
  assert.equal(containsTerm('we use google cloud', 'golang'), false);
  assert.equal(containsTerm('familiar with golang', 'golang'), true);
  assert.equal(containsTerm('熟悉 C++ 与 STL', 'c 语言'), false);
});

test('中文别名按包含判定', () => {
  assert.equal(containsTerm('要求熟悉多线程编程', '多线程'), true);
  assert.equal(containsTerm('要求熟悉多线程编程', '内存管理'), false);
});

test('从 JD 里抽要求，并识别硬要求', () => {
  const jd = [
    '岗位职责：',
    '1. 负责服务端模块开发，使用 C++ 与 Linux 环境',
    '任职要求：',
    '1. 熟悉 epoll、TCP/IP 网络编程',
    '2. 熟悉 Redis、MySQL',
    '3. 了解 Kubernetes 者优先',
  ].join('\n');

  const req = extractRequirements(jd);
  const keys = req.map((item) => item.key);
  assert.ok(keys.includes('C++'));
  assert.ok(keys.includes('网络编程'));
  assert.ok(keys.includes('缓存'));
  assert.ok(keys.includes('数据库'));
  assert.ok(keys.includes('容器'));

  const musts = req.filter((item) => item.must).map((item) => item.key);
  assert.ok(musts.includes('网络编程'), '「熟悉 epoll」这一行应标为硬要求');
});

test('没有换行的整段 JD 也能扫出来', () => {
  const jd = '要求熟悉C++、Linux、Redis和Docker，有分布式经验优先';
  const keys = extractRequirements(jd).map((item) => item.key);
  assert.ok(keys.includes('C++'));
  assert.ok(keys.includes('容器'));
});

test('匹配：技能表与项目栈都算覆盖', () => {
  const profile = {
    skills: ['C++17', 'Linux'],
    projects: [{ name: 'RPC 框架', stack: ['epoll', 'Protobuf'], bullets: [] }],
  };
  const result = matchJd('要求熟悉 C++、Linux、epoll、Redis', profile);
  assert.deepEqual(result.covered.sort(), ['C++', 'Linux', '网络编程'].sort());
  assert.deepEqual(result.missing, ['缓存']);
  assert.equal(result.ratio, 0.75);
});

test('画像里没有的技术不会被算成覆盖', () => {
  const result = matchJd('要求熟悉 Kubernetes', { skills: ['C++'] });
  assert.deepEqual(result.covered, []);
  assert.deepEqual(result.missing, ['容器']);
});

test('模板画像不许产生「已覆盖」——占位符里列举的技术词不是你会的', () => {
  const template = {
    skills: ['【技能，一条一项：C++17 / epoll / RPC / PostgreSQL …】'],
    projects: [{ name: '【项目名】', stack: ['【这个项目真正用到的技术】'], bullets: [] }],
  };
  const result = matchJd('要求熟悉 C++、epoll、RPC', template);
  assert.deepEqual(result.covered, [], '模板不该命中任何技术词');
  assert.equal(result.ratio, 0);
});

test('模板占位符之外的正常内容仍然算数', () => {
  const mixed = { skills: ['【填这里】', 'C++17', 'epoll'] };
  const result = matchJd('要求熟悉 C++、epoll', mixed);
  assert.deepEqual(result.covered.sort(), ['C++', '网络编程'].sort());
});
  test('空 JD 不产生假结论', () => {
  const result = matchJd('我们是一家有梦想的公司', { skills: ['C++'] });
  assert.equal(result.required.length, 0);
  assert.match(describeMatch(result), /没有识别到明确技术词/);
});

test('模板画像能被识别出来，不会被当成真数据', () => {
  assert.equal(isTemplate(PROFILE_TEMPLATE), true);
  assert.equal(isTemplate({ skills: ['C++'] }), false);
});

test('画像转文本保留项目与技术栈', () => {
  const text = profileToText({
    headline: 'C++ 后端',
    skills: ['C++'],
    projects: [{ name: 'A', stack: ['epoll'], bullets: ['做了 B'] }],
    constraints: { graduationYear: 2028 },
  });
  assert.match(text, /C\+\+ 后端/);
  assert.match(text, /A（epoll）/);
  assert.match(text, /2028 届/);
});
