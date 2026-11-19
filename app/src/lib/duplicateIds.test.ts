/**
 * duplicateIdsOf —— Q6 的唯一防线就是「数得准」。
 *
 * 这里不测 UI，只测判定本身：重复的定义是**id 相等**，不是内容相等；
 * 一个 id 重复 3 次也只该报 1 条（否则界面上会出现「2 条 id 重复」但其实是同一条）。
 */

import { describe, expect, it } from 'vitest';
import type { Application } from '../types';
import { emptyDB } from './defaults';
import { duplicateIdsOf } from './duplicateIds';

function app(id: string, jobTitle = '前端实习'): Application {
  return {
    id,
    companyId: 'c-1',
    jobTitle,
    status: 'applied',
    statusChangedAt: '2026-03-01T10:00:00.000Z',
    lastActivityAt: '2026-03-01T10:00:00.000Z',
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
  };
}

function dbWith(applications: Application[]) {
  const db = emptyDB();
  db.applications = applications;
  return db;
}

describe('duplicateIdsOf', () => {
  it('空库：没有重复', () => {
    expect(duplicateIdsOf(dbWith([]))).toEqual([]);
  });

  it('id 全唯一：没有重复（内容相同但 id 不同不算重复）', () => {
    const db = dbWith([app('a'), app('b'), app('c')]);
    expect(duplicateIdsOf(db)).toEqual([]);
  });

  it('★ 两条记录内容一样但 id 不同 —— 这是合法数据，不许算成重复', () => {
    const db = dbWith([app('a', '前端实习'), app('b', '前端实习')]);
    expect(duplicateIdsOf(db)).toEqual([]);
  });

  it('★ 一个 id 出现两次：报 1 条', () => {
    const db = dbWith([app('a'), app('b'), app('a')]);
    expect(duplicateIdsOf(db)).toEqual(['a']);
  });

  it('★ 一个 id 出现三次：仍然只报 1 条（不是 2 条）', () => {
    const db = dbWith([app('a'), app('a'), app('a')]);
    expect(duplicateIdsOf(db)).toHaveLength(1);
    expect(duplicateIdsOf(db)).toEqual(['a']);
  });

  it('多个 id 重复：每个只出现一次，顺序 = 首次重复出现的顺序', () => {
    const db = dbWith([app('b'), app('a'), app('b'), app('a'), app('c'), app('a')]);
    expect(duplicateIdsOf(db)).toEqual(['b', 'a']);
  });

  it('纯函数：不改动入参', () => {
    const applications = [app('a'), app('a')];
    const db = dbWith(applications);
    const before = db.applications.length;
    duplicateIdsOf(db);
    expect(db.applications).toHaveLength(before);
    expect(db.applications[0]).toBe(applications[0]);
    expect(db.applications[1]).toBe(applications[1]);
  });
});
