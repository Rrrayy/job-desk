import test from 'node:test';
import assert from 'node:assert/strict';

import { buildResume, checkAts, formatAts } from '../core/resume.mjs';

const profile = {
  name: '张三',
  headline: 'C++ 后端',
  skills: ['C++17', 'Linux', 'epoll', 'Redis'],
  projects: [
    {
      name: 'RPC 框架',
      stack: ['C++', 'muduo'],
      bullets: ['实现连接池与异步回调', '处理 TCP 粘包，双节点压测 16623 QPS'],
    },
  ],
};

const goodJd = '任职要求：熟悉 C++17、Linux、epoll 与 Redis；有 RPC 经验优先。';

function checkOf(report, name) {
  return report.checks.find((item) => item.name === name);
}

test('结构完整的简历：关键项要全过', () => {
  const report = checkAts(buildResume({ profile, jd: goodJd }), { jd: goodJd });
  assert.equal(checkOf(report, '姓名与方向').ok, true);
  assert.equal(checkOf(report, '技能段非空').ok, true);
  assert.equal(checkOf(report, '至少一个项目有内容').ok, true);
  assert.equal(checkOf(report, 'JD 关键词覆盖').ok, true);
  assert.equal(checkOf(report, '没有占位符残留').ok, true);
});

test('缺联系方式必须报出来 —— 投出去也没人能找到你', () => {
  const report = checkAts(buildResume({ profile, jd: goodJd }), { jd: goodJd });
  assert.equal(checkOf(report, '联系方式').ok, false);
  assert.match(checkOf(report, '联系方式').detail, /缺邮箱/);
});

test('加了邮箱就通过', () => {
  const withContact = { ...profile, headline: 'C++ 后端 · zhang@example.com' };
  const report = checkAts(buildResume({ profile: withContact, jd: goodJd }), { jd: goodJd });
  assert.equal(checkOf(report, '联系方式').ok, true);
});

test('JD 关键词覆盖：缺词要列出来', () => {
  const jd = '要求熟悉 C++、Linux、epoll、Redis、Kafka';
  const report = checkAts(buildResume({ profile, jd }), { jd });
  const coverage = checkOf(report, 'JD 关键词覆盖');
  assert.match(coverage.detail, /缺/);
  assert.match(coverage.detail, /消息队列|Kafka/);
});

test('没有 JD 时跳过关键词这一项，而不是判失败', () => {
  const report = checkAts(buildResume({ profile, jd: '' }), { jd: '' });
  const coverage = checkOf(report, 'JD 关键词覆盖');
  assert.equal(coverage.ok, true);
  assert.match(coverage.detail, /跳过/);
});

test('JD 里没有技术词时也要说清是「跳过」不是「缺 JD」', () => {
  const report = checkAts(buildResume({ profile, jd: '我们是一家有梦想的公司' }), { jd: '我们是一家有梦想的公司' });
  assert.match(checkOf(report, 'JD 关键词覆盖').detail, /没有识别到技术词/);
});

test('单条证据超过 60 字要提示（HR 会跳读）', () => {
  const long = {
    ...profile,
    projects: [{ name: 'P', stack: [], bullets: ['这是一条特别特别长的项目描述'.repeat(8)] }],
  };
  const report = checkAts(buildResume({ profile: long, jd: goodJd }), { jd: goodJd });
  assert.equal(checkOf(report, '单条证据 ≤ 60 字').ok, false);
});

test('占位符残留必须报错：模板痕迹不能出现在投出去的简历上', () => {
  const templated = { name: '【姓名】', headline: '【方向】', skills: ['【技能】'], projects: [] };
  const report = checkAts(buildResume({ profile: templated, jd: goodJd }), { jd: goodJd });
  assert.equal(checkOf(report, '没有占位符残留').ok, false);
});

test('分数 = 通过项 / 总项，且 formatAts 能渲染成人话', () => {
  const report = checkAts(buildResume({ profile, jd: goodJd }), { jd: goodJd });
  const passed = report.checks.filter((item) => item.ok).length;
  assert.equal(report.score, Math.round((passed / report.checks.length) * 100));
  const text = formatAts(report);
  assert.match(text, /ATS 检查：\d+ 分/);
  assert.match(text, /✔|✖/);
});