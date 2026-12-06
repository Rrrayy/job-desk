import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkLocation } from '../sources/ats/location.mjs';
import { parseBoard as parseGreenhouse } from '../sources/ats/greenhouse.mjs';
import { parseBoard as parseAshby, toKind, locationOf } from '../sources/ats/ashby.mjs';
import { TITLE_DENY, titleAllowed } from '../sources/common.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-04T00:00:00Z');
const fixture = (name) => JSON.parse(readFileSync(join(HERE, '..', 'sources', 'fixtures', name), 'utf8'));

/* ------------------------------ 地点过滤 ------------------------------ */

test('地点：中国城市与港澳台/新加坡直接收', () => {
  for (const place of ['Shanghai', 'Beijing, China', '上海', 'Singapore', 'Hong Kong', 'Taipei']) {
    assert.equal(checkLocation(place).allowed, true, place);
  }
});

test('地点：海外固定办公点不收', () => {
  for (const place of ['San Francisco', 'New York City', 'London', 'Tokyo', 'Bengaluru']) {
    assert.equal(checkLocation(place).allowed, false, place);
  }
});

test('地点：不限地区远程收，限定地区的不收', () => {
  assert.equal(checkLocation('Remote').allowed, true);
  assert.equal(checkLocation('Remote, Global').allowed, true);
  assert.equal(checkLocation('Anywhere').allowed, true);
  assert.equal(checkLocation('Distributed').allowed, true);

  // 这些是真实出现过的串，全部要挡住
  for (const place of ['Remote, US', 'United States - Remote', 'Remote - California', 'Remote (EMEA)', 'Remote - United Kingdom', 'Remote, Canada; Remote, United States']) {
    assert.equal(checkLocation(place).allowed, false, place);
  }
});

test('地点：没写地点先收（交给用户判断）', () => {
  assert.equal(checkLocation('').allowed, true);
  assert.equal(checkLocation('N/A').allowed, true);
});

/* ------------------------------ 方向过滤 ------------------------------ */

test('方向：Go 不许命中 Government —— 这条真的放进来过一条销售岗', () => {
  const bad = 'Senior Named Account Executive, Federal Government (Ottawa)';
  assert.equal(titleAllowed(bad) && !TITLE_DENY.test(bad), false);
});

test('方向：常见技术岗要能过，销售/市场要挡住', () => {
  const pass = ['Software Engineer, Backend', 'Data Engineer', 'C++ 后端实习', 'Python Developer', 'SRE', 'Platform Engineer'];
  const block = ['Account Executive', 'Field & Events Marketing Manager', 'Government Affairs Manager', 'Staff Software Engineer', '资深后端工程师'];
  for (const title of pass) assert.equal(titleAllowed(title) && !TITLE_DENY.test(title), true, title);
  for (const title of block) assert.equal(titleAllowed(title) && !TITLE_DENY.test(title), false, title);
});

/* ------------------------------ Greenhouse ------------------------------ */

test('Greenhouse：字段映射正确，链接与时间都要在', () => {
  const { leads, cards } = parseGreenhouse(fixture('greenhouse-board.json'), { token: 'demo', label: 'Demo 公司' }, { now: NOW });
  assert.ok(cards >= 3);
  assert.ok(leads.length >= 1, '至少留一条');
  const lead = leads[0];
  assert.equal(lead.sourceId, 'greenhouse');
  assert.match(lead.url, /^https:\/\//);
  assert.equal(lead.company, 'Demo 公司');
  assert.equal(lead.kind, '', '海外全职岗判不出校招/实习就不猜');
});

test('Greenhouse：非工程岗与海外固定办公点被剔除', () => {
  const payload = {
    jobs: [
      { id: 1, title: 'Software Engineer, Backend', location: { name: 'Shanghai' }, absolute_url: 'https://x/1' },
      { id: 2, title: 'Account Executive', location: { name: 'Shanghai' }, absolute_url: 'https://x/2' },
      { id: 3, title: 'Backend Engineer', location: { name: 'San Francisco' }, absolute_url: 'https://x/3' },
    ],
  };
  const { leads, filtered } = parseGreenhouse(payload, { token: 'demo', label: 'D' }, { now: NOW });
  assert.equal(leads.length, 1);
  assert.equal(leads[0].title, 'Software Engineer, Backend');
  assert.equal(filtered, 2);
});

test('Greenhouse：allLocations 打开时不再按地点筛', () => {
  const payload = {
    jobs: [{ id: 1, title: 'Software Engineer', location: { name: 'San Francisco' }, absolute_url: 'https://x/1' }],
  };
  assert.equal(parseGreenhouse(payload, { token: 'd', label: 'D' }, { now: NOW }).leads.length, 0);
  assert.equal(parseGreenhouse(payload, { token: 'd', label: 'D' }, { now: NOW, allLocations: true }).leads.length, 1);
});

test('Greenhouse：结构不对就抛，不返回空数组冒充「今天没岗位」', () => {
  assert.throws(() => parseGreenhouse({}, { token: 'd', label: 'D' }, { now: NOW }), /Greenhouse 响应里没有 jobs/);
});

/* ------------------------------ Ashby ------------------------------ */

test('Ashby：FullTime 不是校招 —— 885 条美国全职工不能全标成 campus', () => {
  assert.equal(toKind('FullTime'), '');
  assert.equal(toKind('Intern'), 'intern');
  assert.equal(toKind('Contract'), '');
});

test('Ashby：isRemote 不可信，只有 workplaceType=Remote 才算远程', () => {
  // 真实数据：OpenAI 的岗位 isRemote=true 但 workplaceType=Hybrid
  assert.equal(locationOf({ location: 'San Francisco', isRemote: true, workplaceType: 'Hybrid' }), 'San Francisco');
  assert.equal(locationOf({ location: 'New York', workplaceType: 'Remote' }), 'New York (Remote)');
  assert.equal(locationOf({ location: '', workplaceType: 'Remote' }), 'Remote');
});

test('Ashby：字段映射 + 过滤', () => {
  const { leads } = parseAshby(fixture('ashby-board.json'), { token: 'demo', label: 'Demo AI' }, { now: NOW });
  assert.ok(leads.length >= 1);
  assert.equal(leads[0].sourceId, 'ashby');
  assert.match(leads[0].url, /^https:\/\//);
});

test('Ashby：isListed=false 的岗位不收（未公开的草稿岗）', () => {
  const payload = {
    jobs: [
      { id: 'a', title: 'Backend Engineer', location: 'Singapore', jobUrl: 'https://x/a', isListed: false },
      { id: 'b', title: 'Backend Engineer', location: 'Singapore', jobUrl: 'https://x/b', isListed: true },
    ],
  };
  const { leads } = parseAshby(payload, { token: 'd', label: 'D' }, { now: NOW });
  assert.equal(leads.length, 1);
  assert.equal(leads[0].url, 'https://x/b');
});

test('Ashby：结构不对就抛', () => {
  assert.throws(() => parseAshby({}, { token: 'd', label: 'D' }, { now: NOW }), /Ashby 响应里没有 jobs/);
});

test('Ashby 保留已下载的岗位纯文本，跳过 HTML 和超长内容',()=>{
	const payload=fixture('ashby-board.json'); // 复用已验证的入选岗位。
	for(const job of payload.jobs){
		job.descriptionPlain='岗位描述'.repeat(4000); // 检查采集正文上限。
		job.descriptionHtml='<p>HTML only</p>'; // 正文取纯文本字段。
	}
	const {leads}=parseAshby(payload,{token:'demo',label:'Demo AI'},{now:NOW}); // 执行实际来源转换。
	assert.equal(leads[0].jd.length,12000); // 保持每条文本的可控体积。
	assert.match(leads[0].jd,/^岗位描述/); // 已下载的正文可进入后续岗位详情。
	assert.doesNotMatch(leads[0].jd,/HTML only/); // HTML 不会被存为纯文本。
});
