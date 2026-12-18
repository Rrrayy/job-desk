import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldInterview, normalizeStudyQuestion, parseInterviewSession, parseStudyCard, parseStudyMarkdown, reviewInterval } from '../core/interview.mjs';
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
