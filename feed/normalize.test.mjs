/**
 * normalize.mjs 的纯函数测试（12 条，规格 §9）。
 *
 * 只 import `node:test` / `node:assert/strict` —— 这是 `check-feed-boundary` R2 给
 * `feed/**\/*.test.mjs` 的全部豁免额度。测试不许碰 fs，所以这一层也就顺带证明了
 * `normalize.mjs` 真的是零 IO、零时钟的纯函数。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyFilters, guardBatch, jobKey, toRecord } from './normalize.mjs';

const SOURCE = { id: 'meituan', channel: '官网' };

/**
 * 一条正常的原始行（美团形状），按需覆盖字段。
 * @param {object} [overrides]
 * @returns {object}
 */
function rawRow(overrides = {}) {
  return {
    jobId: '4697320043',
    company: '美团',
    jobTitle: 'AI全栈工程师',
    city: '北京市',
    salary: '',
    url: 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
    jobType: 2,
    postedAt: '2024-11-30T08:00:00.000Z',
    ...overrides,
  };
}

/** 三张「必填缺一项」的卡片（用于 dropped 计数断言）。 */
function brokenBatch() {
  const rows = [rawRow({ company: '  ' }), rawRow({ jobTitle: '' }), rawRow({ url: '' })];
  return rows.map((row) => toRecord(row, SOURCE));
}

describe('normalize · jobKey', () => {
  it('① 美团：sourceId:jobUnionId', () => {
    assert.equal(jobKey('meituan', '4697320043'), 'meituan:4697320043');
  });

  it('① 实习僧：sourceId:inn_xxx', () => {
    assert.equal(jobKey('shixiseng', 'inn_zui4rxqyfui4'), 'shixiseng:inn_zui4rxqyfui4');
  });

  it('① 空 id 直接抛错（不许造出 "meituan:" 这种 key）', () => {
    assert.throws(() => jobKey('meituan', ''), /jobKey 需要 sourceId 与 jobId/);
    assert.throws(() => jobKey('', '1'), /jobKey 需要 sourceId 与 jobId/);
  });
});

describe('normalize · required 缺失（丢行）', () => {
  it('② 缺 company → MISSING_COMPANY，三张卡共丢 3 行', () => {
    const outcomes = brokenBatch();
    assert.equal(outcomes[0].ok, false);
    assert.equal(outcomes[0].reason, 'MISSING_COMPANY');
    assert.equal(outcomes[0].record, null);
    assert.equal(outcomes.filter((item) => !item.ok).length, 3);
  });

  it('② 缺 jobTitle → MISSING_TITLE，三张卡共丢 3 行', () => {
    const outcomes = brokenBatch();
    assert.equal(outcomes[1].ok, false);
    assert.equal(outcomes[1].reason, 'MISSING_TITLE');
    assert.equal(outcomes.filter((item) => !item.ok).length, 3);
  });

  it('② 缺 url → MISSING_URL，三张卡共丢 3 行', () => {
    const outcomes = brokenBatch();
    assert.equal(outcomes[2].ok, false);
    assert.equal(outcomes[2].reason, 'MISSING_URL');
    assert.equal(outcomes.filter((item) => !item.ok).length, 3);
  });
});

describe('normalize · optional 缺失（留空 + 计数）', () => {
  it('③ 缺 city → 留空，missingCity=1，行仍然入库', () => {
    const outcome = toRecord(rawRow({ city: '' }), SOURCE);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingCity, 1);
    assert.equal(outcome.record.city, '');
  });

  it('③ 缺 salary → 留空，missingSalary=1（美团恒缺，属预期）', () => {
    const outcome = toRecord(rawRow({ salary: '' }), SOURCE);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingSalary, 1);
    assert.equal(outcome.record.salary, '');
    // 岗位名不许改写：只 trim 首尾
    assert.equal(toRecord(rawRow({ jobTitle: '  AI全栈工程师  ' }), SOURCE).record.jobTitle, 'AI全栈工程师');
  });

  it('③a kind 合法值 intern / campus 原样透传进 record', () => {
    for (const kind of ['intern', 'campus']) {
      const outcome = toRecord(rawRow({ kind }), SOURCE);
      assert.equal(outcome.ok, true);
      assert.equal(outcome.record.kind, kind);
    }
  });

  it('③b 非法 kind 一律归空串：未知枚举、大小写、数字、对象、null、缺失', () => {
    const badKinds = ['social', 'INTERN', 'Campus', ' intern', 'fulltime', 2, {}, [], null, undefined, ''];
    for (const kind of badKinds) {
      const outcome = toRecord(rawRow({ kind }), SOURCE);
      assert.equal(outcome.ok, true, `kind=${JSON.stringify(kind)} 不该让整行被丢`);
      assert.equal(outcome.record.kind, '', `kind=${JSON.stringify(kind)} 应归空串`);
    }
    // 完全没给 kind 的旧源同样归空串，不靠标题猜
    assert.equal(toRecord(rawRow(), SOURCE).record.kind, '');
    assert.equal(toRecord(rawRow({ jobTitle: '后端开发实习生' }), SOURCE).record.kind, '');
  });
});

describe('normalize · guardBatch（判定顺序写死）', () => {
  const expect = { minRows: 5, minCompleteness: 0.8 };

  it('④ cards=0 → SELECTOR_DECAY', () => {
    const outcome = guardBatch({ cards: 0, rows: [], glyphMisses: 0 }, expect);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'SELECTOR_DECAY');
    assert.equal(outcome.detail, 'cards=0');
  });

  it('④ cards=4 < minRows=5 → SELECTOR_DECAY', () => {
    const rows = Array.from({ length: 4 }, () => rawRow());
    const outcome = guardBatch({ cards: 4, rows, glyphMisses: 0 }, expect);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'SELECTOR_DECAY');
    assert.equal(outcome.detail, 'cards=4 < minRows=5');
  });

  it('④ 完整率 3/5 = 0.6 → FIELD_DECAY', () => {
    const rows = [rawRow(), rawRow(), rawRow(), rawRow({ url: '' }), rawRow({ company: '' })];
    const outcome = guardBatch({ cards: 5, rows, glyphMisses: 0 }, expect);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.reason, 'FIELD_DECAY');
    assert.equal(outcome.detail, 'completeness=0.60 < 0.8');
  });

  it('④ 完整率 4/5 = 0.8 → ok（边界值放行，不是 < 0.8）', () => {
    const rows = [rawRow(), rawRow(), rawRow(), rawRow(), rawRow({ url: '' })];
    const outcome = guardBatch({ cards: 5, rows, glyphMisses: 0 }, expect);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.rows.length, 5);
  });
});

describe('normalize · applyFilters（顺序 jobTypeAllow → titleDeny → titleAllow）', () => {
  it('两步过滤的算术：cards = jobType2 + filteredSocial，jobType2 = kept + filtered', () => {
    const rows = [
      rawRow({ jobTitle: '后端开发工程师（实习）' }),
      rawRow({ jobTitle: '大数据开发实习生' }),
      rawRow({ jobTitle: '前端开发实习生' }),
      rawRow({ jobTitle: '无人车资深后端研发工程师' }),
      rawRow({ jobTitle: 'AI后端开发工程师', jobType: 3 }),
      rawRow({ jobTitle: '高级后端开发工程师', jobType: 1 }),
    ];
    const outcome = applyFilters(rows, {
      jobTypeAllow: [2],
      titleDeny: /(资深|高级|专家|总监|架构师|负责人|经理|主管|VP)/,
      titleAllow: /(后端|数据开发|大数据)/,
    });

    assert.equal(outcome.filteredSocial, 2); // jobType 3 / 1
    assert.equal(outcome.denied, 1); // 无人车资深…
    assert.equal(outcome.allowMiss, 1); // 前端开发实习生
    assert.equal(outcome.filtered, 2); // denied + allowMiss
    assert.equal(outcome.matched.length, 2);

    const cards = rows.length;
    const jobType2 = cards - outcome.filteredSocial;
    assert.equal(jobType2, 4);
    assert.equal(jobType2, outcome.matched.length + outcome.filtered);
  });

  it('jobTypeAllow 为 null 时跳过第一步（实习僧那条路，不是「过滤 0 条」）', () => {
    const rows = [rawRow({ jobType: 3 }), rawRow({ jobType: null })];
    const outcome = applyFilters(rows, { jobTypeAllow: null, titleDeny: null, titleAllow: null });
    assert.equal(outcome.filteredSocial, 0);
    assert.equal(outcome.matched.length, 2);
  });
});
