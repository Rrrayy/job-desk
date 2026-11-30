/**
 * 逐轮通过率（U3）：按 round 分桶，只数已出结果的场次。
 * 只认 passed / failed（pending 没面、cancelled 取消，都不算面过），
 * 只认 round >= 1（0 = 笔试，types.ts:32）。
 */

import type { DB } from '../types';

export interface RoundStat {
  /** 第几轮，>= 1 */
  round: number;
  /** 该轮已出结果的场次 */
  total: number;
  /** 其中 passed 的场次 */
  passed: number;
  /** total >= 3 才给百分比 */
  hasEnough: boolean;
}

/** 样本门槛 */
const MIN_SAMPLE = 3;

/**
 * 按轮次汇总，round 升序。
 *
 * @param db 只读 interviews
 * @returns 无可统计记录时返回 `[]`
 */
export function roundStats(db: DB): RoundStat[] {
  const buckets = new Map<number, { round: number; total: number; passed: number }>();

  for (const interview of db.interviews) {
    const { result, round } = interview;
    if (result !== 'passed' && result !== 'failed') continue;
    if (!(round >= 1)) continue;

    const bucket = buckets.get(round);
    if (bucket) {
      bucket.total += 1;
      if (result === 'passed') bucket.passed += 1;
    } else {
      buckets.set(round, {
        round,
        total: 1,
        passed: result === 'passed' ? 1 : 0,
      });
    }
  }

  return [...buckets.values()]
    .map((bucket) => ({ ...bucket, hasEnough: bucket.total >= MIN_SAMPLE }))
    .sort((a, b) => a.round - b.round);
}
