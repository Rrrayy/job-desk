import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `jobdesk open` 是桌面快捷方式唯一的入口，它要处理两种状态：
 *   1. 服务没起 → 起一个，再开浏览器
 *   2. 服务已经在跑 → 只开浏览器，绝不再起第二个
 *
 * 第 2 条曾经退化过：直接 `serve --open` 时端口被占用会报错退出，
 * 而快捷方式的窗口是最小化的 —— 用户看到的就是「双击没反应」。
 *
 * ⚠️ 这里必须用异步 spawn 而不是 spawnSync：假服务跑在本进程里，
 * spawnSync 会阻塞事件循环，子进程的探测请求永远等不到应答，测试会挂到超时。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'bin', 'jobdesk.mjs');

function tempData() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-open-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** 跑一次 CLI，收集 stdout/stderr 与退出码。 */
function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), 15000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('open：检测到服务已在跑时，直接成功退出并打印地址', async () => {
  const { dir, cleanup } = tempData();
  // 一个假的「已在运行」服务：只要 /api/state 返回 200
  const server = createServer((req, res) => {
    if (req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const result = await runCli(['open', '--port', String(port)], { JOBDESK_DATA: dir, JOBDESK_NO_BROWSER: '1' });

    assert.equal(result.code, 0, `open 应成功退出：${result.stderr}`);
    assert.match(result.stdout, /已在运行/, '应识别出服务已在跑，而不是再起一个');
    assert.match(result.stdout, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});