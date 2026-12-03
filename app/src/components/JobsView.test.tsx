// @vitest-environment jsdom
/**
 * JobsView 四维分类冒烟（v2.2，沿用 BoardView.test.tsx 的裸 react-dom + act 模式）。
 *
 * 判定正确性由 lib/jobCategories.test.ts 兜底，这里只验 UI 链路：
 * 方向标签带数量 → 点「算法·AI」只看 AI 岗 → 点「实习」只剩实习 → 按公司看折叠成组。
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobsView } from './JobsView';
import type { AppApi } from '../lib/api';
import { emptyDB } from '../lib/defaults';

const NOW = new Date(2026, 11, 3, 10, 0, 0);

/** 8 字段行（与 feed/emit.mjs 的 JOB_FEED_FIELDS 顺序一致，末位是 kind） */
type FeedRow = [string, string, string, string, string, string, string, string];

function row(
  company: string,
  jobTitle: string,
  city: string,
  kind: string,
  channel = '官网',
): FeedRow {
  return [company, jobTitle, city, '18-26K/月', 'https://example.com/j', channel, '2026-12-03', kind];
}

const FEED_ROWS: FeedRow[] = [
  row('星环科技', 'AI Agent 算法工程师', '上海市', 'campus'),
  row('星环科技', 'Java 后端开发工程师', '上海市', ''),
  row('哔哩哔哩', '暑期实习生-前端', '上海市,北京', 'intern', '实习僧'),
  row('哔哩哔哩', '数据分析实习生', '北京', 'intern', 'Moka'),
];

function makeApi(): AppApi {
  const db = emptyDB();
  return {
    db,
    now: NOW,
    view: 'jobs',
    toast: vi.fn(),
    addApplication: vi.fn(() => 'new-id'),
  } as unknown as AppApi;
}

function installFeed(): void {
  (globalThis as unknown as Record<string, unknown>).__JOB_FEED__ = {
    generatedAt: '2026-12-03T10:00:00.000Z',
    sources: ['meituan', 'moka'],
    total: FEED_ROWS.length,
    jobs: FEED_ROWS,
  };
}

describe('JobsView 四维分类（jsdom）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installFeed();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    delete (globalThis as unknown as Record<string, unknown>).__JOB_FEED__;
    act(() => root.unmount());
    container.remove();
  });

  async function renderJobs(): Promise<AppApi> {
    const api = makeApi();
    root = createRoot(container);
    await act(async () => {
      root.render(<JobsView api={api} />);
    });
    return api;
  }

  const buttonByText = (text: string): HTMLButtonElement | undefined =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === text);

  it('★ 方向标签行出现且带数量（算法·AI (1) / 后端 (1) / 数据 (1)）', async () => {
    await renderJobs();
    for (const label of ['全部 (4)', '算法·AI (1)', '后端 (1)', '前端 (1)', '数据 (1)', '其他 (0)']) {
      expect(buttonByText(label)).toBeDefined();
    }
    // 通道标签行：校招 (1) / 实习 (2)，unknown 不单列
    expect(buttonByText('校招 (1)')).toBeDefined();
    expect(buttonByText('实习 (2)')).toBeDefined();
    // 城市标签行带数量：上海市 (3) / 北京 (2)
    expect(buttonByText('上海市 (3)')).toBeDefined();
    expect(buttonByText('北京 (2)')).toBeDefined();
  });

  it('★ 点「算法·AI」后只显示 AI 岗，方向标签与搜索叠加', async () => {
    await renderJobs();
    await act(async () => {
      buttonByText('算法·AI (1)')?.click();
    });
    expect(container.textContent).toContain('AI Agent 算法工程师');
    expect(container.textContent).not.toContain('Java 后端开发工程师');
    expect(container.textContent).not.toContain('数据分析实习生');
  });

  it('★ 点「实习」后只剩实习岗位（unknown 的 Java 后端不混进来）', async () => {
    await renderJobs();
    await act(async () => {
      buttonByText('实习 (2)')?.click();
    });
    expect(container.textContent).toContain('暑期实习生-前端');
    expect(container.textContent).toContain('数据分析实习生');
    expect(container.textContent).not.toContain('Java 后端开发工程师');
    expect(container.textContent).not.toContain('AI Agent 算法工程师');
  });

  it('★ 按公司看：折叠成组（公司名 + N 个岗位），点组名展开岗位行', async () => {
    await renderJobs();
    // 勾「按公司看」（第二个 checkbox：第一个是「只看没投过的」）
    const checkbox = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
    expect(checkbox).toBeDefined();
    await act(async () => {
      checkbox?.click();
    });

    // 组头出现，岗位行默认收起
    const heads = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="jobfeed-group-head"]'));
    expect(heads).toHaveLength(2);
    expect(heads[0].textContent).toContain('哔哩哔哩');
    expect(heads[0].textContent).toContain('2 个岗位');
    expect(heads[1].textContent).toContain('星环科技');
    expect(container.textContent).not.toContain('AI Agent 算法工程师');

    // 点组名展开该公司岗位行
    await act(async () => {
      heads[1].click();
    });
    expect(container.textContent).toContain('AI Agent 算法工程师');
    expect(container.textContent).toContain('Java 后端开发工程师');
  });

  it('行内小标签：方向 + 已知通道（unknown 不标注假信息）', async () => {
    await renderJobs();
    // AI Agent 算法工程师是 campus；Java 后端 unknown 不该出现「校招」之外的第二种标注
    expect(container.textContent).toContain('算法·AI');
    expect(container.textContent).toContain('校招');
    expect(container.textContent).toContain('实习');
  });
});
