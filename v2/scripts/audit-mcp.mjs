/**
 * scripts/audit-mcp.mjs —— 把 MCP 的八个工具逐个真调一遍。
 *
 * 单测（test/mcp.test.mjs）验的是协议层：初始化、通知不回复、错误码。
 * 这个脚本验的是**每个工具真的能干活**——参数对不对、返回内容像不像人话。
 *
 *   node scripts/audit-mcp.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, '..', 'bin', 'jobdesk.mjs');

const dir = mkdtempSync(join(tmpdir(), 'jobdesk-mcp-audit-'));
writeFileSync(
  join(dir, 'jobs.json'),
  JSON.stringify([
    { 公司: '示例甲', 岗位: 'C++ 后端实习', 城市: '南京', 链接: 'https://example.com/1' },
    { 公司: '示例乙', 岗位: '校招后端（2028 届）', 城市: '上海', 链接: 'https://example.com/2' },
  ]),
  'utf8',
);

const env = { ...process.env, JOBDESK_DATA: dir, NO_COLOR: '1' };

// 画像：没有它 match / resume 会明确报「还没有画像」——那条也验一次，然后补上画像再验正常路径
const profile = {
  headline: 'C++ 后端',
  skills: ['C++17', 'Linux', 'epoll', '多线程', 'PostgreSQL', 'RPC'],
  projects: [{ name: 'RPC 框架', stack: ['C++', 'muduo'], bullets: ['实现连接池与异步回调', '处理 TCP 粘包', '压测 16623 QPS'] }],
  constraints: { graduationYear: 2028, availableFrom: '2027-01', months: 6, cities: ['南京'] },
};

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${args.join(' ')} → ${code}\n${out}`))));
  });
}

/** 起一个 MCP 会话，串行发请求，按 id 收结果。 */
function startMcp() {
  const child = spawn(process.execPath, [BIN, 'mcp'], { env });
  let buffer = '';
  const waiters = new Map();

  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const waiter = waiters.get(message.id);
      if (waiter) {
        waiters.delete(message.id);
        waiter(message);
      }
    }
  });

  let nextId = 1;
  return {
    send(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        waiters.set(id, resolve);
        setTimeout(() => reject(new Error(`${method} 超时`)), 60000);
      });
    },
    close: () => child.kill(),
  };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✔' : '  ✖'} ${name}${detail ? `  ${detail}` : ''}`);
}

await runCli(['import', join(dir, 'jobs.json')]);

const mcp = startMcp();
try {
  const init = await mcp.send('initialize', { protocolVersion: '2025-06-18' });
  check('initialize', init.result?.serverInfo?.name === 'jobdesk');

  const list = await mcp.send('tools/list');
  check('tools/list', list.result.tools.length === 8, `${list.result.tools.length} 个工具`);

  const jobs = await mcp.send('tools/call', { name: 'jobdesk_jobs', arguments: { limit: 5 } });
  const jobsText = jobs.result.content[0].text;
  check('jobdesk_jobs', /示例甲/.test(jobsText), jobsText.split('\n')[2]?.slice(0, 40));

  const add = await mcp.send('tools/call', { name: 'jobdesk_add', arguments: { company: '示例丙', title: '服务端实习', city: '杭州' } });
  check('jobdesk_add', /已记入收件箱/.test(add.result.content[0].text));

  const addBad = await mcp.send('tools/call', { name: 'jobdesk_add', arguments: { company: '只有公司' } });
  check('jobdesk_add 缺参数', addBad.result?.isError === true, '返回 isError 而不是崩');

  const today = await mcp.send('tools/call', { name: 'jobdesk_today', arguments: {} });
  check('jobdesk_today', typeof today.result.content[0].text === 'string');

  const jd = '任职要求：熟悉 C++17、Linux、epoll、多线程，熟悉 PostgreSQL；有 RPC 经验优先。';

  // 先验「没有画像」的报错是否清楚 —— 新用户第一件事就撞这个
  const noProfile = await mcp.send('tools/call', { name: 'jobdesk_match', arguments: { index: 1, jd } });
  check('jobdesk_match 无画像时报错清楚', noProfile.result?.isError === true, noProfile.result?.content?.[0]?.text);

  writeFileSync(join(dir, 'profile.json'), JSON.stringify(profile), 'utf8');

  const match = await mcp.send('tools/call', { name: 'jobdesk_match', arguments: { index: 1, jd } });
  const matchText = match.result.content[0].text;
  check('jobdesk_match', /覆盖 \d+\/\d+/.test(matchText), JSON.stringify(matchText).slice(0, 160));

  const resume = await mcp.send('tools/call', { name: 'jobdesk_resume', arguments: { index: 1, maxBullets: 2 } });
  const resumeText = resume.result.content[0].text;
  check('jobdesk_resume', /#/.test(resumeText) && /RPC 框架/.test(resumeText), `${resumeText.split('\n').length} 行`);

  const apply = await mcp.send('tools/call', { name: 'jobdesk_apply', arguments: { index: 2 } });
  check('jobdesk_apply', /已记为已投/.test(apply.result.content[0].text));

  const unknown = await mcp.send('tools/call', { name: 'jobdesk_nope', arguments: {} });
  check('未知工具走 JSON-RPC 错误码', unknown.error?.code === -32602);

  // scan 会打网络，放最后；失败也算发现
  const scan = await mcp.send('tools/call', { name: 'jobdesk_scan', arguments: { only: ['meituan'] } });
  check('jobdesk_scan（只跑美团）', /本轮|新增/.test(scan.result.content[0].text), scan.result.content[0].text.split('\n').pop());
} finally {
  mcp.close();
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);