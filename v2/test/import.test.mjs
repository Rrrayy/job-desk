import test from 'node:test';
import assert from 'node:assert/strict';

import { parseImport } from '../sources/import.mjs';

test('JSON：顶层数组，中英文键都认', () => {
  const text = JSON.stringify([
    { 公司: '示例甲', 岗位: '后端开发实习生', 城市: '上海', 薪资: '200/天', 链接: 'https://example.com/1' },
    { company: '示例乙', title: 'C++ 校招', city: '北京', url: 'https://example.com/2' },
  ]);
  const { leads, format } = parseImport(text);
  assert.equal(format, 'json');
  assert.equal(leads.length, 2);
  assert.equal(leads[0].company, '示例甲');
  assert.equal(leads[1].title, 'C++ 校招');
  assert.equal(leads[1].kind, 'campus', '标题带「校招」要判成 campus');
});

test('JSON：也吃 { jobs: [...] } 这种包一层的结构', () => {
  const text = JSON.stringify({ jobs: [{ company: '甲', title: '后端' }] });
  assert.equal(parseImport(text).leads.length, 1);
});

test('JSON：缺公司名或岗位名的行跳过并计数，不静默', () => {
  const text = JSON.stringify([{ company: '甲', title: '后端' }, { company: '乙' }, {}]);
  const { leads, skipped } = parseImport(text);
  assert.equal(leads.length, 1);
  assert.equal(skipped, 2);
});

test('CSV：表头是中文，列顺序随便', () => {
  const text = ['岗位,公司,城市', '后端开发,示例甲,上海', 'C++ 实习生,示例乙,北京'].join('\n');
  const { leads, format } = parseImport(text);
  assert.equal(format, 'csv');
  assert.equal(leads.length, 2);
  assert.equal(leads[0].company, '示例甲');
  assert.equal(leads[1].kind, 'intern', '标题带「实习生」要判成 intern');
});

test('TSV：从 Excel / 飞书直接复制出来的就是制表符分隔', () => {
  const text = ['公司\t岗位\t城市', '示例甲\t后端\t上海'].join('\n');
  const { leads } = parseImport(text);
  assert.equal(leads.length, 1);
  assert.equal(leads[0].city, '上海');
});

test('CSV：引号里的逗号不能把字段切碎', () => {
  const text = ['公司,岗位', '"示例, 甲","后端（基础架构, 中间件）"'].join('\n');
  const { leads } = parseImport(text);
  assert.equal(leads[0].company, '示例, 甲');
  assert.equal(leads[0].title, '后端（基础架构, 中间件）');
});

test('表头认不出公司和岗位要报错，不要导入一堆空数据', () => {
  assert.throws(() => parseImport('a,b\n1,2'), /表头/);
});

test('坏 JSON 要给出人话，不要抛 SyntaxError', () => {
  assert.throws(() => parseImport('[{"company": ]'), /JSON.*解析失败/);
});

test('空内容返回空结果，不抛', () => {
  assert.deepEqual(parseImport('').leads, []);
  assert.deepEqual(parseImport('   ').leads, []);
});

test('同一个文件导入两次，key 稳定（不会每次变成新岗位）', () => {
  const text = JSON.stringify([{ company: '甲', title: '后端', url: 'https://example.com/job/123' }]);
  assert.equal(parseImport(text).leads[0].key, parseImport(text).leads[0].key);
});