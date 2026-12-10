import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 单文件 exe 的「一致性」检查。
 *
 * 打包成 exe 之后，前端文件是从内嵌资源读的，磁盘上没有 web/ 目录。
 * 于是有一个很容易漏的失败模式：**给 server 加了一个静态文件，但忘了加到 build-exe 的
 * WEB_ASSETS 里** —— 代码跑得好好的，exe 一启动那个文件就 404（页面白屏或图标丢失）。
 *
 * 这里把两边的清单对齐，让 CI 直接拦住。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

/** server.mjs 里的静态白名单：['/app.js', 'app.js'] → app.js */
function staticFiles() {
  const source = read('server.mjs');
  const block = /const STATIC = new Map\(\[([\s\S]*?)\]\);/.exec(source);
  assert.ok(block, 'server.mjs 里应该有 STATIC 白名单');
  const files = [...block[1].matchAll(/\['[^']+',\s*'([^']+)'\]/g)].map((m) => m[1]);
  assert.ok(files.length >= 4, `解析出的静态文件太少：${files.length}`);
  return [...new Set(files)];
}

/** build-exe.mjs 里要内嵌的前端文件。 */
function embeddedFiles() {
  const source = read('scripts/build-exe.mjs');
  const list = /const WEB_ASSETS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(list, 'build-exe.mjs 里应该有 WEB_ASSETS');
  return [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** build-portable.mjs 里要复制到 node.exe 旁边的前端文件。 */
function portableFiles() {
  const source = read('scripts/build-portable.mjs');
  const list = /const WEB_ASSETS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(list, 'build-portable.mjs 里应该有 WEB_ASSETS');
  return [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

test('两种打包方式的内嵌清单都要覆盖 server 的静态路由', () => {
  const served = staticFiles();
  for (const [label, files] of [['单文件 exe', embeddedFiles()], ['便携版', portableFiles()]]) {
    const missing = served.filter((name) => !files.includes(name));
    assert.deepEqual(missing, [], `${label} 缺这些前端文件：${missing.join(', ')}`);
  }
});

test('单文件 exe 的内嵌清单要覆盖 server 的全部静态路由', () => {
  const served = staticFiles();
  const embedded = embeddedFiles();
  const missing = served.filter((name) => !embedded.includes(name));
  assert.deepEqual(missing, [], `这些文件 server 会返回、但 exe 里没内嵌：${missing.join(', ')}`);
});

test('便携版与单文件 exe 都收集 Vue 构建资源', () => {
	const portable = read('scripts/build-portable.mjs');
	const executable = read('scripts/build-exe.mjs');
	assert.match(portable, /listFrontendAssets\(FRONTEND_DIR\)/);
	assert.match(portable, /join\(BUILD_DIR, 'web-vue'\)/);
	assert.match(executable, /listFrontendAssets\(FRONTEND_DIR\)/);
	assert.match(executable, /`vue:\$\{name\}`/);
});

test('内嵌清单里的文件都真实存在', () => {
  for (const name of embeddedFiles()) {
    assert.doesNotThrow(() => readFileSync(join(ROOT, 'web', name)), `web/${name} 不存在`);
  }
});

test('便携版构建必须是原子的：先暂存、冒烟、再替换', () => {
  const source = read('scripts/build-portable.mjs');

  // 构建期写暂存目录，正式目录只在最后 rename 一次
  assert.match(source, /const STAGING = /, '要有暂存目录');
  assert.match(source, /const BUILD_DIR = STAGING/, '构建期写暂存目录');
  // 替换动作收敛到一个可测的原子函数里（scripts/atomic-swap.mjs）
  assert.match(source, /atomicSwap\(STAGING, OUT, backup\)/, '冒烟通过后才换到正式目录');

  // 关键：不许一开始就把正式目录删掉。
  // 踩过的坑：清空后构建失败 → release/portable 只剩 node.exe，
  // 桌面快捷方式指向它 → 双击闪一下就没反应，且没有任何报错。
  const wipeFirst = /rmSync\(OUT[^)]*\)[\s\S]{0,200}?esbuild/.test(source);
  assert.equal(wipeFirst, false, '不能先清空正式目录再构建');
});

test('桌面启动脚本：纯 ASCII、指向便携版、由 cmd 开浏览器', () => {
  const cmd = read('求职工作台.cmd');

  // 中文注释会让 cmd 在 GBK 代码页下把批处理解析搞坏（真踩过：整份脚本报
  // "x 不是内部或外部命令"，一个字都没执行）。
  const nonAscii = [...cmd].filter((char) => char.charCodeAt(0) > 127);
  assert.equal(nonAscii.length, 0, `启动脚本必须是纯 ASCII，发现非 ASCII 字符：${nonAscii.slice(0, 5).join('')}`);

  // 指向便携版的两个文件
  assert.match(cmd, /release\\portable\\node\.exe/);
  assert.match(cmd, /release\\portable\\app\.cjs/);

  // 服务器与浏览器分工：open 只起服务，浏览器由 cmd 的 start 打开
  assert.match(cmd, /JOBDESK_NO_BROWSER=1/, 'open 只负责起服务');
  assert.match(cmd, /start "" "%URL%"/, '浏览器要由 cmd 打开（从隐藏进程 spawn 常常没有窗口）');
});

test('静态文件读取必须统一走 readWebFile（否则 exe 里会 ENOENT）', () => {
  const source = read('server.mjs');
  const directReads = [...source.matchAll(/readFileSync\(join\(WEB/g)];

  // 允许且只允许一处：readWebFile 内部的兜底读盘。
  // 任何别的地方直接读盘，打成 exe 后都会 ENOENT —— 那时没有 web/ 目录。
  assert.equal(directReads.length, 1, `直接读 WEB 目录的地方应只有 readWebFile 内部一处，实际 ${directReads.length} 处`);

  const fnStart = source.indexOf('async function readWebFile');
  const directAt = source.indexOf('readFileSync(join(WEB');
  assert.ok(fnStart > 0 && directAt > fnStart, '唯一那处读盘必须在 readWebFile 里');

  // 请求处理里必须调用 readWebFile
  assert.match(source, /const content = await readWebFile\(file\)/, '静态响应要走 readWebFile');
});

test('import.meta.url 的失败要能兜住（CJS bundle 里它是 undefined）', () => {
  const server = read('server.mjs');
  assert.match(server, /try\s*\{[\s\S]{0,120}fileURLToPath\(import\.meta\.url\)/, 'server 里取 import.meta.url 必须在 try 里');

  const cli = read('bin/jobdesk.mjs');
  assert.match(cli, /selfScript/, 'CLI 起子进程时要能区分「脚本模式」与「exe 模式」');
});
