/**
 * `check:feed-contract` —— `feed-out/*.csv` ↔ `app/src/lib/csvImport.ts` 的契约（规格 §8.2）。
 *
 * 为什么这条门禁必须 import **真的** `csvImport`，而不是在脚本里再写一份
 * `normalizeHeader` 的副本：副本校验的是副本自己。别名表改了，副本不会红，
 * 于是「表头还在、别名没了」这种静默退化能一路绿到用户把 CSV 导进库里才发现。
 *
 * 为什么落点是 `app/scripts/*.test.mjs` 而不是 `src/*.test.ts`：`tsconfig.json` 的 `include`
 * 含 `src`，`src` 下的测试 import `feed/*.mjs` 时 `tsc --noEmit` 会报 TS7016
 *（`feed/` 在 `app/` 之外、没有 `.d.mts`）。放 `scripts/` 两把尺子都干净（实测）。
 */

import { describe, expect, it } from 'vitest';

import { CSV_HEADERS, csvHeaderLine, toCsvRow } from '../../feed/emit.mjs';
import { FIELD_ALIASES, mapHeaders, normalizeHeader } from '../src/lib/csvImport';

const sampleRecord = {
  company: '美团',
  jobTitle: 'AI全栈工程师',
  city: '北京市',
  salary: '',
  url: 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
  channel: '官网',
  appliedAt: '2026-11-30',
};

describe('feed CSV ↔ csvImport 契约', () => {
  it('7 个表头全部能映射到 FIELD_ALIASES（不认的列 = 0）', () => {
    const mapped = mapHeaders(CSV_HEADERS);
    expect(mapped.map((c) => c.field)).toEqual([
      'company',
      'jobTitle',
      'city',
      'salary',
      'link',
      'channel',
      'appliedAt',
    ]);
    expect(mapped.filter((c) => c.field === null)).toHaveLength(0);
  });

  it('别名表没有被改名（防止「表头还在、别名没了」的静默退化）', () => {
    for (const header of CSV_HEADERS) {
      const hit = Object.values(FIELD_ALIASES)
        .flat()
        .some((alias) => normalizeHeader(alias) === normalizeHeader(header));
      expect(hit, `${header} 不在别名表里`).toBe(true);
    }
  });

  it('反证：认不出来的表头一定是 null（证明上面两条不是永真）', () => {
    expect(mapHeaders(['备注一下'])[0].field).toBeNull();
  });

  it('csvHeaderLine() 与 CSV_HEADERS 一致、且 toCsvRow 列数相同', () => {
    expect(csvHeaderLine().split(',')).toEqual([...CSV_HEADERS]);
    expect(toCsvRow(sampleRecord).split(',').length).toBe(7); // sampleRecord 无逗号/引号
  });
});
