<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { exportStudyMarkdown } from '../../../core/interview-markdown.mjs';
import { loadApplicationState, loadInterviewState, previewStudyImport, saveInterviewEvent } from '../api';
import type { StudyImportPreviewCard } from '../api';
import type { ApplicationRecord, ApplicationState, InterviewQuestion, InterviewSession, InterviewState, StudyCard } from '../types';

type TabKey = 'home' | 'reports' | 'learning';
type LearningView = 'library' | 'review';
type FormQuestion = { id: string; question: string; questionType: string; category: string; algorithmCategory: string; algorithmCategories: string[]; answer: string; followUps: string; studyCardId: string; rating: string; reviewId: string; reviewedRating: string };
type SessionDraft = { appId: string; company: string; title: string; stage: string; status: InterviewSession['status']; scheduledDate: string; time: string; format: string; result: string; summary: string };
type CardDraft = { question: string; answer: string; explanation: string; followUps: string; pitfalls: string; example: string; category: string; tags: string; source: string; difficulty: string };

const tabs: Array<{ id: TabKey; label: string }> = [
	{ id: 'home', label: '准备中' },
	{ id: 'reports', label: '我的面经' },
	{ id: 'learning', label: '题库与复习' },
];
const stages = [
	{ id: 'written_test', label: '笔试 / 测评' },
	{ id: 'ai_interview', label: 'AI 面' },
	{ id: 'first_round', label: '一面' },
	{ id: 'second_round', label: '二面' },
	{ id: 'third_round', label: '三面' },
	{ id: 'hr_round', label: 'HR 面' },
	{ id: 'other', label: '其他' },
];
const question_types = ['算法题', '专业知识', '项目深挖', '系统设计', '岗位实操', '行为面试', 'HR / 沟通', '其他'];
const knowledge_domains = ['计算机网络', '计算机组成原理', '操作系统', 'Linux', '数据结构', 'C', 'C++', 'Java', 'Python', 'Go', 'JavaScript / TypeScript', 'C# / .NET', 'Rust', '数据库与 SQL', 'Redis', '消息队列', '并发与多线程', '分布式系统', '系统设计', '云计算与容器', '网络安全', '测试与质量', '性能优化', '人工智能与机器学习', '大语言模型 / RAG / Agent', '前端开发', '后端开发', '移动端开发', '嵌入式开发', '产品经理', '交互与视觉设计', '运营', '销售', '市场营销', '财务', '客户服务', '项目管理', '通用职场能力'];
const algorithm_categories = ['数组与字符串', '双指针与滑动窗口', '哈希表', '链表', '栈与队列', '二叉树与递归', '堆与优先队列', '图与搜索', '二分查找', '回溯', '贪心', '动态规划', '排序', '位运算', '数学与概率', '数据结构设计', '并发编程题', '其他算法题'];
const state = ref<ApplicationState | null>(null);
const interview_data = ref<InterviewState | null>(null);
const active_tab = ref<TabKey>('home');
const learning_view = ref<LearningView>('library');
const show_archived = ref(false);
const bulk_selection = ref(false);
const selected_card_ids = ref<string[]>([]);
const practice_active = ref(false);
const practice_queue = ref<string[]>([]);
const practice_category = ref('all');
const practice_source = ref('all');
const practice_weak_only = ref(false);
const practice_completed = ref(0);
const loading = ref(true);
const saving = ref(false);
const error_message = ref('');
const feedback = ref('');
const query = ref('');
const category_filter = ref('all');
const report_type_filter = ref('all');
const report_domain_filter = ref('all');
const session_dialog = ref<HTMLDialogElement | null>(null);
const card_dialog = ref<HTMLDialogElement | null>(null);
const import_input = ref<HTMLInputElement | null>(null);
const editing_session_id = ref('');
const editing_card_id = ref('');
const is_new_session = ref(true);
const is_new_card = ref(true);
const card_draft_id = ref('');
const current_review_id = ref('');
const answer_visible = ref(false);
const request_controller = new AbortController();
const import_preview = ref<{ filename: string; markdown: string; totalCount: number; cards: Array<StudyImportPreviewCard & { selected: boolean; followUpsText: string }> } | null>(null);

const blank_session = (): SessionDraft => ({ appId: '', company: '', title: '', stage: 'first_round', status: 'planned', scheduledDate: '', time: '', format: '', result: '', summary: '' });
const blank_card = (): CardDraft => ({ question: '', answer: '', explanation: '', followUps: '', pitfalls: '', example: '', category: '未分类', tags: '', source: '', difficulty: '进阶' });
const session_draft = ref<SessionDraft>(blank_session());
const card_draft = ref<CardDraft>(blank_card());
const form_questions = ref<FormQuestion[]>([]);
const expanded_question_id = ref('');
const today = ref(local_date());
const date_timer = window.setInterval(() => { today.value = local_date(); }, 60_000);
onUnmounted(() => window.clearInterval(date_timer));

function local_date(date = new Date()): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function create_id(prefix: string): string {
	return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
}

function stage_label(stage: string): string {
	return stages.find((item) => item.id === stage)?.label ?? stage;
}

function question_rating_label(rating: string): string {
	return rating === 'good' ? '答得好' : rating === 'partial' ? '答得不稳' : rating === 'missed' ? '没答出来' : '待整理';
}

function category_label(category: string): string {
	return !category || category === '未分类' ? '待分类' : category;
}

function toggle_algorithm_category(item: FormQuestion, category: string): void {
	item.algorithmCategories=item.algorithmCategories.includes(category)?item.algorithmCategories.filter((value)=>value!==category):[...item.algorithmCategories,category];
	item.algorithmCategory=item.algorithmCategories[0]??'';
}

function question_card(question: Pick<InterviewQuestion,'studyCardId'>): StudyCard | undefined {
	return interview_data.value?.cards.find((card) => card.id === question.studyCardId) ?? interview_data.value?.archivedCards.find((card) => card.id === question.studyCardId);
}

function question_review_label(question: Pick<InterviewQuestion,'studyCardId'>): string {
	const card=question_card(question);
	if(!card) return '保存后加入题库并安排复习';
	if(card.archivedAt) return '题卡已归档，可在题库恢复';
	return card.dueDate<=today.value?'今天待复习':`下次复习 ${card.dueDate}`;
}

function review_interval(rating: 'again' | 'hard' | 'good', previous = active_review_card.value?.intervalDays ?? 0): number {
	if (rating === 'again') return 1;
	if (rating === 'hard') return Math.min(90, previous ? Math.max(2, Math.round(previous * 1.5)) : 2);
	return Math.min(180, previous ? Math.max(previous + 1, Math.round(previous * 2.2)) : 4);
}

function format_date(date: string): string {
	if (!date) return '时间待定';
	const value = new Date(`${date}T00:00:00`);
	if (Number.isNaN(value.getTime())) return date;
	return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }).format(value);
}

async function refresh(): Promise<void> {
	loading.value = true;
	error_message.value = '';
	try {
		const [application_state, learning_state] = await Promise.all([
			loadApplicationState(request_controller.signal),
			loadInterviewState(request_controller.signal),
		]);
		state.value = application_state;
		interview_data.value = learning_state;
	} catch (error) {
		if (request_controller.signal.aborted) return;
		error_message.value = error instanceof Error ? error.message : '暂时读不到面试资料';
	} finally {
		if (!request_controller.signal.aborted) loading.value = false;
	}
}

const applications = computed(() => state.value?.apps ?? []);
const linked_application_missing = computed(() => Boolean(session_draft.value.appId && !applications.value.some((item) => item.id === session_draft.value.appId)));
const sessions = computed(() => interview_data.value?.sessions ?? []);
const cards = computed(() => interview_data.value?.cards ?? []);
const categories = computed(() => [...new Set([...cards.value, ...(interview_data.value?.archivedCards ?? [])].map((item) => item.category))].sort((left, right) => left === '未分类' ? 1 : right === '未分类' ? -1 : left.localeCompare(right, 'zh-CN')));
const report_domains = computed(() => [...new Set([...knowledge_domains,...algorithm_categories,...sessions.value.flatMap((session) => session.questions.flatMap((question) => [question.category,...(question.algorithmCategories??[]),question.algorithmCategory].filter((category) => category && category !== '未分类'))),...(sessions.value.some((session) => session.questions.some((question) => question.questionType!=='算法题'&&(!question.category||question.category==='未分类')))?['待分类']:[])])].sort((left, right) => left.localeCompare(right, 'zh-CN')));
const today_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate === today.value).sort((left, right) => left.time.localeCompare(right.time)));
const upcoming_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate > today.value).slice(0, 5));
const overdue_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate && item.scheduledDate < today.value));
const due_cards = computed(() => cards.value.filter((item) => (item.answer || item.reviewCount > 0) && item.dueDate <= today.value));
const next_review_card = computed(() => due_cards.value[0] ?? null);
const oral_cards = computed(() => cards.value.filter((item) => !item.answer && item.reviewCount === 0));
const practice_sources = computed(() => [...new Set(cards.value.map((card) => card.source.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN')));
const practice_candidates = computed(() => cards.value.filter((card) => {
	const matches_category = practice_category.value === 'all' || card.category === practice_category.value;
	const matches_source = practice_source.value === 'all' || (practice_source.value === 'unspecified' ? !card.source : card.source === practice_source.value);
	const matches_weak = !practice_weak_only.value || card.lapses > 0 || card.reviews.some((review) => review.rating === 'again' || review.rating === 'hard');
	return matches_category && matches_source && matches_weak;
}));
const active_review_card = computed(() => practice_active.value ? cards.value.find((card) => card.id === practice_queue.value[0]) ?? null : next_review_card.value ?? oral_cards.value[0] ?? null);
const reviewed_today = computed(() => cards.value.reduce((count, card) => count + card.reviews.filter((review) => local_date(new Date(review.at)) === today.value).length, 0));
const filtered_sessions = computed(() => {
	const needle = query.value.trim().toLocaleLowerCase();
	return [...sessions.value].filter((item) => {
		const matches_query = !needle || [item.company, item.title, item.summary, ...item.questions.map((question) => question.question)].join(' ').toLocaleLowerCase().includes(needle);
		const matches_type = report_type_filter.value === 'all' || item.questions.some((question) => (question.questionType || '其他') === report_type_filter.value);
		const matches_domain = report_domain_filter.value === 'all' || item.questions.some((question) => question.questionType==='算法题'?(question.algorithmCategories??[question.algorithmCategory]).includes(report_domain_filter.value):category_label(question.category)===report_domain_filter.value);
		return matches_query && matches_type && matches_domain;
	}).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
});
const displayed_sessions = computed(() => {
	if (show_archived.value) return interview_data.value?.archivedSessions ?? [];
	return filtered_sessions.value;
});
const filtered_cards = computed(() => {
	const needle = query.value.trim().toLocaleLowerCase();
	return cards.value.filter((item) => {
		const matches_query = !needle || [item.question, item.answer, item.category, ...item.tags].join(' ').toLocaleLowerCase().includes(needle);
	return matches_query && (category_filter.value === 'all' || category_label(item.category) === category_filter.value);
	});
});
const filtered_archived_cards = computed(() => {
	const needle = query.value.trim().toLocaleLowerCase();
	return (interview_data.value?.archivedCards ?? []).filter((item) => {
		const matches_query = !needle || [item.question, item.answer, item.category, ...item.tags].join(' ').toLocaleLowerCase().includes(needle);
		return matches_query && (category_filter.value === 'all' || category_label(item.category) === category_filter.value);
	});
});
const displayed_cards = computed(() => {
	if (show_archived.value) return filtered_archived_cards.value;
	return filtered_cards.value;
});
watch([category_filter, query, show_archived], () => { selected_card_ids.value = []; });
const completed_sessions = computed(() => sessions.value.filter((item) => item.status === 'completed').length);

function open_session(session?: InterviewSession): void {
	if (session && show_archived.value) return;
	is_new_session.value = !session;
	editing_session_id.value = session?.id ?? create_id('is');
	session_draft.value = session ? { ...session } : blank_session();
	form_questions.value = session?.questions.map((item) => ({ ...item, questionType: item.questionType || '其他', category: item.questionType==='算法题'?'算法题':item.category || '未分类', algorithmCategory: item.algorithmCategory || '', algorithmCategories:[...new Set([...(item.algorithmCategories??[]),item.algorithmCategory].filter(Boolean))], reviewId: item.reviewId || '', reviewedRating: item.reviewedRating || '', followUps: item.followUps.join('\n') })) ?? [];
	expanded_question_id.value = '';
	session_dialog.value?.showModal();
}

function add_question(): void {
	const id=create_id('iq');
	form_questions.value.push({ id, question: '', questionType: '其他', category: '未分类', algorithmCategory: '', algorithmCategories:[], answer: '', followUps: '', studyCardId: '', rating: '', reviewId: '', reviewedRating: '' });
	expanded_question_id.value=id;
}

async function submit_session(event: Event): Promise<void> {
	event.preventDefault();
	if (saving.value) return;
	const selected_app = applications.value.find((item) => item.id === session_draft.value.appId);
	const data = {
		...session_draft.value,
		company: selected_app?.company ?? session_draft.value.company,
		title: selected_app?.title ?? session_draft.value.title,
		questions: form_questions.value.filter((item) => item.question.trim()).map((item) => ({
			...item,
			question: item.question.trim(),
			answer: item.answer.trim(),
			followUps: item.followUps.split(/\r?\n/).map((follow_up) => follow_up.trim()).filter(Boolean),
		})),
	};
	const saved = await save_event({ type: is_new_session.value ? 'interviewSession' : 'interviewSessionEdit', sessionId: editing_session_id.value, data });
	if (saved) session_dialog.value?.close();
}

function open_card(card?: StudyCard): void {
	is_new_card.value = !card;
	editing_card_id.value = card?.id ?? '';
	card_draft_id.value = card?.id ?? create_id('sc');
	card_draft.value = card ? {
		question: card.question,
		answer: card.answer,
		explanation: card.explanation,
		followUps: card.followUps.join('\n'),
		pitfalls: card.pitfalls,
		example: card.example,
		category: card.category,
		tags: card.tags.join(', '),
		source: card.source,
		difficulty: card.difficulty,
	} : blank_card();
	card_dialog.value?.showModal();
}

async function submit_card(event: Event): Promise<void> {
	event.preventDefault();
	const data = {
		...card_draft.value,
		followUps: card_draft.value.followUps.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
		tags: card_draft.value.tags.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
	};
	const saved = await save_event({ type: is_new_card.value ? 'studyCard' : 'studyCardEdit', cardId: card_draft_id.value, data });
	if (saved) card_dialog.value?.close();
}

async function save_event(event: Record<string, unknown>): Promise<boolean> {
	saving.value = true;
	error_message.value = '';
	feedback.value = '';
	try {
		const result = await saveInterviewEvent(event, request_controller.signal);
		interview_data.value = result.interviews;
		if (event.type === 'studyCardImport') {
			active_tab.value = 'learning';
			learning_view.value = 'library';
			show_archived.value = false;
			query.value = '';
			category_filter.value = 'all';
			import_preview.value = null;
		}
		if (event.type === 'interviewSession' || event.type === 'interviewSessionEdit') {
			const saved_session=result.interviews.sessions.find((item)=>item.id===event.sessionId);
			if(saved_session){
				form_questions.value=saved_session.questions.map((item)=>({...item,algorithmCategories:[...new Set([...(item.algorithmCategories??[]),item.algorithmCategory].filter(Boolean))],followUps:item.followUps.join('\n')}));
			}
			const result_count = result.interviewResult;
			feedback.value = result_count?.scheduled ? `已保存面试记录，${result_count.scheduled} 道题已加入复习${result_count.added ? `，新建题卡 ${result_count.added} 道` : '，相同题目已沿用原题卡'}` : result_count?.marked ? '面试记录已保存，已有题库关联和复习安排已保留' : '面试记录已保存';
		} else feedback.value = event.type === 'studyCardImport' ? `题库导入完成，新增 ${result.importResult?.added ?? 0} 道，跳过重复题 ${result.importResult?.skipped ?? 0} 道` : event.type === 'studyCardsArchive' ? `已归档 ${Array.isArray(event.cardIds) ? event.cardIds.length : 0} 道题，复习历史已保留` : event.type === 'studyCardsRestore' ? `已恢复 ${Array.isArray(event.cardIds) ? event.cardIds.length : 0} 道题，复习历史已保留` : '已保存';
		return true;
	} catch (error) {
		error_message.value = error instanceof Error ? error.message : '保存失败，请重试';
		return false;
	} finally {
		saving.value = false;
	}
}

async function import_markdown(event: Event): Promise<void> {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	if (!file) return;
	if (saving.value) return;
	if (file.size > 180 * 1024) {
		error_message.value = 'Markdown 文件不能超过 180 KB';
		input.value = '';
		return;
	}
	try {
		const markdown = await file.text();
		const result = await previewStudyImport(markdown, file.name, request_controller.signal);
		import_preview.value = { filename: file.name, markdown, totalCount: result.totalCount, cards: result.cards.map((card) => ({ ...card, followUpsText: card.followUps.join('\n'), selected: (card.importStatus === '待导入' || card.importStatus === '文件内重复') && !card.fieldWarnings?.length })) };
	} catch (error) {
		error_message.value = error instanceof Error ? error.message : '读取导入文件失败';
	} finally {
		input.value = '';
	}
}

async function confirm_study_import(): Promise<void> {
	if (!import_preview.value || saving.value) return;
	const selected_cards = import_preview.value.cards.filter((card) => card.selected).map(({ sourceQuestion, question, answer, explanation, followUpsText, pitfalls, example, category, tags, source, difficulty }) => ({ sourceQuestion, question, answer, explanation, followUps: followUpsText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean), pitfalls, example, category, tags, source, difficulty }));
	await save_event({ type: 'studyCardImport', filename: import_preview.value.filename, markdown: import_preview.value.markdown, selectedCards: selected_cards });
}

async function archive_session(session: InterviewSession): Promise<void> {
	if (!window.confirm(`把「${session.company} · ${stage_label(session.stage)}」移入归档吗？相关面试日程也会取消，面经数据会保留。`)) return;
	await save_event({ type: 'interviewSessionArchive', sessionId: session.id });
}

async function archive_or_restore_selected(): Promise<void> {
	const ids = selected_card_ids.value;
	if (!ids.length || saving.value) return;
	const restoring = show_archived.value;
	if (!window.confirm(`${restoring ? '恢复' : '归档'}当前筛选中选中的 ${ids.length} 道题吗？`)) return;
	const type = restoring ? 'studyCardsRestore' : 'studyCardsArchive';
	if (await save_event({ type, cardIds: ids })) {
		selected_card_ids.value = [];
		bulk_selection.value = false;
	}
}

async function archive_card(card: StudyCard): Promise<void> {
	if (!window.confirm(`把这道题移入归档吗？历史复习记录会保留。`)) return;
	await save_event({ type: 'studyCardArchive', cardId: card.id });
}

async function restore_item(type: 'interviewSessionRestore' | 'studyCardRestore', id: string): Promise<void> {
	await save_event(type === 'interviewSessionRestore' ? { type, sessionId: id } : { type, cardId: id });
}

async function rate_card(rating: 'again' | 'hard' | 'good'): Promise<void> {
	if (!active_review_card.value || saving.value) return;
	if (!current_review_id.value) current_review_id.value = create_id('rv');
	const saved = await save_event({ type: 'studyReview', cardId: active_review_card.value.id, reviewId: current_review_id.value, rating });
	if (saved) {
		answer_visible.value = false;
		current_review_id.value = '';
		if (practice_active.value) {
			practice_queue.value = practice_queue.value.slice(1);
			practice_completed.value += 1;
		}
	}
}

function start_review(): void {
	practice_active.value = false;
	practice_queue.value = [];
	active_tab.value = 'learning';
	learning_view.value = 'review';
	answer_visible.value = false;
}

function start_practice(): void {
	if (!practice_candidates.value.length) return;
	practice_queue.value = practice_candidates.value.map((card) => card.id);
	practice_completed.value = 0;
	practice_active.value = true;
	answer_visible.value = false;
	current_review_id.value = '';
	active_tab.value = 'learning';
	learning_view.value = 'review';
}

function exit_practice(): void {
	practice_active.value = false;
	practice_queue.value = [];
	practice_completed.value = 0;
	answer_visible.value = false;
	current_review_id.value = '';
}

function open_calendar_session(id: string): void {
	const session = sessions.value.find((item) => item.id === id);
	if (session) open_session(session);
}

function navigate_to_session(id: string): void {
	const route_base = import.meta.env.DEV ? '/_vue' : '';
	window.location.assign(`${route_base}/interviews?session=${encodeURIComponent(id)}`);
}

function export_cards(): void {
	const markdown = exportStudyMarkdown(cards.value);
	const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = `jobdesk-interview-cards-${today.value}.md`;
	anchor.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

onMounted(async () => {
	await refresh();
	const params = new URLSearchParams(window.location.search);
	const tab = params.get('tab');
	if(tab==='bank'){active_tab.value='learning';learning_view.value='library';}
	else if(tab==='review'){active_tab.value='learning';learning_view.value='review';}
	else if(['home','reports','learning'].includes(tab??'')) active_tab.value=tab as TabKey;
	const selected_id = params.get('session');
	if (selected_id) {
		const session = sessions.value.find((item) => item.id === selected_id);
		if (session) open_session(session);
	} else if (params.has('appId')) {
		const app_id = params.get('appId') ?? '';
		const application = applications.value.find((item) => item.id === app_id);
		if (application) {
			open_session();
			session_draft.value.appId = app_id;
			session_draft.value.stage = application.status === 'interview_2' ? 'second_round' : application.status === 'interview_3' ? 'third_round' : application.status === 'hr_interview' ? 'hr_round' : application.status === 'ai_interview' ? 'ai_interview' : application.status === 'screening' ? 'written_test' : 'first_round';
		}
	}
});
onUnmounted(() => request_controller.abort());
</script>

<template>
	<section v-if="loading" class="skeleton" role="status" aria-label="正在读取面试资料"><i></i><i></i><i></i></section>
	<section v-else-if="error_message && !interview_data" class="empty load-error" role="alert">
		<b class="load-error-title">面试资料暂时读不到</b>
		<span class="load-error-detail">{{ error_message }}</span>
		<button class="btn primary" type="button" @click="refresh">重试</button>
	</section>
	<template v-else-if="interview_data">
		<div class="interview-toolbar">
			<div class="interview-tabs" role="tablist" aria-label="面试资料分类">
				<button v-for="tab in tabs" :key="tab.id" class="interview-tab" :class="{ active: active_tab === tab.id }" type="button" role="tab" :aria-selected="active_tab === tab.id" @click="active_tab = tab.id; show_archived = false">{{ tab.label }}<span v-if="tab.id === 'learning' && due_cards.length + oral_cards.length" class="interview-tab-count">{{ due_cards.length + oral_cards.length }}</span></button>
			</div>
			<div class="interview-actions">
				<label class="interview-search"><span aria-hidden="true">⌕</span><input v-model="query" type="search" aria-label="搜索面经和题目" placeholder="搜索公司、岗位或题目"></label>
				<button class="btn primary" type="button" @click="open_session()">＋ 记录面试</button>
			</div>
		</div>
		<p v-if="error_message" class="interview-error" role="alert">{{ error_message }}</p>
		<p v-if="feedback" class="interview-feedback" role="status">{{ feedback }}</p>

		<section v-if="active_tab === 'home'" class="interview-home">
			<div class="interview-overview">
				<div class="interview-hero">
					<div class="interview-hero-copy">
						<p class="interview-eyebrow">面试准备 · {{ format_date(today) }}</p>
						<h2>{{ today_sessions.length ? '今天有一场面试' : next_review_card ? '先把最该复习的题过一遍' : oral_cards.length ? '先口述一道待补答案题' : '把每一轮准备都记在这里' }}</h2>
						<p>{{ today_sessions.length ? `${today_sessions[0].company} · ${today_sessions[0].title} · ${stage_label(today_sessions[0].stage)}` : next_review_card ? `今天有 ${due_cards.length} 道题到期，复习后会自动安排下次回顾。` : oral_cards.length ? `有 ${oral_cards.length} 道题还没有标准答案，可以先口述并记录自己的掌握程度。` : '从真实面试和个人薄弱点开始，准备内容会跟投递和日历保持关联。' }}</p>
						<div class="interview-hero-actions">
							<button v-if="today_sessions.length" class="btn signal" type="button" @click="open_session(today_sessions[0])">打开本轮准备</button>
			<button v-else-if="next_review_card" class="btn signal" type="button" @click="start_review">复习今天到期的 {{ due_cards.length }} 道</button>
							<button v-else-if="oral_cards.length" class="btn signal" type="button" @click="start_review">开始口述练习 · {{ oral_cards.length }} 题</button>
							<button v-else class="btn signal" type="button" @click="open_session()">记录第一场面试</button>
							<button class="btn hero-quiet" type="button" @click="open_card()">新增题目</button>
						</div>
					</div>
					<div class="interview-orbit" aria-hidden="true"><span>JD</span><b>Q</b><i>↗</i></div>
				</div>
				<aside class="interview-stats" aria-label="面试准备概况">
					<div><span>待复习</span><b>{{ due_cards.length }}<i>题</i></b></div>
					<div><span>面试记录</span><b>{{ sessions.length }}<i>轮</i></b></div>
					<div><span>已完成面试</span><b>{{ completed_sessions }}<i>轮</i></b></div>
					<p v-if="reviewed_today">今天已复习 {{ reviewed_today }} 题</p>
					<p v-else>{{ oral_cards.length ? `${oral_cards.length} 道暂缺答案题可以先口述` : '本地保存 · 复习节奏可追溯' }}</p>
				</aside>
			</div>

			<div class="interview-columns">
				<section class="interview-panel" aria-labelledby="upcoming-title">
					<div class="interview-panel-head"><div><p class="interview-eyebrow">NEXT UP</p><h3 id="upcoming-title">近期面试</h3></div><button class="text-button" type="button" @click="active_tab = 'reports'">全部记录 ↗</button></div>
					<div v-if="today_sessions.length || upcoming_sessions.length" class="interview-timeline">
						<button v-for="session in [...today_sessions, ...upcoming_sessions]" :key="session.id" class="interview-timeline-item" type="button" @click="open_session(session)">
							<span class="interview-date-mark"><b>{{ session.scheduledDate.slice(8) }}</b><i>{{ Number(session.scheduledDate.slice(5, 7)) }} 月</i></span>
							<span class="interview-timeline-copy"><b>{{ session.company }} · {{ session.title }}</b><i>{{ stage_label(session.stage) }}<template v-if="session.time"> · {{ session.time }}</template></i></span>
							<span class="interview-arrow" aria-hidden="true">↗</span>
						</button>
					</div>
					<div v-else class="interview-empty-inline"><span class="interview-empty-glyph" aria-hidden="true">↗</span><b>还没有安排中的面试</b><p>记下公司和轮次后，面试日期会同时出现在日历与今天页。</p><button class="text-button" type="button" @click="open_session()">安排一轮面试 →</button></div>
					<div v-if="overdue_sessions.length" class="interview-overdue"><b>有 {{ overdue_sessions.length }} 轮面试日期已过</b><span>请更新结果或改期，避免准备列表一直保留旧安排。</span><button class="text-button" type="button" @click="active_tab = 'reports'">检查记录 →</button></div>
				</section>

				<section class="interview-panel review-panel" aria-labelledby="review-title">
					<div class="interview-panel-head"><div><p class="interview-eyebrow">RECALL FIRST</p><h3 id="review-title">今天该复习什么</h3></div><span class="interview-badge">{{ due_cards.length }} 道到期</span></div>
					<button v-if="active_review_card" class="interview-review-preview" type="button" @click="start_review"><span class="interview-category">{{ category_label(active_review_card.category) }}</span><b>{{ active_review_card.question }}</b><span class="text-button">{{ active_review_card.answer ? '想一遍，再看回答 →' : '开始口述练习 →' }}</span></button>
					<div v-else class="interview-empty-inline compact"><span class="interview-empty-glyph" aria-hidden="true">✓</span><b>今天没有到期题目</b><p>{{ cards.length ? '新题会从今天开始进入复习。' : '从面经中保存常见问题，逐步建立自己的题库。' }}</p><button v-if="!cards.length" class="text-button" type="button" @click="open_card()">新增第一道题 →</button></div>
				</section>
			</div>

			<section class="interview-panel recent-panel" aria-labelledby="recent-title">
				<div class="interview-panel-head"><div><p class="interview-eyebrow">YOUR FIELD NOTES</p><h3 id="recent-title">最近的面试复盘</h3></div><button class="text-button" type="button" @click="active_tab = 'reports'">打开面经库 ↗</button></div>
				<div v-if="sessions.length" class="interview-session-list compact-list">
					<button v-for="session in [...sessions].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, 4)" :key="session.id" class="interview-session-row" type="button" @click="open_session(session)">
						<span class="interview-session-stage">{{ stage_label(session.stage) }}</span><span class="interview-session-name"><b>{{ session.company }} · {{ session.title }}</b><i>{{ session.questions.length }} 个记录问题 · {{ session.status === 'completed' ? session.result || '已完成' : session.scheduledDate ? format_date(session.scheduledDate) : '待安排' }}</i></span><span class="interview-arrow" aria-hidden="true">↗</span>
					</button>
				</div>
				<div v-else class="interview-empty-inline compact"><p>面试结束后记录真实问题和自己的回答，下次复习就有了明确方向。</p></div>
			</section>
		</section>

		<section v-else-if="active_tab === 'reports'" class="interview-panel full-panel">
			<div class="interview-panel-head"><div><p class="interview-eyebrow">REAL INTERVIEWS · PRIVATE NOTES</p><h3>{{ show_archived ? '已归档面经' : '我的面经' }}</h3><p class="interview-subhead">一轮面试一条记录，保存公司、阶段、实际问题和自己的复盘。</p></div><div class="interview-bank-actions"><button v-if="interview_data.archivedSessions.length || show_archived" class="btn" type="button" @click="show_archived = !show_archived">{{ show_archived ? '返回面经' : `查看归档 ${interview_data.archivedSessions.length}` }}</button><button v-if="!show_archived" class="btn primary" type="button" @click="open_session()">＋ 记录面试</button></div></div>
			<div v-if="!show_archived" class="interview-filters"><label>题目类型<select v-model="report_type_filter"><option value="all">全部类型</option><option v-for="type in question_types" :key="type" :value="type">{{ type }}</option></select></label><label>知识 / 算法方向<select v-model="report_domain_filter"><option value="all">全部方向</option><option v-for="domain in report_domains" :key="domain" :value="domain">{{ domain }}</option></select></label><span>{{ displayed_sessions.length }} 条面经</span></div>
			<div v-if="displayed_sessions.length" class="interview-session-list">
				<article v-for="session in displayed_sessions" :key="session.id" class="interview-session-card">
					<div class="interview-session-main"><button class="interview-session-open" type="button" @click="open_session(session)"><span class="interview-session-stage">{{ stage_label(session.stage) }}</span><b>{{ session.company }} · {{ session.title }}</b><i>{{ session.scheduledDate ? format_date(session.scheduledDate) : '时间待定' }}<template v-if="session.time"> · {{ session.time }}</template> · {{ session.status === 'completed' ? session.result || '已完成' : session.status === 'cancelled' ? '已取消' : '准备中' }}</i><p v-if="session.summary">{{ session.summary }}</p><span v-if="session.questions.length" class="interview-question-count">{{ session.questions.length }} 道面试题 · {{ session.questions.filter((question) => question.rating).length }} 道已评表现</span><span v-if="session.questions.some((question) => question.category || question.questionType)" class="interview-question-categories">{{ [...new Set(session.questions.flatMap((question) => [question.questionType || '其他', question.questionType==='算法题'?(question.algorithmCategories??[question.algorithmCategory]).filter(Boolean).join('、'):category_label(question.category)].filter(Boolean)))].slice(0, 5).join(' · ') }}</span></button><details v-if="session.questions.length" class="interview-session-questions"><summary>查看本轮问题、答题表现和复习安排</summary><article v-for="(question,index) in session.questions" :key="question.id" class="interview-session-question"><div class="interview-session-question-head"><b>{{ index + 1 }}. {{ question.question }}</b><span class="interview-rating-pill" :class="'rating-' + (question.rating || 'unrated')">{{ question_rating_label(question.rating) }}</span></div><p>{{ question.questionType || '其他' }} · {{ question.questionType==='算法题'?(question.algorithmCategories??[question.algorithmCategory]).filter(Boolean).join('、')||'算法方向待选':category_label(question.category) }}</p><p v-if="question.answer" class="interview-session-answer">我的回答：{{ question.answer }}</p><p v-if="question.rating" class="interview-session-link">{{ question_card(question)?'已关联题库，':'' }}{{ question_review_label(question) }}<template v-if="question.reviewId"> · 面后表现已记入复习历史</template></p></article></details></div>
					<div class="interview-session-actions"><button v-if="show_archived" class="text-button" type="button" @click="restore_item('interviewSessionRestore', session.id)">恢复</button><template v-else><button class="text-button" type="button" @click="open_session(session)">编辑复盘</button><button class="text-button danger-text" type="button" @click="archive_session(session)">归档</button></template></div>
				</article>
			</div>
			<div v-else class="interview-empty-large"><span class="interview-empty-glyph" aria-hidden="true">✳</span><h4>{{ show_archived ? '目前没有已归档面经' : query ? '没有找到匹配的面经' : '还没有面经记录' }}</h4><p>从投递看板关联公司，或手动记录一轮面试。实际问题、自己的回答和复盘都会保存在本机。</p><button v-if="!show_archived && !query" class="btn primary" type="button" @click="open_session()">记录第一轮面试</button></div>
		</section>

		<section v-else-if="active_tab === 'learning' && learning_view === 'library'" class="interview-panel full-panel">
			<div class="interview-learning-switch" role="group" aria-label="题库与复习视图"><button type="button" aria-pressed="true" class="learning-switch-active">题库 <span>{{ cards.length }}</span></button><button type="button" aria-pressed="false" @click="start_review">今日复习 <span>{{ due_cards.length }}</span></button></div>
			<div class="interview-panel-head bank-head"><div><p class="interview-eyebrow">题目来源于你的面试记录和整理</p><h3>{{ show_archived ? '已归档题目' : '题库' }}</h3><p class="interview-subhead">答题表现会安排复习；导入或手动整理的题目也可在这里加入练习。</p></div><div class="interview-bank-actions"><button v-if="interview_data.archivedCards.length || show_archived" class="btn" type="button" @click="show_archived = !show_archived; category_filter = 'all'; bulk_selection = false">{{ show_archived ? '返回题库' : `查看归档 ${interview_data.archivedCards.length}` }}</button><button v-if="displayed_cards.length" class="btn" type="button" @click="bulk_selection = !bulk_selection; selected_card_ids = []">{{ bulk_selection ? '退出选择' : '批量选择' }}</button><button v-if="bulk_selection && selected_card_ids.length" class="btn danger-action" type="button" :disabled="saving" @click="archive_or_restore_selected">{{ show_archived ? `恢复所选 ${selected_card_ids.length} 道` : `归档所选 ${selected_card_ids.length} 道` }}</button><template v-if="!show_archived"><input ref="import_input" class="interview-file-input" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" aria-label="导入 Markdown 题库" @change="import_markdown"><button class="btn" type="button" @click="import_input?.click()">导入题目</button><button class="btn" type="button" :disabled="!cards.length" @click="export_cards">导出题目</button><button class="btn primary" type="button" @click="open_card()">＋ 整理题目</button></template></div></div>
			<section v-if="import_preview" class="study-import-preview" aria-labelledby="study-import-title">
				<div class="study-import-head"><div><h4 id="study-import-title">导入前核对 · {{ import_preview.filename }}</h4><p>文件中识别 {{ import_preview.totalCount }} 道题，合并后 {{ import_preview.cards.length }} 道。已有题目和归档题不会重复导入。</p></div><button class="text-button" type="button" :disabled="saving" @click="import_preview = null">取消</button></div>
				<div class="study-import-actions"><span>已选择 {{ import_preview.cards.filter((card) => card.selected).length }} 道</span><button class="text-button" type="button" @click="import_preview.cards.forEach((card) => { card.selected = (card.importStatus === '待导入' || card.importStatus === '文件内重复') && !card.fieldWarnings?.length; })">选择无超限题目</button><button class="text-button" type="button" @click="import_preview.cards.forEach((card) => { card.selected = false; })">全部取消</button></div>
				<div class="study-import-list">
					<article v-for="(card, index) in import_preview.cards" :key="`${card.sourceLine}-${card.sourceQuestion}`" class="study-import-item" :class="{ 'is-existing': card.importStatus === '已有题目' || card.importStatus === '已归档', 'has-import-warning': card.fieldWarnings?.length }">
						<div class="study-import-item-head"><label><input v-model="card.selected" type="checkbox" :disabled="card.importStatus === '已有题目' || card.importStatus === '已归档'"><span>第 {{ index + 1 }} 题</span></label><span class="study-import-status" :class="'status-' + (card.importStatus === '文件内重复' ? 'merged' : card.importStatus === '待导入' ? 'new' : 'existing')">{{ card.importStatus === '文件内重复' ? `文件内重复，已合并 ${card.duplicateLines?.length ?? 0} 题` : card.importStatus }}</span><span v-if="card.sourceLine" class="study-import-line">源文件第 {{ card.sourceLine }} 行</span></div>
						<p v-if="card.fieldWarnings?.length" class="study-import-warning">{{ card.fieldWarnings.join(' · ') }}，超出部分已截断，取消勾选后可在原文中整理。</p>
						<label>题目<textarea v-model="card.question" rows="2" maxlength="2000"></textarea></label>
						<div class="study-import-fields"><label>知识方向<select v-model="card.category"><option value="未分类">暂不分类（之后可补充）</option><option v-for="domain in knowledge_domains" :key="domain" :value="domain">{{ domain }}</option></select></label><label>难度<select v-model="card.difficulty"><option>基础</option><option>进阶</option><option>深入</option></select></label></div>
						<label>回答重点<textarea v-model="card.answer" rows="3" maxlength="12000" placeholder="允许暂时没有答案，之后可口述复习"></textarea></label>
						<label>追问<textarea v-model="card.followUpsText" rows="2" placeholder="每行一条追问"></textarea></label>
					</article>
				</div>
				<div class="study-import-footer"><button class="btn" type="button" :disabled="saving" @click="import_preview = null">取消导入</button><button class="btn primary" type="button" :disabled="saving || !import_preview.cards.some((card) => card.selected)" @click="confirm_study_import">{{ saving ? '正在导入…' : `确认导入 ${import_preview.cards.filter((card) => card.selected).length} 道题` }}</button></div>
			</section>
			<div class="interview-filters"><label>知识方向<select v-model="category_filter"><option value="all">全部方向</option><option v-for="category in categories" :key="category" :value="category_label(category)">{{ category_label(category) }}</option></select></label><span>{{ displayed_cards.length }} / {{ show_archived ? interview_data.archivedCards.length : cards.length }} 道题</span></div>
			<div v-if="displayed_cards.length" class="interview-card-grid">
				<article v-for="card in displayed_cards" :key="card.id" class="study-card">
					<label v-if="bulk_selection" class="study-card-select"><input v-model="selected_card_ids" type="checkbox" :value="card.id"><span>{{ show_archived ? '选择恢复' : '选择归档' }}</span></label>
					<div class="study-card-meta"><span class="interview-category">{{ category_label(card.category) }}</span><span class="study-difficulty">{{ card.difficulty }}</span></div>
					<h4>{{ card.question }}</h4>
					<p v-if="card.answer" class="study-answer-preview">{{ card.answer }}</p><p v-else class="study-answer-preview">尚未整理标准答案，可以直接开始口述练习并自评。</p>
					<div v-if="card.tags.length" class="study-tags"><span v-for="tag in card.tags" :key="tag">{{ tag }}</span></div>
					<div class="study-card-foot"><span>{{ !card.answer && !show_archived ? '待补充答案' : show_archived ? `已归档 · 已复习 ${card.reviewCount} 次` : (card.dueDate <= today ? '今天待复习' : `下次复习 ${card.dueDate}`) + ` · 已复习 ${card.reviewCount} 次` }}</span><template v-if="!bulk_selection"><button v-if="show_archived" class="text-button" type="button" @click="restore_item('studyCardRestore', card.id)">恢复</button><template v-else><button class="text-button" type="button" @click="open_card(card)">编辑</button><button class="text-button danger-text" type="button" @click="archive_card(card)">归档</button></template></template></div>
				</article>
			</div>
			<div v-else class="interview-empty-large"><span class="interview-empty-glyph" aria-hidden="true">Q</span><h4>{{ show_archived ? '目前没有已归档题目' : query || category_filter !== 'all' ? '没有符合筛选条件的题目' : '自己的题库从这里开始' }}</h4><p>可以从面试中记录真实问题，也可以手动整理知识点。每道题都会先展示问题，再展开自己的答案重点。</p><button v-if="!show_archived && !query && category_filter === 'all'" class="btn primary" type="button" @click="open_card()">新增第一道题</button><button v-else-if="!show_archived" class="btn" type="button" @click="query = ''; category_filter = 'all'">清除筛选</button></div>
		</section>

		<section v-else-if="active_tab === 'learning' && learning_view === 'review'" class="interview-panel review-workspace">
			<div class="interview-learning-switch" role="group" aria-label="题库与复习视图"><button type="button" aria-pressed="false" @click="learning_view = 'library'; exit_practice()">题库 <span>{{ cards.length }}</span></button><button type="button" aria-pressed="true" class="learning-switch-active">复习 <span>{{ due_cards.length }}</span></button></div>
			<div class="review-heading"><p class="interview-eyebrow">根据面试表现和复习记录安排</p><h3>今日复习</h3><p>面经里“答得不稳”和“没答出来”的题会优先安排。题库的下次复习时间和来源都能查到。</p></div>
			<section class="practice-builder" aria-label="选择一组练习题">
				<div><h4>按方向和薄弱题组一组练习</h4><p>选择知识方向或资料来源，也可以只练曾经答错或答得吃力的题。</p></div>
				<div class="practice-filters"><label>知识方向<select v-model="practice_category"><option value="all">全部方向</option><option v-for="category in categories" :key="category" :value="category">{{ category }}</option></select></label><label>资料来源<select v-model="practice_source"><option value="all">全部来源</option><option value="unspecified">未注明来源</option><option v-for="source in practice_sources" :key="source" :value="source">{{ source }}</option></select></label><label class="practice-weak-toggle"><input v-model="practice_weak_only" type="checkbox">只练薄弱题</label></div>
				<div class="practice-builder-foot"><span>{{ practice_candidates.length }} 道符合条件</span><div><button v-if="practice_active" class="btn" type="button" @click="exit_practice">退出本组</button><button class="btn primary" type="button" :disabled="!practice_candidates.length" @click="start_practice">{{ practice_active ? '重新开始此组' : `开始练习 ${practice_candidates.length} 道` }}</button></div></div>
			</section>
			<div v-if="active_review_card" class="review-card">
				<div class="review-progress"><span>{{ practice_active ? '本组进度' : '今日进度' }}</span><b>{{ practice_active ? practice_completed + ' 已完成' : reviewed_today + ' 已完成' }}</b><span class="interview-badge">剩余 {{ practice_active ? practice_queue.length : due_cards.length + oral_cards.length }} 题</span></div>
				<div :key="active_review_card.id" class="review-question"><span class="interview-category">{{ category_label(active_review_card.category) }}</span><h2>{{ active_review_card.question }}</h2><p v-if="active_review_card.tags.length" class="study-tags">{{ active_review_card.tags.join(' · ') }}</p></div>
				<button v-if="!answer_visible" class="btn primary reveal-button" type="button" @click="answer_visible = true">{{ active_review_card.answer ? '显示回答' : '完成口述，记录掌握程度' }}</button>
				<div v-else class="review-answer" aria-live="polite"><div v-if="active_review_card.answer"><span class="interview-eyebrow">回答重点</span><p>{{ active_review_card.answer }}</p></div><p v-else>这道题还没有标准答案。请先口述你的理解，再按本次表现选择掌握程度。</p><div v-if="active_review_card.explanation"><span class="interview-eyebrow">进一步解释</span><p>{{ active_review_card.explanation }}</p></div><div v-if="active_review_card.followUps.length"><span class="interview-eyebrow">常见追问</span><ul><li v-for="item in active_review_card.followUps" :key="item">{{ item }}</li></ul></div><div v-if="active_review_card.pitfalls"><span class="interview-eyebrow">容易遗漏</span><p>{{ active_review_card.pitfalls }}</p></div><div v-if="active_review_card.example"><span class="interview-eyebrow">个人例子</span><p>{{ active_review_card.example }}</p></div><p v-if="active_review_card.source" class="review-source">来源 {{ active_review_card.source }}</p></div>
				<div v-if="answer_visible" class="review-ratings"><span>{{ active_review_card.answer ? '这次能讲清楚吗？' : '根据刚才的口述选择掌握程度' }}</span><button class="rating-again" type="button" :disabled="saving" @click="rate_card('again')">没答出 <i>{{ review_interval('again') }} 天后再复习</i></button><button class="rating-hard" type="button" :disabled="saving" @click="rate_card('hard')">有点卡 <i>{{ review_interval('hard') }} 天后再复习</i></button><button class="rating-good" type="button" :disabled="saving" @click="rate_card('good')">答得顺 <i>{{ review_interval('good') }} 天后再复习</i></button></div>
			</div>
			<div v-else class="review-finished"><span class="interview-empty-glyph" aria-hidden="true">✓</span><h2>{{ practice_active ? '这组题练完了' : reviewed_today ? '今天的复习完成了' : '今天没有到期题目' }}</h2><p>{{ practice_active ? `本组完成 ${practice_completed} 道题，错题和薄弱题已记录到对应题目的复习历史。` : reviewed_today ? `本次完成 ${reviewed_today} 道题。新一轮复习会按自评结果安排。` : cards.length ? '下一题到期时会显示在这里。你也可以按知识方向或薄弱题组一组练习。' : '先把面经中出现的问题收录到题库，再开始建立自己的练习集。' }}</p><button v-if="practice_active" class="btn" type="button" @click="exit_practice">返回今日复习</button><button v-else-if="!cards.length" class="btn primary" type="button" @click="open_card()">新增第一道题</button><button v-else class="btn" type="button" @click="learning_view = 'library'">查看题库</button></div>
		</section>
	</template>

	<dialog ref="session_dialog" class="interview-dialog">
		<form class="interview-dialog-form" @submit="submit_session">
			<div class="interview-dialog-head"><div><p class="interview-eyebrow">INTERVIEW FIELD NOTE</p><h2>{{ is_new_session ? '安排一轮面试' : '面试记录与复盘' }}</h2></div><button class="dialog-close" type="button" aria-label="关闭" @click="session_dialog?.close()">×</button></div>
			<div class="interview-dialog-scroll">
				<p v-if="error_message" class="interview-error" role="alert">{{ error_message }}</p>
				<div class="interview-form-grid">
					<label class="span-two">关联投递<select v-model="session_draft.appId"><option value="">不关联投递，手动记录</option><option v-if="linked_application_missing" :value="session_draft.appId">原投递已删除（保留历史关联）</option><option v-for="application in applications" :key="application.id" :value="application.id">{{ application.company }} · {{ application.title }}（{{ state?.labels[application.status] ?? application.status }}）</option></select><small v-if="linked_application_missing" class="interview-form-note">这条面试记录保留了原岗位名称和公司。新建或改成其他关联时请先选择当前存在的投递。</small></label>
					<template v-if="!session_draft.appId"><label>公司<input v-model="session_draft.company" type="text" maxlength="160" autocomplete="organization" required></label><label>岗位<input v-model="session_draft.title" type="text" maxlength="160" required></label></template>
					<label>面试阶段<select v-model="session_draft.stage"><option v-for="stage in stages" :key="stage.id" :value="stage.id">{{ stage.label }}</option></select></label>
					<label>日期<input v-model="session_draft.scheduledDate" type="date"></label>
					<label>时间<input v-model="session_draft.time" type="time"></label>
					<label>形式<input v-model="session_draft.format" type="text" maxlength="80" placeholder="视频、现场、电话"></label>
					<label>进展<select v-model="session_draft.status"><option value="planned">准备中</option><option value="completed">已完成</option><option value="cancelled">已取消</option></select></label>
					<label v-if="session_draft.status === 'completed'" class="span-two">面试结果<input v-model="session_draft.result" type="text" maxlength="80" placeholder="待反馈、进入下一轮、未通过"></label>
					<label class="span-two">本轮复盘<textarea v-model="session_draft.summary" rows="3" maxlength="12000" placeholder="考察重点、自己的感受和下次要改进的地方"></textarea></label>
				</div>
				<section class="question-editor">
						<div class="question-editor-head"><div><p class="interview-eyebrow">面试题与复习入口</p><h3>本轮问题 <span>{{ form_questions.length }}</span></h3><p class="question-editor-subhead">面试后补上回答和表现，保存时自动整理题库并安排复习。</p></div><button class="btn" type="button" @click="add_question">＋ 记录问题</button></div>
					<div v-if="form_questions.length" class="question-editor-list">
						<article v-for="(item, index) in form_questions" :key="item.id" class="question-editor-item" :class="{ 'question-editor-item-open': expanded_question_id === item.id }">
							<div class="question-item-head"><button class="question-item-toggle" type="button" :aria-expanded="expanded_question_id === item.id" @click="expanded_question_id = expanded_question_id === item.id ? '' : item.id"><span class="question-item-chevron" aria-hidden="true">{{ expanded_question_id === item.id ? '−' : '+' }}</span><span><b>问题 {{ index + 1 }}</b><strong>{{ item.question || '新问题，点击填写' }}</strong></span><small>{{ item.rating ? question_rating_label(item.rating) : '待整理' }} · {{ item.questionType==='算法题'?(item.algorithmCategories.length?item.algorithmCategories.slice(0,2).join('、')+(item.algorithmCategories.length>2?'…':''):'算法方向待选'):category_label(item.category) }}</small></button><button class="text-button danger-text" type="button" :aria-label="`移除问题 ${index + 1}`" @click="form_questions.splice(index, 1); expanded_question_id === item.id && (expanded_question_id = '')">移除</button></div>
							<div v-if="expanded_question_id === item.id" class="question-editor-item-body">
							<label>面试官问了什么<textarea v-model="item.question" rows="2" maxlength="2000" placeholder="记录问题原文或关键词"></textarea></label>
							<div class="interview-form-grid question-categorization"><label>题目类型<select v-model="item.questionType" @change="item.category=item.questionType==='算法题'?'算法题':item.category==='算法题'?'未分类':item.category"><option v-for="type in question_types" :key="type" :value="type">{{ type }}</option></select></label><label v-if="item.questionType==='算法题'" class="algorithm-direction-field">算法方向（可多选）<span class="algorithm-direction-help">选择解题思路涉及的全部方向</span><span class="algorithm-direction-chips"><button v-for="category in algorithm_categories" :key="category" class="algorithm-category-chip" :class="{ 'algorithm-category-selected':item.algorithmCategories.includes(category) }" type="button" :aria-pressed="item.algorithmCategories.includes(category)" @click="toggle_algorithm_category(item,category)">{{ category }}</button></span></label><label v-else>知识方向<select v-model="item.category"><option value="未分类">暂不分类（之后可补充）</option><option v-for="domain in knowledge_domains" :key="domain" :value="domain">{{ domain }}</option></select></label></div>
							<label>自己当时怎么回答<textarea v-model="item.answer" rows="2" maxlength="6000" placeholder="写下回答过程、遗漏和事实依据"></textarea></label>
							<label>后续追问<textarea v-model="item.followUps" rows="2" placeholder="每行一条追问"></textarea></label>
							<div class="interview-question-outcome"><label>这题答得怎么样？<select v-model="item.rating"><option value="">待整理</option><option value="good">答得好 · {{ review_interval('good', question_card(item)?.intervalDays ?? 0) }} 天后复习</option><option value="partial">答得不稳 · {{ review_interval('hard', question_card(item)?.intervalDays ?? 0) }} 天后复习</option><option value="missed">没答出来 · {{ review_interval('again', question_card(item)?.intervalDays ?? 0) }} 天后优先复习</option></select></label><p v-if="item.rating && item.rating !== item.reviewedRating" class="interview-question-outcome-note">保存面试记录后自动关联题库并安排复习。相同问题会沿用原题卡和复习历史。</p><p v-else-if="item.rating && item.reviewedRating === item.rating" class="interview-question-outcome-note">已加入复习 · {{ question_review_label(item) }}</p><p v-else-if="item.studyCardId" class="interview-question-outcome-note">题库已有这道题 · {{ question_review_label(item) }}</p></div>
							</div>
						</article>
					</div>
					<p v-else class="question-editor-hint">记录实际问题后标记答题表现，保存时会自动归入题库并安排复习。</p>
				</section>
			</div>
			<div class="interview-dialog-foot"><span v-if="session_draft.appId">面试安排会同步到今天页和日历</span><span v-else>本地保存 · 不会发送到外部服务</span><button class="btn" type="button" @click="session_dialog?.close()">取消</button><button class="btn primary" type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存面试记录' }}</button></div>
		</form>
	</dialog>

	<dialog ref="card_dialog" class="interview-dialog card-dialog">
		<form class="interview-dialog-form" @submit="submit_card">
			<div class="interview-dialog-head"><div><p class="interview-eyebrow">PERSONAL QUESTION BANK</p><h2>{{ editing_card_id ? '编辑题目' : '整理一道新题' }}</h2></div><button class="dialog-close" type="button" aria-label="关闭" @click="card_dialog?.close()">×</button></div>
			<div class="interview-dialog-scroll"><p v-if="error_message" class="interview-error" role="alert">{{ error_message }}</p><div class="interview-form-grid">
				<label class="span-two">面试问题<textarea v-model="card_draft.question" rows="2" maxlength="2000" required placeholder="用面试官提问的方式写清楚"></textarea></label>
				<label class="span-two">回答重点<textarea v-model="card_draft.answer" rows="4" maxlength="12000" required placeholder="先写一段自己能在 30 秒内说清的回答"></textarea></label>
				<label class="span-two">详细解释<textarea v-model="card_draft.explanation" rows="4" maxlength="24000" placeholder="原理、执行过程、适用边界和例子"></textarea></label>
				<label class="span-two">常见追问<textarea v-model="card_draft.followUps" rows="3" placeholder="每行一条追问"></textarea></label>
				<label class="span-two">易错点<textarea v-model="card_draft.pitfalls" rows="2" maxlength="6000"></textarea></label>
				<label class="span-two">个人项目或经历例子<textarea v-model="card_draft.example" rows="2" maxlength="6000" placeholder="记录自己的真实例子，不要写未验证的经历"></textarea></label>
				<label>知识方向<select v-model="card_draft.category"><option value="未分类">暂不分类（之后可补充）</option><option v-for="domain in knowledge_domains" :key="domain" :value="domain">{{ domain }}</option></select></label>
				<label>难度<select v-model="card_draft.difficulty"><option>基础</option><option>进阶</option><option>深入</option></select></label>
				<label class="span-two">标签<input v-model="card_draft.tags" type="text" maxlength="1000" placeholder="逗号分隔，例如：线程池、并发"></label>
				<label class="span-two">资料来源<input v-model="card_draft.source" type="text" maxlength="1000" placeholder="书名、文章链接或自己的整理"></label>
			</div></div>
			<div class="interview-dialog-foot"><span>答案会在复习时先隐藏，帮助主动回忆</span><button class="btn" type="button" @click="card_dialog?.close()">取消</button><button class="btn primary" type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存题目' }}</button></div>
		</form>
	</dialog>
</template>
