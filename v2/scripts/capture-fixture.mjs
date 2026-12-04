/**
 * scripts/capture-fixture.mjs —— 抓一次真实响应，裁成测试用的 fixture。
 *
 * 为什么要写个工具而不是手工存：fixture 必须**来自真实响应**，
 * 手工编的 fixture 会让测试通过而线上失败（这正是最难查的那类问题）。
 * 同时它要裁掉无关字段 —— 一整页 340 KB 的 HTML 进仓库没有意义。
 *
 *   node scripts/capture-fixture.mjs zhaopin
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'sources', 'fixtures');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function captureZhaopin() {
  const res = await fetch('https://sou.zhaopin.com/?kw=%E5%90%8E%E7%AB%AF&jl=489&p=1', {
    headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(25000),
  });
  const html = await res.text();
  const start = html.indexOf('__INITIAL_STATE__=');
  const from = html.indexOf('{', start);
  const close = html.indexOf('</script>', from);
  const state = JSON.parse(html.slice(from, close).trim().replace(/;\s*$/, ''));

  // 只留解析器真正会用到的字段；条数也裁到 4 条 —— 够覆盖正常值、缺值、无薪资三种情况
  const keep = [
    'name', 'companyName', 'salary60', 'cityDistrict', 'workCity', 'education',
    'workingExp', 'positionURL', 'number', 'publishTime', 'property', 'jobSummary',
  ];
  const trimmed = (state.positionList ?? []).slice(0, 4).map((item) => {
    const row = {};
    for (const key of keep) if (key in item) row[key] = item[key];
    return row;
  });

  const payload = { pageMode: state.pageMode, queryParams: state.queryParams, pageIndex: state.pageIndex, pageSize: state.pageSize, hasMore: state.hasMore, positionList: trimmed };
  const body = `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head><body>
<script>__INITIAL_STATE__=${JSON.stringify(payload)}</script>
<script src="/x.js"></script>
</body></html>`;
  const file = join(OUT, 'zhaopin-page.html');
  mkdirSync(OUT, { recursive: true });
  writeFileSync(file, body, 'utf8');
  console.log(`已写入 ${file}（${body.length} B，${trimmed.length} 条）`);
}


async function captureGreenhouse() {
  const res = await fetch('https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=false', {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(25000),
  });
  const payload = await res.json();
  const keep = ['id', 'title', 'absolute_url', 'updated_at', 'first_published'];
  const trimmed = (payload.jobs ?? [])
    .filter((job) => /engineer|developer|backend/i.test(job.title ?? ''))
    .slice(0, 6)
    .map((job) => {
      const row = { location: job.location };
      for (const key of keep) row[key] = job[key];
      return row;
    });
  const body = JSON.stringify({ jobs: trimmed, meta: { total: payload.jobs?.length ?? 0 } });
  writeFileSync(join(OUT, 'greenhouse-board.json'), `${body}\n`, 'utf8');
  console.log(`已写入 greenhouse-board.json（${trimmed.length} 条）`);
}

async function captureAshby() {
  const res = await fetch('https://api.ashbyhq.com/posting-api/job-board/openai', {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(40000),
  });
  const payload = await res.json();
  const keep = ['id', 'title', 'location', 'workplaceType', 'employmentType', 'jobUrl', 'publishedAt', 'isListed', 'isRemote'];
  const engineers = (payload.jobs ?? []).filter((job) => /engineer|developer/i.test(job.title ?? ''));
  // fixture 要同时覆盖「能收」和「要挡」两种情况，否则测试只测到一半
  const keepable = engineers.filter((job) => /singapore|remote|china|hong kong|taiwan/i.test(job.location ?? ''));
  const other = engineers.filter((job) => !keepable.includes(job));
  const trimmed = [...keepable.slice(0, 3), ...other.slice(0, 3)]
    .map((job) => Object.fromEntries(keep.map((key) => [key, job[key]])));
  writeFileSync(join(OUT, 'ashby-board.json'), `${JSON.stringify({ jobs: trimmed })}\n`, 'utf8');
  console.log(`已写入 ashby-board.json（${trimmed.length} 条）`);
}
const which = process.argv[2];
if (which === 'zhaopin') await captureZhaopin();
else if (which === 'greenhouse') await captureGreenhouse();
else if (which === 'ashby') await captureAshby();
else {
  console.error('用法：node scripts/capture-fixture.mjs zhaopin|greenhouse|ashby');
  process.exit(1);
}