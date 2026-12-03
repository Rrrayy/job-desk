/**
 * copy-job-feed.mjs —— postbuild：把 feed 产出的岗位情报复制回构建目录。
 *
 * 为什么必须有这一步：`npm run build` 里 vite emptyOutDir 会清空整个 `app/dist/`，
 * 把 `job-feed.js`（feed 抓取的产物、每日全量快照、已被 .gitignore 排除）一起删掉。
 * 该文件是「岗位」页唯一数据源（`lib/jobFeed.ts` 用 `<script src>` 加载它），
 * 构建后不补回来，用户打开网页就看不到任何岗位。
 *
 * 容错口径：
 * - 源文件不存在（这台机器没跑过 feed）→ 打印提示、exit 0 —— 没跑过 feed 的
 *   开发机构建不该失败，网页侧本就有 status:'missing' 的降级指引；
 * - 复制成功 → 打印条数与字节数，让人一眼确认数据真的回来了。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(scriptDir, '..');
const repoRoot = resolve(appDir, '..');

const src = join(repoRoot, 'feed-out', 'job-feed.js');
const destDir = join(appDir, 'dist');
const dest = join(destDir, 'job-feed.js');

if (!existsSync(src)) {
  console.log('→ 跳过 copy-job-feed：feed-out/job-feed.js 不存在（这台机器还没跑过 node feed/cli.mjs，「岗位」页会显示引导而不是数据）');
  process.exit(0);
}

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);

// 条数是给构建日志看的「数据真的回来了」信号；解析失败不影响结果，退回只报字节数
// 不在这里预置 ''：try/catch 两条路径都会赋值，预置值从未被读到（eslint no-useless-assignment）。
let countLine;
try {
  const body = readFileSync(dest, 'utf8');
  const match = /window\.__JOB_FEED__=([\s\S]+);\s*$/.exec(body);
  const payload = match ? JSON.parse(match[1]) : null;
  const total = payload && Array.isArray(payload.jobs) ? payload.jobs.length : null;
  countLine = total === null ? '' : `，${total} 条岗位`;
} catch {
  countLine = '';
}

const bytes = statSync(dest).size;
console.log(`→ postbuild 已恢复 app/dist/job-feed.js（${Math.round(bytes / 1024)} KB${countLine}）`);
