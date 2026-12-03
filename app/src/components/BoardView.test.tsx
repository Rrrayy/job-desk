// @vitest-environment jsdom
/**
 * BoardView v0.8 管线 UI 测试（沿用 ErrorBoundary.test.tsx 的裸 react-dom + act 模式，
 * 不引入 testing-library —— 与项目「零新依赖」纪律一致）。
 *
 * 覆盖（PRD 验收 1/3/6 的看板部分）：
 * - 7 主动列，「已笔试」插在「已沟通」与「已约面」之间
 * - kebab 菜单改状态到「已笔试」→ changeStatus('written') + DropPanel 写笔试 Interview（round=0）
 * - 已约面面板：默认轮次 = 已有场数 + 1，类型可选，提交写结构化 Interview（F8 修复）
 * - 面试段三列一键收纳为计数 chip（默认展开）
 * - 轮次徽章「第 2 轮 · HR 面」出现在「面试中」列卡片上
 *
 * ⌘Z 撤销断言在 rules.test.ts（revertStatusChange 纯函数层）—— App 级键盘接线是既有代码。
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardView } from './BoardView';
import type { AppApi } from '../lib/api';
import { emptyDB } from '../lib/defaults';
import type { Application, DB, Interview } from '../types';

const NOW = new Date(2026, 9, 20, 10, 0, 0);

function makeApp(overrides: Partial<Application> = {}): Application {
  return {
    id: 'app-1',
    companyId: 'c-1',
    jobTitle: '前端实习',
    status: 'chatting',
    statusChangedAt: '2026-10-19T01:00:00.000Z',
    lastActivityAt: '2026-10-19T01:00:00.000Z',
    createdAt: '2026-10-19T01:00:00.000Z',
    updatedAt: '2026-10-19T01:00:00.000Z',
    ...overrides,
  };
}

function makeInterview(overrides: Partial<Interview> = {}): Interview {
  return {
    id: 'iv-1',
    applicationId: 'app-1',
    round: 1,
    scheduledAt: '2026-10-18T10:00:00.000Z',
    format: 'video',
    result: 'pending',
    ...overrides,
  };
}

function makeDb(apps: Application[], interviews: Interview[] = []): DB {
  const db = emptyDB();
  db.companies = [{ id: 'c-1', name: '某某科技', createdAt: '2026-10-01T00:00:00.000Z' }];
  db.applications = apps;
  db.interviews = interviews;
  return db;
}

/** 只 mock BoardView 用到的入口；其余字段组件不应触碰 */
function makeApi(db: DB): AppApi {
  return {
    db,
    now: NOW,
    view: 'board',
    selectedId: null,
    highlightedId: null,
    openDetail: vi.fn(),
    openNew: vi.fn(),
    changeStatus: vi.fn(),
    addNote: vi.fn(),
    addInterview: vi.fn(),
    toast: vi.fn(),
  } as unknown as AppApi;
}

/** React 受控 input 的原生 value 写入（直接赋值不会触发 onChange） */
function setNativeValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('BoardView v0.8（jsdom）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderBoard(db: DB): Promise<AppApi> {
    const api = makeApi(db);
    root = createRoot(container);
    await act(async () => {
      root.render(<BoardView api={api} />);
    });
    return api;
  }

  const buttonByText = (text: string): HTMLButtonElement | undefined =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text));

  it('7 主动列，「已笔试」插在「已沟通」与「已约面」之间', async () => {
    await renderBoard(makeDb([makeApp()]));
    const names = Array.from(container.querySelectorAll('.board__col-name')).map((el) => el.textContent);
    expect(names).toEqual(['想投', '已投递', '已沟通', '已笔试', '已约面', '面试中', '已发 Offer', '已结束 ▸']);
  });

  it('★ kebab 改状态到「已笔试」→ changeStatus(written)，面板提交写笔试 Interview（round=0, kind=written）', async () => {
    const api = await renderBoard(makeDb([makeApp({ status: 'chatting' })]));

    await act(async () => {
      buttonByText('⋯')?.click();
    });
    const written = buttonByText('已笔试');
    expect(written).toBeDefined();
    await act(async () => {
      written?.click();
    });
    expect(api.changeStatus).toHaveBeenCalledWith('app-1', 'written');

    // DropPanel：笔试轮次固定 0、类型固定 written，直接「记下」
    expect(container.textContent).toContain('已改为');
    const roundInput = container.querySelector<HTMLInputElement>('.drop-panel input[type="number"]');
    expect(roundInput?.disabled).toBe(true);
    expect(roundInput?.value).toBe('0');
    await act(async () => {
      buttonByText('记下')?.click();
    });
    expect(api.addInterview).toHaveBeenCalledTimes(1);
    expect(api.addInterview).toHaveBeenCalledWith(
      expect.objectContaining({ applicationId: 'app-1', round: 0, kind: 'written', result: 'pending' }),
    );
  });

  it('★ F8 修复：落「已约面」提交后是结构化 Interview（round/kind），不再是 memo 字符串', async () => {
    // 一面(tech)已过 → 约二面：面板默认轮次 = 已有场数 + 1 = 2
    const api = await renderBoard(
      makeDb([makeApp({ status: 'chatting' })], [
        makeInterview({ id: 'iv-1', round: 1, kind: 'tech', result: 'passed' }),
      ]),
    );

    await act(async () => {
      buttonByText('⋯')?.click();
    });
    await act(async () => {
      buttonByText('已约面')?.click();
    });
    const kindSelect = container.querySelector<HTMLSelectElement>('.drop-panel select');
    // `expect(x).toBeDefined()` 在 querySelector 返回 null 时**也 PASS**（永真）——
    // 这条守的是「已笔试落列 → kind 下拉存在」的核心链路，必须比 null。
    expect(kindSelect).not.toBeNull();
    await act(async () => {
      setNativeValue(kindSelect!, 'hr');
    });
    await act(async () => {
      buttonByText('记下')?.click();
    });
    expect(api.addInterview).toHaveBeenCalledWith(
      expect.objectContaining({ applicationId: 'app-1', round: 2, kind: 'hr', result: 'pending' }),
    );
    // 备注为空 → 不造假 memo
    expect(api.addNote).not.toHaveBeenCalled();
  });

  it('面试段三列一键收纳为计数 chip（默认展开），收纳后卡片隐藏、仍可展开', async () => {
    await renderBoard(
      makeDb(
        [makeApp({ id: 'w', status: 'written' }), makeApp({ id: 's', status: 'scheduled' })],
        [makeInterview({ id: 'iv-w', applicationId: 'w', round: 0, kind: 'written' })],
      ),
    );
    expect(container.querySelectorAll('.board__col--folded')).toHaveLength(0);
    expect(container.textContent).toContain('某某科技');

    await act(async () => {
      buttonByText('收纳面试段')?.click();
    });
    expect(container.querySelectorAll('.board__col--folded')).toHaveLength(3);
    // 已笔试 / 已约面 两列的卡片被收起（面试中列的空态也一并隐藏）
    expect(container.textContent).not.toContain('前端实习');

    await act(async () => {
      buttonByText('展开面试段')?.click();
    });
    expect(container.querySelectorAll('.board__col--folded')).toHaveLength(0);
    expect(container.textContent).toContain('前端实习');
  });

  it('★ 「面试中」列卡片显示轮次徽章「第 2 轮 · HR 面」', async () => {
    await renderBoard(
      makeDb([makeApp({ status: 'interviewing' })], [
        makeInterview({ id: 'iv-1', round: 1, kind: 'tech', result: 'passed' }),
        makeInterview({ id: 'iv-2', round: 2, kind: 'hr', result: 'pending', scheduledAt: '2026-10-22T10:00:00.000Z' }),
      ]),
    );
    const card = container.querySelector('.app-card');
    expect(card?.textContent).toContain('第 2 轮 · HR 面');
  });

  it('「已约面」列但轮次数据是老备份形状（无 pending 面试）→ 不显示徽章、不报错', async () => {
    await renderBoard(
      makeDb([makeApp({ status: 'scheduled' })], [
        makeInterview({ id: 'iv-1', round: 1, result: 'passed' }),
      ]),
    );
    expect(container.querySelector('.badge--round')).toBeNull();
  });
});

/* ---------------------- v0.9.1 / R-PERF-1：看板窗口（B-11） ---------------------- */

describe('BoardView 窗口化（v0.9.1）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderBoard(db: DB): Promise<void> {
    root = createRoot(container);
    await act(async () => {
      root.render(<BoardView api={makeApi(db)} />);
    });
  }

  /**
   * ★ 45 条数据是必须的：40 条时 `slice(0, 40)` 等于全量，窗口永不生效 —— 那样的
   * 断言是永真的。45 条才能同时验证「渲染 40」「计数 45」「展开到 45」三件事。
   */
  const manyApps = (n: number): Application[] =>
    Array.from({ length: n }, (_, i) =>
      makeApp({
        id: `app-${i}`,
        status: 'chatting',
        jobTitle: `岗位 ${String(i).padStart(2, '0')}`,
      }),
    );

  const colHeadCount = (name: string): string => {
    const col = Array.from(container.querySelectorAll('.board__col')).find((el) =>
      el.querySelector('.board__col-name')?.textContent?.startsWith(name),
    );
    return col?.querySelector('.board__col-head-right span')?.textContent ?? '';
  };

  it('★★ 45 条：只渲染 40 张卡 ∧ 列头计数仍是 45 ∧ 出现「还有 5 家」', async () => {
    await renderBoard(makeDb(manyApps(45)));

    expect(container.querySelectorAll('.app-card')).toHaveLength(40);
    expect(colHeadCount('已沟通')).toBe('45');
    const more = container.querySelector<HTMLButtonElement>('[data-testid="board-more-chatting"]');
    expect(more?.textContent).toBe('还有 5 家 ▾');
  });

  it('★★ 点「还有 5 家」→ 渲染 45 张 ∧ 计数仍是 45 ∧ 按钮消失（不会「还有 0 家」）', async () => {
    await renderBoard(makeDb(manyApps(45)));

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="board-more-chatting"]')?.click();
    });

    expect(container.querySelectorAll('.app-card')).toHaveLength(45);
    expect(colHeadCount('已沟通')).toBe('45');
    expect(container.querySelector('[data-testid="board-more-chatting"]')).toBeNull();
  });

  it('窗口只影响这一列：另一列照常全量渲染（3 条 < 40）', async () => {
    const apps = [...manyApps(45), ...Array.from({ length: 3 }, (_, i) => makeApp({ id: `w-${i}`, status: 'wishlist' }))];
    await renderBoard(makeDb(apps));

    expect(container.querySelectorAll('.app-card')).toHaveLength(43);
    expect(colHeadCount('想投')).toBe('3');
    expect(container.querySelector('[data-testid="board-more-wishlist"]')).toBeNull();
  });

  it('40 条正好装满窗口 → 不出现「还有 N 家」（不多一个按钮）', async () => {
    await renderBoard(makeDb(manyApps(40)));
    expect(container.querySelectorAll('.app-card')).toHaveLength(40);
    expect(container.querySelector('[data-testid="board-more-chatting"]')).toBeNull();
  });

  /**
   * v1.0.0 回归（QA 补）：类名 token 表重排后，`CLS.aP` 被重指向到新模块的
   * `dossier__stat-value`，而这里仍在用它渲染列头计数 —— 于是「列头计数徽章」
   * 静默丢掉了 `.board__count` 的样式。
   *
   * 为什么既有测试全绿：`colHeadCount()` 只断言 **文字**（`45`），不断言类名；
   * 而 `check:classes` 只保证「表里的串都被写成 CLS.x」，不保证 token 的语义没变。
   * 所以这条断言必须钉在**渲染出来的 className** 上。
   */
  it('★ 列头计数徽章必须带 board__count（CLS token 重排不许换掉既有语义类名）', async () => {
    await renderBoard(makeDb([makeApp({ id: 'app-1' }), makeApp({ id: 'app-2' })]));
    const counts = Array.from(container.querySelectorAll('.board__count'));
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.map((el) => el.textContent)).toContain('2');
    // 反向断言：同样的位置上不该出现别的模块的类名
    expect(container.querySelector('.dossier__stat-value')).toBeNull();
  });
});

/* ---------------------- v2.1：批量清退 CSV 导入的假投递 ---------------------- */

/**
 * 冒烟只验 UI 链路（入口显隐 → 确认层计数 → 调 api.purgeImported 一次）。
 * 判定与执行的正确性由 lib/purgeImport.test.ts 的纯函数层兜底 —— UI 不重复测判定。
 */
describe('BoardView 批量清退导入记录（v2.1）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** 混合库：2 条真实 + 2 条导入（含 1 条导入备注），真实的不该出现在确认层里 */
  function makeImportDb(): DB {
    const db = emptyDB();
    db.companies = [
      { id: 'c-1', name: '真实公司', createdAt: '2026-10-01T00:00:00.000Z' },
      { id: 'c_import_1_star', name: '导入公司', createdAt: '2026-12-01T00:00:00.000Z' },
    ];
    db.applications = [
      makeApp({ id: 'app-1', companyId: 'c-1', status: 'applied' }),
      makeApp({ id: 'app_import_1', companyId: 'c_import_1_star' }),
      makeApp({ id: 'app_import_2', companyId: 'c_import_1_star' }),
    ];
    db.notes = [
      {
        id: 'note_import_1',
        applicationId: 'app_import_1',
        type: 'memo',
        content: '导入的备注',
        touchedAt: '2026-12-01T00:00:00.000Z',
        auto: false,
      },
    ];
    return db;
  }

  async function renderWithPurge(db: DB): Promise<{ purgeImported: ReturnType<typeof vi.fn> }> {
    const purgeImported = vi.fn();
    const api = { ...makeApi(db), purgeImported } as unknown as AppApi;
    root = createRoot(container);
    await act(async () => {
      root.render(<BoardView api={api} />);
    });
    return { purgeImported };
  }

  const buttonByText = (text: string): HTMLButtonElement | undefined =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes(text));

  it('★ 有导入记录：入口出现 → 确认层显示 counts → 确认后 purgeImported 被调一次', async () => {
    const { purgeImported } = await renderWithPurge(makeImportDb());

    const entry = buttonByText('清退导入的记录');
    expect(entry).toBeDefined();
    await act(async () => {
      entry?.click();
    });

    // 确认层：只数导入的（2 条投递 + 1 条备注），真实投递（app-1）不参与计数文案
    expect(container.querySelector('.modal')).not.toBeNull();
    expect(container.textContent).toContain('2 条投递');
    expect(container.textContent).toContain('1 条备注');
    expect(container.textContent).toContain('1 家只有导入投递的公司');
    expect(container.textContent).toContain('30 天内可恢复');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="board-purge-confirm"]')?.click();
    });
    expect(purgeImported).toHaveBeenCalledTimes(1);
    // 确认层已关闭
    expect(container.querySelector('.modal')).toBeNull();
  });

  it('★ 没有导入记录：入口不出现（点了也无处可点）', async () => {
    await renderWithPurge(makeDb([makeApp({ id: 'app-1' })]));
    expect(buttonByText('清退导入的记录')).toBeUndefined();
  });
});
