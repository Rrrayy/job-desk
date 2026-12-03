import test from 'node:test';
import assert from 'node:assert/strict';

import { bulletHits, rankBullets, orderSkills, buildResume, toMarkdown, toHtml } from '../core/resume.mjs';

const profile = {
  name: '张三',
  headline: 'C++ 后端',
  skills: ['Python', 'C++', 'Redis', 'Kubernetes'],
  projects: [
    {
      name: 'RPC 框架',
      stack: ['C++', 'muduo'],
      bullets: [
        '实现连接池与异步回调',
        '用 Redis 做了结果缓存',
        '写了压测脚本',
      ],
    },
    {
      name: '诊断工具',
      stack: ['Python'],
      bullets: ['用 PostgreSQL 存证据链'],
    },
  ],
};

const jd = '任职要求：熟悉 C++ 与 Redis；了解 Kubernetes；有分布式经验优先。';

test('命中：只说 bullet 与 JD 共同出现的词', () => {
  assert.deepEqual(bulletHits('用 Redis 做了结果缓存', jd), ['缓存']);
  assert.deepEqual(bulletHits('写了压测脚本', jd), []);
});

test('没有 JD 时保持原顺序，不做筛选', () => {
  const ranked = rankBullets(profile, '');
  assert.equal(ranked.length, 4);
  assert.equal(ranked[0].bullet, '实现连接池与异步回调');
});

test('有 JD 时命中的排前面，同分保持原序', () => {
  const ranked = rankBullets(profile, jd);
  assert.equal(ranked[0].bullet, '用 Redis 做了结果缓存');
  assert.deepEqual(ranked[0].hits, ['缓存']);
});

test('技能按 JD 提到优先重排，段内保序', () => {
  assert.deepEqual(orderSkills(profile, jd), ['C++', 'Redis', 'Kubernetes', 'Python']);
  assert.deepEqual(orderSkills(profile, ''), ['Python', 'C++', 'Redis', 'Kubernetes']);
});

test('名额按项目分配：每个有内容的项目至少保底 1 条', () => {
  const resume = buildResume({ profile, jd, maxBullets: 3 });
  const kept = resume.projects.filter((project) => project.bullets.length);
  assert.equal(kept.length, 2, '两个项目都该被看见，不能一个项目吃满名额');
  assert.ok(kept.every((project) => project.bullets.length >= 1));
});

test('名额不够时也不会出现「只有一个项目」的简历', () => {
  const resume = buildResume({ profile, jd, maxBullets: 2 });
  assert.equal(resume.projects.filter((project) => project.bullets.length).length, 2);
});

test('输出顺序是项目原顺序，不是按相关度跳着排', () => {
  const resume = buildResume({ profile, jd, maxBullets: 4 });
  const order = resume.projects.filter((project) => project.bullets.length).map((project) => project.name);
  assert.deepEqual(order, ['RPC 框架', '诊断工具']);
});

test('markdown 带投递目标与折叠区', () => {
  const markdown = toMarkdown(buildResume({ profile, lead: { company: '示例公司', title: '后端实习', city: '上海' }, jd, maxBullets: 2 }));
  assert.match(markdown, /示例公司/);
  assert.match(markdown, /被折叠的内容/);
  assert.match(markdown, /C\+\+/);
});

test('html 转义用户内容，别把 <script> 拼进去', () => {
  const evil = { ...profile, name: '<script>alert(1)</script>', projects: [{ name: 'x', stack: [], bullets: ['<b>hi</b>'] }] };
  const html = toHtml(buildResume({ profile: evil, jd: '' }));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('没有任何相关证据时，不给一个空项目标题，而是明确说「不值得投」', () => {
  const resume = buildResume({ profile: { projects: [{ name: 'P', stack: [], bullets: [] }] }, jd });
  const markdown = toMarkdown(resume);
  assert.ok(!markdown.includes('## P'), '空项目不该占一个标题');
  assert.match(markdown, /没有任何项目证据/);
});
