#!/usr/bin/env node
/**
 * scripts/build-exe.mjs —— 把 jobdesk 打成单文件 exe（Windows）。
 *
 * 为什么需要它：现在要用得先装 Node、再双击快捷方式；快捷方式还得绕开 .cmd 的
 * 「未知发布者」。打成一个 exe 之后，这些全没了 —— 双击就是软件。
 *
 * 三步：
 *   1. **bundle** —— SEA 只能跑单文件，而我们有 30+ 个模块互相 import
 *      （实测：SEA 里相对 import 直接报错，不是猜测）。用 esbuild 打成一个文件。
 *      必须是 **CJS**：SEA 把内嵌入口当 CommonJS 执行，ESM 的 import 会直接报
 *      「Cannot use import statement outside a module」。
 *   2. **blob** —— `node --experimental-sea-config` 生成内嵌资源包，
 *      `web/` 下的前端文件以 assets 形式塞进去（否则 exe 起来是白屏）。
 *   3. **inject** —— 复制 node.exe，用 postject 把 blob 注入并打上 fuse 标记。
 *
 * 两个构建依赖（都不进 package.json，运行时仍然零依赖）：
 *   esbuild、postject —— 用 npx 临时拉取，只需联网一次。
 *
 * 用法：node scripts/build-exe.mjs [--out release/jobdesk.exe]
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFrontendAssets } from './frontend-assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BUILD = join(ROOT, 'build');
const FRONTEND_DIR = join(BUILD, 'frontend');

const outFlag = process.argv.indexOf('--out');
const OUT = outFlag > 0 ? resolve(process.argv[outFlag + 1]) : join(ROOT, 'release', 'jobdesk.exe');

/** 前端文件：必须内嵌，否则 exe 里没有 web/ 目录。 */
const WEB_ASSETS = ['index.html', 'app.js', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'sw.js'];

const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function step(label, fn) {
  const started = Date.now();
  process.stdout.write(`  ${label} … `);
  const result = fn();
  console.log(`done (${Date.now() - started}ms)`);
  return result;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', ...options });
}

console.log('\n打包 jobdesk.exe\n');

mkdirSync(BUILD, { recursive: true });
rmSync(join(BUILD, 'sea-prep.blob'), { force: true });
step('构建 Vue 前端', () => {
  run('npm', ['run', 'build'], { shell: true });
});
const FRONTEND_ASSETS = listFrontendAssets(FRONTEND_DIR);
if (!FRONTEND_ASSETS.includes('index.html')) throw new Error('Vue 前端构建未生成 index.html');

// ── 1. bundle ────────────────────────────────────────────────
const bundlePath = join(BUILD, 'jobdesk.bundle.cjs');
step('打 bundle（esbuild）', () => {
  run('npx', ['--yes', 'esbuild', 'bin/jobdesk.mjs', '--bundle', '--platform=node', '--format=cjs', '--target=node22', `--outfile=${bundlePath}`], {
    shell: true,
  });
});
const bundleSize = statSync(bundlePath).size;

// ── 2. blob（含前端资源）─────────────────────────────────────
const seaConfig = {
  main: bundlePath,
  output: join(BUILD, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
  // 键名就是 server.mjs 里 readWebFile(name) 传的名字
  assets: Object.fromEntries([
    ...WEB_ASSETS.map((name) => {
      const file = join(ROOT, 'web', name);
      if (!existsSync(file)) throw new Error(`缺少前端文件：web/${name}`);
      return [name, file];
    }),
    ...FRONTEND_ASSETS.map((name) => [`vue:${name}`, join(FRONTEND_DIR, name)]),
  ]),
};
const seaConfigPath = join(BUILD, 'sea-config.json');
writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

step(`生成 SEA blob（内嵌 ${WEB_ASSETS.length} 个旧版文件和 ${FRONTEND_ASSETS.length} 个 Vue 文件）`, () => {
  run(process.execPath, ['--experimental-sea-config', seaConfigPath]);
});

// ── 3. 复制 node.exe 并注入 ──────────────────────────────────
mkdirSync(dirname(OUT), { recursive: true });
step('复制 node.exe', () => {
  copyFileSync(process.execPath, OUT);
});

step('注入 blob（postject）', () => {
  run('npx', ['--yes', 'postject', OUT, 'NODE_SEA_BLOB', join(BUILD, 'sea-prep.blob'), '--sentinel-fuse', FUSE], { shell: true });
});

const exeSize = statSync(OUT).size;
console.log(`\n  ${OUT}`);
console.log(`  exe ${(exeSize / 1024 / 1024).toFixed(1)} MB（bundle ${(bundleSize / 1024).toFixed(0)} KB）\n`);

// ── 4. 冒烟：真跑三条命令 ────────────────────────────────────
const smokeDir = join(BUILD, 'smoke-data');
rmSync(smokeDir, { recursive: true, force: true });
process.stdout.write('  冒烟测试 … ');
try {
  const env = { ...process.env, JOBDESK_DATA: smokeDir };
  const help = run(OUT, ['--help'], { env });
  if (!help.includes('jobdesk')) throw new Error('--help 输出不对');
  const demo = run(OUT, ['demo'], { env });
  if (!demo.includes('演示岗位池')) throw new Error('demo 没跑起来');
  const check = run(OUT, ['check'], { env });
  if (!check.includes('不变量')) throw new Error('check 没跑起来');
  console.log('三件事都对（--help / demo / check）\n');
} catch (error) {
  console.log('失败\n');
  console.error(String(error?.stderr ?? error?.message ?? error).slice(0, 600));
  process.exit(1);
} finally {
  rmSync(smokeDir, { recursive: true, force: true });
}

console.log('  下一步：双击这个 exe 就是命令行；网页用  jobdesk.exe open\n');
console.log('  注意：exe 是本地构建的、没有签名。Windows 不会因为签名拦你');
console.log('        （拦的是「从网上下载的文件」），但如果发给别人，可能触发 SmartScreen。\n');
void readFileSync;
