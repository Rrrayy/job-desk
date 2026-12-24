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
let opened_lead_key=''; // 防止较慢的岗位详情响应覆盖刚打开的另一条。
const form = document.getElementById('add-form');
const titleEl = document.getElementById('page-title');
const subEl = document.getElementById('page-sub');
const footEl = document.getElementById('rail-foot');

const TITLES = {
  today: ['今天', '只显示该动手的事'],
  board: ['岗位与投递', '岗位池与投递记录统一处理'],
  calendar: ['日历', '自己记的事和面试排期，都在这一页'],
  jobs: ['岗位与投递', '岗位池与投递记录统一处理'],
  funnel: ['数据分析', '转化率与口径是否自洽'],
  interviews: ['面试与学习', '面经、题库与复习安排'],
  daily: ['今日简报', '这一轮抓到了什么、今天该做什么'],
  resume: ['简历工作室', '编辑简历、预览排版和导出投递版本'],
  settings: ['设置', '接上你自己的模型；数据放在哪'],
};

let current = 'today';
let displayed_view=''; // 只在完成页面切换时播放入场，筛选与保存沿用当前视图。
let state = null;
let interviewSummary = null;
let leadsState = null;
let scanBusy=false; // 重新渲染筛选区时继续保持抓取锁。
let scanDetailsOpen=null; // 有异常时自动展开，用户也可手动切换。
let dailyState = null;
let healthState = null;
let goneState = null;
let query = '';
let jobFilter = 'all';
let only_with_jd=false; // 优先筛选已有正文、可直接匹配的岗位。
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
  const [nextState, nextLeads, nextDaily, nextHealth, nextInterviewSummary, nextMine] = await Promise.all([
    api('/api/state'),
    api('/api/leads').catch(() => null),
    api('/api/digest').catch(() => null),
    api('/api/health').catch(() => null),
    api('/api/interviews/summary').catch(() => null),
    api('/api/resume/mine').catch(() => null),
  ]);
  state = nextState;
  leadsState = nextLeads;
  dailyState = nextDaily;
  healthState = nextHealth;
  interviewSummary = nextInterviewSummary;
  if(nextMine) mineState=nextMine; // 首页可判断已有简历是否尚未绑定到投递。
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
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`),{status:res.status}); // 区分档案缺失、冲突和服务故障。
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

function followActions(app) {
	const next = EDGES(app.status);
	const progress = next.find((status) => !['offer', 'rejected', 'withdrawn', 'archived'].includes(status));
	return [progress, next.includes('rejected') ? 'rejected' : null].filter(Boolean);
}

/** 抓岗位时的忙碌态（只在引导里用）。 */
/**
 * 首次使用引导。
 *
 * 为什么要有：解压完打开网页，看到的是一个空表格和一句「没有要跟进的投递」——
 * 陌生人不知道第一步该干什么，也不知道画像和岗位池是两件事。
 *
 * 用户已有投递、岗位、简历或档案时，首页继续显示日常工作。
 */
function shouldOnboard() {
  if (!state) return false;
	const events=Array.isArray(state.events)?state.events.length:Number(state.events??0); // 兼容正式计数和早期数据。
	return events===0&&!state.apps?.length&&!state.todos?.length&&!leadsState?.total&&!leadsState?.leads?.length&&!aiStatus?.profileReady&&!['resumes','archived','trash'].some((shelf)=>mineState?.[shelf]?.length)&&!mineState?.used; // 已归档的用户也无需再走引导。
}

function renderOnboarding(){
	return el('section',{class:'onboard'},[
		el('h2',{text:'第一次用 Job Desk？'}), // 空首页直接给出可操作的入口。
		el('p',{class:'hint',text:'简历保存在本机。可以导入 Word、PDF 及文本简历，也可以选岗位模板。'}), // 说明文件和模板两种起点。
		el('div',{class:'toolbar onboard-actions'},[
			resumeImportControl('导入已有简历',{home:true}), // 在首页直接打开系统文件选择。
			el('button',{class:'btn',text:'用模板创建',onclick:()=>{template_job=null;suggested_resume_role=null;template_group='';template_query='';resume_tab='templates';switchView('resume');}}), // 打开通用岗位模板库。
			el('button',{class:'btn',text:'浏览岗位',onclick:()=>switchView('jobs')}), // 允许先找岗位。
		]),
	]);
}

function renderToday() {
  const { follow, silence } = state.today;
  const due = state.today.due.filter((application) => !state.todos?.some((todo) => todo.interviewSessionId && !todo.doneAt && !todo.droppedAt && todo.appId === application.id && todo.date === application.due));
  const mine = state.todoDigest ?? { today: [], overdue: [], upcoming: [] };
  const own_actions = [...mine.overdue, ...mine.today];
  const review_total = Number(interviewSummary?.reviewDue) || 0;
  const resume_action_apps=missing_resume_snapshot_apps(); // 只在已有可绑定简历时提醒，不制造无法处理的提示。
  const resume_action_total=Math.min(3,resume_action_apps.length); // 首页给出三条重点核对，更多资料由岗位档案管理。
  const action_total = own_actions.length + due.length + review_total + resume_action_total;
  const concern_total = follow.length + silence.length;
  const wrap = el('div', { class: 'today-view' });

  if (shouldOnboard()) wrap.append(renderOnboarding());

  const date_label = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
  const immediate_interview=mine.today.find((todo)=>todo.interviewSessionId); // 今天的面试安排优先进入准备。
  const immediate_todo=mine.overdue[0]??mine.today.find((todo)=>!todo.interviewSessionId); // 未完成与个人待办优先展示。
  const primary_action=immediate_interview?{label:'准备今天的面试',run:()=>todayOpenItem(immediate_interview)}:immediate_todo?{label:mine.overdue.length?'处理逾期待办':'打开今天待办',run:()=>todayOpenItem(immediate_todo)}:due[0]?{label:'查看笔试或截止安排',run:()=>openAppDetail(due[0].id)}:review_total?{label:'开始今日复习',run:()=>window.location.assign('/interviews?tab=review')}:resume_action_apps[0]?{label:'核对投递简历',run:()=>openAppDetail(resume_action_apps[0].id)}:{label:'查看岗位看板',run:()=>switchView('board')};

  wrap.append(el('section', { class: 'today-hero', 'aria-labelledby': 'today-hero-title' }, [
    el('div', { class: 'today-hero-main' }, [
      el('p', { class: 'today-date', text: date_label }),
      el('h2', { id: 'today-hero-title', text: immediate_interview?`先准备 ${immediate_interview.title}`:immediate_todo?immediate_todo.title:due[0]?`${due[0].company} · ${due[0].title} 有截止安排`:review_total?`今天有 ${review_total} 道题需要复习`:action_total?`还有 ${action_total} 件事值得处理`:concern_total?'今天没有硬截止，适合跟进一家公司':'今天没有必须处理的事' }),
      el('p', { class: 'today-hero-copy', text: action_total ? (concern_total ? `${concern_total} 家公司需要关注。先完成最靠近时间点的事项，再决定下一步。` : '今天的安排、复习和材料核对都在下面，可以按优先级逐项处理。') : (concern_total ? `当前有 ${concern_total} 家公司等待跟进。` : '今天没有到期事项，可以休息或提前准备下一场。') }),
      el('div', { class: 'today-hero-actions' }, [
        el('button', { class: 'btn primary', text: primary_action.label, onclick: primary_action.run }),
        el('button', { class: 'btn hero-secondary', text: '记一件事', onclick: () => openTodoDialog(todayISO()) }),
      ]),
    ]),
    el('div', { class: 'today-hero-side today-focus-mark', 'aria-hidden':'true' }, [el('span',{class:'today-focus-rule'}),el('span',{class:'today-focus-note',text:action_total?'从眼前最重要的一步开始':'留一点空间给自己'})]),
  ]));

  const upcoming_interviews = mine.upcoming.filter((todo) => todo.interviewSessionId);
  const upcoming_todos = mine.upcoming.filter((todo) => !todo.interviewSessionId);
  if (action_total) {
    const rows = el('div', { class: 'list today-action-list' });
    for (const todo of mine.overdue) rows.append(todoRow(todo, `逾期 · ${todo.date.slice(5)}`, 'bad'));
    for (const todo of mine.today) rows.append(todoRow(todo, todo.time ? `今天 · ${todo.time}` : '今天', 'warn'));
    for (const app of due) rows.append(todayDeadlineRow(app));
    if (review_total) rows.append(todayReviewRow(review_total));
    for (const app of resume_action_apps.slice(0,resume_action_total)) rows.append(todayResumeMaterialRow(app));
    wrap.append(el('section', { class: 'section today-actions', 'aria-labelledby': 'today-actions-title' }, [
      el('h2', { class: 'section-head', id: 'today-actions-title' }, [el('i', { class: 'dot warn' }), '今天要处理', el('span', { class: 'n', text: String(action_total) })]),
      rows,
    ]));
  }

  if (concern_total) {
    const rows = el('div', { class: 'list' });
    for (const app of follow) rows.append(todayConcernRow(app, '该跟进', `${app.quiet} 天没有进展`));
    for (const app of silence) rows.append(todayConcernRow(app, '投递后暂无进展', `已等待 ${app.quiet} 天`));
    wrap.append(el('section', { class: 'section today-concerns', 'aria-labelledby': 'today-concerns-title' }, [
      el('h2', { class: 'section-head', id: 'today-concerns-title' }, [el('i', { class: 'dot bad' }), '需要关注', el('span', { class: 'n', text: String(concern_total) })]),
      rows,
    ]));
  }

  // 空状态要和近期安排、公司关注分开判断。
  if (!action_total && !concern_total && !upcoming_todos.length && !upcoming_interviews.length) {
    wrap.append(renderTodayEmpty());
    const recent=renderRecentApplications();
    if(recent) wrap.append(recent);
    wrap.append(renderTodayJobSuggestions());
    return wrap;
  }

  if (upcoming_interviews.length || upcoming_todos.length) {
    const rows = el('div', { class: 'list' });
    const upcoming = [...upcoming_todos, ...upcoming_interviews].sort((left, right) => `${left.date} ${left.time || '99:99'}`.localeCompare(`${right.date} ${right.time || '99:99'}`));
    for (const todo of upcoming.slice(0, 6)) rows.append(todayUpcomingRow(todo));
    wrap.append(el('section', { class: 'section today-upcoming', 'aria-labelledby': 'today-upcoming-title' }, [
      el('h2', { class: 'section-head', id: 'today-upcoming-title' }, [el('i', { class: 'dot info' }), '接下来 7 天', el('span', { class: 'n', text: String(upcoming.length) })]),
      rows,
      upcoming.length>6?el('div',{class:'today-more-items'},[
	      el('span',{text:`还有 ${upcoming.length-6} 项安排`} ),
	      el('button',{class:'mini',text:'打开日历',onclick:()=>switchView('calendar')}),
      ]):null,
    ]));
  }

  if (action_total || concern_total) wrap.append(renderWeekProgress());
  const recent=renderRecentApplications();
  if(recent) wrap.append(recent);
  wrap.append(renderTodayJobSuggestions());
  return wrap;
}

function missing_resume_snapshot_apps(){ // 以本机已有简历为前提识别尚未冻结投递版本的岗位。
	if(!mineState?.resumes?.some((resume)=>resume.chars>0&&!resume.sampleDraft)) return []; // 没有正式简历时不提示无法完成的绑定动作。
	const eligible=new Set(['applied','screening','ai_interview','interview_1','interview_2','interview_3','hr_interview']); // 只关注已投出且仍在流程中的岗位。
	return (state.apps??[]).filter((app)=>eligible.has(app.status)&&!(app.resumeSnapshots?.length)).sort((left,right)=>(right.appliedAt??'').localeCompare(left.appliedAt??'')).slice(0,8); // 最近投递优先，避免首页被历史积压占满。
}

function todayResumeMaterialRow(app){ // 直接打开岗位档案绑定实际投递简历。
	return el('div',{class:'row today-action-row'},[
		el('div',{class:'who'},[el('b',{text:`${app.company} · ${app.title}`}),el('span',{text:'已投递，尚未保存实际投递简历快照'})]),
		el('span',{class:'pill warn',text:'材料待核对'}),
		el('button',{class:'mini',text:'绑定投递简历',onclick:()=>openAppDetail(app.id)}),
	]);
}

function todayDeadlineRow(app) {
	const overdue=app.daysLeft<0; // 截止日过后需要立即确认处理结果。
	return el('div',{class:'row today-action-row'},[
		el('div',{class:'who'},[
			el('b',{text:app.company+' · '+app.title}),
			el('span',{text:app.due?'截止 '+app.due:'安排日期待确认'}),
		]),
		el('span',{class:`pill ${overdue?'bad':'warn'}`,text:overdue?`已过 ${-app.daysLeft} 天`:app.daysLeft===0?'今天截止':`还剩 ${app.daysLeft} 天`}),
		el('button',{class:'mini',text:'查看安排',onclick:()=>openAppDetail(app.id)}),
	]);
}

function todayReviewRow(count) {
	return el('div',{class:'row today-action-row'},[
		el('div',{class:'who'},[
			el('b',{text:`复习 ${count} 道到期题`}),
			el('span',{text:'完成后会按自评安排下次复习'}),
		]),
		el('button',{class:'mini',text:'开始复习',onclick:()=>window.location.assign('/interviews?tab=review')}),
	]);
}

function todayOpenItem(todo) {
	if(todo.interviewSessionId){openInterviewSession(todo.interviewSessionId);return;} // 关联面试直达面试准备。
	const app=(state.apps??[]).find((item)=>item.id===todo.appId); // 普通待办按投递编号查公司资料。
	if(app){openAppDetail(app.id);return;} // 已关联岗位直接进入档案。
	const date=new Date(`${todo.date}T12:00:00`); // 使用本地日期构造避免时区偏差。
	calendarSelected=todo.date;calendarCursor={year:date.getFullYear(),month:date.getMonth()+1};switchView('calendar'); // 独立待办打开日历对应月份。
}

function todayConcernRow(app,title,detail) {
	return el('div',{class:'row today-action-row'},[
		el('div',{class:'who'},[
			el('b',{text:app.company+' · '+app.title}),
			el('span',{text:`${title} · ${detail}`}),
		]),
		el('button',{class:'mini',text:'打开岗位档案',onclick:()=>openAppDetail(app.id)}),
	]);
}

function todayUpcomingRow(todo) {
	const app=(state.apps??[]).find((item)=>item.id===todo.appId); // 关联信息与日历共用投递 ID。
	const interview=Boolean(todo.interviewSessionId); // 面试事项直接进入对应准备内容。
	const when=`${todo.date.slice(5)}${todo.time?' · '+todo.time:''}`; // 显示近期安排的本地日期时间。
	return el('div',{class:'row today-action-row'},[
		el('div',{class:'who'},[
			el('b',{text:todo.title}),
			el('span',{text:metaLine([when,app?`${app.company}｜${app.title}`:'',todo.note])}),
		]),
		el('button',{class:'mini',text:interview?'打开面试准备':app?'查看关联投递':'打开日历',onclick:()=>openUpcomingItem(todo,app)}),
	]);
}

function openUpcomingItem(todo,app) {
	if(todo.interviewSessionId){openInterviewSession(todo.interviewSessionId);return;} // 面试资料直达对应准备页。
	if(app){openAppDetail(app.id);return;} // 关联投递直达岗位档案。
	const date=new Date(`${todo.date}T12:00:00`); // 用本地中午避免跨日。
	calendarSelected=todo.date;calendarCursor={year:date.getFullYear(),month:date.getMonth()+1};switchView('calendar'); // 未关联事项定位到日历。
}

function renderWeekProgress() {
	const now=new Date(); // 周统计按本机当前时间计算。
	const start=new Date(now.getFullYear(),now.getMonth(),now.getDate()); // 从今天零点开始回溯。
	start.setDate(start.getDate()-((start.getDay()+6)%7)); // 周一作为本周起点。
	const events=Object.values(state.history??{}).flat().filter((event)=>{ // 只读取服务端返回的已保存事件。
		const time=Date.parse(event.at);return Number.isFinite(time)&&time>=start.getTime()&&time<=now.getTime(); // 排除无效与未来时间。
	});
	const interview_stages=new Set(['screening','ai_interview','interview_1','interview_2','interview_3','hr_interview']); // 仅统计招聘流程里的面试环节。
	const totals=[
		['沟通',events.filter((event)=>event.type==='capture'&&event.contacted).length],
		['投递',events.filter((event)=>['transition','stageCorrection'].includes(event.type)&&event.to==='applied').length],
		['面试进展',events.filter((event)=>['transition','stageCorrection'].includes(event.type)&&interview_stages.has(event.to)).length],
		['Offer',events.filter((event)=>['transition','stageCorrection'].includes(event.type)&&event.to==='offer').length],
	];
	return el('section',{class:'section today-week', 'aria-labelledby':'today-week-title'},[
		el('h2',{class:'section-head',id:'today-week-title',text:'本周记录'}),
		el('div',{class:'today-week-grid'},totals.map(([label,count])=>el('div',{class:'today-week-item'},[
			el('b',{text:String(count)}),el('span',{text:label}),
		]))),
	]);
}

function renderTodayJobSuggestions(){
	const max_age=7*86400000; // 超过七天的来源快照留在岗位池供人工核对。
	const age=Date.now()-Date.parse(leadsState?.generatedAt); // 使用岗位池快照时间。
	const complete_sources=new Set((leadsState?.sources??[]).filter((source)=>source.ok===true&&!source.partial).map((source)=>source.id)); // 排除可能保留旧记录的来源。
	for(const source of leadsState?.scan?.sources??[]){
		if(source.ok!==true||source.partial) complete_sources.delete(source.id); // 来源最近失败时暂停推荐。
	}
	const candidates=age>=0&&age<max_age?(leadsState.leads??[]).filter((lead)=>{
		if(!lead.key||lead.sourceId==='demo'||!complete_sources.has(lead.sourceId)) return false; // 仅使用有来源依据的岗位。
		if(!lead.hasJd||!/^https?:\/\//i.test(lead.url??'')||leadApplication(lead)) return false; // 保留可核对且未记录的机会。
		if(lead.kind==='campus'&&(!myCohort||lead.cohort!==myCohort)) return false; // 校招需要明确届别。
		return ['intern','campus'].includes(lead.kind)&&channelAdvice(lead).verdict==='now'; // 复用岗位池的投递时机判断。
	}).slice(0,3):[]; // 按岗位池已有排序展示前三条。
	return el('section',{class:'section','aria-labelledby':'today-job-title'},[
		el('h2',{class:'section-head',id:'today-job-title',text:'岗位建议'}),
		candidates.length?el('ul',{class:'recent-applications'},candidates.map((lead)=>el('li',{},[
			el('button',{class:'recent-application',type:'button',onclick:()=>openLeadDetail(lead.key)},[
				el('span',{class:'recent-application-name'},[el('b',{text:lead.company}),el('span',{text:metaLine([lead.title,lead.city])})]),
				el('span',{class:'pill',text:lead.kind==='campus'?'届别符合':'实习'}),
				el('span',{class:'pill',text:'有职位描述'}),
			]),
		]))):el('p',{class:'hint-line',text:leadsState?'暂无近期核对过、符合条件的岗位。':'暂时读不到岗位池。'}),
		el('button',{class:'btn ghost',type:'button',text:'浏览岗位池',onclick:()=>switchView('jobs')}),
	]);
}

function renderRecentApplications() {
	const recent=(state.apps??[]) // 每条投递最多显示一次。
		.map((app)=>({app,time:Date.parse(app.lastEventAt)})) // 最近记录时间包含阶段操作和其他跟进记录。
		.filter(({time})=>Number.isFinite(time)) // 跳过缺少有效时间的历史记录。
		.sort((left,right)=>right.time-left.time) // 最新记录排在前面。
		.slice(0,5); // 完整列表由看板管理。
	if(!recent.length) return null; // 首次使用沿用现有的创建入口。
	const format=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}); // 按设备时区显示时间。
	return el('section',{class:'section', 'aria-labelledby':'recent-applications-title'},[ // 提供可定位的首页分区。
		el('h2',{class:'section-head',id:'recent-applications-title',text:'最近投递动态'}), // 使用真实记录建立快览。
		el('ul',{class:'recent-applications'},recent.map(({app,time})=>el('li',{},[ // 保留列表语义。
			el('button',{class:'recent-application',type:'button',onclick:()=>openAppDetail(app.id)},[ // 复用原投递详情。
				el('span',{class:'recent-application-name'},[el('b',{text:app.company}),el('span',{text:app.title})]), // 显示公司与岗位。
				el('span',{class:'pill',text:LABEL()[app.status]??app.status}), // 使用看板的阶段名称。
				el('time',{datetime:new Date(time).toISOString(),text:format.format(time)}), // 显示最近记录时间。
			]),
		]))),
	]);
}

/** 「今天」页两边都空时的空状态：把「还差几天会冒出来」也算给用户看。 */
function renderTodayEmpty() {
  const silenceDays = state.settings?.silenceDays ?? 7;
  const waiting = (state.apps ?? [])
    .filter((app) => app.status === 'applied')
    .map((app) => {
      const quiet = daysSince(app.lastEventAt || app.appliedAt);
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
  const app=(state.apps??[]).find((item)=>item.id===todo.appId); // 关联待办显示所属投递。
  return el('div', { class: 'row' }, [
    el('div', { class: 'who' }, [
      el('b', { text: todo.title }),
      el('span', { text: metaLine([whenText,app?`${app.company} · ${app.title}`:'',todo.note]) }),
    ]),
    el('div', { class: 'spacer' }),
    todo.interviewSessionId ? el('button', { class: 'mini', text: '查看面试', onclick: () => openInterviewSession(todo.interviewSessionId) }) : null,
    !todo.interviewSessionId ? el('button', { class: 'mini', text: app?'查看投递':'打开日历', onclick: () => todayOpenItem(todo) }) : null,
    todo.interviewSessionId ? null : el('button', { class: 'mini', text: '完成', onclick: () => todoDone(todo.id) }),
  ]);
}

function openInterviewSession(sessionId) {
  window.location.assign(`/interviews?session=${encodeURIComponent(sessionId)}`);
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
          const clickable = Boolean(item.appId || item.interviewSessionId);
          return el('div', {
            class: `row${clickable ? ' clickable' : ''}`,
            title: clickable ? '点击查看详情' : undefined,
            onclick: clickable
              ? (event) => {
                  // 行内按钮不能连带打开详情
                  if (event.target?.closest?.('.mini')) return;
                  if (item.interviewSessionId) openInterviewSession(item.interviewSessionId);
                  else openAppDetail(item.appId);
                }
              : undefined,
          }, [
            el('span', { class: `pill ${item.tone}`, text: item.kind }),
            el('div', { class: 'who' }, [
              el('b', { text: item.title }),
              el('span', { text: metaLine([item.time, item.note]) }),
            ]),
            el('div', { class: 'spacer' }),
            clickable ? el('button', { class: 'mini row-open', text: item.interviewSessionId ? '查看面试' : '查看', onclick:(event)=>{event.stopPropagation?.();if(item.interviewSessionId)openInterviewSession(item.interviewSessionId);else openAppDetail(item.appId);} }) : null,
            item.todoId && !item.interviewSessionId ? el('button', { class: 'mini', text: '完成', onclick: (event) => { event.stopPropagation?.(); todoDone(item.todoId); } }) : null,
            item.todoId && !item.interviewSessionId ? el('button', { class: 'mini danger', text: '删', onclick: (event) => { event.stopPropagation?.(); todoDrop(item.todoId); } }) : null,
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
    push(todo.date, { kind: todo.interviewSessionId ? '面试' : '待办', tone: todo.interviewSessionId ? 'warn' : 'info', title: todo.title, time: todo.time, note: todo.note, todoId: todo.id, appId:todo.appId, interviewSessionId: todo.interviewSessionId });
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

function openTodoDialog(date, appId = '') {
  const form = document.getElementById('todo-form');
  form.reset();
  form.elements.date.value = date || todayISO();
  const appSelect=form.elements.appId; // 日历事项可选关联到一条投递。
  const apps=state.apps??[];
  appSelect.replaceChildren(
    el('option',{value:'',text:apps.length?'不关联投递':'暂无可关联的投递'}),
    ...apps.map((app)=>el('option',{value:app.id,text:`${app.company}｜${app.title}`})),
  );
  appSelect.disabled=apps.length===0;
  appSelect.value=appId;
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
  if (app.rounds) row('已记录面试环节', `${app.rounds} 个`);
  if (app.due) row('下一个时间点', app.due);
	const scheduleDate=el('input',{type:'date',value:app.due??'','aria-label':'面试或截止日期',required:true}); // 当前日期用于面试或笔试截止提醒。
	const scheduleButton=el('button',{class:'btn primary',text:app.due?'更新时间':'安排时间',onclick:async()=>{
		if(!scheduleDate.value){scheduleDate.focus();return;} // 日期为空时不提交。
		if(scheduleDate.value===app.due){toast('日期没有变化');return;} // 相同日期不重复写入事件。
		scheduleButton.disabled=true;
		try{
			state=await postJson('/api/events',{type:'schedule',appId:app.id,data:{at:scheduleDate.value,what:'面试 / 笔试截止'}});
			const updated=(state.apps??[]).find((item)=>item.id===app.id);
			if(updated&&detailAppId===app.id&&detailDialog.open) detailBody.replaceChildren(renderAppDetail(updated));
			toast('下一个时间已安排');
		}catch(error){
			scheduleButton.disabled=false;
			toast(error.message,true);
		}
	}});
	const schedule=el('div',{class:'detail-block'},[
		el('h3',{text:'下一次时间'}),
		el('p',{class:'hint-line',text:'保存后会出现在日历和今天页提醒。'}),
		el('div',{class:'toolbar'},[
			el('label',{},[el('span',{text:'面试 / 笔试截止日期'}),scheduleDate]),
			scheduleButton,
			el('button',{class:'btn ghost',text:'添加关联待办',onclick:()=>{
				detailDialog.close();
				openTodoDialog(app.due||todayISO(),app.id);
			}}),
		]),
	]);
	const attachments=el('div',{class:'detail-block'},[
		el('h3',{text:'投递时使用的简历'}),
		(app.resumeSnapshots??[]).map((item)=>el('div',{class:'toolbar'},[
			el('span',{text:item.title+'（'+dayOfLocal(item.at)+'）'}), // 显示这次保存的历史版本。
			el('button',{class:'mini',text:'下载快照 PDF',onclick:async(event)=>{ // 下载被冻结的正文。
				const button=event.currentTarget; // 防止重复发起打印。
				button.disabled=true; // 打印过程中保持当前对话框。
				try{await downloadExport({appId:app.id,snapshotId:item.id,format:'pdf',filename:item.title});}catch(error){toast(error.message,true);} // 提供失败反馈。
				finally{button.disabled=false;} // 允许重试。
			}}),
		])),
		el('button',{class:'btn',text:'绑定一份简历',onclick:async(event)=>{ // 现有投递也能补充冻结版本。
			const button=event.currentTarget; // 暂停重复加载。
			button.disabled=true; // 用户仍可关闭对话框。
			try{
				const list=await loadMine(); // 读取已保存的草稿。
				if(detailAppId!==app.id||!detailDialog.open) return; // 忽略过时响应。
				const usable=list.resumes.filter((item)=>item.chars>0&&(!app.leadKey||!item.jobTarget||item.jobTarget.key===app.leadKey)); // 过滤与已投岗位不匹配的定向稿。
				if(!usable.length) return toast('请先在简历工作台保存一份有正文的简历',true); // 说明如何获得可用版本。
				const has_reviewed=usable.some((item)=>!item.sampleDraft); // 有已核对稿件时才允许绑定。
				const select=el('select',{class:'select','aria-label':'选择投递版本'},[
					el('option',{value:'',disabled:true,selected:true,text:'请选择实际投递的版本'}), // 每次重新打开都要求主动核对。
					...usable.map(resumeOption), // 示例稿标记为不可选。
				]);
				attachments.append(el('div',{class:'toolbar'},[select,el('button',{class:'btn primary',text:'保存简历快照',disabled:!has_reviewed,onclick:async(click)=>{ // 确认后才冻结正文。
					const selected=usable.find((item)=>item.id===select.value&&!item.sampleDraft); // 使用选项加载时的修订版本。
					if(!selected) return toast('请选择实际投递的版本',true); // 避免默认绑定。
					const save=click.currentTarget; // 异步执行后仍可恢复按钮。
					save.disabled=true; // 防止重复提交。
					try{
						state=await postJson('/api/applications/resume',{appId:app.id,resumeId:selected.id,resumeUpdatedAt:selected.updatedAt}); // 按选择时的版本绑定。
						if(detailAppId===app.id&&detailDialog.open) detailBody.replaceChildren(renderAppDetail(state.apps.find((item)=>item.id===app.id))); // 更新可下载列表。
					}catch(error){
						toast(error.message,true); // 告知为何没有写入快照。
						if(error.status===409&&detailAppId===app.id&&detailDialog.open) detailBody.replaceChildren(renderAppDetail(app)); // 回到绑定入口以重新加载选项，不自动选择新版本。
						else save.disabled=false; // 临时错误允许重试。
					}
				}})])); // 将确认区放在快照列表下。
				if(!has_reviewed) attachments.append(el('p',{class:'hint-line',text:'请先在简历编辑器中核对示例稿，转为正式稿后即可绑定。'})); // 只有示例稿时给出操作位置。
				button.remove(); // 当前面板保留一个选择区域。
			}catch(error){toast(error.message,true);} // 档案读取失败允许重试。
			finally{button.disabled=false;} // 恢复按钮状态。
		}}),
	]); // 与岗位备注、历史轨迹并列展示。

  const correction = app.undoStage || app.correctionStages?.length ? el('div', { class: 'detail-block' }, [
    el('h3', { text: '更正招聘阶段' }),
    app.undoStage ? el('button', { class: 'btn', text: '撤销到' + (LABEL()[app.undoStage] ?? app.undoStage), onclick: () => correctStage(app, app.undoStage, true) }) : null,
    app.correctionStages?.length ? (() => {
      const select = el('select', { class: 'select-inline', 'aria-label': '选择更正阶段' }, [el('option', { value: '', text: '选择阶段' }), ...app.correctionStages.map((target) => el('option', { value: target, text: LABEL()[target] ?? target }))]);
      return el('div', { class: 'toolbar' }, [select, el('button', { class: 'btn', text: '保存更正', onclick: () => select.value && correctStage(app, select.value, false) })]);
    })() : null,
  ]) : null;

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
		: event.type==='resumeSnapshot' ? '保存投递简历快照'
        : event.type === 'transition' ? `→ ${LABEL()[event.to] ?? event.to}`
        : event.type === 'stageCorrection' ? `更正到${LABEL()[event.to] ?? event.to}`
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
    schedule,
    notes.length ? el('div', { class: 'detail-block' }, [el('h3', { text: '备注' }), ...notes]) : null,
	correction, attachments, // 从看板、日历打开都能找回实际投递材料。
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
  if (app.rounds) meta.append(el('span', { class: 'pill warn', text: `已进入 ${app.rounds} 个面试阶段` }));
  if (quiet >= 7 && app.status === 'applied') meta.append(el('span', { class: 'pill', text: `投递无进展 ${quiet}d` }));
  if (quiet >= 7 && ['screening', 'interview_1', 'interview_2', 'interview_3', 'hr_interview', 'offer'].includes(app.status)) meta.append(el('span', { class: 'pill', text: `阶段停留 ${quiet}d` }));

  const edges = app.status === 'archived' && app.restoreStatus ? [app.restoreStatus] : EDGES(app.status);
  const next_stage = edges.find((next) => !['offer', 'rejected', 'withdrawn', 'archived'].includes(next));
  const terminal_stage = edges.find((next) => next === 'rejected');
  const quick_stages = app.status === 'archived' ? edges : [next_stage, terminal_stage].filter(Boolean);
  const acts = el('div', { class: 'acts' }, quick_stages.map((next) =>
    el('button', {
      class: `mini${next === 'rejected' || next === 'withdrawn' ? ' danger' : ''}`,
      text: app.status === 'archived' ? `恢复到${next === 'offer' ? ' Offer' : LABEL()[next] ?? next}` : LABEL()[next] ?? next,
      // 卡片整体可点（看详情），所以操作按钮必须阻止冒泡，否则会同时打开详情
      onclick: (event) => {
        event.stopPropagation?.();
        move(app.id, next);
      },
    }),
  ));
  if(app.undoStage){
    acts.append(el('button',{class:'mini ghost',text:'撤销到'+(LABEL()[app.undoStage]??app.undoStage),onclick:(event)=>{event.stopPropagation?.();correctStage(app,app.undoStage,true);}}));
  }
  if(app.correctionStages?.length){
    const correction=el('select',{class:'select-inline board-stage-select','aria-label':'更正'+app.company+'的阶段'},[el('option',{value:'',text:'更正阶段…'}),...app.correctionStages.map((target)=>el('option',{value:target,text:LABEL()[target]??target}))]);
    acts.append(el('div',{class:'board-stage-move'},[correction,el('button',{class:'mini ghost',text:'更正',onclick:(event)=>{event.stopPropagation?.();if(!correction.value)return toast('先选择更正阶段',true);correctStage(app,correction.value,false);}})]));
  }
  const other_stages = edges.filter((next) => !quick_stages.includes(next));
  if (other_stages.length) {
	const stage_select = el('select', { class: 'select-inline board-stage-select', 'aria-label': `为${app.company}选择阶段` }, [
		el('option', { value: '', selected: true, text: '其他阶段…' }),
		...other_stages.map((next) => el('option', { value: next, text: LABEL()[next] ?? next })),
	],);
	stage_select.addEventListener('click', (event) => event.stopPropagation?.()); // 不把选阶段操作误判成打开详情。
	acts.append(el('div', { class: 'board-stage-move' }, [
		stage_select,
		el('button', { class: 'mini', text: '移动', onclick: (event) => {
			event.stopPropagation?.(); // 卡片本身可点开详情。
			if (!stage_select.value) return toast('先选择要移动到的阶段', true);
			move(app.id, stage_select.value);
		} }),
	]));
  }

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
    if (status === 'applied') {
      list.sort((left, right) => {
        const leftTime = Date.parse(left.appliedAt ?? '') || 0;
        const rightTime = Date.parse(right.appliedAt ?? '') || 0;
        return rightTime - leftTime;
      });
    }
    if (!list.length && status !== 'inbox') continue;

    const expanded = expandedCols.has(status);
    const columns = status === 'applied' ? (list.length >= 10 ? 3 : list.length >= 5 ? 2 : 1) : 1;
    const showAll = status === 'applied' || expanded;
    const visible = showAll ? list : list.slice(0, COL_PREVIEW);
    const hidden = list.length - visible.length;

    const body = el('div', { class: 'col-body', 'data-columns': columns });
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
    } else if (status !== 'applied' && expanded && list.length > COL_PREVIEW) {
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
      el('section', { class: 'col', 'data-status': status, 'data-columns': columns }, [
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
	if(only_with_jd&&!lead.hasJd&&!lead.jd) return false; // 使用列表的正文可用标记。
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

function leadApplication(lead){
	const apps=state?.apps??[]; // 先按稳定键查找已记录的条目。
	if(lead.applicationId!==undefined) return apps.find((app)=>app.id===lead.applicationId||app.leadKey===lead.key); // 岗位详情使用服务器确认的关联。
	return apps.find((app)=>app.leadKey===lead.key)??apps.find((app)=>!app.leadKey&&app.appliedAt&&lead.url&&app.url===lead.url); // 旧投递只按相同原链接回认。
}

async function openLeadResume(lead,id){
	const draft=mineEditing; // 保留可能仍在自动保存的草稿。
	try{
		while(draft&&draft.saved!==draft.revision) if(!await saveDraft(draft)) throw new Error('请先回到简历页处理当前草稿的保存失败'); // 切换前确认旧稿已保存。
		if(opened_lead_key!==lead.key||!leadDialog.open) return; // 用户已经切换岗位。
		const resume=draft?.id===id?draft:await api('/api/resume/mine/one?id='+encodeURIComponent(id)); // 读取选中岗位草稿。
		if(opened_lead_key!==lead.key||!leadDialog.open) return; // 忽略过时请求。
		leadDialog.close(); // 切到简历编辑器。
		if(resume!==draft) startResumeEditor(resume); // 当前草稿可以直接继续使用。
		else resume_tab='mine'; // 重新显示仍保留的编辑器。
		switchView('resume'); // 切换侧栏和地址栏。
	}catch(error){toast(error.message,true);} // 保留岗位详情并报告错误。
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
	const body=el('div',{class:'detail-jd'},[ // 职位描述独立显示编辑和只读状态。
		jd?el('pre',{text:jd}):el('p',{class:'hint-line',text:lead.jdLoading?'正在读取职位描述…':lead.jdError?'读取正文失败：'+lead.jdError:'暂无职位描述。可以从招聘原页复制后保存。'}), // 已保存文本保留所有段落。
		lead.manualJd?el('p',{class:'hint-line',text:'手工补充的描述已保存到此岗位'}):null, // 标明文本来源。
		lead.jdError?el('button',{class:'mini',text:'重试正文',onclick:()=>openLeadDetail(lead.key,{editJd:lead.editJd})}):null, // 失败时保留原操作意图。
		!lead.jdLoading&&!lead.jdError&&(!jd||lead.manualJd)?el('div',{class:'toolbar'},[
			!jd&&safeUrl?el('a',{class:'btn',href:safeUrl,target:'_blank',rel:'noopener noreferrer',text:'打开招聘原页'}):null, // 复制后可回到当前弹窗。
			!lead.editJd?el('button',{class:'btn',text:jd?'编辑职位描述':'粘贴职位描述',onclick:()=>{
				leadBody.replaceChildren(renderLeadDetail({...lead,editJd:true})); // 原地打开正文表单。
				leadBody.querySelector('.lead-jd-editor textarea')?.focus(); // 立即可粘贴。
			}}):null,
		]):null,
		lead.editJd&&!lead.jdLoading&&!lead.jdError&&(!jd||lead.manualJd)?renderLeadJdEditor(lead,jd):null, // 只有进入编辑时才显示输入框。
	]);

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
	renderLeadResumes(lead), // 把准备、继续编辑、导出及投递放在同一个岗位里。
    renderLeadAiBlock(lead),
  ]);
}

function renderLeadJdEditor(lead,previous_jd){
	const input=el('textarea',{class:'jd-textarea','aria-label':'职位描述',placeholder:'粘贴岗位职责、任职要求等内容',value:previous_jd}); // 超长输入由服务端提示，保留完整文本供用户调整。
	const status=el('p',{class:'hint-line',role:'status'}); // 在输入旁显示保存或冲突结果。
	const save=el('button',{type:'submit',class:'btn primary',text:'保存职位描述'}); // 明确确认后才写入本机。
	const cancel=el('button',{type:'button',class:'btn',text:'取消补充',onclick:()=>leadBody.replaceChildren(renderLeadDetail({...lead,editJd:false}))}); // 取消不会修改职位描述。
	const form=el('form',{class:'lead-jd-editor',onsubmit:async(event)=>{
		event.preventDefault(); // 保持岗位详情打开。
		if(save.disabled) return; // 同一个表单只允许一个写请求。
		const jd=input.value.trim(); // 空白内容没有意义。
		if(!jd){status.textContent='请先粘贴职位描述';input.focus();return;} // 保持焦点和草稿。
		save.disabled=cancel.disabled=input.disabled=true; // 保存时固定这次提交内容。
		status.textContent='正在保存…'; // 显示等待状态。
		try{
			const updated=await postJson('/api/leads/jd',{key:lead.key,jd,expectedJd:previous_jd}); // 写入前核对读取的版本。
			analysisByKey.delete(lead.key); // 新正文需要重新分析。
			if(leadsState) leadsState={...leadsState,leads:leadsState.leads.map((item)=>item.key===updated.key?{...item,hasJd:updated.hasJd}:item)}; // 更新列表标记和覆盖数。
			if(opened_lead_key===lead.key&&leadDialog.open&&form.isConnected) leadBody.replaceChildren(renderLeadDetail({...lead,...updated,editJd:false})); // 更新正文并保留当前投递关联。
			if(current==='jobs') render(); // 正文筛选立即反映变化。
			toast('职位描述已保存'); // 反馈本机写入完成。
		}catch(error){status.textContent=error.message;} // 失败时用户可以复制输入或重试。
		finally{save.disabled=cancel.disabled=input.disabled=false;} // 释放表单操作。
	}},[input,el('div',{class:'toolbar'},[save,cancel]),status]); // 输入与操作保持在同一块区域。
	return form; // 使用原生表单提交。
}

function renderLeadResumes(lead){
	const app=leadApplication(lead); // 已投岗位显示历史版本。
	const drafts=(mineState?.resumes??[]).filter((item)=>item.jobTarget?.key===lead.key).sort((left,right)=>right.updatedAt.localeCompare(left.updatedAt)); // 最近编辑的定向稿排在前面。
	const panel=el('section',{class:'detail-block'},[ // 所有材料操作共用这块区域。
		el('h3',{text:'简历与投递'}), // 用任务命名，便于回到详情继续。
		el('button',{class:'btn',text:'为此岗位准备简历',disabled:Boolean(lead.jdLoading),onclick:()=>prepareLeadResume(lead)}), // 从材料区开始准备，不依赖模型。
		...drafts.map((item)=>el('div',{class:'toolbar'},[ // 支持同一岗位有多份草稿。
			el('button',{class:'btn',text:'继续编辑 '+item.title,onclick:()=>openLeadResume(lead,item.id)}), // 打开持久化的草稿。
			item.sampleDraft?el('span',{class:'pill warn',text:'示例稿，待核对'}):null, // 继承示例保护。
			el('button',{class:'btn',text:'导出 PDF',disabled:item.sampleDraft||!item.chars,onclick:async(event)=>{ // 从岗位详情导出已保存版本。
				const button=event.currentTarget; // 只锁当前稿的打印按钮。
				button.disabled=true; // 防止重复启动打印。
				try{await downloadExport({id:item.id,format:'pdf',filename:item.title,resumeUpdatedAt:item.updatedAt});}catch(error){toast(error.message,true);} // 若内容已变，要求重新载入详情。
				finally{button.disabled=false;} // 打印结束即可再次操作。
			}}),
		])),
		app?.appliedAt?el('div',{},[ // 可直接看到留档结果。
			el('p',{text:app.resumeSnapshots?.length?'投递快照：'+app.resumeSnapshots.map((item)=>item.title).join('、'):'已记录投递，尚未绑定简历快照'}), // 明确区分投递与快照状态。
			el('button',{class:'btn',text:'查看投递记录',onclick:()=>{leadDialog.close();openAppDetail(app.id);}}), // 从原岗位进入历史快照详情。
		]):null,
	]); // 保留同一岗位的草稿和已投版本。
	if(app?.appliedAt) return panel; // 已投岗位由投递详情补充快照。
	panel.append(el('button',{class:'btn',text:'选简历并记录投递',onclick:async(event)=>{ // 实际送出后选择这次使用的版本。
		const button=event.currentTarget; // 读取时阻止重复打开确认区。
		button.disabled=true; // 允许用户同时关闭详情。
		try{
			const list=await loadMine(); // 只加载本机已保存档案。
			if(opened_lead_key!==lead.key||!leadDialog.open) return; // 用户切换岗位时忽略迟到响应。
			const usable=list.resumes.filter((item)=>item.chars>0&&(!item.jobTarget||item.jobTarget.key===lead.key)); // 显示本岗位定向稿及通用稿。
			const select=el('select',{class:'select','aria-label':'实际投递的简历'},[
				el('option',{value:'',disabled:true,selected:true,text:'请选择实际投递的版本'}), // 要求主动选择，避免默认记一份错误简历。
				...usable.filter((item)=>item.jobTarget).map(resumeOption), // 优先显示此岗位的草稿。
				...usable.filter((item)=>!item.jobTarget).map(resumeOption), // 通用稿也可以实际投递。
				el('option',{value:'no-resume',text:'仅记录岗位'}), // 明确保留快速记账选项。
			]);
			button.parentElement.append(el('div',{class:'toolbar'},[select,el('button',{class:'btn primary',text:'确认为已投',onclick:async(click)=>{ // 用户确认后一次写入投递和版本。
				if(!select.value) return toast('请选择实际投递的简历，或选择仅记录岗位',true); // 要求明确选择。
				click.currentTarget.disabled=true; // 防止重复提交。
				try{
					const selected=usable.find((item)=>item.id===select.value); // 读取用户刚核对的档案和版本。
					state=await postJson('/api/apply',{key:lead.key,resumeId:selected?.id,resumeUpdatedAt:selected?.updatedAt}); // 校验版本后原子记录投递。
					if(opened_lead_key===lead.key&&leadDialog.open) leadBody.replaceChildren(renderLeadDetail(lead)); // 原位置显示快照结果。
					render(); // 更新岗位和台账状态。
				}catch(error){
					toast(error.message,true); // 冲突时保留原投递及材料。
					if(error.status===409&&opened_lead_key===lead.key&&leadDialog.open){ // 回到最新岗位详情。
						try{state=await api('/api/state');await openLeadDetail(lead.key);}catch{click.target.disabled=false;} // 用户可重新选稿或查看已保存的快照。
					}else click.target.disabled=false; // 临时错误保留选择。
				}
			}})])); // 提供一次确认。
			button.remove(); // 避免同一详情出现多套确认控件。
		}catch(error){toast(error.message,true);} // 列表读取失败时可以再次打开。
		finally{button.disabled=false;} // 恢复入口状态。
	}})); // 在岗位详情原地确认投递。
	return panel; // 返回本岗位的材料和状态。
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
		if(opened_lead_key===lead.key&&leadDialog.open) leadBody.replaceChildren(renderLeadDetail(lead)); // 忽略已经关闭的详情。
      } catch (error) {
        button.disabled = false;
        button.textContent = 'AI 分析这条岗位';
        toast(error.message, true);
      }
    },
  });

  const panel = cached ? renderAnalysisPanel(cached) : null;

  return el('div', { class: 'detail-block ai-block-wrap' }, [
    el('h3', { text: 'AI 岗位分析' }),
	configured?runButton:null, // 模型只影响 AI 分析入口。
	configured?null:el('p',{class:'hint-line',text:'配置模型后可以生成 AI 分析。'}), // 将模型要求与正文入口分开。
    panel,
  ]);
}

function prepareLeadResume(lead){
	fit_job=lead; // 匹配和创建副本都使用本岗位身份。
	const jd=String(lead.jd??''); // 岗位池已有正文直接复用。
	jdInput=jd||lead.company+' / '+lead.title; // 正文缺失时仍能创建定向副本。
	jdResult=jd?{extracted:false,jd,company:lead.company,title:lead.title,city:lead.city,hardRequirements:[],keywords:[]}:null; // 只用实际正文进行诊断。
	fitResult=null; // 清除上一岗位的诊断。
	fit_checked.clear(); // 新岗位重新确认改写建议。
	template_group=''; // 从岗位进入时浏览完整目录。
	template_query=''; // 清除上次模板搜索。
	resume_tab='fit'; // 打开本岗位的简历准备区。
	leadDialog.close(); // 离开岗位详情。
	switchView('resume',{job:lead.key}); // 统一外壳下由地址栏带回岗位编号，刷新或重建页面仍停在本岗位流程。
}

/** 从地址栏的 job 参数恢复岗位简历流程，供嵌入统一外壳后重新加载的页面接续上下文。 */
async function restoreJobResumeFromLocation(){
	let key='';
	try{ key=String(new URLSearchParams(globalThis.location?.search??'').get('job')??'').trim(); }catch{ key=''; }
	if(!key) return;
	try{
		const detail=await api('/api/leads/detail?key='+encodeURIComponent(key)); // 以服务端岗位详情为准，列表项缺少正文时也不丢失上下文。
		const lead={...(leadsState?.leads??[]).find((item)=>item.key===key),...detail,key};
		fit_job=lead; // 匹配与创建定向稿都沿用这条岗位。
		const jd=String(lead.jd??'').trim();
		jdInput=jd||lead.company+' / '+lead.title;
		jdResult=jd?{extracted:false,jd,company:lead.company,title:lead.title,city:lead.city,hardRequirements:[],keywords:[]}:null;
		fitResult=null;
		fit_checked.clear();
		template_group='';
		template_query='';
		resume_tab='fit';
	}catch(error){toast(error.message,true);} // 岗位已下线时保留简历页其余内容，不阻塞使用。
}

/** 打开岗位池里某条岗位的详情。 */
async function openLeadDetail(key,{editJd=false}={}) {
  const lead = (leadsState?.leads ?? []).find((item) => item.key === key);
	opened_lead_key=key; // 记住当前打开的岗位。
	leadBody.replaceChildren(lead?renderLeadDetail({...lead,jdLoading:!lead.jd}):el('p',{role:'status',text:'正在读取岗位…'})); // 从编辑器也可以按岗位键直接打开。
	if(!leadDialog.open) leadDialog.showModal(); // 重试时沿用已打开的对话框。
	try{
		const [detail]=await Promise.all([api('/api/leads/detail?key='+encodeURIComponent(key)),loadMine().catch((error)=>{if(opened_lead_key===key&&leadDialog.open) toast(error.message,true);})]); // 同时刷新正文和岗位草稿。
		if(opened_lead_key===key&&leadDialog.open){
			leadBody.replaceChildren(renderLeadDetail({...lead,...detail,editJd})); // 行内补充入口可直接打开表单。
			if(editJd) leadBody.querySelector('.lead-jd-editor textarea')?.focus(); // 等正文状态确认后进入输入框。
		}
	}catch(error){
		if(opened_lead_key===key&&leadDialog.open) leadBody.replaceChildren(lead?renderLeadDetail({...lead,jdError:error.message,editJd}):el('p',{text:error.message})); // 不在岗位池时给出明确提示。
	}
}

function jobRow(lead) {
  const application=leadApplication(lead); // 同名岗位按来源唯一键区分。
  const already=Boolean(application?.appliedAt); // 收藏和已投分别展示。
  const acts = el('div', { class: 'acts', style: 'opacity:1' }, [
	already?el('span',{class:'pill ok',text:'已投'}):null, // 已完成投递的岗位显示状态。
	el('button',{class:'btn primary',text:already?'查看岗位':'准备投递',onclick:()=>openLeadDetail(lead.key)}), // 为当前阶段突出一个主要动作。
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
    application
      ? null
      : el('button', {
          class: 'mini',
          text: '先记着',
          onclick: async (event) => {
            const button=event.currentTarget; // 等待收藏结果时禁用重复点击。
            button.disabled=true; // 服务端也按岗位键去重。
            try {
              state=await postJson('/api/leads/shortlist',{key:lead.key}); // 原子创建带岗位身份的收藏。
              render();
              toast(`已加入想投：${lead.company}`);
            } catch (error) {
              button.disabled=false; // 失败时可以重试。
              toast(error.message, true);
            }
          },
        }),
	!lead.hasJd&&!lead.jd?el('button',{class:'mini',text:'补充职位描述',onclick:()=>openLeadDetail(lead.key,{editJd:true})}):null, // 直接从缺正文的岗位进入表单。
    /^https?:\/\//i.test(String(lead.url??'')) ? el('a', { class: 'mini', href: lead.url, target: '_blank', rel: 'noopener noreferrer', text: '打开原页' }) : null,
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

function renderLatestScan(scan){
	if(!scan?.sources?.length) return null; // 首次抓取前无需展示空报告。
	const failed=scan.sources.filter((item)=>item.ok===false).length; // 抓取失败与成功但无岗位分开计数。
	const partial=scan.sources.filter((item)=>item.ok!==false&&item.partial).length; // 部分来源只更新已经拿到的数据。
	const complete=scan.sources.length-failed-partial; // 完整成功来源数。
	const open=scanDetailsOpen??Boolean(failed||partial); // 有异常时默认显示细节。
	const date=new Date(scan.at); // 用浏览器本地时区显示抓取时间。
	const label=Number.isNaN(date.getTime())?'':date.toLocaleString('zh-CN',{hour12:false}); // 旧报告可能没有有效时间。
	const summary=metaLine([label,complete+' 个源成功',partial?partial+' 个部分成功':'',failed?failed+' 个失败':'',Number.isFinite(scan.scanned)?'抓到 '+scan.scanned+' 条':'',Number.isFinite(scan.added)?'新增 '+scan.added+' 条':'']); // 一眼区分没有新增和没有抓到。
	return el('section',{class:'scan-report','aria-labelledby':'latest-scan-title'},[
		el('div',{class:'toolbar'},[
			el('h3',{id:'latest-scan-title',text:'最近一次抓取'}), // 保留上一轮结果以便回看。
			el('button',{class:'btn','aria-expanded':String(open),'aria-controls':'latest-scan-details',text:open?'收起来源明细':'查看来源明细',onclick:()=>{scanDetailsOpen=!open;render();}}), // 来源较多时可收起。
		]),
		el('p',{class:'hint-line',text:summary}), // 总数与各源条数都可查看。
		failed||partial?el('p',{class:'hint-line',text:failed===scan.sources.length?'本轮所有来源失败，已保留现有岗位。':'失败来源及未完成部分保留已有岗位。'}):null, // 解释旧岗位继续出现的原因。
		el('div',{id:'latest-scan-details',class:'src-grid',hidden:!open},scan.sources.map(sourceCard)), // 重用简报的来源卡片。
	]);
}

async function scanFromJobs(){
	if(scanBusy) return; // 筛选或切页不会解开正在执行的扫描。
	scanBusy=true; // 保存可跨重绘的抓取状态。
	render(); // 立即反馈正在抓取。
	try{
		const result=await postJson('/api/scan',{}); // 由服务端统一运行和记录扫描。
		goneState=null; // 下线视图下次加载新数据。
		toast('抓取结束，本轮 '+result.scanned+' 条，新增 '+result.added+' 条'); // 具体来源结果留在页面。
	}catch(error){
		toast(error.message,true); // 全失败同样通过最近报告给出具体原因。
	}finally{
		try{leadsState=await api('/api/leads');scanDetailsOpen=null;}catch(error){toast('暂时无法刷新抓取报告：'+error.message,true);} // 失败轮也读取持久化结果。
		scanBusy=false; // 允许再试。
		render(); // 显示最新持久化报告和可用岗位。
	}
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

  const activeFilters = Boolean(query || cityFilter || minPay || directionFilter !== 'all' || jobFilter !== 'all' || onlyNow || only_with_jd);
  const clearFilters = () => {
    query = '';
    cityFilter = '';
    minPay = 0;
    directionFilter = 'all';
    ownerFilter = 'all';
    jobFilter = 'all';
	only_with_jd=false; // 清空筛选时恢复全部岗位。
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
	el('button',{class:'chip'+(only_with_jd?' on':''),'aria-pressed':String(only_with_jd),text:'有 JD 正文',onclick:()=>{only_with_jd=!only_with_jd;render();}}), // 单独筛出可直接使用的职位。
    activeFilters ? el('button', { class: 'chip', text: '清空筛选', onclick: clearFilters }) : null,
    el('div', { class: 'spacer' }),
	el('button',{class:'btn',text:scanBusy?'抓取中…':'重新抓取',disabled:scanBusy,onclick:scanFromJobs}), // 换筛选条件时依旧显示抓取中。
  ]);

  const hint = [
    phase ? `${phase.label}（离毕业 ${phase.monthsLeft} 个月）` : '',
    nextWindowInfo ? `下一个窗口：${nextWindowInfo.label} ${nextWindowInfo.at}（${nextWindowInfo.monthsAway} 个月后）` : '',
	leadsState.leads?.length?`已收录 JD ${leadsState.leads.filter((lead)=>lead.hasJd||lead.jd).length} / ${leadsState.leads.length}`:'', // 显示当前岗位池的正文覆盖量。
  ].filter(Boolean).join('　');

  const hint2 = [
    `共 ${leadsState.total ?? leadsState.leads.length} 条`,
    `当前显示 ${list.length} 条`,
    onlyNow ? '（只含现在能投的：实习全年可投，校招要等窗口）' : '',
    cohortFilter !== 'all' ? `届别：${{ 2027: '27 届', after: '27 届之后', none: '没写届别' }[cohortFilter] ?? cohortFilter}` : '',
    minPay > 0 ? '（按薪资筛时，没有薪资的岗位不会出现——只有 5% 的岗位带薪资）' : '',
  ].filter(Boolean).join('　');

	return el('div',{},[views,toolbar,renderLatestScan(leadsState.scan),hint?el('p',{class:'phase-line',text:hint}):null,el('p',{class:'hint-line',text:hint2}),renderJobList()]); // 报告紧靠发起抓取的位置。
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
  const level=ok?(item.warning||item.partial?'warn':'ok'):'bad'; // 部分成功使用提示状态。
  const streak = health?.consecutiveFailures;

  return el('div', { class: `src ${level}` }, [
    el('div', { class: 'src-top' }, [
      el('i', { class: `dot ${level}` }),
	  el('b',{text:item.label??item.id}), // 兼容只有源 ID 的旧记录。
	  el('span',{class:'n',text:ok?metaLine([item.partial?'部分成功':'成功',(item.count??0)+' 条']):'失败'}), // 成功抓到零条时仍显示成功。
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
/** 方向模板列表（固定几份，不按岗位增殖）—— 只保留给「对比诊断」选哪份简历用。 */
let active_resume_id=null; // 记录用户选择用于岗位匹配的档案。
let fit_checked=new Set(); // 记录明确勾选并准备写入副本的建议。
/** 当前忙什么：'' | 'import' | 'fit'。 */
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

async function refreshProfileSummary(){
	const profile=await api('/api/profile').catch(()=>null); // 只读取日常界面需要的档案摘要。
	const year=Number(profile?.constraints?.graduationYear); // 同步岗位池的届别过滤。
	myCohort=Number.isFinite(year)&&year>2000?year:null; // 空档案时不按届别过滤。
	phase=profile?.phase??null; // 首页显示对应招聘阶段。
	nextWindowInfo=profile?.nextWindow??null; // 招聘窗口按新档案刷新。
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
	disabled:aiBusy, // 检查或恢复中不接收第二份数据包。
    onchange: async (event) => {
      const file = event.target.files?.[0];
	  if(!file||aiBusy) return; // 文件选择取消时无动作。
	  event.target.value=''; // 同一数据包仍可以重试。
	  if(file.size>32*1024*1024) return toast('网页数据包不能超过 32 MB。更大的数据包请使用命令行处理。',true); // 避免先上传才被拒绝。
      aiBusy = true;
      render();
      try {
		const upload={method:'POST',headers:{'content-type':'application/zip'},body:file}; // 直接上传原始 ZIP。
		const info=await api('/api/bundle/inspect',upload); // 保留服务端的明确错误。
        const ok = await confirmDialog(
          `这个包是 ${String(info.manifest.exportedAt).slice(0, 10)} 导出的，` +
            `${info.manifest.fileCount} 个文件。导入会覆盖同名数据（旧的会另存成 .bak）。继续吗？`,
        );
        if (!ok) {
          aiBusy = false;
          render();
          return;
        }
		const result=await api('/api/bundle/restore',upload); // 用户确认后发送同一份文件。
        toast(`已导入 ${result.restored} 个文件${result.backedUp ? `，${result.backedUp} 个旧文件已备份` : ''}`);
        // 数据换了，整页重新取
        [state, interviewSummary] = await Promise.all([api('/api/state'), api('/api/interviews/summary').catch(() => null)]);
        mineState = null;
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
			if(!res.ok) throw new Error((await res.json().catch(()=>({}))).error??'导出失败'); // 显示实际原因。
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

/* ------------------------------ 简历工作台 ------------------------------ */

const resume_presets=[ // 已有简历可以独立选择外观。
	{key:'clean',title:'技术校招'},
	{key:'modern',title:'项目优先'},
	{key:'onepage',title:'紧凑单栏'},
];
const personal_fields={name:'姓名',target:'求职意向',phone:'手机号',email:'邮箱',city:'所在城市',links:'个人链接',notes:'其他说明'}; // 表单与档案确认共用字段名称。
let mineState=null; // 当前本地档案列表。
let resume_shelf='resumes'; // 默认显示在用简历。
let resume_search=''; // 在三个位置共用搜索条件。
let resume_move_busy=false; // 同一时刻只执行一次状态写入。
let resume_undo_id=''; // 最近移到回收站的简历可在列表直接撤销。
let mineError=''; // 档案列表读取失败时允许重试。
let mineEditing=null; // 当前文档及其保存和预览状态。
let mineBusy=false; // 列表的创建和导入操作互斥。
let resume_tab='mine'; // 默认先打开已有档案。
let role_templates=null; // 目录只含公开的岗位模板信息。
let role_template_request=null; // 合并同一目录的并发读取。
let role_template_error=''; // 目录加载失败可重试。
let template_group=''; // 保留已选岗位类别。
let template_query=''; // 保留搜索关键词。
let suggested_resume_role=null; // 岗位详情提供的可选推荐。
let fit_job=null; // 从岗位详情进入匹配时保留岗位身份。
let template_job=null; // 普通模板库与岗位入口分别创建草稿。
let pending_import=null; // 解析后的文件由用户核对后才进入档案库。
let pending_import_url=''; // 临时 PDF 地址只在导入核对阶段有效。
window.addEventListener('pagehide',()=>{if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url='';},{once:true}); // 离开页面时释放尚未确认的 PDF 预览地址。
let import_loading=false; // 上传期间禁用重复选择。

async function loadMine(){
	mineState=await api('/api/resume/mine'); // 更新工作台列表和容量信息。
	mineError=''; // 清除上一次读取错误。
	return mineState; // 让调用方可以等待列表更新。
}

function resumeOption(item){
	return el('option',{value:item.id,disabled:item.sampleDraft,text:item.title+(item.sampleDraft?'（示例稿，待核对）':'')}); // 投递选择器注明为什么该稿不可选。
}

function fileToBase64(file){
	return new Promise((resolve,reject)=>{ // 将用户选中的文件交给本地解析接口。
		const reader=new FileReader(); // 浏览器只读取明确选择的文件。
		reader.onload=()=>resolve(String(reader.result??'').split(',')[1]??''); // 剥离数据 URL 前缀。
		reader.onerror=()=>reject(new Error('读不了这个文件')); // 保留可理解的错误信息。
		reader.readAsDataURL(file); // 返回解析接口所需的编码。
	});
}

function resumeImportControl(label,{disabled=false,home=false}={}){
	const file_input=el('input',{type:'file',accept:'.md,.markdown,.txt,.html,.htm,.docx,.pdf',disabled:disabled||import_loading,'aria-label':home?label:'导入简历文件',onchange:async(event)=>{ // 文件选择器保持原生行为。
		const file=event.target.files?.[0]; // 只读取用户明确选中的简历。
		if(!file||import_loading) return; // 取消和重复选择无需处理。
		event.target.value=''; // 允许选择同一文件重试。
		if(file.size>12*1024*1024) return toast('简历文件不能超过 12 MB，请压缩后重试',true); // 在编码上传前告知上限。
		if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url='';pending_import=null; // 新导入开始时清理上次核对数据。
		import_loading=true; // 切换页面前锁住并行导入。
		if(home){resume_tab='mine';switchView('resume');} // 首页上传直接进入简历核对页。
		else render(); // 工作台内刷新解析状态。
		try{pending_import=await postJson('/api/resume/import',{name:file.name,data:await fileToBase64(file)});if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url=file.name.toLowerCase().endsWith('.pdf')?URL.createObjectURL(file):'';pending_import.previewUrl=pending_import_url;}catch(error){if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url='';toast(error instanceof TypeError&&error.status===undefined?'无法连接本机工作台，请确认服务已启动后重试':error.message,true);} // 保留接口的具体解析错误和 PDF 原件。
		finally{import_loading=false;render();} // 成功展示核对面板，失败时可重试。
	}});
	return el('label',{class:'btn resume-import'+(disabled?' is-disabled':'')},[import_loading?'正在读取简历…':label,file_input]); // 共享首页和工作台导入流程。
}

async function downloadExport({id='',document,layout,title,format,filename='简历',appId,snapshotId,resumeUpdatedAt}){
	const response=await fetch('/api/resume/export',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,document,layout,title,format,appId,snapshotId,resumeUpdatedAt})}); // 提交当前编辑版本或冻结的历史材料。
	if(!response.ok) throw new Error((await response.json().catch(()=>({}))).error??'导出失败'); // 把打印失败原因显示给用户。
	const url=URL.createObjectURL(await response.blob()); // 创建当前下载的临时地址。
	const link=el('a',{href:url,download:filename+'.'+format}); // 使用当前简历名称命名文件。
	link.click(); // 触发浏览器下载。
	setTimeout(()=>URL.revokeObjectURL(url),1000); // 下载开始后释放临时资源。
}

function startResumeEditor(resume){
	if(mineEditing) disposeResumePreview(mineEditing); // 切换文档前释放旧预览。
	resume_tab='mine'; // 创建或打开后进入实际编辑器。
	mineEditing={...resume,layout:resume.layout==='classic'?'clean':(resume.layout??'clean'),revision:0,saved:0,section:-1,previewRevision:-1}; // 打开独立的文档编辑状态。
	render(); // 展示表单和 A4 预览区。
}

async function openDraftJob(draft){
	while(draft.saved!==draft.revision) if(!await saveDraft(draft)) return; // 从详情导出和绑定使用已保存版本。
	if(mineEditing===draft&&!draft.deleting) await openLeadDetail(draft.jobTarget.key); // 从编辑器直接回到对应岗位。
}

async function createOrImportResume(action){
	if(mineBusy||resume_move_busy) return; // 创建与状态变更分开执行。
	mineBusy=true; // 在动作完成前锁定新建入口。
	render(); // 显示正在执行的状态。
	try{
		const payload=await action(); // 由调用者描述新建、导入或复制操作。
		if(mineState) mineState={...mineState,used:payload.used??mineState.used}; // 即使列表刷新失败也知道档案已创建。
		startResumeEditor(payload.resume); // 优先打开已经保存的草稿。
		await loadMine(); // 刷新档案列表。
	}catch(error){
		toast(error.message,true); // 创建失败时留在当前页面。
	}finally{
		mineBusy=false; // 恢复列表操作。
		render(); // 同步页面状态。
	}
}

function saveLabel(draft,text){
	draft.saveLabel=text; // 保留最新状态供重绘使用。
	if(draft.statusNode) draft.statusNode.textContent=text; // 直接更新文字，保持输入焦点。
	if(draft.recovery) draft.recovery.hidden=!draft.saveFailed; // 只在保存失败时展示副本恢复入口。
}

function saveDraft(draft,{reviewSample=false}={}){
	if(draft.deleting) return Promise.resolve(false); // 删除确认后停止自动保存。
	if(draft.saving) return draft.saving; // 同一份草稿只允许一个保存请求在途。
	if(draft.saved===draft.revision) return Promise.resolve(true); // 当前版本已经写入。
	clearTimeout(draft.saveTimer); // 避免手动和自动保存重复触发。
	const revision=draft.revision; // 标记这次提交的版本，后续输入继续留在页面。
	saveLabel(draft,'保存中…'); // 提供及时的反馈。
	draft.saving=postJson('/api/resume/mine/update',{id:draft.id,title:draft.title,layout:draft.layout,document:draft.document,expectedUpdatedAt:draft.updatedAt,reviewSample}).then(({resume})=>{ // 提交当前文档快照。
		draft.updatedAt=resume.updatedAt; // 使用服务端返回的并发校验标记。
		if(reviewSample&&!resume.document?.sampleDraft){ // 正式状态以保存结果为准。
			delete draft.document.sampleDraft; // 只更新状态，保留保存期间的新输入。
			if(mineState) mineState.resumes=mineState.resumes.map((item)=>item.id===draft.id?{...item,sampleDraft:false}:item); // 列表同步解除示例限制。
		}
		draft.saved=revision; // 只标记已经确认写入的版本。
		draft.saveFailed=false; // 保存成功后恢复正常状态。
		saveLabel(draft,draft.saved===draft.revision?'已保存':'等待保存…'); // 新输入不被旧响应标成已保存。
		return true; // 允许关闭或导出流程继续执行。
	}).catch((error)=>{ // 写入失败保留当前表单和预览。
		draft.saveFailed=true; // 向用户提供另存和重试两条路径。
		saveLabel(draft,'保存失败 · '+error.message); // 在编辑器里公开可重试的状态。
		return false; // 保留草稿并阻止误以为已完成保存。
	}).finally(()=>{ // 无论请求结果如何均释放保存锁。
		draft.saving=null; // 下一次可重新保存。
		if(draft.saved===revision&&draft.saved!==draft.revision) saveDraft(draft); // 串行保存请求期间收到的新输入。
	});
	return draft.saving; // 让关闭编辑器可以等待结果。
}

async function confirmSampleDraft(draft){
	if(draft.reviewingSample||draft.deleting) return; // 已在处理的文档不重复确认。
	draft.reviewingSample=true; // 在自动保存结束前保留此操作。
	render(); // 表明确认正在处理。
	try{
		while(draft.saving){ // 先等已有写入完成，避免提交过时版本。
			if(!await draft.saving) return; // 失效版本需要用户修正或另存。
		}
		if(mineEditing!==draft||draft.deleting) return; // 用户离开后不转换其他稿件。
		if(!window.confirm('你已把示例姓名、联系方式、学校和经历替换成真实信息？确认后，这份简历可以导出并绑定投递。')) return; // 明确由用户核对内容。
		draft.revision++; // 将确认动作和当前文档一起保存。
		if(await saveDraft(draft,{reviewSample:true})) toast('已转为正式稿'); // 只有落盘后才反馈成功。
	}finally{
		draft.reviewingSample=false; // 取消或失败时可重新确认。
		if(mineEditing===draft) render(); // 刷新标记和导出入口。
	}
}

function disposeResumePreview(draft){
	draft.previewRequest?.abort(); // 取消在途请求和纸面确认。
	clearTimeout(draft.previewTimer); // 离开时停止发起新的预览。
	draft.editor?.observer?.disconnect(); // 废弃编辑视图不再跟踪尺寸。
	draft.editor=null; // 再进入时创建新的已挂载预览。
	draft.previewRevision=-1; // 新纸面需要重新确认。
}

function waitForResumePaper(frame,html,signal){
	const token=crypto.randomUUID(); // 每个纸面独立确认，忽略旧 iframe 的消息。
	return new Promise((resolve,reject)=>{
		const listeners=new AbortController(); // 结束时一次移除事件监听。
		const finish=(error)=>{
			listeners.abort(); // 移除就绪和取消监听。
			clearTimeout(timeout); // 完成后不再触发超时。
			if(error) reject(error); // 保留旧纸面。
			else resolve(); // 允许切换到新版纸面。
		};
		const timeout=setTimeout(()=>finish(new Error('纸面加载超时')),5000); // CSP、分页或浏览器出错时提供重试。
		signal.addEventListener('abort',()=>finish(signal.reason),{once:true,signal:listeners.signal}); // 让过时的纸面立即退出。
		window.addEventListener('message',(event)=>{
			if(event.source===frame.contentWindow&&event.data?.resumePaperReady===token) finish(); // 只接受该沙箱自己发出的确认。
		},{signal:listeners.signal});
		const ready=`<script>if(document.querySelector('#resume-pages .paper')) parent.postMessage({resumePaperReady:${JSON.stringify(token)}},'*');</script>`; // 分页完成并生成纸张才确认。
		frame.setAttribute('srcdoc',html.replace(/<\/html>\s*$/i,'')+ready+'</html>'); // 确认脚本放在分页脚本后面。
	});
}

async function refreshResumePaper(draft,force=false){
	const editor=draft.editor; // 整次更新绑定同一套挂载节点。
	if(!editor) return; // 离开编辑页后无需预览。
	const revision=draft.revision; // 关联请求与当前编辑版本。
	if(!force&&(draft.previewRevision===revision||draft.previewPending===revision)) return; // 普通重绘复用已有请求。
	draft.previewRequest?.abort(); // 只让最新请求有机会替换预览。
	const controller=new AbortController(); // 同时管理网络请求及候选纸面。
	draft.previewRequest=controller; // 手动刷新可以立即取消一个失败中的请求。
	draft.previewPending=revision; // 等待响应时避免重复工作。
	editor.status.textContent=editor.frame?'正在更新预览…':'正在生成预览…'; // 把等待和失败区分开。
	const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]); // 限制网络请求的等待时间。
	let candidate; // 预览确认前不替换已显示的纸面。
	try{
		const response=await fetch('/api/resume/export',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({document:draft.document,title:draft.title,layout:draft.layout,format:'html',inline:true}),signal}); // 使用正式导出的 HTML 渲染器。
		if(!response.ok) throw new Error('预览生成失败'); // 卡住时给用户重试入口。
		const html=await response.text(); // 在沙箱 iframe 里显示纯本地文档。
		if(signal.aborted||draft.editor!==editor||draft.revision!==revision) return; // 过时响应不用创建纸面。
		if(!html.includes('id="resume-pages"')) throw new Error('预览响应缺少纸面'); // 避免把错误页当成预览。
		candidate=el('iframe',{class:'resume-live-frame resume-live-frame-pending',tabindex:'-1','aria-hidden':'true',sandbox:'allow-scripts'}); // 候选纸面独立加载。
		editor.paper.append(candidate); // 保持原 iframe 在 DOM 中。
		await waitForResumePaper(candidate,html,signal); // 等到浏览器完成分页。
		if(signal.aborted||draft.editor!==editor||draft.revision!==revision) return; // 只有最新版本能显示。
		editor.frame?.remove(); // 新纸面就绪后才收起上一张。
		editor.frame=candidate; // 记录实际可见的纸面。
		candidate.className='resume-live-frame'; // 显示候选纸面。
		candidate.removeAttribute('tabindex'); // 恢复预览的键盘使用。
		candidate.removeAttribute('aria-hidden'); // 新纸面可用于阅读。
		candidate.setAttribute('title','实时 A4 预览'); // 只暴露当前纸面的标题。
		draft.previewRevision=revision; // 标记预览和编辑内容一致。
		editor.status.textContent=''; // 成功后收起等待提示。
	}catch{
		if(!controller.signal.aborted&&draft.editor===editor&&draft.revision===revision) editor.status.textContent=editor.frame?'预览更新失败，当前显示上一次结果。可点「刷新预览」重试。':'预览暂不可用，请点「刷新预览」重试。'; // 保留上一张已确认纸面。
	}finally{
		if(candidate&&editor.frame!==candidate) candidate.remove(); // 清理失败或被取消的候选纸面。
		if(draft.previewRequest===controller){
			draft.previewRequest=null; // 允许下一次刷新。
			draft.previewPending=null; // 允许同一版本重试。
		}
	}
}

function changeResumeDraft(draft){
	draft.revision++; // 每次编辑生成一个逻辑版本。
	draft.previewRequest?.abort(); // 新输入立即作废旧预览。
	draft.pdfReport=null; // 当前内容变化后上一个打印检查结果失效。
	if(draft.pdfReportNode) draft.pdfReportNode.hidden=true; // 输入时无需重绘表单。
	saveLabel(draft,'等待保存…'); // 让用户知道改动已被接收。
	clearTimeout(draft.saveTimer); // 快速输入合并为一次写入。
	clearTimeout(draft.previewTimer); // 快速输入合并为一次预览请求。
	draft.saveTimer=setTimeout(()=>saveDraft(draft),600); // 停止输入后保存。
	draft.previewTimer=setTimeout(()=>refreshResumePaper(draft),140); // 停止输入后刷新右侧纸面。
}

async function closeResumeEditor(draft){
	if(draft.deleting) return; // 等待删除操作处理当前草稿。
	while(draft.saved!==draft.revision){
		if(!await saveDraft(draft)) return; // 保持页面打开，允许修正和重试。
	}
	disposeResumePreview(draft); // 退出后释放候选纸面和测量。
	mineEditing=null; // 保存完成后回到档案列表。
	resume_tab='mine'; // 回到工作台首页。
	try{await loadMine();}catch(error){mineError=error.message;} // 读取失败时仍能展示操作入口。
	render(); // 更新列表和最后编辑时间。
}

async function moveResumeCard(item,action,button){
	if(resume_move_busy||button.disabled) return; // 防止重复操作和列表快照相互覆盖。
	if(action==='delete'&&!window.confirm('将「'+item.title+'」移到回收站？可以恢复这份简历，已保存的投递快照仍可查看。')) return; // 确认具体档案。
	resume_move_busy=true; // 当前状态写入结束后再允许其他操作。
	button.disabled=true; // 提供即时反馈。
	const draft=mineEditing?.id===item.id?mineEditing:null; // 从编辑器操作时要先保存输入。
	try{
		if(draft&&mineEditing===draft){
			while(draft.saved!==draft.revision) if(!await saveDraft(draft)) return; // 保存失败时保留原稿和输入。
			draft.deleting=true; // 状态写入期间暂停自动保存。
			if(draft.editor) draft.editor.root.inert=true; // 避免变更状态期间出现尚未保存的新输入。
		}
		const result=await postJson('/api/resume/mine/'+action,{id:item.id,expectedUpdatedAt:(draft??item).updatedAt}); // 核对页面打开时的修订版本。
		mineState=result; // 一次更新三个位置及其容量。
		if(action==='delete') resume_undo_id=item.id; // 提供随时可用的最近一次撤销。
		else if(resume_undo_id===item.id) resume_undo_id=''; // 这份简历已恢复。
		if(draft&&mineEditing===draft){
			disposeResumePreview(draft); // 移走文档后释放旧预览。
			mineEditing=null; // 返回档案列表。
			resume_tab='mine'; // 显示在用列表和状态提示。
		}
		const label={archive:'已归档',delete:'已移到回收站',restore:result.shelf==='archived'?'已恢复到归档':'已恢复到在用',unarchive:'已恢复到在用'}; // 反馈恢复后的准确位置。
		toast(label[action]+'「'+item.title+'」'); // 用户无需猜测文件去了哪里。
	}catch(error){
		toast(error.message,true); // 写入失败或容量不足时保留原状态。
	}finally{
		button.disabled=false; // 按钮可用于重试。
		resume_move_busy=false; // 释放列表状态写入锁。
		if(draft){
			draft.deleting=false; // 恢复自动保存和输入。
			if(draft.editor) draft.editor.root.inert=false; // 状态未改变时允许继续编辑。
			if(draft.saved!==draft.revision&&!draft.saveFailed) void saveDraft(draft); // 处理剩余输入。
		}
		render(); // 刷新卡片、容量和恢复入口。
	}
}

function resumePaperThumb(url){
	return el('div',{class:'resume-thumb','aria-hidden':'true'},[el('iframe',{src:url,tabindex:'-1',sandbox:'allow-scripts',loading:'lazy',title:'A4 缩略图'})]); // 缩小真实 A4 页面，保持布局比例。
}

function openRoleTemplatePreview(item,url,apply,disabled){
	const dialog=el('dialog',{class:'resume-template-preview','aria-label':item.title+'范例'}); // 原生弹窗提供键盘退出和焦点限制。
	const frame=el('iframe',{class:'resume-template-preview-frame',title:item.title+'范例',sandbox:'allow-scripts',src:url}); // 完整范例由 A4 渲染器生成。
	const viewport=el('div',{class:'resume-template-viewport'},[frame]); // 缩放完整纸面以适配弹窗。
	const close=el('button',{class:'btn',type:'button',autofocus:true,text:'关闭预览',onclick:()=>dialog.close()}); // 可直接用键盘关闭。
	dialog.append(el('div',{class:'resume-template-preview-head'},[
		el('div',{},[el('h2',{text:item.title}),el('p',{text:'虚构范例'})]), // 标明纸面内容的来源。
		el('div',{class:'toolbar'},[
			close,
			el('button',{class:'btn',text:'从空白开始',disabled,onclick:()=>{dialog.close();apply(false);}}), // 只套用栏目。
			el('button',{class:'btn primary',text:'使用示例创建',disabled,onclick:()=>{dialog.close();apply(true);}}), // 复制范例供用户修改。
		]),
	]),viewport); // 在弹窗内滚动查看完整纸面。
	const observer=new ResizeObserver(([entry])=>{
		const scale=Math.min(1,entry.contentRect.width/811); // 保留纸张和滚动条的空间。
		if(scale>0){
			frame.style.zoom=String(scale); // 纸面整体缩放。
			frame.style.height=entry.contentRect.height/scale+'px'; // 缩放后充满可用高度。
		}
	});
	observer.observe(viewport); // 在窄屏和窗口调整时重新测量。
	dialog.addEventListener('close',()=>{observer.disconnect();dialog.remove();},{once:true}); // 关闭后释放 iframe 与测量。
	document.body.append(dialog); // 弹窗独立于模板列表的局部更新。
	dialog.showModal(); // 打开并把焦点移到弹窗。
}

async function loadRoleTemplates(){
	if(!role_template_request){ // 多次重绘共用一次请求。
		role_template_request=api('/api/resume/workbench/templates').then(({templates})=>{role_templates=templates;}).catch((error)=>{role_template_error=error.message;}).finally(()=>{role_template_request=null;}); // 缓存公开目录或记录失败。
	}
	await role_template_request; // 等待目录状态确定。
}

function renderRoleTemplateLibrary(disabled){
	if(role_template_error) return el('div',{class:'resume-empty',role:'alert'},[
		el('p',{text:'模板读取失败。'+role_template_error}), // 说明失败并保留恢复入口。
		el('button',{class:'btn',text:'重新加载模板',onclick:()=>{role_template_error='';void loadRoleTemplates().then(render);render();}}),
	]);
	if(!role_templates) return el('p',{role:'status',text:'正在加载岗位模板…'}); // 目录加载时保留导航。
	const cards=el('div',{class:'resume-cards resume-role-cards'}); // 搜索时只更新列表。
	const status=el('p',{class:'hint',role:'status'}); // 读屏可获得筛选结果。
	const groups=['',...new Set(role_templates.map((item)=>item.group))]; // 分类来自公开目录。
	const filters=groups.map((group)=>el('button',{class:'resume-module',text:group||'全部','aria-pressed':String(group===template_group),onclick:()=>{
		template_group=group; // 选中当前分类。
		filters.forEach((button,index)=>button.setAttribute('aria-pressed',String(groups[index]===group))); // 原地更新筛选按钮状态。
		updateCards(); // 保留筛选按钮焦点。
	}}));
	const updateCards=()=>{
		const query=template_query.trim().toLowerCase().split(/\s+/).filter(Boolean); // 多个搜索词按交集匹配。
		const matches=role_templates.filter((item)=>{
			const text=[item.title,item.target,item.group,...item.aliases].join(' ').toLowerCase(); // 同时匹配职位名及别名。
			return (!template_group||item.group===template_group)&&query.every((word)=>text.includes(word)); // 结合分类和搜索。
		});
		matches.sort((first,second)=>Number(second.id===suggested_resume_role)-Number(first.id===suggested_resume_role)); // 推荐岗位置顶，其余顺序稳定。
		status.textContent=matches.length+' 个岗位模板'; // 汇报当前结果数量。
		cards.replaceChildren(...matches.map((item)=>{
			const url='/api/resume/workbench/paper?direction='+encodeURIComponent(item.id); // 缩略和大图使用同一份范例。
			const apply=(includeSample)=>createOrImportResume(()=>postJson('/api/resume/apply',{direction:item.id,includeSample,leadKey:template_job?.key})); // 仅岗位入口下的模板绑定关联。
			const preview=()=>openRoleTemplatePreview(item,url,apply,disabled); // 保留卡片与弹窗的相同行为。
			return el('article',{class:'resume-library-card'},[
				el('button',{class:'resume-thumb-button','aria-label':'查看 '+item.title+' 范例',onclick:preview},[resumePaperThumb(url)]), // 纸面也可打开范例。
				el('div',{class:'resume-card-body'},[
					el('h3',{text:item.title}), // 岗位是卡片的主信息。
					el('p',{text:item.id===suggested_resume_role?'当前岗位推荐 · '+item.group:item.group}), // 用于辨认推荐及类别。
					el('p',{class:'resume-role-sections',text:item.sections.join(' → ')}), // 扫一眼就能比较不同岗位结构。
					el('div',{class:'toolbar'},[
						el('button',{class:'btn',text:'预览','aria-label':'预览 '+item.title,onclick:preview}), // 鼠标、触屏和键盘都能打开。
						el('button',{class:'btn',text:'从空白开始','aria-label':item.title+'：从空白开始',disabled,onclick:()=>apply(false)}), // 进入空白岗位草稿。
						el('button',{class:'btn primary',text:'使用示例创建','aria-label':item.title+'：使用示例创建',disabled,onclick:()=>apply(true)}), // 打开含范例正文的草稿。
					]),
				]),
			]);
		})); // 替换筛选结果。
		if(!matches.length) cards.append(el('p',{class:'resume-empty',text:'没有找到匹配岗位。可以缩短关键词或切换到「全部」。'})); // 说明如何恢复。
	};
	const search=el('input',{type:'search',class:'text-input',value:template_query,'aria-label':'搜索岗位模板',placeholder:'搜索 C++、Golang、测开…',oninput:(event)=>{
		template_query=event.target.value; // 不重绘搜索框以保留输入法和光标。
		updateCards(); // 只刷新匹配结果。
	}});
	updateCards(); // 首次展示公开目录。
	return el('div',{},[template_job?el('p',{class:'hint-line',text:'为 '+template_job.company+' / '+template_job.title+' 创建定向简历'}):null,el('div',{class:'resume-role-filters'},[search,el('div',{class:'resume-module-nav',role:'group','aria-label':'岗位类别'},filters)]),status,cards]); // 先说明新稿将关联的岗位，再显示目录。
}

function renderResumeCard(item,shelf,{add_disabled,full}){
	const active=shelf==='resumes'; // 在用稿的主要操作是继续编辑。
	const deleted=shelf==='trash'; // 回收站卡片只需摘要和恢复操作。
	const paper=deleted?null:resumePaperThumb('/api/resume/workbench/paper?id='+encodeURIComponent(item.id)); // 已归档的稿件仍可预览。
	const open=async()=>{
		try{
			const resume=await api('/api/resume/mine/one?id='+encodeURIComponent(item.id)); // 使用当前保存版本。
			startResumeEditor(resume); // 打开实际草稿。
		}catch(error){toast(error.message,true);} // 其他窗口移走档案时保留列表。
	};
	const date=item.deletedAt??item.archivedAt??item.updatedAt; // 显示这次进入列表位置的时间。
	const date_label=deleted?'删除于 ':active?'更新于 ':'归档于 '; // 不用颜色区分操作结果。
	const restore_blocked=full&&!item.archivedAt; // 从回收站直接回在用需要配额。
	return el('article',{class:'resume-library-card'},[
		active?el('button',{class:'resume-thumb-button','aria-label':'编辑 '+item.title,onclick:open},[paper]):paper, // 在用缩略图可以打开编辑器。
		el('div',{class:'resume-card-body'},[
			el('h3',{text:item.title}), // 使用档案保存时的名称。
			item.jobTarget?el('p',{text:'定向岗位 '+metaLine([item.jobTarget.company,item.jobTarget.title,item.jobTarget.city])}):null, // 说明简历所属岗位。
			item.sampleDraft?el('p',{class:'resume-sample-notice',text:active?'示例稿，在编辑器核对后可导出':'示例稿'}):null, // 保留示例稿提示。
			date?el('time',{datetime:date,text:date_label+dayOfLocal(date)}):null, // 按本地日历显示时间。
			el('div',{class:'toolbar'},[
				active?el('button',{class:'btn primary',text:'编辑',onclick:open}):null, // 卡片主操作。
				deleted?el('button',{class:'btn primary',text:item.archivedAt?'恢复到归档':'恢复简历',disabled:resume_move_busy||restore_blocked,onclick:(event)=>moveResumeCard(item,'restore',event.currentTarget)}):null, // 恢复到此前位置。
				shelf==='archived'?el('button',{class:'btn primary',text:'恢复到在用',disabled:resume_move_busy||full,onclick:(event)=>moveResumeCard(item,'unarchive',event.currentTarget)}):null, // 重新加入候选投递简历。
				!deleted?el('select',{class:'select mine-export','aria-label':'导出 '+item.title,disabled:item.sampleDraft,onchange:async(event)=>{ // 已核对档案支持原有导出格式。
					const format=event.target.value; // 读取所选格式。
					event.target.value=''; // 允许重复导出同一格式。
					if(format) try{await downloadExport({id:item.id,format,filename:item.title});}catch(error){toast(error.message,true);} // 失败留在列表。
				}},['','pdf','docx','html','md'].map((format)=>el('option',{value:format,text:format?format.toUpperCase():'导出'}))):null,
			]),
			!deleted?el('div',{class:'toolbar resume-card-management','aria-label':'管理 '+item.title},[
				active?el('button',{class:'btn',text:'复制',disabled:add_disabled,onclick:()=>createOrImportResume(async()=>{
					const value=await api('/api/resume/mine/one?id='+encodeURIComponent(item.id)); // 从当前保存版本创建副本。
					return postJson('/api/resume/mine',{title:('副本 · '+value.title).slice(0,40),layout:value.layout,document:value.document,originalMarkdown:value.originalMarkdown,source:'copy'}); // 复制后拥有独立 ID。
				})}):null,
				active?el('button',{class:'btn',text:'归档',disabled:resume_move_busy||mineBusy,onclick:(event)=>moveResumeCard(item,'archive',event.currentTarget)}):null, // 腾出在用容量。
				el('button',{class:'btn resume-delete',text:'删除简历',disabled:resume_move_busy||mineBusy,onclick:(event)=>moveResumeCard(item,'delete',event.currentTarget)}), // 保留可见的删除入口。
			]):null,
		]),
	]);
}

function renderResumeLibrary(){
	const state=mineState??{limit:20,used:0,resumes:[]}; // 读取失败时仍可访问模板页。
	const full=state.used>=state.limit; // 容量只看在用档案。
	const add_disabled=full||mineBusy||import_loading||resume_move_busy; // 同一时刻只做一种档案变更。
	const words=resume_search.trim().toLowerCase().split(/\s+/).filter(Boolean); // 多词同时匹配名称或定向岗位。
	const items=(state[resume_shelf]??[]).filter((item)=>{
		const target=item.jobTarget; // 通用稿只有文件名。
		const haystack=[item.title,target?.company,target?.title,target?.city].filter(Boolean).join(' ').toLowerCase(); // 支持按公司、职位和城市查找。
		return words.every((word)=>haystack.includes(word)); // 任意顺序组合搜索词。
	}).sort((left,right)=>String(right.updatedAt??'').localeCompare(String(left.updatedAt??''))); // 最近操作的稿件优先。
	const undo=state.trash?.find((item)=>item.id===resume_undo_id); // 刷新后仍可从回收站恢复。
	const shelves=[['resumes','在用'],['archived','归档'],['trash','回收站']]; // 固定三个档案位置。
	const empty_labels={resumes:state.archived?.length||state.trash?.length?'暂无在用简历':'开始做第一份简历',archived:'暂无归档简历',trash:'回收站为空'}; // 空工作台和只有历史档案的列表显示各自状态。
	return el('section',{class:'resume-library'},[
		el('div',{class:'resume-library-head'},[
			el('div',{},[el('h2',{text:resume_tab==='templates'?'岗位模板库':'我的简历'}),el('p',{text:resume_tab==='templates'?'预览使用虚构示例，选中后填写自己的内容。':state.used+' / '+state.limit+' 份在用简历'})]), // 明确上限只针对在用。
			el('div',{class:'toolbar'},[
				el('button',{class:'btn primary',text:resume_tab==='templates'?'我的简历':'选模板',onclick:()=>{template_job=null;suggested_resume_role=null;resume_tab=resume_tab==='templates'?'mine':'templates';render();}}), // 模板入口在页头可直接发现。
				resumeImportControl('导入文件',{disabled:add_disabled}), // 首页与工作台使用相同的核对流程。
				el('button',{class:'btn',text:'新建空白',disabled:add_disabled,onclick:()=>createOrImportResume(()=>postJson('/api/resume/mine',{title:'未命名简历',layout:'clean',document:{version:1}}))}), // 保留空白起步选项。
			]),
		]),
		full?el('p',{class:'hint',text:'在用简历已达上限。归档一份后，可继续新建、导入或恢复到在用。'}):null, // 满额时优先提供可逆操作。
		mineError?el('button',{class:'btn',text:'读取失败，重试',title:mineError,onclick:()=>{mineError='';render();}}):null, // 提供列表恢复入口。
		pending_import?renderImportReview(pending_import,add_disabled):null, // 核对原文和可编辑字段后再创建。
		resume_tab==='templates'?renderRoleTemplateLibrary(add_disabled):el('div',{},[
			el('div',{class:'resume-library-filters'},[
				el('div',{class:'resume-module-nav',role:'group','aria-label':'简历存放位置'},shelves.map(([key,label])=>el('button',{class:'resume-module','aria-pressed':String(resume_shelf===key),text:label+' '+(state[key]?.length??0),onclick:()=>{resume_shelf=key;render();}}))), // 始终显示归档和回收站入口。
				el('input',{type:'search',class:'text-input','aria-label':'搜索我的简历','data-focus-key':'resume-library-search',placeholder:'搜简历名、公司或岗位',value:resume_search,oninput:(event)=>{resume_search=event.target.value;if(!event.isComposing) render();}}), // 实时筛选，保留输入焦点。
			]),
			undo?el('div',{class:'toolbar resume-undo'},[
				el('span',{text:'「'+undo.title+'」已移到回收站'}), // 长时间保留最近删除的操作入口。
				el('button',{class:'btn',text:'撤销删除',disabled:resume_move_busy||(full&&!undo.archivedAt),onclick:(event)=>moveResumeCard(undo,'restore',event.currentTarget)}), // 直接复用恢复流程。
			]):null,
			items.length?el('div',{class:'resume-cards'},items.map((item)=>renderResumeCard(item,resume_shelf,{add_disabled,full}))):el('div',{class:'resume-empty'},[
				el('h3',{text:words.length?'没有符合搜索条件的简历':empty_labels[resume_shelf]}), // 区分空数据和无搜索结果。
				!words.length&&resume_shelf==='resumes'?el('p',{text:'选一个岗位模板，或导入已有的 Word、PDF 简历。'}):null, // 给空工作台一个下一步。
			]),
		]),
	]);
}

function renderImportReview(value,disabled){
	const personal_labels={name:'姓名',target:'求职方向',phone:'手机号',email:'邮箱',city:'所在城市',links:'个人链接',notes:'其他说明'}; // 对照编辑器统一使用的个人信息名称。
	const personal_fields=Object.entries(personal_labels).map(([key,label])=>resumeField(label,value.document.personal[key],(content)=>{value.document.personal[key]=content;},{tag:key==='links'||key==='notes'?'textarea':'input'})); // 用户可在创建档案前校正解析结果。
	const section_fields=value.document.sections.map((section,index)=>el('details',{class:'resume-import-section',open:index===0},[
		el('summary',{text:section.title||'未命名模块'}),
		resumeField('模块名称',section.title,(content)=>{section.title=content;}),
		resumeField('模块说明',section.note,(content)=>{section.note=content;},{tag:'textarea'}),
		section.items.map((item,item_index)=>el('fieldset',{class:'resume-entry resume-import-entry'},[
			el('legend',{text:'条目 '+(item_index+1)}),
			resumeField('名称',item.title,(content)=>{item.title=content;}),
			resumeField('时间 / 角色 / 技术栈',item.meta,(content)=>{item.meta=content;}),
			resumeField('经历与成果（每行一条）',item.details,(content)=>{item.details=content;},{tag:'textarea'}),
		])),
	])); // 分区折叠，长简历核对时保持清楚。
	const contact_count=['phone','email','links'].filter((key)=>value.document.personal[key]).length; // 提示联系人信息的识别情况。
	return el('section',{class:'resume-profile resume-import-review'},[
		el('div',{class:'resume-import-title'},[el('div',{},[el('p',{class:'resume-import-step',text:'导入核对'}),el('h3',{text:value.name}),el('p',{text:'识别到 '+value.document.sections.length+' 个内容模块 · '+contact_count+' 项联系方式或链接。请核对右侧原件并修正字段。'})]),el('span',{class:'resume-import-local-badge',text:'原文件保留在本机'})]),
		value.notice?el('p',{class:'resume-import-notice',text:value.notice}):null, // 如实说明 PDF 文字顺序可能需要校对。
		el('div',{class:'resume-import-columns'},[
			el('section',{class:'resume-import-source'},[value.format==='pdf'&&value.previewUrl?el('section',{class:'resume-pdf-review'},[el('div',{class:'resume-pdf-review-head'},[el('h4',{text:'原始 PDF'}),el('a',{class:'text-button',href:value.previewUrl,target:'_blank',rel:'noopener',text:'新窗口打开'})]),el('iframe',{class:'resume-pdf-frame',src:value.previewUrl,title:value.name+' 原件预览'})]):el('section',{},[el('h4',{text:'原始内容'}),el('pre',{text:value.markdown})]),el('details',{class:'resume-original'},[el('summary',{text:'查看提取到的原文'}),el('pre',{text:value.markdown})])]),
			el('section',{class:'resume-import-fields'},[el('h4',{text:'识别结果 · 可直接修改'}),el('p',{class:'resume-import-edit-hint',text:'确认后会新建一份简历。不会写入或替换求职档案。'}),el('div',{class:'resume-import-personal'},personal_fields),el('div',{class:'resume-import-sections'},section_fields)]),
		]),
		el('div',{class:'toolbar'},[
			el('button',{class:'btn primary',text:'确认导入并编辑',disabled,onclick:()=>createOrImportResume(async()=>{
				const saved=await postJson('/api/resume/mine',{title:value.name.replace(/\.[^.]+$/,''),layout:'clean',document:value.document,originalMarkdown:value.markdown,source:'imported',importedFrom:value.format}); // 原文随档案保留。
				if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url='';pending_import=null; // 成功后关闭核对区并释放本地预览。
				return saved; // 打开新的表单。
			})}),
			el('button',{class:'btn',text:'取消导入',disabled:mineBusy,onclick:()=>{if(pending_import_url) URL.revokeObjectURL(pending_import_url);pending_import_url='';pending_import=null;render();}}), // 取消不产生档案并释放预览。
		]),
	]);
}

function resumeField(label,value,update,{tag='input',type='text',min,max,step,key,maxlength}={}){
	return el('label',{class:'resume-field'},[
		el('span',{text:label}), // 字段有与输入关联的文字标签。
		el(tag,{class:tag==='textarea'?'mine-textarea':'text-input',type:tag==='input'?type:null,min,max,step,maxlength,value:value??'','data-focus-key':key,oninput:(event)=>update(event.target.value)}), // 更新对应结构化字段。
	]);
}

function moveResumeItem(list,from,to){
	list.splice(to,0,list.splice(from,1)[0]); // 只调整已选列表的位置。
}

function renderProfilePicker(draft){
	const options=draft.profile??[]; // 每个字段和模块可独立确认。
	if(!options.length) return null; // 未打开或档案没有内容时不显示选项。
	return el('section',{class:'resume-profile'},[
		el('h3',{text:'选择要填充的资料'}), // 在写入草稿前展示真实资料。
		el('p',{text:'勾选后才会填入或替换对应字段。新经历会追加到对应模块。'}), // 解释现有内容的合并规则。
		options.map((option)=>el('label',{class:'resume-profile-option'},[
			el('input',{type:'checkbox',checked:option.checked,onchange:(event)=>{option.checked=event.target.checked;}}), // 由用户主动勾选。
			el('div',{},[el('b',{text:option.label}),el('p',{text:option.display})]), // 先展示将进入草稿的内容。
		])),
		el('div',{class:'toolbar'},[
			el('button',{class:'btn primary',text:'填充已选内容',onclick:()=>{ // 仅合并明确选中的资料。
				if(!options.some((option)=>option.checked)) return toast('请选择要填充的资料',true); // 保留未选状态。
				options.filter((option)=>option.checked).forEach((option)=>option.apply()); // 逐项执行用户确认的动作。
				draft.profile=null; // 关闭已完成的确认面板。
				changeResumeDraft(draft); // 同步预览和自动保存。
				render(); // 展示被填充的字段。
			}}),
			el('button',{class:'btn',text:'取消',onclick:()=>{draft.profile=null;render();}}), // 取消时不修改任何正文。
		]),
	]);
}

async function openProfileEditor(draft){
	if(draft.loadingProfile||draft.profileEditor) return; // 防止重复加载而覆盖表单。
	draft.loadingProfile=true; // 等待读取本地资料。
	try{
		const editor=await api('/api/profile/editor'); // 用户主动编辑时才读取实际字段。
		if(mineEditing===draft){draft.profileEditor=editor;draft.profile=null;} // 先显示编辑表单，稍后再选填充项。
	}catch(error){toast(error.message,true);} // 坏文件或离线时保留原资料。
	finally{draft.loadingProfile=false;if(mineEditing===draft) render();} // 回到原编辑器。
}

function renderProfileEditor(draft){
	const editor=draft.profileEditor; // 表单状态独立于当前简历正文。
	if(!editor) return null; // 未开启时仍可直接编辑简历。
	const {contact,projects}=editor.value; // 控件就地更新尚未保存的档案。
	const lines=(input)=>input.split(/\r?\n/); // 空行由服务端过滤。
	const listField=(label,values,update)=>resumeField(label,values.join('\n'),(input)=>update(lines(input)),{tag:'textarea'}); // 多行输入按条复用。
	return el('form',{class:'resume-profile resume-fields',onsubmit:async(event)=>{ // 表单回车也能保存。
		event.preventDefault(); // 由本地请求处理而非整页刷新。
		if(editor.saving) return; // 只允许一次保存。
		editor.saving=true; // 写入过程中禁用表单。
		render(); // 显示保存状态。
		try{
			await postJson('/api/profile/editor',{value:editor.value,revision:editor.revision}); // 请求使用读取时的文件版本。
			draft.profileEditor=null; // 保存成功才关闭表单。
			draft.profileMissing=false; // 恢复正常的资料入口。
			await Promise.all([loadAiStatus(),refreshProfileSummary()]); // 同步首页和届别状态。
			toast('求职档案已保存'); // 正文仍由用户选择要填入的字段。
			if(mineEditing===draft) await chooseProfileFields(draft); // 继续用户原先的填充操作。
		}catch(error){toast(error.message,true);} // 保留所有输入，以便修正或复制。
		finally{editor.saving=false;if(mineEditing===draft) render();} // 恢复输入与操作。
	}},[
		el('h3',{text:'编辑求职档案'}), // 与简历字段编辑区区分。
		el('p',{text:'先保存常用资料，再勾选要填进这份简历的内容。'}), // 保存档案不会修改当前稿。
		el('fieldset',{class:'resume-entry',disabled:editor.saving},[
			el('legend',{text:'常用资料'}), // 为键盘及读屏用户组织字段。
			Object.entries({name:'姓名',email:'邮箱',phone:'手机号',city:'现居城市',school:'学校',major:'专业',degree:'学历',graduation:'毕业年月（YYYY-MM）'}).map(([key,label])=>resumeField(label,contact[key],(input)=>{contact[key]=input;},{maxlength:250})), // 既有联系及教育字段。
			listField('个人链接（每行一条）',contact.links,(items)=>{contact.links=items;}), // 输入 GitHub、博客等链接。
			resumeField('求职方向',editor.value.headline,(input)=>{editor.value.headline=input;},{maxlength:250}), // 保存多份简历共有的求职目标。
			listField('技能（每行一项）',editor.value.skills,(items)=>{editor.value.skills=items;}), // 复用现有技能匹配结构。
		]),
		projects.map((project,index)=>el('fieldset',{class:'resume-entry',disabled:editor.saving},[
			el('legend',{text:'项目 '+(index+1)}), // 多个项目分别编辑。
			resumeField('项目名称',project.name,(input)=>{project.name=input;},{maxlength:250}), // 项目保存时须有名称。
			listField('技术栈（每行一项）',project.stack,(items)=>{project.stack=items;}), // 项目使用的技术。
			listField('成果与职责（每行一条）',project.bullets,(items)=>{project.bullets=items;}), // 保留项目要点顺序。
			el('button',{type:'button',class:'btn',text:'移除此项目',onclick:()=>{projects.splice(index,1);render();}}), // 只移除当前表单里的项目。
		])),
		el('div',{class:'toolbar onboard-actions'},[
			el('button',{type:'button',class:'btn',text:'添加项目',disabled:editor.saving||projects.length>=50,onclick:()=>{projects.push({name:'',stack:[],bullets:[]});render();}}), // 增加一个空白项目。
			el('button',{type:'submit',class:'btn primary',disabled:editor.saving,text:editor.saving?'保存中…':'保存求职档案'}), // 独立保存个人档案。
			el('button',{type:'button',class:'btn',text:'取消编辑档案',disabled:editor.saving,onclick:()=>{draft.profileEditor=null;render();}}), // 取消时不修改文件。
		]),
	]);
}

async function chooseProfileFields(draft){
	if(draft.loadingProfile) return; // 同时只加载一次档案。
	draft.loadingProfile=true; // 避免重复请求本地资料。
	try{
		const direction=draft.document.direction; // 用明确选中的岗位为项目排序。
		const profile=await api('/api/resume/workbench/profile'+(direction?'?direction='+encodeURIComponent(direction):'')); // 用户显式打开才读取真实资料。
		if(mineEditing!==draft) return; // 已关闭编辑器时忽略响应。
		draft.profileMissing=false; // 其他窗口可能已保存了档案。
		draft.profileLoaded=true; // 即使没有待填项，仍可编辑已有档案。
		const personal=Object.entries(profile.personal).filter(([key,value])=>value&&value!==draft.document.personal[key]).map(([key,value])=>({ // 空字段与冲突字段都可以独立确认。
			label:personal_fields[key], // 保留与表单相同的字段名。
			display:draft.document.personal[key]?'当前：'+draft.document.personal[key]+'\n填入：'+value:value, // 展示现值和将填入的值。
			apply:()=>{draft.document.personal[key]=value;}, // 只有勾选该字段才会执行替换。
		}));
		const sections=profile.sections.flatMap((section)=>{
			const findSection=()=>draft.document.sections.find((item)=>item.kind===section.kind&&item.kind)??draft.document.sections.find((item)=>item.title===section.title); // 优先按模块身份匹配，兼容旧文档。
			const existing=findSection(); // 核对草稿里已有的内容。
			const target=()=>{ // 用户确认后才创建缺失的模块。
				const current=findSection(); // 前一个勾选可能已创建模块。
				if(current) return current; // 保留原有草稿内容。
				const created={kind:section.kind,title:section.title,note:'',items:[]}; // 为所选资料建立分区。
				draft.document.sections.push(created); // 与现有模块并列保存。
				return created; // 返回当前待填入的模块。
			};
			const note=section.note&&section.note!==existing?.note?[{
				label:section.title,display:existing?.note?'当前：'+existing.note+'\n填入：'+section.note:section.note, // 对模块说明也提供差异。
				apply:()=>{target().note=section.note;}, // 只有勾选说明才会覆盖。
			}]:[];
			const entries=section.items.filter((item)=>(item.title||item.meta||item.details)&&!existing?.items.some((value)=>JSON.stringify(value)===JSON.stringify(item))); // 排除空项与已存在项。
			return [...note,...entries.map((item)=>({
				label:section.title+' / '+(item.title||'经历'), // 项目等经历可以逐条选中。
				display:[item.meta,item.details].filter(Boolean).join('\n'), // 确认前展示技术栈、时间和成果。
				apply:()=>{target().items.push({...item});}, // 追加当前选中的经历。
			}))];
		});
		draft.profile=[...personal,...sections]; // 把待审核的结果交给选择界面。
		if(!draft.profile.length) toast('当前没有可填充的资料'); // 全部已填时说明结果。
	}catch(error){
		if(error.status===404) draft.profileMissing=true; // 只在确实缺少档案时建议填写。
		else toast(error.message,true); // 服务故障与缺档案分开处理。
	}finally{
		draft.loadingProfile=false; // 允许之后重试。
		if(mineEditing===draft) render(); // 显示选择面板或保留当前表单。
	}
}

function resumeCheckItems(document_model){
	const sections=document_model.sections.filter((section)=>section.note||section.items.some((item)=>item.title||item.meta||item.details)); // 只检查会出现在纸面上的章节。
	const experience=sections.some((section)=>/教育|经历|项目|工作|实习|技能/i.test(section.title)); // 核对是否有主要简历内容。
	const has_contact=Boolean(document_model.personal.phone||document_model.personal.email); // 至少需要一种有效联系方式。
	const placeholders=[document_model.personal.name,document_model.personal.target,document_model.personal.notes,...sections.flatMap((section)=>[section.note,...section.items.flatMap((item)=>[item.title,item.meta,item.details])])].some((value)=>/(待填写|示例姓名|example|lorem ipsum|xxx)/i.test(value||'')); // 检查常见模板占位字样。
	return [
		{label:'姓名',ok:Boolean(document_model.personal.name.trim()),detail:document_model.personal.name.trim()?'已填写':'补上简历姓名'},
		{label:'联系方式',ok:has_contact,detail:has_contact?'至少填写了手机号或邮箱':'补上手机号或邮箱'},
		{label:'求职方向',ok:Boolean(document_model.personal.target.trim()),detail:document_model.personal.target.trim()?'已填写':'写明目标岗位，方便招聘方快速判断'},
		{label:'主要内容',ok:experience,detail:experience?'已包含教育、经历、项目或技能内容':'至少补充一个主要简历模块'},
		{label:'占位内容',ok:!placeholders,detail:placeholders?'发现像模板提示的内容，请逐项核对':'没有发现常见占位字样'},
	]; // 只报告能从当前文档确认的事项。
}

async function checkResumePdf(draft){
	const revision=draft.revision; // 只显示本次检查对应的版本。
	draft.checking=true; // 阻止重复打印。
	draft.pdfReport=null; // 清除上次结果。
	render(); // 显示检查状态。
	try{
		const report=await postJson('/api/resume/export',{document:draft.document,layout:draft.layout,title:draft.title,format:'check'}); // 读取实际 PDF 的文字层。
		if(draft.revision===revision) draft.pdfReport=report; // 内容变化时不展示旧结果。
	}catch(error){toast(error.message,true);} // 检查失败保留正文。
	finally{draft.checking=false;if(mineEditing===draft) render();} // 释放打印状态。
}

function renderResumeEditor(draft){
	const document_model=draft.document; // 本页所有输入都编辑同一个结构化文档。
	draft.workspaceMode??='write'; // 旧草稿默认进入正文编辑模式。
	const change=()=>changeResumeDraft(draft); // 共享保存与预览触发逻辑。
	const mutate=(action)=>{action();change();render();}; // 增删排序需要刷新表单结构。
	const sections=document_model.sections; // 模块顺序同时决定纸面顺序。
	const active=sections[draft.section]; // 未选模块时编辑个人信息。
	const module_buttons=sections.map((section,index)=>el('button',{class:'resume-module','aria-pressed':draft.section===index?'true':'false',text:section.title||'未命名模块',onclick:()=>{draft.section=index;render();}})); // 键盘可切换到每个模块。
	const fields=active?[
		resumeField('模块名称',active.title,(value)=>{active.title=value;module_buttons[draft.section].textContent=value||'未命名模块';change();},{key:'resume-module-title'}), // 同步模块导航名称。
		active.hint?el('p',{class:'hint resume-role-hint',text:active.hint}):null, // 提示放在表单，不进入正文。
		el('div',{class:'toolbar'},[
			el('button',{class:'mini',text:'模块上移',disabled:draft.section===0,onclick:()=>mutate(()=>{moveResumeItem(sections,draft.section,draft.section-1);draft.section--;})}), // 不依赖拖放完成排序。
			el('button',{class:'mini',text:'模块下移',disabled:draft.section>=sections.length-1,onclick:()=>mutate(()=>{moveResumeItem(sections,draft.section,draft.section+1);draft.section++;})}), // 可把项目放在教育之前。
			el('button',{class:'mini danger',text:'移除模块',onclick:()=>{if(window.confirm('移除「'+active.title+'」及其内容？')) mutate(()=>{sections.splice(draft.section,1);draft.section=-1;});}}), // 确认后删除整节。
		]),
		resumeField('模块说明',active.note,(value)=>{active.note=value;change();},{tag:'textarea'}), // 允许技能、自定义内容直接填写。
		active.items.map((item,index)=>el('fieldset',{class:'resume-entry'},[
			el('legend',{text:'条目 '+(index+1)}), // 在重复字段中明确当前编辑的条目。
			resumeField('名称',item.title,(value)=>{item.title=value;change();}), // 项目、机构或奖项名称。
			resumeField('时间 / 角色 / 技术栈',item.meta,(value)=>{item.meta=value;change();}), // 保留多类经历的副信息。
			resumeField('经历与成果（每行一条）',item.details,(value)=>{item.details=value;change();},{tag:'textarea'}), // 多行内容保持为独立要点。
			el('div',{class:'toolbar'},[
				el('button',{class:'mini',text:'上移条目',disabled:index===0,onclick:()=>mutate(()=>moveResumeItem(active.items,index,index-1))}), // 保持条目可自由排序。
				el('button',{class:'mini',text:'下移条目',disabled:index===active.items.length-1,onclick:()=>mutate(()=>moveResumeItem(active.items,index,index+1))}), // 把重要经历放在前面。
				el('button',{class:'mini danger',text:'删除条目',onclick:()=>{if(window.confirm('删除这个条目？')) mutate(()=>active.items.splice(index,1));}}), // 只删除当前条目。
			]),
		])),
		el('button',{class:'btn',text:'添加条目',onclick:()=>mutate(()=>active.items.push({title:'',meta:'',details:''}))}), // 新条目从空白字段开始。
	]:Object.entries(personal_fields).map(([key,label])=>resumeField(label,document_model.personal[key],(value)=>{document_model.personal[key]=value;change();},{tag:key==='notes'||key==='links'?'textarea':'input',key:'resume-personal-'+key})); // 个人信息单独编辑。
	if(!draft.editor){
		const paper=el('div',{class:'resume-live-paper'}); // 纸面容器整个编辑期间保持挂载。
		const status=el('span',{role:'status'}); // 输入和重绘期间保留预览状态。
		const toolbar=el('div',{class:'resume-paper-tools'}); // 排版控件可单独更新。
		const form=el('aside',{class:'resume-form-pane'}); // 左侧表单排序时只换内部内容。
		const header=el('div'); // 工具栏和可选 PDF 检查结果单独更新。
		const preview=el('section',{class:'resume-preview-pane'},[toolbar,status,paper]); // 右侧保留已加载的 iframe。
		const root=el('div',{},[header,el('div',{class:'resume-studio-grid'},[form,preview])]); // 构造稳定的编辑器骨架。
		draft.editor={root,header,form,paper,status,toolbar,frame:null}; // 渲染时只更新对应区域。
		if(typeof ResizeObserver==='function'){
			draft.editor.observer=new ResizeObserver(([entry])=>{
				const {width,height}=entry.contentRect; // 测量实际的预览视口。
				const scale=Math.min(1,width/811); // 为纸张及滚动条保留宽度。
				if(scale<=0) return; // 隐藏的窄屏预览等待下次测量。
				paper.style.setProperty('--resume-paper-scale',String(scale)); // 两个 iframe 使用相同的缩放。
				paper.style.setProperty('--resume-paper-height',height/scale+'px'); // 纸面内部滚动。
			});
			draft.editor.observer.observe(paper); // 仅在创建骨架时注册一次。
		}
	}
	const {root,header,form,toolbar}=draft.editor; // 复用已挂载的编辑器。
	draft.statusNode=el('span',{class:'resume-save-status',role:'status',text:draft.saveLabel??'已保存'}); // 持续显示当前保存状态。
	draft.pdfReportNode=draft.pdfReport?el('details',{open:true,class:'resume-original'},[
		el('summary',{text:draft.pdfReport.hasTextLayer?'PDF 提取文字（请核对顺序）':'PDF 未读到文字层'}), // 提供可核对的实际阅读顺序。
		el('pre',{text:draft.pdfReport.text}), // PDF 提取结果始终以文本显示。
	]):null;
	draft.recovery=el('button',{class:'btn',text:'另存副本',hidden:!draft.saveFailed,onclick:()=>createOrImportResume(()=>postJson('/api/resume/mine',{title:('副本 '+draft.title).slice(0,40),layout:draft.layout,document:draft.document,originalMarkdown:draft.originalMarkdown,source:'copy'}))}); // 写入冲突时保留两份独立草稿。
	root.className='resume-studio'+(draft.mobilePreview?' resume-mobile-preview':''); // 窄屏切换不用重建预览。
	root.inert=Boolean(draft.deleting); // 状态写入期间暂停正文交互。
	header.replaceChildren(...[
		el('div',{class:'resume-studio-bar'},[
			el('button',{class:'btn',text:'返回我的简历',onclick:()=>closeResumeEditor(draft)}), // 退出前保存待写入内容。
			resumeField('简历名称',draft.title,(value)=>{draft.title=value;change();},{key:'mine-title',maxlength:40}), // 简历名称独立于纸面姓名。
			draft.statusNode, // 保留可读的状态提示。
			el('button',{class:'btn',text:'保存',onclick:()=>saveDraft(draft)}), // 保存失败后可主动重试。
			draft.recovery, // 恢复编辑内容时不覆盖其他窗口。
			el('button',{class:'btn primary',text:'导出 PDF',disabled:document_model.sampleDraft,onclick:async(event)=>{ // 核对完成后导出当前编辑快照。
				const button=event.currentTarget; // 锁住当前导出按钮。
				button.disabled=true; // 防止重复启动打印。
				button.textContent='导出中…'; // 显示浏览器正在生成 PDF。
				try{await downloadExport({document:document_model,layout:draft.layout,title:draft.title,format:'pdf',filename:draft.title.trim()||'简历'});}catch(error){toast(error.message,true);} // 导出失败时保留所有内容。
				finally{button.disabled=false;button.textContent='导出 PDF';} // 允许再次导出。
			}}),
		]),
	el('div',{class:'toolbar resume-studio-management'},[
		el('details',{class:'resume-advanced',open:draft.exportToolsOpen,ontoggle:(event)=>{draft.exportToolsOpen=event.currentTarget.open;}},[
			el('summary',{text:'导出检查'}), // PDF 文字检查属于辅助操作。
			el('button',{class:'btn',text:draft.checking?'检查中…':'检查 PDF 文字',disabled:draft.checking,onclick:async()=>{
				const revision=draft.revision; // 只显示本次检查对应的版本。
				draft.checking=true; // 阻止重复打印。
				draft.pdfReport=null; // 清除上次结果。
				render(); // 显示检查状态。
				try{
					const report=await postJson('/api/resume/export',{document:document_model,layout:draft.layout,title:draft.title,format:'check'}); // 读取实际 PDF 的文字层。
					if(draft.revision===revision) draft.pdfReport=report; // 内容变化时不展示旧结果。
				}catch(error){toast(error.message,true);} // 检查失败保留正文。
				finally{draft.checking=false;if(mineEditing===draft) render();} // 释放打印状态。
			}}),
		]),
		el('button',{class:'btn',text:'归档',disabled:draft.deleting||resume_move_busy,onclick:(event)=>moveResumeCard(draft,'archive',event.currentTarget)}), // 保留当前已保存稿。
		el('button',{class:'btn resume-delete',text:'删除简历',disabled:draft.deleting||resume_move_busy,onclick:(event)=>moveResumeCard(draft,'delete',event.currentTarget)}), // 继续提供明显的删除入口。
	]),
	draft.jobTarget?el('div',{class:'toolbar'},[ // 在编辑器直接返回当前岗位。
		el('span',{text:'定向岗位 '+[draft.jobTarget.company,draft.jobTarget.title,draft.jobTarget.city].filter(Boolean).join(' / ')}), // 开始编辑时即可确认目标。
		el('button',{class:'btn',text:'打开关联岗位',onclick:()=>openDraftJob(draft)}), // 保存后打开同一个岗位的材料面板。
	]):null,
	document_model.sampleDraft?el('div',{class:'resume-sample-notice'},[ // 示例状态与确认动作一起显示。
		el('p',{text:'示例稿。请将虚构的姓名、联系方式、学校和经历换成真实信息。'}), // 明确列出要核对的内容。
		el('button',{class:'btn',text:'已核对，转为正式稿',disabled:draft.reviewingSample||draft.deleting,onclick:()=>confirmSampleDraft(draft)}), // 核对后解锁导出与投递。
	]):null,
		draft.pdfReportNode, // 当前版本的实际 PDF 文本。
		el('div',{class:'resume-mobile-mode',role:'group','aria-label':'简历编辑与预览'},[
			el('button',{class:'resume-module','aria-pressed':String(!draft.mobilePreview),text:'编辑内容',onclick:()=>{draft.mobilePreview=false;render();}}), // 窄屏下保留切回表单入口。
			el('button',{class:'resume-module','aria-pressed':String(Boolean(draft.mobilePreview)),text:'A4 预览',onclick:()=>{draft.mobilePreview=true;render();window.scrollTo?.(0,0);}}), // 不必滚过整张表单。
		]),
	].filter(Boolean)); // 更新编辑器顶部。
	const workspace_tabs=[['write','内容'],['design','版式'],['check','检查']].map(([key,label])=>el('button',{class:'resume-workspace-tab',type:'button','aria-pressed':draft.workspaceMode===key?'true':'false',text:label,onclick:()=>{draft.workspaceMode=key;render();}})); // 三个模式各自负责一类工作。
	const write_content=[
		el('div',{class:'toolbar resume-form-tools'},[
			el('button',{class:'btn',text:'从我的求职档案填充',onclick:()=>chooseProfileFields(draft)}), // 显式选择资料来源。
			!draft.profileEditor&&(draft.profileLoaded||draft.profileMissing)?el('button',{class:'btn',text:draft.profileMissing?'填写求职档案':'编辑求职档案',onclick:()=>openProfileEditor(draft)}):null, // 需要复用资料时才出现。
			el('button',{class:'btn',text:'添加模块',onclick:()=>mutate(()=>{sections.push({title:'自定义模块',note:'',items:[]});draft.section=sections.length-1;})}), // 支持额外章节。
		]),
		draft.profileMissing&&!draft.profileEditor?el('p',{class:'hint-line',text:'你可以直接填写简历，也可以先保存一份求职档案，供其他简历复用。'}):null, // 填档案由用户自行选择。
		renderProfileEditor(draft), // 档案编辑独立于简历保存。
		renderProfilePicker(draft), // 在写入前审核真实资料。
		el('nav',{class:'resume-module-nav','aria-label':'简历模块'},[
			el('button',{class:'resume-module','aria-pressed':draft.section===-1?'true':'false',text:'个人信息',onclick:()=>{draft.section=-1;render();}}), // 从模块返回个人信息。
			module_buttons, // 其余模块依照文档顺序排列。
		]),
		el('div',{class:'resume-fields'},fields), // 当前区域的字段。
		draft.originalMarkdown?el('details',{class:'resume-original'},[el('summary',{text:'查看导入或迁移前的原文'}),el('pre',{text:draft.originalMarkdown})]):null, // 提供无损核对入口。
	].filter(Boolean);
	const design_content=[
		el('section',{class:'resume-mode-panel'},[
			el('h3',{text:'选择简历版式'}),
			el('p',{text:'同一份内容可以切换版式。切换后检查分页和信息顺序，再导出 PDF。'}),
			el('div',{class:'resume-layout-cards'},resume_presets.map((item)=>el('button',{class:'resume-layout-card'+(draft.layout===item.key?' resume-layout-card-active':''),type:'button','aria-pressed':draft.layout===item.key?'true':'false',onclick:()=>{draft.layout=item.key;change();render();}},[
				el('span',{class:'resume-layout-swatch '+item.key,'aria-hidden':'true'}),
				el('b',{text:item.title}),
				el('small',{text:item.key==='clean'?'标准单栏，适合大多数在线投递':item.key==='modern'?'突出项目经历，适合项目导向岗位':'压缩间距，适合内容较多的单页简历'}),
			]))),
			el('div',{class:'resume-design-tip'},[el('b',{text:'版式微调'}),el('p',{text:'字号、行距和页边距可以在右侧预览上方的“排版细节”中调整。'})]),
		]),
	];
	const checks=resumeCheckItems(document_model);
	const check_content=[
		el('section',{class:'resume-mode-panel resume-check-panel'},[
			el('h3',{text:'投递前检查'}),
			el('p',{text:'检查只反馈能从简历本身确认的项目，不替你编造经历或承诺筛选结果。'}),
			el('ul',{class:'resume-check-list'},checks.map((item)=>el('li',{class:item.ok?'resume-check-ok':'resume-check-warning'},[
				el('span',{class:'resume-check-mark','aria-hidden':'true',text:item.ok?'✓':'!'}),
				el('span',{},[el('b',{text:item.label}),el('small',{text:item.detail})]),
			]))),
			el('button',{class:'btn',disabled:draft.checking,text:draft.checking?'正在检查 PDF…':'检查 PDF 实际文字',onclick:()=>checkResumePdf(draft)}),
			draft.pdfReport?el('details',{class:'resume-original'},[el('summary',{text:draft.pdfReport.hasTextLayer?'PDF 文字已提取，可核对顺序':'PDF 没有读到文字层'}),el('pre',{text:draft.pdfReport.text})]):null,
		]),
	];
	form.replaceChildren(el('nav',{class:'resume-workspace-tabs','aria-label':'简历工作区模式'},workspace_tabs),...(draft.workspaceMode==='write'?write_content:draft.workspaceMode==='design'?design_content:check_content)); // 模式切换只更新左栏，A4 预览保持挂载。
	toolbar.replaceChildren(
					el('label',{class:'resume-field'},[
						el('span',{text:'版式'}), // 换版式只更新渲染配置。
						el('select',{class:'select','aria-label':'简历版式',onchange:(event)=>{draft.layout=event.target.value;change();}},[
							...resume_presets.map((item)=>el('option',{value:item.key,text:item.title,selected:draft.layout===item.key})), // 三个主推版式。
							draft.layout==='sidebar'?el('option',{value:'sidebar',text:'深色抬头（旧档案）',selected:true}):null, // 旧档案沿用深色样式。
						]),
					]),
					el('button',{class:'mini',text:'刷新预览',onclick:()=>refreshResumePaper(draft,true)}), // 失败或卡住时直接重新请求。
					el('details',{class:'resume-advanced resume-layout-options',open:draft.layoutToolsOpen,ontoggle:(event)=>{draft.layoutToolsOpen=event.currentTarget.open;}},[
						el('summary',{text:'排版细节'}), // 默认突出选版和查看预览。
						el('div',{class:'toolbar'},[['字号','font',10,18,1],['行距','lineHeight',1.2,2,.05],['页边距 mm','margin',8,26,1]].map(([label,key,min,max,step])=>resumeField(label,document_model.style[key],(value)=>{document_model.style[key]=value;change();},{type:'number',min,max,step}))), // 需要微调时再展开数字字段。
					]),
	); // 更新排版工具栏。
	return root; // 外层渲染保持这棵 DOM 原地。
}


function applyConfirmedFitSuggestions(document_model,actions){
	const fields=[ // 只从可以准确定位的正文中寻找原句。
		[document_model.personal,['target','notes']],
		...document_model.sections.flatMap((section)=>[[section,['note']],...section.items.map((item)=>[item,['title','meta','details']])]),
	];
	for(const action of actions){
		const matches=fields.flatMap(([record,keys])=>keys.filter((key)=>record[key]?.includes(action.before)).map((key)=>[record,key])); // 定位候选字段。
		if(matches.length!==1||matches[0][0][matches[0][1]].split(action.before).length!==2){
			throw new Error('有建议无法唯一定位原句，请取消勾选该项，或复制后手动编辑'); // 避免改到错误的位置。
		}
		const [[record,key]]=matches; // 已确定唯一对应的内容字段。
		record[key]=record[key].replace(action.before,()=>action.after); // 仅在副本中写入确认过的文字。
	}
}

async function createTargetResume(picked,job,result,actions=[]){
	const value=await api('/api/resume/mine/one?id='+encodeURIComponent(picked.id)); // 从保存版本复制，基础稿保持独立。
	if(actions.length&&result.resumeUpdatedAt!==value.updatedAt) throw new Error('简历内容已更新，请重新诊断后再应用建议'); // 建议只能应用在经过诊断的版本。
	if(actions.length) applyConfirmedFitSuggestions(value.document,actions); // 只有明确接受的改动才写入副本。
	return postJson('/api/resume/mine',{title:job?undefined:('定向 '+value.title).slice(0,40),leadKey:job?.key,layout:value.layout,document:value.document,originalMarkdown:value.originalMarkdown,source:'copy'}); // 岗位名称和关联由服务端生成。
}

function renderResume() {
	if(mineEditing&&resume_tab==='mine') return renderResumeEditor(mineEditing); // 编辑器独占简历工作区。
	const navigation=el('div',{class:'resume-view-nav',role:'group','aria-label':'简历页面'},[
		el('button',{class:'resume-module','aria-pressed':resume_tab!=='fit'?'true':'false',text:'简历工作台',onclick:()=>{resume_tab='mine';render();}}), // 返回简历列表。
		el('button',{class:'resume-module','aria-pressed':resume_tab==='fit'?'true':'false',text:'岗位匹配',onclick:()=>{resume_tab='fit';render();}}), // 打开可选的 JD 工具。
	]);
	if(resume_tab!=='fit') return el('div',{},[navigation,renderResumeLibrary()]); // 工作台首页只展示简历主流程。
	const job=fit_job; // 固定本次渲染的岗位上下文。
	const resumes=(mineState?.resumes??[]).filter((item)=>!job||!item.jobTarget||item.jobTarget.key===job.key); // 避免用另一岗位的定向稿当成当前版本。
	const picked=resumes.find((item)=>item.id===active_resume_id)??resumes[0]??null; // 已删除的选择自动回到第一份。
	const target_draft=(mineState?.resumes??[]).find((item)=>job&&item.jobTarget?.key===job.key)??null; // 复用已经针对该岗位创建的草稿。
	const workflow_steps=job?[
		{number:'01',title:'确定岗位',detail:job.city||'已从岗位档案带入',state:'done',action:()=>openLeadDetail(job.key)},
		{number:'02',title:'选择基础简历',detail:picked?.title??'选择已有稿或导入 PDF',state:picked?'done':'current',action:()=>{resume_tab='mine';render();}},
		{number:'03',title:'检查匹配差距',detail:fitResult&&fitResult.id===picked?.id?'已生成依据明确的差距':'需有 JD 与模型配置',state:fitResult&&fitResult.id===picked?.id?'done':'current',action:()=>document.getElementById('resume-fit-section')?.scrollIntoView({behavior:'smooth',block:'start'})},
		{number:'04',title:'编辑岗位版本',detail:target_draft?'已创建独立定向稿':picked?'从基础简历创建副本':'先选择基础简历',state:target_draft?'done':'current',action:async()=>{
			if(!picked) {resume_tab='mine';render();return;}
			if(target_draft){try{const resume=await api('/api/resume/mine/one?id='+encodeURIComponent(target_draft.id));startResumeEditor(resume);}catch(error){toast(error.message,true);}return;}
			const actions=fitResult&&fitResult.id===picked.id?[...fit_checked].map((index)=>fitResult.fit.actions[index]):[];
			await createOrImportResume(()=>createTargetResume(picked,job,fitResult?.id===picked.id?fitResult:null,actions));
		}},
		{number:'05',title:'核对并绑定',detail:'在岗位档案保存实际投递版本',state:'next',action:()=>openLeadDetail(job.key)},
	]:[]; // 只根据已经持久化或明确选中的对象标注进度。
	const flow=job?el('section',{class:'resume-job-flow','aria-label':'岗位简历准备流程'},[
		el('div',{class:'resume-job-flow-head'},[el('div',{},[el('p',{class:'resume-flow-kicker',text:'从岗位到投递版本'}),el('h2',{text:job.company+' · '+job.title}),el('p',{text:'每一步都沿用这条岗位资料和已保存的简历，不会改写原稿。'})]),el('span',{class:'resume-flow-count',text:fitResult&&fitResult.id===picked?.id?'已完成匹配':'准备中'})]),
		el('ol',{class:'resume-flow-steps'},workflow_steps.map((step)=>el('li',{class:'resume-flow-step state-'+step.state},[
			el('button',{class:'resume-flow-action',type:'button',onclick:step.action,'aria-label':step.title+'：'+step.detail},[
				el('span',{class:'resume-flow-number',text:step.number}),el('span',{class:'resume-flow-copy'},[el('b',{text:step.title}),el('small',{text:step.detail})]),el('span',{class:'resume-flow-arrow','aria-hidden':'true',text:step.state==='done'?'✓':'↗'}),
			]),
		]))),
	]):null; // 进度直接来自当前岗位、诊断和定向草稿，不另造流程状态。
  const busy = resumeBusy;

  // ── 二、导入 JD ─────────────────────────────────────────
  const jdSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '导入岗位 JD' }),
      el('span', { text: jdResult ? `已识别 ${jdResult.jd.length} 字` : '截图或粘贴' }),
    ]),
    el('p', { class: 'hint', text: '从招聘页复制一段文字贴进来，或者直接丢一张截图。识别截图需要支持看图的模型（qwen-vl / gpt-4o）。' }),
	el('button',{class:'btn',text:'查看岗位模板',onclick:async()=>{
		const draft=mineEditing; // 避免套用模板时覆盖仍在编辑的简历。
		while(draft&&draft.saved!==draft.revision) if(!await saveDraft(draft)){resume_tab='mine';render();return;} // 保存失败时回到编辑器。
		template_job=job; // 从岗位进入时，该目录生成定向稿。
		suggested_resume_role=job?.resumeDirection??null; // 普通目录不带上次岗位推荐。
		resume_tab='templates'; // 已有 JD 保留在岗位匹配页。
		render(); // 推荐岗位在目录顶部。
	}}),
    el('textarea', {
      class: 'jd-textarea',
      'aria-label': '粘贴岗位 JD',
	  'data-focus-key':'fit-jd', // 更新诊断状态后恢复焦点与光标。
      placeholder: '把岗位职责与任职要求整段贴进来…',
      value: jdInput,
      oninput: (event) => {
        jdInput = event.target.value;
		jdResult=null; // 用户改动正文后必须按新内容识别。
		fitResult=null; // 清除上一条岗位的结果与改写建议。
		fit_checked.clear(); // 改写选择与诊断结果同生命周期。
		if(!event.isComposing) render(); // 输入法组字结束后再更新识别入口。
      },
    }, []),
    el('div', { class: 'toolbar' }, [
      el('button', {
        class: 'btn primary',
        text: busy === 'import' ? '识别中…' : '识别这段文字',
        disabled: Boolean(busy) || !jdInput.trim(),
        onclick: async () => {
		  const submitted=jdInput; // 将响应与发起时的正文绑定。
          resumeBusy = 'import';
          render();
          try {
			const payload=await postJson('/api/jd/import',{text:submitted}); // 解析该次提交快照。
			if(jdInput===submitted) jdResult=payload; // 编辑期间收到旧内容时不覆盖现值。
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
          if(file.size>8*1024*1024) return toast('岗位截图不能超过 8 MB，请压缩后重试',true); // 在读入和 Base64 编码前提示文件上限。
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
  jdSection.id='resume-jd-section'; // 流程入口可直接定位岗位描述。

  // ── 三、对比诊断 ─────────────────────────────────────────
  const fitSection = el('section', { class: 'section' }, [
    el('div', { class: 'section-head' }, [
      el('h2', { text: '对照简历与岗位要求' }),
      el('span', { text: fitResult ? `${fitResult.name} · ${fitResult.model}` : '' }),
    ]),
	  el('p',{class:'hint',text:'选择实际要投递的版本，查看已有优势、缺口和改法。'}), // 说明匹配使用的是实际档案。
    el('div', { class: 'toolbar' }, [
      el('select', {
        class: 'select',
        'aria-label': '用哪份简历诊断',
        onchange: (event) => {
		  active_resume_id=event.target.value; // 记住当前匹配目标。
		  fitResult=null; // 切换简历时清除上一份结果。
		  fit_checked.clear(); // 建议选择也随诊断目标重置。
          render();
        },
      }, resumes.map((item) => el('option', { value: item.id, text: item.title, selected: picked && item.id === picked.id }))),
	  job?el('button',{class:'btn',text:'复制为岗位草稿',disabled:!picked||mineBusy||mineState?.used>=mineState?.limit,onclick:()=>createOrImportResume(()=>createTargetResume(picked,job))}):null, // 手动定向不依赖 AI 或已收录的正文。
      el('button', {
        class: 'btn primary',
        text: busy === 'fit' ? '诊断中…' : '开始诊断',
        disabled: Boolean(busy) || !picked || !jdResult || !aiStatus?.configured,
        title: !jdResult ? '先在上面导入一条 JD' : '对照当前简历与这条 JD',
        onclick: async () => {
		  const target=jdResult; // 固定本次诊断输入。
		  active_resume_id=picked.id; // 回退到首份档案时也记录实际诊断对象。
          resumeBusy = 'fit';
          render();
          try {
		  const payload=await postJson('/api/resume/fit',{resumeId:picked.id,jd:target.jd}); // 诊断选中简历与提交时的 JD。
			if(jdResult===target&&active_resume_id===picked.id){
				fitResult=payload; // 只展示仍匹配当前岗位和简历的诊断。
				fit_checked.clear(); // 新诊断的建议由用户重新确认。
			}
          } catch (error) {
            toast(error.message, true);
          }
          resumeBusy = '';
          render();
        },
      }),
    ]),
	fitResult&&fitResult.id===picked?.id?el('div',{},[
		renderFitPanel(fitResult.fit), // 保持优势、风险和原句改写的完整结果。
		fitResult.fit.actions?.map((action,index)=>action.before&&action.after?el('label',{class:'resume-profile-option'},[
			el('input',{type:'checkbox',checked:fit_checked.has(index),onchange:(event)=>{if(event.target.checked) fit_checked.add(index);else fit_checked.delete(index);}}), // 建议默认均未勾选。
			el('span',{text:'在副本中应用「'+(action.where||action.before)+'」的建议'}), // 每条建议均可独立确认。
		]):null),
		el('button',{class:'btn',text:'复制为岗位定向版',disabled:mineBusy,onclick:()=>{ // 将确认的改动写入独立副本。
			const result=fitResult; // 固定本次操作使用的诊断结果。
			const actions=[...fit_checked].map((index)=>result.fit.actions[index]); // 固定已经同意的建议。
			return createOrImportResume(()=>createTargetResume(picked,job,result,actions)); // 共用定向草稿的保存流程。
		}}),
	]):null, // 结果只显示在自己的档案下。
  ]);
  fitSection.id='resume-fit-section'; // 流程入口可直接定位差距诊断。

	return el('div',{},[navigation,flow,job?el('div',{class:'toolbar resume-job-context'},[
		el('strong',{text:'为 '+[job.company,job.title,job.city].filter(Boolean).join(' / ')+' 准备简历'}), // 页面切换后仍可核对目标岗位。
		el('button',{class:'btn',text:'返回岗位详情',onclick:()=>openLeadDetail(job.key)}), // 回岗位查看已有稿件及投递状态。
	]):null,jdSection,fitSection,aiStatus?.configured?null:aiSetupHint()]); // AI 配置留给需要诊断的人。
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
    const active_view=item.dataset.view==='board'?'jobs':item.dataset.view; // 旧侧栏将岗位池与看板归为同一导航项。
	item.classList.toggle('is-active', active_view === current);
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

	if(current==='resume'&&!mineState&&!mineError){
		appEl.replaceChildren(el('div',{class:'skeleton'},[el('i'),el('i'),el('i')])); // 只等待本机简历目录。
		try{await loadMine();}catch(error){mineError=error.message;} // 保留失败状态供用户重试。
	}
	if(current==='resume'&&resume_tab==='fit'&&!aiStatus) await loadAiStatus(); // 只在使用岗位匹配时读取模型配置。
	if(current==='resume'&&resume_tab==='templates'&&!role_templates&&!role_template_error&&!role_template_request) void loadRoleTemplates().then(render); // 先展示导航与加载状态。

	const scrollTop=window.scrollY??0; // 在表单局部重绘之前记录滚动位置。
	const active=document.activeElement; // 在原字段被替换前保存焦点信息。
	const focusKey=active?.dataset?.focusKey; // 定位重绘后的同一个字段。
	const caret=typeof active?.selectionStart==='number'?active.selectionStart:null; // 记录输入光标。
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

	const editor=mineEditing?.editor; // 工作台预览需要连续挂载。
	if(editor&&editor.root!==view) disposeResumePreview(mineEditing); // 离开编辑页时释放预览。
	if(displayed_view!==current){ // 首次进入和历史导航共用同一个入口。
		view.classList.add('page-arrival'); // 不对简历编辑中的 iframe 重新挂载。
		displayed_view=current; // 同页重绘不重复入场。
	}
	if(appEl.children[0]!==view) appEl.replaceChildren(view); // 不重复挂载同一份预览 iframe。
	if(editor?.root===view&&mineEditing.previewRevision===-1&&!mineEditing.previewRequest) void refreshResumePaper(mineEditing); // 首次挂载后再开始加载。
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

async function correctStage(app,to,undo=false){
  try{
    state=await postJson('/api/events',{type:'stageCorrection',appId:app.id,to,stageVersion:app.stageVersion??0,undo});
    render();
    toast(undo?'已撤销阶段变更':'已更正招聘阶段');
  }catch(error){toast(error.message,true);}
}

/**
 * 视图与地址栏同步。
 *
 * 为什么要有：视图只存在内存里的话，按 Ctrl+R 就会掉回「今天」——
 * 用户正在看岗位池，刷新一下回到首页，等于每次刷新都在丢上下文。
 *
 * 使用 `/jobs` 这样的路径标记当前视图，同时兼容旧版 `#/jobs` 书签。
 * 服务端会把已知页面路径交给同一份应用入口，刷新后仍能进入该视图。
 */
const VIEW_KEYS = ['today', 'board', 'calendar', 'jobs', 'resume', 'funnel', 'interviews', 'daily', 'settings'];

/** 从地址栏读视图；优先旧 hash，再读新路径。未知地址交给默认视图。 */
function viewFromLocation(){
	try{
		const hash=String(globalThis.location?.hash??'').replace(/^#\/?/,'').trim(); // 兼容升级前保存的 hash 链接。
		if(VIEW_KEYS.includes(hash)) return hash;
		const path=String(globalThis.location?.pathname??'/').replace(/^\//,'').trim(); // 新链接用根路径后的视图名。
		return VIEW_KEYS.includes(path)?path:null;
	}catch{
		return null;
	}
}

/** 将当前视图同步到清晰路径；初始化时替换历史，导航时保留后退记录。 */
function syncLocation(view,{replace=false}={}){
	const next='/'+view; // 与服务端白名单页面入口一一对应。
	try{
		if(globalThis.location?.pathname===next&&!globalThis.location?.hash) return; // 已是标准地址时不制造历史。
		if(typeof globalThis.history?.pushState!=='function'){
			if(globalThis.location) globalThis.location.pathname=next; // 简化测试环境的降级处理。
			return;
		}
		if(replace) globalThis.history.replaceState(null,'',next); // 旧 hash 或根地址改为规范路径，不多添一条历史。
		else globalThis.history.pushState(null,'',next); // 用户导航可使用浏览器后退。
	}catch{
		/* 地址栏被限制时不影响页面操作 */
	}
}

function switchView(view, {job}={}) {
  if (!VIEW_KEYS.includes(view)) return;
  if (globalThis.window?.parent && globalThis.window.parent !== globalThis.window) {
	const context=view==='resume'&&job?`?job=${encodeURIComponent(job)}`:''; // 岗位简历流程把岗位编号交给外层地址栏，页面重建后可恢复。
	globalThis.window.parent.postMessage({ type: 'jobdesk:navigate', path: `/${view}${context}` }, '*'); // 嵌入统一外壳时由外层地址栏和历史栈接管模块切换。
	return;
  }
  if (['funnel', 'board', 'interviews'].includes(view) && globalThis.location?.pathname !== `/${view}` && typeof globalThis.location?.assign === 'function') {
	globalThis.location.assign(`/${view}`); // Vue 迁移页面通过完整导航切换入口。
	return;
  }
  current = view;
	syncLocation(view);
  render();
}

globalThis.window?.addEventListener?.('message', (event) => {
	if (event.source !== globalThis.window.parent || event.data?.type !== 'jobdesk:open-add') return;
	document.getElementById('open-add')?.click(); // 统一壳的快捷登记按钮复用旧页面既有登记流程。
});

tabsEl.addEventListener('click', (event) => {
  const item = event.target.closest('[data-view]');
  if (item) switchView(item.dataset.view);
});

// 浏览器前进/后退时按路径切换，旧 hash 链接会立即规范化。
try {
	globalThis.addEventListener?.('popstate',()=>{
		const next=viewFromLocation();
    if (next && next !== current) {
      current = next;
      render();
    }
  });
	globalThis.addEventListener?.('hashchange',()=>{
		const hash=String(globalThis.location?.hash??'').replace(/^#\/?/,'').trim(); // 只接管旧版视图 hash。
		if(!VIEW_KEYS.includes(hash)) return; // 页面内锚点（例如跳到主内容）保持浏览器原生行为。
		syncLocation(hash,{replace:true}); // 旧视图书签改写为新路径。
		if(hash!==current){current=hash;render();}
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
	window.addEventListener?.('beforeunload',(event)=>{ // 在自动保存结束前关闭页面时提醒用户。
		if(!mineEditing||mineEditing.saved===mineEditing.revision) return; // 已保存的文档可直接离开。
		event.preventDefault(); // 请求浏览器确认离开。
		event.returnValue=true; // 兼容需要 returnValue 的浏览器。
	});
  // 刷新后回到原来那一页：地址栏里是什么就渲染什么
	current=viewFromLocation()??current;
	syncLocation(current,{replace:true});

  try {
    state = await api('/api/state');
    interviewSummary = await api('/api/interviews/summary').catch(() => null);
    for (const item of state.directions ?? []) directionLabels.set(item.key, item.label);
    leadsState = await api('/api/leads').catch(() => null);
	if(current==='resume'&&String(globalThis.location?.search??'').includes('job=')) await restoreJobResumeFromLocation(); // 从岗位入口进入的简历流程在重载后接续。
    // AI 状态：拿不到就当没配置（页面会显示引导，而不是报错）
    await loadAiStatus();
    // 画像里的毕业年份决定「默认隐藏哪些届别的岗」；阶段由服务端算好
	await refreshProfileSummary(); // 届别与招聘阶段按本机档案计算。
	await loadMine().catch(()=>{}); // 首页需要判断已有正式稿与实际投递快照是否匹配。
  } catch (error) {
    appEl.replaceChildren(el('div', { class: 'empty', text: `读不到数据：${error.message}` }));
    return;
  }
  render();
}

registerServiceWorker();
boot();
startConnectionWatch();
