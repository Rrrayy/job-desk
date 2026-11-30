/**
 * roundStats —— 六条取样规则各一条测试。
 *
 * 界面上的「不给百分比」只是显示口径（由 InsightsView.test.tsx 守），
 * 这里守的是「数得对」：谁进样本、谁不进、边界在哪、顺序对不对。
 */

import { describe, expect, it } from 'vitest';
import type { DB, Interview, InterviewResult } from '../types';
import { emptyDB } from './defaults';
import { roundStats } from './roundStats';

function interview(round: number, result: InterviewResult, id: string): Interview {
  return {
    id,
    applicationId: 'app-1',
    round,
    scheduledAt: '2026-03-03T10:00:00.000Z',
    format: 'video',
    result,
  };
}

function dbWith(interviews: Interview[]): DB {
  const db = emptyDB();
  db.interviews = interviews;
  return db;
}

describe('roundStats', () => {
  it('① 空库：返回空数组，不抛错', () => {
    expect(roundStats(dbWith([]))).toEqual([]);
  });

  it('★ ② 只有 pending / cancelled：都不算样本', () => {
    const db = dbWith([
      interview(1, 'pending', 'iv-1'),
      interview(1, 'cancelled', 'iv-2'),
      interview(2, 'cancelled', 'iv-3'),
      interview(2, 'pending', 'iv-4'),
    ]);
    expect(roundStats(db)).toEqual([]);
  });

  it('★ ③ round=0（笔试）被排除，round=1 正常统计', () => {
    const db = dbWith([
      interview(0, 'passed', 'iv-0'),
      interview(0, 'failed', 'iv-0b'),
      interview(1, 'passed', 'iv-1'),
    ]);
    expect(roundStats(db)).toEqual([{ round: 1, total: 1, passed: 1, hasEnough: false }]);
  });

  it('④ 同一轮 passed / failed 混合：total 与 passed 各自算对', () => {
    const db = dbWith([
      interview(1, 'passed', 'iv-1'),
      interview(1, 'failed', 'iv-2'),
      interview(1, 'passed', 'iv-3'),
      interview(1, 'pending', 'iv-4'),
      interview(1, 'cancelled', 'iv-5'),
    ]);
    expect(roundStats(db)).toEqual([{ round: 1, total: 3, passed: 2, hasEnough: true }]);
  });

  it('★ ⑤ 边界：2 场 hasEnough=false，3 场 hasEnough=true', () => {
    const two = dbWith([interview(1, 'passed', 'iv-1'), interview(1, 'failed', 'iv-2')]);
    expect(roundStats(two)).toEqual([{ round: 1, total: 2, passed: 1, hasEnough: false }]);

    const three = dbWith([
      interview(1, 'passed', 'iv-1'),
      interview(1, 'failed', 'iv-2'),
      interview(1, 'failed', 'iv-3'),
    ]);
    expect(roundStats(three)).toEqual([{ round: 1, total: 3, passed: 1, hasEnough: true }]);
  });

  it('★ ⑥ 多轮：按 round 升序返回，各轮互不干扰', () => {
    const db = dbWith([
      interview(3, 'failed', 'iv-3a'),
      interview(1, 'passed', 'iv-1a'),
      interview(2, 'passed', 'iv-2a'),
      interview(1, 'passed', 'iv-1b'),
      interview(1, 'passed', 'iv-1c'),
      interview(2, 'failed', 'iv-2b'),
    ]);
    expect(roundStats(db)).toEqual([
      { round: 1, total: 3, passed: 3, hasEnough: true },
      { round: 2, total: 2, passed: 1, hasEnough: false },
      { round: 3, total: 1, passed: 0, hasEnough: false },
    ]);
  });

  it('纯函数：不改动入参，也不改面试记录本身', () => {
    const interviews = [interview(1, 'passed', 'iv-1'), interview(1, 'failed', 'iv-2')];
    const db = dbWith(interviews);
    const snapshot = JSON.stringify(db.interviews);
    roundStats(db);
    expect(JSON.stringify(db.interviews)).toBe(snapshot);
    expect(db.interviews[0]).toBe(interviews[0]);
  });
});
