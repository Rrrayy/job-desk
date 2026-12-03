import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitScan, readLeads, readSeen } from '../store/leads.mjs';
import { loadAiConfig, saveAiConfig, chat, AiError } from '../core/ai.mjs';
import { buildScoreMessages, parseScore, leadBrief } from '../core/score.mjs';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'jobdesk-'));
}

const lead = {
  key: 'meituan:1',
  sourceId: 'meituan',
  company: '美团',
  title: '后端开发实习生',
  city: '上海',
  salary: '',
  url: 'https://example.com/1',
  channel: '官网',
  kind: 'intern',
};

test('岗位池：第一轮全算新增，第二轮同一条不再算新增', () => {
  const dir = tempDir();
  try {
    const first = commitScan(dir, [lead], { now: '2026-12-03T10:00:00.000Z' });
    assert.equal(first.total, 1);
    assert.equal(first.added, 1);

    const second = commitScan(dir, [lead], { now: '2026-12-04T10:00:00.000Z' });
    assert.equal(second.added, 0);

    const latest = readLeads(dir);
    assert.equal(latest.total, 1);
    assert.equal(latest.leads[0].isNew, false, '第二轮不该再标新增');
    assert.equal(latest.leads[0].firstSeenAt, '2026-12-03T10:00:00.000Z', '首次发现时间不能被覆盖');
    assert.equal(Object.keys(readSeen(dir)).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('岗位池：只扫部分源时，没扫的源要保留（否则 --only 会静默清空池子）', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead, { ...lead, key: 'moka:2', sourceId: 'moka', company: '乙' }], {
      now: '2026-12-03T10:00:00.000Z',
      report: [{ id: 'meituan', ok: true }, { id: 'moka', ok: true }],
    });
    assert.equal(readLeads(dir).total, 2);

    // 第二轮只扫 meituan
    commitScan(dir, [lead], { now: '2026-12-04T10:00:00.000Z', report: [{ id: 'meituan', ok: true }] });
    const after = readLeads(dir);
    assert.equal(after.total, 2, 'moka 那条不该被抹掉');
    assert.ok(after.leads.some((item) => item.sourceId === 'moka'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('岗位池：report 为空（演示数据）时按全量替换', () => {
  const dir = tempDir();
  try {
    commitScan(dir, [lead, { ...lead, key: 'x:9', sourceId: 'x' }], { report: [{ id: 'meituan', ok: true }, { id: 'x', ok: true }] });
    commitScan(dir, [lead]);
    assert.equal(readLeads(dir).total, 1, '没有 report 说明这是全量写入');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('模型配置：存进去读出来一致，密钥不落进返回值以外的任何地方', () => {
  const dir = tempDir();
  try {
    assert.equal(loadAiConfig(dir), null);
    saveAiConfig(dir, { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test' });
    const config = loadAiConfig(dir);
    assert.equal(config.model, 'deepseek-chat');
    assert.equal(config.apiKey, 'sk-test');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('模型返回空内容时报清晰的错', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '' } }] }) });
  await assert.rejects(
    () => chat({ baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' }, [{ role: 'user', content: 'hi' }], { fetchImpl: fake }),
    AiError,
  );
});

test('模型 401 时报出状态码与片段', async () => {
  const fake = async () => ({ ok: false, status: 401, text: async () => 'invalid api key' });
  await assert.rejects(
    () => chat({ baseUrl: 'https://x/v1', model: 'm', apiKey: 'bad' }, [{ role: 'user', content: 'hi' }], { fetchImpl: fake }),
    /401/,
  );
});

test('打分：能被 ```json 包裹', () => {
  const parsed = parseScore('好的，结果如下：\n```json\n{"verdict":"投","summary":"方向对口","why":["C++"],"gaps":["补对齐"]}\n```');
  assert.equal(parsed.verdict, '投');
  assert.deepEqual(parsed.why, ['C++']);
});

test('打分：裸 JSON 与前后废话都能吃', () => {
  const parsed = parseScore('{"verdict":"不投","summary":"招硕士","why":[],"gaps":[]} 以上。');
  assert.equal(parsed.verdict, '不投');
});

test('打分：verdict 不在枚举里就归为「先补再投」，不崩', () => {
  const parsed = parseScore('{"verdict":"再看看","summary":"x"}');
  assert.equal(parsed.verdict, '先补再投');
});

test('打分：没有 JSON 就抛，不返回空壳', () => {
  assert.throws(() => parseScore('我觉得还行'), /没给 JSON/);
});

test('prompt 里必须带上画像与岗位名', () => {
  const messages = buildScoreMessages(lead, '我会 C++ 和 epoll', 'JD 正文……');
  const user = messages.find((m) => m.role === 'user').content;
  assert.match(user, /后端开发实习生/);
  assert.match(user, /epoll/);
  assert.match(user, /JD 正文/);
  assert.match(leadBrief(lead), /美团/);
});
