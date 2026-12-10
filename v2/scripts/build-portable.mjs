#!/usr/bin/env node
/**
 * scripts/build-portable.mjs —— 「便携版」「不触发 SmartScreen」的打包方式。
 *
 * 为什么不继续用单文件 exe：SEA 的做法是**修改一份已签名的 node.exe**，
 * 签名因此损坏（`Get-AuthenticodeSignature` → NotSigned）。而「被篡改的签名二进制」
 * 恰好是杀毒软件最敏感的模式 —— 双击会弹「Windows 已保护你的电脑」。
 *
 * 便携版换一条路：**原封不动地放一份 node.exe**（OpenJS 签名完好），
 * 旁边放打包好的 app.cjs 和 web/。双击的是签名正常的 node.exe，系统不拦。
 *
 * 产出 release/portable/：
 *   node.exe     未修改副本（签名 Valid）
 *   app.cjs      esbuild 打的单文件（CJS）
 *   web/         前端 6 个文件
 *   jobdesk.cmd  命令行入口（可选，双击不会闪黑框的方式见 README）
 *
 * 用法：node scripts/build-portable.mjs
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto'; // 给仍被占用的旧版留独立备份路径。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { atomicSwap } from './atomic-swap.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFrontendAssets } from './frontend-assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
/** 正式目录：桌面快捷方式指向这里。 */
const OUT = join(ROOT, 'release', 'portable');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const ZIP = join(ROOT, 'release', `jobdesk-${VERSION}-win-x64.zip`);
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

/** 前端文件：便携版里以真实目录形式放在 node.exe 旁边。 */
const WEB_ASSETS = ['index.html', 'app.js', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'sw.js'];

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', ...options });
}

function step(label, fn) {
  const started = Date.now();
  process.stdout.write(`  ${label} … `);
  fn();
  console.log(`done (${Date.now() - started}ms)`);
}

console.log('\n打包便携版（node.exe 签名保持完好）\n');

step('构建 Vue 前端', () => {
  run('npm', ['run', 'build'], { shell: true });
});
const FRONTEND_DIR = join(ROOT, 'build', 'frontend');
const FRONTEND_ASSETS = listFrontendAssets(FRONTEND_DIR);
if (!FRONTEND_ASSETS.includes('index.html')) throw new Error('Vue 前端构建未生成 index.html');

// 先在临时目录里完整构建 + 冒烟，成功后才替换正式目录。
// 为什么：直接清空 release/portable 再构建，一旦中途失败（文件被占用、npx 拉不到），
// 留下的就是「node.exe 在、app.cjs 没了」的半成品 —— 而桌面快捷方式指向这里，
// 双击只会闪一下窗口，看着像「没反应」。这个坑真踩过。
const STAGING = join(ROOT, 'release', 'portable.tmp');
rmSync(STAGING, { recursive: true, force: true });
mkdirSync(STAGING, { recursive: true });

// 构建阶段全部写 STAGING，冒烟通过后才换到 OUT
const BUILD_DIR = STAGING;
const builtAt = new Date();

// ── 1. bundle（CJS，便于直接 node app.cjs 运行）────────────────
const appPath = join(BUILD_DIR, 'app.cjs');
step('打 bundle（esbuild）', () => {
  run('npx', [
    '--yes', 'esbuild', 'bin/jobdesk.mjs',
    '--bundle', '--platform=node', '--format=cjs', '--target=node22',
    // CJS 里 import.meta.url 是 undefined，把「自己所在的目录」用 __dirname 注入进去，
    // server.mjs 就能在 app.cjs 旁边找到 web/。
    // 注意：banner 里带空格和分号，经 shell 传递必须整体加引号，否则会被拆成多个参数。
    '--banner:js="globalThis.__jobdeskBundleDir = __dirname;"',
    `--outfile=${appPath}`,
  ], { shell: true });
});

// ── 2. 复制前端 ───────────────────────────────────────────────
step(`复制前端（${WEB_ASSETS.length} 个文件）`, () => {
  const webDir = join(BUILD_DIR, 'web');
  mkdirSync(webDir, { recursive: true });
  for (const name of WEB_ASSETS) {
    const source = join(ROOT, 'web', name);
    if (!existsSync(source)) throw new Error(`缺少前端文件：web/${name}`);
    const target = join(webDir, name);
    copyFileSync(source, target);
    utimesSync(target, builtAt, builtAt); // 发行文件时间必须反映本次构建，而不是源文件旧时间。
  }
});

step(`复制 Vue 前端（${FRONTEND_ASSETS.length} 个文件）`, () => {
	const frontend_dir = join(BUILD_DIR, 'web-vue');
	for (const name of FRONTEND_ASSETS) {
		const target = join(frontend_dir, ...name.split('/'));
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(join(FRONTEND_DIR, ...name.split('/')), target);
		utimesSync(target, builtAt, builtAt);
	}
});

// ── 3. 复制 node.exe（不动它，签名因此有效）───────────────────
const nodePath = join(BUILD_DIR, 'node.exe');
step('复制 node.exe（不修改，签名保持有效）', () => {
  copyFileSync(process.execPath, nodePath);
  utimesSync(nodePath, builtAt, builtAt); // 复制的运行时也要带上本次构建时间。
});

// ── 4. 命令行入口（方便手动跑，不依赖快捷键）───────────────────
writeFileSync(
  join(BUILD_DIR, 'jobdesk.cmd'),
  ['@echo off', 'rem 便携版入口：用同目录的 node.exe 跑 app.cjs', '"%~dp0node.exe" "%~dp0app.cjs" %*', ''].join('\r\n'),
  'utf8',
);

const mb = (file) => (statSync(file).size / 1024 / 1024).toFixed(1);
console.log(`  暂存目录 ${STAGING}`);
console.log(`  node.exe ${mb(nodePath)} MB · app.cjs ${(statSync(appPath).size / 1024).toFixed(0)} KB · web/ ${WEB_ASSETS.length} 个旧版文件 + ${FRONTEND_ASSETS.length} 个 Vue 文件\n`);

// ── 5. 冒烟 ──────────────────────────────────────────────────
const smokeDir = join(ROOT, 'build', 'portable-smoke');
rmSync(smokeDir, { recursive: true, force: true });
process.stdout.write('  冒烟测试 … ');
try {
  const env = { ...process.env, JOBDESK_DATA: smokeDir };
  const help = run(nodePath, [appPath, '--help'], { env });
  if (!help.includes('jobdesk')) throw new Error('--help 输出不对');
  const demo = run(nodePath, [appPath, 'demo'], { env });
  if (!demo.includes('演示岗位池')) throw new Error('demo 没跑起来');
  const check = run(nodePath, [appPath, 'check'], { env });
  if (!check.includes('不变量')) throw new Error('check 没跑起来');
  console.log('三件事都对（--help / demo / check）\n');
} catch (error) {
  console.log('失败\n');
  console.error(String(error?.stderr ?? error?.message ?? error).slice(0, 600));
  rmSync(STAGING, { recursive: true, force: true });
  console.error(`\n  构建失败，正式目录未改动（release/portable 保持原样）。\n`);
  process.exit(1);
} finally {
  rmSync(smokeDir, { recursive: true, force: true });
}

// ── 6. 冒烟通过，原子替换正式目录 ────────────────────────────
process.stdout.write('  替换正式目录 … ');
const backup=join(ROOT,'release',`portable.rollback-${randomUUID()}`); // 下次构建可以继续使用独立的备份位置。
const swapped = atomicSwap(STAGING, OUT, backup);
if (!swapped.ok) {
  console.log('失败');

  const detail = String(swapped.error?.message ?? swapped.error);
  // Windows 下最常见的原因：应用正在运行，node.exe 被锁住，整个目录改不了名。
  // 原始错误是 EPERM，完全看不出该做什么，所以单独翻译一遍。
  if (/EPERM|EBUSY|EACCES/.test(detail)) {
    console.error('\n  便携版可能正在运行（node.exe 被占用，Windows 不允许替换）。');
    console.error('  先关掉正在跑的 jobdesk（或任务管理器结束 node.exe），再重新打包。');
  } else {
    console.error(detail.slice(0, 400));
  }
  console.error(swapped.moved ? '  已回滚到上一次可用的版本。\n' : '  正式目录未改动，仍是上一次可用的版本。\n');
  process.exit(1);
}
console.log('done');
if(swapped.backupRetained) console.log(`  旧版文件仍被占用，备份保留在 ${backup}。`); // 明确报告延后清理。

// 便携版与发布压缩包必须来自同一次成功构建；先写临时 zip，再替换正式文件。
process.stdout.write('  生成发布压缩包 … ');
const ZIP_TMP = `${ZIP}.tmp.zip`;
rmSync(ZIP_TMP, { force: true });
try {
  const archiveArgs = process.platform === 'win32'
    ? ['-a', '-c', '-f', ZIP_TMP, ...readdirSync(OUT)]
    : ['--force-local', '-a', '-c', '-f', ZIP_TMP, ...readdirSync(OUT)];
  run(TAR, archiveArgs, { cwd: OUT });
  rmSync(ZIP, { force: true });
  renameSync(ZIP_TMP, ZIP);
  console.log(`done（${(statSync(ZIP).size / 1024 / 1024).toFixed(1)} MB）`);
} catch (error) {
  rmSync(ZIP_TMP, { force: true });
  console.log('失败');
  console.error(String(error?.stderr ?? error?.message ?? error).slice(0, 600));
  console.error('  便携版已更新，但发布压缩包未生成；修复打包问题后重跑 build:portable。');
  process.exit(1);
}

console.log(`\n  ${OUT}\n  ${ZIP}`);
console.log('  桌面快捷方式这样设（三个都要对）：');
console.log(`    目标     ${join(OUT, 'node.exe')}`);
console.log(`    参数     "${join(OUT, 'app.cjs')}" open`);
console.log(`    起始位置 ${ROOT}        ← 数据目录取 .\\data，这里才是你现有的投递`);
console.log('\n  双击的是签名完好的 node.exe，Windows 不会弹「已保护你的电脑」。\n');
