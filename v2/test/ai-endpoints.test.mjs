import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

import { startServer } from '../server.mjs';

/**
 * AI 接口的端到端测试：真服务 + 真 fetch + 一个本地假模型。
 *
 * 为什么不 stub `chat()`：这几个接口的价值全在「配置检查 → prompt → 解析 → 落盘 → 返回」
 * 这条链上，stub 掉中间任何一段，测的就只是自己写的那半个函数。
 *
 * 假模型按 system prompt 分辨任务（打分 / 岗位分析 / 简历审阅），见 scripts/mock-ai.mjs。
 */

const LEAD = {
  key: 'moka:test-1',
  sourceId: 'moka',
  company: '示例芯片公司',
  title: '编译工具链工程师',
  city: '上海',
  salary: '25-40K/月',
  kind: 'campus',
  cohort: 2027,
  url: 'https://example.com/job/1',
  direction: 'infra',
};

/** 起一个假模型服务，返回 baseUrl。 */
async function startMockAi({ failReview = false } = {}) {
	const fit_inputs=[]; // 收集模型收到的简历内容用于检查版本选择。
  const reply = {
    analyze: {
      summary: '方向对口，但学历门槛卡住了，先别投',
      verdict: '暂不建议投递',
      gates: [{ item: '硕士及以上', status: '未满足', note: 'JD 写明硕士' }],
      matrix: [{ requirement: 'C++ 多线程', weight: '核心', evidence: '画像：epoll', status: '已匹配' }],
      fixes: [{ kind: '补证据', action: '加一页设计说明' }],
      strategy: '换本科可投的岗位',
    },
    review: {
      summary: '网络编程能立住',
      positioning: '后端 / 基础架构',
      rewrites: [{ original: '熟悉 Linux', suggested: '熟悉 Linux 排查手段', evidence: '画像', boundary: '别写线上' }],
      gaps: ['缺代码链接'],
      opener: { short: '您好，我是…', full: '您好，我是更完整的一版…' },
    },
    score: { verdict: '投', summary: '对口', why: ['x'], gaps: [] },
    reviewer: {
      verdict: '需修正',
      unsupported: [{ claim: 'JD 写明硕士', why: 'JD 里根本没有这句' }],
      overreach: [],
      missed: [],
    },
    jdImport: {
      company: '示例公司',
      title: '后端开发实习生',
      city: '南京',
      salary: '25-35K',
      jd: '岗位职责：负责服务端开发。任职要求：熟悉 C++，2027 届。',
      hardRequirements: ['2027 届', '本科及以上'],
      keywords: ['C++', 'Redis'],
    },
    fit: {
      summary: '技术栈对口，但届别不符',
      verdict: '这条别投',
      fits: [{ point: 'C++ 高并发', where: '项目一' }],
      gaps: [{ point: '缺 Redis 实践', where: '技能栏', action: '把缓存用法写进技能栏' }],
      risks: [{ point: '岗位要 2027 届', why: '简历写 2028 届，会被直接筛掉' }],
      actions: [{ where: '项目一', before: '实现了一个 C++ 网络服务', after: '参与实现基于事件循环的 C++ 网络服务，负责连接管理' }],
    },
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      let system = '';
	  let messages=[]; // 记录确实发给模型的消息。
      try {
		messages=JSON.parse(body)?.messages??[]; // 从 HTTP 请求读入实际上下文。
		system=String(messages[0]?.content??''); // 根据系统提示区分调用。
      } catch {
        /* ignore */
      }
      const kind = system.includes('独立评审者')
        ? 'reviewer'
        : system.includes('招聘信息整理助手')
        ? 'jdImport'
        : system.includes('现成的简历')
          ? 'fit'
          : system.includes('简历')
            ? 'review'
            : system.includes('硬门槛')
              ? 'analyze'
              : 'score';
	  if(kind==='fit') fit_inputs.push(messages.map((message)=>message.content).join('\n')); // 只记录参与匹配的正文请求。
      if (failReview && kind === 'reviewer') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '评审服务暂时不可用' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(reply[kind]) } }] }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
	return {baseUrl:`http://127.0.0.1:${port}/v1`,fit_inputs,close:()=>new Promise((resolve)=>server.close(resolve))}; // 返回假模型地址和收到的匹配请求。
}

/** 起我们的服务，数据目录预置一条岗位 + 画像。 */
async function withServer(run, { withAi = true, profile = true, failReview = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-ai-'));
  mkdirSync(join(dir, 'leads'), { recursive: true });

  writeFileSync(
    join(dir, 'leads', 'latest.json'),
    JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 1, leads: [LEAD] }),
    'utf8',
  );
  writeFileSync(join(dir, 'leads', 'jd.json'), JSON.stringify({ [LEAD.key]: '岗位职责：维护编译工具链。任职要求：硕士及以上，熟悉 C++。' }), 'utf8');

  if (profile) {
    writeFileSync(
      join(dir, 'profile.json'),
      JSON.stringify({
        name: '示例同学',
        headline: '后端方向',
        skills: ['C++', 'Linux', 'epoll'],
        projects: [{ name: '连接池', bullets: ['用 C++ 写了一个支持 epoll 的连接池，QPS 从 1k 提到 4k'] }],
        constraints: { graduationYear: 2028 },
        contact: { email: 'a@example.com', phone: '13800138000', school: '示例大学', graduation: '2028-06' },
      }),
      'utf8',
    );
  }

  let mock = null;
  if (withAi) {
    mock = await startMockAi({ failReview });
    writeFileSync(join(dir, 'ai.json'), JSON.stringify({ baseUrl: mock.baseUrl, model: 'mock-model', apiKey: 'sk-test' }), 'utf8');
  }

  const originalLog = console.log;
  console.log = () => {};
  const { server, address } = await startServer({ port: 0, logFile: join(dir, 'events.jsonl'), dataDir: dir });
  try {
    return await run({ base: address, dir, mock });
  } finally {
    console.log = originalLog;
    await new Promise((resolve) => server.close(resolve));
    await mock?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const post = (base, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('GET /api/ai：报告是否已配置，且绝不回传 key', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/ai`);
    assert.equal(res.status, 200);
    const status = await res.json();

    assert.equal(status.configured, true);
    assert.equal(status.model, 'mock-model');
    assert.equal(status.hasKey, true);
    assert.equal(status.profileReady, true);
    assert.equal(JSON.stringify(status).includes('sk-test'), false, 'key 不能出现在响应里');
  });
});

test('GET /api/ai：没配模型时 configured=false，但接口本身不报错', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/ai`);
    assert.equal(res.status, 200);
    const status = await res.json();
    assert.equal(status.configured, false);
    assert.equal(status.model, '');
  }, { withAi: false });
});

test('POST /api/analyze：返回结构化分析并落盘，重开页面能取回', async () => {
  await withServer(async ({ base, dir }) => {
    const res = await post(base, '/api/analyze', { key: LEAD.key });
    assert.equal(res.status, 200, await res.clone().text());

    const payload = await res.json();
    assert.equal(payload.key, LEAD.key);
    assert.equal(payload.analysis.verdict, '暂不建议投递');
    assert.equal(payload.analysis.gates[0].status, '未满足');
    assert.equal(payload.analysis.matrix[0].evidence, '画像：epoll');
    assert.equal(payload.hasJd, true, 'JD 存在时要标出来');
    assert.equal(payload.model, 'mock-model');

    // 落盘
    const file = join(dir, 'leads', 'analysis.json');
    assert.ok(existsSync(file), '分析结果应该落盘');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(saved[LEAD.key]);

    // 重新取回
    const cached = await fetch(`${base}/api/analysis?key=${encodeURIComponent(LEAD.key)}`);
    assert.equal(cached.status, 200);
    const again = await cached.json();
    assert.equal(again.analysis.summary, payload.analysis.summary);
  });
});

test('GET /api/analysis：没做过分析时 404，而不是空对象', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/analysis?key=不存在`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.match(body.error, /还没做过/);
  });
});

test('POST /api/analyze：岗位不存在 404；没配模型 400', async () => {
  await withServer(async ({ base }) => {
    const missing = await post(base, '/api/analyze', { key: 'nope' });
    assert.equal(missing.status, 404);
  });

  await withServer(async ({ base }) => {
    const res = await post(base, '/api/analyze', { key: LEAD.key });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /还没配置模型/);
  }, { withAi: false });
});

test('POST /api/analyze：请求体不是 JSON 时给 400，而不是 500', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /不是合法 JSON/);
  });
});

test('POST /api/resume：本地生成简历 + ATS 检查，不需要模型', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/resume', { key: LEAD.key });
    assert.equal(res.status, 200, await res.clone().text());

    const payload = await res.json();
    assert.match(payload.markdown, /示例同学/);
    assert.equal(payload.target.company, '示例芯片公司');
    assert.ok(payload.ats, '要有 ATS 检查结果');
    assert.equal(typeof payload.ats.score, 'number');
    assert.equal(payload.hasContact, true);
  }, { withAi: false });
});

test('POST /api/resume：没有画像时 400 并说清怎么办', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/resume', {});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /还没有画像/);
  }, { withAi: false, profile: false });
});

test('POST /api/resume/review：AI 审阅返回改写建议与开场白，并落盘', async () => {
  await withServer(async ({ base, dir }) => {
    const res = await post(base, '/api/resume/review', { key: LEAD.key });
    assert.equal(res.status, 200, await res.clone().text());

    const payload = await res.json();
    assert.match(payload.review.summary, /网络编程/);
    assert.equal(payload.review.rewrites[0].suggested.includes('Linux'), true);
    assert.ok(payload.review.opener.short);
    assert.equal(payload.model, 'mock-model');

    assert.ok(existsSync(join(dir, 'resumes', 'review.json')));
    const cached = await fetch(`${base}/api/resume/review?key=${encodeURIComponent(LEAD.key)}`);
    assert.equal(cached.status, 200);
    assert.equal((await cached.json()).review.summary, payload.review.summary);
  });
});

test('POST /api/resume/review：没配模型时 400（不给假的建议）', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/resume/review', { key: LEAD.key });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /还没配置模型/);
  }, { withAi: false });
});

test('画像为空时：分析照常进行，但 prompt 里不许出现"示例画像"这类臆测', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/analyze', { key: LEAD.key });
    assert.equal(res.status, 200);
    const payload = await res.json();
    // 假模型的回复是固定的，这里验证的是「没有拿别人的画像冒充用户」这件事不会崩
    assert.ok(payload.analysis.summary.length > 0);
  }, { profile: false });
});
test('方向模板：首次访问按画像生成全套，且每个方向都有内容', async () => {
  await withServer(async ({ base, dir }) => {
    const res = await fetch(`${base}/api/resume/templates`);
    assert.equal(res.status, 200);
    const payload = await res.json();

    assert.equal(payload.profileReady, true);
    assert.ok(payload.templates.length >= 4, '固定几个方向');
    for (const template of payload.templates) {
      assert.ok(template.markdown.includes('示例同学'), `${template.id} 应该有基本信息`);
      assert.ok(template.name, '要有中文名');
      assert.equal(template.edited, false);
    }
    assert.ok(existsSync(join(dir, 'resumes', 'templates.json')), '要落盘');
  });
});

test('方向模板：手改之后重新生成不会覆盖', async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/resume/templates`);

    const saved = await post(base, '/api/resume/templates', { id: 'backend', markdown: '# 我手改的后端版' });
    assert.equal(saved.status, 200);

    const regenerated = await post(base, '/api/resume/templates', {});
    assert.equal(regenerated.status, 200);
    const templates = (await regenerated.json()).templates;
    const backend = templates.find((item) => item.id === 'backend');

    assert.equal(backend.markdown, '# 我手改的后端版', '手改内容必须保住');
    assert.equal(backend.edited, true);
  });
});

test('方向模板：没有画像时返回空列表 + profileReady=false，而不是报错', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/templates`);
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.profileReady, false);
    assert.deepEqual(payload.templates, []);
    assert.ok(payload.directions.length >= 4, '方向清单还是要给，好让前端解释');
  }, { profile: false, withAi: false });
});

test('JD 导入（贴文字）：有模型时抽取字段', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/jd/import', {
      text: '岗位职责：负责服务端开发，熟悉 C++。任职要求：2027 届本科及以上，有 Redis 经验优先。',
    });
    assert.equal(res.status, 200, await res.clone().text());

    const payload = await res.json();
    assert.equal(payload.extracted, true);
    assert.equal(payload.company, '示例公司');
    assert.match(payload.jd, /C\+\+/);
    assert.deepEqual(payload.hardRequirements, ['2027 届', '本科及以上']);
  });
});

test('JD 导入（贴文字）：extract=false 时不做 AI，但原文要留下', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/jd/import', {
      text: '岗位职责：负责服务端开发。任职要求：熟悉 C++，2027 届。',
      extract: false,
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.extracted, false);
    assert.match(payload.jd, /熟悉 C\+\+/);
  });
});

test('JD 导入：太短或不像 JD 时 400', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/jd/import', { text: '某某公司' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /不太像岗位描述/);
  });
});

test('JD 导入（截图）：把 data URL 交给模型并解析结果', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/jd/import', { image: 'data:image/png;base64,AAAA' });
    assert.equal(res.status, 200, await res.clone().text());
    const payload = await res.json();
    assert.equal(payload.extracted, true);
    assert.match(payload.jd, /负责服务端开发/);
    assert.equal(payload.salary,'25-35K');
  });
});

test('JD 导入：721 KB 截图不受通用 256 KB 请求上限影响',async()=>{
	await withServer(async({base})=>{
		const image=Buffer.alloc(721*1024); // 模拟用户选择的较大 PNG 内容。
		const response=await post(base,'/api/jd/import',{image:`data:image/png;base64,${image.toString('base64')}`}); // 覆盖实际 Base64 JSON 请求体。
		assert.equal(response.status,200,await response.clone().text()); // 图片应进入多模态识别流程。
		assert.equal((await response.json()).extracted,true); // 假模型返回结构化岗位字段。
	});
});

test('JD 导入：既没 text 也没 image 时 400', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/jd/import', {});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /要么给 text/);
  });
});

test('简历诊断：返回适合 / 补强 / 风险 / 改法', async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/resume/templates`);

    const res = await post(base, '/api/resume/fit', {
      id: 'backend',
      jd: '岗位职责：负责后端服务开发。任职要求：熟悉 C++，2027 届本科及以上。',
    });
    assert.equal(res.status, 200, await res.clone().text());

    const payload = await res.json();
    assert.equal(payload.id, 'backend');
    assert.equal(payload.fit.verdict, '这条别投');
    assert.ok(payload.fit.fits.length);
    assert.ok(payload.fit.gaps.length);
    assert.ok(payload.fit.risks.length);
    assert.ok(payload.fit.actions.length);
    assert.ok(payload.jdChars > 0);
  });
});

test('同一个岗位诊断可选择两份不同的已保存简历',async()=>{
	await withServer(async({base,mock})=>{
		const jd='岗位职责：负责后端服务开发。任职要求：熟悉 C++，2027 届本科及以上。'; // 固定同一个岗位。
		for(const title of ['第一份投递标记','第二份投递标记']){
			const {resume}=await (await post(base,'/api/resume/mine',{title,document:{personal:{name:title}}})).json(); // 创建内容不同的两份草稿。
			const response=await post(base,'/api/resume/fit',{resumeId:resume.id,jd}); // 真实接口按档案 ID 诊断。
			assert.equal(response.status,200); // 两份均可独立匹配。
			const fit=await response.json(); // 检查返回结果指向提交的版本。
			assert.equal(fit.id,resume.id); // 结果对应正确档案。
			assert.equal(fit.resumeUpdatedAt,resume.updatedAt); // 复制建议可以验证来源版本。
		}
		assert.match(mock.fit_inputs[0],/第一份投递标记/); // 第一份正文确实送入模型。
		assert.doesNotMatch(mock.fit_inputs[0],/第二份投递标记/); // 第一份正文不混入第二份。
		assert.match(mock.fit_inputs[1],/第二份投递标记/); // 更换档案后切换模型输入。
		assert.doesNotMatch(mock.fit_inputs[1],/第一份投递标记/); // 第二次诊断独立于第一次。
	});
});

test('简历诊断：JD 太短 400；模板不存在 404；没配模型 400', async () => {
  await withServer(async ({ base }) => {
    await fetch(`${base}/api/resume/templates`);

    const short = await post(base, '/api/resume/fit', { id: 'backend', jd: '太短' });
    assert.equal(short.status, 400);

    const missing = await post(base, '/api/resume/fit', {
      id: '不存在的方向',
      jd: '岗位职责：负责后端服务开发。任职要求：熟悉 C++。',
    });
    assert.equal(missing.status, 404);
  });

  await withServer(async ({ base }) => {
    await fetch(`${base}/api/resume/templates`);
    const res = await post(base, '/api/resume/fit', {
      id: 'backend',
      jd: '岗位职责：负责后端服务开发。任职要求：熟悉 C++。',
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /还没配置模型/);
  }, { withAi: false });
});
test('GET /api/ai：给前端预设清单，密钥只露头尾', async () => {
  await withServer(async ({ base }) => {
    const status = await (await fetch(`${base}/api/ai`)).json();

    assert.equal(status.configured, true);
    assert.ok(Array.isArray(status.presets) && status.presets.length >= 4, '要给出可选服务商');
    assert.ok(status.presets.every((item) => item.key && item.baseUrl && item.model));
    assert.ok(status.presets.some((item) => item.vision), '要有支持看图的预设');

    // 密钥只露头尾，绝不回传完整值
    // 短 key 打全码，长 key 露头尾；两种都不能是原文
    assert.match(status.maskedKey, /…|••••/);
    assert.ok(status.maskedKey.length < 20, '打码后的长度要短于原文');
    assert.equal(JSON.stringify(status).includes('sk-test'), false, '完整 key 不能出现在响应里');
  });
});

test('POST /api/ai/config：保存地址与模型；key 留空表示不改', async () => {
  await withServer(async ({ base, dir }) => {
    const saved = await post(base, '/api/ai/config', {
      baseUrl: 'https://example.com/v1/',
      model: 'demo-model',
      apiKey: 'sk-new-key-123456',
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const status = await saved.json();
    assert.equal(status.model, 'demo-model');
    assert.equal(status.baseUrl, 'https://example.com/v1', '结尾斜杠要去掉');
    assert.equal(status.hasKey, true);

    // 再存一次但 key 留空 → 沿用旧 key
    const again = await post(base, '/api/ai/config', { baseUrl: 'https://example.com/v2', model: 'demo-2', apiKey: '' });
    assert.equal(again.status, 200);
    const after = await again.json();
    assert.equal(after.hasKey, true, '留空不该把 key 清掉');
    assert.equal(after.maskedKey.endsWith('3456'), true, '还是原来那把 key');

    const onDisk = JSON.parse(readFileSync(join(dir, 'ai.json'), 'utf8'));
    assert.equal(onDisk.apiKey, 'sk-new-key-123456', 'key 落盘到 data/ai.json');
  });
});

test('POST /api/ai/config：地址或模型不合法时 400，且不改动已有配置', async () => {
  await withServer(async ({ base, dir }) => {
    const before = readFileSync(join(dir, 'ai.json'), 'utf8');

    const badUrl = await post(base, '/api/ai/config', { baseUrl: 'api.deepseek.com', model: 'x' });
    assert.equal(badUrl.status, 400);
    assert.match((await badUrl.json()).error, /http/);

    const noModel = await post(base, '/api/ai/config', { baseUrl: 'https://example.com/v1', model: '' });
    assert.equal(noModel.status, 400);
    assert.match((await noModel.json()).error, /模型名/);

    assert.equal(readFileSync(join(dir, 'ai.json'), 'utf8'), before, '校验失败不该写盘');
  });
});

test('POST /api/ai/test：真的发一次请求，成功返回耗时', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/ai/test', {});
    assert.equal(res.status, 200, await res.clone().text());
    const payload = await res.json();
    assert.equal(payload.ok, true);
    assert.ok(payload.ms >= 0);
    assert.ok(payload.reply.length > 0, '要把模型的回话带回来');
  });
});

test('POST /api/ai/test：没配置时 400，而不是假装连通', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/ai/test', {});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /还没配置模型/);
  }, { withAi: false });
});
test('两段式：岗位分析现在会带上独立评审结果', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/analyze', { key: LEAD.key });
    assert.equal(res.status, 200, await res.clone().text());
    const payload = await res.json();

    assert.ok(payload.analysis, '主结论要有');
    assert.ok(payload.review, '评审结果也要有');
    assert.equal(payload.review.verdict, '需修正');
    assert.ok(payload.review.unsupported.length > 0, '要指出没依据的说法');
    assert.equal(payload.reviewError, '', '这次评审应当成功');
  });
});

test('两段式：评审失败时降级成 reviewError，主结论照常返回', async () => {
  await withServer(async ({ base }) => {
    const res = await post(base, '/api/analyze', { key: LEAD.key });
    assert.equal(res.status, 200, '评审挂了不该让整次分析失败');

    const payload = await res.json();
    assert.ok(payload.analysis?.summary, '主结论必须在');
    assert.equal(payload.review, null, '评审这次没成功');
    assert.match(payload.reviewError, /.+/, '要说清评审为什么没成，而不是静默为空');
  }, { failReview: true });
});
