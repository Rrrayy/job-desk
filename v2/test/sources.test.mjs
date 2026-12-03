import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { cohortYear, staleReason, dedupeLeads, makeLead } from '../sources/common.mjs';
import { parseList as parseMeituan } from '../sources/meituan.mjs';
import { parseList as parseBeisen } from '../sources/beisen.mjs';
import { parseList as parseMoka } from '../sources/moka.mjs';
import { parseList as parseKuaishou, toEpochMs } from '../sources/kuaishou.mjs';
import { parseList as parseXhs, CHANNELS as XHS_CHANNELS } from '../sources/xiaohongshu.mjs';
import { parseList as parseBilibili, toPostedAt as biliPostedAt } from '../sources/bilibili.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(HERE, '..', 'sources', 'fixtures', name), 'utf8'));

const NOW = new Date('2026-12-03T00:00:00Z');

test('届别解析：三种写法都要认', () => {
  assert.equal(cohortYear('2027届校招-后端'), 2027);
  assert.equal(cohortYear('【27届】后端开发'), 2027);
  assert.equal(cohortYear('27届java后端'), 2027);
  assert.equal(cohortYear('后端开发工程师'), null);
});

test('0001-01-01 是占位符，不能当「两千年前」判成陈旧', () => {
  assert.equal(staleReason({ title: '后端开发', updatedAt: '0001-01-01T00:00:00' }, NOW), null);
});

test('上一届的岗位判为陈旧', () => {
  assert.equal(staleReason({ title: '2026届校招', updatedAt: '2026-11-01T00:00:00' }, NOW), 'STALE_COHORT');
});

test('超过 270 天没更新的判为陈旧', () => {
  assert.equal(staleReason({ title: '后端开发', updatedAt: '2024-08-01T00:00:00' }, NOW), 'STALE_AGE');
});

test('美团：只留实习，社招被 jobType 挡掉', () => {
  const leads = parseMeituan(fixture('meituan-list.json'));
  assert.equal(leads.length, 1);
  assert.equal(leads[0].company, '美团');
  assert.equal(leads[0].kind, 'intern');
  assert.equal(leads[0].key, 'meituan:4697320043');
  assert.match(leads[0].url, /jobUnionId=4697320043$/);
  assert.equal(leads[0].city, '北京市');
});

test('美团：响应结构不对就抛，不返回空数组', () => {
  assert.throws(() => parseMeituan({ data: {} }), /缺少 data\.list/);
});

test('北森：届别陈旧与长期未更新的都要剔除', () => {
  const tenant = { subdomain: 'beisen', label: '北森（自招）', homeUrl: 'https://beisen.zhiye.com/campus' };
  const { leads, stale } = parseBeisen(fixture('beisen-page.json'), tenant, NOW);
  assert.equal(stale, 2);
  assert.equal(leads.length, 2);
  assert.ok(leads.every((lead) => lead.company === '北森（自招）'));
  assert.ok(leads.every((lead) => lead.url === tenant.homeUrl), '接口不给岗位链接 ⇒ 给主页，不给假入口');
  assert.ok(leads.every((lead) => lead.postedAt === null), 'PostDate 是占位符 ⇒ 发布时间留空');
});

test('Moka：陈旧岗剔除，薪资按 K/月 归一', () => {
  const tenant = { orgId: 'transwarp', label: '星环科技', homeUrl: 'https://app.mokahr.com/campus_apply/transwarp' };
  const { leads, stale } = parseMoka(fixture('moka-list.json'), tenant, NOW);
  assert.equal(stale, 2);
  assert.equal(leads.length, 2);
  const salary = leads.find((lead) => lead.salary);
  assert.equal(salary.salary, '18-26K/月');
});

test('去重：同源同 id 只留一条，空公司/空标题丢弃', () => {
  const a = makeLead({ sourceId: 'x', jobId: '1', company: 'A', title: '后端' });
  const b = makeLead({ sourceId: 'x', jobId: '1', company: 'A', title: '后端' });
  const c = makeLead({ sourceId: 'x', jobId: '2', company: '', title: '后端' });
  assert.equal(dedupeLeads([a, b, c]).length, 1);
});

test('去重：跨源同内容合并，保留更具体的链接', () => {
  const vague = { ...makeLead({ sourceId: 'moka', jobId: 'u1', company: '示例公司', title: '后端开发（实习）', city: '上海' }), url: 'https://app.mokahr.com/campus_apply/demo' };
  const exact = { ...makeLead({ sourceId: 'xhs', jobId: 'p2', company: '示例公司', title: '后端开发(实习)', city: '上海' }), url: 'https://job.xiaohongshu.com/campus/position/20870', salary: '200-300/天' };

  const merged = dedupeLeads([vague, exact]);
  assert.equal(merged.length, 1, '括号全半角不同也要算同一条');
  assert.match(merged[0].url, /position\/20870/, '详情页要赢过主页');
  assert.equal(merged[0].salary, '200-300/天');
});

test('去重：同公司同岗位但城市不同，不能合并', () => {
  const a = makeLead({ sourceId: 'x', jobId: '1', company: 'A', title: '后端', city: '北京' });
  const b = makeLead({ sourceId: 'y', jobId: '2', company: 'A', title: '后端', city: '上海' });
  assert.equal(dedupeLeads([a, b]).length, 2);
});

test('去重：合并时薪资缺失要用另一条补上', () => {
  const a = { ...makeLead({ sourceId: 'x', jobId: '1', company: 'A', title: '后端', city: '' }), url: 'https://job.xiaohongshu.com/campus/position/1' };
  const b = { ...makeLead({ sourceId: 'y', jobId: '2', company: 'A', title: '后端', city: '' }), salary: '300/天' };
  const merged = dedupeLeads([a, b]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].salary, '300/天');
});

test('快手：校招与实习共用接口，按 positionNatureCode 分通道', () => {
  const { leads, stale } = parseKuaishou(fixture('kuaishou-list.json'), NOW);
  assert.equal(stale, 0);
  assert.equal(leads.length, 2);
  const kinds = leads.map((lead) => lead.kind).sort();
  assert.deepEqual(kinds, ['campus', 'intern']);
  assert.ok(leads.every((lead) => lead.url.includes('campus.kuaishou.cn')), 'SPA 空壳 ⇒ 给主页');
});

test('快手：时间戳三种形态都要能认', () => {
  assert.equal(toEpochMs('2026-11-25 16:59:17'), Date.parse('2026-11-25T16:59:17'));
  assert.equal(toEpochMs(1795603085000), 1795603085000);
  assert.equal(toEpochMs('1795603085'), 1795603085000);
  assert.ok(Number.isNaN(toEpochMs('')));
});

test('快手：响应结构不对就抛', () => {
  assert.throws(() => parseKuaishou({ code: -1 }, NOW), /快手响应异常/);
});

test('小红书：详情页是真路由，链接要带通道段', () => {
  const [campus] = XHS_CHANNELS;
  const { leads, stale } = parseXhs(fixture('xiaohongshu-list.json'), campus, NOW);
  assert.equal(stale, 0);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].key, 'xiaohongshu:20870');
  assert.equal(leads[0].url, 'https://job.xiaohongshu.com/campus/position/20870');
  assert.equal(leads[0].kind, 'campus', '条目没写 recruitType 时用本页通道兜底');
  assert.equal(leads[0].postedAt, '2026-12-02', '纯日期原样透传');
  assert.equal(leads[0].salary, '', '接口没有薪资字段，恒空是预期');
});

test('小红书：实习通道的链接走 /intern', () => {
  const intern = XHS_CHANNELS.find((ch) => ch.path === 'intern');
  const { leads } = parseXhs(fixture('xiaohongshu-list.json'), intern, NOW);
  assert.ok(leads.every((lead) => lead.url.includes('/intern/position/')));
  assert.ok(leads.every((lead) => lead.kind === 'intern'));
});

test('小红书：响应结构不对就抛', () => {
  assert.throws(() => parseXhs({ statusCode: 999, alertMsg: '参数异常' }, XHS_CHANNELS[0], NOW), /小红书响应/);
});

test('B站：kind 只认请求通道，不信接口自带的数字 recruitType', () => {
  const { leads, stale } = parseBilibili(fixture('bilibili-list.json'), { label: '校招', kind: 'campus' }, NOW);
  assert.equal(stale, 0);
  assert.equal(leads.length, 2);
  assert.ok(leads.every((lead) => lead.kind === 'campus'));
  assert.equal(leads[0].url, 'https://jobs.bilibili.com/campus/positions/29586');
});

test('B站：实习通道标 intern', () => {
  const { leads } = parseBilibili(fixture('bilibili-list.json'), { label: '实习', kind: 'intern' }, NOW);
  assert.ok(leads.every((lead) => lead.kind === 'intern'));
});

test('B站：时间戳补成 ISO（不带 Z，本地时间）', () => {
  assert.equal(biliPostedAt('2026-11-09 10:49:06'), '2026-11-09T10:49:06');
  assert.equal(biliPostedAt('2026-11-09'), null);
  assert.equal(biliPostedAt(null), null);
});

test('B站：响应结构不对就抛', () => {
  assert.throws(() => parseBilibili({ code: 1 }, {}, NOW), /B站响应/);
});
