import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHandler, PROTOCOL_VERSIONS, TOOLS } from '../mcp/server.mjs';
import { appendEvent } from '../store/log.mjs';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-mcp-'));
  const logFile = join(dir, 'events.jsonl');
  const handle = createHandler({ dataDir: dir, logFile });
  return { dir, logFile, handle, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('initialize：回一个客户端认识的协议版本', async () => {
  const ctx = setup();
  try {
    for (const version of PROTOCOL_VERSIONS) {
      const res = await ctx.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version } });
      assert.equal(res.result.protocolVersion, version);
      assert.ok(res.result.capabilities.tools);
      assert.equal(res.result.serverInfo.name, 'jobdesk');
    }
  } finally {
    ctx.cleanup();
  }
});

test('initialize：客户端要一个我们不认识的版本时，回我们最新的', async () => {
  const ctx = setup();
  try {
    const res = await ctx.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    assert.equal(res.result.protocolVersion, PROTOCOL_VERSIONS[0]);
  } finally {
    ctx.cleanup();
  }
});

test('通知不回复 —— 回了就是协议错误', async () => {
  const ctx = setup();
  try {
    assert.equal(await ctx.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.equal(await ctx.handle({ jsonrpc: '2.0', method: 'notifications/cancelled' }), null);
  } finally {
    ctx.cleanup();
  }
});

test('tools/list：每个工具都有 name / description / inputSchema', async () => {
  const ctx = setup();
  try {
    const res = await ctx.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(res.result.tools.length, TOOLS.length);
    for (const tool of res.result.tools) {
      assert.ok(tool.name.startsWith('jobdesk_'));
      assert.ok(tool.description.length > 5);
      assert.equal(tool.inputSchema.type, 'object');
    }
  } finally {
    ctx.cleanup();
  }
});

test('tools/call：today 返回内容块数组', async () => {
  const ctx = setup();
  try {
    appendEvent(ctx.logFile, { type: 'capture', appId: 'a1', data: { company: '示例公司', title: '后端实习' } }, '2026-11-01T09:00:00.000Z');
    const res = await ctx.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'jobdesk_today', arguments: {} } });
    assert.ok(Array.isArray(res.result.content));
    assert.equal(res.result.content[0].type, 'text');
    assert.match(res.result.content[0].text, /今天/);
  } finally {
    ctx.cleanup();
  }
});

test('tools/call：add 少了必填参数要报错，但不能炸掉连接', async () => {
  const ctx = setup();
  try {
    const res = await ctx.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'jobdesk_add', arguments: { company: '只有公司' } } });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /company 和 title/);
  } finally {
    ctx.cleanup();
  }
});

test('未知工具走 JSON-RPC 错误码，不是内容错误', async () => {
  const ctx = setup();
  try {
    const res = await ctx.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'jobdesk_nope' } });
    assert.equal(res.error.code, -32602);
  } finally {
    ctx.cleanup();
  }
});

test('未知方法返回 -32601', async () => {
  const ctx = setup();
  try {
    const res = await ctx.handle({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
    assert.equal(res.error.code, -32601);
  } finally {
    ctx.cleanup();
  }
});

test('tools/call：match 在有画像时能算出覆盖率（这条路径曾被一个漏写的 import 打穿）', async () => {
  const ctx = setup();
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(ctx.dir, 'leads'), { recursive: true });
    writeFileSync(
      join(ctx.dir, 'leads', 'latest.json'),
      JSON.stringify({ generatedAt: 'x', sources: [], total: 1, leads: [{ key: 'demo:1', sourceId: 'demo', company: '甲', title: 'C++ 实习', city: '南京', salary: '', url: '', channel: '', kind: 'intern' }] }),
      'utf8',
    );
    writeFileSync(
      join(ctx.dir, 'profile.json'),
      JSON.stringify({ skills: ['C++17', 'epoll'], projects: [] }),
      'utf8',
    );

    const res = await ctx.handle({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'jobdesk_match', arguments: { index: 1, jd: '要求熟悉 C++ 与 epoll' } },
    });
    assert.ok(!res.result.isError, `不该报错：${res.result.content?.[0]?.text}`);
    assert.match(res.result.content[0].text, /覆盖 \d+\/\d+/);
  } finally {
    ctx.cleanup();
  }
});

test('tools/call：画像是模板时明确拒绝，不给一个假覆盖率', async () => {
  const ctx = setup();
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(ctx.dir, 'leads'), { recursive: true });
    writeFileSync(
      join(ctx.dir, 'leads', 'latest.json'),
      JSON.stringify({ generatedAt: 'x', sources: [], total: 1, leads: [{ key: 'demo:1', sourceId: 'demo', company: '甲', title: '后端', city: '', salary: '', url: '', channel: '', kind: '' }] }),
      'utf8',
    );
    writeFileSync(join(ctx.dir, 'profile.json'), JSON.stringify({ skills: ['【填这里】'], projects: [] }), 'utf8');

    const res = await ctx.handle({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'jobdesk_match', arguments: { index: 1, jd: '要求熟悉 C++' } },
    });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /模板/);
  } finally {
    ctx.cleanup();
  }
});

test('同一个 handler 连发多条，id 必须原样回传（并发也不串）', async () => {
  const ctx = setup();
  try {
    const results = await Promise.all([1, 2, 3].map((id) => ctx.handle({ jsonrpc: '2.0', id, method: 'tools/list' })));
    assert.deepEqual(results.map((res) => res.id), [1, 2, 3]);
  } finally {
    ctx.cleanup();
  }
});
