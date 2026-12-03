/**
 * 快手校园招聘源的解析测试（全部吃 fixture 与纯函数，零真网络）。
 *
 * fixture 的 list 只截 2 条（1 校招 + 1 实习），字段形状逐项对照 2026-12-02 真响应。
 * 这个源最要紧的三件事：
 * ① 链接必须是校招主页，不许猜 SPA hash 详情页（真 id 与瞎编 id 返回字节完全相同）；
 * ② 岗位名只 trim，JD 不进岗位名；
 * ③ 校招/实习同接口，靠 positionNatureCode 分通道计数，两种都要保留。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/kuaishou-list.json' with { type: 'json' };
import * as kuaishou from './kuaishou.mjs';
import { SOURCES } from './index.mjs';
import { allowFetch, MAX_REQUESTS_PER_SOURCE } from '../net.mjs';
import { toRecord } from '../normalize.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const OLD_MS = Date.parse('2024-08-20T00:00:00.000Z');
const RECENT_MS = Date.parse('2026-11-20T00:00:00.000Z');
const HOME_URL = 'https://campus.kuaishou.cn/#/campus/jobs';

function parse(json = fixture, label = 'page=1', now = NOW) {
  return kuaishou.parseList(json, label, now);
}

describe('kuaishou · parseList（fixture：1 校招 + 1 实习）', () => {
  it('① 字段映射：jobId=id、公司=快手、薪资空、链接逐字节等于主页', () => {
    const parsed = parse();
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.stale, 0);
    assert.equal(parsed.sourceId, 'kuaishou');

    const [first] = parsed.rows;
    assert.equal(first.jobId, '14076');
    assert.equal(first.company, '快手');
    assert.equal(first.jobTitle, '投资者关系专员');
    assert.equal(first.jobType, null);
    assert.equal(first.salary, '');
    assert.equal(first.url, HOME_URL);
    assert.equal(first.url, 'https://campus.kuaishou.cn/#/campus/jobs');
    assert.ok(!first.url.includes('positionId='));
    assert.ok(!first.url.includes('/positions/'));
  });

  it('② 岗位名只 trim；JD 字段不进岗位名', () => {
    const second = parse().rows[1];
    assert.equal(second.jobTitle, '游戏投放优化师（实习）');
    assert.equal(second.jobTitle, fixture.result.list[1].name.trim());
    assert.ok(!second.jobTitle.includes('投放执行'));

    const padded = {
      ...fixture,
      result: { ...fixture.result, list: [{ ...fixture.result.list[0], name: '  A  B  ' }] },
    };
    assert.equal(parse(padded).rows[0].jobTitle, 'A  B');
  });

  it('③ 多城市按 / 连接且顺序原样；取不到就留空，不猜', () => {
    const [first, second] = parse().rows;
    assert.equal(first.city, '北京');
    assert.equal(second.city, '深圳/杭州');

    const empty = {
      ...fixture,
      result: { ...fixture.result, list: [{ ...fixture.result.list[0], workLocationDicts: [] }] },
    };
    assert.equal(parse(empty).rows[0].city, '');
    const missing = {
      ...fixture,
      result: { ...fixture.result, list: [{ ...fixture.result.list[0], workLocationDicts: null }] },
    };
    assert.equal(parse(missing).rows[0].city, '');
  });

  it('④ updateTime（epoch ms）转 UTC ISO 带 Z；占位值返回 null', () => {
    const [first, second] = parse().rows;
    assert.equal(first.postedAt, '2026-11-25T10:38:05.000Z');
    assert.equal(second.postedAt, '2026-09-23T04:13:53.000Z');
    assert.ok(first.postedAt.endsWith('Z'));

    const placeholder = {
      ...fixture,
      result: { ...fixture.result, list: [{ ...fixture.result.list[0], updateTime: 0 }] },
    };
    assert.equal(parse(placeholder).rows[0].postedAt, null);
  });

  it('⑤ 校招/实习同接口，按 positionNatureCode 分通道计数且两种都保留', () => {
    const parsed = parse();
    assert.deepEqual(parsed.channels, { campus: 1, intern: 1, other: 0 });
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].jobId, '14076');
    assert.equal(parsed.rows[1].jobId, '13593');
  });

  it('⑤a kind 按 positionNatureCode 映射：fulltime→campus、intern→intern，未知→空', () => {
    const parsed = parse();
    assert.deepEqual(parsed.rows.map((row) => row.kind), ['campus', 'intern']);
    assert.deepEqual(parsed.rows.map((row) => toRecord(row, kuaishou).record.kind), ['campus', 'intern']);

    const unknown = {
      ...fixture,
      result: { ...fixture.result, list: [{ ...fixture.result.list[0], positionNatureCode: 'parttime' }] },
    };
    const parsedUnknown = parse(unknown);
    assert.equal(parsedUnknown.rows[0].kind, '');
    assert.deepEqual(parsedUnknown.channels, { campus: 0, intern: 0, other: 1 });
  });

  it('⑥ normalize 消费：required 齐全、missingSalary 计数、来源=官网', () => {
    const outcome = toRecord(parse().rows[0], kuaishou);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingCity, 0);
    assert.equal(outcome.missingSalary, 1);
    assert.equal(outcome.record.channel, '官网');
    assert.equal(outcome.record.sourceId, 'kuaishou');
  });

  it('⑦ 坏响应抛错，不静默返回空数组（那样会被当成「站点没岗」）', () => {
    assert.throws(() => parse({}), /快手响应\(page=1\)异常/);
    assert.throws(() => parse(null), /快手响应\(page=1\)异常/);
    assert.throws(() => parse({ code: 40014, message: 'parameter is incorrect' }), /快手响应\(page=1\)异常/);
    assert.throws(() => parse({ code: 0, result: { list: {} } }), /result.list 不是数组/);
  });
});

describe('kuaishou · isStale（三种届别写法 + epoch ms 时间兜底）', () => {
  it('⑧ 20xx届 / 【xx届】 / 裸 xx届 都判 STALE_COHORT', () => {
    for (const name of ['2026届-算法工程师', '【26届】算法工程师', '26届-算法工程师']) {
      assert.equal(kuaishou.isStale({ name }, NOW), 'STALE_COHORT', name);
    }
  });

  it('⑨ 当前届（27届）不误杀；lookbehind 防止把 2027届 读成 27届', () => {
    assert.equal(kuaishou.isStale({ name: '27届-算法工程师' }, NOW), null);
    assert.equal(kuaishou.isStale({ name: '2027届-算法工程师' }, NOW), null);
    assert.equal(kuaishou.isStale({ name: '【27届】算法工程师' }, NOW), null);
  });

  it('⑩ epoch ms 超 270 天判 STALE_AGE；字符串时间与 hot 时间做兜底', () => {
    assert.equal(kuaishou.isStale({ name: '算法工程师', updateTime: OLD_MS }, NOW), 'STALE_AGE');
    assert.equal(kuaishou.isStale({ name: '算法工程师', releaseTime: '2024-08-20 16:11:21' }, NOW), 'STALE_AGE');
    assert.equal(kuaishou.isStale({ name: '算法工程师', ifRecruitWebsiteHot: OLD_MS }, NOW), 'STALE_AGE');
    assert.equal(kuaishou.isStale({ name: '算法工程师', updateTime: RECENT_MS }, NOW), null);
  });

  it('⑪ 三个时间信号取最近的一个：老首发 + 新更新不算陈旧岗', () => {
    assert.equal(
      kuaishou.isStale(
        { name: '算法工程师', updateTime: RECENT_MS, releaseTime: '2024-01-01 00:00:00' },
        NOW,
      ),
      null,
    );
  });

  it('⑫ 占位时间当无信号；无信号就不猜', () => {
    assert.equal(
      kuaishou.isStale(
        {
          name: '算法工程师',
          updateTime: 0,
          releaseTime: '0001-01-01 00:00:00',
          ifRecruitWebsiteHot: 0,
        },
        NOW,
      ),
      null,
    );
    assert.equal(kuaishou.isStale({ name: '算法工程师' }, NOW), null);
  });

  it('⑬ 陈旧岗在 toRow 之前剔除并计数', () => {
    const staleFixture = {
      ...fixture,
      result: {
        ...fixture.result,
        list: [
          fixture.result.list[0],
          {
            ...fixture.result.list[1],
            updateTime: OLD_MS,
            releaseTime: '2024-08-20 16:11:21',
            ifRecruitWebsiteHot: OLD_MS,
          },
        ],
      },
    };
    const parsed = parse(staleFixture);
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.stale, 1);
    assert.equal(parsed.rows[0].jobId, '14076');
  });
});

describe('kuaishou · 源声明与白名单', () => {
  it('⑭ intervalHours ≥1 / channel 官网 / 情报源 filters 口径', () => {
    assert.ok(kuaishou.intervalHours >= 1);
    assert.equal(kuaishou.channel, '官网');
    assert.equal(kuaishou.filters.jobTypeAllow, null);
    assert.equal(kuaishou.filters.titleAllow, null);
    assert.ok(kuaishou.filters.titleDeny instanceof RegExp);
    assert.equal(kuaishou.expect.minRows, 3);
  });

  it('⑮ POST 列表接口命中 allowFetch 的只读声明', () => {
    const endpoint = kuaishou.readOnlyEndpoints[0];
    assert.equal(endpoint.method, 'POST');
    assert.equal(endpoint.readOnly, true);
    assert.ok(endpoint.reason.length >= 10);
    const allowed = allowFetch(endpoint.url, 'POST', 'kuaishou', [kuaishou]);
    assert.equal(allowed.method, 'POST');
    assert.equal(allowed.endpoint.sourceId, 'kuaishou');
    assert.equal(allowed.endpoint.readOnly, true);
  });

  it('⑯ source id 与其它 5 个源不冲突（seen.json 的 key 前缀不能撞车）', () => {
    const ids = SOURCES.map((source) => source.id);
    assert.equal(ids.length, 7);
    assert.equal(new Set(ids).size, ids.length, `有重复 source id：${ids.join(', ')}`);
    assert.ok(ids.includes('kuaishou'));
  });

  it('⑰ 请求预算守得住：7 页 ≤ MAX_REQUESTS_PER_SOURCE', () => {
    // pageSize=100、实测 total=693 ⇒ 7 页；无 csrf 请求。
    assert.ok(7 <= MAX_REQUESTS_PER_SOURCE, `7 > ${MAX_REQUESTS_PER_SOURCE}`);
  });
});
