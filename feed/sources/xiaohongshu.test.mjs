/**
 * 小红书自建招聘源的解析测试（全部吃 fixture 与纯函数，零真网络）。
 *
 * fixture 的 list 只截 2 条真实岗位（2026-12-02 实测抓取，JD 字段截断到 120 字），
 * 分页元数据按 pageSize=100 实测填（campus total=533 ⇒ 6 页）。
 *
 * 这个源最要紧的四件事：
 * ① 链接必须是真实 SPA 路由详情页 `https://job.xiaohongshu.com/<channel>/position/<id>`，
 *    campus 通道走 /campus/position/、intern 通道走 /intern/position/；
 * ② 岗位名只 trim，不许加「校招 / 实习」前缀（那会改写用户看到的岗位）；
 * ③ 陈旧岗必须在 toRecord 之前剔除，否则 new 天天虚高；
 * ④ `publishTime` 是纯日期，原样透传，不补时间、不加 Z。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/xiaohongshu-list.json' with { type: 'json' };
import * as xiaohongshu from './xiaohongshu.mjs';
import { SOURCES } from './index.mjs';
import { allowFetch, MAX_REQUESTS_PER_SOURCE } from '../net.mjs';
import { toRecord } from '../normalize.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const CAMPUS = { label: '校招', path: 'campus' };
const INTERN = { label: '实习', path: 'intern' };

function parse(json = fixture, channel = CAMPUS, now = NOW) {
  return xiaohongshu.parseList(json, channel, now);
}

describe('xiaohongshu · parseList（fixture：2 条真实形态岗位）', () => {
  it('① 字段映射 + campus 通道详情页 URL 逐字节正确', () => {
    const parsed = parse();
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.stale, 0);
    assert.equal(parsed.sourceId, 'xiaohongshu');

    const [first] = parsed.rows;
    assert.equal(first.jobId, '20870');
    assert.equal(first.company, '小红书');
    assert.equal(first.jobTitle, '【REDstar】NLP/多模态算法工程师-交易/商业化治理');
    assert.equal(first.jobType, null);
    assert.equal(first.url, 'https://job.xiaohongshu.com/campus/position/20870');
    assert.equal(first.url, `https://job.xiaohongshu.com/campus/position/${first.jobId}`);
  });

  it('② intern 通道走 /intern/position/ 路由段', () => {
    const parsed = parse(fixture, INTERN);
    assert.equal(parsed.rows[0].url, 'https://job.xiaohongshu.com/intern/position/20870');
  });

  it('②a kind 两通道都覆盖：campus→campus、intern→intern；单条 recruitType 优先于本页 body', () => {
    const campus = parse(fixture, CAMPUS);
    const intern = parse(fixture, INTERN);
    assert.deepEqual(campus.rows.map((row) => row.kind), ['campus', 'campus']);
    assert.deepEqual(intern.rows.map((row) => row.kind), ['intern', 'intern']);
    assert.equal(toRecord(campus.rows[0], xiaohongshu).record.kind, 'campus');
    assert.equal(toRecord(intern.rows[0], xiaohongshu).record.kind, 'intern');

    // 单条自带合法 recruitType：优先用它，即使本页请求的是 campus
    const ownIntern = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], recruitType: 'intern' }] },
    };
    assert.equal(parse(ownIntern, CAMPUS).rows[0].kind, 'intern');

    // 站点自己的 intern_recruit 不在契约里 ⇒ 用本页请求的 body 值（campus）兜底
    const siteValue = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], recruitType: 'intern_recruit' }] },
    };
    assert.equal(parse(siteValue, CAMPUS).rows[0].kind, 'campus');
    assert.equal(parse(siteValue, INTERN).rows[0].kind, 'intern');
  });

  it('③ 岗位名不改写：只 trim 首尾，不加校招/实习前缀、不动中间空白', () => {
    const second = parse().rows[1];
    assert.equal(second.jobTitle, '【REDstar】全域推荐算法工程师');
    assert.equal(second.jobTitle, fixture.data.list[1].positionName.trim());
    assert.ok(!/^(校招|实习)[:：]/.test(second.jobTitle));

    const padded = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], positionName: '  A  B  ' }] },
    };
    assert.equal(parse(padded).rows[0].jobTitle, 'A  B');
  });

  it('④ city 顿号分隔原样保留；接口无薪资字段 ⇒ salary 空且 missingSalary 计数', () => {
    const [first, second] = parse().rows;
    assert.equal(first.city, '北京市，上海市，杭州市');
    assert.equal(second.city, '北京市，上海市');
    for (const row of parse().rows) assert.equal(row.salary, '');

    const outcome = toRecord(first, xiaohongshu);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingCity, 0);
    assert.equal(outcome.missingSalary, 1);
    assert.equal(outcome.record.channel, '官网');
  });

  it('⑤ publishTime 纯日期原样透传（不补 T00:00:00），坏值返回 null', () => {
    const [first, second] = parse().rows;
    assert.equal(first.postedAt, '2026-12-02');
    assert.equal(second.postedAt, '2026-12-02');
    assert.ok(!first.postedAt.includes('T'));

    const missing = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], publishTime: null }] },
    };
    assert.equal(parse(missing).rows[0].postedAt, null);
    const bad = {
      ...fixture,
      data: { ...fixture.data, list: [{ ...fixture.data.list[0], publishTime: '2026/12/02' }] },
    };
    assert.equal(parse(bad).rows[0].postedAt, null);
  });

  it('⑥ 坏响应抛错，不静默返回空数组（那样会被当成「站点没岗」）', () => {
    assert.throws(() => parse({}), /小红书响应\(校招\)异常/);
    assert.throws(() => parse(null), /小红书响应\(校招\)异常/);
    assert.throws(
      () => parse({ statusCode: 999, alertMsg: '招聘类型参数异常', data: null }),
      /小红书响应\(校招\)异常/,
    );
    assert.throws(() => parse({ statusCode: 999, alertMsg: '招聘类型参数异常', data: null }), /招聘类型参数异常/);
    assert.throws(() => parse({ statusCode: 200, data: { list: {} } }), /data.list 不是数组/);
  });
});

describe('xiaohongshu · isStale（三种届别写法 + 时间兜底）', () => {
  it('⑦ 20xx届 / 【xx届】 / 裸 xx届 都判 STALE_COHORT', () => {
    const titles = ['2026届-java后端', '【26届】java后端', '26届-java后端'];
    for (const positionName of titles) {
      assert.equal(xiaohongshu.isStale({ positionName }, NOW), 'STALE_COHORT', positionName);
    }
  });

  it('⑧ 当前届（27届）不误杀；lookbehind 防止把 2027届 读成 27届', () => {
    assert.equal(xiaohongshu.isStale({ positionName: '27届-算法工程师' }, NOW), null);
    assert.equal(xiaohongshu.isStale({ positionName: '2027届-算法工程师' }, NOW), null);
    assert.equal(xiaohongshu.isStale({ positionName: '【27届】算法工程师' }, NOW), null);
  });

  it('⑨ 无届别时按 publishTime 超 270 天判 STALE_AGE；占位日期当无信号', () => {
    assert.equal(xiaohongshu.isStale({ positionName: '算法实习生', publishTime: '2025-01-10' }, NOW), 'STALE_AGE');
    assert.equal(xiaohongshu.isStale({ positionName: '算法实习生', publishTime: '2026-11-20' }, NOW), null);
    assert.equal(xiaohongshu.isStale({ positionName: '算法实习生', publishTime: '0001-01-01' }, NOW), null);
    assert.equal(xiaohongshu.isStale({ positionName: '算法实习生' }, NOW), null);
  });

  it('⑩ 陈旧岗在 toRow 之前剔除并计数（fixture 版本）', () => {
    const staleFixture = {
      ...fixture,
      data: {
        ...fixture.data,
        list: [
          fixture.data.list[0],
          { ...fixture.data.list[1], positionName: '2026届-推荐算法工程师', publishTime: '2025-09-01' },
        ],
      },
    };
    const parsed = parse(staleFixture);
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.stale, 1);
    assert.equal(parsed.rows[0].jobId, '20870');
  });
});

describe('xiaohongshu · 源声明与白名单', () => {
  it('⑪ intervalHours ≥1 / channel 官网 / 情报源 filters 口径', () => {
    assert.ok(xiaohongshu.intervalHours >= 1);
    assert.equal(xiaohongshu.intervalHours, 1);
    assert.equal(xiaohongshu.channel, '官网');
    assert.equal(xiaohongshu.filters.jobTypeAllow, null);
    assert.equal(xiaohongshu.filters.titleAllow, null);
    assert.ok(xiaohongshu.filters.titleDeny instanceof RegExp);
    assert.equal(xiaohongshu.expect.minRows, 3);
  });

  it('⑫ POST 列表接口命中 allowFetch 的只读声明', () => {
    const endpoint = xiaohongshu.readOnlyEndpoints[0];
    assert.equal(endpoint.method, 'POST');
    assert.equal(endpoint.readOnly, true);
    assert.ok(endpoint.reason.length >= 10);
    const allowed = allowFetch(endpoint.url, 'POST', 'xiaohongshu', [xiaohongshu]);
    assert.equal(allowed.method, 'POST');
    assert.equal(allowed.endpoint.sourceId, 'xiaohongshu');
    assert.equal(allowed.endpoint.readOnly, true);
  });

  it('⑬ source id 与其它源不冲突（seen.json 的 key 前缀不能撞车）', () => {
    const ids = SOURCES.map((source) => source.id);
    assert.equal(new Set(ids).size, ids.length, `有重复 source id：${ids.join(', ')}`);
    assert.ok(ids.includes('xiaohongshu'));
  });

  it('⑭ 请求预算守得住：2 通道 × 8 页上限 ≤ MAX_REQUESTS_PER_SOURCE', () => {
    // pageSize=100 实测 campus 6 页 + intern 3 页；上限按 2×8 算仍低于 20 次预算。
    const upperBound = 2 * 8;
    assert.ok(upperBound <= MAX_REQUESTS_PER_SOURCE, `${upperBound} > ${MAX_REQUESTS_PER_SOURCE}`);
  });
});
