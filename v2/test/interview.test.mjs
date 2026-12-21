import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shiftDay } from '../core/todo.mjs';
import { exportStudyMarkdown, foldInterview, normalizeStudyQuestion, parseInterviewSession, parseStudyCard, parseStudyMarkdown, reviewInterval } from '../core/interview.mjs';
import { startServer } from '../server.mjs';

async function with_server(run) {
	const directory = mkdtempSync(join(tmpdir(), 'jobdesk-interview-'));
	mkdirSync(join(directory, 'leads'), { recursive: true });
	writeFileSync(join(directory, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '', sources: [], total: 0, leads: [] }), 'utf8');
	const original_log = console.log;
	console.log = () => {};
	const { server, address } = await startServer({ port: 0, logFile: join(directory, 'events.jsonl'), dataDir: directory });
	try {
		return await run({ base: address, directory, log_file: join(directory, 'events.jsonl') });
	} finally {
		console.log = original_log;
		await new Promise((resolve) => server.close(resolve));
		rmSync(directory, { recursive: true, force: true });
	}
}

async function post_json(base, path_or_body, payload) {
	const path = typeof path_or_body === 'string' ? path_or_body : '/api/events';
	const body = typeof path_or_body === 'string' ? payload : path_or_body;
	return fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function add_application(base) {
	const response = await post_json(base, { type: 'capture', appId: 'app_interview', data: { company: '示例公司', title: '后端工程师' } });
	assert.equal(response.status, 200);
}

test('面试轮次校验日期、时刻、阶段和投递引用', () => {
	const applications = [{ id: 'app1', company: '示例公司', title: '后端工程师' }];
	assert.equal(parseInterviewSession({ appId: 'missing', stage: 'first_round' }, applications).error, '关联的投递记录不存在或已删除');
	assert.match(parseInterviewSession({ company: '公司', title: '岗位', stage: 'first_round', scheduledDate: '2026-02-30' }).error, /有效的 YYYY-MM-DD/);
	assert.match(parseInterviewSession({ company: '公司', title: '岗位', stage: 'first_round', time: '25:70' }).error, /24 小时制/);
	const parsed = parseInterviewSession({ appId: 'app1', stage: 'first_round', scheduledDate: '2026-12-20' }, applications);
	assert.equal(parsed.session.company, '示例公司');
	assert.equal(parsed.session.title, '后端工程师');
});

test('面试题目分类会持久化，旧面经兼容且算法细分只用于算法题', () => {
	const parsed = parseInterviewSession({
		company: '示例公司',
		title: 'C++ 工程师',
		stage: 'first_round',
		questions: [
			{ question: 'TCP 三次握手的过程？', questionType: '专业知识', category: '计算机网络', algorithmCategory: '忽略此分类' },
			{ question: '合并两个有序链表', questionType: '算法题', category: 'C++', algorithmCategory: '链表', algorithmCategories: ['链表', '双指针与滑动窗口', '链表', '非法分类'] },
			{ question: '旧数据题目' },
		],
	});
	assert.equal(parsed.session.questions[0].category, '计算机网络');
	assert.equal(parsed.session.questions[0].algorithmCategory, '');
	assert.equal(parsed.session.questions[1].category, '算法题');
	assert.equal(parsed.session.questions[1].algorithmCategory, '链表');
	assert.deepEqual(parsed.session.questions[1].algorithmCategories, ['链表', '双指针与滑动窗口']);
	assert.equal(parsed.session.questions[2].questionType, '其他');
	assert.equal(parsed.session.questions[2].category, '未分类');
});

test('面经评分在同一次保存中创建或关联题卡并安排复习，重试不重复', async () => {
	await with_server(async ({ base, directory }) => {
		await post_json(base, { type: 'studyCard', cardId: 'sc_tcp_existing', data: { question: 'TCP 为什么要三次握手？', answer: '确认双方收发能力和初始序列号。', category: '计算机网络', source: '已整理的题卡' } });
		await post_json(base, { type: 'studyReview', cardId: 'sc_tcp_existing', reviewId: 'rv_tcp_existing', rating: 'good' });
		const payload = { type: 'interviewSession', sessionId: 'is_auto_review', data: { company: '面后自动整理', title: 'C++ 工程师', stage: 'first_round', status: 'completed', questions: [
			{ id: 'iq_good', question: 'RAII 的作用是什么？', questionType: '专业知识', category: 'C++', answer: '资源生命周期绑定对象生命周期。', rating: 'good' },
			{ id: 'iq_missed', question: '虚函数表何时建立？', questionType: '专业知识', category: 'C++', answer: '', rating: 'missed' },
			{ id: 'iq_existing', question: 'TCP 为什么要三次握手？', questionType: '专业知识', category: '计算机网络', answer: '当时没说清，尤其没说初始序列号。', rating: 'partial' },
			{ id: 'iq_pending', question: '请介绍一下你最近的项目', questionType: '项目深挖', category: '项目经历', answer: '待回忆', rating: '' },
		] } };
		const first = await post_json(base, payload);
		assert.equal(first.status, 200);
		const result = await first.json();
		const saved_session = result.interviews.sessions[0];
		assert.equal(result.interviewResult.added, 2);
		assert.equal(result.interviewResult.linked, 3);
		assert.equal(result.interviewResult.scheduled, 3);
	assert.ok(saved_session.questions.filter((question) => question.rating).every((question) => question.studyCardId && question.reviewId && question.reviewedRating === question.rating));
		assert.equal(saved_session.questions.find((question) => question.id === 'iq_pending').studyCardId, '');
		const good_card = result.interviews.cards.find((card) => card.id === saved_session.questions.find((question) => question.id === 'iq_good').studyCardId);
		const missed_card = result.interviews.cards.find((card) => card.id === saved_session.questions.find((question) => question.id === 'iq_missed').studyCardId);
		assert.equal(good_card.reviewCount, 1);
		assert.equal(good_card.reviews[0].rating, 'good');
		assert.equal(good_card.reviews[0].sessionId, 'is_auto_review');
		const reviewed_at = new Date(good_card.reviews[0].at);
		const reviewed_day = `${reviewed_at.getFullYear()}-${String(reviewed_at.getMonth() + 1).padStart(2, '0')}-${String(reviewed_at.getDate()).padStart(2, '0')}`;
		assert.equal(good_card.dueDate, shiftDay(reviewed_day, 4));
		assert.equal(missed_card.answer, '');
		assert.equal(missed_card.reviews[0].rating, 'again');
		assert.equal(missed_card.dueDate, shiftDay(reviewed_day, 1));
		const linked_card = result.interviews.cards.find((card) => card.id === 'sc_tcp_existing');
		assert.equal(saved_session.questions.find((question) => question.id === 'iq_existing').studyCardId, linked_card.id);
		assert.equal(linked_card.answer, '确认双方收发能力和初始序列号。');
		assert.equal(linked_card.source, '已整理的题卡');
		assert.equal(linked_card.reviewCount, 2);
		assert.equal(linked_card.reviews.at(-1).rating, 'hard');
		const event_count = readFileSync(join(directory, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).length;
		const retry = await post_json(base, payload);
		assert.equal(retry.status, 200);
		assert.equal(readFileSync(join(directory, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).length, event_count);
		const retried_state = await retry.json();
		assert.equal(retried_state.interviews.cards.length, 3);
		assert.equal(retried_state.interviews.cards.find((card) => card.id === 'sc_tcp_existing').reviewCount, 2);
		assert.equal(retried_state.interviews.cards.find((card) => card.id === saved_session.questions.find((question) => question.id === 'iq_good').studyCardId).reviewCount, 1);
		assert.equal(retried_state.interviews.cards.find((card) => card.id === saved_session.questions.find((question) => question.id === 'iq_missed').studyCardId).reviewCount, 1);
		const edited_session = retried_state.interviews.sessions[0];
		edited_session.summary = '下次需要补好虚函数表知识';
		edited_session.questions[1].rating = 'partial';
		const edited = await post_json(base, { type: 'interviewSessionEdit', sessionId: edited_session.id, data: edited_session });
		assert.equal(edited.status, 200);
		const edited_state = (await edited.json()).interviews;
		const improved_card = edited_state.cards.find((card) => card.id === edited_session.questions[1].studyCardId);
		assert.equal(improved_card.reviewCount, 2);
		assert.equal(improved_card.reviews.at(-1).rating, 'hard');
		assert.equal(edited_state.sessions[0].questions[1].reviewedRating, 'partial');
		const prior_card_id=edited_state.sessions[0].questions[1].studyCardId;
		const corrected_session=edited_state.sessions[0];
		corrected_session.questions[1].question='虚函数表在对象构造的哪个阶段建立？';
		const corrected=await post_json(base,{type:'interviewSessionEdit',sessionId:corrected_session.id,data:corrected_session});
		assert.equal(corrected.status,200);
		const corrected_state=(await corrected.json()).interviews;
		const corrected_question=corrected_state.sessions[0].questions[1];
		assert.notEqual(corrected_question.studyCardId,prior_card_id);
		assert.equal(corrected_question.reviewedRating,'partial');
		assert.equal(corrected_state.cards.find((card)=>card.id===corrected_question.studyCardId).question,'虚函数表在对象构造的哪个阶段建立？');
		assert.equal(corrected_state.cards.find((card)=>card.id===prior_card_id).question,'虚函数表何时建立？');
	});
});

test('算法题可保存多个算法方向，不写入普通知识方向并加入题库标签',async()=>{
	await with_server(async({base})=>{
		const response=await post_json(base,{type:'interviewSession',sessionId:'is_algorithm_categories',data:{company:'算法面试公司',title:'算法工程师',stage:'first_round',status:'completed',questions:[{id:'iq_multi_category',question:'合并两个有序链表',questionType:'算法题',category:'C++',algorithmCategories:['链表','双指针与滑动窗口'],rating:'missed'}]}});
		assert.equal(response.status,200);
		const state=await response.json();
		const question=state.interviews.sessions[0].questions[0];
		assert.equal(question.category,'算法题');
		assert.deepEqual(question.algorithmCategories,['链表','双指针与滑动窗口']);
		const card=state.interviews.cards.find((item)=>item.id===question.studyCardId);
		assert.ok(card.tags.includes('链表'));
		assert.ok(card.tags.includes('双指针与滑动窗口'));
	});
});

test('题卡要求问题和回答重点，并限制异常内容', () => {
	assert.match(parseStudyCard({ question: '只有问题' }).error, /回答重点/);
	const parsed = parseStudyCard({ question: '  什么是线程池？ ', answer: '  复用线程并控制并发。 ', followUps: '核心参数\n拒绝策略', tags: '线程池, 并发' });
	assert.equal(parsed.card.question, '什么是线程池？');
	assert.deepEqual(parsed.card.followUps, ['核心参数', '拒绝策略']);
	assert.deepEqual(parsed.card.tags, ['线程池', '并发']);
});

test('Markdown 题库支持追问和暂缺答案，重复题目会明确拒绝', () => {
	const markdown = [
		'## 什么是线程池？',
		'',
		'**回答重点**',
		'复用线程并限制并发。',
		'',
		'**追问**',
		'- 核心线程数如何设置？',
		'- 队列满了怎么办？',
		'',
		'**分类**',
		'并发',
		'',
		'**标签**',
		'线程池, Java',
	].join('\n');
	const parsed = parseStudyMarkdown(markdown);
	assert.equal(parsed.cards.length, 1);
	assert.deepEqual(parsed.cards[0].followUps, ['核心线程数如何设置？', '队列满了怎么办？']);
	assert.deepEqual(parsed.cards[0].tags, ['线程池', 'Java']);
	assert.equal(parsed.cards[0].category, '并发');
	assert.match(parseStudyMarkdown('没有题目标题').error, /没有识别到题目/);
	assert.equal(parseStudyMarkdown('## 暂无答案').cards[0].answer, '');
	const duplicate = parseStudyMarkdown('## 什么是线程池？\n\n## 什么是线程池\n\n**回答重点**\n补充答案。');
	assert.equal(duplicate.cards.length, 1);
	assert.deepEqual(duplicate.duplicates, ['什么是线程池']);
	assert.match(duplicate.cards[0].answer, /补充答案/);
});

test('Markdown 保留标题末尾的 C# 并让显式分类覆盖标题分类', () => {
	const parsed = parseStudyMarkdown('# 技术基础\n## C#\n**分类**\n.NET');
	assert.equal(parsed.cards.length, 1);
	assert.equal(parsed.cards[0].question, 'C#');
	assert.equal(parsed.cards[0].category, '.NET');
});

test('题库导出再导入保留方向、答案、追问、标签和来源', () => {
	const markdown = exportStudyMarkdown([{ question: 'TCP 如何建立连接？', answer: 'SYN、SYN ACK、ACK。', explanation: '双方都要确认初始序列号。', followUps: ['为什么不是两次？'], pitfalls: '避免把 ACK 当作业务确认。', example: '抓包观察三次报文。', category: '计算机网络', tags: ['TCP', '握手'], source: '真实面试记录', difficulty: '深入' }]);
	const parsed = parseStudyMarkdown(markdown);
	assert.equal(parsed.cards.length, 1);
	assert.equal(parsed.cards[0].question, 'TCP 如何建立连接？');
	assert.equal(parsed.cards[0].category, '计算机网络');
	assert.equal(parsed.cards[0].answer, 'SYN、SYN ACK、ACK。');
	assert.equal(parsed.cards[0].explanation, '双方都要确认初始序列号。');
	assert.deepEqual(parsed.cards[0].followUps, ['为什么不是两次？']);
	assert.equal(parsed.cards[0].pitfalls, '避免把 ACK 当作业务确认。');
	assert.equal(parsed.cards[0].example, '抓包观察三次报文。');
	assert.deepEqual(parsed.cards[0].tags, ['TCP', '握手']);
	assert.equal(parsed.cards[0].source, '真实面试记录');
});

test('Markdown 预览提示超长字段并保留题目来源行号', () => {
	const parsed = parseStudyMarkdown(`# 操作系统\n\n## ${'超长标题'.repeat(510)}\n\n**回答重点**\n${'答案'.repeat(6100)}`);
	assert.equal(parsed.cards[0].sourceLine, 3);
	assert.deepEqual(parsed.cards[0].fieldWarnings, ['题目超过 2000 字', '回答重点超过 12000 字']);
	assert.equal(parsed.cards[0].question.length, 2000);
	assert.equal(parsed.cards[0].answer.length, 12000);
});

test('Markdown 合并重复问题时保留单题允许的全部追问', () => {
	const first_group = Array.from({ length: 15 }, (_, index) => `- 追问 ${index + 1}`).join('\n');
	const second_group = Array.from({ length: 10 }, (_, index) => `- 追问 ${index + 16}`).join('\n');
	const markdown = `## 线程池是什么\n**追问**\n${first_group}\n## 线程池是什么？\n**追问**\n${second_group}`;
	const parsed = parseStudyMarkdown(markdown);
	assert.equal(parsed.cards.length, 1);
	assert.equal(parsed.cards[0].followUps.length, 25);
});

test('Markdown 题库识别分级编号清单中的 70 道空答案题及追问', () => {
	const markdown = [
		'# 求职题库',
		'## P0 · 1 题',
		'### Day 1 · C++（1 题）',
		'#### 1. 虚函数如何实现多态？',
		'- 追问：vtable 在哪里？',
		'## P1 · 2 题',
		'**操作系统（1）**',
		'31. 进程和线程有什么区别',
		'- 追问：线程切换为什么较快？',
		'**并发（1）**',
		'61. **单例如何保证线程安全**（P2）',
		'- 追问：双重检查锁需要注意什么？',
	].join('\n');
	const parsed = parseStudyMarkdown(markdown);
	assert.equal(parsed.cards.length, 3);
	assert.deepEqual(parsed.cards.map((card) => card.category), ['C++', '操作系统', '并发']);
	assert.deepEqual(parsed.cards.map((card) => card.answer), ['', '', '']);
	assert.deepEqual(parsed.cards.map((card) => card.followUps.length), [1, 1, 1]);
	assert.equal(parsed.cards[2].question, '单例如何保证线程安全（P2）');
});

test('Markdown 代码块中的标题不会误拆成题目', () => {
	const parsed = parseStudyMarkdown('## 代码示例\n\n**回答重点**\n```md\n## 这只是代码里的标题\n```\n\n## 下一道题');
	assert.equal(parsed.cards.length, 2);
	assert.match(parsed.cards[0].answer, /## 这只是代码里的标题/);
});

test('Markdown 答案中的编号步骤不会误拆成题目', () => {
	const markdown = [
		'## C++ 编译流程是什么？',
		'**回答重点**',
		'1. 预处理',
		'2. 编译和汇编',
		'## C# 和 C++ 有什么区别？',
		'**回答重点**',
		'1. C# 运行在 CLR 上。',
		'## P1 · 2 题',
		'**编译方向（2）**',
		'31. 编译器的五个阶段分别是什么？',
		'**回答重点**',
		'1. 预处理',
		'2. 编译',
		'32. C++ 的链接阶段会做什么？',
	].join('\n');
	const parsed = parseStudyMarkdown(markdown);
	assert.equal(parsed.cards.length, 4);
	assert.match(parsed.cards[0].answer, /2\. 编译和汇编/);
	assert.match(parsed.cards[2].answer, /2\. 编译/);
	assert.match(parsed.cards[3].question, /链接阶段/);
});

test('题目去重保留 C、C++ 和 C# 的语言符号差异', () => {
	const parsed = parseStudyMarkdown('## C 语言有什么特点？\n\n## C++ 语言有什么特点？\n\n## C# 语言有什么特点？');
	assert.equal(parsed.cards.length, 3);
	assert.equal(normalizeStudyQuestion('C++ 是什么？'), normalizeStudyQuestion('C++是什么'));
	assert.notEqual(normalizeStudyQuestion('C++ 是什么？'), normalizeStudyQuestion('C# 是什么？'));
});

test('Vue 与旧工作台中的简历、面试导航顺序一致', () => {
	const vue_source = readFileSync(new URL('../frontend/src/App.vue', import.meta.url), 'utf8');
	const legacy_source = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
	const vue_nav = vue_source.match(/<nav class="nav" aria-label="求职功能">([\s\S]*?)<\/nav>/)?.[1] ?? '';
	const legacy_nav = legacy_source.match(/<nav class="nav" id="tabs">([\s\S]*?)<\/nav>/)?.[1] ?? '';
	const labels = (source) => [...source.matchAll(/<span>([^<]+)<\/span>/g)].map((match) => match[1]);
	assert.deepEqual(labels(vue_nav), labels(legacy_nav));
});

test('复习间隔按评价可预测且有上限', () => {
	assert.equal(reviewInterval('again', 40), 1);
	assert.equal(reviewInterval('hard', 0), 2);
	assert.equal(reviewInterval('hard', 10), 15);
	assert.equal(reviewInterval('good', 0), 4);
	assert.equal(reviewInterval('good', 120), 180);
	assert.throws(() => reviewInterval('unknown'), /评价无效/);
});

test('首页复习摘要只返回当天到期数量，不暴露题库正文', async () => {
	await with_server(async ({ base }) => {
		const added = await post_json(base, { type: 'studyCard', cardId: 'sc_summary', data: { question: '题库隐私内容', answer: '只应从面试页读取' } });
		assert.equal(added.status, 200);
		const response = await fetch(`${base}/api/interviews/summary`);
		assert.equal(response.status, 200);
		const summary = await response.json();
		assert.equal(summary.reviewDue, 1);
		assert.match(summary.day, /^\d{4}-\d{2}-\d{2}$/);
		assert.equal(Object.hasOwn(summary, 'cards'), false);
	});
});
test('回放面试与复习事件可恢复间隔、错误次数和归档状态', () => {
	const today = new Date(2026, 11, 18, 12);
	const events = [
		{ type: 'interviewSession', sessionId: 'is1', at: '2026-12-17T10:00:00.000Z', data: { company: '示例公司', title: '后端工程师', stage: 'first_round', scheduledDate: '2026-12-20', status: 'planned', questions: [{ id: 'q1', question: '线程池参数是什么？', answer: '核心数、最大数和队列等', followUps: ['如何选择'], studyCardId: '' }] } },
		{ type: 'studyCard', cardId: 'sc1', at: '2026-12-17T10:01:00.000Z', data: { question: '如何選擇线程池参数？', answer: '依据任務类型和资源约束。', category: '并发' } },
		{ type: 'studyReview', cardId: 'sc1', reviewId: 'r1', rating: 'good', at: '2026-12-18T08:00:00.000Z' },
		{ type: 'studyCardArchive', cardId: 'sc1', at: '2026-12-18T09:00:00.000Z' },
	];
	const folded = foldInterview(events, [], today);
	assert.equal(folded.sessions[0].questions[0].followUps[0], '如何选择');
	assert.equal(folded.cards.length, 0);
	assert.equal(folded.archivedCards[0].reviewCount, 1);
	assert.equal(folded.archivedCards[0].dueDate, '2026-12-22');
});

test('面试安排建立唯一关联待办，改期复用同一待办，完成后从日历提醒中消失', async () => {
	await with_server(async ({ base }) => {
		await add_application(base);
		const created = await post_json(base, {
			type: 'interviewSession',
			sessionId: 'is_round1',
			data: { appId: 'app_interview', stage: 'first_round', scheduledDate: '2099-01-05', time: '10:30', questions: [] },
		});
		assert.equal(created.status, 200);
		const created_json = await created.json();
		const first_todo_id = created_json.interviews.sessions[0].todoId;
		assert.ok(first_todo_id);
		assert.equal(created_json.state.todos.filter((todo) => todo.interviewSessionId === 'is_round1').length, 1);
		assert.equal(created_json.state.todos.find((todo) => todo.id === first_todo_id).appId, 'app_interview');
		const edited = await post_json(base, {
			type: 'interviewSessionEdit',
			sessionId: 'is_round1',
			data: { ...created_json.interviews.sessions[0], scheduledDate: '2099-01-08', time: '14:00' },
		});
		assert.equal(edited.status, 200);
		const edited_json = await edited.json();
		assert.equal(edited_json.interviews.sessions[0].todoId, first_todo_id);
		assert.equal(edited_json.state.todos.filter((todo) => todo.interviewSessionId === 'is_round1' && !todo.droppedAt).length, 1);
		assert.equal(edited_json.state.todos.find((todo) => todo.id === first_todo_id).date, '2099-01-08');
		const completed = await post_json(base, {
			type: 'interviewSessionEdit',
			sessionId: 'is_round1',
			data: { ...edited_json.interviews.sessions[0], status: 'completed', result: '进入二面' },
		});
		assert.equal(completed.status, 200);
		const completed_json = await completed.json();
		assert.equal(completed_json.interviews.sessions[0].status, 'completed');
		assert.ok(completed_json.state.todos.find((todo) => todo.id === first_todo_id).doneAt);
	});
});

test('面经问题转题库一次写入关联，两边刷新仍可回看', async () => {
	await with_server(async ({ base, log_file }) => {
		await add_application(base);
		await post_json(base, { type: 'interviewSession', sessionId: 'is_notes', data: { appId: 'app_interview', stage: 'first_round', questions: [{ id: 'q_note', question: '解释 Promise.all。', answer: '并行等待多个 Promise 全部完成。', followUps: ['其中一个失败会怎样？'] }] } });
		const before = readFileSync(log_file, 'utf8').trim().split(/\r?\n/).length;
		const linked = await post_json(base, { type: 'interviewQuestionToCard', sessionId: 'is_notes', questionId: 'q_note', cardId: 'sc_from_interview', data: { category: 'JavaScript', source: '个人面试记录' } });
		assert.equal(linked.status, 200);
		const linked_json = await linked.json();
		assert.equal(linked_json.interviews.sessions[0].questions[0].studyCardId, 'sc_from_interview');
		assert.equal(linked_json.interviews.cards[0].question, '解释 Promise.all。');
		assert.equal(readFileSync(log_file, 'utf8').trim().split(/\r?\n/).length - before, 2);
		const refreshed = await fetch(`${base}/api/interviews`);
		const refreshed_json = await refreshed.json();
		assert.equal(refreshed_json.sessions[0].questions[0].studyCardId, 'sc_from_interview');
		assert.equal(refreshed_json.cards.length, 1);
	});
});

test('重复问题被拒绝，归档面试同时清除未完成的日历事项', async () => {
	await with_server(async ({ base }) => {
		await add_application(base);
		const created = await post_json(base, { type: 'interviewSession', sessionId: 'is_archive', data: { appId: 'app_interview', stage: 'hr_round', scheduledDate: '2099-02-01' } });
		const session = (await created.json()).interviews.sessions[0];
		const first = await post_json(base, { type: 'studyCard', cardId: 'sc_original', data: { question: '什么是 Event Loop？', answer: 'JavaScript 的任务调度机制。' } });
		assert.equal(first.status, 200);
		const before_duplicate = await fetch(`${base}/api/interviews`);
		assert.equal((await before_duplicate.json()).cards.length, 1);
		const duplicate = await post_json(base, { type: 'studyCard', cardId: 'sc_duplicate', data: { question: '什么是Event Loop', answer: '重复题目。' } });
		assert.equal(duplicate.status, 400);
		assert.match((await duplicate.json()).error, /已有相同问题/);
		const archived = await post_json(base, { type: 'interviewSessionArchive', sessionId: session.id });
		assert.equal(archived.status, 200);
		const archived_json = await archived.json();
		assert.equal(archived_json.interviews.sessions.length, 0);
		assert.ok(archived_json.state.todos.find((todo) => todo.id === session.todoId).droppedAt);
	});
});

test('面试预约待办无法从普通待办入口单独改动', async () => {
	await with_server(async ({ base }) => {
		await add_application(base);
		const response = await post_json(base, { type: 'interviewSession', sessionId: 'is_guarded', data: { appId: 'app_interview', stage: 'second_round', scheduledDate: '2099-03-10' } });
		const session = (await response.json()).interviews.sessions[0];
		const attempt = await post_json(base, { type: 'todoDrop', todoId: session.todoId });
		assert.equal(attempt.status, 400);
		assert.match((await attempt.json()).error, /面试页面/);
	});
});

test('投递移入回收站后历史面经仍可读取和继续编辑', async () => {
	await with_server(async ({ base }) => {
		await add_application(base);
		const created = await post_json(base, { type: 'interviewSession', sessionId: 'is_history', data: { appId: 'app_interview', stage: 'first_round', questions: [{ id: 'q_history', question: '如何解释缓存一致性？', answer: '说明缓存和数据源的更新策略。' }] } });
		assert.equal(created.status, 200);
		const removed = await post_json(base, '/api/events', { type: 'applicationDelete', appId: 'app_interview', stageVersion: 0 });
		assert.equal(removed.status, 200);
		const fetched = await fetch(`${base}/api/interviews`);
		const data = await fetched.json();
		assert.equal(data.sessions.length, 1);
		assert.equal(data.sessions[0].company, '示例公司');
		const edited = await post_json(base, { type: 'interviewSessionEdit', sessionId: 'is_history', data: { ...data.sessions[0], summary: '保留历史岗位快照' } });
		assert.equal(edited.status, 200);
		assert.equal((await edited.json()).interviews.sessions[0].summary, '保留历史岗位快照');
	});
});

test('Markdown 批量导入保留空答案题且不把它们安排复习，重导不会重复', async () => {
	await with_server(async ({ base, directory }) => {
		const markdown = [
			'## 问题一', '', '**回答重点**', '答案一', '',
			'## 问题二', '', '**回答重点**', '答案二',
		].join('\n');
		const imported = await post_json(base, { type: 'studyCardImport', markdown, filename: 'personal.md' });
		assert.equal(imported.status, 200);
		const imported_state = await imported.json();
		assert.equal(imported_state.interviews.cards.length, 2);
		assert.deepEqual(imported_state.importResult, { added: 2, skipped: 0 });
		const log_line_count = readFileSync(join(directory, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).length;
		const duplicate_import = await post_json(base, { type: 'studyCardImport', markdown, filename: 'personal.md' });
		assert.equal(duplicate_import.status, 200);
		assert.deepEqual((await duplicate_import.json()).importResult, { added: 0, skipped: 2 });
		assert.equal(readFileSync(join(directory, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).length, log_line_count);
		const current = await (await fetch(`${base}/api/interviews`)).json();
		assert.equal(current.cards.length, 2);
		assert.equal(current.cards[0].source, 'personal.md');
	});
});

test('题库导入预览标出来源行、已有题和文件重复，并只保存确认选择的修改项', async () => {
	await with_server(async ({ base }) => {
		await post_json(base, { type: 'studyCard', cardId: 'sc_preview_existing', data: { question: '已有网络题', answer: '原答案', category: '计算机网络' } });
		const markdown = ['# 计算机网络', '## 已有网络题', '**回答重点**', '文件答案', '## 新网络题', '- 追问：如何验证？', '## 新网络题？'].join('\n');
		const preview_response = await post_json(base, '/api/interviews/import-preview', { markdown, filename: 'network.md' });
		assert.equal(preview_response.status, 200);
		const preview = await preview_response.json();
		assert.equal(preview.totalCount, 3);
		assert.equal(preview.cards.length, 2);
		assert.equal(preview.cards[0].importStatus, '已有题目');
		assert.equal(preview.cards[0].sourceLine, 2);
		assert.equal(preview.cards[1].importStatus, '文件内重复');
		assert.equal(preview.cards[1].category, '计算机网络');
		assert.equal(preview.cards[1].sourceLine, 5);
		assert.deepEqual(preview.cards[1].duplicateLines, [7]);
		const saved = await post_json(base, { type: 'studyCardImport', filename: 'network.md', markdown, selectedCards: [{ sourceQuestion: '新网络题', question: '新网络题（已核对）', answer: '核对后的答案', explanation: '', followUps: ['如何验证？'], pitfalls: '', example: '', category: '计算机网络', tags: [], source: '', difficulty: '进阶' }] });
		assert.equal(saved.status, 200);
		const state = await saved.json();
		assert.deepEqual(state.importResult, { added: 1, skipped: 2 });
		assert.ok(state.interviews.cards.some((card) => card.question === '新网络题（已核对）' && card.answer === '核对后的答案'));
	});
});

test('Markdown 在 180 KB 文件限制内时，JSON 换行转义超过 256 KB 仍可预览和确认', async () => {
	await with_server(async ({ base }) => {
		const markdown = `## 换行较多的题目\n${'\n'.repeat(140_000)}`;
		assert.ok(Buffer.byteLength(markdown, 'utf8') < 180 * 1024);
		assert.ok(Buffer.byteLength(JSON.stringify({ markdown }), 'utf8') > 256 * 1024);
		const preview = await post_json(base, '/api/interviews/import-preview', { markdown, filename: 'blank-lines.md' });
		assert.equal(preview.status, 200);
		const saved = await post_json(base, { type: 'studyCardImport', markdown, filename: 'blank-lines.md', selectedCards: [{ sourceQuestion: '换行较多的题目', question: '换行较多的题目', answer: '', category: '技术基础', followUps: [] }] });
		assert.equal(saved.status, 200);
		assert.equal((await saved.json()).interviews.cards.length, 1);
	});
});

test('题库批量归档与恢复一次提交，保留复习记录并拒绝过期选择', async () => {
	await with_server(async ({ base }) => {
		await post_json(base, { type: 'studyCard', cardId: 'sc_bulk_a', data: { question: '题目甲', answer: '答案甲' } });
		await post_json(base, { type: 'studyCard', cardId: 'sc_bulk_b', data: { question: '题目乙', answer: '答案乙' } });
		await post_json(base, { type: 'studyReview', cardId: 'sc_bulk_a', reviewId: 'rv_bulk_a', rating: 'good' });
		const archived = await post_json(base, { type: 'studyCardsArchive', cardIds: ['sc_bulk_a', 'sc_bulk_b'] });
		assert.equal(archived.status, 200);
		const archived_state = (await archived.json()).interviews;
		assert.equal(archived_state.cards.length, 0);
		assert.equal(archived_state.archivedCards.length, 2);
		assert.equal(archived_state.archivedCards.find((card) => card.id === 'sc_bulk_a').reviewCount, 1);
		assert.equal((await post_json(base, { type: 'studyCardsRestore', cardIds: ['sc_bulk_a', 'sc_bulk_a'] })).status, 400);
		const restored = await post_json(base, { type: 'studyCardsRestore', cardIds: ['sc_bulk_a', 'sc_bulk_b'] });
		assert.equal(restored.status, 200);
		const restored_state = (await restored.json()).interviews;
		assert.equal(restored_state.cards.length, 2);
		assert.equal(restored_state.cards.find((card) => card.id === 'sc_bulk_a').reviewCount, 1);
		assert.equal((await post_json(base, { type: 'studyCardsArchive', cardIds: ['missing_card'] })).status, 400);
	});
});

test('重复题库文件重导时只补入缺少的问题并保留已有复习记录', async () => {
	await with_server(async ({ base }) => {
		await post_json(base, { type: 'studyCard', cardId: 'sc_partial', data: { question: '问题一', answer: '已有答案' } });
		await post_json(base, { type: 'studyReview', cardId: 'sc_partial', reviewId: 'rv_partial', rating: 'good' });
		const imported = await post_json(base, { type: 'studyCardImport', markdown: '## 问题一\n\n**回答重点**\n文件中的答案\n\n## 问题二', filename: 'questions.md' });
		assert.equal(imported.status, 200);
		const imported_payload = await imported.json();
		const cards = imported_payload.interviews.cards;
		assert.deepEqual(imported_payload.importResult, { added: 1, skipped: 1 });
		assert.equal(cards.length, 2);
		assert.equal(cards.find((card) => card.id === 'sc_partial').reviewCount, 1);
		assert.ok(cards.some((card) => card.question === '问题二' && card.answer === ''));
	});
});

test('同一 Markdown 文件中的重复题会合并并明确统计，C++ 与 C# 都保留', async () => {
	await with_server(async ({ base }) => {
		const markdown = [
			'## 什么是线程池？',
			'- 追问：核心线程数如何设置？',
			'## 什么是线程池',
			'**回答重点**',
			'复用线程并限制并发。',
			'## C++ 如何实现多态？',
			'## C# 如何实现多态？',
		].join('\n');
		const imported = await post_json(base, { type: 'studyCardImport', markdown, filename: 'languages.md' });
		assert.equal(imported.status, 200);
		const payload = await imported.json();
		assert.deepEqual(payload.importResult, { added: 3, skipped: 1 });
		assert.equal(payload.interviews.cards.length, 3);
		assert.ok(payload.interviews.cards.some((card) => card.question === '什么是线程池？' && card.answer === '复用线程并限制并发。' && card.followUps.includes('核心线程数如何设置？')));
		assert.ok(payload.interviews.cards.some((card) => card.question.startsWith('C++')));
		assert.ok(payload.interviews.cards.some((card) => card.question.startsWith('C#')));
	});
});

test('Markdown 导入的空答案题会持久化并在补充答案后加入复习', async () => {
	await with_server(async ({ base }) => {
		const imported = await post_json(base, { type: 'studyCardImport', markdown: '## 线程池是什么？\n- 追问：如何处理任务队列？', filename: 'questions.md' });
		assert.equal(imported.status, 200);
		const imported_state = await imported.json();
		assert.equal(imported_state.interviews.cards.length, 1);
		assert.equal(imported_state.interviews.cards[0].answer, '');
		assert.deepEqual(imported_state.interviews.cards[0].followUps, ['如何处理任务队列？']);
		assert.equal(imported_state.interviews.cards[0].source, 'questions.md');
		assert.equal((await (await fetch(`${base}/api/interviews/summary`)).json()).reviewDue, 0);
		const card = imported_state.interviews.cards[0];
		const edited = await post_json(base, { type: 'studyCardEdit', cardId: card.id, data: { ...card, answer: '复用线程并限制并发。' } });
		assert.equal(edited.status, 200);
		assert.equal((await edited.json()).interviews.cards[0].answer, '复用线程并限制并发。');
		assert.equal((await (await fetch(`${base}/api/interviews/summary`)).json()).reviewDue, 1);
	});
});

test('没有答案的导入题可以口述自评并获得下次复习日期', async () => {
	await with_server(async ({ base }) => {
		const imported = await post_json(base, { type: 'studyCardImport', markdown: '## 暂时没有答案的问题', filename: 'oral.md' });
		const card = (await imported.json()).interviews.cards[0];
		const reviewed = await post_json(base, { type: 'studyReview', cardId: card.id, reviewId: 'rv_oral', rating: 'hard' });
		assert.equal(reviewed.status, 200);
		const practiced = (await reviewed.json()).interviews.cards[0];
		assert.equal(practiced.answer, '');
		assert.equal(practiced.reviewCount, 1);
		assert.ok(practiced.dueDate > new Date().toISOString().slice(0, 10));
		assert.equal((await (await fetch(`${base}/api/interviews/summary`)).json()).reviewDue, 0);
	});
});

test('归档面经恢复时重新建立一个日历事项，归档题目恢复原复习记录', async () => {
	await with_server(async ({ base }) => {
		await add_application(base);
		const created = await post_json(base, { type: 'interviewSession', sessionId: 'is_restore', data: { appId: 'app_interview', stage: 'second_round', scheduledDate: '2099-05-12' } });
		const created_session = (await created.json()).interviews.sessions[0];
		await post_json(base, { type: 'studyCard', cardId: 'sc_restore', data: { question: '什么是幂等？', answer: '相同操作重复执行产生相同结果。' } });
		await post_json(base, { type: 'studyReview', cardId: 'sc_restore', reviewId: 'rv_restore', rating: 'good' });
		const archive_session = await post_json(base, { type: 'interviewSessionArchive', sessionId: 'is_restore' });
		assert.equal(archive_session.status, 200);
		const archive_card = await post_json(base, { type: 'studyCardArchive', cardId: 'sc_restore' });
		assert.equal(archive_card.status, 200);
		const restore_session = await post_json(base, { type: 'interviewSessionRestore', sessionId: 'is_restore' });
		assert.equal(restore_session.status, 200);
		const restored_session_state = await restore_session.json();
		assert.equal(restored_session_state.interviews.sessions.length, 1);
		assert.notEqual(restored_session_state.interviews.sessions[0].todoId, created_session.todoId);
		assert.equal(restored_session_state.state.todos.filter((todo) => todo.interviewSessionId === 'is_restore' && !todo.doneAt && !todo.droppedAt).length, 1);
		const restore_card = await post_json(base, { type: 'studyCardRestore', cardId: 'sc_restore' });
		assert.equal(restore_card.status, 200);
		const restored_card = (await restore_card.json()).interviews.cards[0];
		assert.equal(restored_card.reviewCount, 1);
		const expected_day=new Date() // 真实复习使用本地日期。
		expected_day.setDate(expected_day.getDate()+4) // 按自然日计算下次复习。
		assert.equal(restored_card.dueDate, [expected_day.getFullYear(),String(expected_day.getMonth()+1).padStart(2,'0'),String(expected_day.getDate()).padStart(2,'0')].join('-'));
	});
});
