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
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'release', 'portable');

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

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// ── 1. bundle（CJS，便于直接 node app.cjs 运行）────────────────
const appPath = join(OUT, 'app.cjs');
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
  const webDir = join(OUT, 'web');
  mkdirSync(webDir, { recursive: true });
  for (const name of WEB_ASSETS) {
    const source = join(ROOT, 'web', name);
    if (!existsSync(source)) throw new Error(`缺少前端文件：web/${name}`);
    copyFileSync(source, join(webDir, name));
  }
});

// ── 3. 复制 node.exe（不动它，签名因此有效）───────────────────
const nodePath = join(OUT, 'node.exe');
step('复制 node.exe（不修改，签名保持有效）', () => {
  copyFileSync(process.execPath, nodePath);
});

// ── 4. 命令行入口（方便手动跑，不依赖快捷键）───────────────────
writeFileSync(
  join(OUT, 'jobdesk.cmd'),
  ['@echo off', 'rem 便携版入口：用同目录的 node.exe 跑 app.cjs', '"%~dp0node.exe" "%~dp0app.cjs" %*', ''].join('\r\n'),
  'utf8',
);

const mb = (file) => (statSync(file).size / 1024 / 1024).toFixed(1);
console.log(`\n  ${OUT}`);
console.log(`  node.exe ${mb(nodePath)} MB · app.cjs ${(statSync(appPath).size / 1024).toFixed(0)} KB · web/ ${WEB_ASSETS.length} 个文件\n`);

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
  process.exit(1);
} finally {
  rmSync(smokeDir, { recursive: true, force: true });
}

console.log('  桌面快捷方式这样设（三个都要对）：');
console.log(`    目标     ${nodePath}`);
console.log(`    参数     "${appPath}" open`);
console.log(`    起始位置 ${ROOT}        ← 数据目录取 .\\data，这里才是你现有的投递`);
console.log('\n  双击的是签名完好的 node.exe，Windows 不会弹「已保护你的电脑」。\n');