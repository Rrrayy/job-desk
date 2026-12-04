import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';
import { appendEvent } from '../store/log.mjs';

/**
 * 「别处投的岗位，也要能进看板」是网页上最高频的一次写入。
 * 它走 POST /api/events + applied:true —— 一条 capture 加一条 transition，
 * 必须一次请求里同时完成：分两次做，中间失败会留下「在收件箱里、其实已经投了」的脏状态。
 */

async function withServer(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-add-'));
  const logFile = join(dir, 'events.jsonl');
  appendEvent(logFile, { type: 'capture', appId: 'a_seed', data: { company: '种子公司', title: '占位', channel: '官网' } });
  const { server, address } = await startServer({ port: 0, logFile, dataDir: dir });
  try {
    await fn({ base: address, dir, logFile });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

function post(base, payload) {
  return fetch(`${base}/api/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

test('applied:true 一次请求就完成「记录 + 记为已投」', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, {
      type: 'capture',
      appId: 'a_out1',
      applied: true,
      data: { company: '别处公司', title: '后端开发实习生', city: '南京', channel: 'BOSS直聘', salary: '200-300/天', kind: 'intern' },
    });
    assert.equal(res.status, 200);
    const state = await res.json();

    const app = state.apps.find((item) => item.id === 'a_out1');
    assert.equal(app.status, 'applied', '应直接进入已投');
    assert.ok(app.appliedAt, '投递日期必须由这一步产生');
    assert.equal(app.channel, 'BOSS直聘', '渠道要让「按来源统计」有数');
    assert.equal(state.funnel.counts.applied, 1);
  });
});

test('不带 applied 时还是进收件箱（默认行为不变）', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, { type: 'capture', appId: 'a_out2', data: { company: '待办公司', title: '算法实习生' } });
    const state = await res.json();
    const app = state.apps.find((item) => item.id === 'a_out2');
    assert.equal(app.status, 'inbox');
    assert.equal(app.appliedAt, '', '没投就不该有投递日期（模型里用空串表示「还没有」）');
  });
});

test('中文原样存下来 —— 编码不能在写入链路上被改掉', async () => {
  await withServer(async ({ base, logFile }) => {
    await post(base, {
      type: 'capture',
      appId: 'a_out3',
      data: { company: '某某技术有限公司', title: 'C++ 后端开发实习生', city: '南京' },
    });
    const state = await (await fetch(`${base}/api/state`)).json();
    const app = state.apps.find((item) => item.id === 'a_out3');
    assert.equal(app.company, '某某技术有限公司');
    assert.equal(app.title, 'C++ 后端开发实习生');

    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(logFile, 'utf8');
    assert.match(raw, /某某技术有限公司/, '落盘也必须是原文，不能变成问号');
  });
});

test('缺公司名或岗位名会被拒绝，且给出人话', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, { type: 'capture', appId: 'a_out4', data: { company: '', title: '后端' } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /公司名和岗位名/);
  });
});