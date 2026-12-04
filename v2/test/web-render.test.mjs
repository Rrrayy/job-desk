import test from 'node:test';
import assert from 'node:assert/strict';

import { useDom } from './dom-shim.mjs';

/**
 * 网页渲染层的测试。
 *
 * 之前这里一条都没有：core/todo.mjs 10 条全绿，而日历点一下什么都没发生。
 * **纯函数测过了不等于页面能用** —— 渲染层要单独跑，而且要真的点进去看结构。
 */

const STATE = {
  apps: [
    {
      id: 'a1',
      company: '南京蔚蓝',
      title: '软件开发工程师（实习）',
      city: '南京',
      status: 'applied',
      appliedAt: '2026-12-04T06:47:03.581Z',
      lastEventAt: '2026-12-04T06:47:03.581Z',
      due: '2026-12-09',
      rounds: 0,
      notes: [],
    },
  ],
  states: ['inbox', 'shortlisted', 'applied', 'screening', 'interviewing', 'offer', 'rejected', 'withdrawn', 'archived'],
  labels: { inbox: '收件箱', shortlisted: '想投', applied: '已投', screening: '笔试', interviewing: '面试中', offer: 'Offer', rejected: '已拒', withdrawn: '撤回', archived: '归档' },
  edges: {},
  funnel: { counts: { applied: 1 }, total: 1, applied: 1, interviewed: 0, offered: 0, interviewRate: 0 },
  today: { due: [], follow: [], silence: [] },
  invariants: [],
  todos: [
    { id: 't1', title: '改简历', date: '2026-12-05', time: '', note: '', appId: '', doneAt: '', droppedAt: '' },
    { id: 't2', title: '一面', date: '2026-12-09', time: '14:00', note: '带作品集', appId: 'a1', doneAt: '', droppedAt: '' },
  ],
  todoDigest: { today: [], overdue: [], upcoming: [] },
  directions: [{ key: 'backend', label: '后端' }, { key: 'other', label: '其他' }],
  settings: { silenceDays: 7 },
  bad: 0,
  unknown: 0,
};

const LEADS = {
  generatedAt: '2026-12-04T00:00:00Z',
  total: 1,
  leads: [{ key: 'k1', company: '甲', title: '后端', city: '南京', cities: ['南京'], direction: 'backend', kind: 'intern', salary: '', url: '', channel: '官网', isNew: true }],
};

const PROFILE = {
  constraints: { graduationYear: 2028 },
  phase: { code: 'junior-fall', label: '日常实习期', monthsLeft: 18, myCohort: 2028 },
  nextWindow: { label: '暑期实习', at: '2027-03', monthsAway: 3 },
};

/** 装好假 DOM 与假 fetch，加载 app.js，并点一次导航。 */
async function loadApp({ view = 'today', state = {} } = {}) {
  const dom = useDom();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const body = String(url).includes('/api/state')
      ? { ...STATE, ...state }
      : String(url).includes('/api/leads')
        ? LEADS
        : String(url).includes('/api/profile')
          ? PROFILE
          : {};
    return { ok: true, status: 200, json: async () => body };
  };

  await import(`../web/app.js?t=${Math.random()}`);
  await new Promise((resolve) => setTimeout(resolve, 40)); // 等 boot() 完成首屏

  if (view !== 'today') {
    // 真实路径：tabs 上有事件代理，派发一次带 data-view 的点击
    const tabs = dom.document.getElementById('tabs');
    const navItem = dom.document.createElement('button');
    navItem.setAttribute('data-view', view);
    navItem.className = 'nav-item';
    tabs.append(navItem);
    tabs.dispatchClick(navItem);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return { dom, calls, root: dom.root() };
}

test('首屏能渲染，且没有抛异常', async () => {
  const { root, dom } = await loadApp();
  assert.ok(root.children.length > 0, '页面容器不该是空的');
  dom.cleanup();
});

test('日历页：42 个格子 + 7 个星期标题', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const cells = root.byClass('cal-cell');
  const weekdays = root.byClass('cal-wd');
  assert.equal(cells.length, 42, `应该 6 行 × 7 列，实际 ${cells.length}`);
  assert.equal(weekdays.length, 7);
  assert.deepEqual(weekdays.map((node) => node.textContent), ['一', '二', '三', '四', '五', '六', '日']);
  dom.cleanup();
});

test('日历页：有事项的日子显示数量角标', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  // 12-05 有「改简历」，12-09 有「一面」和投递排期
  const counts = root.byClass('cal-count');
  assert.ok(counts.length >= 2, `至少两个角标，实际 ${counts.length}`);
  dom.cleanup();
});

test('日历页：点某天，下方面板跟着换', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const cells = root.byClass('cal-cell');
  const target = cells.find((cell) => cell.byClass('cal-count').length > 0);
  assert.ok(target, '应能找到一个有事项的格子');

  target.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const panel = root.byClass('cal-day-panel')[0];
  assert.ok(panel, '应该有当天面板');
  const text = panel.textContent;
  assert.match(text, /改简历|一面/, `面板里要显示当天事项，实际是：${text.slice(0, 80)}`);
  dom.cleanup();
});

test('日历页：切月份不会丢内容，也不会崩', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const head = root.byClass('cal-head')[0];
  assert.ok(head, '应有头部');
  const prev = head.findAll((node) => node.textContent === '‹')[0];
  assert.ok(prev, '应有上一月按钮');
  prev.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(root.byClass('cal-cell').length, 42, '切月后仍是 42 格');
  dom.cleanup();
});

test('今天页：自己记的待办要出现在待办区', async () => {
  const { root, dom } = await loadApp({
    state: { todoDigest: { today: [{ id: 't1', title: '改简历', date: '2026-12-04', time: '', note: '' }], overdue: [], upcoming: [] } },
  });
  const text = root.textContent;
  assert.match(text, /改简历/, '今天页应显示自己记的待办');
  dom.cleanup();
});

test('岗位池页：方向与城市下拉框从数据里生成', async () => {
  const { root, dom } = await loadApp({ view: 'jobs' });
  const selects = root.findAll((node) => node.tagName === 'SELECT');
  assert.ok(selects.length >= 3, `应有方向/城市/类型三个下拉，实际 ${selects.length}`);
  const directionSelect = selects[0];
  const labels = directionSelect.children.map((option) => option.textContent);
  assert.ok(labels.some((text) => text.includes('后端')), `方向选项应含「后端」，实际：${labels.join('/')}`);
  dom.cleanup();
});