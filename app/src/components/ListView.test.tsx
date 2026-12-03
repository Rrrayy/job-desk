// @vitest-environment jsdom
/**
 * ListView v2.3 三页签冒烟（jsdom，裸 react-dom + act，零新依赖）。
 *
 * 用户裁决的分工：列表默认看「职位消息」（岗位情报），自己的投递在「全部投递」。
 * 这里钉住三件事：默认页签、能切到表格、切回来岗位还在；顺带验投递地址明文可见。
 */

import { act, useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListView } from './ListView';
import type { AppApi } from '../lib/api';
import { emptyDB } from '../lib/defaults';
import type { Application, DB } from '../types';

const NOW = new Date(2026, 11, 3, 10, 0, 0);
const JOB_TITLE = 'AI Agent 算法工程师';
const OWN_TITLE = '手动投递的岗位';
const JOB_URL = 'https://app.mokahr.com/campus_apply/transwarp/job/12345';

function makeDb(): DB {
  const db = emptyDB();
  db.companies = [{ id: 'c-1', name: '真实公司', createdAt: '2026-10-01T00:00:00.000Z' }];
  const app: Application = {
    id: 'app-1',
    companyId: 'c-1',
    jobTitle: OWN_TITLE,
    status: 'applied',
    appliedAt: '2026-12-01',
    lastActivityAt: '2026-12-01T00:00:00.000Z',
    statusChangedAt: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  db.applications = [app];
  return db;
}

function baseApi(): AppApi {
  return {
    db: makeDb(),
    now: NOW,
    view: 'list',
    openDetail: vi.fn(),
    openNew: vi.fn(),
    toast: vi.fn(),
  } as unknown as AppApi;
}

/** 用 harness 让 api.setListTab 真的改 state（测试桩里的 vi.fn 不会触发重渲染） */
function Harness({ initial }: { initial: 'jobs' | 'all' | 'silence' }) {
  const [tab, setTab] = useState<'jobs' | 'all' | 'silence'>(initial);
  const api = useMemo(() => ({ ...baseApi(), listTab: tab, setListTab: setTab }) as AppApi, [tab]);
  return <ListView api={api} />;
}

describe('ListView 三页签（v2.3）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as Record<string, unknown>).__JOB_FEED__ = {
      generatedAt: '2026-12-03T10:00:00.000Z',
      sources: ['moka'],
      total: 1,
      jobs: [['星环科技', JOB_TITLE, '上海市', '18-26K/月', JOB_URL, 'Moka', '2026-12-03', 'campus']],
    };
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    delete (globalThis as unknown as Record<string, unknown>).__JOB_FEED__;
    act(() => root.unmount());
    container.remove();
  });

  async function render(initial: 'jobs' | 'all' | 'silence' = 'jobs'): Promise<void> {
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness initial={initial} />);
    });
  }

  const clickTab = async (id: string): Promise<void> => {
    await act(async () => {
      container.querySelector<HTMLButtonElement>(id)?.click();
    });
  };

  it('★ 默认页签是「职位消息」：显示岗位情报而非投递表格', async () => {
    await render();
    const jobsTab = container.querySelector<HTMLButtonElement>('[data-testid="list-tab-jobs"]');
    expect(jobsTab?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain(JOB_TITLE);
    expect(container.querySelector('.table')).toBeNull();
    // 投递地址明文可见（DOM 里是完整 URL，且可点击）
    expect(container.textContent).toContain(JOB_URL);
    const urlLink = Array.from(container.querySelectorAll('a')).find((a) => a.textContent === JOB_URL);
    expect(urlLink?.getAttribute('href')).toBe(JOB_URL);
  });

  it('★ 点「全部投递」看到自己的投递表格，岗位情报退场', async () => {
    await render();
    await clickTab('[data-testid="list-tab-all"]');
    expect(container.querySelector('.table tbody tr')?.textContent).toContain(OWN_TITLE);
    expect(container.textContent).not.toContain(JOB_TITLE);
    expect(container.querySelector('[data-testid="list-tab-all"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('★ 从「全部投递」切回「职位消息」岗位还在（切走只是卸载，不丢数据）', async () => {
    await render();
    await clickTab('[data-testid="list-tab-all"]');
    expect(container.querySelector('.table')).not.toBeNull();
    await clickTab('[data-testid="list-tab-jobs"]');
    expect(container.textContent).toContain(JOB_TITLE);
    expect(container.querySelector('.table')).toBeNull();
  });

  it('「沉默待办」页签仍在，切过去不报错', async () => {
    await render();
    await clickTab('[data-testid="list-tab-silence"]');
    expect(container.querySelector('[data-testid="list-tab-silence"]')?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).not.toContain(JOB_TITLE);
  });
});
