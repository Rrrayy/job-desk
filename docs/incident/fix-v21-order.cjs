/**
 * fix-v21-order.cjs —— 把「岗位」从导航第 2 位挪到最后，保留 1-6 快捷键不变。
 *
 * 为什么：v2.1 初版把「岗位」插在今日之后并占了 hint='2'，于是把**看板**的快捷键
 * 从 2 挤到 3。`docs/ARCHITECTURE-v1.0.0.md:1029` 明确写着「现有 ⌘K/⌘Z/⌘Y/Esc/J/N/1-6」，
 * 这是已文档化的行为，静默改掉属于破坏性变更（App.test.tsx 的「快捷键 2 能切到看板」
 * 就是它的护栏，报超时正是这个原因）。
 *
 * 改法：岗位放在简历之后，hint='7'。1=今日 2=看板 3=列表 4=日历 5=复盘 6=简历 全部不变。
 *
 * 用法（仓库根）：
 *   node fix-v21-order.cjs            # 改顺序 + 跑 vitest/build/体积
 *   node fix-v21-order.cjs --no-build # 只改顺序
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const API = path.join(ROOT, 'app', 'src', 'lib', 'api.ts');

const NEXT_BLOCK = `export const VIEWS: Array<{ key: ViewKey; label: string; hint: string }> = [
  { key: 'today', label: '今日', hint: '1' },
  { key: 'board', label: '看板', hint: '2' },
  { key: 'list', label: '列表', hint: '3' },
  { key: 'calendar', label: '日历', hint: '4' },
  { key: 'insights', label: '复盘', hint: '5' },
  { key: 'resume', label: '简历', hint: '6' },
  // v2.1：「岗位」= 招聘信息流。放在最后是刻意的：1-6 是既有快捷键
  // （ARCHITECTURE-v1.0.0 §6.8 已文档化），新视图不抢占既有键位。
  { key: 'jobs', label: '岗位', hint: '7' },
];`;

const src = fs.readFileSync(API, 'utf8');
const start = src.indexOf('export const VIEWS');
const endMark = '\n];';
const end = src.indexOf(endMark, start);
if (start < 0 || end < 0) {
  console.error('✗ 找不到 VIEWS 块，脚本中止');
  process.exit(1);
}

const current = src.slice(start, end + endMark.length);
if (current === NEXT_BLOCK) {
  console.log('· VIEWS 已是目标顺序，跳过改写');
} else {
  fs.writeFileSync(API, src.slice(0, start) + NEXT_BLOCK + src.slice(end + endMark.length));
  console.log('✓ 已改 VIEWS：1-6 保持原键位，岗位移到最后（hint 7）');
}

// 自检：7 个 key 不重不漏，hint 是 1..7
const block = fs.readFileSync(API, 'utf8').slice(start, start + NEXT_BLOCK.length + 40);
const keys = [...block.matchAll(/key: '([a-z]+)'/g)].map((m) => m[1]);
const hints = [...block.matchAll(/hint: '(\d)'/g)].map((m) => m[1]);
const seen = new Set(keys);
if (seen.size !== 7 || hints.join('') !== '1234567') {
  console.error(`✗ 自检失败 keys=${keys.join(',')} hints=${hints.join('')}`);
  process.exit(1);
}
console.log(`✓ 自检通过：${keys.join(' → ')}｜hints ${hints.join(',')}`);

if (process.argv.includes('--no-build')) process.exit(0);

/* ------------------------------ 门禁 ------------------------------ */

const steps = [
  ['npx', ['vitest', 'run', '--silent'], 'vitest 全量测试'],
  ['npm', ['run', 'build'], '构建单文件产物'],
  ['node', ['scripts/check-bundle.mjs'], '体积红线'],
  ['node', ['scripts/tokenize-classes.mjs', '--check'], '类名 token 门禁'],
];

function run(cmd, args, label, attempt = 1) {
  console.log(`\n▶ ${label}（第 ${attempt} 次）...`);
  try {
    execFileSync(cmd, args, {
      cwd: path.join(ROOT, 'app'),
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: process.env,
    });
    console.log(`✓ ${label}`);
    return true;
  } catch (error) {
    // 构建失败常见原因是 esbuild 删临时文件被系统拒绝（环境问题，非代码问题）——重试 2 次
    if (label.includes('构建') && attempt < 3) {
      console.log(`  ↻ 构建失败，重试（疑似 esbuild 临时文件被占用）…`);
      return run(cmd, args, label, attempt + 1);
    }
    console.error(`✗ ${label} 失败`);
    return false;
  }
}

for (const [cmd, args, label] of steps) {
  if (!run(cmd, args, label)) {
    console.log('\n先修上面的失败项，再重新运行本脚本（幂等）。');
    process.exit(1);
  }
}

console.log('\n=== 全部门禁通过 ===');
console.log('可以提交：');
console.log('  git add -A app/src app/dist .gitignore feed');
console.log('  git commit -m "feat(jobs): 岗位情报流（网页直接看招聘信息，不再手动导表）；修本周投递把想投算进去"');
