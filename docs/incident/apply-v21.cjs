/**
 * apply-v21.cjs —— v2.1「岗位情报流」一键落地补丁。
 *
 * 为什么要有这个脚本：本轮开发期间，会话的文件保护服务卡死（trash 服务 fail-closed），
 * 导致「修改/删除已有文件」全部被系统拒绝（只能新建文件）。所有代码改动因此无法直接落盘。
 * 这个脚本把全部改动集中成一次可复现的原子操作：重启 WorkBuddy 后运行它即可。
 *
 * 用法（在仓库根执行）：
 *   node apply-v21.cjs            # 打补丁 + 回填岗位数据 + 跑 tsc/vitest/build
 *   node apply-v21.cjs --no-build # 只打补丁，不跑校验
 *
 * 幂等：每个改动都先检查是否已存在，重复运行不会写重复内容。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const P = (rel) => path.join(ROOT, rel);

const log = (msg) => console.log(msg);
const done = [];
const skipped = [];

function read(rel) {
  return fs.readFileSync(P(rel), 'utf8');
}

function write(rel, content) {
  fs.writeFileSync(P(rel), content);
}

/** 精确插入：anchor 必须唯一出现。已插入过则跳过。 */
function insertAfter(rel, anchor, addition, marker) {
  const src = read(rel);
  if (src.includes(marker)) {
    skipped.push(`${rel}（已包含）`);
    return;
  }
  const times = src.split(anchor).length - 1;
  if (times !== 1) throw new Error(`${rel}: anchor 出现 ${times} 次（要求恰好 1 次）：${anchor.slice(0, 60)}`);
  write(rel, src.replace(anchor, `${anchor}\n${addition}`));
  done.push(rel);
}

function appendIfMissing(rel, block, marker) {
  const src = read(rel);
  if (src.includes(marker)) {
    skipped.push(`${rel}（已包含）`);
    return;
  }
  write(rel, `${src.replace(/\s*$/, '')}\n${block}\n`);
  done.push(rel);
}

function replaceOnce(rel, from, to, label) {
  const src = read(rel);
  if (src.includes(to)) {
    skipped.push(`${label}（已是新值）`);
    return;
  }
  const times = src.split(from).length - 1;
  if (times !== 1) throw new Error(`${label}: 原文出现 ${times} 次（要求恰好 1 次）`);
  write(rel, src.replace(from, to));
  done.push(label);
}

/* ------------------------- 1. App.tsx：接上岗位视图 ------------------------- */

insertAfter(
  'app/src/App.tsx',
  "import { TodayView } from './components/TodayView';",
  "import { JobsView } from './components/JobsView';",
  "import { JobsView } from './components/JobsView';",
);

insertAfter(
  'app/src/App.tsx',
  "        {view === 'today' ? <TodayView api={api} /> : null}",
  "        {view === 'jobs' ? <JobsView api={api} /> : null}",
  "{view === 'jobs' ? <JobsView api={api} /> : null}",
);

/* ---------------- 2. rules.ts：「想投」不算本周投递 ---------------- */

replaceOnce(
  'app/src/lib/rules.ts',
  `  return apps.filter((app) => {
    const raw = app.appliedAt || app.createdAt;`,
  `  return apps.filter((app) => {
    // v2.1：「想投」不是投递 —— 心愿单/岗位情报不能算进本周投递进度。
    if (app.status === 'wishlist') return false;
    const raw = app.appliedAt || app.createdAt;`,
  'rules.ts weeklyAppliedCount 排除 wishlist',
);

/* ------------------------- 3. styles.css：岗位列表样式 ------------------------- */

appendIfMissing(
  'app/src/styles.css',
  `/* v2.1 岗位情报：招聘信息流（不是投递记录） */
.jobfeed-list { list-style: none; margin: 12px 0 0; padding: 0; }
.jobfeed-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.jobfeed-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.jobfeed-title { font-size: 14px; font-weight: 500; }
.jobfeed-badge { font-size: 12px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink-3); }`,
  '.jobfeed-list',
);

/* --------- 4. JobsView.tsx：channel 必须是 Channel 枚举，'官网' 不合法 --------- */

replaceOnce(
  'app/src/components/JobsView.tsx',
  "      channel: lead.channel === '官网' ? '官网' : undefined,",
  "      // Channel 是受限枚举（types.ts：official / boss / shixiseng / ...），没有 '官网' 字面量\n      channel: lead.channel === '官网' ? 'official' : undefined,",
  "JobsView.tsx channel 改为 'official'",
);

/* --------- 5. jobFeed.ts：注释说清「顺序一致、名字不同」 --------- */

replaceOnce(
  'app/src/lib/jobFeed.ts',
  '/** 字段顺序必须与 `feed/emit.mjs` 的 `JOB_FEED_FIELDS` 逐字一致。 */',
  '/** 字段**顺序**必须与 `feed/emit.mjs` 的 `JOB_FEED_FIELDS` 一致（按位置解析）；\n *  名字可以不同：emit 侧叫 appliedAt（CSV 沿用的字段名），这边叫 discoveredAt（语义更准）。 */',
  'jobFeed.ts 字段注释',
);

/* ------------------- 6. .gitignore：job-feed.js 是每日数据，不入库 ------------------- */

appendIfMissing(
  '.gitignore',
  `# v2.1：岗位情报数据文件由 feed 每天生成（全量快照，几百 KB），不入库\napp/dist/job-feed.js`,
  'app/dist/job-feed.js',
);

/* ------------------------- 7. 删除 3 个残留文件 ------------------------- */

for (const stray of ['app/dist/.probe', 'app/scripts/.tmp-patch-app.cjs', 'app/src/TodayView.tsx']) {
  const abs = P(stray);
  if (!fs.existsSync(abs)) {
    skipped.push(`${stray}（不存在）`);
    continue;
  }
  fs.unlinkSync(abs);
  done.push(`删除 ${stray}`);
}

/* ------------------- 8. 用现有 CSV 回填 app/dist/job-feed.js ------------------- */

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (ch === '\r') continue;
    field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

const CSV = P('feed-out/jobs-2026-12-03.csv');
if (fs.existsSync(CSV)) {
  const table = parseCsv(fs.readFileSync(CSV, 'utf8')).filter((r) => r.length >= 7 && r[0]);
  const header = table.shift();
  const idx = (name) => header.indexOf(name);
  const records = table.map((r) => ({
    company: r[idx('公司')] ?? '',
    jobTitle: r[idx('岗位')] ?? '',
    city: r[idx('城市')] ?? '',
    salary: r[idx('薪资')] ?? '',
    url: r[idx('链接')] ?? '',
    channel: r[idx('来源')] ?? '',
    appliedAt: r[idx('投递日期')] ?? '',
  })).filter((r) => r.company && r.jobTitle);

  void (async () => {
    const emit = await import(new URL('./feed/emit.mjs', `file://${ROOT.replace(/\\/g, '/')}/`).href);
    const out = emit.writeJobFeed(P('app/dist'), records, {
      generatedAt: new Date().toISOString(),
      sources: ['csv-backfill'],
    });
    log(`✓ 回填岗位情报：${out.count} 条 → app/dist/job-feed.js（${Math.round(out.bytes / 1024)} KB）`);
    if (process.argv.includes('--no-build')) return finish();
    runGates();
  })();
} else {
  log(`! 跳过回填：找不到 ${CSV}（先跑一次 node feed/cli.mjs）`);
  if (!process.argv.includes('--no-build')) runGates();
}

/* ------------------------------ 9. 跑门禁 ------------------------------ */

function runGates() {
  const steps = [
    ['npx', ['tsc', '--noEmit'], 'tsc 类型检查'],
    ['npx', ['vitest', 'run'], 'vitest 全量测试'],
    ['npm', ['run', 'build'], '构建单文件产物'],
    ['node', ['scripts/check-bundle.mjs'], '体积红线'],
    ['node', ['scripts/tokenize-classes.mjs', '--check'], '类名 token 门禁'],
  ];
  for (const [cmd, args, label] of steps) {
    log(`\n▶ ${label} ...`);
    try {
      execFileSync(cmd, args, { cwd: P('app'), stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ESBUILD_BINARY_PATH: process.env.ESBUILD_BINARY_PATH } });
      log(`✓ ${label}`);
    } catch (error) {
      log(`✗ ${label} 失败 —— 先修这个，再重新运行本脚本`);
      process.exitCode = 1;
      return;
    }
  }
  finish(true);
}

function finish(gatesPassed = false) {
  log('\n=== 已应用 ===');
  for (const item of done) log(`  ✓ ${item}`);
  if (skipped.length) {
    log('=== 已跳过（本来就是新的）===');
    for (const item of skipped) log(`  · ${item}`);
  }
  if (gatesPassed) {
    log('\n全部门禁通过。可以提交：');
    log('  git add app/src/App.tsx app/src/lib/rules.ts app/src/styles.css app/src/lib/jobFeed.ts app/src/components/JobsView.tsx app/src/lib/api.ts feed/emit.mjs feed/cli.mjs .gitignore');
    log('  git commit -m "feat(jobs): 岗位情报流——网页直接看招聘信息，不再手动导表；修本周投递把想投算进去"');
  }
}
