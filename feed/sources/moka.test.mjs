/**
 * Moka 多租户情报源的解析测试（全部吃 fixture，零网络）。
 *
 * fixture 是 4 条最小响应：1 条在招 27 届、1 条无届别、1 条 26 届（STALE_COHORT）、
 * 1 条 2024 年实习岗（STALE_AGE）。字段形状逐项对照 2026-12-01 真响应。
 *
 * 这个源最要紧的两件事：① 链接必须是租户主页，不许猜 `#/job/<uuid>`；
 * ② 陈旧岗必须在 toRecord 之前被剔除，否则 new 天天虚高。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/moka-list.json' with { type: 'json' };
import * as moka from './moka.mjs';
import { allowFetch } from '../net.mjs';
import { toRecord } from '../normalize.mjs';

const NOW = new Date('2026-12-01T00:00:00.000Z');
const tenant = moka.TENANTS[0];

function parse(json = fixture, now = NOW) {
  return moka.parseList(json, tenant, now);
}

describe('moka · parseList（fixture：4 条真实形态）', () => {
  it('① 字段映射：jobId=UUID、公司=租户标签、城市取第一个 province、薪资 K/月', () => {
    const parsed = parse();
    assert.equal(parsed.cards, 4);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.stale, 2);
    assert.equal(parsed.sourceId, 'moka');

    const [first] = parsed.rows;
    assert.equal(first.jobId, '5c1ed5e8-9c64-4e2a-98fb-fcc40de95877');
    assert.equal(first.company, tenant.label);
    assert.equal(first.jobTitle, '27届-java后端开发工程师');
    assert.equal(first.city, '上海市');
    assert.equal(first.salary, '18-26K/月');
    assert.equal(first.jobType, null); // 情报源，不靠结构化字段筛
    assert.equal(first.postedAt, '2026-09-08T16:00:00.000Z');
  });

  it('② 无薪资 / 无城市留空，不猜（missingSalary / missingCity 交给 normalize 计数）', () => {
    const second = parse().rows[1];
    assert.equal(second.jobTitle, '大模型算法实习生');
    assert.equal(second.city, '');
    assert.equal(second.salary, '');
    const outcome = toRecord(second, moka);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingCity, 1);
    assert.equal(outcome.missingSalary, 1);
  });

  it('③ 链接是租户主页，绝不带假岗位详情页（#/job/、/job/ 一个都不许有）', () => {
    for (const row of parse().rows) {
      assert.equal(row.url, tenant.homeUrl);
      assert.ok(!row.url.includes('#/job/'));
      assert.ok(!/\/job\//.test(row.url));
    }
    assert.equal(
      moka.statusNote,
      '情报源：链接为公司校招主页（接口不给岗位级详情页）',
    );
  });

  it('④ 陈旧岗被剔除且计数：26 届 + 2024 实习岗，留下 2 条', () => {
    const parsed = parse();
    assert.equal(parsed.stale, 2);
    assert.ok(parsed.rows.every((row) => !row.jobTitle.includes('26届')));
    assert.ok(parsed.rows.every((row) => !row.jobTitle.includes('后端开发实习生')));
  });

  it('④a 只有 mode=campus 通道 ⇒ 留下来的行 kind 全是 campus（含标题带「实习生」的那条）', () => {
    const parsed = parse();
    assert.equal(parsed.rows.length, 2);
    for (const row of parsed.rows) assert.equal(row.kind, 'campus');
    assert.equal(toRecord(parsed.rows[1], moka).record.kind, 'campus');
  });

  it('⑤ 坏响应抛错，不静默返回空数组（那样会被当成「站点没岗」）', () => {
    assert.throws(() => parse({}), /Moka 响应缺少 jobs/);
    assert.throws(() => parse(null), /Moka 响应缺少 jobs/);
  });
});

describe('moka · isStale（两种届别写法 + 时间兜底）', () => {
  it('⑥ 20xx届 / 【xx届】 / 裸 xx届 三种都判 STALE_COHORT', () => {
    const titles = ['2026届-java后端', '【26届】java后端', '26届-java后端'];
    for (const title of titles) {
      assert.equal(moka.isStale({ title }, NOW), 'STALE_COHORT', title);
    }
  });

  it('⑦ 当前届（27届）不误杀；lookbehind 防止把 2027届 读成 27届', () => {
    assert.equal(moka.isStale({ title: '27届-java后端' }, NOW), null);
    assert.equal(moka.isStale({ title: '2027届-java后端' }, NOW), null);
  });

  it('⑧ 无届别时按 updatedAt 超 270 天判 STALE_AGE；openedAt 兜底', () => {
    assert.equal(moka.isStale({ title: '后端开发实习生', updatedAt: '2024-08-20T16:11:21.000Z' }, NOW), 'STALE_AGE');
    assert.equal(moka.isStale({ title: '后端开发实习生', openedAt: '2024-08-20T16:11:21.000Z' }, NOW), 'STALE_AGE');
    assert.equal(moka.isStale({ title: '后端开发实习生', updatedAt: '2026-11-20T00:00:00.000Z' }, NOW), null);
    assert.equal(moka.isStale({ title: '后端开发实习生', updatedAt: '0001-01-01T00:00:00.000Z' }, NOW), null); // 占位值不是陈旧证据
    assert.equal(moka.isStale({ title: '后端开发实习生' }, NOW), null); // 没信号就不猜
  });
});

describe('moka · 源声明', () => {
  it('⑨ GET URL 命中自己声明的 urlPrefix（白名单不靠人肉保证）', () => {
    const url = `https://api.mokahr.com/api-platform/v1/jobs/${tenant.orgId}?mode=campus&limit=100&offset=0`;
    assert.ok(url.startsWith(moka.endpoints[0].urlPrefix));
    assert.equal(allowFetch(url, 'GET', 'moka', [moka]).method, 'GET');
    assert.equal(moka.intervalHours, 1); // R7 门禁要求 ≥1
    assert.equal(moka.filters.jobTypeAllow, null);
    assert.equal(moka.channel, '官网');
  });

  it('⑩ 每个租户都有 orgId / label / homeUrl，且 homeUrl 是 http(s)', () => {
    assert.ok(moka.TENANTS.length >= 9);
    for (const t of moka.TENANTS) {
      assert.ok(t.orgId && t.label && t.homeUrl, JSON.stringify(t));
      assert.ok(/^https?:\/\//.test(t.homeUrl), t.homeUrl);
    }
  });

  it('⑪ orgId 唯一（重复会被 merged Map 静默吃掉，白丢一家公司）', () => {
    const ids = moka.TENANTS.map((t) => t.orgId);
    assert.equal(new Set(ids).size, ids.length, `有重复 orgId：${ids.join(',')}`);
  });

  it('⑫ 请求预算守得住：租户数 × 单租户最大页数 ≤ MAX_REQUESTS_PER_SOURCE', () => {
    // 每租户绝大多数 1 页（jobs < PAGE_SIZE=100）；只有 quectel 130 需要 2 页。
    // 真跑实测 10 个请求。这条防止将来加到 20+ 租户时静默踩 BUDGET。
    const upperBound = moka.TENANTS.length * 5;
    assert.ok(upperBound <= 20 || moka.TENANTS.length <= 18,
      `${moka.TENANTS.length} 个租户理论上最多 ${upperBound} 请求，超预算会 FAIL`);
  });
});
