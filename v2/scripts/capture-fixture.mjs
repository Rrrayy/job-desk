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

const which = process.argv[2];
if (which === 'zhaopin') await captureZhaopin();
else {
  console.error('用法：node scripts/capture-fixture.mjs zhaopin');
  process.exit(1);
}