/**
 * web/app.js —— 只读视图。不写业务逻辑，不存状态。
 *
 * 所有数据来自 /api/state 与 /api/leads；所有写入都是一条事件，走 /api/events。
 * 这里只有渲染和交互，业务规则（状态机、不变量、打分口径）都在 core/。
 */

const appEl = document.getElementById('app');
const tabsEl = document.getElementById('tabs');
const dialog = document.getElementById('add-dialog');
const todoDialog = document.getElementById('todo-dialog');
const todoForm = document.getElementById('todo-form');
const detailDialog = document.getElementById('detail-dialog');
const leadDialog = document.getElementById('lead-dialog');
const leadBody = document.getElementById('lead-body');
const detailBody = document.getElementById('detail-body');
/** 当前详情面板对应的投递 id（加备注时要它）。 */
let detailAppId = null;
const form = document.getElementById('add-form');
const titleEl = document.getElementById('page-title');
const subEl = document.getElementById('page-sub');
const footEl = document.getElementById('rail-foot');

const TITLES = {
  today: ['今天', '只显示该动手的事'],
  board: ['看板', '每条投递走到哪一步了'],
  calendar: ['日历', '自己记的事和面试排期，都在这一页'],
  jobs: ['岗位池', '各厂官网抓来的在招岗位'],
  funnel: ['漏斗', '转化率与口径是否自洽'],
  daily: ['日报', '这一轮抓到了什么、今天该做什么'],
  resume: ['简历', '按岗位生成，检查 ATS，再让 AI 挑毛病'],
  settings: ['设置', '接上你自己的模型；数据放在哪'],
};

let current = 'today';
let state = null;
let leadsState = null;
let dailyState = null;
let healthState = null;
let goneState = null;
let query = '';
let jobFilter = 'all';
/** 城市与薪资下限：与 CLI 的 --city / --min-pay 用同一套归一化字段。 */
let cityFilter = '';
let minPay = 0;
/** 岗位池的两个视图：在招 / 已下线。 */
let poolView = 'live';
/** 届别筛选：默认只看自己这届及以后。 */
let cohortFilter = 'all';
/** 方向筛选：key 来自 /api/state 的 directions，默认 all。 */
let directionFilter = 'all';
/** 单位性质筛选（来自国家大学生就业服务平台）。 */
let ownerFilter = 'all';
/** 方向 key → 中文名，启动时从服务端取（不在前端再抄一份分类规则）。 */
const directionLabels = new Map([['other', '其他']]);

function directionLabel(key) {
  return directionLabels.get(key) ?? key;
}

/** 城市下拉框的当前值：空串表示「全部城市」。 */
function cityValue() {
  return cityFilter.trim();
}

/** 一次把四份数据都刷新。避免「点了按钮之后有的地方更新了、有的还是旧的」。 */
async function refreshAll() {
  const [nextState, nextLeads, nextDaily, nextHealth] = await Promise.all([
    api('/api/state'),
    api('/api/leads').catch(() => null),
    api('/api/digest').catch(() => null),
    api('/api/health').catch(() => null),
  ]);
  state = nextState;
  leadsState = nextLeads;
  dailyState = nextDaily;
  healthState = nextHealth;
  render();
}

/* ------------------------------ 基础工具 ------------------------------ */

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') {
      // <textarea> 的内容不能用 value 属性设置 —— 浏览器里那个属性只是「默认值」，
      // 真正显示的是元素的文本内容。之前就用错了，结果编辑器打开是一片空白。
      node.value = value;
      if (String(node.tagName).toLowerCase() === 'textarea') node.textContent = String(value);
    } else node.setAttribute(key, value);
  }
  // 深度展平：children 里可能混着 `.map()` 出来的数组。
  // 只用 [].concat 只展一层，嵌套数组会被 append 当成字符串印成 "[object ...]"。
  for (const child of flatten(children)) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

/** 把任意深度的 children 展平成一维数组，null/false 保留给调用方过滤。 */
function flatten(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
    return out;
  }
  out.push(value);
  return out;
}

/**
 * 一条短提示。
 *
 * `role="status"` + `aria-live="polite"`：屏幕阅读器会把它读出来，
 * 否则「已记下」这类异步反馈对键盘/读屏用户完全不可见
 * （vercel web-interface-guidelines 明确要求）。
 */
function toast(message, bad = false) {
  document.querySelectorAll('.toast').forEach((node) => node.remove());
  const node = el('div', {
    class: `toast${bad ? ' bad' : ''}`,
    role: bad ? 'alert' : 'status',
    'aria-live': bad ? 'assertive' : 'polite',
    text: message,
  });
  document.body.append(node);
  // 下一帧再加 show，让过渡真的跑起来。
  // 必须走 globalThis：浏览器之外（测试里的 Node）没有这个全局，
  // 直接写 requestAnimationFrame?.() 会抛 ReferenceError（可选链挡不住未声明的标识符）。
  globalThis.requestAnimationFrame?.(() => node.classList.add('show'));
  if (!globalThis.requestAnimationFrame) node.classList.add('show');
  setTimeout(() => node.remove(), 2800);
}

/** 多个字段拼一行时用的间隔：用全角空格，不用中点（中点拼接是典型的模板痕迹）。 */
function metaLine(parts) {
  return parts.filter(Boolean).join('　');
}

async function api(path, init) {
  const res = await fetch(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/**
 * 需要用户点头的动作（比如导入数据包会覆盖同名文件）。
 *
 * 有原生 confirm 就用它；没有的环境（某些嵌入 webview）直接放行 ——
 * 调用方必须自己把后果写进文案里，不能指望这个框。
 */
function confirmDialog(message) {
  try {
    if (typeof globalThis.confirm === 'function') return Promise.resolve(Boolean(globalThis.confirm(message)));
  } catch {
    /* 被拦了就当没有 */
  }
  return Promise.resolve(true);
}
function postJson(path, payload) {
  return api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
}

/** 公司名 → 稳定的色相。同一家公司每次都是同一个颜色。 */
function hue(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}

function avatar(name, size = 34) {
  const text = String(name ?? '?').trim().slice(0, 1) || '?';
  const h = hue(name);
  return el('div', {
    class: 'avatar',
    text,
    style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;border-radius:${Math.round(size * 0.27)}px;background:hsl(${h} 42% 38%)`,
  });
}

const LABEL = () => state?.labels ?? {};
const EDGES = (status) => state?.edges?.[status] ?? [];

/* ------------------------------ 今天 ------------------------------ */

function daysSince(iso) {
  const a = Date.parse(iso);
  if (Number.isNaN(a)) return 0;
  return Math.floor((Date.now() - a) / 86400000);
}

function scriptPanel(app) {
  return el('div', { class: 'score-panel warn' }, [
    el('div', { class: 'line' }, [
      el('span', { class: 'pill warn', text: '追问话术' }),
      el('span', { class: 'sum', text: '复制后改两句就能发' }),
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'mini',
        text: '复制',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(app.script);
            toast('已复制');
          } catch {
            toast('浏览器不让复制，手动选中吧', true);
          }
        },
      }),
    ]),
    el('pre', { class: 'script', text: app.script }),
  ]);
}

function rowFor(app, pill, actions) {
  const acts = el('div', { class: 'acts' });
  for (const next of actions) {
    acts.append(
      el('button', {
        class: `mini${next === 'rejected' || next === 'withdrawn' ? ' danger' : ''}`,
        text: LABEL()[next] ?? next,
        onclick: () => move(app.id, next),
      }),
    );
  }

  const row = el('div', { class: 'row' }, [
    avatar(app.company),
    el('div', { class: 'who' }, [el('b', { text: app.company }), el('span', { text: app.title })]),
    el('div', { class: 'spacer' }),
    pill,
    acts,
  ]);

  if (app.script) {
    acts.append(
      el('button', {
        class: 'mini',
        text: '话术',
        onclick: (event) => {
          const existing = row.querySelector('.score-panel');
          if (existing) {
            existing.remove();
            event.target.textContent = '话术';
            return;
          }
          row.append(scriptPanel(app));
          event.target.textContent = '收起';
        },
      }),
    );
  }

  return row;
}

/** 抓岗位时的忙碌态（只在引导里用）。 */
let onboardBusy = false;

/**
 * 首次使用引导。
 *
 * 为什么要有：解压完打开网页，看到的是一个空表格和一句「没有要跟进的投递」——
 * 陌生人不知道第一步该干什么，也不知道画像和岗位池是两件事。
 *
 * 判断「是不是第一次用」只看三条：没有投递事件、没有岗位、画像没填。
 * 三条全空才显示引导；只要有一点点数据就不打扰。
 */
function shouldOnboard() {
  if (!state) return false;
  const events = state.events?.length ?? 0;
  const hasLeads = Boolean(state.leads?.total ?? 0);
  const profileReady = Boolean(aiStatus?.profileReady);
  return events === 0 && !hasLeads && !profileReady;
}

function renderOnboarding() {
  const step = (number, title, hint, action) =>
    el('div', { class: 'onboard-step' }, [
      el('span', { class: 'onboard-num', text: String(number) }),
      el('div', { class: 'onboard-body' }, [
        el('b', { text: title }),
        el('p', { class: 'hint', text: hint }),
      ]),
      el('div', { class: 'spacer' }),
      action,
    ]);

  return el('section', { class: 'onboard' }, [
    el('h2', { text: '第一次用？三步就能跑起来' }),
    el('p', { class: 'hint', text: '不用注册、不用配数据库。数据全部放在本机 data/ 目录里。' }),

    step(
      1,
      '抓一批岗位',
      '从 11 个源（含央国企）拉最新岗位，几十秒。抓完就能按方向、届别、城市筛。',
      el('button', {
        class: 'btn primary',
        text: onboardBusy ? '抓取中…' : '开始抓岗位',
        disabled: onboardBusy,
        onclick: async () => {
          onboardBusy = true;
          render();
          try {
            const result = await postJson('/api/scan', {});
            state = await api('/api/state');
            toast(`抓了 ${result.scanned ?? 0} 条，池子现在 ${result.total ?? 0} 条`);
          } catch (error) {
            toast(error.message, true);
          }
          onboardBusy = false;
          render();
        },
      }),
    ),

    step(
      2,
      '填一份画像',
      '学校、专业、技能、项目。简历生成和 AI 判断都靠它 —— 没有画像，简历就是一张废纸。',
      el('button', {
        class: 'btn',
        text: '看怎么填',
        onclick: () =>
          // 用原生 alert（没有就什么都不做）：这一步只需要告诉用户跑哪条命令
          typeof globalThis.alert === 'function' && globalThis.alert([
            '画像是一个 JSON 文件：data/profile.json。在终端里跑：',
            'jobdesk profile          # 生成本机模板并打印路径',
            '然后按里面的字段填（姓名、技能、项目、联系方式、届别与可实习时间）。',
            '不想写 JSON 也行：jobdesk profile --from 简历.pdf 让模型帮你从现有简历里抽。',
          ].join('\\n\\n')),
      }),
    ),

    step(
      3,
      '记下第一条投递',
      '投出去之后点一下「记一条」，设个跟进日期。之后这一页每天只告诉你「今天该动哪几家」。',
      el('button', {
        class: 'btn',
        text: '记一条',
        onclick: () => document.getElementById('open-add')?.click(),
      }),
    ),

    el('p', { class: 'hint-line', text: '已经有数据了？这些步骤不影响你 —— 直接在侧栏选页面就行。' }),
  ]);
}

function renderToday() {
  const { due, follow, silence } = state.today;
  const mine = state.todoDigest ?? { today: [], overdue: [], upcoming: [] };
  const derivedTotal = due.length + follow.length + silence.length;
  const mineTotal = mine.overdue.length + mine.today.length;
  const wrap = el('div');

  if (shouldOnboard()) wrap.append(renderOnboarding());

  // 先说清「这一页是什么」——三个词以前没有任何解释，空着的时候又只说一句「去追问」
  wrap.append(
    el('div', { class: 'today-intro' }, [
      el('p', { class: 'today-lead', text: '这一页只回答一件事：今天该动哪几家。' }),
      el('p', { class: 'hint-line', text: '两类来源：你自己记的待办，和从投递记录里推算出来的提醒。' }),
      el('div', { class: 'today-legend' }, [
        legendItem('bad', '我的待办', '你在日历里记的事——逾期和今天的会排在这里'),
        legendItem('warn', '快到点 / 该跟进', '给某条投递设了时间点，或面试后久没消息'),
        legendItem('', '投出去没动静', '已投或测评中，7 天没有任何活动——催一次，或者放弃'),
      ]),
    ]),
  );

  // ① 自己记的待办：主动决定要做的事，优先级高于系统推算，所以排最前
  if (mineTotal) {
    const rows = el('div', { class: 'list' });
    for (const todo of mine.overdue) rows.append(todoRow(todo, `逾期 ${todo.date.slice(5)}`, 'bad'));
    for (const todo of mine.today) rows.append(todoRow(todo, todo.time ? `今天 ${todo.time}` : '今天', 'warn'));
    wrap.append(
      el('section', { class: 'section' }, [
        el('h2', { class: 'section-head' }, [el('i', { class: 'dot bad' }), '我的待办', el('span', { class: 'n', text: String(mineTotal) })]),
        rows,
      ]),
    );
  }

  // ② 从投递推算的三类
  const groups = [
    ['快到点', 'bad', due, (app) => el('span', { class: `pill ${app.daysLeft < 0 ? 'bad' : 'warn'}`, text: app.daysLeft < 0 ? `已过 ${-app.daysLeft} 天` : `还剩 ${app.daysLeft} 天` }),
      ['interviewing', 'rejected']],
    ['面试中 · 该跟进', 'warn', follow, (app) => el('span', { class: 'pill warn', text: `${app.quiet} 天没动` }),
      ['offer', 'rejected']],
    ['投出去没动静', '', silence, (app) => el('span', { class: 'pill', text: `沉默 ${app.quiet} 天` }),
      ['interviewing', 'rejected']],
  ];

  for (const [name, tone, list, pillOf, actions] of groups) {
    if (!list.length) continue;
    const rows = el('div', { class: 'list' });
    for (const app of list) rows.append(rowFor(app, pillOf(app), actions));
    wrap.append(
      el('section', { class: 'section' }, [
        el('h2', { class: 'section-head' }, [el('i', { class: `dot ${tone}` }), name, el('span', { class: 'n', text: String(list.length) })]),
        rows,
      ]),
    );
  }

  // ③ 两边都空：分两种说法，别让「没有待办」显得像坏了
  if (!derivedTotal && !mineTotal) {
    wrap.append(renderTodayEmpty());
    return wrap;
  }

  // ④ 有待办但没有要跟进的投递：说清楚，而不是留一片空白
  if (!derivedTotal) {
    wrap.append(el('p', { class: 'hint-line', text: '没有需要跟进的投递——手上的都还没到该催的时候。' }));
  }

  // ⑤ 未来几天的待办提一句，省得非要去日历翻
  if (mine.upcoming.length) {
    const next = mine.upcoming[0];
    wrap.append(
      el('p', {
        class: 'hint-line',
        text: `接下来：${next.date.slice(5)} ${next.title}${mine.upcoming.length > 1 ? `（还有 ${mine.upcoming.length - 1} 条）` : ''}`,
      }),
    );
  }

  return wrap;
}

/** 「今天」页两边都空时的空状态：把「还差几天会冒出来」也算给用户看。 */
function renderTodayEmpty() {
  const silenceDays = state.settings?.silenceDays ?? 7;
  const waiting = (state.apps ?? [])
    .filter((app) => app.status === 'applied' || app.status === 'screening')
    .map((app) => {
      const quiet = daysSince(app.appliedAt || app.lastEventAt);
      return { app, quiet, left: silenceDays - quiet };
    })
    .filter((item) => item.left > 0)
    .sort((a, b) => a.left - b.left);

  return el('div', { class: 'empty' }, [
    el('b', { text: (state.apps ?? []).length ? '今天没有要动的' : '还没有任何投递记录' }),
    el('span', {
      text: (state.apps ?? []).length
        ? '待办和提醒都是空的——眼下既没有到期的事，也没有该催的投递。'
        : '记一条投递、或者在日历里记一件事，这一页才会有内容。',
    }),
    waiting.length
      ? el('div', { class: 'waiting' }, [
          el('span', { class: 'hint-line', text: '正在等回音：' }),
          ...waiting.slice(0, 3).map((item) =>
            el('div', { class: 'waiting-row' }, [
              el('b', { text: item.app.company }),
              el('span', { text: item.app.title }),
              el('span', {
                class: 'pill',
                text: item.quiet === 0 ? `今天投的，${item.left} 天后没回音会提醒你` : `投了 ${item.quiet} 天，还有 ${item.left} 天`,
              }),
            ]),
          ),
        ])
      : null,
    el('div', { class: 'empty-acts' }, [
      el('button', { class: 'btn primary', text: '记一条岗位', onclick: () => dialog.showModal() }),
      el('button', { class: 'btn', text: '在日历里记一件事', onclick: () => switchView('calendar') }),
    ]),
  ]);
}
/** 一条自己的待办：标题 + 日期标签 + 完成按钮。 */
function todoRow(todo, whenText, tone) {
  return el('div', { class: 'row' }, [
    el('div', { class: 'who' }, [
      el('b', { text: todo.title }),
      el('span', { text: metaLine([whenText, todo.note]) }),
    ]),
    el('div', { class: 'spacer' }),
    el('button', { class: 'mini', text: '完成', onclick: () => todoDone(todo.id) }),
  ]);
}

/** 图例的一行：色点 + 名字 + 一句人话解释。 */
function legendItem(tone, name, explain) {
  return el('div', { class: 'legend-item' }, [
    el('i', { class: `dot ${tone}` }),
    el('b', { text: name }),
    el('span', { text: explain }),
  ]);
}

/* ------------------------------ 日历 ------------------------------ */

/** 日历当前显示的月份（1–12）。默认本月。 */
let calendarCursor = null;
/** 选中的那一天。 */
let calendarSelected = null;

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

/** 本地日期（YYYY-MM-DD）。
 *
 * 不能用 toISOString().slice(0,10)：那是 UTC。北京时间 00:00–07:59 之间它会返回昨天，
 * 「今天」的高亮、默认选中、新建待办的默认日期全都会错一天。
 */
function todayISO(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 与服务端 core/todo.mjs 的 monthGrid 同构：6 行 × 7 列，周一开头。 */
function monthCells(year, month) {
  const first = new Date(year, month - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(year, month - 1, 1 - offset + index);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    cells.push({ date: iso, inMonth: date.getMonth() === month - 1, day: date.getDate() });
  }
  return cells;
}

function openTasks(date) {
  return (state.todos ?? []).filter((todo) => !todo.doneAt && !todo.droppedAt && todo.date === date);
}

function renderCalendar() {
  const today = todayISO();
  if (!calendarCursor) {
    const now = new Date();
    calendarCursor = { year: now.getFullYear(), month: now.getMonth() + 1 };
  }
  if (!calendarSelected) calendarSelected = today;

  const { year, month } = calendarCursor;
  const byDate = collectCalendarItems();

  const head = el('div', { class: 'cal-head' }, [
    el('div', { class: 'cal-nav' }, [
      el('button', { class: 'icon-btn', text: '‹', title: '上一月', 'aria-label': '上一月', onclick: () => shiftMonth(-1) }),
      el('b', { class: 'cal-title', text: `${year} 年 ${month} 月` }),
      el('button', { class: 'icon-btn', text: '›', title: '下一月', 'aria-label': '下一月', onclick: () => shiftMonth(1) }),
    ]),
    el('div', { class: 'spacer' }),
    el('button', { class: 'btn ghost', text: '今天', onclick: () => { const n = new Date(); calendarCursor = { year: n.getFullYear(), month: n.getMonth() + 1 }; calendarSelected = today; render(); } }),
    el('button', { class: 'btn primary', text: '＋ 记一件事', onclick: () => openTodoDialog(calendarSelected) }),
  ]);

  const grid = el('div', { class: 'cal-grid' });
  for (const label of WEEKDAYS) grid.append(el('div', { class: 'cal-wd', text: label }));

  for (const cell of monthCells(year, month)) {
    const items = byDate.get(cell.date) ?? [];
    const classes = ['cal-cell'];
    if (!cell.inMonth) classes.push('dim');
    if (cell.date === today) classes.push('today');
    if (cell.date === calendarSelected) classes.push('selected');
    grid.append(
      el('button', { class: classes.join(' '), onclick: () => { calendarSelected = cell.date; render(); }, title: items.map((item) => item.title).join('\n') || undefined }, [
        el('span', { class: 'cal-day', text: String(cell.day) }),
        items.length > 2 ? el('span', { class: 'cal-count', text: String(items.length) }) : null,
        // 直接列事项名，而不是一排没有信息量的圆点
        items.slice(0, 2).map((item) => el('span', { class: `cal-item ${item.tone}` }, [
          el('i', { class: `cal-kind ${item.tone}` }),
          el('span', { text: item.title }),
        ])),
      ]),
    );
  }

  const dayItems = byDate.get(calendarSelected) ?? [];
  const dayList = el('div', { class: 'cal-day-panel' }, [
    el('div', { class: 'cal-day-head' }, [
      el('b', { text: `${Number(calendarSelected.slice(5, 7))} 月 ${Number(calendarSelected.slice(8, 10))} 日` }),
      el('span', { class: 'hint-line', text: `${dayItems.length} 件` }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn', text: '＋ 这一天加一件事', onclick: () => openTodoDialog(calendarSelected) }),
    ]),
    dayItems.length
      ? el('div', { class: 'list' }, dayItems.map((item) => {
          // 投递/排期这两类能点开详情（薪资、渠道、原链接都在那里）；
          // 待办本身没有详情面板，只用「完成 / 删」两个动作。
          const clickable = Boolean(item.appId);
          return el('div', {
            class: `row${clickable ? ' clickable' : ''}`,
            title: clickable ? '点击查看详情' : undefined,
            onclick: clickable
              ? (event) => {
                  // 行内按钮不能连带打开详情
                  if (event.target?.closest?.('.mini')) return;
                  openAppDetail(item.appId);
                }
              : undefined,
          }, [
            el('span', { class: `pill ${item.tone}`, text: item.kind }),
            el('div', { class: 'who' }, [
              el('b', { text: item.title }),
              el('span', { text: metaLine([item.time, item.note]) }),
            ]),
            el('div', { class: 'spacer' }),
            clickable ? el('span', { class: 'row-open', text: '查看' }) : null,
            item.todoId ? el('button', { class: 'mini', text: '完成', onclick: (event) => { event.stopPropagation?.(); todoDone(item.todoId); } }) : null,
            item.todoId ? el('button', { class: 'mini danger', text: '删', onclick: (event) => { event.stopPropagation?.(); todoDrop(item.todoId); } }) : null,
          ]);
        }))
      : el('p', { class: 'hint-line', text: '这一天没有安排。' }),
  ]);

  return el('div', {}, [head, grid, dayList]);
}

/** 投递日期要按本地日历日，不能 slice UTC 时间戳（上海凌晨会差一天）。 */
function dayOfLocal(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso ?? '').slice(0, 10);
  return todayISO(date);
}

/**
 * 把三类东西汇总成「日期 → 事项」。
 *
 * 三类都要收，否则对不上账：
 *   1. 自己记的待办（改简历、组会）
 *   2. 投递排期（面试时间、笔试截止，来自 app.due）
 *   3. **投递这件事本身**（app.appliedAt）—— 之前漏了，
 *      所以用户投了 4 条、日历上只有排过期的 2 条
 */
function collectCalendarItems() {
  const byDate = new Map();
  const push = (date, item) => {
    if (!date) return;
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);
  };

  for (const todo of state.todos ?? []) {
    if (todo.doneAt || todo.droppedAt) continue;
    push(todo.date, { kind: '待办', tone: 'info', title: todo.title, time: todo.time, note: todo.note, todoId: todo.id });
  }

  for (const app of state.apps ?? []) {
    if (app.status === 'rejected' || app.status === 'withdrawn' || app.status === 'archived') continue;
    if (app.appliedAt) {
      // 带上 appId：日历下面板点这一行要能打开投递详情（薪资、链接都在那儿）
      push(dayOfLocal(app.appliedAt), { kind: '投递', tone: 'ok', title: `${app.company}｜${app.title}`, appId: app.id });
    }
    if (app.due) {
      push(app.due, { kind: '排期', tone: 'warn', title: `${app.company}｜${app.title}`, appId: app.id });
    }
  }

  // 同一天里按 排期 → 投递 → 待办 的顺序，最要紧的排前面
  const order = { 排期: 0, 投递: 1, 待办: 2 };
  for (const [date, items] of byDate) {
    items.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || String(a.time).localeCompare(String(b.time)));
    byDate.set(date, items);
  }
  return byDate;
}
function shiftMonth(delta) {
  const next = new Date(calendarCursor.year, calendarCursor.month - 1 + delta, 1);
  calendarCursor = { year: next.getFullYear(), month: next.getMonth() + 1 };

  // 选中日必须跟着进到新月份。原来只移 cursor 不动 selected：
  // 网格显示 1 月，下方面板还停在 12 月某天，点「这一天加一件事」会建到看不见的日期上。
  const day = Number(String(calendarSelected ?? todayISO()).slice(8, 10)) || 1;
  const year = calendarCursor.year;
  const month = calendarCursor.month;
  // 目标月没有 31 号就落到月末（1/31 翻到 2 月应变成 2/28）
  const lastDay = new Date(year, month, 0).getDate();
  const safeDay = Math.min(day, lastDay);
  calendarSelected = `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
  render();
}

function openTodoDialog(date) {
  const form = document.getElementById('todo-form');
  form.reset();
  form.elements.date.value = date || todayISO();
  todoDialog.showModal();
}

async function todoDone(id) {
  try {
    state = await postJson('/api/events', { type: 'todoDone', todoId: id });
    render();
    toast('已完成');
  } catch (error) {
    toast(error.message, true);
  }
}

async function todoDrop(id) {
  try {
    state = await postJson('/api/events', { type: 'todoDrop', todoId: id });
    render();
    toast('已删掉');
  } catch (error) {
    toast(error.message, true);
  }
}

/**
 * 一条投递的详情。看板卡片点开就是这个。
 *
 * 为什么要它：手动记的岗位带了薪资、渠道、链接，但卡片上只显示公司/岗位/城市，
 * 链接更是完全看不到 —— 记进去的东西没法用，等于白记。
 */
function renderAppDetail(app) {
  const rows = [];
  const row = (label, value, extra = null) => {
    if (!value && !extra) return;
    rows.push(el('div', { class: 'detail-row' }, [
      el('span', { class: 'detail-k', text: label }),
      el('span', { class: 'detail-v' }, [extra ?? String(value)]),
    ]));
  };

  row('状态', LABEL()[app.status] ?? app.status);
  row('公司', app.company);
  row('岗位', app.title);
  row('城市', app.city);
  row('薪资', app.salary);
  row('渠道', app.channel);
  row('投递日期', app.appliedAt ? dayOfLocal(app.appliedAt) : '');
  row('最后活动', app.lastEventAt ? dayOfLocal(app.lastEventAt) : '');
  if (app.rounds) row('面到', `第 ${app.rounds} 轮`);
  if (app.due) row('下一个时间点', app.due);

  // 链接：只渲染 http(s)，别的协议（javascript: 之类）一律不变成可点链接
  const safeUrl = /^https?:\/\//i.test(String(app.url ?? '')) ? String(app.url) : '';
  if (safeUrl) {
    row('链接', safeUrl, el('a', {
      class: 'detail-link',
      href: safeUrl,
      target: '_blank',
      rel: 'noopener noreferrer',
      text: '打开原岗位',
    }));
  } else if (app.url) {
    row('链接', '这条链接不是 http(s)，没有变成可点链接');
  }

  const notes = (app.notes ?? []).map((note) =>
    el('div', { class: 'detail-note-row' }, [
      el('span', { class: 'detail-note-at', text: dayOfLocal(note.at).slice(5) }),
      el('span', { text: note.text }),
    ]),
  );

  const history = (state.history?.[app.id] ?? []).map((event) => {
    const label =
      event.type === 'capture' ? '记下这条岗位'
        : event.type === 'transition' ? `→ ${LABEL()[event.to] ?? event.to}`
          : event.type === 'schedule' ? `排期 ${event.dueAt}`
            : event.type === 'note' ? `备注：${event.text}`
              : event.type;
    return el('div', { class: 'detail-hist-row' }, [
      el('span', { class: 'detail-note-at', text: String(event.at).slice(5, 10) }),
      el('span', { text: label }),
    ]);
  });

  return el('div', {}, [
    el('div', { class: 'detail-head' }, [
      avatar(app.company, 30),
      el('div', {}, [
        el('h2', { text: app.company }),
        el('p', { class: 'detail-sub', text: app.title }),
      ]),
    ]),
    el('div', { class: 'detail-rows' }, rows),
    notes.length ? el('div', { class: 'detail-block' }, [el('h3', { text: '备注' }), ...notes]) : null,
    history.length ? el('div', { class: 'detail-block' }, [el('h3', { text: '轨迹' }), ...history]) : null,
  ]);
}

/** 打开某条投递的详情。 */
function openAppDetail(id) {
  const app = (state.apps ?? []).find((item) => item.id === id);
  if (!app) return;
  detailAppId = id;
  detailBody.replaceChildren(renderAppDetail(app));
  document.getElementById('detail-note-input').value = '';
  detailDialog.showModal();
}

/* ------------------------------ 看板 ------------------------------ */

/** 每个泳道默认先显示几条；超出的折叠起来，避免一屏放不下。 */
const COL_PREVIEW = 4;
/** 被用户展开过的泳道（状态 key）。 */
const expandedCols = new Set();

function boardCard(app) {
  const quiet = daysSince(app.lastEventAt);
  const meta = el('div', { class: 'meta' });
  if (app.city) meta.append(el('span', { class: 'pill', text: app.city }));
  if (app.salary) meta.append(el('span', { class: 'pill ok', text: app.salary }));
  if (app.appliedAt) meta.append(el('span', { class: 'pill', text: `投 ${dayOfLocal(app.appliedAt).slice(5, 10)}` }));
  if (app.rounds) meta.append(el('span', { class: 'pill warn', text: `第 ${app.rounds} 轮` }));
  if (quiet >= 7 && app.status !== 'archived') meta.append(el('span', { class: 'pill', text: `静 ${quiet}d` }));

  const acts = el('div', { class: 'acts' }, EDGES(app.status).map((next) =>
    el('button', {
      class: `mini${next === 'rejected' || next === 'withdrawn' ? ' danger' : ''}`,
      text: LABEL()[next] ?? next,
      // 卡片整体可点（看详情），所以操作按钮必须阻止冒泡，否则会同时打开详情
      onclick: (event) => {
        event.stopPropagation?.();
        move(app.id, next);
      },
    }),
  ));

  return el('article', {
    class: 'card',
    tabindex: '0',
    title: '点击查看详情',
    onclick: () => openAppDetail(app.id),
    onkeydown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault?.();
        openAppDetail(app.id);
      }
    },
  }, [
    el('div', { class: 'top' }, [
      avatar(app.company, 20),
      el('h3', { text: app.company }),
      app.url ? el('span', { class: 'link-dot', text: '链', title: '有链接' }) : null,
    ]),
    el('div', { class: 'sub', text: app.title }),
    meta.children.length ? meta : null,
    acts,
  ]);
}

function renderBoard() {
  const board = el('div', { class: 'board' });
  for (const status of state.states) {
    const list = state.apps.filter((app) => app.status === status);
    if (!list.length && status !== 'inbox') continue;

    const expanded = expandedCols.has(status);
    const visible = expanded ? list : list.slice(0, COL_PREVIEW);
    const hidden = list.length - visible.length;

    const body = el('div', { class: 'col-body' });
    if (!list.length) body.append(el('div', { class: 'empty', text: '空' }));
    for (const app of visible) body.append(boardCard(app));

    // 超过阈值时折叠，给一个「还有 N 条」的入口 —— 投递一多，一屏放不下会很难用
    if (hidden > 0) {
      body.append(el('button', {
        class: 'col-more',
        text: `还有 ${hidden} 条 ▾`,
        onclick: () => {
          expandedCols.add(status);
          render();
        },
      }));
    } else if (expanded && list.length > COL_PREVIEW) {
      body.append(el('button', {
        class: 'col-more',
        text: '收起 ▴',
        onclick: () => {
          expandedCols.delete(status);
          render();
        },
      }));
    }

    board.append(
      el('section', { class: 'col' }, [
        el('div', { class: 'col-head' }, [el('span', { text: LABEL()[status] }), el('span', { class: 'count', text: String(list.length) })]),
        body,
      ]),
    );
  }
  return board;
}

/* ------------------------------ 岗位池 ------------------------------ */

/** 我的届别：从画像里读毕业年份，用来隐藏「跟我没关系」的校招岗。 */
let myCohort = null;
/** 当前阶段（服务端算好）：大三上 / 秋招期 / 春招期… */
let phase = null;
let nextWindowInfo = null;
/** 只看「这个阶段真能投」的开关。 */
let onlyNow = false;

/**
 * 届别筛选。
 *
 * 现在在招的是 27 届，用户要的是「27 届」和「27 届之后」两类，
 * 而不是按自己的毕业年份把 27 届藏起来 —— 藏起来会让人以为池子里没有校招。
 */
function cohortAllowed(lead) {
  if (cohortFilter === 'all') return true;
  const cohort = lead.cohort;
  if (cohortFilter === 'none') return cohort == null;
  if (cohort == null) return false;
  if (cohortFilter === '2027') return cohort === 2027;
  if (cohortFilter === 'after') return cohort > 2027;
  return true;
}

/**
 * 这条岗位现在该不该投。与 CLI 的 channelAdvice 保持同一套规则：
 * 实习全年可投；同届校招要等秋招/春招窗口开。
 */
function channelAdvice(lead) {
  const kind = String(lead.kind ?? '');
  const phaseCode = phase?.code ?? '';

  if (kind === 'intern') {
    if (phaseCode === 'graduated') return { verdict: 'no', text: '已毕业' };
    return { verdict: 'now', text: '现在可投' };
  }
  if (!lead.cohort) return { verdict: 'unknown', text: '届别待确认' };
  if (myCohort && lead.cohort < myCohort) return { verdict: 'no', text: '届别不符' };
  if (myCohort && lead.cohort > myCohort) return { verdict: 'no', text: '晚一届' };
  if (phaseCode === 'senior-fall' || phaseCode === 'senior-spring') return { verdict: 'now', text: '校招窗口已开' };
  return { verdict: 'later', text: '校招窗口未开' };
}

function filteredLeads() {
  const all = leadsState?.leads ?? [];
  return all.filter((lead) => {
    if (!cohortAllowed(lead)) return false;
    if (onlyNow && channelAdvice(lead).verdict !== 'now') return false;
    if (jobFilter === 'new' && !lead.isNew) return false;
    if (jobFilter === 'intern' && lead.kind !== 'intern') return false;
    if (jobFilter === 'campus' && lead.kind !== 'campus') return false;
    if (jobFilter === 'unknown' && (lead.kind === 'intern' || lead.kind === 'campus')) return false;
    if (directionFilter !== 'all' && (lead.direction ?? 'other') !== directionFilter) return false;
    if (ownerFilter === 'state' && !/国有|机关|事业/.test(lead.owner ?? '')) return false;
    if (ownerFilter === 'private' && !/民营|合资|外商|上市|股份|港澳台/.test(lead.owner ?? '')) return false;

    // 城市：用归一化后的 cities，「北京市」和「北京」是同一条
    if (cityFilter.trim()) {
      const wanted = cityFilter.split(/[,，]/).map((value) => value.trim()).filter(Boolean);
      const cities = lead.cities ?? [];
      const hit = cities.some((city) => wanted.some((want) => city.includes(want)));
      if (!hit) return false;
    }

    // 薪资下限：按折合月薪比。没有薪资的岗位在这种筛选下不出现（README 里写明了）
    if (minPay > 0 && (lead.payMonthly ?? 0) < minPay) return false;

    if (query) {
      const text = `${lead.company}${lead.title}${lead.city}`.toLowerCase();
      if (!text.includes(query.toLowerCase())) return false;
    }
    return true;
  });
}

/** 已下线的岗位（最后一轮没再出现）。 */
function renderGone() {
  const list = goneState?.leads ?? [];
  if (!list.length) {
    return el('div', { class: 'empty' }, [
      el('b', { text: '没有下线的岗位' }),
      el('span', { text: '要么只扫过一轮，要么它们都还在。' }),
    ]);
  }
  const rows = el('div', { class: 'list' });
  for (const item of list) {
    rows.append(
      el('div', { class: 'row' }, [
        avatar(item.company),
        el('div', { class: 'who' }, [el('b', { text: item.company }), el('span', { text: item.title })]),
        el('div', { class: 'spacer' }),
        item.city ? el('span', { class: 'pill', text: item.city }) : null,
        el('span', { class: 'pill', text: `挂了 ${item.runs} 轮` }),
        el('span', { class: 'pill', text: item.last.slice(0, 10) }),
      ]),
    );
  }
  return el('div', {}, [
    el('p', { class: 'hint-line', text: `${list.length} 条已下线。「挂了 N 轮」= 它在池子里待过几轮——挂很久才下线，往往说明一直没招到人。` }),
    rows,
  ]);
}

function scorePanel(key) {
  const score = leadsState?.scores?.[key];
  if (!score) return null;
  const tone = score.verdict === '投' ? 'ok' : score.verdict === '不投' ? 'bad' : 'warn';
  return el('div', { class: `score-panel ${tone}` }, [
    el('div', { class: 'line' }, [el('span', { class: `pill ${tone}`, text: score.verdict }), el('span', { class: 'sum', text: score.summary || '' })]),
    score.why?.length ? el('ul', {}, score.why.map((line) => el('li', { text: line }))) : null,
    score.gaps?.length ? el('ul', { class: 'gaps' }, score.gaps.map((line) => el('li', { text: `缺口：${line}` }))) : null,
  ]);
}

function isApplied(lead) {
  const key = `${lead.company}|${lead.title}`.toLowerCase().trim();
  return (state?.apps ?? []).some((app) => `${app.company}|${app.title}`.toLowerCase().trim() === key);
}

/**
 * 岗位池里一条岗位的详情。
 *
 * 池子里的岗位带 JD 正文（有的源直接给），但列表里只显示公司/岗位/城市 ——
 * 不点开就看不到「这活到底要什么」。这里把 JD、薪资、届别、方向、来源、原链接都给出来。
 */
function renderLeadDetail(lead) {
  const rows = [];
  const row = (label, value, extra = null) => {
    if (!value && !extra) return;
    rows.push(el('div', { class: 'detail-row' }, [
      el('span', { class: 'detail-k', text: label }),
      el('span', { class: 'detail-v' }, [extra ?? String(value)]),
    ]));
  };

  row('公司', lead.company);
  row('岗位', lead.title);
  row('城市', lead.city);
  row('薪资', lead.salary || '源没给');
  row('通道', lead.kind === 'intern' ? '实习' : lead.kind === 'campus' ? '校招' : '未标注');
  row('届别', lead.cohort ? `${lead.cohort} 届` : '没写');
  row('方向', lead.direction ? directionLabel(lead.direction) : '');
  row('单位性质', lead.owner);
  row('来源', lead.sourceId);
  row('渠道', lead.channel);
  if (lead.postedAt) row('发布', String(lead.postedAt).slice(0, 10));

  const safeUrl = /^https?:\/\//i.test(String(lead.url ?? '')) ? String(lead.url) : '';
  if (safeUrl) {
    row('链接', safeUrl, el('a', {
      class: 'detail-link', href: safeUrl, target: '_blank', rel: 'noopener noreferrer', text: '打开原岗位',
    }));
  }

  const jd = String(lead.jd ?? '').trim();
  const body = jd
    ? el('div', { class: 'detail-jd' }, [el('pre', { text: jd.slice(0, 8000) })])
    : el('p', { class: 'hint-line', text: '这条岗位没抓到 JD 正文。源不给的话，用 jobdesk jd 手动补。' });

  return el('div', {}, [
    el('div', { class: 'detail-head' }, [
      avatar(lead.company, 30),
      el('div', {}, [
        el('h2', { text: lead.company }),
        el('p', { class: 'detail-sub', text: lead.title }),
      ]),
    ]),
    el('div', { class: 'detail-rows' }, rows),
    el('div', { class: 'detail-block' }, [el('h3', { text: 'JD 正文' }), body]),
    renderLeadAiBlock(lead),
  ]);
}

/**
 * 岗位详情里的 AI 区块：分析结果 + 触发按钮。
 *
 * 为什么放在弹窗里而不是单独一页：分析是「针对这一条岗位」的判断，
 * 离开这条岗位就没有意义；放在一起才不用来回跳。
 */
function renderLeadAiBlock(lead) {
  const cached = analysisByKey.get(lead.key);
  const configured = Boolean(aiStatus?.configured);

  const runButton = el('button', {
    class: 'btn',
    text: analysisByKey.has(lead.key) ? '重新分析' : 'AI 分析这条岗位',
    title: configured ? '让模型对照你的画像逐条判断' : '还没配模型：终端里跑 jobdesk ai --preset deepseek --key sk-xxx',
    disabled: !configured || lead.__analyzing === true,
    onclick: async (event) => {
      const button = event.target;
      button.disabled = true;
      button.textContent = '分析中…';
      try {
        const payload = await postJson('/api/analyze', { key: lead.key });
        analysisByKey.set(lead.key, payload);
        leadBody.replaceChildren(renderLeadDetail(lead));
      } catch (error) {
        button.disabled = false;
        button.textContent = 'AI 分析这条岗位';
        toast(error.message, true);
      }
    },
  });

  const resumeButton = el('button', {
    class: 'btn',
    text: '用这条岗位改简历',
    onclick: () => {
      // 不再「一条岗位生成一份简历」：把这条件岗位的 JD 带进简历页当诊断目标
      const jd = lead.jd ? String(lead.jd) : '';
      jdInput = jd || `${lead.company}｜${lead.title}`;
      jdResult = jd ? { extracted: false, jd, company: lead.company, title: lead.title, city: lead.city, hardRequirements: [], keywords: [] } : null;
      fitResult = null;
      leadDialog.close();
      switchView('resume');
    },
  });

  const panel = cached ? renderAnalysisPanel(cached) : null;

  return el('div', { class: 'detail-block ai-block-wrap' }, [
    el('h3', { text: 'AI 岗位分析' }),
    configured
      ? el('div', { class: 'toolbar' }, [runButton, resumeButton])
      : el('p', { class: 'hint-line', text: '还没配模型。终端里跑 jobdesk ai --preset deepseek --key sk-xxx 之后就能用；现在也能用「本地匹配」看规则判断。' }),
    panel,
  ]);
}

/** 打开岗位池里某条岗位的详情。 */
function openLeadDetail(key) {
  const lead = (leadsState?.leads ?? []).find((item) => item.key === key);
  if (!lead) return;
  leadBody.replaceChildren(renderLeadDetail(lead));
  leadDialog.showModal();
}

function jobRow(lead) {
  const already = isApplied(lead);
  const acts = el('div', { class: 'acts', style: 'opacity:1' }, [
    el('button', {
      class: 'mini',
      text: leadsState?.scores?.[lead.key] ? '重新打分' : '打分',
      onclick: async (event) => {
        const btn = event.target;
        btn.disabled = true;
        btn.textContent = '问模型中…';
        try {
          await postJson('/api/score', { key: lead.key });
          leadsState = await api('/api/leads');
          render();
        } catch (error) {
          toast(error.message, true);
          btn.disabled = false;
          btn.textContent = '打分';
        }
      },
    }),
    already
      ? el('span', { class: 'pill ok', text: '已投' })
      : el('button', {
          class: 'mini',
          text: '投了',
          onclick: async () => {
            try {
              state = await postJson('/api/apply', { key: lead.key });
              render();
              toast(`已记为已投：${lead.company}`);
            } catch (error) {
              toast(error.message, true);
            }
          },
        }),
    already
      ? null
      : el('button', {
          class: 'mini',
          text: '先记着',
          onclick: async () => {
            try {
              const appId = `a_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
              await postJson('/api/events', {
                type: 'capture',
                appId,
                data: { company: lead.company, title: lead.title, city: lead.city, url: lead.url, channel: lead.channel },
              });
              await postJson('/api/events', { type: 'transition', appId, to: 'shortlisted' });
              state = await api('/api/state');
              render();
              toast(`已加入想投：${lead.company}`);
            } catch (error) {
              toast(error.message, true);
            }
          },
        }),
    lead.url ? el('a', { class: 'mini', href: lead.url, target: '_blank', rel: 'noreferrer', text: '打开' }) : null,
  ]);

  return el('div', {
    class: 'row job-row clickable',
    title: '点击查看 JD 全文',
    onclick: () => openLeadDetail(lead.key),
  }, [
    avatar(lead.company),
    el('div', { class: 'who' }, [
      el('b', { text: lead.company }),
      el('span', { text: metaLine([lead.title, lead.city, lead.salary]) }),
    ]),
    lead.isNew ? el('span', { class: 'pill ok', text: 'NEW' }) : null,
    el('span', { class: 'pill', text: lead.kind === 'intern' ? '实习' : lead.kind === 'campus' ? '校招' : '—' }),
    lead.cohort ? el('span', { class: 'pill', text: `${lead.cohort} 届` }) : null,
    lead.direction ? el('span', { class: 'pill', text: directionLabel(lead.direction) }) : null,
    /国有|机关|事业/.test(lead.owner ?? '') ? el('span', { class: 'pill ok', text: /机关|事业/.test(lead.owner) ? '机关/事业' : '国企' }) : null,
    el('div', { class: 'spacer' }),
    // 操作区整块拦掉点击，免得点「打分」时把详情也打开
    el('div', { style: 'display:flex;gap:4px', onclick: (event) => event.stopPropagation?.() }, [acts]),
    scorePanel(lead.key),
  ]);
}

function renderJobs() {
  if (!leadsState) {
    return el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i'), el('i')]);
  }

  // 顶部两个视图切换：在招 / 已下线
  const views = el('div', { class: 'toolbar' }, [
    el('button', {
      class: `chip${poolView === 'live' ? ' on' : ''}`,
      text: `在招 ${leadsState.total ?? leadsState.leads.length}`,
      onclick: () => {
        poolView = 'live';
        render();
      },
    }),
    el('button', {
      class: `chip${poolView === 'gone' ? ' on' : ''}`,
      text: goneState ? `已下线 ${goneState.leads.length}` : '已下线',
      onclick: async () => {
        if (!goneState) {
          try {
            goneState = await api('/api/gone');
          } catch (error) {
            toast(error.message, true);
            return;
          }
        }
        poolView = 'gone';
        render();
      },
    }),
  ]);

  if (poolView === 'gone') {
    return el('div', {}, [views, renderGone()]);
  }

  const list = filteredLeads();

  // 方向与城市的可选项直接从池子里统计，而不是写死一份清单 ——
  // 池子里没有的方向不该出现在下拉框里，数量也要如实显示。
  const directionCounts = new Map();
  const cityCounts = new Map();
  for (const lead of leadsState.leads) {
    const dKey = lead.direction ?? 'other';
    directionCounts.set(dKey, (directionCounts.get(dKey) ?? 0) + 1);
    for (const city of lead.cities ?? []) cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);
  }
  const directionOptions = [...directionCounts.entries()].sort((a, b) => b[1] - a[1]);
  const cityOptions = [...cityCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);

  const activeFilters = Boolean(query || cityFilter || minPay || directionFilter !== 'all' || jobFilter !== 'all' || onlyNow);
  const clearFilters = () => {
    query = '';
    cityFilter = '';
    minPay = 0;
    directionFilter = 'all';
    ownerFilter = 'all';
    jobFilter = 'all';
    cohortFilter = 'all';
    onlyNow = false;
    render();
  };

  const select = (options, value, onchange) =>
    el(
      'select',
      { class: 'select', onchange: (event) => onchange(event.target.value) },
      options.map(([optionValue, optionLabel]) =>
        el('option', { value: optionValue, text: optionLabel, selected: optionValue === value }),
      ),
    );

  const toolbar = el('div', { class: 'toolbar' }, [
    el('div', { class: 'search' }, [
      el('span', { class: 'dot' }),
      el('input', {
        placeholder: '搜公司 / 岗位',
        value: query,
        oninput: (event) => {
          query = event.target.value;
          const rows = document.getElementById('job-list');
          if (rows) rows.replaceWith(renderJobList());
        },
      }),
    ]),
    select(
      [['all', '全部方向'], ...directionOptions.map(([key, count]) => [key, `${directionLabel(key)} (${count})`])],
      directionFilter,
      (value) => {
        directionFilter = value;
        render();
      },
    ),
    select(
      [['', '全部城市'], ...cityOptions.map(([city, count]) => [city, `${city} (${count})`])],
      cityValue(),
      (value) => {
        cityFilter = value;
        render();
      },
    ),
    select(
      [
        ['all', '全部类型'],
        ['new', '本轮新增'],
        ['intern', '实习'],
        ['campus', '校招'],
        ['unknown', '未标注'],
      ],
      jobFilter,
      (value) => {
        jobFilter = value;
        render();
      },
    ),
    select(
      [
        ['all', '全部单位'],
        ['state', '央国企 / 机关'],
        ['private', '民营 / 外企'],
      ],
      ownerFilter,
      (value) => {
        ownerFilter = value;
        render();
      },
    ),
    select(
      [
        ['all', '全部届别'],
        ['2027', '27 届（当前校招季）'],
        ['after', '27 届之后'],
        ['none', '没写届别'],
      ],
      cohortFilter,
      (value) => {
        cohortFilter = value;
        render();
      },
    ),
    el('input', {
      class: 'text-input',
      placeholder: '月薪 ≥ 元/月',
      value: minPay ? String(minPay) : '',
      style: 'width:110px',
      // 重绘后把焦点与光标还回去，否则输一位数字就失焦（整页 replaceChildren 的副作用）
      'data-focus-key': 'min-pay',
      inputmode: 'numeric',
      oninput: (event) => {
        minPay = Number(event.target.value) || 0;
        render();
      },
    }),
    myCohort
      ? el('button', {
          class: `chip${onlyNow ? ' on' : ''}`,
          text: '现在能投',
          title: '只显示这个阶段真能投的：实习全年可投，同届校招要等秋招/春招窗口',
          onclick: () => {
            onlyNow = !onlyNow;
            render();
          },
        })
      : null,
    activeFilters ? el('button', { class: 'chip', text: '清空筛选', onclick: clearFilters }) : null,
    el('div', { class: 'spacer' }),
    el('button', {
      class: 'btn',
      text: '重新抓取',
      onclick: async (event) => {
        const btn = event.target;
        btn.disabled = true;
        btn.textContent = '抓取中…';
        try {
          const result = await postJson('/api/scan', {});
          leadsState = await api('/api/leads');
          state = await api('/api/state');
          goneState = null;
          const failed = (result.report ?? []).filter((item) => !item.ok);
          toast(`抓取完成：本轮 ${result.scanned ?? 0} 条，新增 ${result.added ?? 0}${failed.length ? `，${failed.length} 个源失败` : ''}`);
          render();
        } catch (error) {
          toast(error.message, true);
          btn.disabled = false;
          btn.textContent = '重新抓取';
        }
      },
    }),
  ]);

  const hint = [
    phase ? `${phase.label}（离毕业 ${phase.monthsLeft} 个月）` : '',
    nextWindowInfo ? `下一个窗口：${nextWindowInfo.label} ${nextWindowInfo.at}（${nextWindowInfo.monthsAway} 个月后）` : '',
  ].filter(Boolean).join('　');

  const hint2 = [
    leadsState.generatedAt ? `上次抓取 ${leadsState.generatedAt.slice(0, 16).replace('T', ' ')}` : '',
    `共 ${leadsState.total ?? leadsState.leads.length} 条`,
    `当前显示 ${list.length} 条`,
    onlyNow ? '（只含现在能投的：实习全年可投，校招要等窗口）' : '',
    cohortFilter !== 'all' ? `届别：${{ 2027: '27 届', after: '27 届之后', none: '没写届别' }[cohortFilter] ?? cohortFilter}` : '',
    minPay > 0 ? '（按薪资筛时，没有薪资的岗位不会出现——只有 5% 的岗位带薪资）' : '',
  ].filter(Boolean).join('　');

  return el('div', {}, [views, toolbar, hint ? el('p', { class: 'phase-line', text: hint }) : null, el('p', { class: 'hint-line', text: hint2 }), renderJobList()]);
}

function renderJobList() {
  const list = filteredLeads();
  const wrap = el('div', { class: 'list', id: 'job-list' });
  if (!list.length) {
    wrap.append(
      el('div', { class: 'empty' }, [
        el('b', { text: leadsState?.leads?.length ? '没有符合条件的岗位' : '岗位池是空的' }),
        el('span', { text: leadsState?.leads?.length ? '换个筛选或清空搜索词。' : '点「重新抓取」，或者终端跑 jobdesk scan。' }),
      ]),
    );
    return wrap;
  }
  for (const lead of list) wrap.append(jobRow(lead));
  return wrap;
}

/* ------------------------------ 漏斗 ------------------------------ */

function renderFunnel() {
  const { counts, total, applied, interviewed, offered, interviewRate } = state.funnel;
  const max = Math.max(1, ...Object.values(counts));

  const kpis = el('div', { class: 'kpis' }, [
    el('div', { class: 'kpi' }, [el('b', { text: String(total) }), el('span', { text: '总记入' })]),
    el('div', { class: 'kpi' }, [el('b', { text: String(applied) }), el('span', { text: '已投' })]),
    el('div', { class: 'kpi' }, [el('b', { text: String(interviewed) }), el('span', { text: '进面' })]),
    el('div', { class: 'kpi' }, [el('b', { text: `${Math.round(interviewRate * 100)}%` }), el('span', { text: '简历 → 面试' })]),
  ]);

  const bars = el('div', { class: 'bars' });
  for (const status of state.states) {
    if (!counts[status]) continue;
    bars.append(
      el('div', { class: 'bar' }, [
        el('span', { class: 'label', text: LABEL()[status] }),
        el('div', { class: 'track' }, [el('div', { class: 'fill', style: `width:${(counts[status] / max) * 100}%` })]),
        el('span', { class: 'num', text: String(counts[status]) }),
      ]),
    );
  }

  const health = el('div', { class: 'health' }, [
    el('i', { class: `dot ${state.invariants.length ? 'bad' : 'ok'}` }),
    state.invariants.length
      ? el('span', { text: `不变量违规 ${state.invariants.length} 条：${state.invariants[0]}` })
      : el('span', { text: '不变量全部成立 —— 投递日期只可能由「已投」这一步产生' }),
  ]);

  // 按来源的转化：数据早就在事件流里（每条 apply 带了 sourceId），只是之前没人算
  const bySource = new Map();
  for (const app of state.apps) {
    const key = app.sourceId || '(未知来源)';
    if (!bySource.has(key)) bySource.set(key, { key, total: 0, applied: 0, interviewed: 0 });
    const entry = bySource.get(key);
    entry.total += 1;
    if (app.appliedAt) entry.applied += 1;
    if (app.rounds > 0 || app.status === 'offer') entry.interviewed += 1;
  }
  const sourceRows = [...bySource.values()].sort((a, b) => b.applied - a.applied || b.total - a.total);

  const sourceTable = sourceRows.length
    ? el('section', { class: 'section' }, [
        el('h2', { class: 'section-head' }, ['按来源的转化', el('span', { class: 'n', text: String(sourceRows.length) })]),
        el('div', { class: 'rows' }, sourceRows.map((row) =>
          el('div', { class: 'row' }, [
            el('div', { class: 'who' }, [el('b', { text: row.key })]),
            el('div', { class: 'spacer' }),
            el('span', { class: 'pill', text: `记入 ${row.total}` }),
            el('span', { class: 'pill', text: `已投 ${row.applied}` }),
            el('span', { class: 'pill ok', text: `进面 ${row.interviewed}` }),
            el('span', { class: 'pill', text: row.applied ? `${Math.round((row.interviewed / row.applied) * 100)}%` : '—' }),
          ]),
        )),
        el('p', { class: 'hint-line', text: '面试率 = 进面 / 已投。样本小于 10 时不要当成结论。' }),
      ])
    : null;

  return el('div', {}, [kpis, bars, health, sourceTable, offered ? el('p', { class: 'page-sub', text: `已有 ${offered} 个 Offer` }) : null]);
}

/* ------------------------------ 日报 ------------------------------ */

/**
 * 极简 markdown 渲染：只认这次真正会用到的四种语法（标题 / 列表 / 粗体 / 段落）。
 *
 * 不引 markdown 库有两个理由：一是这个项目零依赖；二是**渲染别人写的 markdown 是 XSS 入口**。
 * 这里全部走 textContent，一个 innerHTML 都没有 —— 岗位名里出现 `<script>` 也只是文本。
 */
function renderMarkdown(markdown) {
  const wrap = el('div', { class: 'md' });
  let list = null;

  for (const raw of String(markdown ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      list = null;
      continue;
    }
    if (line.startsWith('### ')) {
      list = null;
      wrap.append(el('h3', { text: line.slice(4) }));
    } else if (line.startsWith('## ')) {
      list = null;
      wrap.append(el('h2', { text: line.slice(3) }));
    } else if (line.startsWith('# ')) {
      list = null;
      wrap.append(el('h1', { text: line.slice(2) }));
    } else if (line.startsWith('- ')) {
      if (!list) {
        list = el('ul');
        wrap.append(list);
      }
      list.append(el('li', { text: line.slice(2) }));
    } else {
      list = null;
      wrap.append(el('p', { text: line }));
    }
  }
  return wrap;
}

function sourceCard(item) {
  const ok = item.ok !== false;
  const health = item.health ?? null;
  const level = ok ? (item.warning ? 'warn' : 'ok') : 'bad';
  const streak = health?.consecutiveFailures;

  return el('div', { class: `src ${level}` }, [
    el('div', { class: 'src-top' }, [
      el('i', { class: `dot ${level}` }),
      el('b', { text: item.label }),
      el('span', { class: 'n', text: ok ? String(item.count ?? 0) : '失败' }),
    ]),
    el('div', { class: 'src-sub', text: ok ? `${item.ms ?? 0}ms${item.stale ? ` · 剔除陈旧 ${item.stale}` : ''}` : item.error ?? '' }),
    health && streak > 0 ? el('div', { class: 'src-warn', text: `连续失败 ${streak} 次` }) : null,
    item.warning ? el('div', { class: 'src-warn', text: `⚠ ${item.warning}` }) : null,
    health && streak === 0 ? el('div', { class: 'src-sub', text: `近 ${health.runs} 轮成功率 ${Math.round((health.okRate ?? 0) * 100)}%` }) : null,
  ]);
}

function renderDaily() {
  if (!dailyState) return el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]);

  // 健康历史按 id 索引，贴到本轮报告上 —— 这样每张卡既能看「这轮怎样」，也能看「这阵子怎样」
  const healthById = new Map((healthState?.sources ?? []).map((entry) => [entry.id, entry]));
  const report = (dailyState.stats?.sources ?? []).map((item) => ({ ...item, health: healthById.get(item.id) ?? null }));

  const toolbar = el('div', { class: 'toolbar' }, [
    el('button', {
      class: 'btn',
      text: '跑一次（抓取 + 出简报）',
      onclick: async (event) => {
        const btn = event.target;
        btn.disabled = true;
        btn.textContent = '抓取中…';
        try {
          await postJson('/api/daily', {});
          await refreshAll();
          toast('简报已更新');
        } catch (error) {
          toast(error.message, true);
          btn.disabled = false;
          btn.textContent = '跑一次（抓取 + 出简报）';
        }
      },
    }),
    el('div', { class: 'spacer' }),
    el('span', { class: 'pill', text: `${dailyState.stats?.todo ?? 0} 件待办` }),
    el('span', { class: 'pill ok', text: `新岗位 ${dailyState.stats?.newLeads ?? 0}` }),
    healthState?.rounds ? el('span', { class: 'pill', text: `${healthState.rounds} 轮记录` }) : null,
  ]);

  const sources = report.length
    ? el('section', { class: 'section' }, [
        el('h2', { class: 'section-head' }, ['源状态', el('span', { class: 'n', text: String(report.length) })]),
        el('div', { class: 'src-grid' }, report.map(sourceCard)),
      ])
    : null;

  // 数据出处放在页面底部：这是「数字从哪来、在哪存」的注脚，
  // 跟日报里的统计是一类信息，不该挤在书脊上。
  const provenance = el('footer', { class: 'provenance' }, [
    el('span', { text: '数据只在本机' }),
    el('span', { class: 'provenance-sep', 'aria-hidden': 'true', text: '/' }),
    el('span', { text: `${state.apps.length} 条投递，${state.events} 条事件` }),
    el('span', { class: 'provenance-sep', 'aria-hidden': 'true', text: '/' }),
    el('code', { text: 'data/events.jsonl' }),
  ]);

  return el('div', {}, [toolbar, sources, el('section', { class: 'section' }, [renderMarkdown(dailyState.markdown)]), provenance]);
}

/* ------------------------------ AI：简历与分析 ------------------------------ */

/** AI 能力状态（是否配了模型 / 有没有画像），进入页面时拉一次。 */
let aiStatus = null;
/** 方向模板列表（固定几份，不按岗位增殖）。 */
let resumeTemplates = null;
/** 正在预览/编辑的模板 id。 */
let activeTemplateId = null;
/** 是否处于编辑态；编辑中的草稿单独存，避免每次输入都整页重绘。 */
let resumeEditing = false;
let resumeDraft = null;
/** 当前忙什么：'' | 'template' | 'import' | 'fit'。 */
let resumeBusy = '';
/** 导入的 JD（识别结果）与诊断结果。 */
let jdInput = '';
let jdResult = null;
let fitResult = null;
/** 岗位 AI 分析缓存：lead.key → { analysis, at, model }。 */
const analysisByKey = new Map();

async function loadAiStatus() {
  try {
    aiStatus = await api('/api/ai');
  } catch {
    aiStatus = { configured: false, model: '', hasKey: false, profileReady: false };
  }
  return aiStatus;
}

/** 模型没配好时，给一句能照做的话，而不是抛一个红字。 */
function aiSetupHint() {
  return el('div', { class: 'ai-setup' }, [
    el('h3', { text: '还没接上模型' }),
    el('p', { class: 'hint', text: '模型用你自己的 API key，费用在你自己的账号上 —— 本工具不提供 key，也不代转请求。' }),
    el('div', { class: 'toolbar' }, [
      el('button', {
        class: 'btn primary',
        text: '去设置里接入',
        onclick: () => switchView('settings'),
      }),
      el('span', { class: 'hint', text: '也可以走终端：jobdesk ai --preset deepseek --key sk-xxx' }),
    ]),
    el('p', { class: 'hint', text: '不接也能用：简历本地生成、ATS 检查、规则匹配都不需要模型。' }),
  ]);
}

/** 岗位 AI 分析面板：门槛 → 要求矩阵 → 补强。 */
function renderAnalysisPanel(payload) {
  const analysis = payload?.analysis ?? payload;
  if (!analysis) return null;

  const blocking = (analysis.gates ?? []).filter((gate) => gate.status === '未满足');
  const tone = blocking.length ? 'bad' : analysis.verdict === '建议投递' ? 'ok' : 'warn';

  const gates = (analysis.gates ?? []).length
    ? el('div', { class: 'ai-block' }, [
        el('h4', { text: '硬门槛' }),
        el('div', { class: 'ai-gates' }, (analysis.gates ?? []).map((gate) =>
          el('div', { class: `ai-gate ${gate.status === '未满足' ? 'bad' : gate.status === '已满足' ? 'ok' : ''}` }, [
            el('span', { class: 'ai-gate-item', text: gate.item }),
            el('span', { class: 'pill', text: gate.status }),
            el('span', { class: 'ai-gate-note', text: gate.note }),
          ]),
        )),
      ])
    : null;

  const matrix = (analysis.matrix ?? []).length
    ? el('div', { class: 'ai-block' }, [
        el('h4', { text: '要求与证据' }),
        el('div', { class: 'ai-matrix' }, (analysis.matrix ?? []).map((row) =>
          el('div', { class: 'ai-row' }, [
            el('div', { class: 'ai-req' }, [
              el('b', { text: row.requirement }),
              row.weight ? el('span', { class: 'pill', text: row.weight }) : null,
            ]),
            el('div', { class: 'ai-ev' }, [
              el('span', { class: 'ai-ev-label', text: '证据' }),
              el('span', { text: row.evidence }),
            ]),
            el('div', { class: 'ai-status' }, [
              el('span', { class: `pill ${row.status === '已匹配' ? 'ok' : row.status === '真实缺口' ? 'bad' : 'warn'}`, text: row.status }),
              row.next ? el('span', { class: 'ai-next', text: row.next }) : null,
            ]),
          ]),
        )),
      ])
    : null;

  const fixes = (analysis.fixes ?? []).length
    ? el('div', { class: 'ai-block' }, [
        el('h4', { text: '优先补强' }),
        el('ul', { class: 'ai-fixes' }, (analysis.fixes ?? []).map((fix) =>
          el('li', {}, [el('span', { class: 'pill', text: fix.kind }), el('span', { text: fix.action })]),
        )),
      ])
    : null;

  return el('div', { class: `ai-panel ${tone}` }, [
    el('div', { class: 'ai-head' }, [
      el('span', { class: `pill ${tone}`, text: analysis.verdict }),
      el('b', { text: analysis.summary }),
    ]),
    gates,
    matrix,
    fixes,
    analysis.strategy ? el('p', { class: 'ai-strategy', text: `怎么投：${analysis.strategy}` }) : null,
    renderReviewBlock(payload?.review, payload?.reviewError),
    payload?.at ? el('p', { class: 'ai-meta', text: `${String(payload.at).slice(0, 16).replace('T', ' ')} · ${payload.model ?? ''}` }) : null,
  ]);
}

/**
 * 第二双眼睛的结果：独立评审找出的「没依据 / 越界 / 漏掉」。
 *
 * 评审者是另一个上下文，只审不改。它说「需修正」时，用户就该知道
 * 上面那份结论里哪几句是模型自己加的。
 */
function renderReviewBlock(review, reviewError) {
  if (!review) {
    return reviewError
      ? el('p', { class: 'ai-meta', text: `独立评审没跑成：${reviewError}` })
      : null;
  }

  const line = (label, items) =>
    items?.length
      ? el('div', { class: 'review-group' }, [
          el('h5', { text: label }),
          el('ul', {}, items.map((item) =>
            el('li', {}, [
              el('b', { text: item.claim ?? item.requirement ?? '' }),
              el('span', { class: 'hint', text: item.why ? `　${item.why}` : '' }),
            ]),
          )),
        ])
      : null;

  const tone = review.verdict === '可用' ? 'ok' : 'warn';

  return el('div', { class: 'ai-block review-block' }, [
    el('h4', {}, [el('span', { text: '独立评审' }), el('span', { class: `pill ${tone}`, text: review.verdict })]),
    line('没有依据的说法', review.unsupported),
    line('超出证据的表述', review.overreach),
    line('JD 里被漏掉的要求', review.missed),
    review.verdict === '可用'
      ? el('p', { class: 'hint', text: '另一路评审没挑出问题。' })
      : el('p', { class: 'hint', text: '标出来的地方，投之前自己核一遍 —— 这些是模型自己加的。' }),
  ]);
}

/* ------------------------------ 设置：接入你自己的模型 ------------------------------ */

/**
 * AI 表单的临时状态。
 *
 * 为什么不每次输入都 render()：整页重绘会丢焦点（之前薪资输入框就吃过这个亏）。
 * 输入只更新这里，只有「换预设 / 保存 / 测试」才重绘。
 */
let aiForm = { baseUrl: '', model: '', apiKey: '' };
/** 上一次「测试连接」的结果，展示用。 */
let aiTest = null;
/** 保存/测试是否正在进行。 */
let aiBusy = false;

/**
 * 设置页：把「用你自己的 key 接模型」这件事做成能点的界面。
 *
 * 之前只在终端里配（jobdesk ai --preset …），网页上永远是「去终端跑」——
 * 用户找不到入口，也说不清 key 是谁的、费用算谁的。
 */
function renderSettings() {
  if (!aiStatus) return el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]);

  const presets = aiStatus.presets ?? [];
  // 首次进入时用已保存的配置填充表单
  if (!aiForm.baseUrl && aiStatus.configured) {
    aiForm = { baseUrl: aiStatus.baseUrl, model: aiStatus.model, apiKey: '' };
  }

  const statusLine = aiStatus.configured
    ? el('p', { class: 'settings-status ok' }, [
        el('span', { class: 'pill ok', text: '已接入' }),
        el('span', { text: `${aiStatus.model}　${aiStatus.baseUrl}` }),
        aiStatus.maskedKey ? el('span', { class: 'hint', text: `密钥 ${aiStatus.maskedKey}` }) : null,
        aiStatus.fromEnv ? el('span', { class: 'pill', text: '来自环境变量' }) : null,
      ])
    : el('p', { class: 'settings-status' }, [
        el('span', { class: 'pill warn', text: '未接入' }),
        el('span', { text: '填下面的表单就能用；不接也能用本地功能（简历生成、ATS 检查、规则匹配）。' }),
      ]);

  const presetSelect = el('select', {
    class: 'select',
    'aria-label': '选择模型服务商',
    onchange: (event) => {
      const picked = presets.find((item) => item.key === event.target.value);
      if (picked) {
        aiForm.baseUrl = picked.baseUrl;
        aiForm.model = picked.model;
      }
      render();
    },
  }, [
    el('option', { value: '', text: '自定义（自己填地址和模型）', selected: true }),
    ...presets.map((item) =>
      el('option', {
        value: item.key,
        text: `${item.key}${item.vision ? '（支持看图）' : ''} — ${item.model}`,
      }),
    ),
  ]);

  const field = (label, key, options = {}) =>
    el('label', { class: 'settings-field' }, [
      el('span', { text: label }),
      el('input', {
        class: 'text-input',
        value: aiForm[key],
        placeholder: options.placeholder ?? '',
        type: options.type ?? 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': label,
        oninput: (event) => {
          aiForm[key] = event.target.value;
        },
      }),
      options.hint ? el('span', { class: 'hint', text: options.hint }) : null,
    ]);

  const saveButton = el('button', {
    class: 'btn primary',
    text: aiBusy ? '处理中…' : '保存',
    disabled: aiBusy,
    onclick: async () => {
      aiBusy = true;
      aiTest = null;
      render();
      try {
        const payload = await postJson('/api/ai/config', {
          baseUrl: aiForm.baseUrl,
          model: aiForm.model,
          apiKey: aiForm.apiKey,
        });
        aiStatus = payload;
        aiForm.apiKey = '';
        toast('已保存');
      } catch (error) {
        toast(error.message, true);
      }
      aiBusy = false;
      render();
    },
  });

  const testButton = el('button', {
    class: 'btn',
    text: aiBusy ? '测试中…' : '测试连接',
    disabled: aiBusy || !aiStatus.configured,
    title: aiStatus.configured ? '发一次真实请求，确认地址/模型/key 都对' : '先保存配置才能测试',
    onclick: async () => {
      aiBusy = true;
      render();
      try {
        aiTest = await postJson('/api/ai/test', {});
      } catch (error) {
        aiTest = { ok: false, error: error.message };
      }
      aiBusy = false;
      render();
    },
  });

  const testResult = aiTest
    ? aiTest.ok
      ? el('p', { class: 'settings-status ok' }, [
          el('span', { class: 'pill ok', text: '连通' }),
          el('span', { text: `${aiTest.ms}ms　模型回了「${aiTest.reply}」` }),
        ])
      : el('p', { class: 'settings-status bad' }, [
          el('span', { class: 'pill bad', text: '不通' }),
          el('span', { text: aiTest.error ?? '未知错误' }),
        ])
    : null;

  const aiSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('h2', { text: 'AI 模型' }), el('span', { text: aiStatus.model || '未接入' })]),
    el('p', { class: 'hint', text: '模型用你自己的 API key，费用记在你自己的账号上。本工具不提供、不代理、不上传任何密钥 —— 密钥只写进本机的 data/ai.json。' }),
    statusLine,
    el('div', { class: 'settings-form' }, [
      el('label', { class: 'settings-field' }, [el('span', { text: '服务商' }), presetSelect]),
      field('接口地址', 'baseUrl', { placeholder: 'https://api.deepseek.com/v1' }),
      field('模型名', 'model', { placeholder: 'deepseek-chat' }),
      field('API Key', 'apiKey', {
        type: 'password',
        placeholder: aiStatus.hasKey ? `已保存 ${aiStatus.maskedKey}，留空表示不修改` : 'sk-…',
        hint: '只存在本机；也可以改设环境变量 JOBDESK_AI_KEY，不落盘。',
      }),
    ]),
    el('div', { class: 'toolbar' }, [saveButton, testButton]),
    testResult,
    el('p', { class: 'hint-line', text: '想看图的模型（识别招聘截图）选带「支持看图」的，例如 qwen-vl。' }),
  ]);

  // ── 数据包：换电脑时搬家 ────────────────────────────
  const bundleInput = el('input', {
    type: 'file',
    accept: '.zip',
    style: 'display:none',
    onchange: async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      aiBusy = true;
      render();
      try {
        const data = await fileToBase64(file);
        const info = await postJson('/api/bundle/inspect', { data });
        const ok = await confirmDialog(
          `这个包是 ${String(info.manifest.exportedAt).slice(0, 10)} 导出的，` +
            `${info.manifest.fileCount} 个文件。导入会覆盖同名数据（旧的会另存成 .bak）。继续吗？`,
        );
        if (!ok) {
          aiBusy = false;
          render();
          return;
        }
        const result = await postJson('/api/bundle/restore', { data });
        toast(`已导入 ${result.restored} 个文件${result.backedUp ? `，${result.backedUp} 个旧文件已备份` : ''}`);
        // 数据换了，整页重新取
        state = await api('/api/state');
        mineState = null;
        resumeTemplates = null;
      } catch (error) {
        toast(error.message, true);
      }
      aiBusy = false;
      render();
    },
  }, []);

  const bundleSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('h2', { text: '数据包' }), el('span', { text: '换电脑用' })]),
    el('p', { class: 'hint', text: '把整个数据目录打成一个 zip：投递记录、岗位池、画像、简历、日报全在里面。默认**不含** API key。' }),
    el('div', { class: 'toolbar' }, [
      el('button', {
        class: 'btn',
        text: aiBusy ? '处理中…' : '导出数据包',
        disabled: aiBusy,
        onclick: async () => {
          aiBusy = true;
          render();
          try {
            const res = await fetch('/api/bundle');
            if (!res.ok) throw new Error('导出失败');
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `jobdesk-bundle-${new Date().toISOString().slice(0, 10)}.zip`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast('数据包已开始下载');
          } catch (error) {
            toast(error.message, true);
          }
          aiBusy = false;
          render();
        },
      }),
      el('label', { class: 'btn' }, [aiBusy ? '处理中…' : '导入数据包', bundleInput]),
    ]),
    el('p', { class: 'hint-line', text: '命令行也一样：jobdesk bundle [文件] / jobdesk unbundle <文件>' }),
  ]);
  const dataSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [el('h2', { text: '数据在哪' })]),
    el('div', { class: 'detail-rows' }, [
      el('div', { class: 'detail-row' }, [el('span', { class: 'detail-k', text: '投递与待办' }), el('span', { class: 'detail-v' }, [el('code', { text: 'data/events.jsonl' })])]),
      el('div', { class: 'detail-row' }, [el('span', { class: 'detail-k', text: '岗位池' }), el('span', { class: 'detail-v' }, [el('code', { text: 'data/leads/latest.json' })])]),
      el('div', { class: 'detail-row' }, [el('span', { class: 'detail-k', text: '画像' }), el('span', { class: 'detail-v' }, [el('code', { text: 'data/profile.json' })])]),
      el('div', { class: 'detail-row' }, [el('span', { class: 'detail-k', text: '简历模板' }), el('span', { class: 'detail-v' }, [el('code', { text: 'data/resumes/templates.json' })])]),
      el('div', { class: 'detail-row' }, [el('span', { class: 'detail-k', text: '模型配置' }), el('span', { class: 'detail-v' }, [el('code', { text: 'data/ai.json' })])]),
    ]),
    el('p', { class: 'hint', text: '全部在本机，没有云端账号。备份：终端里跑 jobdesk backup；换电脑时把 data/ 一起带走。' }),
  ]);

  return el('div', {}, [aiSection, bundleSection, dataSection]);
}

/* ------------------------------ 我的简历（最多 5 份） ------------------------------ */

/** 我的简历状态：列表、上限、正在编辑哪份。 */
let mineState = null; // { limit, used, resumes: [] }
let mineEditing = null; // { id, title, markdown } | null
let mineBusy = '';
/** 版式清单（进简历页时拉一次） */
let resumeLayouts = null;
/** 预览用的 HTML（iframe srcdoc） */
let minePreview = '';
let minePreviewLayout = '';

async function loadMine() {
  mineState = await api('/api/resume/mine');
  return mineState;
}

/** 把一个文件读成 base64（去掉 data: 前缀）。 */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('读不了这个文件'));
    reader.readAsDataURL(file);
  });
}

/** 触发一次浏览器下载。 */
async function downloadExport({ id = '', markdown = '', format, filename = '简历' }) {
  const res = await fetch('/api/resume/export', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, markdown, format }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `导出失败（HTTP ${res.status}）`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename}.${format === 'md' ? 'md' : format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 推荐版式。
 *
 * 不在界面上让用户在三个版式里盲选 —— 先替他判断，并说明理由。
 * 判断依据和 core/resume-layouts.mjs 里一致，只是这里只需粗略计数。
 */
function recommendLayoutFor(markdown) {
  const entries = (String(markdown).match(/^###\s/gm) ?? []).length;
  const chars = String(markdown).length;
  if (entries >= 6 || chars > 1800) {
    return { key: 'onepage', reason: `内容偏多（${entries} 段经历），投递版可能溢到第二页` };
  }
  return { key: 'apply', reason: '投递场景默认用单栏 —— 机器读得最准' };
}
/** 我的简历列表 + 编辑器。 */
function renderMineSection() {
  const state = mineState ?? { limit: 5, used: 0, resumes: [] };
  const full = state.used >= state.limit;

  const rows = state.resumes.map((item) =>
    el('div', { class: 'mine-row' }, [
      el('div', { class: 'mine-name' }, [
        el('b', { text: item.title }),
        item.importedFrom ? el('span', { class: 'pill', text: `来自 ${item.importedFrom}` }) : null,
      ]),
      el('div', { class: 'mine-meta', text: `${item.chars} 字　${String(item.updatedAt).slice(0, 10)}` }),
      (() => {
        const meta = (resumeLayouts?.layouts ?? []).find((layout) => layout.key === (item.layout ?? 'apply'));
        if (!meta) return null;
        // 双栏要提醒：好看，但投递系统可能读串行
        return el('span', { class: `pill ${meta.atsSafe ? '' : 'warn'}`, text: meta.atsSafe ? meta.label : `${meta.label} · 投递慎用` });
      })(),
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'mini',
        text: '编辑',
        onclick: async () => {
          const detail = await api(`/api/resume/mine/one?id=${encodeURIComponent(item.id)}`);
          mineEditing = { id: detail.id, title: detail.title, markdown: detail.markdown, layout: detail.layout ?? 'apply' };
          render();
        },
      }),
      el('select', {
        class: 'select mine-export',
        'aria-label': `导出 ${item.title}`,
        onchange: async (event) => {
          const format = event.target.value;
          event.target.value = '';
          if (!format) return;
          mineBusy = 'export';
          render();
          try {
            await downloadExport({ id: item.id, format, filename: item.title });
            toast(`已导出 ${format}`);
          } catch (error) {
            toast(error.message, true);
          }
          mineBusy = '';
          render();
        },
      }, [
        el('option', { value: '', text: '导出 ▾' }),
        el('option', { value: 'pdf', text: 'PDF（投递用）' }),
        el('option', { value: 'docx', text: 'Word（学校系统常用）' }),
        el('option', { value: 'html', text: 'HTML（可再编辑）' }),
        el('option', { value: 'md', text: 'Markdown' }),
      ]),
      el('button', {
        class: 'mini danger',
        text: '删除',
        onclick: async () => {
          try {
            await postJson('/api/resume/mine/delete', { id: item.id });
            mineState = await loadMine();
            if (mineEditing?.id === item.id) mineEditing = null;
            toast('已删除');
          } catch (error) {
            toast(error.message, true);
          }
          render();
        },
      }),
    ]),
  );

  const importInput = el('input', {
    type: 'file',
    accept: '.md,.markdown,.txt,.html,.htm,.docx,.pdf',
    style: 'display:none',
    onchange: async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      mineBusy = 'import';
      render();
      try {
        const data = await fileToBase64(file);
        const parsed = await postJson('/api/resume/import', { name: file.name, data });
        const saved = await postJson('/api/resume/mine', {
          title: parsed.name.replace(/\.[^.]+$/, ''),
          markdown: parsed.markdown,
          source: 'imported',
          importedFrom: parsed.format,
        });
        mineState = await loadMine();
        toast(parsed.notice ? `已导入（${parsed.notice}）` : '已导入');
      } catch (error) {
        toast(error.message, true);
      }
      mineBusy = '';
      render();
    },
  }, []);

  const editor = mineEditing
    ? el('div', { class: 'mine-editor' }, [
        el('label', { class: 'settings-field' }, [
          el('span', { text: '标题' }),
          el('input', {
            class: 'text-input',
            value: mineEditing.title,
            'aria-label': '简历标题',
            oninput: (event) => {
              mineEditing.title = event.target.value;
            },
          }),
        ]),
        el('div', { class: 'toolbar' }, [
          el('label', { class: 'settings-field' }, [
            el('span', { text: '版式' }),
            (() => {
              const rec = recommendLayoutFor(mineEditing.markdown);
              const label = (resumeLayouts?.layouts ?? []).find((item) => item.key === rec.key)?.label ?? rec.key;
              return el('span', { class: 'hint', text: `推荐：${label}（${rec.reason}）` });
            })(),
            el('select', {
              class: 'select',
              'aria-label': '简历版式',
              onchange: (event) => {
                mineEditing.layout = event.target.value;
                minePreview = '';
                render();
              },
            }, (resumeLayouts?.layouts ?? []).map((item) =>
              el('option', { value: item.key, text: item.label, selected: (mineEditing.layout ?? 'apply') === item.key }),
            )),
          ]),
          el('button', {
            class: 'btn',
            text: mineBusy === 'preview' ? '生成中…' : '预览',
            disabled: mineBusy === 'preview',
            onclick: async () => {
              mineBusy = 'preview';
              render();
              try {
                const res = await fetch('/api/resume/export', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ markdown: mineEditing.markdown, format: 'html', layout: mineEditing.layout ?? 'apply', inline: true }),
                });
                if (!res.ok) throw new Error('预览失败');
                minePreview = await res.text();
                minePreviewLayout = mineEditing.layout ?? 'apply';
              } catch (error) {
                toast(error.message, true);
              }
              mineBusy = '';
              render();
            },
          }),
        ]),
        minePreview
          ? el('div', { class: 'mine-preview' }, [
              el('div', {
                class: 'hint-line',
                text: `预览：${(resumeLayouts?.layouts ?? []).find((item) => item.key === minePreviewLayout)?.label ?? ''}`,
              }),
              el('iframe', { class: 'mine-frame', srcdoc: minePreview, title: '简历预览' }),
            ])
          : null,
        el('textarea', {
          class: 'mine-textarea',
          'aria-label': '简历正文（Markdown）',
          value: mineEditing.markdown,
          oninput: (event) => {
            mineEditing.markdown = event.target.value;
          },
        }, []),
        el('div', { class: 'toolbar' }, [
          el('button', {
            class: 'btn primary',
            text: mineBusy === 'save' ? '保存中…' : '保存',
            disabled: mineBusy === 'save',
            onclick: async () => {
              mineBusy = 'save';
              render();
              try {
                await postJson('/api/resume/mine/update', {
                  id: mineEditing.id,
                  title: mineEditing.title,
                  markdown: mineEditing.markdown,
                  layout: mineEditing.layout ?? 'apply',
                });
                mineState = await loadMine();
                toast('已保存');
              } catch (error) {
                toast(error.message, true);
              }
              mineBusy = '';
              render();
            },
          }),
          el('button', {
            class: 'btn ghost',
            text: '关闭',
            onclick: () => {
              mineEditing = null;
              render();
            },
          }),
        ]),
      ])
    : null;

  return el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '我的简历' }),
      el('span', { text: `${state.used} / ${state.limit}` }),
    ]),
    el('p', { class: 'hint', text: '最多 5 份。可以导入 md / html / docx / pdf，在应用里改完再导出 PDF 或 Word。' }),
    rows.length ? el('div', { class: 'mine-list' }, rows) : el('p', { class: 'hint-line', text: '还没有简历。导入一份，或从下面的方向模板里挑一份「存到我的简历」。' }),
    el('div', { class: 'toolbar' }, [
      el('label', { class: `btn${full ? ' is-disabled' : ''}`, title: full ? '最多 5 份，先删一份' : '导入 md / html / docx / pdf' }, [
        mineBusy === 'import' ? '导入中…' : '＋ 导入文件',
        importInput,
      ]),
      el('button', {
        class: 'btn',
        text: '＋ 新建空白',
        disabled: full,
        title: full ? '最多 5 份，先删一份' : '从空白开始写',
        onclick: async () => {
          try {
            const saved = await postJson('/api/resume/mine', {
              title: '未命名简历',
              markdown: '# 姓名\n\n求职意向\n\n## 教育背景\n\n## 项目经历\n\n## 技能',
              source: 'manual',
            });
            mineState = await loadMine();
            mineEditing = { id: saved.resume.id, title: saved.resume.title, markdown: saved.resume.markdown, layout: saved.resume.layout ?? 'apply' };
            toast('已新建');
          } catch (error) {
            toast(error.message, true);
          }
          render();
        },
      }),
      full ? el('span', { class: 'hint', text: '已到上限，删一份才能再加。' }) : null,
    ]),
    editor,
  ]);
}

/** 简历页：方向模板 + JD 导入 + 对比诊断。 */
function renderResume() {
  if (!aiStatus) return el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]);

  const templates = resumeTemplates ?? [];
  const picked = templates.find((item) => item.id === activeTemplateId) ?? templates[0] ?? null;
  const busy = resumeBusy;

  // ── 一、方向简历 ─────────────────────────────────────────
  const templateRows = templates.map((item) =>
    el('div', { class: `tpl-row${picked && item.id === picked.id ? ' is-active' : ''}` }, [
      el('div', { class: 'tpl-name' }, [
        el('b', { text: item.name }),
        item.edited ? el('span', { class: 'pill', text: '手改过' }) : null,
        item.stale ? el('span', { class: 'pill warn', text: '画像已更新' }) : null,
        // 方向相关性：画像里有多少这个词方向的东西。0 就是「这份模板没料」
        item.relevance
          ? el('span', {
              class: `pill ${item.relevance.hits === 0 ? 'bad' : item.relevance.hits >= 3 ? 'ok' : ''}`,
              text: `相关 ${item.relevance.hits}/${item.relevance.total}`,
              title: item.relevance.words?.length ? `命中的词：${item.relevance.words.join('、')}` : '画像里没有这个方向的关键词',
            })
          : null,
      ]),
      el('div', { class: 'tpl-meta', text: `${item.markdown.length} 字　${item.bullets ?? 0} 条证据` }),
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'mini',
        text: '预览',
        onclick: () => {
          activeTemplateId = item.id;
          resumeEditing = false;
          render();
        },
      }),
      el('button', {
        class: 'mini',
        text: '编辑',
        onclick: () => {
          activeTemplateId = item.id;
          resumeEditing = true;
          render();
        },
      }),
      el('button', {
        class: 'mini',
        text: '重新生成',
        title: '按当前画像重排这份简历（会覆盖手改内容）',
        onclick: async () => {
          resumeBusy = 'template';
          render();
          try {
            const payload = await postJson('/api/resume/templates', { id: item.id, force: true });
            resumeTemplates = payload.templates;
            resumeEditing = false;
          } catch (error) {
            toast(error.message, true);
          }
          resumeBusy = '';
          render();
        },
      }),
    ]),
  );

  const previewPane = picked
    ? resumeEditing
      ? el('div', { class: 'tpl-editor' }, [
          el('textarea', {
            class: 'tpl-textarea',
            'aria-label': `${picked.name} 简历内容`,
            value: picked.markdown,
            oninput: (event) => {
              resumeDraft = event.target.value;
            },
          }, []),
          el('div', { class: 'toolbar' }, [
            el('button', {
              class: 'btn primary',
              text: '保存',
              onclick: async () => {
                const markdown = (resumeDraft ?? '').trim();
                if (!markdown) {
                  toast('内容不能为空', true);
                  return;
                }
                try {
                  const payload = await postJson('/api/resume/templates', { id: picked.id, markdown });
                  resumeTemplates = payload.templates;
                  resumeEditing = false;
                  toast('已保存');
                } catch (error) {
                  toast(error.message, true);
                }
                render();
              },
            }),
            el('button', {
              class: 'btn ghost',
              text: '取消',
              onclick: () => {
                resumeEditing = false;
                resumeDraft = null;
                render();
              },
            }),
          ]),
        ])
      : el('div', {}, [
          picked.notice ? el('p', { class: 'phase-line', text: picked.notice }) : null,
          el('pre', { class: 'resume-preview', text: picked.markdown }),
        ])
    : el('p', { class: 'hint-line', text: '还没有模板。点「生成全套」按当前画像生成 6 个方向。' });

  const templatesSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '方向简历' }),
      el('span', { text: templates.length ? `固定 ${templates.length} 份，不按岗位增殖` : '' }),
    ]),
    el('p', { class: 'hint', text: '同一份画像，按方向取舍：后端留下并发/服务端，前端留下界面与工程化。面对具体 JD 不新建简历，只调这一份。' }),
    el('div', { class: 'toolbar' }, [
      el('button', {
        class: 'btn primary',
        text: busy === 'template' ? '生成中…' : templates.length ? '全部重新生成' : '生成全套',
        disabled: Boolean(busy) || !aiStatus.profileReady,
        title: aiStatus.profileReady ? '按当前画像重排（手改过的会保留）' : '还没有画像',
        onclick: async () => {
          resumeBusy = 'template';
          render();
          try {
            const payload = await postJson('/api/resume/templates', {});
            resumeTemplates = payload.templates;
          } catch (error) {
            toast(error.message, true);
          }
          resumeBusy = '';
          render();
        },
      }),
      !aiStatus.profileReady ? el('span', { class: 'hint-line', text: '先补画像：终端里跑 jobdesk profile init' }) : null,
    ]),
    templateRows.length ? el('div', { class: 'tpl-list' }, templateRows) : null,
    previewPane,
  ]);

  // ── 二、导入 JD ─────────────────────────────────────────
  const jdSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '导入岗位 JD' }),
      el('span', { text: jdResult ? `已识别 ${jdResult.jd.length} 字` : '截图或粘贴' }),
    ]),
    el('p', { class: 'hint', text: '从招聘页复制一段文字贴进来，或者直接丢一张截图。识别截图需要支持看图的模型（qwen-vl / gpt-4o）。' }),
    el('textarea', {
      class: 'jd-textarea',
      'aria-label': '粘贴岗位 JD',
      placeholder: '把岗位职责与任职要求整段贴进来…',
      value: jdInput,
      oninput: (event) => {
        jdInput = event.target.value;
      },
    }, []),
    el('div', { class: 'toolbar' }, [
      el('button', {
        class: 'btn primary',
        text: busy === 'import' ? '识别中…' : '识别这段文字',
        disabled: Boolean(busy) || !jdInput.trim(),
        onclick: async () => {
          resumeBusy = 'import';
          render();
          try {
            const payload = await postJson('/api/jd/import', { text: jdInput });
            jdResult = payload;
            if (!payload.extracted && payload.partialError) toast(`没抽取成功，已保留原文：${payload.partialError}`, true);
            else toast(payload.extracted ? '已识别' : '已保存原文（未抽取字段）');
          } catch (error) {
            toast(error.message, true);
          }
          resumeBusy = '';
          render();
        },
      }),
      el('label', { class: 'btn file-btn' }, [
        busy === 'import' ? '识别中…' : '选一张截图',
        el('input', {
          type: 'file',
          accept: 'image/*',
          style: 'display:none',
          onchange: async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            resumeBusy = 'import';
            render();
            try {
              const dataUrl = await fileToDataUrl(file);
              const payload = await postJson('/api/jd/import', { image: dataUrl });
              jdResult = payload;
              toast('已识别截图');
            } catch (error) {
              toast(error.message, true);
            }
            resumeBusy = '';
            render();
          },
        }, []),
      ]),
    ]),
    jdResult
      ? el('div', { class: 'jd-result' }, [
          el('div', { class: 'jd-head' }, [
            jdResult.company ? el('b', { text: jdResult.company }) : null,
            jdResult.title ? el('span', { text: jdResult.title }) : null,
            jdResult.city ? el('span', { class: 'pill', text: jdResult.city }) : null,
          ]),
          (jdResult.hardRequirements ?? []).length
            ? el('div', { class: 'jd-tags' }, jdResult.hardRequirements.map((item) => el('span', { class: 'pill warn', text: item })))
            : null,
          el('pre', { class: 'jd-preview', text: jdResult.jd }),
        ])
      : null,
  ]);

  // ── 三、对比诊断 ─────────────────────────────────────────
  const fitSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '这份简历对这条 JD 差在哪' }),
      el('span', { text: fitResult ? `${fitResult.name} · ${fitResult.model}` : '' }),
    ]),
    el('p', { class: 'hint', text: '比的是「简历 vs JD」：哪些点已经能打、哪些有素材没写出来、哪些会被面试官抓着问。不生成新简历。' }),
    el('div', { class: 'toolbar' }, [
      el('select', {
        class: 'select',
        'aria-label': '用哪份简历诊断',
        onchange: (event) => {
          activeTemplateId = event.target.value;
          render();
        },
      }, templates.map((item) => el('option', { value: item.id, text: item.name, selected: picked && item.id === picked.id }))),
      el('button', {
        class: 'btn primary',
        text: busy === 'fit' ? '诊断中…' : '开始诊断',
        disabled: Boolean(busy) || !picked || !jdResult,
        title: !jdResult ? '先在上面导入一条 JD' : '对照当前简历与这条 JD',
        onclick: async () => {
          resumeBusy = 'fit';
          render();
          try {
            const payload = await postJson('/api/resume/fit', { id: picked.id, jd: jdResult.jd });
            fitResult = payload;
          } catch (error) {
            toast(error.message, true);
          }
          resumeBusy = '';
          render();
        },
      }),
    ]),
    fitResult ? renderFitPanel(fitResult.fit) : null,
  ]);

  const body = [];
  if (!aiStatus.configured) body.push(aiSetupHint());
  else if (!aiStatus.profileReady) {
    body.push(el('p', { class: 'phase-line', text: '还没有画像：终端里跑 jobdesk profile init，生成出来的模板才会带你的经历。' }));
  }
  body.push(renderMineSection(), templatesSection, jdSection, fitSection);

  return el('div', {}, body);
}

/** 「简历 vs JD」诊断面板：适合 / 补强 / 风险 / 改法。 */
function renderFitPanel(fit) {
  if (!fit) return null;
  const tone = fit.verdict === '直接投' ? 'ok' : fit.verdict === '这条别投' ? 'bad' : 'warn';

  const block = (title, items, render) =>
    items.length ? el('div', { class: 'ai-block' }, [el('h4', { text: title }), el('div', { class: 'fit-list' }, items.map(render))]) : null;

  return el('div', { class: `ai-panel ${tone}` }, [
    el('div', { class: 'ai-head' }, [el('span', { class: `pill ${tone}`, text: fit.verdict }), el('b', { text: fit.summary })]),
    block('已经能打的点', fit.fits ?? [], (item) =>
      el('div', { class: 'fit-row ok' }, [
        el('b', { text: item.point }),
        item.where ? el('span', { class: 'fit-where', text: item.where }) : null,
      ]),
    ),
    block('需要补强', fit.gaps ?? [], (item) =>
      el('div', { class: 'fit-row warn' }, [
        el('b', { text: item.point }),
        item.where ? el('span', { class: 'fit-where', text: item.where }) : null,
        item.action ? el('span', { class: 'fit-action', text: `怎么改：${item.action}` }) : null,
      ]),
    ),
    block('风险', fit.risks ?? [], (item) =>
      el('div', { class: 'fit-row bad' }, [
        el('b', { text: item.point }),
        item.why ? el('span', { class: 'fit-action', text: item.why }) : null,
      ]),
    ),
    block('建议改法', fit.actions ?? [], (item) =>
      el('div', { class: 'fit-row' }, [
        item.where ? el('span', { class: 'fit-where', text: item.where }) : null,
        item.before ? el('span', { class: 'fit-was', text: item.before }) : null,
        el('span', { class: 'fit-now', text: item.after }),
      ]),
    ),
  ]);
}

/** 读文件成 data URL（截图识别用）。 */
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读不了这个文件'));
    reader.readAsDataURL(file);
  });
}

/* ------------------------------ 渲染 ------------------------------ */

function renderChrome() {
  const [title, sub] = TITLES[current] ?? TITLES.today;
  titleEl.textContent = title;
  subEl.textContent = sub;

  for (const item of tabsEl.querySelectorAll('.nav-item')) {
    item.classList.toggle('is-active', item.dataset.view === current);
  }

  // 「今天」的角标要把自己记的待办也算上 —— 只算系统推算的三类会漏掉用户主动记的事
  const todoCount = state?.todoDigest ? state.todoDigest.today.length + state.todoDigest.overdue.length : 0;
  const derivedCount = state ? state.today.due.length + state.today.follow.length + state.today.silence.length : 0;
  const openTodoTotal = (state?.todos ?? []).filter((todo) => !todo.doneAt && !todo.droppedAt).length;
  const badges = {
    today: derivedCount + todoCount,
    board: state?.apps.length ?? 0,
    jobs: leadsState ? (leadsState.total ?? leadsState.leads.length) : 0,
    calendar: openTodoTotal,
  };
  for (const node of tabsEl.querySelectorAll('[data-badge]')) {
    const value = badges[node.dataset.badge];
    node.textContent = value ? String(value) : '';
  }

  // 没接模型时，导航上的「设置」亮一个点 —— 否则用户根本找不到入口
  try {
    const badge = document.querySelector('[data-badge="settings"]');
    if (badge) badge.className = aiStatus && !aiStatus.configured ? 'on' : '';
  } catch {
    /* 没有就算了 */
  }

  if (state) {
    // 书脊只有 60px 宽，塞不下「11 条投递 · 27 条事件 / 数据只在本机…」两行字。
    // 这里只留一个能一眼看懂的「本地」标记（悬停给出文件路径），
    // 具体数字挪到日报页底部 —— 数字该和数字待在一起。
    footEl.replaceChildren(
      el('span', {
        class: 'local-mark',
        text: '本地',
        title: `数据只在本机：data/events.jsonl（${state.apps.length} 条投递，${state.events} 条事件）`,
        'aria-label': `数据只在本机，共 ${state.apps.length} 条投递、${state.events} 条事件`,
      }),
    );
  }
}

/**
 * 远程数据加载失败时给的「可恢复」错误界面。
 *
 * 为什么不能只打印一句话：服务是本地进程，重启（改代码、重新打包、换端口）之后
 * 已经打开的页面就废了 —— 而用户看到的只有「读不到简报」，不会想到是服务重启了。
 * 所以这里给两件事：能看懂的诊断 + 一个真能点的重试。
 */
function renderLoadError({ what, error, onRetry }) {
  const likelyDown = /failed to fetch|networkerror|load failed|err_connection/i.test(String(error?.message ?? ''));
  return el('div', { class: 'empty load-error' }, [
    el('div', { class: 'load-error-title', text: `读不到${what}` }),
    el('div', { class: 'load-error-detail', text: error?.message ? String(error.message) : '未知错误' }),
    likelyDown
      ? el('p', { class: 'hint-line', text: '看起来服务没在跑（或刚重启过）。双击桌面的「求职工作台」重新拉起，然后点重试。' })
      : null,
    el('div', { style: 'margin-top:10px' }, [
      el('button', {
        class: 'btn primary',
        text: '重试',
        onclick: onRetry,
      }),
    ]),
  ]);
}

async function render() {
  if (!state) return;
  if (current === 'jobs' && !leadsState) {
    appEl.replaceChildren(el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]));
    try {
      leadsState = await api('/api/leads');
    } catch (error) {
      appEl.replaceChildren(renderLoadError({
        what: '岗位池',
        error,
        onRetry: () => {
          leadsState = null;
          render();
        },
      }));
      return;
    }
  }
  if (current === 'daily' && !dailyState) {
    appEl.replaceChildren(el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]));
    try {
      [dailyState, healthState] = await Promise.all([api('/api/digest'), api('/api/health').catch(() => null)]);
    } catch (error) {
      appEl.replaceChildren(renderLoadError({
        what: '简报',
        error,
        onRetry: () => {
          // 清掉缓存才会重新请求；不清的话 render 会以为已经拿到数据
          dailyState = null;
          healthState = null;
          render();
        },
      }));
      return;
    }
  }

  if (current === 'resume' && (!aiStatus || !resumeTemplates)) {
    appEl.replaceChildren(el('div', { class: 'skeleton' }, [el('i'), el('i'), el('i')]));
    if (!aiStatus) await loadAiStatus();
    if (!resumeLayouts) {
      try {
        resumeLayouts = await api('/api/resume/layouts');
      } catch {
        resumeLayouts = { layouts: [] };
      }
    }
    if (!mineState) {
      try {
        mineState = await loadMine();
      } catch (error) {
        mineState = { limit: 5, used: 0, resumes: [] };
        toast('读不到我的简历：' + error.message, true);
      }
    }
    if (!resumeTemplates) {
      try {
        const payload = await api('/api/resume/templates');
        resumeTemplates = payload.templates ?? [];
        activeTemplateId = resumeTemplates[0]?.id ?? null;
      } catch (error) {
        resumeTemplates = [];
        toast(`读不到简历模板：${error.message}`, true);
      }
    }
  }

  // 用 switch 而不是嵌套三元：视图一多，嵌套三元会很快看不懂
  let view;
  switch (current) {
    case 'board':
      view = renderBoard();
      break;
    case 'calendar':
      view = renderCalendar();
      break;
    case 'jobs':
      view = renderJobs();
      break;
    case 'daily':
      view = renderDaily();
      break;
    case 'resume':
      view = renderResume();
      break;
    case 'settings':
      view = renderSettings();
      break;
    case 'funnel':
      view = renderFunnel();
      break;
    default:
      view = renderToday();
  }

  // 整页重绘会把滚动位置和焦点都清零。
  // 滚动位置跳回顶部、以及「输一位数字就失焦」都是这么来的 ——
  // 输入框被 replaceChildren 换成了新节点，键盘输入自然断掉。
  const scrollTop = window.scrollY ?? 0;
  const active = document.activeElement;
  const focusKey = active && active.dataset ? active.dataset.focusKey : null;
  const caret = typeof active?.selectionStart === 'number' ? active.selectionStart : null;

  appEl.replaceChildren(view);
  renderChrome();

  if (focusKey) {
    const next = appEl.querySelector?.(`[data-focus-key="${focusKey}"]`) ?? null;
    if (next) {
      next.focus?.();
      if (caret !== null && typeof next.setSelectionRange === 'function') {
        try {
          next.setSelectionRange(caret, caret);
        } catch {
          /* 不是文本输入就不设光标 */
        }
      }
    }
  }
  window.scrollTo?.(0, scrollTop);
}

/* ------------------------------ 动作 ------------------------------ */

async function move(id, to) {
  try {
    state = await postJson('/api/events', { type: 'transition', appId: id, to });
    render();
    toast(`已更新为「${LABEL()[to] ?? to}」`);
  } catch (error) {
    toast(error.message, true);
  }
}

/**
 * 视图与地址栏同步。
 *
 * 为什么要有：视图只存在内存里的话，按 Ctrl+R 就会掉回「今天」——
 * 用户正在看岗位池，刷新一下回到首页，等于每次刷新都在丢上下文。
 *
 * 做法是最朴素的那种：`#/jobs` 这样的 hash 就是当前视图。
 * 顺带得到两个好处：地址可以存书签，浏览器前进/后退也能用。
 */
const VIEW_KEYS = ['today', 'board', 'calendar', 'jobs', 'resume', 'funnel', 'daily', 'settings'];

/** 从地址里读出视图；不认识就返回 null（交给默认值）。 */
function viewFromHash() {
  let raw = '';
  try {
    raw = String(globalThis.location?.hash ?? '');
  } catch {
    return null;
  }
  const key = raw.replace(/^#\/?/, '').trim();
  return VIEW_KEYS.includes(key) ? key : null;
}

/** 把当前视图写回地址栏。replace=true 用于初始化，不制造历史记录。 */
function syncHash(view, { replace = false } = {}) {
  const next = `#/${view}`;
  try {
    if (globalThis.location?.hash === next) return;
    if (typeof globalThis.history?.pushState !== 'function') {
      // 没有 history（测试环境）：退化成直接改 hash
      if (globalThis.location) globalThis.location.hash = next;
      return;
    }
    if (replace) globalThis.history.replaceState(null, '', next);
    else globalThis.history.pushState(null, '', next);
  } catch {
    /* 地址栏被限制时不该影响使用 */
  }
}

function switchView(view) {
  if (!VIEW_KEYS.includes(view)) return;
  current = view;
  syncHash(view);
  render();
}

tabsEl.addEventListener('click', (event) => {
  const item = event.target.closest('[data-view]');
  if (item) switchView(item.dataset.view);
});

// 浏览器前进/后退（或手动改 hash）时，视图跟着走
try {
  globalThis.addEventListener?.('hashchange', () => {
    const next = viewFromHash();
    if (next && next !== current) {
      current = next;
      render();
    }
  });
} catch {
  /* 没有 window 事件就跳过 */
}

document.getElementById('open-add').addEventListener('click', () => {
  form.reset();
  dialog.showModal();
  setTimeout(() => form.querySelector('[name=company]')?.focus(), 30);
});

document.getElementById('add-cancel').addEventListener('click', () => dialog.close());
document.getElementById('todo-cancel').addEventListener('click', () => todoDialog.close());
document.getElementById('detail-close').addEventListener('click', () => detailDialog.close());
document.getElementById('lead-close').addEventListener('click', () => leadDialog.close());
document.getElementById('detail-note-add').addEventListener('click', async () => {
  const input = document.getElementById('detail-note-input');
  const text = String(input.value ?? '').trim();
  if (!text || !detailAppId) return;
  try {
    state = await postJson('/api/events', { type: 'note', appId: detailAppId, data: { text } });
    render();
    const app = (state.apps ?? []).find((item) => item.id === detailAppId);
    if (app) detailBody.replaceChildren(renderAppDetail(app));
    input.value = '';
    toast('备注已记下');
  } catch (error) {
    toast(error.message, true);
  }
});
document.getElementById('todo-submit').addEventListener('click', async () => {
  if (!todoForm.reportValidity()) return;
  const data = Object.fromEntries(new FormData(todoForm).entries());
  try {
    state = await postJson('/api/events', {
      type: 'todo',
      todoId: `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      data,
    });
    todoDialog.close();
    calendarSelected = data.date;
    render();
    toast(`已记下：${data.title}`);
  } catch (error) {
    toast(error.message, true);
  }
});

document.getElementById('add-submit').addEventListener('click', async () => {
  if (!form.reportValidity()) return;
  const data = Object.fromEntries(new FormData(form).entries());
  // 复选框没勾时 FormData 里没有这个键，勾了是 '1' —— 转成后端认识的布尔
  const applied = data.applied === '1';
  delete data.applied;
  try {
    await postJson('/api/events', {
      type: 'capture',
      appId: `a_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      applied,
      data,
    });
    state = await api('/api/state');
    dialog.close();
    form.reset();
    render();
    toast(applied ? `已记为投递：${data.company}` : `已记入收件箱：${data.company}`);
  } catch (error) {
    toast(error.message, true);
  }
});

document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (!dialog.open) document.getElementById('open-add').click();
  }
  if (event.key === 'Escape' && dialog.open) dialog.close();
});

/* ------------------------------ 启动 ------------------------------ */

/**
 * 注册 service worker：让页面能被「安装」成独立应用，并在服务短暂停摆时还能打开。
 * 失败不影响使用（比如用 file:// 打开），所以只警告不抛。
 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {
    /* 装不上就算了，网页本身照常用 */
  });
}

/* ------------------------------ 连接看护 ------------------------------ */

/**
 * 连接状态看护。
 *
 * 为什么需要：这是本机服务，改代码 / 重新打包 / 换端口都会让它重启。
 * 已经打开的页面在那一刻就断开了 —— 用户看到的可能只是「读不到简报」，
 * 或者一个看起来正常、其实数据不会刷新的界面。不自动恢复的话，只能靠人想起来刷新。
 *
 * 策略：
 * · 连着的时候 30 秒探一次（几乎无成本），断了以后 3 秒探一次
 * · 从「断」恢复到「通」的那一刻，把所有缓存数据清掉重拉、重新渲染
 * · 页面在后台（切走标签）就暂停，别浪费电
 */
const PING_OK_INTERVAL = 30000;
const PING_DOWN_INTERVAL = 3000;
let connected = true;
let pingTimer = null;
let pingInFlight = false;

/** 顶部那条「连接断开」提示；不需要时不占位。 */
function ensureConnBanner() {
  let banner = document.getElementById('conn-banner');
  if (!banner) {
    banner = el('div', { class: 'conn-banner', id: 'conn-banner' });
    document.body.append(banner);
  }
  return banner;
}

function setConnected(next) {
  // 没有 DOM 就没有横幅可管（Node 测试里清理之后定时器可能还在跑一拍）
  if (typeof document === 'undefined' || !document.body) return;
  const banner = ensureConnBanner();
  if (next === connected) {
    banner.hidden = true;
    banner.textContent = '';
    return;
  }

  connected = next;
  if (next) {
    banner.hidden = true;
    banner.textContent = '';
    toast('已重新连接本地服务');
  } else {
    banner.hidden = false;
    banner.textContent = '与本地服务的连接断开了（服务可能刚重启），正在自动重连…';
  }
}

/** 探一次服务是否活着。用 /api/ping：不读任何数据文件。 */
async function pingOnce() {
  if (typeof document === 'undefined' || !document.body) return;
  if (pingInFlight) return;
  pingInFlight = true;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch('/api/ping', { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    const ok = res.ok;
    const wasDown = !connected;
    setConnected(ok);

    // 刚刚恢复：把可能过期的数据全部丢掉重拉
    if (ok && wasDown) {
      leadsState = null;
      dailyState = null;
      healthState = null;
      try {
        state = await api('/api/state');
        for (const item of state.directions ?? []) directionLabels.set(item.key, item.label);
      } catch {
        /* 还是不行就等下一轮 */
        return;
      }
      render();
    }
  } catch {
    setConnected(false);
  } finally {
    pingInFlight = false;
    schedulePing();
  }
}

function schedulePing() {
  if (typeof document === 'undefined') return;
  if (pingTimer) clearTimeout(pingTimer);
  if (document.hidden) return; // 切到后台就停，回来时再接着探
  pingTimer = setTimeout(pingOnce, connected ? PING_OK_INTERVAL : PING_DOWN_INTERVAL);
  // 浏览器里 setTimeout 返回数字（没有 unref）；Node 里返回 Timeout。
  // 测试跑在 Node 下，不 unref 的话这个定时器会让进程一直不退出。
  pingTimer?.unref?.();
}

/**
 * 启动看护。除了定时探活，还在页面重新可见、网络恢复时立刻探一次 ——
 * 这几种时机用户最可能正盯着界面等它恢复。
 */
function startConnectionWatch() {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pingOnce();
  });
  globalThis.addEventListener?.('online', () => pingOnce());
  schedulePing();
}

async function boot() {
  // 刷新后回到原来那一页：地址栏里是什么就渲染什么
  current = viewFromHash() ?? current;
  syncHash(current, { replace: true });

  try {
    state = await api('/api/state');
    for (const item of state.directions ?? []) directionLabels.set(item.key, item.label);
    leadsState = await api('/api/leads').catch(() => null);
    // AI 状态：拿不到就当没配置（页面会显示引导，而不是报错）
    await loadAiStatus();
    // 画像里的毕业年份决定「默认隐藏哪些届别的岗」；阶段由服务端算好
    const profile = await api('/api/profile').catch(() => null);
    const year = Number(profile?.constraints?.graduationYear);
    myCohort = Number.isFinite(year) && year > 2000 ? year : null;
    phase = profile?.phase ?? null;
    nextWindowInfo = profile?.nextWindow ?? null;
  } catch (error) {
    appEl.replaceChildren(el('div', { class: 'empty', text: `读不到数据：${error.message}` }));
    return;
  }
  render();
}

registerServiceWorker();
boot();
startConnectionWatch();