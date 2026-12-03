import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { decodeGlyphs, parseList, listUrl, fetchAll } from '../sources/shixiseng.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(HERE, '..', 'sources', 'fixtures', 'shixiseng-page.html'), 'utf8');
const NOW = new Date('2026-12-03T00:00:00Z');

test('字形解码：PUA 码位查表还原', () => {
  assert.equal(decodeGlyphs('后&#xe2f6开发').text, '后端开发');
  assert.equal(decodeGlyphs('&#xef77&#xe007&#xe007').missing, 0);
});

test('字形解码：没有结尾分号也要认，且不吃掉后面的字', () => {
  // 这是真实页面里的形态：实体后面直接跟正文，贪婪匹配会把 a-f/0-9 一起吃掉
  const { text, missing } = decodeGlyphs('&#xe2f6abc');
  assert.equal(missing, 0);
  assert.equal(text, '端abc');
});

test('字形解码：双重转义（属性里的 &amp;#x…）', () => {
  assert.equal(decodeGlyphs('后&amp;#xe2f6开发').text, '后端开发');
});

test('字形解码：非 PUA 码位原样输出，不查表也不计入缺失', () => {
  const { text, missing } = decodeGlyphs('A&#x4e2d;B');
  assert.equal(text, 'A中B');
  assert.equal(missing, 0);
});

test('字形解码：查不到就吐占位符并计数 —— 绝不留原码位冒充原文', () => {
  const { text, missing } = decodeGlyphs('&#xe999');
  assert.equal(missing, 1);
  assert.equal(text, '\uFFFD');
  assert.ok(!text.includes('&#x'), '不能把原码位留在输出里');
});

test('卡片切分按 data-intern-id，不按 intern-wrap（后者在 CSS 里也出现）', () => {
  const { cards } = parseList(html, undefined, NOW);
  assert.equal(cards, 2);
});

test('解析出岗位名 / 公司 / 城市 / 薪资，且没有豆腐块', () => {
  const { leads, glyphMisses } = parseList(html, undefined, NOW);
  assert.equal(glyphMisses, 0);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].title, '后端开发');
  assert.equal(leads[0].company, '花姐伴你');
  assert.equal(leads[0].city, '广州');
  assert.match(leads[0].salary, /天$/);
});

test('链接只用页面给的绝对 URL，去掉查询串', () => {
  const { leads } = parseList(html, undefined, NOW);
  assert.equal(leads[0].url, 'https://www.shixiseng.com/intern/inn_zui4rxqyfui4');
  assert.ok(leads.every((lead) => lead.url.startsWith('https://www.shixiseng.com/intern/inn_')));
});

test('整站只有实习 ⇒ kind 恒为 intern', () => {
  const { leads } = parseList(html, undefined, NOW);
  assert.ok(leads.every((lead) => lead.kind === 'intern'));
});

test('空页面不炸，返回空结果', () => {
  const result = parseList('', undefined, NOW);
  assert.equal(result.cards, 0);
  assert.deepEqual(result.leads, []);
});

test('字形表缺码位时，encodeURIComponent 过的 URL 也要正确', () => {
  assert.equal(listUrl('后端', '全国'), 'https://www.shixiseng.com/interns?keyword=%E5%90%8E%E7%AB%AF&city=%E5%85%A8%E5%9B%BD');
});

/**
 * 假 fetch：列表页返回 HTML，字体地址一律 404。
 * 这样走的是「内置表兜底」分支 —— 正是我们要测的那条路。
 */
function fakeFetch(html) {
  return async (url) => {
    if (String(url).includes('iconfonts')) return { ok: false, status: 404 };
    return { ok: true, status: 200, text: async () => html, arrayBuffer: async () => new ArrayBuffer(0) };
  };
}

test('字形缺码位必须冒成 warning —— 这是最危险的失效：不报错，只是乱码', async () => {
  const broken =
    '<div data-intern-id="inn_x"><a href="https://www.shixiseng.com/intern/inn_x" class="title ellipsis font">后&#xe999开发</a><span class="day font">100-200/天</span><span class="city ellipsis">广州</span><a class="title ellipsis">公司</a></div>';

  const result = await fetchAll({ fetchImpl: fakeFetch(broken), now: NOW });
  assert.ok(result.warning, '缺码位时必须给 warning');
  assert.match(result.warning, /字形表缺 1 个码位/);
  assert.equal(result.leads.length, 1);
  assert.ok(result.leads[0].title.includes('\uFFFD'), '缺失处必须是占位符，不能是原码位');
});

test('字形齐全时不该报「缺码位」', async () => {
  const healthy =
    '<div data-intern-id="inn_y"><a href="https://www.shixiseng.com/intern/inn_y" class="title ellipsis font">后&#xe2f6开发</a><span class="day font">100/天</span><span class="city ellipsis">广州</span><a class="title ellipsis">公司</a></div>';

  const result = await fetchAll({ fetchImpl: fakeFetch(healthy), now: NOW });
  assert.equal(result.leads[0].title, '后端开发');
  assert.ok(!String(result.warning ?? '').includes('缺'), `不该报缺码位，实际：${result.warning}`);
});

test('字体解不出来时退回内置表，并且明说是退回了（不是假装正常）', async () => {
  const html = '<div data-intern-id="inn_z"><a href="https://www.shixiseng.com/intern/inn_z" class="title ellipsis font">开&#xe2f6</a></div>';
  const result = await fetchAll({ fetchImpl: fakeFetch(html), now: NOW });
  // 没有 @font-face ⇒ findFontUrl 抛错 ⇒ 走兜底
  assert.match(result.warning, /改用内置表/);
});