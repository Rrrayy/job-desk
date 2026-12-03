/**
 * 北森多租户情报源的解析测试（全部吃 fixture，零网络）。
 *
 * fixture 4 条：2027 届、无届别、2026 届（STALE_COHORT）、2024 变更（STALE_AGE）。
 * 字段形状逐项对照 2026-12-01 真响应（77 字段里只取我们用得上的）。
 *
 * 两个必须钉住的事实：
 * ① `JobId` 恒 0，稳定 ID 只能用 `JobAdId`；
 * ② `PostDate` 恒 0001-01-01，postedAt 一律 null，发现日走 firstSeenDate。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/beisen-page.json' with { type: 'json' };
import * as beisen from './beisen.mjs';
import { allowFetch } from '../net.mjs';
import { toRecord } from '../normalize.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const tenant = beisen.TENANTS[0];

function parse(json = fixture, now = NOW) {
  return beisen.parseList(json, tenant, now);
}

describe('beisen · parseList（fixture：4 条真实形态）', () => {
  it('① 字段映射：JobAdId 作稳定 ID、公司=租户标签、薪资取 CashText', () => {
    const parsed = parse();
    assert.equal(parsed.cards, 4);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.stale, 2);
    assert.equal(parsed.sourceId, 'beisen');

    const [first] = parsed.rows;
    assert.equal(first.jobId, 'beisen-430045372');
    assert.equal(first.company, tenant.label);
    assert.equal(first.jobTitle, '2027届校招-软件客户成功经理（北京大客户事业部/北京）(J14689)');
    assert.equal(first.jobType, null);
  });

  it('② PostDate 恒 0001-01-01 ⇒ postedAt 一律 null（不当发布时间用）', () => {
    for (const row of parse().rows) assert.equal(row.postedAt, null);
    const outcome = toRecord(parse().rows[0], beisen);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.record.postedAt, null);
  });

  it('③ 不传 DisplayFields ⇒ LocNames 空就是空，CashText null 就是空，不猜', () => {
    const [first, second] = parse().rows;
    assert.equal(first.city, '');
    assert.equal(first.salary, '');
    assert.equal(second.city, '北京');
    assert.equal(second.salary, '20-30k');
  });

  it('④ 链接是租户主页，绝不带假岗位详情页 /campus/position/<id>', () => {
    for (const row of parse().rows) {
      assert.equal(row.url, tenant.homeUrl);
      assert.ok(!row.url.includes('/campus/position/'));
    }
  });

  it('④a Category=[2] 固定校招 ⇒ 留下来的行 kind 全是 campus', () => {
    const parsed = parse();
    assert.equal(parsed.rows.length, 2);
    for (const row of parsed.rows) assert.equal(row.kind, 'campus');
    assert.equal(toRecord(parsed.rows[0], beisen).record.kind, 'campus');
  });

  it('⑤ 坏响应抛错，不静默返回空数组', () => {
    assert.throws(() => parse({}), /北森响应缺少 Data/);
    assert.throws(() => parse(null), /北森响应缺少 Data/);
  });
});

describe('beisen · isStale（两种届别写法 + ChangeDate 兜底）', () => {
  it('⑥ 20xx届 / 【xx届】 / 裸 xx届 三种都判 STALE_COHORT', () => {
    for (const title of ['2026届-软件交付经理', '【26届】软件交付经理', '26届-软件交付经理']) {
      assert.equal(beisen.isStale({ JobAdName: title }, NOW), 'STALE_COHORT', title);
    }
  });

  it('⑦ 当前届（27届）不误杀；2027届 不被读成 27届', () => {
    assert.equal(beisen.isStale({ JobAdName: '27届校招-软件开发' }, NOW), null);
    assert.equal(beisen.isStale({ JobAdName: '2027届校招-软件开发' }, NOW), null);
  });

  it('⑧ 读不出届别时用 ChangeDate 超 270 天兜底；PostDate 不参与判定', () => {
    assert.equal(beisen.isStale({ JobAdName: '系统支持顾问', ChangeDate: '2024-08-01T00:00:00' }, NOW), 'STALE_AGE');
    assert.equal(beisen.isStale({ JobAdName: '系统支持顾问', ChangeDate: '2026-11-01T00:00:00' }, NOW), null);
    assert.equal(beisen.isStale({ JobAdName: '系统支持顾问', ChangeDate: '0001-01-01T00:00:00' }, NOW), null);
    assert.equal(beisen.isStale({ JobAdName: '系统支持顾问' }, NOW), null);
  });
});

describe('beisen · 只读端点与源声明', () => {
  it('⑨ 每个租户一条 POST 只读声明，且 URL 精确命中白名单（多一个字母都不行）', () => {
    assert.equal(beisen.readOnlyEndpoints.length, beisen.TENANTS.length);
    for (const tenant of beisen.TENANTS) {
      const url = `https://${tenant.subdomain}.zhiye.com/api/Jobad/GetJobAdPageList`;
      const hit = beisen.readOnlyEndpoints.find((ep) => ep.url === url);
      assert.ok(hit, `缺只读声明：${url}`);
      assert.equal(hit.method, 'POST');
      assert.equal(hit.readOnly, true);
      assert.ok(hit.reason.length >= 10);
      assert.equal(allowFetch(url, 'POST', 'beisen', [beisen]).endpoint.url, url);
      assert.throws(() => allowFetch(`${url}Evil`, 'POST', 'beisen', [beisen]), /未在源的 readOnlyEndpoints/);
    }
  });

  it('⑩ intervalHours ≥1、不靠 jobType 过滤、渠道写官网', () => {
    assert.equal(beisen.intervalHours, 1);
    assert.equal(beisen.filters.jobTypeAllow, null);
    assert.equal(beisen.channel, '官网');
    assert.equal(beisen.endpoints.length, 0); // 没有 GET 端点
  });
});
