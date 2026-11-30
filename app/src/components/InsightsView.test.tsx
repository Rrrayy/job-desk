// @vitest-environment jsdom
/**
 * InsightsView 的两处新东西，守的是「可见性」而不是「算得对」（算得对由 lib 层单测管）：
 *
 * - Q6：重复 id 要在「复盘 → 数据」头部露出来，**K=0 时一句话都不出现**（常驻「0 条重复」是噪音）。
 * - U3：逐轮通过率，样本 < 3 的轮次**不给百分比**，只写「已面 N 场，样本太少」。
 *
 * 两条都是产品裁定的「显示口径」，所以只在 DOM 上验：lib 里算错会由 roundStats.test.ts /
 * duplicateIds.test.ts 抓住，这里抓的是「算出来了但没显示 / 显示了不该显示的东西」。
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppApi } from '../lib/api';
import type { Application, DB, Interview, InterviewResult } from '../types';
import { emptyDB } from '../lib/defaults';
import { InsightsView } from './InsightsView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date('2026-03-07T12:00:00.000Z');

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

function makeDB(applications: Application[], interviews: Interview[]): DB {
  const db = emptyDB();
  db.applications = applications;
  db.interviews = interviews;
  return db;
}

function fakeApi(db: DB): AppApi {
  return { db, now: NOW, insightsTab: 'data', setInsightsTab: () => {} } as unknown as AppApi;
}

describe('InsightsView · 数据 tab（jsdom）', () => {
  let host: HTMLDivElement;
  let root: Root | null = null;

  const render = (db: DB): void => {
    act(() => {
      root?.render(<InsightsView api={fakeApi(db)} />);
    });
  };

  /** 按卡片标题定位，避免其它卡片里的百分比污染断言 */
  const cardOf = (title: string): HTMLElement => {
    const found = [...host.querySelectorAll('section.card')].find(
      (section) => section.querySelector('h2')?.textContent === title,
    );
    if (!found) throw new Error(`找不到卡片：${title}`);
    return found as HTMLElement;
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root?.unmount());
    host.remove();
    root = null;
  });

  it('Q6 · id 不重复：头部不出现「id 重复」这句话', () => {
    render(makeDB([app('a'), app('b')], []));
    expect(host.textContent).not.toContain('id 重复');
  });

  it('★ Q6 · 2 条 id 重复：头部显示「2 条 id 重复」，且不去改动数据本身', () => {
    render(makeDB([app('a'), app('b'), app('a'), app('c'), app('c')], []));
    expect(host.textContent).toContain('2 条 id 重复');
    // 只显示、不修：5 条记录一条都没少
    expect(host.textContent).toContain('共 5 条投递');
  });

  it('★ U3 · 样本 2 场：不给百分比，只写「已面 2 场，样本太少」', () => {
    render(makeDB([app('app-1')], [interview(2, 'passed', 'iv-1'), interview(2, 'failed', 'iv-2')]));
    const card = cardOf('逐轮通过率');
    expect(card.textContent).toContain('已面 2 场，样本太少');
    expect(card.textContent).not.toContain('%');
    expect(card.textContent).not.toContain('1/2');
  });

  it('★ U3 · 样本 3 场：给百分比与「通过/总数」', () => {
    render(
      makeDB(
        [app('app-1')],
        [
          interview(1, 'passed', 'iv-1'),
          interview(1, 'passed', 'iv-2'),
          interview(1, 'failed', 'iv-3'),
        ],
      ),
    );
    const card = cardOf('逐轮通过率');
    expect(card.textContent).toContain('2/3');
    expect(card.textContent).toContain('67%');
  });

  it('★ U3 · 逐轮各自独立：一面给百分比、二面样本不足只给场次', () => {
    render(
      makeDB(
        [app('app-1')],
        [
          interview(1, 'passed', 'iv-1'),
          interview(1, 'passed', 'iv-2'),
          interview(1, 'failed', 'iv-3'),
          interview(2, 'passed', 'iv-4'),
          interview(2, 'failed', 'iv-5'),
        ],
      ),
    );
    const card = cardOf('逐轮通过率');
    expect(card.textContent).toContain('67%');
    expect(card.textContent).toContain('已面 2 场，样本太少');
    expect(card.querySelectorAll('.funnel__row')).toHaveLength(2);
  });

  it('★ U3 · 只给计数与对照：不出现「你应该…」这类判断句', () => {
    render(makeDB([app('app-1')], [interview(1, 'failed', 'iv-1')]));
    const card = cardOf('逐轮通过率');
    expect(card.textContent).not.toContain('应该');
    expect(card.textContent).not.toContain('建议');
  });
});
