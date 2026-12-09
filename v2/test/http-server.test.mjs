import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';

/**
 * HTTP 层测试：起一个真的服务（端口 0 让系统分配），用真的 fetch 打进去。
 *
 * 不 stub：路由、状态码、JSON 序列化、错误分支全在协议边界上，
 * stub 掉就等于只测了自己写的那半个函数。
 */
async function withServer(run) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-http-'));
  mkdirSync(join(dir, 'leads'), { recursive: true });
  writeFileSync(join(dir, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 0, leads: [] }), 'utf8');

  // 服务启动会往 stdout 打横幅；测试里不需要，先静音再起
  const originalLog = console.log;
  console.log = () => {};
  const { server, address } = await startServer({ port: 0, logFile: join(dir, 'events.jsonl'), dataDir: dir });
  try {
    return await run({ base: address, dir });
  } finally {
    console.log = originalLog;
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const post = (base, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('GET /api/state 返回可用的初始状态', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/state`);
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.deepEqual(state.apps, []);
    assert.equal(state.events, 0);
    assert.ok(state.labels.applied);
    assert.ok(Array.isArray(state.edges.inbox));
    assert.deepEqual(state.invariants, []);
  });
});

test('POST /api/events：capture 之后 state 里能看到', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/events', { type: 'capture', appId: 'a1', data: { company: '示例甲', title: '后端' } });
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.equal(state.apps.length, 1);
    assert.equal(state.apps[0].status, 'inbox');
    assert.equal(state.apps[0].appliedAt, '');
  });
});

test('POST /api/events：非法迁移被拒，且不会写坏状态', async () => {
  await withServer(async ({ base }) => {
    await post(base, '/api/events', { type: 'capture', appId: 'a1', data: { company: '甲', title: '后端' } });
    const res = await post(base, '/api/events', { type: 'transition', appId: 'a1', to: 'offer' });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /不允许/);

    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.apps[0].status, 'inbox', '状态不该被改');
  });
});

test('POST /api/events：坏 JSON / 未知类型 / 缺字段 都给 400 而不是 500', async () => {
  await withServer(async ({ base }) => {
    assert.equal((await post(base, '/api/events', '{这不是 JSON')).status, 400);
    assert.equal((await post(base, '/api/events', { type: '不知道' })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'capture', appId: 'x', data: {} })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'note', appId: 'x', data: { text: '  ' } })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'schedule', appId: 'x', data: { at: '不是日期' } })).status, 400);
  });
});

test('日程与关联待办：拒绝无效日期和不存在的投递引用',async()=>{
	await withServer(async({base})=>{
		await post(base,'/api/events',{type:'capture',appId:'real-app',data:{company:'示例公司',title:'后端实习'}}); // 准备有效投递。
		for(const at of ['2026-02-30','2026-13-01','2026-02-30T12:00:00Z']){
			const response=await post(base,'/api/events',{type:'schedule',appId:'real-app',data:{at}}); // 拒绝不存在的日历日期。
			assert.equal(response.status,400,at);
		}
		assert.equal((await post(base,'/api/events',{type:'schedule',appId:'missing-app',data:{at:'2026-12-20'}})).status,400); // 不生成悬空日程。
		assert.equal((await post(base,'/api/events',{type:'todo',todoId:'ghost-todo',data:{title:'面试',date:'2026-12-20',appId:'missing-app'}})).status,400); // 不生成悬空关联待办。
		const scheduled=await post(base,'/api/events',{type:'schedule',appId:'real-app',data:{at:'2026-12-20'}}); // 正常的投递日程仍可写入。
		assert.equal(scheduled.status,200);
		assert.equal((await scheduled.json()).apps[0].due,'2026-12-20'); // 日程确实反映到投递状态。
		const timestamp=await post(base,'/api/events',{type:'schedule',appId:'real-app',data:{at:'2026-12-21T12:00:00Z'}}); // 兼容已有时间戳输入。
		assert.equal((await timestamp.json()).apps[0].due,'2026-12-21');
	});
});

test('POST /api/events：transition 指向不存在的投递 → 400', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/events', { type: 'transition', appId: 'ghost', to: 'applied' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /找不到/);
  });
});

test('POST /api/apply：岗位池里没有这条时 404，不会凭空造一条', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/apply', { key: 'nope:1' });
    assert.equal(res.status, 404);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.apps.length, 0);
  });
});

test('POST /api/apply：投出去之后 appears as applied 且有投递日期', async () => {
  await withServer(async ({ base, dir }) => {
    writeFileSync(
      join(dir, 'leads', 'latest.json'),
      JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 1, leads: [{ key: 'demo:1', sourceId: 'demo', company: '示例乙', title: 'C++ 实习', city: '上海', salary: '', url: '', channel: '官网', kind: 'intern' }] }),
      'utf8',
    );
    const res = await post(base, '/api/apply', { key: 'demo:1' });
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.equal(state.apps.length, 1);
    assert.equal(state.apps[0].status, 'applied');
    assert.ok(state.apps[0].appliedAt, '投递日期必须自动产生');
  });
});

test('GET /api/leads、/api/health、/api/digest 都有稳定形状', async () => {
  await withServer(async ({ base }) => {
    const leads = await (await fetch(`${base}/api/leads`)).json();
    assert.ok(Array.isArray(leads.leads));
    assert.equal(typeof leads.total, 'number');

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(typeof health.rounds, 'number');
    assert.ok(Array.isArray(health.sources));

    const digest = await (await fetch(`${base}/api/digest`)).json();
    assert.match(digest.markdown, /求职简报/);
    assert.ok(digest.stats);
  });
});

test('静态文件：三个入口都给对的 content-type', async () => {
  await withServer(async ({ base }) => {
    for (const [path, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/styles.css', 'text/css']]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type') ?? '', new RegExp(type), path);
    }
  });
});

test('页面路径：每个清晰地址都返回工作台入口',async()=>{
	await withServer(async({base})=>{
		for(const route of ['today','board','calendar','jobs','funnel','resume','daily','settings']){
			const response=await fetch(`${base}/${route}`); // 模拟复制地址后直接打开或刷新。
			assert.equal(response.status,200,route); // 服务器回退到单页应用入口。
			assert.match(response.headers.get('content-type')??'',/text\/html/,route); // 内容类型保持 HTML。
			assert.match(await response.text(),/id="app"/,route); // 正文是工作台应用。
		}
		const unknown=await fetch(`${base}/unknown-view`); // 未知路径不能伪装成页面。
		assert.equal(unknown.status,404);
	});
});

test('安全：路径穿越拿不到仓库文件', async () => {
  await withServer(async ({ base }) => {
    for (const path of ['/../package.json', '/..%2fpackage.json', '/web/app.js', '/data/events.jsonl']) {
      const res = await fetch(`${base}${path}`, { redirect: 'manual' });
      assert.ok(res.status === 404 || res.status === 400, `${path} 应被拒，实际 ${res.status}`);
    }
  });
});

test('并发写入：20 条同时打进来，一条都不能丢', async () => {
  await withServer(async ({ base }) => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        post(base, '/api/events', { type: 'capture', appId: `a${index}`, data: { company: `公司${index}`, title: '后端' } }),
      ),
    );
    assert.ok(results.every((res) => res.status === 200), '并发请求不该有个体失败');

    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.apps.length, 20, '并发写入丢了数据');
    assert.equal(state.events, 20);
    assert.deepEqual(state.invariants, []);
  });
});

test('GET /api/gone 返回已下线岗位（含挂了多久）', async () => {
  await withServer(async ({ base, dir }) => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(dir, 'leads'), { recursive: true });
    // 池子里只有 a:1；生命周期表里还有一条 a:2 最后见到早于本轮，属于已下线
    writeFileSync(
      join(dir, 'leads', 'latest.json'),
      JSON.stringify({ generatedAt: '2026-12-02T00:00:00.000Z', sources: [], total: 1, leads: [{ key: 'a:1', sourceId: 'demo', company: '甲', title: '后端', city: '南京', salary: '', url: '', channel: '', kind: '' }] }),
      'utf8',
    );
    writeFileSync(
      join(dir, 'leads', 'lifecycle.json'),
      JSON.stringify({
        'a:1': { first: '2026-12-01T00:00:00.000Z', last: '2026-12-02T00:00:00.000Z', runs: 2, company: '甲', title: '后端', city: '南京' },
        'a:2': { first: '2026-11-01T00:00:00.000Z', last: '2026-12-01T00:00:00.000Z', runs: 5, company: '乙', title: 'C++ 校招', city: '上海' },
      }),
      'utf8',
    );

    const res = await fetch(`${base}/api/gone`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.leads.length, 1);
    assert.equal(body.leads[0].company, '乙');
    assert.equal(body.leads[0].runs, 5);
  });
});

test('安全：未知路径返回 JSON 404，不是目录列表或栈', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/不存在的路径`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.ok(body.error);
    assert.doesNotMatch(JSON.stringify(body), /at .*\.mjs:\d+/, '不要把栈返回给客户端');
  });
});
