import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { chat, AiError, PRESETS } from '../core/ai.mjs';
import { buildScoreMessages, parseScore } from '../core/score.mjs';

/**
 * 起一个真的 HTTP 服务扮演「OpenAI 兼容端点」。
 *
 * 为什么不用 stub 替换 fetch：`chat()` 里有 url 拼接、鉴权头、超时、错误分支，
 * 这些恰恰是最容易写错的部分。用一个真的本地服务，能同时验证请求形状与解析，
 * 而且不需要任何真实 key —— 也就不会有人为了跑测试去借别人的额度。
 */
function mockEndpoint(handler) {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const reply = handler({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.payload ?? {}));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolvePromise({ server, base: `http://127.0.0.1:${port}/v1`, close: () => server.close() });
    });
  });
}

const SCORE_PAYLOAD = {
  verdict: '投',
  summary: '方向对口，主要是 C++ 与网络编程',
  why: ['JD 要求 epoll 与 TCP/IP', '要求有分布式项目经验'],
  gaps: ['JD 提到 Kafka，画像里没有'],
};

test('打分链路：请求形状、鉴权头、返回值解析都走通（真 HTTP 服务）', async () => {
  let seen = null;
  const mock = await mockEndpoint((request) => {
    seen = request;
    return { payload: { choices: [{ message: { content: JSON.stringify(SCORE_PAYLOAD) } }] } };
  });

  try {
    const config = { baseUrl: mock.base, model: 'test-model', apiKey: 'sk-test' };
    const lead = { company: '示例公司', title: '后端开发实习生', city: '上海', kind: 'intern', url: 'https://example.com/1' };
    const content = await chat(config, buildScoreMessages(lead, '我会 C++ 与 epoll'), { json: true });
    const score = parseScore(content);

    assert.equal(score.verdict, '投');
    assert.equal(score.why.length, 2);
    assert.equal(score.gaps.length, 1);

    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.headers.authorization, 'Bearer sk-test');

    const payload = JSON.parse(seen.body);
    assert.equal(payload.model, 'test-model');
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    assert.equal(payload.messages[0].role, 'system');
    assert.match(payload.messages[1].content, /后端开发实习生/, '要带上岗位名');
    assert.match(payload.messages[1].content, /epoll/, '要带上画像');
  } finally {
    mock.close();
  }
});

test('端点地址末尾的斜杠不会拼出 //chat/completions', async () => {
  let seenUrl = null;
  const mock = await mockEndpoint((request) => {
    seenUrl = request.url;
    return { payload: { choices: [{ message: { content: '{}' } }] } };
  });
  try {
    await chat({ baseUrl: `${mock.base}/`, model: 'm' }, [{ role: 'user', content: 'hi' }]);
    assert.equal(seenUrl, '/v1/chat/completions');
  } finally {
    mock.close();
  }
});

test('没有 apiKey 时不发 Authorization 头（本地 Ollama 这类端点不需要）', async () => {
  let headers = null;
  const mock = await mockEndpoint((request) => {
    headers = request.headers;
    return { payload: { choices: [{ message: { content: '{}' } }] } };
  });
  try {
    await chat({ baseUrl: mock.base, model: 'm' }, [{ role: 'user', content: 'hi' }]);
    assert.equal(headers.authorization, undefined);
  } finally {
    mock.close();
  }
});

test('HTTP 500 会抛 AiError 且带上状态码', async () => {
  const mock = await mockEndpoint(() => ({ status: 500, payload: { error: 'boom' } }));
  try {
    await assert.rejects(
      () => chat({ baseUrl: mock.base, model: 'm', apiKey: 'k' }, [{ role: 'user', content: 'hi' }]),
      (error) => error instanceof AiError && error.status === 500,
    );
  } finally {
    mock.close();
  }
});

test('每个预设都带 baseUrl 与 model，不允许只写一半', () => {
  for (const [name, preset] of Object.entries(PRESETS)) {
    assert.ok(preset.baseUrl?.startsWith('http'), `${name} 缺 baseUrl`);
    assert.ok(preset.model, `${name} 缺 model`);
  }
});