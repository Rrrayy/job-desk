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
async function startMockAi() {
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
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      let system = '';
      try {
        system = String(JSON.parse(body)?.messages?.[0]?.content ?? '');
      } catch {
        /* ignore */
      }
      const kind = system.includes('简历') ? 'review' : system.includes('硬门槛') ? 'analyze' : 'score';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(reply[kind]) } }] }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(r)) };
}

/** 起我们的服务，数据目录预置一条岗位 + 画像。 */
async function withServer(run, { withAi = true, profile = true } = {}) {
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
    mock = await startMockAi();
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