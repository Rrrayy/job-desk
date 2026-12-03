import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { extractState, parseList, KEYWORDS } from '../sources/zhaopin.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, '..', 'sources', 'fixtures', 'zhaopin-page.html'), 'utf8');
const NOW = new Date('2026-12-03T00:00:00Z');

test('提取 __INITIAL_STATE__：裸赋值，没有 window 前缀', () => {
  const state = extractState(html);
  assert.ok(state, '必须能抠出内嵌 JSON');
  assert.ok(Array.isArray(state.positionList));
  assert.equal(state.positionList.length, 4);
});

test('提取失败时返回 null，不抛（由调用方决定怎么报错）', () => {
  assert.equal(extractState('<html><body>没有数据</body></html>'), null);
  assert.equal(extractState('__INITIAL_STATE__={坏 JSON</script>'), null);
  assert.equal(extractState(''), null);
});

test('解析：社招高年限被剔除，学生的岗留下', () => {
  const { leads, cards, filtered } = parseList(html, NOW);
  assert.equal(cards, 4, 'cards 是原始条数，护栏用它当分母');
  assert.equal(filtered, 1, '5-10 年那条要被剔除');
  assert.equal(leads.length, 3);
  assert.ok(!leads.some((lead) => lead.title === '后端开发工程师' && lead.city === '武汉'));
});

test('通道：标题带「应届」判校招，判不出就留空不猜', () => {
  const { leads } = parseList(html, NOW);
  const campus = leads.find((lead) => lead.title.includes('应届生'));
  assert.equal(campus.kind, 'campus');
  const plain = leads.find((lead) => lead.title === '后端开发工程师');
  assert.equal(plain.kind, '', '看不出来就是空，不要硬塞一个 campus');
});

test('字段映射：公司、城市、薪资、链接、发布时间都要对', () => {
  const { leads } = parseList(html, NOW);
  const first = leads[0];
  assert.equal(first.company, '山西中创慧安信息技术有限公司');
  assert.equal(first.city, '太原');
  assert.equal(first.salary, '1-1.5万', '薪资原样保留，不换算成月薪');
  assert.match(first.url, /^https:\/\/www\.zhaopin\.com\/jobdetail\//);
  assert.equal(first.postedAt, '2026-12-03T22:05:42');
  assert.equal(first.key, 'zhaopin:CC632403780J40937460203');
});

test('页面结构变了要抛，不能返回空数组冒充「今天没岗位」', () => {
  assert.throws(() => parseList('<html>没有</html>', NOW), /没有 __INITIAL_STATE__/);
  assert.throws(
    () => parseList('<script>__INITIAL_STATE__={"positionList":null}</script>', NOW),
    /没有 positionList/,
  );
});

test('搜索词同时覆盖社招、实习、校招 —— 面向的群体不止一种', () => {
  assert.ok(KEYWORDS.some((keyword) => keyword.includes('实习')));
  assert.ok(KEYWORDS.some((keyword) => keyword.includes('校招')));
});