import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatSalary, parseList } from '../sources/ncss.mjs';

/**
 * 国家大学生就业服务平台（教育部）是目前唯一能稳定拿到「央国企 / 机关事业单位」
 * 技术岗的公开渠道。它的接口结构与别家不同，所以单独钉测试。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-04T00:00:00Z');
const fixture = (name) => JSON.parse(readFileSync(join(HERE, '..', 'sources', 'fixtures', name), 'utf8'));

test('薪资：千元/月 的两种形态', () => {
  assert.equal(formatSalary(8, 10), '8-10K/月');
  assert.equal(formatSalary(12, 12), '12K/月');
  assert.equal(formatSalary(12, 0), '12K/月');
  assert.equal(formatSalary(0, 0), '', '没公开就不要编');
});

test('解析：字段映射正确，单位性质要带上', () => {
  const { leads, cards } = parseList(fixture('ncss-list.json'), { now: NOW });
  assert.ok(cards >= 3);
  assert.ok(leads.length >= 1);

  const lead = leads[0];
  assert.equal(lead.sourceId, 'ncss');
  assert.match(lead.url, /^https:\/\/job\.ncss\.cn\/student\/jobs\/.+\/detail\.html$/);
  assert.ok(lead.company.length > 0);
  assert.ok(lead.title.length > 0);
  // 单位性质是这个源最有价值的信息
  assert.ok(leads.some((item) => item.owner.includes('国有') || item.owner.includes('机关')));
});

test('解析：非技术岗被剔除（与其它源同一套方向白名单）', () => {
  const payload = {
    data: {
      list: [
        { jobId: 'a', jobName: '后端开发工程师', recName: '某国企', areaCodeName: '江苏', publishDate: Date.parse('2026-11-20') },
        { jobId: 'b', jobName: '市场专员', recName: '某公司', areaCodeName: '江苏' },
        { jobId: 'c', jobName: '资深后端工程师', recName: '某公司', areaCodeName: '江苏' },
      ],
    },
  };
  const { leads, filtered } = parseList(payload, { now: NOW });
  assert.equal(leads.length, 1);
  assert.equal(leads[0].title, '后端开发工程师');
  assert.equal(filtered, 2);
});

test('解析：结构不对就抛，不返回空数组冒充「今天没岗位」', () => {
  assert.throws(() => parseList({}, { now: NOW }), /没有 data\.list/);
});

test('解析：标题写了「实习」才算实习，否则不猜', () => {
  const payload = {
    data: {
      list: [
        { jobId: 'a', jobName: '后端开发实习生', recName: '甲', areaCodeName: '江苏' },
        { jobId: 'b', jobName: '后端开发工程师', recName: '乙', areaCodeName: '江苏' },
      ],
    },
  };
  const { leads } = parseList(payload, { now: NOW });
  assert.equal(leads.find((item) => item.title.includes('实习生')).kind, 'intern');
  assert.equal(leads.find((item) => item.title === '后端开发工程师').kind, '');
});