import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('投递流程：新阶段可跳级迁移，旧 interviewing 事件映射为一面', async () => {
	await withServer(async ({ base }) => {
		await post(base, '/api/events', { type: 'capture', appId: 'a1', data: { company: '阶段公司', title: '工程师' } });
		await post(base, '/api/events', { type: 'transition', appId: 'a1', to: 'applied' });
		const ai_response = await post(base, '/api/events', { type: 'transition', appId: 'a1', to: 'ai_interview' });
		assert.equal(ai_response.status, 200);
		let state = await ai_response.json();
		assert.equal(state.apps[0].status, 'ai_interview');
		assert.equal(state.labels.interview_1, '一面');
		assert.ok(state.edges.applied.includes('hr_interview'));

		const round_response = await post(base, '/api/events', { type: 'transition', appId: 'a1', to: 'interview_2' });
		assert.equal(round_response.status, 200, '中间没有 HR 面也能跳到二面');
		state = await round_response.json();
		assert.equal(state.apps[0].status, 'interview_2');
		assert.equal(state.apps[0].rounds, 2);

		const legacy_response = await post(base, '/api/events', { type: 'transition', appId: 'a1', to: 'interviewing' });
		assert.equal(legacy_response.status, 400, '已到二面后不可回退到旧的一面别名');
	});
});

test('旧版 interviewing 事件仍能由原始日志折叠成一面', async () => {
	await withServer(async ({ base }) => {
		await post(base, '/api/events', { type: 'capture', appId: 'legacy', data: { company: '旧阶段公司', title: '工程师' } });
		await post(base, '/api/events', { type: 'transition', appId: 'legacy', to: 'applied' });
		const response = await post(base, '/api/events', { type: 'transition', appId: 'legacy', to: 'interviewing' });
		assert.equal(response.status, 200);
		const state = await response.json();
		assert.equal(state.apps[0].status, 'interview_1');
		assert.equal(state.apps[0].rounds, 1);
	});
});

test('归档投递只能恢复到归档前状态，且保留投递记录不变量', async () => {
	await withServer(async ({ base }) => {
		await post(base, '/api/events', { type: 'capture', appId: 'restore-app', data: { company: '恢复公司', title: '工程师' } });
		await post(base, '/api/events', { type: 'transition', appId: 'restore-app', to: 'applied' });
		await post(base, '/api/events', { type: 'transition', appId: 'restore-app', to: 'offer' });
		const archived = await post(base, '/api/events', { type: 'transition', appId: 'restore-app', to: 'archived' });
		const archived_state = await archived.json();
		assert.equal(archived_state.apps[0].restoreStatus, 'offer');

		const wrong_target = await post(base, '/api/events', { type: 'transition', appId: 'restore-app', to: 'applied' });
		assert.equal(wrong_target.status, 400, '归档记录不可被任意移到其他阶段');

		const restored = await post(base, '/api/events', { type: 'transition', appId: 'restore-app', to: 'offer' });
		assert.equal(restored.status, 200);
		const state = await restored.json();
		assert.equal(state.apps[0].status, 'offer');
		assert.equal(state.apps[0].restoreStatus, '');
		assert.equal(state.apps[0].appliedAt, archived_state.apps[0].appliedAt);
		assert.deepEqual(state.invariants, []);
	});
});

test('误推进后可通过阶段版本撤销，旧页面版本会被拒绝', async () => {
	await withServer(async ({ base }) => {
		await post(base, '/api/events', { type: 'capture', appId: 'correction-app', data: { company: '更正公司', title: '工程师' } });
		let state = await (await post(base, '/api/events', { type: 'transition', appId: 'correction-app', to: 'applied' })).json();
		state = await (await post(base, '/api/events', { type: 'transition', appId: 'correction-app', to: 'ai_interview' })).json();
		const stale = await post(base, '/api/events', { type: 'stageCorrection', appId: 'correction-app', to: 'applied', stageVersion: 1, undo: true });
		assert.equal(stale.status, 400);
		const corrected = await post(base, '/api/events', { type: 'stageCorrection', appId: 'correction-app', to: 'applied', stageVersion: 2, undo: true });
		assert.equal(corrected.status, 200);
		const corrected_state = await corrected.json();
		assert.equal(corrected_state.apps[0].status, 'applied');
		assert.equal(corrected_state.apps[0].rounds, 0);
		assert.deepEqual(corrected_state.invariants, []);
	});
});

test('未来时间的推进事件不会把阶段更正变成假成功（更正 at 单调晚于最后事件）', async () => {
	await withServer(async ({ base }) => {
		// transition 仍兼容客户端 at（含未来时间），这是既有行为，不改。
		const now = Date.now();
		const plus1d = new Date(now + 86_400_000).toISOString();
		const plus2d = new Date(now + 2 * 86_400_000).toISOString();

		await post(base, '/api/events', { type: 'capture', appId: 'future-app', data: { company: '未来公司', title: '工程师' } });
		const appliedState = await (await post(base, '/api/events', {
			type: 'transition', appId: 'future-app', to: 'applied', at: plus1d,
		})).json();
		assert.equal(appliedState.apps[0].status, 'applied');
		const stageVersionAfterApplied = appliedState.apps[0].stageVersion;

		const interviewState = await (await post(base, '/api/events', {
			type: 'transition', appId: 'future-app', to: 'ai_interview', at: plus2d,
		})).json();
		assert.equal(interviewState.apps[0].status, 'ai_interview');
		assert.equal(interviewState.apps[0].rounds, 1, '推进到 ai_interview 后应记 1 面');
		assert.equal(interviewState.apps[0].stageVersion, stageVersionAfterApplied + 1);

		// 旧实现把更正的 at 钉成 now：它排在 plus2d 之前，fold 忽略更正，但接口仍 200。
		const response = await post(base, '/api/events', {
			type: 'stageCorrection', appId: 'future-app', to: 'applied',
			stageVersion: stageVersionAfterApplied + 1, undo: true,
		});
		assert.equal(response.status, 200);
		const corrected = await response.json();
		assert.equal(corrected.apps[0].status, 'applied', '更正必须真的生效，不能只返回 200');
		assert.equal(corrected.apps[0].rounds, 0);
		assert.equal(corrected.apps[0].stageVersion, stageVersionAfterApplied + 2);
		assert.ok(corrected.apps[0].lastEventAt > plus2d, '更正时间必须严格晚于最后一条事件');
		assert.deepEqual(corrected.invariants, []);
	});
});

test('POST /api/events：坏 JSON / 未知类型 / 缺字段 都给 400 而不是 500', async () => {
  await withServer(async ({ base }) => {
    assert.equal((await post(base, '/api/events', '{这不是 JSON')).status, 400);
    assert.equal((await post(base, '/api/events', { type: '不知道' })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'capture', appId: 'x', data: {} })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'note', appId: 'x', data: { text: '  ' } })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'schedule', appId: 'x', data: { at: '不是日期' } })).status, 400);
    assert.equal((await post(base, '/api/events', { type: 'transition', appId: 'x', to: 'applied', at: 'zzz' })).status, 400, '非法事件时间必须拒绝，不能进入日志破坏排序');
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
			assert.match(await response.text(),/id="(?:app|vue-app)"/,route); // 旧页面与 Vue 迁移页面都应有应用根节点。
		}
		const unknown=await fetch(`${base}/unknown-view`); // 未知路径不能伪装成页面。
		assert.equal(unknown.status,404);
	});
});

test('Vue 页面：构建存在时漏斗与看板都能直达并提供本地脚本资源', async (context) => {
	if (!existsSync(join(process.cwd(), 'build', 'frontend', 'index.html'))) {
		context.skip('先运行 npm run build 再验证生产前端入口');
		return;
	}
	await withServer(async ({ base }) => {
		for (const route of ['funnel', 'board']) {
			const response = await fetch(`${base}/${route}`);
			const html = await response.text();
			assert.equal(response.status, 200, route);
			assert.match(html, /id="vue-app"/, route);
			const script_path = /src="([^"]+\.js)"/.exec(html)?.[1];
			assert.ok(script_path, `${route} 应引用本地构建脚本`);
			const script = await fetch(`${base}${script_path}`);
			assert.equal(script.status, 200, route);
			assert.match(script.headers.get('content-type') ?? '', /javascript/, route);
		}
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
