import test from 'node:test';
import assert from 'node:assert/strict';

import { buildDigest } from '../core/digest.mjs';
import { fold } from '../core/model.mjs';

const NOW = new Date('2026-12-03T09:00:00Z');

function sampleApps() {
  return fold([
    { type: 'capture', appId: 'a1', at: '2026-11-20T09:00:00.000Z', data: { company: '示例甲', title: '后端实习' } },
    { type: 'transition', appId: 'a1', to: 'applied', at: '2026-11-20T09:00:00.000Z' },
    { type: 'capture', appId: 'a2', at: '2026-11-01T09:00:00.000Z', data: { company: '示例乙', title: '服务端实习' } },
    { type: 'transition', appId: 'a2', to: 'applied', at: '2026-11-01T09:00:00.000Z' },
    { type: 'transition', appId: 'a2', to: 'interviewing', at: '2026-11-02T09:00:00.000Z' },
  ]);
}

test('日报：包含漏斗、待办、新岗位三段', () => {
  const { markdown, stats } = buildDigest({
    apps: sampleApps(),
    leads: [{ company: '示例丙', title: 'C++ 实习', city: '南京', isNew: true, url: 'https://example.com/1' }],
    now: NOW,
  });
  assert.match(markdown, /# 2026-12-03 求职简报/);
  assert.match(markdown, /## 漏斗/);
  assert.match(markdown, /## 今天要做/);
  assert.match(markdown, /## 新岗位 1 条/);
  assert.equal(stats.newLeads, 1);
});

test('日报：没有待办时给一句明确的话，不留空段', () => {
  const { markdown } = buildDigest({ apps: [], leads: [], now: NOW });
  assert.match(markdown, /没有待办/);
});

test('日报：源失败要写进第一行 —— 要不「今天没岗位」和「抓取坏了」看起来一模一样', () => {
  const { markdown } = buildDigest({
    apps: [],
    leads: [],
    now: NOW,
    report: [
      { id: 'a', label: '甲站', ok: true, count: 3, ms: 100, stale: 0, warning: null, error: null },
      { id: 'b', label: '乙站', ok: false, count: 0, ms: 5, stale: 0, warning: null, error: 'HTTP 403' },
    ],
  });
  assert.match(markdown.split('\n')[2], /1 个源失败：乙站/);
  assert.match(markdown, /- ✖ 乙站：HTTP 403/);
});

test('日报：源警告一路带到 markdown', () => {
  const { markdown } = buildDigest({
    apps: [],
    leads: [],
    now: NOW,
    report: [{ id: 's', label: '字形站', ok: true, count: 1, ms: 10, stale: 0, warning: '字形表缺 2 个码位', error: null }],
  });
  assert.match(markdown, /⚠ 字形表缺 2 个码位/);
});

test('日报：新岗位超过 20 条时截断并写明还剩多少', () => {
  const leads = Array.from({ length: 25 }, (_, i) => ({ company: `公司${i}`, title: '后端', city: '', isNew: true, url: '' }));
  const { markdown } = buildDigest({ apps: [], leads, now: NOW });
  assert.match(markdown, /还有 5 条/);
});

test('日报：同样输入同样输出（可 diff、可归档）', () => {
  const input = { apps: sampleApps(), leads: [], now: NOW };
  assert.equal(buildDigest(input).markdown, buildDigest(input).markdown);
});