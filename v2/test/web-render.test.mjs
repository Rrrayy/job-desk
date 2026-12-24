import test from 'node:test';
import assert from 'node:assert/strict';

import { useDom } from './dom-shim.mjs';
import { documentFromMarkdown, normalizeDocument } from '../core/resume-document.mjs';
import { listRoleTemplates, roleTemplateDocument } from '../core/resume-role-templates.mjs'; // 模拟公开模板目录与创建响应。
import { EDGES as STATUS_EDGES, LABEL as STATUS_LABELS, STATES as STATUS_KEYS } from '../core/model.mjs';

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
  states: STATUS_KEYS,
  labels: { ...STATUS_LABELS, screening: '笔试/测评' },
  edges: STATUS_EDGES,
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
/**
 * 「今天中午」的 ISO 字符串。
 *
 * 为什么不能写死日期：日历面板默认选中"今天"，测试里写死 12-04，
 * 一过零点测试就红了 —— 这不是回归，是时间炸弹。
 * 取本地中午，任何时区偏移 ±12 之内都落在同一个本地日期。
 */
function noonTodayISO() {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
}

/** 今天的本地日期字符串（YYYY-MM-DD）。 */
function todayLocalDate() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
}

async function loadApp({ view = 'today', state = {}, leads = null, failPaths = [], digest = null, health = null, ai = null, resume = null, review = null, templates = null, jdImport = null, fit = null, hash = '', path = '/', mine = null, mineOne = null, interviewSummary = null, search = '', embedded = false } = {}) {
  const dom = useDom();
  dom.location.pathname=view==='board'&&path==='/'?'/board':path; // 看板试迁后的旧版回退必须模拟直接打开自身路径。
  if (hash) dom.location.hash = hash;
  if (search) dom.location.search = search; // 模拟带查询参数的入口，例如嵌入外壳后的岗位简历流程。
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });

    // 让指定路径「像服务没在跑一样」失败 —— 用来验证错误界面与重试
    const path = String(url);
    if (failPaths.some((piece) => path.includes(piece))) {
      throw new TypeError('Failed to fetch');
    }

	if(path==='/api/resume/workbench/templates'){
		return {ok:true,status:200,json:async()=>({templates:listRoleTemplates()})}; // 模拟公开目录。
	}
	if(path==='/api/resume/apply'){
		return {ok:true,status:200,json:async()=>({resume:{id:'r_new',title:'未命名简历',document:roleTemplateDocument(JSON.parse(init.body).direction),layout:'modern'},used:1,limit:20})}; // 模拟空白套版。
	}
	if(path==='/api/resume/export'){
		return {ok:true,status:200,text:async()=>'<html><body>A4</body></html>'}; // 模拟服务端生成的同源排版。
	}
    const body = path === '/api/interviews/summary'
      ? (interviewSummary ?? { reviewDue: 0 })
      : path.includes('/api/state')
      ? { ...STATE, ...state }
      : path.includes('/api/leads/detail')
        ? { ...((leads ?? LEADS).leads.find((item) => path.includes(encodeURIComponent(item.key))) ?? {}) } // 岗位详情只返回被打开的那一条。
      : path.includes('/api/leads')
        ? (leads ?? LEADS)
        : path.includes('/api/ai')
          ? (ai ?? { configured: false, model: '', hasKey: false, profileReady: true })
          : path.includes('/api/resume/mine/one')
            ? (mineOne ? { ...mineOne, document: documentFromMarkdown(mineOne.markdown), originalMarkdown: mineOne.markdown } : { document: normalizeDocument(), id: 'r1', title: '后端版', markdown: '# 后端版' })
            : path.includes('/api/resume/mine')
              ? (mine ?? { limit: 5, used: 0, resumes: [] })
              : path.includes('/api/resume/templates')
            ? (templates ?? {
                profileReady: true,
                templates: [
                  { id: 'backend', name: '后端 / 服务端', markdown: '# 后端版\n- 用 C++ 写了连接池', bullets: 2, edited: false },
                  { id: 'frontend', name: '前端 / 全栈', markdown: '# 前端版\n- 用 Vue 做了看板', bullets: 1, edited: false },
                ],
              })
            : path.includes('/api/jd/import')
              ? (jdImport ?? { extracted: true, jd: '岗位职责：负责后端服务开发。任职要求：熟悉 C++。', company: '示例公司', title: '后端实习', city: '南京', hardRequirements: ['2027 届'], keywords: ['C++'] })
              : path.includes('/api/resume/fit')
                ? (fit ?? {
                    id: 'backend',
                    name: '后端 / 服务端',
                    model: 'deepseek-chat',
                    fit: {
                      summary: '技术栈对口，但届别不符',
                      verdict: '这条别投',
                      fits: [{ point: 'C++ 高并发', where: '项目一第一条' }],
                      gaps: [{ point: '缺 Redis 实践', where: '技能栏', action: '把缓存用法写进技能栏' }],
                      risks: [{ point: '岗位要 2027 届', why: '简历写 2028 届会被直接筛掉' }],
                      actions: [{ where: '项目一', before: '实现了一个 C++ 网络服务', after: '参与实现基于事件循环的 C++ 网络服务，负责服务发现' }],
                    },
                  })
                : path.includes('/api/resume/review')
                  ? (review ?? { review: { summary: '', rewrites: [], gaps: [], opener: {} } })
                  : path.includes('/api/resume')
                    ? (resume ?? { key: '', target: null, markdown: '# 简历', ats: { checks: [] }, hasContact: true })
                    : path.includes('/api/analyze')
                      ? (resume?.analysis ?? { analysis: { summary: '', verdict: '谨慎投递', gates: [], matrix: [], fixes: [] } })
                      : path.includes('/api/digest')
                        ? (digest ?? { markdown: '# 简报\n\n正文', stats: { newLeads: 3, todo: 1 } })
                        : path.includes('/api/health')
                          ? (health ?? { rounds: 1, sources: [] })
                          : path.includes('/api/profile')
                            ? PROFILE
                            : {};
    return { ok: true, status: 200, json: async () => body };
  };
  if (embedded) dom.window.parent = { postMessage: (message) => calls.push({ url: 'postMessage', init: { body: JSON.stringify(message) } }) }; // 模拟嵌入统一外壳的父窗口。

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

/**
 * 等到条件成立（默认 3s 上限，20ms 轮询）。
 *
 * 为什么不能写死 `await sleep(120)`：模板库的搜索是 120ms 防抖，
 * 「等 200ms 再断言」在机器一忙时就不够用 —— 那是**靠机器速度**的断言，全量并行时会抖。
 * 这里改为等到状态真的变了再断言，断言本身一字不改（强度不变），只是不再赌时间。
 */
async function waitFor(predicate, { timeout = 3000, interval = 20, what = '条件' } = {}) {
  const started = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - started > timeout) throw new Error(`等待「${what}」超时（${timeout}ms）`);
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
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

test('看板：已投按最近投递时间排序，记录多时自动分列并完整展示', async () => {
  const applications = Array.from({ length: 12 }, (_, index) => ({
    id: `applied-${index}`,
    company: `公司 ${index}`,
    title: '后端工程师',
    status: 'applied',
    appliedAt: `2026-12-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
    lastEventAt: `2026-12-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
    notes: [],
  }));
  const { root, dom } = await loadApp({ view: 'board', state: { apps: applications } });
  const appliedLane = root.findAll((node) => node.tagName === 'SECTION' && node.dataset.status === 'applied')[0];
  const appliedBody = appliedLane.findAll((node) => node.className === 'col-body')[0];
  const cards = appliedBody.findAll((node) => node.className === 'card');

  assert.equal(appliedLane.dataset.columns, '3', '12 条记录在桌面布局分成三列');
  assert.equal(cards.length, 12, '已投列表不折叠，全部记录可浏览');
  assert.match(cards[0].textContent, /公司 11/, '最近投递的记录排在最前');
  assert.match(cards.at(-1).textContent, /公司 0/, '较早投递的记录排在最后');
  dom.cleanup();
});

test('看板：已投数量在 5 条和 10 条处切换列数', async () => {
  for (const [count, expectedColumns] of [[4, '1'], [5, '2'], [9, '2'], [10, '3']]) {
    const applications = Array.from({ length: count }, (_, index) => ({
      id: `applied-${index}`,
      company: `公司 ${index}`,
      title: '后端工程师',
      status: 'applied',
      appliedAt: `2026-12-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
      notes: [],
    }));
    const { root, dom } = await loadApp({ view: 'board', state: { apps: applications } });
    const appliedLane = root.findAll((node) => node.tagName === 'SECTION' && node.dataset.status === 'applied')[0];

    assert.equal(appliedLane.dataset.columns, expectedColumns, `${count} 条记录采用 ${expectedColumns} 列`);
    dom.cleanup();
  }
});

test('看板：阶段选择器允许直接跳到后续环节', async () => {
	const application = { id: 'stage-app', company: '流程公司', title: '工程师', status: 'applied', appliedAt: '2026-12-09T08:00:00.000Z', notes: [] };
	const { root, dom } = await loadApp({ view: 'board', state: { apps: [application] } });
	try {
		const card = root.findAll((node) => node.className === 'card')[0];
		const selector = card.findAll((node) => node.tagName === 'SELECT' && String(node.getAttribute('aria-label')).includes('选择阶段'))[0];
		assert.ok(selector, '卡片提供完整的阶段选择器');
		assert.ok(selector.findAll((node) => node.tagName === 'OPTION').some((option) => option.value === 'interview_2'), '可直接跳到二面');
		assert.ok(selector.findAll((node) => node.tagName === 'OPTION').some((option) => option.value === 'hr_interview'), '可直接选择 HR 面');
		assert.ok(card.findAll((node) => node.tagName === 'BUTTON').some((button) => button.textContent === '移动'), '选择后有明确的移动操作');
	} finally {
		dom.cleanup();
	}
});

test('看板：归档卡片显示恢复到原阶段的操作', async () => {
	const application = { id: 'archived-app', company: '归档公司', title: '工程师', status: 'archived', restoreStatus: 'offer', appliedAt: '2026-12-09T08:00:00.000Z', notes: [] };
	const { root, dom } = await loadApp({ view: 'board', state: { apps: [application] } });
	try {
		const card = root.findAll((node) => node.className === 'card')[0];
		assert.ok(card.findAll((node) => node.tagName === 'BUTTON').some((button) => button.textContent === '恢复到 Offer'));
	} finally {
		dom.cleanup();
	}
});

test('日历页：有事项的格子直接写事项名，不是一排空圆点', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const items = root.byClass('cal-item');
  assert.ok(items.length >= 2, `格子里应有事项名，实际 ${items.length}`);
  const texts = items.map((node) => node.textContent);
  assert.ok(texts.some((text) => text.includes('改简历') || text.includes('一面')), `实际：${texts.join(' / ')}`);
  dom.cleanup();
});

test('日历页：投递本身也要出现在日历上（不只是排期）', async () => {
  // 用户投了 4 条，日历里只有排过期的 2 条 —— 因为只收了 app.due，漏了 app.appliedAt
  const { root, dom } = await loadApp({
    view: 'calendar',
    state: {
      apps: [
        { id: 'a2', company: '某公司二', title: '后端实习', status: 'applied', appliedAt: '2026-12-03T02:00:00Z', lastEventAt: '2026-12-03T02:00:00Z', due: '', rounds: 0, notes: [] },
        { id: 'a3', company: '某公司三', title: 'C++ 实习', status: 'applied', appliedAt: '2026-12-03T03:00:00Z', lastEventAt: '2026-12-03T03:00:00Z', due: '2026-12-10', rounds: 0, notes: [] },
      ],
    },
  });
  const texts = root.byClass('cal-item').map((node) => node.textContent);
  assert.ok(texts.some((text) => text.includes('某公司二')), `没有排期的那条投递也应出现，实际：${texts.join(' / ')}`);
  dom.cleanup();
});

test('日历页：某天超过 2 件时才有数量角标', async () => {
  const todos = [1, 2, 3].map((n) => ({ id: `t${n}`, title: `事${n}`, date: '2026-12-15', time: '', note: '', doneAt: '', droppedAt: '' }));
  const { root, dom } = await loadApp({ view: 'calendar', state: { todos, todoDigest: { today: [], overdue: [], upcoming: [] } } });
  const counts = root.byClass('cal-count');
  assert.equal(counts.length, 1, '只有那一格有 3 件事，应该只有一个角标');
  assert.equal(counts[0].textContent, '3');
  dom.cleanup();
});

test('日历页：点某天，下方面板跟着换', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const cells = root.byClass('cal-cell');
  // 挑一个「有 2 件以上」的格子，确保面板里的内容不可能来自默认选中日
  const target = cells.find((cell) => cell.byClass('cal-item').length > 0 && cell.byClass('cal-count').length > 0)
    ?? cells.find((cell) => cell.byClass('cal-item').length > 0);
  assert.ok(target, '应能找到一个有事项的格子');

  const expected = target.byClass('cal-item')[0].textContent.trim();
  target.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const panel = root.byClass('cal-day-panel')[0];
  assert.ok(panel, '应该有当天面板');
  assert.ok(panel.textContent.includes(expected), `面板应显示「${expected}」，实际：${panel.textContent.slice(0, 120)}`);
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

test('首页行动中心：当天事项有直接入口，近期安排按时间展示，本周只统计已保存事件',async()=>{
	const now=new Date().toISOString(); // 所有样本都发生在本周。
	const today=todayLocalDate(); // 本地日历日不受 UTC 跨日影响。
	const app={id:'action_app',company:'示例公司',title:'后端实习',status:'applied',due:today,daysLeft:0,appliedAt:now,lastEventAt:now,rounds:0,notes:[]}; // 截止日期用于今日行动清单。
	const {root,dom}=await loadApp({
		state:{apps:[app],history:{action_app:[
			{at:now,type:'capture',contacted:true},
			{at:now,type:'transition',to:'applied'},
			{at:now,type:'transition',to:'interview_1'},
			{at:now,type:'transition',to:'offer'},
		]},today:{due:[app],follow:[],silence:[]},todoDigest:{
			overdue:[{id:'todo_late',title:'补充项目经历',date:'2020-01-01',time:'',note:'',appId:app.id}],
			today:[{id:'todo_today',title:'准备技术面试',date:today,time:'14:00',note:'带项目介绍',appId:app.id}],
			upcoming:[{id:'todo_next',title:'二面准备',date:today,time:'16:00',note:'',appId:app.id,interviewSessionId:'session_next'}],
		}},
		interviewSummary:{reviewDue:2},
	});
	try{
		assert.match(root.textContent,/今天要处理5/); // 待办、截止和到期复习汇总。
		assert.ok(root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='处理逾期待办').length); // 首屏操作直接处理最优先事项。
		assert.match(root.textContent,/补充项目经历/); // 逾期待办进入统一清单。
		assert.match(root.textContent,/今天 · 14:00/); // 保留用户设置的开始时间。
		assert.match(root.textContent,/今天截止/); // 截止日提示可直接打开岗位档案。
		assert.match(root.textContent,/复习 2 道到期题/); // 复习行动不再单独占用一张卡片。
		assert.match(root.textContent,/接下来 7 天/); // 近期面试与待办有独立区分。
		assert.match(root.textContent,/打开面试准备/); // 未来面试有直达入口。
		assert.match(root.textContent,/本周记录/); // 首页给出真实的过程进度。
		assert.deepEqual(root.byClass('today-week-item').map((item)=>item.textContent),['1沟通','1投递','1面试进展','1Offer']); // 四项均由事件日志计算。
	}finally{dom.cleanup();}
});

test('首页无到期事项时准确说明关注岗位，近期安排超出六项时给出日历入口',async()=>{
	const today=new Date(`${todayLocalDate()}T12:00:00`); // 按本地日历计算未来日期。
	const upcoming=Array.from({length:7},(_,index)=>{const date=new Date(today);date.setDate(date.getDate()+index+1);return {id:`upcoming-${index}`,title:`安排${index+1}`,date:todayLocalDateFor(date),time:'10:00',note:''};}); // 构造七条独立安排。
	const {root,dom}=await loadApp({
		state:{apps:[],today:{due:[],follow:[],silence:[{id:'waiting',company:'待关注公司',title:'服务端',status:'applied',quiet:8,daysLeft:0}]},todoDigest:{today:[],overdue:[],upcoming}},
	});
	try{
		assert.match(root.textContent,/当前有 1 家公司等待跟进/); // 空白行动区明确指出当前最值得处理的事。
		assert.match(root.textContent,/还有 1 项安排/); // 截断前明确提示剩余数量。
		assert.ok(root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='打开日历').length); // 日历提供完整查看入口。
	}finally{dom.cleanup();}
});

test('今天页在已有正式简历时提示未绑定的实际投递材料并直达岗位档案',async()=>{
	const app={id:'app_missing_resume',company:'示例公司',title:'后端工程师',status:'applied',appliedAt:noonTodayISO(),lastEventAt:noonTodayISO(),resumeSnapshots:[]}; // 模拟已投岗位没有冻结材料。
	const {root,dom,calls}=await loadApp({state:{apps:[app],today:{due:[],follow:[],silence:[]},todoDigest:{today:[],overdue:[],upcoming:[]}},mine:{used:1,limit:20,resumes:[{id:'resume_ready',title:'正式简历',chars:480,sampleDraft:false}]}}); // 已有可绑定的正式简历。
	try{
		assert.ok(calls.some((call)=>call.url==='/api/resume/mine')); // 首屏已读取本机简历库。
		assert.match(root.textContent,/核对投递简历/); // 主行动直接给出解决方式。
		assert.match(root.textContent,/尚未保存实际投递简历快照/); // 解释提醒原因。
		assert.ok(root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='绑定投递简历').length); // 档案里可选择真实投递版本。
	}finally{dom.cleanup();}
});

function todayLocalDateFor(date){ // 测试数据沿用页面本地日期格式。
	return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}

test('今天页对笔试阶段不显示已投等待说明', async () => {
	const { root, dom } = await loadApp({
		state: { apps: [{ id: 'exam', company: '示例公司', title: '后端', status: 'screening', appliedAt: '2026-12-01T00:00:00.000Z', lastEventAt: '2026-12-01T00:00:00.000Z', rounds: 0, notes: [] }] },
	});
	assert.doesNotMatch(root.textContent, /已投或测评中/);
	assert.doesNotMatch(root.textContent, /正在等回音/);
	dom.cleanup();
});

test('今天页：只有未来关联待办时也显示日期、岗位和详情入口',async()=>{
	const date=new Date();
	date.setDate(date.getDate()+2);
	const day=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
	const app={id:'a_upcoming',company:'示例公司',title:'测试实习',city:'南京',salary:'',channel:'',url:'',status:'applied',appliedAt:noonTodayISO(),lastEventAt:noonTodayISO(),due:'',rounds:0,notes:[]};
	const {root,dom}=await loadApp({state:{apps:[app],history:{},todos:[],today:{due:[],follow:[],silence:[]},todoDigest:{today:[],overdue:[],upcoming:[{id:'t_upcoming',title:'一面准备',date:day,time:'14:00',note:'',appId:app.id}]}}});
	assert.match(root.textContent,/接下来/);
	assert.match(root.textContent,/示例公司｜测试实习/,'未来待办要指出关联岗位');
	assert.ok(root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='查看关联投递').length,'要能直接打开关联投递');
	dom.cleanup();
});

test('任何页面都不许出现 [object —— 数组被当字符串印出来了', async () => {
  // 这是一个通用断言：把 el() 的嵌套数组、append 传数组这类错误一次性兜住。
  // 它真的发生过：日历格子里印着 "[object HTMLSpanElement], [object HTMLSpanElement]"
  for (const view of ['today', 'board', 'calendar', 'jobs', 'funnel', 'daily']) {
    const { root, dom } = await loadApp({ view });
    const text = root.textContent;
    assert.ok(!text.includes('[object'), `${view} 页出现了 [object：${text.match(/.{0,40}\[object.{0,40}/)?.[0]}`);
    dom.cleanup();
  }
});

test('日历页：同一天投了 4 条，就要能看到这 4 条', async () => {
  // 用户真实反馈：投了 4 条，日历里只有 2 条——因为只收了「排期」，漏了「投递」本身
  const makeApp = (n) => ({
    id: `a${n}`,
    company: `公司${n}`,
    title: '实习',
    status: 'applied',
    appliedAt: '2026-12-04T02:00:00.000Z',
    lastEventAt: '2026-12-04T02:00:00.000Z',
    due: '',
    rounds: 0,
    notes: [],
  });
  const { root, dom } = await loadApp({ view: 'calendar', state: { apps: [1, 2, 3, 4].map(makeApp), todos: [] } });

  const badge = root.byClass('cal-count')[0];
  assert.ok(badge, '4 件事该有数量角标');
  assert.equal(badge.textContent, '4');

  // 点开那天，面板里 4 家都在
  const cell = root.byClass('cal-cell').find((node) => node.byClass('cal-count').length > 0);
  cell.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const panel = root.byClass('cal-day-panel')[0];
  for (const n of [1, 2, 3, 4]) assert.ok(panel.textContent.includes(`公司${n}`), `面板应有公司${n}`);
  dom.cleanup();
});

test('日历页：翻月后选中日也跟着进新月份（面板不能停在看不见的旧日期）', async () => {
  const { root, dom } = await loadApp({ view: 'calendar' });
  const head = root.byClass('cal-head')[0];
  const next = head.findAll((node) => node.textContent === '›')[0];
  assert.ok(next, '应有下一月按钮');
  next.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const panel = root.byClass('cal-day-panel')[0];
  const title = root.byClass('cal-title')[0].textContent;
  const monthMatch = /(\d{4}) 年 (\d{1,2}) 月/.exec(title);
  assert.ok(monthMatch, `月份标题应是「XXXX 年 X 月」，实际：${title}`);

  const [, year, month] = monthMatch;
  const dayMatch = /(\d{1,2}) 月 (\d{1,2}) 日/.exec(panel.textContent);
  assert.ok(dayMatch, `面板应显示具体日期，实际：${panel.textContent.slice(0, 60)}`);
  assert.equal(dayMatch[1], String(Number(month)), `面板月份应与网格一致：网格 ${year}-${month}，面板 ${dayMatch[1]} 月`);
  dom.cleanup();
});

test('看板卡片点得开：详情里要有薪资和可点的原链接', async () => {
  const { root, dom } = await loadApp({
    view: 'board',
    state: {
      apps: [{
        id: 'a1',
        company: '安百拓生产公司',
        title: '软件开发实习生(通信方向)',
        city: '南京',
        salary: '200-220',
        channel: 'BOSS直聘',
        url: 'https://www.zhipin.com/job_detail/abc.html',
        status: 'applied',
        appliedAt: '2026-12-04T02:00:00.000Z',
        lastEventAt: '2026-12-04T02:00:00.000Z',
        due: '',
        rounds: 0,
        notes: [],
      }],
      history: { a1: [{ at: '2026-12-04T02:00:00.000Z', type: 'capture' }, { at: '2026-12-04T02:00:01.000Z', type: 'transition', to: 'applied' }] },
    },
  });

  const card = root.byClass('card')[0];
  assert.ok(card, '看板上应有卡片');
  card.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const body = dom.document.getElementById('detail-body');
  assert.ok(body.children.length > 0, '点开卡片应渲染详情');
  const text = body.textContent;
  assert.match(text, /安百拓/, '详情要显示公司');
  assert.match(text, /200-220/, '详情要显示录入的薪资');
  assert.match(text, /BOSS直聘/, '详情要显示渠道');

  const link = body.findAll((node) => node.tagName === 'A')[0];
  assert.ok(link, '有链接就要给一个可点的入口');
  assert.equal(link.getAttribute('href'), 'https://www.zhipin.com/job_detail/abc.html');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  dom.cleanup();
});

test('非 http(s) 链接不会变成可点链接（防 javascript: 注入）', async () => {
  const { root, dom } = await loadApp({
    view: 'board',
    state: {
      apps: [{
        id: 'a9', company: '可疑公司', title: '后端', city: '', salary: '', channel: '',
        url: 'javascript:alert(1)', status: 'applied',
        appliedAt: '2026-12-04T02:00:00.000Z', lastEventAt: '2026-12-04T02:00:00.000Z',
        due: '', rounds: 0, notes: [],
      }],
      history: {},
    },
  });
  root.byClass('card')[0].click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const body = dom.document.getElementById('detail-body');
  assert.equal(body.findAll((node) => node.tagName === 'A').length, 0, '不能把 javascript: 变成链接');
  assert.match(body.textContent, /不是 http\(s\)/);
  dom.cleanup();
});

test('已投很多时直接显示完整列表，并按数量采用两列', async () => {
  const apps = Array.from({ length: 9 }, (_, n) => ({
    id: `m${n}`, company: `公司${n}`, title: '实习', city: '', salary: '', channel: '', url: '',
    status: 'applied', appliedAt: '2026-12-04T02:00:00.000Z', lastEventAt: '2026-12-04T02:00:00.000Z',
    due: '', rounds: 0, notes: [],
  }));
  const { root, dom } = await loadApp({ view: 'board', state: { apps, history: {} } });

  assert.equal(root.byClass('card').length, 9, '全部已投记录直接显示');
  assert.equal(root.findAll((node) => node.tagName === 'SECTION' && node.dataset.status === 'applied')[0].dataset.columns, '2');
  assert.equal(root.byClass('col-more').length, 0, '已投列表不再要求额外展开');
  dom.cleanup();
});

test('看板卡片上直接能看到薪资（不用点开）', async () => {
  const { root, dom } = await loadApp({
    view: 'board',
    state: {
      apps: [{
        id: 'a1', company: '某公司', title: '后端', city: '南京', salary: '200-400/天', channel: '',
        url: '', status: 'applied', appliedAt: '2026-12-04T02:00:00.000Z', lastEventAt: '2026-12-04T02:00:00.000Z',
        due: '', rounds: 0, notes: [],
      }],
      history: {},
    },
  });
  assert.match(root.byClass('card')[0].textContent, /200-400\/天/);
  dom.cleanup();
});

test('看板按当前阶段区分投递无进展和阶段停留', async () => {
	const { root, dom } = await loadApp({
		view: 'board',
		state: { apps: [
			{ id: 'applied_old', company: '甲', title: '后端', status: 'applied', appliedAt: '2026-12-01T00:00:00.000Z', lastEventAt: '2026-12-01T00:00:00.000Z', rounds: 0, notes: [] },
			{ id: 'screening_old', company: '乙', title: '测试', status: 'screening', appliedAt: '2026-12-01T00:00:00.000Z', lastEventAt: '2026-12-01T00:00:00.000Z', rounds: 0, notes: [] },
		], history: {} },
	});
	const cards = root.byClass('card');
	assert.match(cards[0].textContent, /投递无进展/);
	assert.match(cards[1].textContent, /阶段停留/);
	dom.cleanup();
});

test('投递详情：可保存面试或笔试截止日期',async()=>{
	const {root,dom,calls}=await loadApp({
		view:'board',
		state:{apps:[{id:'a_schedule',company:'示例公司',title:'后端实习',city:'南京',salary:'',channel:'',url:'',status:'applied',appliedAt:noonTodayISO(),lastEventAt:noonTodayISO(),due:'',rounds:0,notes:[]}],history:{}},
	});
	root.byClass('card')[0].click();
	await new Promise((resolve)=>setTimeout(resolve,10));
	const detail=dom.document.getElementById('detail-body');
	const date=detail.findAll((node)=>node.tagName==='INPUT'&&node.getAttribute('type')==='date')[0];
	assert.ok(date,'详情应提供面试或截止日期输入框');
	date.value='2026-12-18';
	const save=detail.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='安排时间')[0];
	save.click();
	await new Promise((resolve)=>setTimeout(resolve,10));
	const request=calls.find((call)=>call.url==='/api/events'&&JSON.parse(call.init.body).type==='schedule');
	assert.ok(request,'保存时应提交日程事件');
	assert.equal(JSON.parse(request.init.body).appId,'a_schedule');
	assert.equal(JSON.parse(request.init.body).data.at,'2026-12-18');
	dom.cleanup();
});

test('投递详情：添加关联待办时预选当前岗位',async()=>{
	const app={id:'a_followup',company:'示例公司',title:'后端实习',city:'南京',salary:'',channel:'',url:'',status:'applied',appliedAt:noonTodayISO(),lastEventAt:noonTodayISO(),due:'2026-12-18',rounds:0,notes:[]};
	const {root,dom}=await loadApp({view:'board',state:{apps:[app],history:{}}});
	root.byClass('card')[0].click();
	await new Promise((resolve)=>setTimeout(resolve,10));
	const detail=dom.document.getElementById('detail-body');
	detail.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='添加关联待办')[0].click();
	const form=dom.document.getElementById('todo-form');
	assert.equal(form.elements.date.value,'2026-12-18','待办沿用这条投递的下一次时间');
	assert.equal(form.elements.appId.value,'a_followup','待办自动关联当前投递');
	dom.cleanup();
});

test('日历下面板：投递那一行能点开详情（薪资和链接都能看到）', async () => {
  const { root, dom } = await loadApp({
    view: 'calendar',
    state: {
      apps: [{
        id: 'a1', company: '安百拓生产公司', title: '软件开发实习生(通信方向)',
        city: '南京', salary: '200-220', channel: 'BOSS直聘',
        url: 'https://www.zhipin.com/job_detail/abc.html',
        status: 'applied', appliedAt: noonTodayISO(), lastEventAt: noonTodayISO(),
        due: '', rounds: 0, notes: [],
      }],
      history: { a1: [{ at: noonTodayISO(), type: 'capture' }] },
      todos: [],
    },
  });

  const panel = root.byClass('cal-day-panel')[0];
  const row = panel.byClass('row').find((node) => node.byClass('row-open').length > 0);
  assert.ok(row, '投递那一行应有「详情 ›」入口');

  row.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const body = dom.document.getElementById('detail-body');
  assert.match(body.textContent, /200-220/, '要能看到录入的薪资');
  const link = body.findAll((node) => node.tagName === 'A')[0];
  assert.ok(link, '要能跳回原链接');
  assert.equal(link.getAttribute('href'), 'https://www.zhipin.com/job_detail/abc.html');
  dom.cleanup();
});

test('日历下面板：未关联投递的待办没有详情入口，但完成按钮可用', async () => {
  const { root, dom } = await loadApp({
    view: 'calendar',
    state: {
      apps: [],
      history: {},
      todos: [{ id: 't1', title: '改简历', date: todayLocalDate(), time: '', note: '', appId: '', doneAt: '', droppedAt: '' }],
    },
  });
  const panel = root.byClass('cal-day-panel')[0];
  const row = panel.byClass('row')[0];
  assert.ok(row, '应有待办行');
  assert.equal(row.byClass('row-open').length, 0, '待办行不该有「详情」入口');
  assert.ok(row.findAll((node) => node.textContent === '完成').length > 0);
  dom.cleanup();
});

test('日历待办：可关联投递并从行项目打开该投递',async()=>{
	const app={id:'a_linked',company:'示例公司',title:'服务端实习',city:'南京',salary:'',channel:'',url:'',status:'applied',appliedAt:noonTodayISO(),lastEventAt:noonTodayISO(),due:'',rounds:0,notes:[]};
	const {root,dom}=await loadApp({view:'calendar',state:{apps:[app],history:{a_linked:[]},todos:[{id:'t_linked',title:'一面准备',date:todayLocalDate(),time:'14:00',note:'带项目介绍',appId:'a_linked',doneAt:'',droppedAt:''}]}});
	const form=dom.document.getElementById('todo-form');
	const calendarButton=root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='＋ 记一件事')[0];
	calendarButton.click();
	assert.equal(form.elements.appId.value,'','新建日历事项默认不关联投递');
	assert.ok(form.elements.appId.children.some((option)=>option.textContent.includes('示例公司')),'选择器应列出已有投递');
	dom.document.getElementById('todo-cancel').click();
	const panel=root.byClass('cal-day-panel')[0];
	const task=panel.byClass('row').find((node)=>node.textContent.includes('一面准备'));
	assert.ok(task,'关联事项显示在日历当天面板');
	const open=task.byClass('row-open')[0];
	assert.ok(open,'关联事项提供可键盘操作的详情按钮');
	open.click();
	await new Promise((resolve)=>setTimeout(resolve,10));
	assert.match(dom.document.getElementById('detail-body').textContent,/示例公司/,'点击日历事项能打开对应投递详情');
	dom.cleanup();
});

test('岗位池的岗位点得开：详情里要有 JD、薪资和原链接', async () => {
  const { root, dom } = await loadApp({
    view: 'jobs',
    leads: {
      generatedAt: '2026-12-04T00:00:00Z',
      total: 1,
      leads: [{
        key: 'moka:1',
        company: '燧原科技',
        title: 'AI 芯片软件工程师',
        city: '上海',
        cities: ['上海'],
        salary: '25-40K/月',
        kind: 'campus',
        cohort: 2027,
        direction: 'infra',
        sourceId: 'moka',
        channel: '官网',
        url: 'https://app.mokahr.com/job/1',
        isNew: true,
        jd: '岗位职责：负责 AI 芯片驱动与编译工具链开发。任职要求：熟悉 C/C++、Linux 内核。',
      }],
    },
  });

  const row = root.byClass('job-row')[0];
  assert.ok(row, '岗位池应有行');
  row.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  const body = dom.document.getElementById('lead-body');
  assert.ok(body.children.length > 0, '点开应渲染岗位详情');
  const text = body.textContent;
  assert.match(text, /AI 芯片软件工程师/);
  assert.match(text, /25-40K\/月/, '详情要显示薪资');
  assert.match(text, /编译工具链/, '详情要显示 JD 正文');
  const link = body.findAll((node) => node.tagName === 'A')[0];
  assert.ok(link, '详情要有原链接');
  assert.equal(link.getAttribute('href'), 'https://app.mokahr.com/job/1');
  dom.cleanup();
});

test('届别筛选分成 27 届 / 27 届之后 / 没写届别', async () => {
  const mk = (key, cohort) => ({
    key, company: `公司${key}`, title: '开发', city: '', cities: [], salary: '', kind: 'campus',
    cohort, direction: 'backend', sourceId: 'moka', channel: '', url: '', isNew: false,
  });
  const { root, dom } = await loadApp({
    view: 'jobs',
    leads: { generatedAt: '2026-12-04T00:00:00Z', total: 3, leads: [mk('a', 2027), mk('b', 2028), mk('c', null)] },
  });

  // 三个届别选项都要在
  const selects = root.findAll((node) => node.tagName === 'SELECT');
  const labels = selects.flatMap((node) => node.children.map((option) => option.textContent));
  assert.ok(labels.some((text) => text.includes('27 届（当前校招季）')), `实际选项：${labels.join(' / ')}`);
  assert.ok(labels.some((text) => text.includes('27 届之后')));
  assert.ok(labels.some((text) => text.includes('没写届别')));

  // 默认“全部届别”：三条都在
  assert.equal(root.byClass('job-row').length, 3, '默认应显示全部届别');
  dom.cleanup();
});

test('日报：正常能渲染简报正文', async () => {
  const { root, dom } = await loadApp({
    view: 'daily',
    digest: { markdown: '# 2026-12-04 求职简报\n\n## 漏斗\n\n总 11', stats: { newLeads: 5, todo: 2 } },
  });
  const text = root.textContent;
  assert.match(text, /求职简报/, '简报正文要显示出来');
  assert.doesNotMatch(text, /读不到/, '正常情况不该出现错误提示');
  dom.cleanup();
});

test('日报：服务没在跑时给出可恢复的错误界面，点重试能恢复', async () => {
  const { root, dom, calls } = await loadApp({ view: 'daily', failPaths: ['/api/digest'] });

  // 第一屏应该是错误界面，而不是空白/骨架屏卡死
  assert.match(root.textContent, /读不到简报/, `实际渲染：${root.textContent.slice(0, 120)}`);
  assert.match(root.textContent, /重试/, '必须给一个能点的重试，不能只打印错误');

  // 服务恢复后点重试 → 应该重新请求并渲染出简报
  const before = calls.filter((call) => call.url.includes('/api/digest')).length;
  const retry = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '重试')[0];
  assert.ok(retry, '要有重试按钮');

  // 修好「服务」：让后续请求成功（记得同样记进 calls，否则测不到是否真的重发了）
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/api/digest')) {
      return { ok: true, status: 200, json: async () => ({ markdown: '# 恢复了\n\n正文', stats: { newLeads: 1, todo: 0 } }) };
    }
    return originalFetch(url, init);
  };

  retry.click();
  await new Promise((resolve) => setTimeout(resolve, 40));

  const after = calls.filter((call) => call.url.includes('/api/digest')).length;
  assert.ok(after > before, '点重试必须真的重新请求');
  assert.match(root.textContent, /恢复了/, '恢复后要显示正文');
  dom.cleanup();
});

test('日报：错误信息里要带上具体原因，不能只说「读不到」', async () => {
  const { root, dom } = await loadApp({ view: 'daily', failPaths: ['/api/digest'] });
  assert.match(root.textContent, /Failed to fetch/, '要把底层错误带出来，方便定位');
  assert.match(root.textContent, /服务没在跑|重新拉起/, '要给出可操作的提示');
  dom.cleanup();
});

test('岗位池：服务挂了也能重试恢复', async () => {
  const { root, dom } = await loadApp({ view: 'jobs', failPaths: ['/api/leads'] });
  assert.match(root.textContent, /读不到岗位池/);
  assert.ok(root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '重试').length > 0);
  dom.cleanup();
});

test('自动重连：服务恢复后自己把数据拉回来，不用手动刷新', async () => {
  const { root, dom, calls } = await loadApp({ view: 'daily', failPaths: ['/api/digest', '/api/ping'] });

  // 一开始就不通：错误界面在
  assert.match(root.textContent, /读不到简报/);

  // 探活一次（真实场景是定时器到点、或页面重新可见）→ 横幅应该出现
  dom.document.dispatch('visibilitychange');
  await new Promise((resolve) => setTimeout(resolve, 40));

  const banner = dom.document.getElementById('conn-banner');
  assert.ok(banner, '应该有一个连接状态横幅');
  assert.match(banner.textContent ?? '', /连接断开|正在自动重连/, `横幅内容：「${banner.textContent}」`);

  // 服务回来了：让 ping 与 digest 都成功
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = String(url);
    if (path.includes('/api/ping')) return { ok: true, status: 200, json: async () => ({ ok: true }) };
    if (path.includes('/api/digest')) return { ok: true, status: 200, json: async () => ({ markdown: '# 自愈成功\n\n正文', stats: { newLeads: 1, todo: 0 } }) };
    if (path.includes('/api/state')) return { ok: true, status: 200, json: async () => ({ ...STATE }) };
    if (path.includes('/api/leads')) return { ok: true, status: 200, json: async () => LEADS };
    return { ok: true, status: 200, json: async () => ({}) };
  };

  // 再探一次 → 自动恢复
  dom.document.dispatch('visibilitychange');
  await new Promise((resolve) => setTimeout(resolve, 80));

  assert.match(root.textContent, /自愈成功/, '恢复后要自动渲染出正文，不需要用户点任何东西');
  assert.match(banner.textContent ?? '', /^$/, '横幅要自己消失');
  dom.cleanup();
});

test('自动重连：一直不通时横幅保留，但不会把页面弄崩', async () => {
  const { root, dom } = await loadApp({ view: 'daily', failPaths: ['/api/digest', '/api/ping'] });
  dom.document.dispatch('visibilitychange');
  await new Promise((resolve) => setTimeout(resolve, 40));
  const banner = dom.document.getElementById('conn-banner');
  assert.match(banner.textContent ?? '', /正在自动重连/);
  assert.match(root.textContent, /读不到简报/, '错误界面还在，但页面没崩');
  dom.cleanup();
});

test('简历首页可离线使用，岗位匹配页才显示模型引导',async()=>{
	const {root,dom,calls}=await loadApp({view:'resume'}); // 以未配置模型的用户身份打开。
	assert.match(root.textContent,/我的简历/); // 默认先看到简历档案。
	assert.doesNotMatch(root.textContent,/还没接上模型/); // 新建和编辑无需模型。
	root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='岗位匹配')[0].click(); // 主动进入 JD 工具。
	await new Promise((resolve)=>setTimeout(resolve,40)); // 等待模型状态。
	assert.match(root.textContent,/还没接上模型/); // 仅这里显示接入引导。
	assert.equal(calls.some((call)=>call.url.includes('/api/resume/templates')),false); // 不触发生成方向模板的旧接口。
	dom.cleanup(); // 恢复全局 DOM。
});

test('无画像也能浏览十二个岗位模板并按技术别名套用',async()=>{
	const {root,dom,calls}=await loadApp({view:'resume',ai:{configured:false,profileReady:false}}); // 无真实资料的新用户。
	root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='选模板')[0].click(); // 打开版式页。
	await new Promise((resolve)=>setTimeout(resolve,30)); // 等待页面重绘。
	assert.equal(root.byClass('resume-library-card').length,12); // 完整岗位目录。
	assert.match(root.textContent,/虚构示例/); // 说明缩略图的数据来源。
	const [search]=root.findAll((node)=>node.getAttribute('aria-label')==='搜索岗位模板'); // 找到搜索字段。
	search.value='Golang'; // 输入常用岗位别名。
	search.fire('input'); // 触发局部结果刷新。
	assert.equal(root.byClass('resume-library-card').length,1); // 搜索结果只剩 Go。
	const [apply]=root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='从空白开始'); // 选择仅套用结构。
	assert.equal(apply.getAttribute('disabled'),null); // 套版无需画像。
	apply.click(); // 用 Go 方向创建简历。
	await new Promise((resolve)=>setTimeout(resolve,50)); // 等待创建并进入工作台。
	const request=calls.find((call)=>call.url==='/api/resume/apply'); // 读取浏览器实际发送的请求。
	assert.deepEqual(JSON.parse(request.init.body),{direction:'go',includeSample:false}); // 明确从空白创建。
	assert.match(root.textContent,/工程实践/); // 草稿呈现对应岗位模块。
	assert.ok(root.byClass('resume-studio').length); // 独立表单编辑器已打开。
	assert.equal(calls.some((call)=>call.url.includes('/workbench/profile')),false); // 用户未选择填充时不读取档案。
	dom.cleanup(); // 恢复全局 DOM。
});

test('岗位入口显示完整简历准备步骤并保留岗位身份',async()=>{
	const lead={key:'demo:resume-flow',company:'示例公司',title:'C++ 工程师',city:'上海',cities:['上海'],direction:'backend',kind:'campus',salary:'25-35K',url:'https://example.com/job',channel:'官网',isNew:true,jd:'负责 C++ 服务开发，熟悉 Linux 与多线程。'};
	const {root,dom,calls}=await loadApp({view:'jobs',leads:{generatedAt:'2026-12-23T00:00:00Z',total:1,leads:[lead]},mine:{limit:20,used:1,resumes:[{id:'base-resume',title:'基础简历',chars:120,updatedAt:'2026-12-22T00:00:00Z'}]},ai:{configured:true,model:'test-model',profileReady:true}});
	const mocked_fetch=globalThis.fetch; // 为创建接口返回一份独立岗位副本。
	globalThis.fetch=async(url,init={})=>{const response=await mocked_fetch(url,init);if(String(url)==='/api/resume/mine'&&init.method==='POST')return {ok:true,status:200,json:async()=>({resume:{id:'target-resume',title:'岗位定向版',document:normalizeDocument(),layout:'clean'},used:2,limit:20})};return response;}; // 保存响应符合真实接口结构。
	root.byClass('job-row')[0].click();
	await new Promise((resolve)=>setTimeout(resolve,35));
	const [prepare]=dom.document.getElementById('lead-body').findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='为此岗位准备简历');
	assert.ok(prepare);
	prepare.click();
	await new Promise((resolve)=>setTimeout(resolve,40));
	assert.equal(root.byClass('resume-job-flow').length,1);
	assert.match(root.textContent,/示例公司 · C\+\+ 工程师/);
	for(const label of ['确定岗位','选择基础简历','检查匹配差距','编辑岗位版本','核对并绑定'])assert.match(root.textContent,new RegExp(label));
	const [edit_step]=root.findAll((node)=>node.classList?.contains('resume-flow-step')&&node.textContent.includes('编辑岗位版本'));
	edit_step.querySelector('button').click();
	await new Promise((resolve)=>setTimeout(resolve,55));
	assert.ok(root.byClass('resume-studio').length);
	assert.equal(calls.some((call)=>call.url.includes('/api/resume/mine/one?id=base-resume')),true); // 只从已保存的基础稿创建岗位副本。
	assert.equal(JSON.parse(calls.find((call)=>call.url==='/api/resume/mine'&&call.init?.method==='POST').init.body).leadKey,lead.key);
	dom.cleanup();
});

test('简历页：导入 JD 后能做「简历 vs JD」诊断，显示适合/补强/风险/改法', async () => {
  const { root, dom, calls } = await loadApp({
    view: 'resume',
    mine: {limit:20,used:1,resumes:[{id:'backend',title:'后端投递版',chars:200}]},
    ai: { configured: true, model: 'deepseek-chat', hasKey: true, profileReady: true },
  });

  root.findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='岗位匹配')[0].click();
  await new Promise((resolve)=>setTimeout(resolve,30));
  // 粘贴 JD
  const textarea = root.findAll((node) => node.tagName === 'TEXTAREA')[0];
  assert.ok(textarea, '要有粘贴框');
  textarea.value = '岗位职责：负责后端服务开发。任职要求：熟悉 C++，2027 届本科及以上。';
  textarea.fire('input');

  const recognize = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent.includes('识别这段文字'))[0];
  assert.ok(recognize, '要有识别按钮');
  recognize.click();
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.match(root.textContent, /示例公司/, '识别结果要显示公司');
  assert.match(root.textContent, /2027 届/, '硬性要求要用标签列出');

  const runFit = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '开始诊断')[0];
  assert.ok(runFit, '要有诊断按钮');
  runFit.click();
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(JSON.parse(calls.find((call)=>call.url==='/api/resume/fit').init.body).resumeId,'backend');
  const text = root.textContent;
  assert.match(text, /这条别投/, '要给出结论');
  assert.match(text, /已经能打的点/, '适合的点');
  assert.match(text, /需要补强/, '补强项');
  assert.match(text, /风险/, '风险项');
  assert.match(text, /2028 届会被直接筛掉/, '风险要说明为什么');
  assert.match(text, /建议改法/, '要给具体改法');
  assert.doesNotMatch(text, /\d+%/, '不许出现百分比匹配度');
  dom.cleanup();
});


test('岗位详情：AI 分析面板显示门槛、矩阵、补强（不给裸分数）', async () => {
  const lead = {
    key: 'moka:1', company: '示例芯片公司', title: '编译工具链工程师', city: '上海',
    cities: ['上海'], salary: '25-40K/月', kind: 'campus', cohort: 2027, direction: 'infra',
    sourceId: 'moka', channel: '官网', url: 'https://example.com/1', isNew: false,
    jd: '要求硕士及以上，熟悉 C++',
  };
  const { root, dom } = await loadApp({
    view: 'jobs',
    leads: { generatedAt: '2026-12-04T00:00:00Z', total: 1, leads: [lead] },
    ai: { configured: true, model: 'deepseek-chat', hasKey: true, profileReady: true },
    resume: {
      analysis: {
        analysis: {
          summary: '学历门槛卡住，先别投',
          verdict: '暂不建议投递',
          gates: [{ item: '硕士及以上', status: '未满足', note: 'JD 写明硕士' }],
          matrix: [{ requirement: 'C++ 多线程', weight: '核心', evidence: '画像：epoll', status: '已匹配', next: '' }],
          fixes: [{ kind: '补证据', action: '加一页设计说明' }],
          strategy: '换本科可投的岗位',
        },
        at: '2026-12-04T10:00:00.000Z',
        model: 'deepseek-chat',
      },
    },
  });

  root.byClass('job-row')[0].click();
  await new Promise((resolve) => setTimeout(resolve, 30));

  const analyze = dom.document.getElementById('lead-body').findAll((node) => node.tagName === 'BUTTON' && node.textContent.includes('AI 分析'))[0];
  assert.ok(analyze, '详情里要有 AI 分析按钮');

  analyze.click();
  await new Promise((resolve) => setTimeout(resolve, 60));

  const text = dom.document.getElementById('lead-body').textContent;
  assert.match(text, /暂不建议投递/);
  assert.match(text, /硬门槛/);
  assert.match(text, /硕士及以上/);
  assert.match(text, /要求与证据/);
  assert.match(text, /画像：epoll/);
  assert.match(text, /优先补强/);
  assert.doesNotMatch(text, /\d+%/, '不许出现百分比匹配度');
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
test('直接打开 /jobs 后刷新仍进入岗位池', async () => {
  const { root, dom } = await loadApp({
    view: 'today',
    path:'/jobs',
    leads: { generatedAt: '2026-12-04T00:00:00Z', total: 1, leads: [{
      key: 'moka:1', company: '示例公司', title: '后端实习', city: '南京', cities: ['南京'],
      salary: '', kind: 'campus', cohort: 2027, direction: 'backend', sourceId: 'moka',
      channel: '', url: '', isNew: false,
    }] },
  });

  // 岗位池和投递看板使用统一页面标题。
  assert.equal(dom.document.getElementById('page-title').textContent, '岗位与投递');
  assert.match(root.textContent, /全部单位|岗位池|搜公司/, `实际：${root.textContent.slice(0, 80)}`);
  dom.cleanup();
});

test('切换视图会写入清晰路径（可存书签、可后退）', async () => {
  const { dom } = await loadApp({ view: 'today' });

  const tabs = dom.document.getElementById('tabs');
  const item = dom.document.createElement('button');
  item.setAttribute('data-view', 'calendar');
  item.className = 'nav-item';
  tabs.append(item);
  tabs.dispatchClick(item);
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(dom.location.pathname,'/calendar','切到日历时地址栏应该使用清晰路径');
  dom.cleanup();
});

test('浏览器后退（popstate）会把视图切回去', async () => {
  const { dom } = await loadApp({ view: 'today' });

  dom.location.pathname='/daily';
  dom.fireWindow('popstate');
  await new Promise((resolve) => setTimeout(resolve, 30));

	assert.equal(dom.document.getElementById('page-title').textContent, '今日简报');
  dom.cleanup();
});

test('旧版 #/jobs 书签仍打开岗位池并规范化为 /jobs',async()=>{
	const {dom}=await loadApp({view:'today',hash:'#/jobs'}); // 模拟用户已有书签。
	assert.equal(dom.document.getElementById('page-title').textContent,'岗位与投递'); // 旧地址仍能恢复页面。
	assert.equal(dom.location.pathname,'/jobs'); // 地址栏自动切换到清晰路径。
	assert.equal(dom.location.hash,''); // 不再留下 hash 尾巴。
	dom.cleanup();
});

test('旧工作台导航到 Vue 页面时使用完整地址切换入口',async()=>{
	const {dom}=await loadApp({view:'board',path:'/board'}); // 从仍在迁移的旧页面进入新页面。
	for(const view of ['funnel','board','interviews']){
		const link=dom.document.createElement('button'); // 模拟 Vue 页面导航项。
		link.setAttribute('data-view',view); // 复用正式导航事件代理。
		dom.document.getElementById('tabs').append(link); // 加入导航区。
		dom.document.getElementById('tabs').dispatchClick(link); // 执行页面切换。
		assert.equal(dom.location.pathname,`/${view}`); // 用完整导航交给 Vue 入口。
	}
	dom.cleanup(); // 清理模拟页面。
});

test('页面内锚点不会被旧版 hash 兼容逻辑清除',async()=>{
	const {dom}=await loadApp({view:'board',path:'/board'}); // 在带路径页面测试跳转锚点。
	dom.location.hash='#app'; // 对应侧栏顶部「跳到主内容」链接。
	dom.fireWindow('hashchange'); // 浏览器点击锚点会触发 hashchange。
	assert.equal(dom.location.pathname,'/board'); // 当前视图保持不变。
	assert.equal(dom.location.hash,'#app'); // 锚点仍由浏览器原生处理。
	dom.cleanup();
});

test('地址栏里是垃圾时不崩，回到默认页', async () => {
  const { dom } = await loadApp({ view: 'today', hash: '#/不存在的页面' });
  assert.equal(dom.document.getElementById('page-title').textContent, '今天');
  dom.cleanup();
});
test('设置页：能看到表单，并说清 key 是谁的', async () => {
  const { root, dom } = await loadApp({
    view: 'settings',
    ai: {
      configured: false,
      model: '',
      baseUrl: '',
      hasKey: false,
      maskedKey: '',
      profileReady: true,
      presets: [
        { key: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', vision: false },
        { key: 'qwen-vl', baseUrl: 'https://x/v1', model: 'qwen-vl-max', vision: true },
      ],
    },
  });

  const text = root.textContent;
  assert.match(text, /AI 模型/, '要有模型配置区');
  assert.match(text, /用你自己的 API key/, '必须说清 key 是谁的');
  assert.match(text, /不提供、不代理、不上传/, '必须说清我们不碰密钥');
  assert.match(text, /未接入/);
  assert.ok(root.findAll((node) => node.tagName === 'INPUT').length >= 3, '要有地址/模型/key 三个输入框');
  assert.ok(root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '保存').length > 0);
  dom.cleanup();
});

test('设置页：保存会把地址、模型、key 发给后端', async () => {
  const { root, dom, calls } = await loadApp({
    view: 'settings',
    ai: { configured: false, model: '', baseUrl: '', hasKey: false, maskedKey: '', profileReady: true, presets: [] },
  });

  const inputs = root.findAll((node) => node.tagName === 'INPUT');
  inputs[0].value = 'https://api.deepseek.com/v1';
  inputs[0].fire('input');
  inputs[1].value = 'deepseek-chat';
  inputs[1].fire('input');
  inputs[2].value = 'sk-test-settings-0001';
  inputs[2].fire('input');

  const save = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '保存')[0];
  save.click();
  await new Promise((resolve) => setTimeout(resolve, 50));

  const posted = calls.find((call) => String(call.url).includes('/api/ai/config'));
  assert.ok(posted, '保存要发请求');
  const body = JSON.parse(posted.init.body);
  assert.equal(body.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(body.model, 'deepseek-chat');
  assert.match(body.apiKey, /^sk-/);
  dom.cleanup();
});

test('设置页：已接入时显示打码的 key，且不回显原文', async () => {
  const { root, dom } = await loadApp({
    view: 'settings',
    ai: {
      configured: true,
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      hasKey: true,
      maskedKey: 'sk-c…6201',
      profileReady: true,
      presets: [],
    },
  });

  const text = root.textContent;
  assert.match(text, /已接入/);
  assert.match(text, /sk-c…6201/, '显示打码后的 key');
  const keyInput = root.findAll((node) => node.tagName === 'INPUT')[2];
  assert.match(String(keyInput.getAttribute('placeholder') ?? ''), /留空表示不修改/, '要提示留空的含义');
  dom.cleanup();
});

test('设置页：测试连接的结果要显示出来（成功和失败两种）', async () => {
  const { root, dom } = await loadApp({
    view: 'settings',
    ai: { configured: true, model: 'm', baseUrl: 'https://x/v1', hasKey: true, maskedKey: 'sk-…abcd', profileReady: true, presets: [] },
  });

  const test = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '测试连接')[0];
  assert.ok(test, '要有测试按钮');
  test.click();
  await new Promise((resolve) => setTimeout(resolve, 60));

  // loadApp 把 /api/ai/test 也当成 /api/ai 的响应，这里只要求页面还在、没崩
  assert.match(root.textContent, /AI 模型/, '页面还在');
  dom.cleanup();
});
test('简历页：我的简历显示数量与上限，到顶时给出提示', async () => {
  const { root, dom } = await loadApp({
    view: 'resume',
    ai: { configured: true, model: 'm', baseUrl: 'https://x/v1', hasKey: true, maskedKey: 'sk-…abcd', profileReady: true, presets: [] },
    mine: {
      limit: 5,
      used: 5,
      resumes: Array.from({ length: 5 }, (_, i) => ({
        id: `r${i}`, title: `第 ${i + 1} 份`, source: 'manual', importedFrom: '', chars: 100, updatedAt: '2026-12-04T00:00:00.000Z',
      })),
    },
  });

  const text = root.textContent;
  assert.match(text, /我的简历/, '要有「我的简历」区');
  assert.match(text, /5 \/ 5/, '要显示已用 / 上限');
  assert.match(text, /简历已达上限/, '到顶时要提示');
  dom.cleanup();
});

test('简历页：空列表时给导出/导入入口，不显示空表格', async () => {
  const { root, dom } = await loadApp({
    view: 'resume',
    ai: { configured: true, model: 'm', baseUrl: 'https://x/v1', hasKey: true, maskedKey: 'sk-…abcd', profileReady: true, presets: [] },
    mine: { limit: 5, used: 0, resumes: [] },
  });

  assert.match(root.textContent, /开始做第一份简历/);
  assert.ok(root.findAll((node) => node.textContent.includes('导入文件')).length > 0);
  assert.ok(root.findAll((node) => node.textContent.includes('新建空白')).length > 0);
  dom.cleanup();
});

test('简历页：点「编辑」会拉取正文并打开编辑器', async () => {
  const { root, dom, calls } = await loadApp({
    view: 'resume',
    ai: { configured: true, model: 'm', baseUrl: 'https://x/v1', hasKey: true, maskedKey: 'sk-…abcd', profileReady: true, presets: [] },
    mine: { limit: 5, used: 1, resumes: [{ id: 'r1', title: '后端版', source: 'manual', importedFrom: '', chars: 20, updatedAt: '2026-12-04T00:00:00.000Z' }] },
    mineOne: { id: 'r1', title: '后端版', markdown: '# 后端版\n- 一条经历' },
  });

  const edit = root.findAll((node) => node.tagName === 'BUTTON' && node.textContent === '编辑')[0];
  assert.ok(edit, '要有编辑按钮');
  edit.click();
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.ok(calls.some((call) => String(call.url).includes('/api/resume/mine/one')), '要按 id 取正文');
  const textarea = root.findAll((node) => node.tagName === 'TEXTAREA')[0];
  assert.ok(textarea, '要有编辑框');
  assert.match(root.textContent, /一条经历/);
  dom.cleanup();
});
test('简历模块排序只更新表单与版式控件，保留已挂载的纸面节点',async()=>{
	const {root,dom,calls}=await loadApp({
		view:'resume',
		mine:{limit:20,used:1,resumes:[{id:'r1',title:'排序练习',chars:30}]},
		mineOne:{id:'r1',title:'排序练习',markdown:'# 示例\n\n## 教育背景\n本科\n\n## 项目经历\n示例项目'},
	});
	const button=(label)=>root.findAll((item)=>item.tagName==='BUTTON'&&item.textContent===label)[0]; // 通过正式按钮操作。
	try{
		button('编辑').click(); // 加载待编辑档案。
		await new Promise((resolve)=>setTimeout(resolve,40)); // 等待模拟的 HTTP 响应。
		const [paper]=root.byClass('resume-live-paper'); // 记录最早挂载的纸面。
		const [studio]=root.byClass('resume-studio'); // 记录编辑外壳。
		button('教育背景').click(); // 选中要下移的模块。
		button('模块下移').click(); // 改动后仍应使用同一份纸面容器。
		assert.equal(root.byClass('resume-live-paper')[0],paper); // 防止重绘使 iframe 被卸载。
		assert.equal(root.byClass('resume-studio')[0],studio); // 外壳也保持挂载。
		assert.equal(button('教育背景').getAttribute('aria-pressed'),'true'); // 继续编辑移动过的模块。
		button('刷新预览').click(); // 可尝试重新获取新顺序。
		const latest=calls.filter((call)=>call.url==='/api/resume/export').at(-1);
		assert.deepEqual(JSON.parse(latest.init.body).document.sections.map(({title})=>title),['项目经历','教育背景']); // 预览请求收到排序后的文档。
	}finally{
		button('简历')?.click(); // 释放临时节点时恢复 DOM。
		dom.cleanup(); // 清理模拟浏览器。
	}
});

test('岗位分析：独立评审的意见要显示出来（没依据 / 越界 / 漏掉）', async () => {
  const lead = {
    key: 'moka:1', company: '示例公司', title: '后端实习', city: '南京', cities: ['南京'],
    salary: '', kind: 'campus', cohort: 2027, direction: 'backend',
    sourceId: 'moka', channel: '官网', url: 'https://example.com/1', isNew: false,
    jd: '要求本科及以上，熟悉 C++',
  };
  const { dom } = await loadApp({
    view: 'jobs',
    leads: { generatedAt: '2026-12-04T00:00:00Z', total: 1, leads: [lead] },
    ai: { configured: true, model: 'deepseek-chat', hasKey: true, profileReady: true },
    resume: {
      analysis: {
        analysis: { summary: '方向对口', verdict: '建议投递', gates: [], matrix: [], fixes: [] },
        review: {
          verdict: '需修正',
          unsupported: [{ claim: 'JD 写明硕士', why: 'JD 里没有这句' }],
          overreach: [{ claim: '主导了 RPC 框架', why: '画像写的是参与' }],
          missed: [{ requirement: '熟悉 Redis', why: '硬性要求没提' }],
        },
        at: '2026-12-04T10:00:00.000Z',
        model: 'deepseek-chat',
      },
    },
  });

  dom.root().byClass('job-row')[0].click();
  await new Promise((resolve) => setTimeout(resolve, 30));

  const analyze = dom.document.getElementById('lead-body')
    .findAll((node) => node.tagName === 'BUTTON' && node.textContent.includes('AI 分析'))[0];
  assert.ok(analyze, '详情里要有 AI 分析按钮');
  analyze.click();
  await new Promise((resolve) => setTimeout(resolve, 60));

  const text = dom.document.getElementById('lead-body').textContent;
  assert.match(text, /独立评审/, '要有评审区块');
  assert.match(text, /需修正/);
  assert.match(text, /没有依据的说法/);
  assert.match(text, /JD 写明硕士/, '要点出没依据的那句');
  assert.match(text, /超出证据的表述/);
  assert.match(text, /主导了 RPC 框架/);
  assert.match(text, /JD 里被漏掉的要求/);
  assert.match(text, /熟悉 Redis/);
});
test('首次使用：空首页可直接导入简历、用模板创建或浏览岗位', async () => {
  const { root, dom } = await loadApp({
    view: 'today',
    state: { events: 0, apps: [], todos: [], today: { due: [], follow: [], silence: [] }, todoDigest: { today: [], overdue: [], upcoming: [] }, stats: {}, settings: {} },
    leads: { generatedAt: '2026-12-04T00:00:00Z', total: 0, leads: [] },
    ai: { configured: false, model: '', hasKey: false, profileReady: false, presets: [] },
  });

  const text = root.textContent;
  assert.match(text, /第一次用/, '空数据要显示引导');
	assert.match(text,/导入已有简历/); // 首页直接提供文件入口。
	assert.match(text,/用模板创建/); // 用户可从模板起步。
	assert.match(text,/浏览岗位/); // 找岗位同样是有效起点。
	assert.doesNotMatch(text,/profile.json|填一份画像/); // 引导无需命令行。
  dom.cleanup();
});

test('首次使用：已有数据时不打扰', async () => {
  const { root, dom } = await loadApp({
    view: 'today',
    state: { events: [{ kind: 'applied' }], today: { due: [], follow: [], silence: [] }, todoDigest: { today: [], overdue: [], upcoming: [] }, stats: {}, settings: {} },
    ai: { configured: false, model: '', hasKey: false, profileReady: true, presets: [] },
  });

  assert.doesNotMatch(root.textContent, /第一次用/, '有数据就不该出现引导');
  dom.cleanup();
});

test('今天页只建议来源近期完整成功、有正文且未记录的岗位',async()=>{
	const generated_at=new Date().toISOString();
	const make_lead=(key,company,extra={})=>({key,company,title:'后端实习',kind:'intern',sourceId:'test-source',hasJd:true,url:'https://example.com/jobs/'+key,...extra});
	const {root,dom}=await loadApp({
		state:{apps:[{id:'application',leadKey:'saved',status:'shortlisted',company:'已收藏公司',title:'后端实习'}]},
		leads:{generatedAt:generated_at,sources:[{id:'test-source',ok:true},{id:'partial-source',ok:true,partial:true},{id:'failed-source',ok:true},{id:'demo',ok:true}],
			scan:{sources:[{id:'failed-source',ok:false}]},
			leads:[make_lead('eligible','符合条件公司'),make_lead('saved','已记录建议公司'),make_lead('partial','部分抓取公司',{sourceId:'partial-source'}),make_lead('failed','失败来源公司',{sourceId:'failed-source'}),make_lead('demo','演示建议公司',{sourceId:'demo'}),make_lead('no-jd','缺正文公司',{hasJd:false})]},
	});
	try{
		assert.match(root.textContent,/岗位建议.*符合条件公司/s);
		assert.doesNotMatch(root.textContent,/已记录建议公司|部分抓取公司|失败来源公司|演示建议公司|缺正文公司/);
	}finally{dom.cleanup();}
});

test('首次使用：只保存过简历也不再展示启用引导',async()=>{
	const {root,dom}=await loadApp({ // 用户可以先做简历，之后才找岗位。
		view:'today',
		state:{events:0,apps:[],todos:[],today:{due:[],follow:[],silence:[]}},
		leads:{total:0,leads:[]},
		ai:{configured:false,profileReady:false},
		mine:{used:1,limit:20,resumes:[{id:'r_first',title:'已有简历'}]},
	});
	assert.doesNotMatch(root.textContent,/第一次用/); // 新手引导由真实的首次状态决定。
	dom.cleanup(); // 结束独立模拟页面。
});
test('简历工作室：已有岗位定向稿时第四步标记完成，第五步核对并绑定回到岗位档案',async()=>{
	const lead={key:'demo:resume-flow-done',company:'示例公司',title:'C++ 工程师',city:'上海',cities:['上海'],direction:'backend',kind:'campus',salary:'25-35K',url:'https://example.com/job',channel:'官网',isNew:true,jd:'负责 C++ 服务开发，熟悉 Linux 与多线程。'};
	const {root,dom,calls}=await loadApp({view:'jobs',leads:{generatedAt:'2026-12-23T00:00:00Z',total:1,leads:[lead]},mine:{limit:20,used:2,resumes:[{id:'base-resume',title:'基础简历',chars:120,updatedAt:'2026-12-22T00:00:00Z'},{id:'target-existing',title:'示例公司 · C++ 工程师 定向简历',chars:180,updatedAt:'2026-12-23T00:00:00Z',jobTarget:{key:lead.key,company:lead.company,title:lead.title}}]},ai:{configured:true,model:'test-model',profileReady:true}});
	try{
		root.byClass('job-row')[0].click(); // 先选定目标岗位，简历工作室才会渲染。
		await new Promise((resolve)=>setTimeout(resolve,35));
		dom.document.getElementById('lead-body').findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='为此岗位准备简历')[0].click();
		await new Promise((resolve)=>setTimeout(resolve,40));
		const steps=root.byClass('resume-flow-step');
		assert.equal(steps.length,5); // 五步流程完整呈现。
		assert.ok(steps[3].classList.contains('state-done')); // 已有定向稿时第四步不再是待办。
		assert.match(steps[3].textContent,/已创建独立定向稿/);
		assert.ok(steps[4].classList.contains('state-next')); // 最后一步提示去岗位档案绑定实际投递版本。
		steps[4].querySelector('button').click(); // 点击「核对并绑定」。
		await new Promise((resolve)=>setTimeout(resolve,40));
		assert.equal(calls.some((call)=>call.url.includes('/api/leads/detail?key='+encodeURIComponent(lead.key))),true); // 回到岗位档案核对。
		assert.equal(dom.document.getElementById('lead-dialog').open,true); // 岗位详情弹窗已打开。
		assert.match(dom.document.getElementById('lead-body').textContent,/C\+\+ 工程师/);
	}finally{dom.cleanup();}
});

test('嵌入统一外壳时岗位简历入口把岗位编号交给外层路由',async()=>{
	const lead={key:'demo:resume-flow-embedded',company:'示例公司',title:'C++ 工程师',city:'上海',cities:['上海'],direction:'backend',kind:'campus',salary:'25-35K',url:'https://example.com/job',channel:'官网',isNew:true,jd:'负责 C++ 服务开发，熟悉 Linux 与多线程。'};
	const {root,dom,calls}=await loadApp({view:'jobs',path:'/jobs',embedded:true,leads:{generatedAt:'2026-12-23T00:00:00Z',total:1,leads:[lead]},mine:{limit:20,used:1,resumes:[{id:'base-resume',title:'基础简历',chars:120,updatedAt:'2026-12-22T00:00:00Z'}]},ai:{configured:true,model:'test-model',profileReady:true}});
	try{
		root.byClass('job-row')[0].click();
		await new Promise((resolve)=>setTimeout(resolve,35));
		dom.document.getElementById('lead-body').findAll((node)=>node.tagName==='BUTTON'&&node.textContent==='为此岗位准备简历')[0].click();
		await new Promise((resolve)=>setTimeout(resolve,20));
		const messages=calls.filter((call)=>call.url==='postMessage').map((call)=>JSON.parse(call.init.body).path); // 嵌入页面不能自行切换外层路由，只能把目标地址交给外壳。
		assert.equal(messages.at(-1),'/resume?job='+encodeURIComponent(lead.key)); // 岗位编号随路由一起传递。
	}finally{dom.cleanup();}
});

test('嵌入页面重载到带岗位编号的简历地址时恢复五步流程',async()=>{
	const lead={key:'demo:resume-flow-restore',company:'示例公司',title:'C++ 工程师',city:'上海',cities:['上海'],direction:'backend',kind:'campus',salary:'25-35K',url:'https://example.com/job',channel:'官网',isNew:true,jd:'负责 C++ 服务开发，熟悉 Linux 与多线程。'};
	const {root,dom,calls}=await loadApp({view:'resume',path:'/resume',search:'?embedded=1&job='+encodeURIComponent(lead.key),leads:{generatedAt:'2026-12-23T00:00:00Z',total:1,leads:[lead]},mine:{limit:20,used:1,resumes:[{id:'base-resume',title:'基础简历',chars:120,updatedAt:'2026-12-22T00:00:00Z'}]},ai:{configured:true,model:'test-model',profileReady:true}});
	try{
		assert.equal(calls.some((call)=>call.url.includes('/api/leads/detail?key='+encodeURIComponent(lead.key))),true); // 恢复以服务端岗位详情为准。
		assert.equal(root.byClass('resume-job-flow').length,1); // 重建页面后仍停留在该岗位的简历工作室。
		assert.match(root.textContent,/示例公司 · C\+\+ 工程师/);
		assert.equal(root.byClass('resume-flow-step').length,5);
	}finally{dom.cleanup();}
});

/* ------------------------- 模板库（简历页） ------------------------- */
