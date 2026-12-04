/**
 * scripts/audit-data.mjs —— 对岗位池做一次数据质量体检。
 *
 * 这不是单元测试：它看的是**真实抓回来的数据**长成什么样。
 * 单测保证「解析器行为正确」，这个脚本回答「今天这批数据能不能用」。
 *
 *   node scripts/audit-data.mjs
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dataDir = process.env.JOBDESK_DATA ?? join(process.cwd(), 'data');
const latestFile = join(dataDir, 'leads', 'latest.json');
const jdFile = join(dataDir, 'leads', 'jd.json');

if (!existsSync(latestFile)) {
  console.error(`没有岗位池：${latestFile}（先跑 scan）`);
  process.exit(1);
}

const pool = JSON.parse(readFileSync(latestFile, 'utf8').replace(/^\uFEFF/, ''));
const leads = pool.leads ?? [];
const jd = existsSync(jdFile) ? JSON.parse(readFileSync(jdFile, 'utf8').replace(/^\uFEFF/, '')) : {};

const problems = [];
const warn = (msg) => problems.push(`[警告] ${msg}`);
const fail = (msg) => problems.push(`[错误] ${msg}`);

console.log(`岗位池：${leads.length} 条 · 抓取时间 ${pool.generatedAt}\n`);

/* ---------- 1. 必填字段 ---------- */
const noCompany = leads.filter((lead) => !lead.company?.trim());
const noTitle = leads.filter((lead) => !lead.title?.trim());
const noUrl = leads.filter((lead) => !lead.url);
const noCity = leads.filter((lead) => !lead.city);

console.log('【字段完整度】');
console.log(`  公司名缺失 ${noCompany.length} / 岗位名缺失 ${noTitle.length} / 链接缺失 ${noUrl.length} / 城市缺失 ${noCity.length}`);
if (noCompany.length) fail(`有 ${noCompany.length} 条没有公司名`);
if (noTitle.length) fail(`有 ${noTitle.length} 条没有岗位名`);
if (noUrl.length) warn(`${noUrl.length} 条没有链接（点了打不开）`);
if (noCity.length > leads.length * 0.3) warn(`城市缺失率 ${Math.round((noCity.length / leads.length) * 100)}%，超过 30%`);

/* ---------- 2. 城市与薪资归一化 ---------- */
const rawCities = new Set(leads.map((lead) => lead.city).filter(Boolean));
const cities = new Set();
const provinces = new Set();
for (const lead of leads) {
  for (const city of lead.cities ?? []) cities.add(city);
  for (const province of lead.provinces ?? []) provinces.add(province);
}
const withPay = leads.filter((lead) => lead.pay);
const units = {};
for (const lead of withPay) units[lead.pay.unit] = (units[lead.pay.unit] ?? 0) + 1;

console.log('\n【归一化】');
console.log(`  城市写法 ${rawCities.size} 种 → 规范城市 ${cities.size} 个、省级 ${provinces.size} 个`);
console.log(`  可解析薪资 ${withPay.length} / ${leads.length}（${Math.round((withPay.length / leads.length) * 100)}%）  ${JSON.stringify(units)}`);
const topCities = [...cities]
  .map((city) => [city, leads.filter((lead) => (lead.cities ?? []).includes(city)).length])
  .sort((a, b) => b[1] - a[1])
  .slice(0, 6);
console.log(`  城市 Top: ${topCities.map(([city, count]) => `${city} ${count}`).join(' · ')}`);
if (cities.size === 0) warn('一个城市都没归一化出来 —— 归一化没生效');
if (rawCities.size > cities.size * 5) warn(`城市写法 ${rawCities.size} 种但只归一化出 ${cities.size} 个，可能有漏规则`);

/* ---------- 3. 届别分布 ---------- */
const cohorts = {};
for (const lead of leads) cohorts[lead.cohort ?? '未标注'] = (cohorts[lead.cohort ?? '未标注'] ?? 0) + 1;
const mine = Number(JSON.parse(readFileSync(join(dataDir, 'profile.json'), 'utf8').replace(/^\uFEFF/, ''))?.constraints?.graduationYear) || null;
console.log('\n【届别】');
console.log('  ' + Object.entries(cohorts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
if (mine) {
  const stale = leads.filter((lead) => lead.cohort != null && lead.cohort < mine).length;
  console.log(`  你是 ${mine} 届：其中 ${stale} 条届别更早，默认不显示`);
  if (stale > leads.length * 0.4) warn(`早于 ${mine} 届的岗位占 ${Math.round((stale / leads.length) * 100)}%，比例偏高`);
}

/* ---------- 4. 重复 ---------- */
const norm = (text) => String(text ?? '').toLowerCase().replace(/[\s\-–—_/\\（）()【】[\]、,，.。·:：|]+/g, '');
const byContent = new Map();
for (const lead of leads) {
  const key = `${norm(lead.company)}|${norm(lead.title)}|${norm(lead.city)}`;
  byContent.set(key, (byContent.get(key) ?? 0) + 1);
}
const dups = [...byContent.entries()].filter(([, count]) => count > 1);
console.log('\n【重复】');
console.log(`  内容键重复组 ${dups.length} 组，涉及 ${dups.reduce((sum, [, n]) => sum + n, 0)} 条`);
if (dups.length) {
  warn(`${dups.length} 组内容重复没被合并`);
  for (const [key, count] of dups.slice(0, 3)) console.log(`    ${count}× ${key.slice(0, 60)}`);
}

/* ---------- 3. 通道分布 ---------- */
const kinds = { intern: 0, campus: 0, unknown: 0 };
for (const lead of leads) {
  if (lead.kind === 'intern') kinds.intern += 1;
  else if (lead.kind === 'campus') kinds.campus += 1;
  else kinds.unknown += 1;
}
console.log('\n【通道】');
console.log(`  实习 ${kinds.intern} · 校招 ${kinds.campus} · 未知 ${kinds.unknown}`);
if (kinds.intern === 0) warn('一条实习都没有 —— 面向实习生的能力等于没生效');

/* ---------- 4. 发布时间 ---------- */
const future = leads.filter((lead) => lead.postedAt && Date.parse(lead.postedAt) > Date.now() + 86400000);
console.log('\n【发布时间】');
console.log(`  带发布时间的 ${leads.filter((lead) => lead.postedAt).length} 条，其中未来时间 ${future.length} 条`);
if (future.length) fail(`${future.length} 条发布时间在未来（时区或字段读错）`);

/* ---------- 5. 链接形态 ---------- */
const detail = leads.filter((lead) => /\/(position|jobdetail|jobs?)\/|jobUnionId=|inn_[0-9a-z]{6,}|\/\d{4,}/i.test(lead.url ?? ''));
console.log('\n【链接】');
console.log(`  像详情页的 ${detail.length} 条（${Math.round((detail.length / leads.length) * 100)}%），其余是主页或空`);
const emptyUrl = leads.filter((lead) => !lead.url).length;
if (emptyUrl > leads.length * 0.1) warn(`空链接占 ${Math.round((emptyUrl / leads.length) * 100)}%`);

/* ---------- 6. JD 覆盖 ---------- */
const withJd = leads.filter((lead) => jd[lead.key]);
console.log('\n【JD 覆盖】');
console.log(`  ${withJd.length} / ${leads.length} 条有 JD 正文（${Math.round((withJd.length / leads.length) * 100)}%）`);
const tooShort = withJd.filter((lead) => String(jd[lead.key]).length < 30);
if (tooShort.length) warn(`${tooShort.length} 条 JD 短于 30 字，可能抓到的是空壳`);

/* ---------- 7. 按源 ---------- */
console.log('\n【按源】');
const bySource = new Map();
for (const lead of leads) bySource.set(lead.sourceId, (bySource.get(lead.sourceId) ?? 0) + 1);
for (const [id, count] of [...bySource.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${id.padEnd(14)} ${String(count).padStart(5)}`);
}

/* ---------- 结论 ---------- */
console.log('\n【结论】');
if (!problems.length) {
  console.log('  没有发现问题。');
} else {
  for (const problem of problems) console.log(`  ${problem}`);
  console.log(`\n  共 ${problems.length} 项，其中错误 ${problems.filter((p) => p.startsWith('[错误]')).length} 项。`);
}

process.exit(problems.some((p) => p.startsWith('[错误]')) ? 1 : 0);