/**
 * scripts/mock-ai.mjs —— 本地假模型端点，只为验证 `jobdesk score` 的整条链路。
 *
 * 用途：没有 API key 时也能确认「配置 → 请求 → 解析 → 落盘 → 显示」都通。
 * 它返回固定内容，**不是模型**，不要拿它当真的求职建议。
 *
 *   node scripts/mock-ai.mjs 5199
 *   # 另开一个终端
 *   node bin/jobdesk.mjs ai --base http://127.0.0.1:5199/v1 --model mock --key test
 *   node bin/jobdesk.mjs score 964
 */

import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5199);

const reply = {
  verdict: '先补再投',
  summary: '方向对口，但这条 JD 把 Rust 写成了硬要求',
  why: [
    'JD 明确要求「熟悉 C++ 与 Linux 多线程」，画像里的 epoll 与线程池直接对得上',
    'JD 提到「分布式训练/推理服务」，RPC 与连接池的经历可以迁移',
  ],
  gaps: ['JD 要求 Rust，画像里没有；两周内补到能写小工具不现实，建议改成「了解 Rust 语法」再投'],
};

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    const isChat = req.method === 'POST' && String(req.url).endsWith('/chat/completions');
    console.log(`[mock-ai] ${req.method} ${req.url} ${isChat ? `(${body.length} B)` : ''}`);

    if (!isChat) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock-1',
        object: 'chat.completion',
        model: 'mock',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(reply) }, finish_reason: 'stop' }],
      }),
    );
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-ai] listening on http://127.0.0.1:${port}/v1  （假的，别当真）`);
});