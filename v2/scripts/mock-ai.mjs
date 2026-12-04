/**
 * scripts/mock-ai.mjs —— 本地假模型端点。
 *
 * 用途：没有 API key 时也能验证「配置 → 请求 → 解析 → 落盘 → 显示」整条链路。
 * 它按 system prompt 判断要哪种回复，返回固定内容 —— **不是模型**，别拿它当求职建议。
 *
 *   node scripts/mock-ai.mjs 5199
 *   # 另开一个终端
 *   node bin/jobdesk.mjs ai --base http://127.0.0.1:5199/v1 --model mock --key test
 *   node bin/jobdesk.mjs score 964
 */

import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 5199);

/** 打分（旧接口）。 */
const scoreReply = {
  verdict: '先补再投',
  summary: '方向对口，但这条 JD 把 Rust 写成了硬要求',
  why: [
    'JD 明确要求「熟悉 C++ 与 Linux 多线程」，画像里的 epoll 与线程池直接对得上',
    'JD 提到「分布式训练/推理服务」，RPC 与连接池的经历可以迁移',
  ],
  gaps: ['JD 要求 Rust，画像里没有；两周内补到能写小工具不现实，建议改成「了解 Rust 语法」再投'],
};

/** 岗位分析（新接口）。 */
const analyzeReply = {
  summary: '方向对口，但学历门槛卡住了，先别投',
  verdict: '暂不建议投递',
  gates: [
    { item: '硕士及以上', status: '未满足', note: 'JD 写明硕士及以上' },
    { item: '2027 届以前毕业', status: '待确认', note: 'JD 没写届别' },
  ],
  matrix: [
    { requirement: 'C++ 多线程', weight: '核心', evidence: '画像：epoll + 线程池', status: '已匹配', next: '' },
    { requirement: '编译原理基础', weight: '核心', evidence: '未提供', status: '真实缺口', next: '用 LLVM 写一个 pass 放 GitHub' },
    { requirement: '性能调优经验', weight: '加分', evidence: '画像提到 QPS 从 1k 到 4k', status: '表达缺口', next: '把压测方法和瓶颈定位写进 bullet' },
  ],
  fixes: [
    { kind: '调整表达', action: '把 QPS 提升那段写成「定位瓶颈 → 改连接复用 → 复测」' },
    { kind: '补证据', action: '给线程池项目加一页设计说明，放进简历链接' },
  ],
  strategy: '等硕士门槛放宽，或换本科可投的岗位；技术栈是够的。',
};

/** 简历审阅（新接口）。 */
const reviewReply = {
  summary: '网络编程这一块能立住，但项目描述没有把「决策」写出来',
  positioning: '后端方向',
  rewrites: [
    {
      original: '用 C++ 写了一个支持 epoll 的连接池，QPS 从 1k 提到 4k',
      suggested: '用 C++ 实现基于 epoll 的连接池：定位到原实现的重复注册开销后改为一次性注册，压测 QPS 从 1k 提升到 4k',
      evidence: '原简历该条 + 画像里的 epoll',
      boundary: '压测工具不是个人成果，别写成「我设计了压测框架」',
    },
    {
      original: '熟悉 Linux',
      suggested: '熟悉 Linux 常用排查手段（top / perf / strace），能定位连接数打满的问题',
      evidence: '画像：Linux 日常使用',
      boundary: '没有线上环境经验，不要写「线上故障排查」',
    },
  ],
  gaps: ['缺一个可点开的代码或文档链接'],
  opener: {
    short: '您好，我是某大学计算机专业本科生，做过一个 C++ 网络服务项目，想投后端实习。',
    full: '您好，我是某大学计算机专业本科生，方向是后端。做过一个 C++ 网络服务项目（连接复用 + 异步回调），也写过 Python 服务。想投贵校后端实习岗，方便的话我把项目说明发您看看。',
  },
};

/** 第二双眼睛：审计草稿（只审不改）。 */
const reviewerReply = {
  verdict: '需修正',
  unsupported: [{ claim: 'JD 写明硕士及以上', why: 'JD 里没有这句，是模型补出来的' }],
  overreach: [{ claim: '主导了 RPC 框架', why: '画像里写的是参与，不是主导' }],
  missed: [],
};

/** JD 识别（贴文字 / 截图都走它）。 */
const jdImportReply = {
  company: '示例公司',
  title: '后端开发实习生',
  city: '南京',
  jd: '岗位职责：负责服务端接口开发与性能优化。任职要求：熟悉 C++，了解 Redis，2027 届本科及以上。',
  hardRequirements: ['2027 届', '本科及以上'],
  keywords: ['C++', 'Redis'],
};

/** 简历 vs JD 诊断。 */
const fitReply = {
  summary: '技术栈对口，但届别不符，投了也会被筛',
  verdict: '这条别投',
  fits: [{ point: 'C++ 网络编程', where: '项目一第一条' }],
  gaps: [{ point: '技能栏没写 Redis', where: '技能栏', action: '把缓存用法补进技能栏，并注明用在哪个项目' }],
  risks: [{ point: '岗位要求 2027 届', why: '简历写 2028 届，HR 筛简历时会直接过滤' }],
  actions: [{ where: '项目一第一条', before: '实现了一个 C++ 网络服务', after: '参与实现基于事件循环的 C++ 网络服务，负责连接管理与回调调度模块' }],
};

function pickReply(systemText) {
  if (systemText.includes('独立评审者')) return { kind: 'reviewer', reply: reviewerReply };
  if (systemText.includes('招聘信息整理助手')) return { kind: 'jd-import', reply: jdImportReply };
  if (systemText.includes('现成的简历')) return { kind: 'fit', reply: fitReply };
  if (systemText.includes('简历')) return { kind: 'review', reply: reviewReply };
  if (systemText.includes('要求矩阵') || systemText.includes('硬门槛')) return { kind: 'analyze', reply: analyzeReply };
  return { kind: 'score', reply: scoreReply };
}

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

    let systemText = '';
    try {
      const parsed = JSON.parse(body);
      systemText = String(parsed?.messages?.[0]?.content ?? '');
    } catch {
      /* 不是 JSON 就按打分回复 */
    }

    const { kind, reply } = pickReply(systemText);
    console.log(`[mock-ai] 按 ${kind} 回复`);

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