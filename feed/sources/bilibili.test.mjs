/**
 * B站自建招聘源的解析测试（全部吃 fixture 与纯函数，零真网络）。
 *
 * fixture 的 list 只截 2 条岗位，分页元数据按 pageSize=100 实测填（校招 total=83 ⇒ 1 页）。
 *
 * 这个源最要紧的三件事：
 * ① 链接必须是真实详情页 `https://jobs.bilibili.com/campus/positions/<id>`，逐字节对齐；
 * ② 岗位名只 trim，不许加「校招 / 实习」前缀（那会改写用户看到的岗位）；
 * ③ 陈旧岗必须在 toRecord 之前剔除，否则 new 天天虚高。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/bilibili-list.json' with { type: 'json' };
import * as bilibili from './bilibili.mjs';
import { SOURCES } from './index.mjs';
import { allowFetch, MAX_REQUESTS_PER_SOURCE } from '../net.mjs';
import { toRecord } from '../normalize.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');

function parse(json = fixture, channel = '校招', now = NOW) {
  return bilibili.parseList(json, channel, now);
}

describe('bilibili · parseList（fixture：2 条真实形态岗位）', () => {
  it('① 字段映射 + 详情页 URL 逐字节正确', () => {
    const parsed = parse();
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.stale, 0);
    assert.equal(parsed.sourceId, 'bilibili');

    const [first] = parsed.rows;
    assert.equal(first.jobId, '29586');
    assert.equal(first.company, '哔哩哔哩');
    assert.equal(first.jobTitle, '【B-UP】强化学习训练算法工程师（校招）');
    assert.equal(first.jobType, null);
    assert.equal(
      first.url,
      'https://jobs.bilibili.com/campus/positions/29586',
    );
    assert.equal(first.url, `https://jobs.bilibili.com/campus/positions/${first.jobId}`);
  });

  it('② 岗位名不改写：只 trim 首尾，不加校招/实习前缀、不动中间空白', () => {
    const second = parse().rows[1];
    assert.equal(second.jobTitle, '游戏客户端开发实习生（实习）');
    assert.equal(second.jobTitle, fixture.data.list[1].positionName.trim());
    assert.ok(!/^(校招|实习)[:：]/.test(second.jobTitle));
    assert.equal(second.jobTitle.includes('  '), false);

    // 中间空白原样保留（normalize 也只 trim 首尾）
    const padded = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], positionName: '  A  B  ' }] },
    };
    assert.equal(parse(padded).rows[0].jobTitle, 'A  B');
  });

  it('②a kind 按当前通道：workType=3 → campus，workType=0 → intern（两种都覆盖）', () => {
    const campus = bilibili.parseList(fixture, '校招', NOW, 'campus');
    const intern = bilibili.parseList(fixture, '实习', NOW, 'intern');
    assert.deepEqual(campus.rows.map((row) => row.kind), ['campus', 'campus']);
    assert.deepEqual(intern.rows.map((row) => row.kind), ['intern', 'intern']);
    // 直接调用只传中文通道名时走同一映射
    assert.deepEqual(bilibili.parseList(fixture, '实习', NOW).rows.map((row) => row.kind), ['intern', 'intern']);
    assert.equal(toRecord(campus.rows[0], bilibili).record.kind, 'campus');
    assert.equal(toRecord(intern.rows[0], bilibili).record.kind, 'intern');
    // 接口行的 recruitType=1 不是契约枚举，不许拿来当 kind
    assert.equal(fixture.data.list[0].recruitType, 1);
  });

  it('③ city 的斜杠原样保留；接口无薪资字段 ⇒ salary 空且 missingSalary 计数', () => {
    const [first, second] = parse().rows;
    assert.equal(first.city, '北京/上海');
    assert.equal(second.city, '上海');
    for (const row of parse().rows) assert.equal(row.salary, '');

    const outcome = toRecord(first, bilibili);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingCity, 0);
    assert.equal(outcome.missingSalary, 1);
    assert.equal(outcome.record.channel, '官网');
  });

  it('④ pushTime 转 ISO 本地时间（不带 Z），坏值返回 null', () => {
    const [first, second] = parse().rows;
    assert.equal(first.postedAt, '2026-11-09T10:49:06');
    assert.equal(second.postedAt, '2026-11-08T09:30:00');
    assert.ok(!first.postedAt.endsWith('Z'));

    const noTime = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], pushTime: '0001-01-01 00:00:00' }] },
    };
    // 占位日期是合法格式 ⇒ 照常转换，但不会被 isStale 当成陈旧岗证据（见 ⑥）
    assert.equal(parse(noTime).rows[0].postedAt, '0001-01-01T00:00:00');
    const missing = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], pushTime: null }] },
    };
    assert.equal(parse(missing).rows[0].postedAt, null);
  });

  it('⑤ 坏响应抛错，不静默返回空数组（那样会被当成「站点没岗」）', () => {
    assert.throws(() => parse({}), /B站响应\(校招\)异常/);
    assert.throws(() => parse(null), /B站响应\(校招\)异常/);
    assert.throws(() => parse({ code: -101, message: 'ajSessionId不能为空' }), /B站响应\(校招\)异常/);
    assert.throws(() => parse({ code: 0, data: { list: {} } }), /data.list 不是数组/);
  });
});

describe('bilibili · isStale（三种届别写法 + 时间兜底）', () => {
  it('⑥ 20xx届 / 【xx届】 / 裸 xx届 都判 STALE_COHORT', () => {
    const titles = ['2026届-java后端', '【26届】java后端', '26届-java后端'];
    for (const positionName of titles) {
      assert.equal(bilibili.isStale({ positionName }, NOW), 'STALE_COHORT', positionName);
    }
  });

  it('⑦ 当前届（27届）不误杀；lookbehind 防止把 2027届 读成 27届', () => {
    assert.equal(bilibili.isStale({ positionName: '27届-算法工程师' }, NOW), null);
    assert.equal(bilibili.isStale({ positionName: '2027届-算法工程师' }, NOW), null);
    assert.equal(bilibili.isStale({ positionName: '【27届】算法工程师' }, NOW), null);
  });

  it('⑧ 无届别时按 pushTime 超 270 天判 STALE_AGE；占位日期当无信号', () => {
    assert.equal(bilibili.isStale({ positionName: '游戏实习生', pushTime: '2024-08-20 16:11:21' }, NOW), 'STALE_AGE');
    assert.equal(bilibili.isStale({ positionName: '游戏实习生', pushTime: '2026-11-20 09:00:00' }, NOW), null);
    assert.equal(bilibili.isStale({ positionName: '游戏实习生', pushTime: '0001-01-01 00:00:00' }, NOW), null);
    assert.equal(bilibili.isStale({ positionName: '游戏实习生' }, NOW), null);
  });

  it('⑨ 陈旧岗在 toRow 之前剔除并计数（fixture 版本）', () => {
    const staleFixture = {
      ...fixture,
      data: {
        ...fixture.data,
        list: [
          fixture.data.list[0],
          { ...fixture.data.list[1], positionName: '2026届-游戏客户端开发', pushTime: '2025-09-01 10:00:00' },
        ],
      },
    };
    const parsed = parse(staleFixture);
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.stale, 1);
    assert.equal(parsed.rows[0].jobId, '29586');
  });
});

describe('bilibili · 源声明与白名单', () => {
  it('⑩ intervalHours ≥1 / channel 官网 / 情报源 filters 口径', () => {
    assert.ok(bilibili.intervalHours >= 1);
    assert.equal(bilibili.intervalHours, 1);
    assert.equal(bilibili.channel, '官网');
    assert.equal(bilibili.filters.jobTypeAllow, null);
    assert.equal(bilibili.filters.titleAllow, null);
    assert.ok(bilibili.filters.titleDeny instanceof RegExp);
    assert.equal(bilibili.expect.minRows, 3);
  });

  it('⑪ POST 列表接口命中 allowFetch 的只读声明', () => {
    const endpoint = bilibili.readOnlyEndpoints[0];
    assert.equal(endpoint.method, 'POST');
    assert.equal(endpoint.readOnly, true);
    assert.ok(endpoint.reason.length >= 10);
    const allowed = allowFetch(endpoint.url, 'POST', 'bilibili', [bilibili]);
    assert.equal(allowed.method, 'POST');
    assert.equal(allowed.endpoint.sourceId, 'bilibili');
    assert.equal(allowed.endpoint.readOnly, true);
  });

  it('⑫ GET csrf 路径命中自己声明的 urlPrefix', () => {
    const url = bilibili.endpoints[0].urlPrefix;
    assert.equal(url, 'https://jobs.bilibili.com/api/auth/v1/csrf/token');
    const allowed = allowFetch(url, 'GET', 'bilibili', [bilibili]);
    assert.equal(allowed.method, 'GET');
    assert.equal(allowed.endpoint.kind, 'get');
    assert.equal(allowed.endpoint.sourceId, 'bilibili');
  });

  it('⑬ source id 与其它源不冲突（seen.json 的 key 前缀不能撞车）', () => {
    const ids = SOURCES.map((source) => source.id);
    assert.equal(ids.length, 7);
    assert.equal(new Set(ids).size, ids.length, `有重复 source id：${ids.join(', ')}`);
    assert.ok(ids.includes('bilibili'));
  });

  it('⑭ 请求预算守得住：1 次 csrf + 2 通道 × 5 页上限 ≤ MAX_REQUESTS_PER_SOURCE', () => {
    // pageSize=100 实测校招 1 页 + 实习 3 页；上限按 2×5 算仍远低于 20 次预算。
    const upperBound = 1 + 2 * 5;
    assert.ok(upperBound <= MAX_REQUESTS_PER_SOURCE, `${upperBound} > ${MAX_REQUESTS_PER_SOURCE}`);
  });
});
