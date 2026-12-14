import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `jobdesk open` 是桌面快捷方式 / 单文件 exe 的唯一入口，要处理两种状态：
 *   1. 服务没起 → 起一个，再开浏览器
 *   2. 服务已经在跑 → 只开浏览器，绝不再起第二个
 *
 * 第 2 条曾经退化过：直接 `serve --open` 时端口被占用会报错退出，
 * 而快捷方式的窗口是最小化的 —— 用户看到的就是「双击没反应」。
 *
 * ⚠️ 必须用异步 spawn，不能用 spawnSync：假服务跑在本进程里，
 * spawnSync 会阻塞事件循环，子进程的探测请求永远等不到应答。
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

/**
 * 收掉 open 起的那个 detached 服务。
 *
 * open 是「起一个后台服务然后自己退出」，所以测试留下的子进程必须主动清理 ——
 * 否则 CI 上那个 detached 进程会让 job 一直挂着（真踩过一次，node 22 卡了 3 分钟）。
 */
function killPort(port) {
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
      const line = out.split(/\r?\n/).find((row) => new RegExp(`:${port}\\s`).test(row) && /LISTENING/.test(row));
      const pid = line?.trim().split(/\s+/).pop();
      if (pid) execFileSync('taskkill', ['/PID', pid, '/F'], { stdio: 'ignore' });
    } catch {
      /* 没起成或已被回收 */
    }
    return;
  }

  // Linux/macOS：按命令行里的端口找人，别误杀别的 node
  try {
    execFileSync('pkill', ['-f', `serve --port ${port}`], { stdio: 'ignore' });
  } catch {
    /* pkill 没有匹配项时退出码非 0，正常 */
  }
}

test('open：检测到服务已在跑时，直接成功退出并打印地址', async () => {
  const { dir, cleanup } = tempData();
  // 新旧后台都能探活，但只有兼容服务可以复用。
  let compatible=false;
  const server = createServer((req, res) => {
    if (req.url === '/api/ping') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ok:true,applicationTrash:compatible}));
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const outdated=await runCli(['open','--port',String(port)],{JOBDESK_DATA:dir,JOBDESK_NO_BROWSER:'1'});
    assert.equal(outdated.code,1);
    assert.match(outdated.stderr,/后台版本过旧/);
    compatible=true;

    const result = await runCli(['open', '--port', String(port)], { JOBDESK_DATA: dir, JOBDESK_NO_BROWSER: '1' });

    assert.equal(result.code, 0, `open 应成功退出：${result.stderr}`);
    assert.match(result.stdout, /已在运行/, '应识别出服务已在跑，而不是再起一个');
    assert.match(result.stdout, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

// 这条测的是 Windows 上「双击便携版」的首次运行；Linux CI 上起不了同形态的服务，跳过。
const testWindowsOnly = process.platform === 'win32' ? test : test.skip;

testWindowsOnly('open：数据目录还不存在时（全新机器 / 刚下载的 exe）要自己建出来', async () => {
  const { dir, cleanup } = tempData();
  const port = 5190 + (process.pid % 50);
  try {
    // 指向一个还不存在的子目录，模拟第一次运行
    const fresh = join(dir, 'data-not-created-yet');
    const result = await runCli(['open', '--port', String(port)], { JOBDESK_DATA: fresh, JOBDESK_NO_BROWSER: '1' });

    assert.equal(result.code, 0, `首次运行不该失败：${result.stderr}`);
    assert.ok(existsSync(fresh), '应该把数据目录建出来');
    assert.ok(existsSync(join(fresh, 'serve.log')), '日志文件要能写');
  } finally {
    killPort(port);
    cleanup();
  }
});
