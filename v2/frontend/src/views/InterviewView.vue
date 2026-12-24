<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { exportStudyMarkdown } from '../../../core/interview-markdown.mjs';
import { splitInterviewQuestions } from '../../../core/interview-quick-entry.mjs';
import { assistStudyImport, loadApplicationState, loadInterviewState, previewStudyImport, saveInterviewEvent } from '../api';
import type { InterviewImportSuggestion, StudyImportPreviewCard } from '../api';
import type { ApplicationRecord, ApplicationState, InterviewQuestion, InterviewSession, InterviewState, StudyCard } from '../types';

type TabKey = 'home' | 'reports' | 'learning';
type LearningView = 'library' | 'review';
type FormQuestion = { id: string; question: string; questionType: string; category: string; algorithmCategory: string; algorithmCategories: string[]; answer: string; followUps: string; studyCardId: string; rating: string; reviewId: string; reviewedRating: string };
type SessionDraft = { appId: string; company: string; title: string; stage: string; status: InterviewSession['status']; scheduledDate: string; time: string; format: string; result: string; summary: string };
type CardDraft = { question: string; answer: string; explanation: string; followUps: string; pitfalls: string; example: string; categories: string; companies: string; tags: string; source: string; difficulty: string };

const tabs: Array<{ id: TabKey; label: string }> = [
	{ id: 'home', label: '准备中' },
	{ id: 'reports', label: '我的面经' },
	{ id: 'learning', label: '题库与复习' },
];
const library_modes:Array<{id:'all'|'company'|'category';label:string}>=[{id:'all',label:'全部题目'},{id:'company',label:'按公司'},{id:'category',label:'按分类'}];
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
const practice_company = ref('all');
const practice_source = ref('all');
const practice_weak_only = ref(false);
const practice_completed = ref(0);
const loading = ref(true);
const saving = ref(false);
const error_message = ref('');
const feedback = ref('');
const query = ref('');
const category_filter = ref('all');
const library_mode = ref<'all'|'company'|'category'>('all');
const library_group = ref('all');
const bulk_categories = ref('');
const bulk_companies = ref('');
const import_categories = ref('');
const import_companies = ref('');
const report_type_filter = ref('all');
const report_domain_filter = ref('all');
const session_dialog = ref<HTMLDialogElement | null>(null);
const card_dialog = ref<HTMLDialogElement | null>(null);
const card_detail_dialog = ref<HTMLDialogElement | null>(null);
const import_input = ref<HTMLInputElement | null>(null);
const editing_session_id = ref('');
const editing_card_id = ref('');
const detail_card_id = ref('');
const quick_question_text=ref('') // 面经补录时先把题目批量记下来。
const quick_question_feedback=ref('') // 显示拆题数量或可恢复的输入问题。
const library_status=ref<'all'|'due'|'weak'|'unfinished'|'mastered'>('all') // 使用可解释的现有复习数据组合状态。
const is_new_session = ref(true);
const is_new_card = ref(true);
const card_draft_id = ref('');
const current_review_id = ref('');
const detail_card = computed(() => {
	const pool = show_archived.value ? (interview_data.value?.archivedCards ?? []) : cards.value;
	return pool.find((item) => item.id === detail_card_id.value) ?? null;
});
const detail_card_index = computed(() => displayed_cards.value.findIndex((item) => item.id === detail_card_id.value));
const detail_card_snapshots=computed(()=>sessions.value.flatMap((session)=>session.questions.filter((question)=>question.studyCardId===detail_card_id.value&&question.answer.trim()).map((question)=>({session,question})))); // 同一题不同面试轮次的现场回答独立保留。
const answer_visible = ref(false);
const request_controller = new AbortController();
const import_preview = ref<{ filename: string; markdown: string; totalCount: number; cards: Array<StudyImportPreviewCard & { selected: boolean; followUpsText: string; categoriesText: string; companiesText: string; expanded:boolean; aiSuggestion?: InterviewImportSuggestion }> } | null>(null);
const import_ai_busy=ref(false) // 批次整理时暂存进度，不影响手工核对。
const import_ai_error=ref('') // 模型未配置、超时或解析失败的明确反馈。
const import_ai_model=ref('') // 展示实际使用的模型。
const import_ai_controller=ref<AbortController|null>(null) // 取消操作只中止当前 AI 整理。

const blank_session = (): SessionDraft => ({ appId: '', company: '', title: '', stage: 'first_round', status: 'planned', scheduledDate: '', time: '', format: '', result: '', summary: '' });
const blank_card = (): CardDraft => ({ question: '', answer: '', explanation: '', followUps: '', pitfalls: '', example: '', categories: '', companies: '', tags: '', source: '', difficulty: '进阶' });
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

function card_is_weak(card:StudyCard):boolean{ // 最近掌握表现比累计失误次数更能反映当前薄弱程度。
	const recent=card.reviews.slice(-3) // 只看最近三次，避免旧失误永久贴标签。
	if(!recent.length)return card.lapses>0 // 兼容缺少复习明细的旧题卡。
	const last=recent.at(-1)?.rating // 最新一次表现。
	return last==='again'||last==='hard'||recent.filter((review)=>review.rating==='again'||review.rating==='hard').length>=2 // 最新没答出或近期连续吃力都算薄弱。
}

function card_learning_status(card:StudyCard):'due'|'weak'|'unfinished'|'mastered'|'upcoming'{ // 只依据已有题目、评价和复习日期派生状态。
	if(!card.answer&&card.reviewCount===0)return 'unfinished' // 还没有回答重点的题先进入整理。
	if(card_is_weak(card))return 'weak' // 薄弱表现优先于普通到期提示。
	if(card.dueDate<=today.value)return 'due' // 到期题进入今日复习。
	if(card.reviewCount>=3&&card.intervalDays>=14&&card.reviews.at(-1)?.rating==='good')return 'mastered' // 连续稳定掌握后弱化提醒。
	return 'upcoming' // 已有下次计划但尚未到期。
}

function card_status_label(card:StudyCard):string{ // 列表用明确文字表达学习状态。
	const status=card_learning_status(card) // 读取同一套筛选状态。
	return status==='due'?'今日复习':status==='weak'?'薄弱题':status==='unfinished'?'待整理':status==='mastered'?'已掌握':'待复习'
}

function open_quick_report():void{ // 面试后直接开始一条已完成记录。
	open_session() // 复用现有保存和面试题关联流程。
	session_draft.value.status='completed' // 避免用户把已结束面试保存成未来安排。
	session_draft.value.scheduledDate=today.value // 日期默认今天，用户仍可修改。
}

function append_quick_questions():void{ // 题目先快速落笔，分类与答题表现可之后补。
	const parsed=splitInterviewQuestions(quick_question_text.value) // 支持编号列表、项目列表和每行一题。
	if(!parsed.length){quick_question_feedback.value='没有识别到题目。请每行写一道，或使用编号列表。';return} // 不清空用户输入。
	if(parsed.some((question)=>question.length>2000)){quick_question_feedback.value='有题目超过 2000 字，请精简后再拆分。';return} // 与服务端单题限制一致。
	const additions=parsed.map((question)=>({id:create_id('iq'),question,questionType:'其他',category:'未分类',algorithmCategory:'',algorithmCategories:[],answer:'',followUps:'',studyCardId:'',rating:'',reviewId:'',reviewedRating:''})) // 分类与答案可在之后整理。
	form_questions.value=[...form_questions.value.filter((item)=>item.question.trim()||item.answer.trim()),...additions] // 清掉未填写的空占位，保留已编辑问题。
	expanded_question_id.value=additions[0].id // 马上展开第一题进入整理。
	quick_question_feedback.value=`已拆成 ${additions.length} 道题。分类和答题表现可以之后补。` // 表明已在当前未保存表单中，不谎称已落盘。
	quick_question_text.value='' // 只有拆分成功后才清空输入。
}

function category_label(category: string): string {
	return !category || category === '未分类' ? '待分类' : category;
}

function normalize_question_text(value:string):string{ // 仅在题库来源对账时比较题面形式，不改写用户题目。
	return String(value??'').normalize('NFKC').toLocaleLowerCase().replace(/`([^`]*)`/gu,'$1').replace(/\s/gu,'').replace(/[，。！？、；：,.?!;:'"“”‘’（）()[\]{}《》<>]/gu,'');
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
const categories = computed(() => [...new Set([...cards.value, ...(interview_data.value?.archivedCards ?? [])].flatMap((item) => item.categories?.length?item.categories:[item.category]).filter(Boolean))].sort((left, right) => left === '未分类' ? 1 : right === '未分类' ? -1 : left.localeCompare(right, 'zh-CN')));
const companies = computed(() => [...new Set([...cards.value, ...(interview_data.value?.archivedCards ?? [])].flatMap((item) => item.companies??[]).concat(sessions.value.map((session)=>session.company)).filter(Boolean))].sort((left,right)=>left.localeCompare(right,'zh-CN')));
const company_interview_sources=computed(()=>library_mode.value==='company'&&library_group.value!=='all'&&!show_archived.value?sessions.value.filter((session)=>session.company===library_group.value).flatMap((session)=>session.questions.filter((question)=>question.question.trim()).map((question)=>{
		const normalized=normalize_question_text(question.question); // 去掉标点与空格差异后识别同一道题。
		const direct=question_card(question)??null;
		const archived=direct?.archivedAt?direct:interview_data.value?.archivedCards.find((card)=>normalize_question_text(card.question)===normalized)??null;
		const active_match=direct&&!direct.archivedAt?direct:cards.value.find((card)=>normalize_question_text(card.question)===normalized)??null;
		return {session,question,card:active_match,matching_card:active_match,archived_card:archived};
	})):[]); // 公司视图同时读取面经来源，避免无题卡的问题消失。
const company_pending_questions=computed(()=>company_interview_sources.value.filter((entry)=>!entry.card)); // 只把没有题卡对应项列为待整理。
const company_linked_count=computed(()=>company_interview_sources.value.filter((entry)=>Boolean(entry.card)).length); // 只统计正式关联，不把名称匹配误报为已入库。
const report_domains = computed(() => [...new Set([...knowledge_domains,...algorithm_categories,...sessions.value.flatMap((session) => session.questions.flatMap((question) => [question.category,...(question.algorithmCategories??[]),question.algorithmCategory].filter((category) => category && category !== '未分类'))),...(sessions.value.some((session) => session.questions.some((question) => question.questionType!=='算法题'&&(!question.category||question.category==='未分类')))?['待分类']:[])])].sort((left, right) => left.localeCompare(right, 'zh-CN')));
const today_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate === today.value).sort((left, right) => left.time.localeCompare(right.time)));
const upcoming_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate > today.value).slice(0, 5));
const overdue_sessions = computed(() => sessions.value.filter((item) => item.status === 'planned' && item.scheduledDate && item.scheduledDate < today.value));
const due_cards = computed(() => cards.value.filter((item) => (item.answer || item.reviewCount > 0) && item.dueDate <= today.value));
const weak_cards=computed(()=>cards.value.filter(card_is_weak)); // 薄弱题列表复用最近三次复习表现。
const unfinished_cards=computed(()=>cards.value.filter((item)=>card_learning_status(item)==='unfinished')); // 未补回答题不伪装成到期复习。
const library_status_options=computed(()=>[{id:'all' as const,label:'全部',count:cards.value.length},{id:'due' as const,label:'今日复习',count:due_cards.value.length},{id:'weak' as const,label:'薄弱题',count:weak_cards.value.length},{id:'unfinished' as const,label:'待整理',count:unfinished_cards.value.length},{id:'mastered' as const,label:'已掌握',count:cards.value.filter((item)=>card_learning_status(item)==='mastered').length}]); // 数量和筛选状态共用同一计算规则。
const next_review_card = computed(() => due_cards.value[0] ?? null);
const oral_cards = computed(() => cards.value.filter((item) => !item.answer && item.reviewCount === 0));
const practice_sources = computed(() => [...new Set(cards.value.map((card) => card.source.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN')));
const practice_candidates = computed(() => cards.value.filter((card) => {
		const matches_category = practice_category.value === 'all' || (card.categories?.length?card.categories:[card.category]).includes(practice_category.value);
	const matches_company=practice_company.value==='all'||(card.companies??[]).includes(practice_company.value); // 公司筛选复用题库关联，不另建复习副本。
	const matches_source = practice_source.value === 'all' || (practice_source.value === 'unspecified' ? !card.source : card.source === practice_source.value);
	const matches_weak = !practice_weak_only.value || card_is_weak(card); // 复用题库中可见的当前薄弱状态。
	return matches_category&&matches_company&&matches_source&&matches_weak;
}));
const active_review_card = computed(() => practice_active.value ? cards.value.find((card) => card.id === practice_queue.value[0]) ?? null : next_review_card.value ?? oral_cards.value[0] ?? null);
const active_review_snapshots = computed(() => {
	const card=active_review_card.value; // 只展示当前题卡关联的现场作答。
	if(!card) return []; // 空队列不产生快照列表。
	return sessions.value.flatMap((session)=>session.questions.filter((question)=>question.studyCardId===card.id&&question.answer.trim()).map((question)=>({session,question}))).filter(({question})=>!(card.source.startsWith('面试记录 ·')&&question.answer===card.answer)); // 自动建卡的首份快照已在回答区展示，避免重复。
});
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
	const company_source_card_ids=new Set(company_interview_sources.value.map((entry)=>entry.matching_card?.id).filter(Boolean)); // 同题卡和已关联题卡都归入当前公司视图。
	return cards.value.filter((item) => {
		const item_categories=item.categories?.length?item.categories:[item.category]; // 旧卡片使用单分类字段，新卡片使用多分类字段。
		const matches_query = !needle || [item.question, item.answer, item.category,...item_categories,...(item.companies??[]), ...item.tags].join(' ').toLocaleLowerCase().includes(needle);
		const matches_category=category_filter.value==='all'||item_categories.includes(category_filter.value); // 兼容原有方向筛选。
		const matches_group=library_group.value==='all'||(library_mode.value==='company'?((item.companies??[]).includes(library_group.value)||company_source_card_ids.has(item.id)):item_categories.includes(library_group.value)); // 公司过滤合并题卡公司标记与面经来源关联。
		const matches_status=library_status.value==='all'||card_learning_status(item)===library_status.value; // 学习状态由当前表现和复习时间实时计算。
		return matches_query&&matches_category&&matches_group&&matches_status;
	});
});
const filtered_archived_cards = computed(() => {
	const needle = query.value.trim().toLocaleLowerCase();
	return (interview_data.value?.archivedCards ?? []).filter((item) => {
		const item_categories=item.categories?.length?item.categories:[item.category]; // 归档卡片仍可按全部分类检索。
		const matches_query = !needle || [item.question, item.answer, item.category,...item_categories,...(item.companies??[]), ...item.tags].join(' ').toLocaleLowerCase().includes(needle);
		const matches_group=library_group.value==='all'||(library_mode.value==='company'?(item.companies??[]).includes(library_group.value):item_categories.includes(library_group.value)); // 归档后公司与分类关系保留。
		return matches_query&&(category_filter.value==='all'||item_categories.includes(category_filter.value))&&matches_group;
	});
});
const displayed_cards = computed(() => {
	if (show_archived.value) return filtered_archived_cards.value;
	return filtered_cards.value;
});
watch([category_filter,library_mode,library_group,library_status,query,show_archived], () => { selected_card_ids.value = []; });
const completed_sessions = computed(() => sessions.value.filter((item) => item.status === 'completed').length);

function open_session(session?: InterviewSession): void {
	if (session && show_archived.value) return;
	is_new_session.value = !session;
	editing_session_id.value = session?.id ?? create_id('is');
	session_draft.value = session ? { ...session } : blank_session();
	form_questions.value = session?.questions.map((item) => ({ ...item, questionType: item.questionType || '其他', category: item.questionType==='算法题'?'算法题':item.category || '未分类', algorithmCategory: item.algorithmCategory || '', algorithmCategories:[...new Set([...(item.algorithmCategories??[]),item.algorithmCategory].filter(Boolean))], reviewId: item.reviewId || '', reviewedRating: item.reviewedRating || '', followUps: item.followUps.join('\n') })) ?? [];
	quick_question_text.value='' // 每次新开或编辑都从干净的快速粘贴区开始。
	quick_question_feedback.value='' // 不把上轮状态留给新记录。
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
		categories: (card.categories?.length?card.categories:[card.category]).filter((value)=>value&&value!=='未分类').join(', '),
		companies: (card.companies??[]).join(', '),
		tags: card.tags.join(', '),
		source: card.source,
		difficulty: card.difficulty,
	} : blank_card();
	card_dialog.value?.showModal();
}

function open_card_detail(card: StudyCard): void {
	detail_card_id.value = card.id;
	card_detail_dialog.value?.showModal();
}

async function add_interview_question_to_bank(entry:{session:InterviewSession;question:InterviewQuestion}):Promise<void>{ // 面经来源题通过现有原子事件入库并回写关联。
	if(saving.value||question_card(entry.question))return // 防止重复点击和已有关联重复建卡。
	const category=entry.question.questionType==='算法题'?'':entry.question.category==='未分类'?'':entry.question.category // 不把“未分类”当成真实方向。
	const categories=entry.question.questionType==='算法题'?(entry.question.algorithmCategories??[entry.question.algorithmCategory]).filter(Boolean):category?[category]:[] // 仅写面经中已有的明确分类。
	await save_event({type:'interviewQuestionToCard',sessionId:entry.session.id,questionId:entry.question.id,cardId:create_id('sc'),data:{answer:entry.question.answer,category:categories[0]??'技术基础',categories,companies:[entry.session.company],source:`面试记录 · ${entry.session.company} · ${stage_label(entry.session.stage)}`,difficulty:'进阶'}}) // 允许空答案，现场回答仍保留在原面经。
}

async function link_interview_question_to_card(entry:{session:InterviewSession;question:InterviewQuestion;matching_card:StudyCard|null}):Promise<void>{ // 相同题面复用题卡，不产生重复卡片。
	if(saving.value||!entry.matching_card)return // 等待状态变化时不发送。
	await save_event({type:'interviewQuestionLinkExistingCard',sessionId:entry.session.id,questionId:entry.question.id,cardId:entry.matching_card.id}) // 服务端再校验题面一致后原子保存关联。
}

function move_card_detail(direction: number): void {
	const next_index = detail_card_index.value + direction;
	const next_card = displayed_cards.value[next_index];
	if (!next_card) return;
	detail_card_id.value = next_card.id;
}

function edit_detail_card(): void {
	if (detail_card.value) {
		card_detail_dialog.value?.close();
		open_card(detail_card.value);
	}
}

async function submit_card(event: Event): Promise<void> {
	event.preventDefault();
	const data = {
		...card_draft.value,
		category: card_draft.value.categories.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean)[0]??'未分类',
		categories: card_draft.value.categories.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),
		companies: card_draft.value.companies.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),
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
		} else feedback.value = event.type === 'studyCardImport' ? `题库导入完成，新增 ${result.importResult?.added ?? 0} 道${result.importResult?.linked?`，关联已有题 ${result.importResult.linked} 道`:''}，跳过 ${result.importResult?.skipped ?? 0} 道` : event.type==='studyCardsMetadata'?`已整理 ${Array.isArray(event.cardIds)?event.cardIds.length:0} 道题` : event.type === 'studyCardsArchive' ? `已归档 ${Array.isArray(event.cardIds) ? event.cardIds.length : 0} 道题，复习历史已保留` : event.type === 'studyCardsRestore' ? `已恢复 ${Array.isArray(event.cardIds) ? event.cardIds.length : 0} 道题，复习历史已保留` : '已保存';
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
		import_ai_controller.value?.abort(); // 新文件预览时取消旧文件的模型建议。
		import_ai_error.value=''; // 重置旧请求状态。
		import_ai_model.value=''; // 清除旧模型标记。
		import_preview.value = { filename: file.name, markdown, totalCount: result.totalCount, cards: result.cards.map((card) => ({ ...card, followUpsText: card.followUps.join('\n'), categoriesText:(card.categories?.length?card.categories:[card.category]).filter((value)=>value&&value!=='未分类').join(', '), companiesText:(card.companies??[]).join(', '), expanded:false, selected: (card.importStatus === '待导入' || card.importStatus === '文件内重复') && !card.fieldWarnings?.length })) };
	} catch (error) {
		error_message.value = error instanceof Error ? error.message : '读取导入文件失败';
	} finally {
		input.value = '';
	}
}

async function confirm_study_import(): Promise<void> {
	if (!import_preview.value || saving.value || import_ai_busy.value) return;
	const selected_cards = import_preview.value.cards.filter((card) => card.selected).map((card) => {const categories=card.categoriesText.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean);return {sourceQuestion:card.sourceQuestion,question:card.question,answer:card.answer,explanation:card.explanation,followUps:card.followUpsText.split(/\r?\n/).map((item)=>item.trim()).filter(Boolean),pitfalls:card.pitfalls,example:card.example,category:categories[0]??'未分类',categories,companies:card.companiesText.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),tags:card.tags,source:card.source,difficulty:card.difficulty};});
	await save_event({ type: 'studyCardImport', filename: import_preview.value.filename, markdown: import_preview.value.markdown, selectedCards: selected_cards });
}

async function organize_import_with_ai():Promise<void>{ // 只向模型发送预览里已勾选的题目。
	if(!import_preview.value||import_ai_busy.value)return // 防止重复发起。
	const selected=import_preview.value.cards.filter((card)=>card.selected&&card.sourceId) // 缺少源行编号的异常题不发送。
	if(!selected.length){import_ai_error.value='请先勾选要整理的题目';return} // 明确请求范围。
	import_ai_controller.value?.abort() // 结束可能遗留的上次请求。
	const controller=new AbortController() // 可单独取消模型调用。
	import_ai_controller.value=controller // 暴露取消句柄。
	import_ai_busy.value=true // 锁定重复点击。
	import_ai_error.value='' // 清除之前的错误。
	import_ai_model.value='' // 模型名只显示本轮实际值。
	try{for(let offset=0;offset<selected.length;offset+=50){const batch=selected.slice(offset,offset+50);const result=await assistStudyImport(import_preview.value.markdown,batch.map((card)=>card.sourceId!),controller.signal);import_ai_model.value=result.model;for(const suggestion of result.suggestions){const card=import_preview.value.cards.find((item)=>item.sourceId===suggestion.sourceId);if(card)card.aiSuggestion=suggestion}}}catch(error){if(!controller.signal.aborted)import_ai_error.value=error instanceof Error?error.message:'AI 整理建议暂时不可用'}finally{if(import_ai_controller.value===controller)import_ai_controller.value=null;import_ai_busy.value=false} // 部分完成的批次仍可逐项核对。
} // 不自动改分类或导入状态。

function apply_import_ai_category(card:StudyImportPreviewCard & {categoriesText:string;aiSuggestion?:InterviewImportSuggestion}):void{ // 用户逐题确认分类建议。
	const categories=card.aiSuggestion?.categories??[] // 只采用服务端白名单后的分类。
	if(!categories.length)return // 空建议保持当前内容。
	card.categoriesText=[...new Set([...card.categoriesText.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),...categories])].join(', ') // 合并而不覆盖用户已有分类。
} // 重复建议只标注，由用户决定是否取消导入。

function apply_import_metadata():void{
	if(!import_preview.value) return; // 没有待核对题目时不执行批量操作。
	const categories=import_categories.value.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean); // 逗号或换行都可以输入多个自定义分类。
	const companies=import_companies.value.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean); // 公司关系单独输入，不写进分类。
	for(const card of import_preview.value.cards.filter((item)=>item.selected)){
		if(categories.length) card.categoriesText=[...new Set([...card.categoriesText.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),...categories])].join(', '); // 批量添加分类而不覆盖文件自带分类。
		if(companies.length) card.companiesText=[...new Set([...card.companiesText.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean),...companies])].join(', '); // 批量建立公司关系。
	}
	feedback.value=`已为选中题目补充${categories.length?'分类':''}${categories.length&&companies.length?'和':''}${companies.length?'公司':''}`; // 操作结果即时反馈。
}

async function apply_bulk_metadata():Promise<void>{
	if(!selected_card_ids.value.length||saving.value) return; // 只修改当前明确选择的题目。
	const categories=bulk_categories.value.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean); // 支持新分类名称。
	const companies=bulk_companies.value.split(/[,，\n]/).map((item)=>item.trim()).filter(Boolean); // 支持自由关联公司名称。
	if(!categories.length&&!companies.length){error_message.value='请先填写要添加的分类或公司';return;} // 不发送空批量更新。
	if(await save_event({type:'studyCardsMetadata',cardIds:selected_card_ids.value,categories,companies})){bulk_categories.value='';bulk_companies.value='';selected_card_ids.value=[];bulk_selection.value=false;}
}

async function update_category(action:'rename'|'remove'):Promise<void>{
	const category=library_group.value; // 操作当前选中的自定义或系统分类。
	if(library_mode.value!=='category'||category==='all'||saving.value) return;
	const affected=[...cards.value,...(interview_data.value?.archivedCards??[])].filter((card)=>(card.categories?.length?card.categories:[card.category]).includes(category)).length;
	const target=action==='rename'?window.prompt(`将「${category}」改名（会同步到 ${affected} 道题）`,category)?.trim():''; // 用户可取消改名而不改变题库。
	if(action==='rename'&&!target) return;
	if(action==='remove'&&!window.confirm(`从 ${affected} 道题中移除「${category}」分类吗？题目和复习历史会保留。`)) return;
	if(await save_event({type:'studyCategoryUpdate',action,category,...(target?{target}:{})})){if(action==='rename'&&target) library_group.value=target;else library_group.value='all';}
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

function start_single_card_review(card:StudyCard):void{ // 从详情开始当前题，不跳到另一道到期题。
	practice_queue.value=[card.id] // 固定用户当前点选的问题。
	practice_completed.value=0 // 单题也走相同自评和间隔规则。
	practice_active.value=true // 复用连续复习界面。
	answer_visible.value=false // 先主动回忆再查看答案。
	current_review_id.value='' // 每次开始生成独立评价编号。
	active_tab.value='learning' // 保持在学习模块。
	learning_view.value='review' // 进入口述复习。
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
onUnmounted(() => { request_controller.abort(); import_ai_controller.value?.abort(); });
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
			<div class="interview-panel-head"><div><p class="interview-eyebrow">REAL INTERVIEWS · PRIVATE NOTES</p><h3>{{ show_archived ? '已归档面经' : '我的面经' }}</h3><p class="interview-subhead">先记题目和当时回答，整理分类可以留到之后。</p></div><div class="interview-bank-actions"><button v-if="interview_data.archivedSessions.length || show_archived" class="btn" type="button" @click="show_archived = !show_archived">{{ show_archived ? '返回面经' : `查看归档 ${interview_data.archivedSessions.length}` }}</button><button v-if="!show_archived" class="btn" type="button" @click="open_session()">安排面试</button><button v-if="!show_archived" class="btn primary" type="button" @click="open_quick_report">＋ 快速补面经</button></div></div>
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
			<div class="interview-panel-head bank-head"><div><p class="interview-eyebrow">题目来源于你的面试记录和整理</p><h3>{{ show_archived ? '已归档题目' : '题库' }}</h3><p class="interview-subhead">答题表现会安排复习；导入或手动整理的题目也可在这里加入练习。</p></div><div class="interview-bank-actions"><button v-if="interview_data.archivedCards.length || show_archived" class="btn" type="button" @click="show_archived = !show_archived; category_filter = 'all'; library_group='all'; bulk_selection = false">{{ show_archived ? '返回题库' : `查看归档 ${interview_data.archivedCards.length}` }}</button><button v-if="displayed_cards.length" class="btn" type="button" @click="bulk_selection = !bulk_selection; selected_card_ids = []">{{ bulk_selection ? '退出选择' : '批量选择' }}</button><button v-if="bulk_selection && selected_card_ids.length" class="btn danger-action" type="button" :disabled="saving" @click="archive_or_restore_selected">{{ show_archived ? `恢复所选 ${selected_card_ids.length} 道` : `归档所选 ${selected_card_ids.length} 道` }}</button><template v-if="!show_archived"><input ref="import_input" hidden class="interview-file-input" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" @change="import_markdown"><button class="btn" type="button" @click="import_input?.click()">导入题库</button><button class="btn" type="button" :disabled="!cards.length" @click="export_cards">导出题库</button><button class="btn primary" type="button" @click="open_card()">＋ 整理题目</button></template></div></div>
			<section v-if="import_preview" class="study-import-preview" aria-labelledby="study-import-title">
				<div class="study-import-head"><div><h4 id="study-import-title">导入前核对 · {{ import_preview.filename }}</h4><p>识别 {{ import_preview.totalCount }} 道题。已有题目只合并分类和公司，不覆盖答案或复习记录。</p></div><button class="text-button" type="button" :disabled="saving" @click="import_ai_controller?.abort();import_preview = null">取消</button></div>
				<div class="study-import-actions"><span>已选择 {{ import_preview.cards.filter((card) => card.selected).length }} 道</span><button class="text-button" type="button" @click="import_preview.cards.forEach((card) => { card.selected = (card.importStatus === '待导入' || card.importStatus === '文件内重复') && !card.fieldWarnings?.length; })">选择新题</button><button class="text-button" type="button" @click="import_preview.cards.forEach((card) => { card.selected = false; })">全部取消</button><button class="btn" type="button" :disabled="import_ai_busy||!import_preview.cards.some((card)=>card.selected)" @click="organize_import_with_ai">{{ import_ai_busy?'AI 正在整理…':'AI 整理分类与重复建议' }}</button><button v-if="import_ai_busy" class="text-button" type="button" @click="import_ai_controller?.abort()">取消 AI 整理</button></div>
				<p class="study-import-ai-note">仅将已勾选题目的题干、当前分类和题库候选题发送到设置中的模型。建议需要逐题核对，不会自动导入或覆盖答案。</p>
				<p v-if="import_ai_model" class="study-import-ai-note" role="status">整理建议来自 {{ import_ai_model }}</p>
				<p v-if="import_ai_error" class="study-import-warning" role="alert">{{ import_ai_error }}</p>
				<div class="study-import-bulk"><label>批量添加分类<input v-model="import_categories" type="text" placeholder="例如 C++、Linux、面试重点"></label><label>批量关联公司<input v-model="import_companies" type="text" placeholder="可留空，例如目标公司名称"></label><button class="btn" type="button" @click="apply_import_metadata">应用到已选题目</button></div>
				<div class="study-import-list">
					<article v-for="(card, index) in import_preview.cards" :key="`${card.sourceLine}-${card.sourceQuestion}`" class="study-import-item" :class="{ 'is-existing': card.importStatus === '已有题目' || card.importStatus === '已归档', 'has-import-warning': card.fieldWarnings?.length }">
						<div class="study-import-item-head"><label><input v-model="card.selected" type="checkbox" :disabled="card.importStatus === '已归档'"><span>第 {{ index + 1 }} 题</span></label><span class="study-import-status" :class="'status-' + (card.importStatus === '文件内重复' ? 'merged' : card.importStatus === '待导入' ? 'new' : 'existing')">{{ card.importStatus === '文件内重复' ? `文件内重复，已合并 ${card.duplicateLines?.length ?? 0} 题` : card.importStatus }}</span><span v-if="card.sourceLine" class="study-import-line">源文件第 {{ card.sourceLine }} 行</span></div>
						<p v-if="card.fieldWarnings?.length" class="study-import-warning">{{ card.fieldWarnings.join(' · ') }}，超出部分已截断，取消勾选后可在原文中整理。</p>
						<div v-if="card.aiSuggestion" class="study-import-ai-suggestion"><span v-if="card.aiSuggestion.categories.length">分类建议：{{ card.aiSuggestion.categories.join('、') }} · 置信度 {{ Math.round(card.aiSuggestion.confidence*100) }}%</span><button v-if="card.aiSuggestion.categories.length" class="text-button" type="button" @click="apply_import_ai_category(card)">采用分类建议</button><p v-if="card.aiSuggestion.duplicateOf">疑似与{{ card.aiSuggestion.duplicateOf.kind==='import'?'本文件':'题库' }}题目重复：{{ card.aiSuggestion.duplicateOf.question }}。请核对后决定是否导入。</p><p v-if="card.aiSuggestion.reason">{{ card.aiSuggestion.reason }}</p></div>
						<details class="study-import-detail" :open="card.expanded" @toggle="card.expanded=($event.currentTarget as HTMLDetailsElement).open"><summary>{{ card.question }}</summary><template v-if="card.expanded"><p v-if="card.importStatus==='已有题目'" class="study-import-existing-note">这道题已经在题库中，已有问题、答案、解释和复习记录会保留；本次只补充分类与公司。</p><template v-else><label>题目<textarea v-model="card.question" rows="2" maxlength="2000"></textarea></label><label>{{ card.source.startsWith('面试记录 ·') ? '当时回答（面试快照）' : '回答重点' }}<textarea v-model="card.answer" rows="3" maxlength="12000" placeholder="允许暂时没有答案"></textarea></label><label>详细解释<textarea v-model="card.explanation" rows="3" maxlength="24000"></textarea></label><label>追问<textarea v-model="card.followUpsText" rows="2" placeholder="每行一条追问"></textarea></label><label>易错点<textarea v-model="card.pitfalls" rows="2" maxlength="6000"></textarea></label></template><div class="study-import-fields"><label>分类，可多个<input v-model="card.categoriesText" type="text" placeholder="逗号分隔，可自定义"></label><label>关联公司<input v-model="card.companiesText" type="text" placeholder="逗号分隔，可留空"></label><label v-if="card.importStatus!=='已有题目'">难度<select v-model="card.difficulty"><option>基础</option><option>进阶</option><option>深入</option></select></label></div></template></details>
					</article>
				</div>
				<div class="study-import-footer"><button class="btn" type="button" :disabled="saving" @click="import_ai_controller?.abort();import_preview = null">取消导入</button><button class="btn primary" type="button" :disabled="saving||import_ai_busy||!import_preview.cards.some((card) => card.selected)" @click="confirm_study_import">{{ saving ? '正在导入…' : `确认导入 ${import_preview.cards.filter((card) => card.selected).length} 道题` }}</button></div>
			</section>
			<div class="study-library-browser" role="group" aria-label="题库浏览方式"><button v-for="mode in library_modes" :key="mode.id" type="button" :aria-pressed="library_mode===mode.id" :class="{'library-mode-active':library_mode===mode.id}" @click="library_mode=mode.id;library_group='all'">{{ mode.label }}<span v-if="mode.id==='all'">{{ show_archived?interview_data.archivedCards.length:cards.length }}</span></button><label v-if="library_mode!=='all'">{{ library_mode==='company'?'选择公司':'选择分类' }}<select v-model="library_group"><option value="all">全部{{ library_mode==='company'?'公司':'分类' }}</option><option v-for="item in (library_mode==='company'?companies:categories)" :key="item" :value="item">{{ item }}</option></select></label><label v-if="library_mode==='all'">分类筛选<select v-model="category_filter"><option value="all">全部分类</option><option v-for="category in categories" :key="category" :value="category">{{ category }}</option></select></label><span v-if="library_mode==='company'&&library_group!=='all'">{{ company_interview_sources.length }} 条面经问题 · {{ company_linked_count }} 已入库 · {{ company_pending_questions.length }} 待整理</span><span v-else>{{ displayed_cards.length }} / {{ show_archived ? interview_data.archivedCards.length : cards.length }} 道题</span></div>
			<section v-if="company_interview_sources.length" class="company-question-reconcile" aria-label="面经与题库对账">
				<div class="company-question-reconcile-head"><div><b>{{ library_group }} · 面经与题库</b><p>面经原题全部保留；题库只显示已经建立的复习卡片。</p></div><span>{{ company_interview_sources.length }} 条记录</span></div>
				<div class="company-question-progress"><span>已入库 <b>{{ company_linked_count }}</b></span><i aria-hidden="true"></i><span>待整理 <b>{{ company_pending_questions.length }}</b></span></div>
				<article v-for="entry in company_pending_questions" :key="entry.session.id+'-'+entry.question.id" class="company-question-pending">
					<div class="company-question-pending-copy"><span class="interview-session-stage">{{ stage_label(entry.session.stage) }}</span><b>{{ entry.question.question }}</b><small>{{ entry.session.title }} · {{ entry.session.scheduledDate||'面试日期未记' }}<template v-if="entry.archived_card"> · 同题卡片已归档</template><template v-else-if="entry.matching_card"> · 发现相同题卡但尚未关联</template><template v-else-if="entry.question.answer"> · 已保留现场回答</template></small></div>
					<button v-if="entry.archived_card" class="btn" type="button" :disabled="saving" @click="restore_item('studyCardRestore',entry.archived_card.id)">{{ saving?'正在恢复…':'恢复同题卡片' }}</button>
					<button v-else-if="entry.matching_card" class="btn primary" type="button" :disabled="saving" @click="link_interview_question_to_card(entry)">{{ saving?'正在关联…':'关联已有题卡' }}</button>
					<button v-else class="btn primary" type="button" :disabled="saving" @click="add_interview_question_to_bank(entry)">{{ saving?'正在加入…':'加入题库' }}</button>
				</article>
			</section>
			<div v-if="!show_archived" class="study-status-filters" role="group" aria-label="按学习状态筛选题目"><button v-for="status in library_status_options" :key="status.id" type="button" :aria-pressed="library_status===status.id" :class="{'study-status-active':library_status===status.id}" @click="library_status=status.id">{{ status.label }}<span>{{ status.count }}</span></button><button v-if="weak_cards.length&&library_status==='weak'" class="btn" type="button" @click="practice_category='all';practice_company='all';practice_source='all';practice_weak_only=true;start_practice()">开始这组薄弱题</button></div>
			<div v-if="library_mode==='category'&&library_group!=='all'&&!show_archived" class="study-category-actions"><button class="text-button" type="button" @click="update_category('rename')">重命名分类</button><button class="text-button danger-text" type="button" @click="update_category('remove')">移除分类</button></div>
			<div v-if="bulk_selection&&!show_archived&&selected_card_ids.length" class="study-bulk-metadata"><label>添加分类<input v-model="bulk_categories" type="text" placeholder="逗号分隔，可创建新分类"></label><label>关联公司<input v-model="bulk_companies" type="text" placeholder="逗号分隔"></label><button class="btn" type="button" :disabled="saving" @click="apply_bulk_metadata">应用到所选 {{ selected_card_ids.length }} 道题</button></div>
			<div v-if="displayed_cards.length" class="study-library-list" role="list">
				<article v-for="card in displayed_cards" :key="card.id" class="study-row" role="listitem" tabindex="0" @click="open_card_detail(card)" @keydown.enter="open_card_detail(card)">
					<label v-if="bulk_selection" class="study-row-select" @click.stop><input v-model="selected_card_ids" type="checkbox" :value="card.id"><span class="sr-only">{{ show_archived ? '选择恢复' : '选择归档' }} {{ card.question }}</span></label>
					<div class="study-row-category"><span class="study-category-mark" :class="`category-${category_label(card.category).replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g,'').slice(0,8)}`"></span><span>{{ category_label(card.category) }}</span></div>
					<div class="study-row-main"><h4>{{ card.question }}</h4><div class="study-row-meta"><span v-if="card.companies?.length">{{ card.companies[0] }}<template v-if="card.companies.length > 1"> 等 {{ card.companies.length }} 家</template></span><span v-if="card.tags.length">{{ card.tags.slice(0,2).join(' · ') }}</span><span>{{ card.difficulty }}</span></div></div>
					<div class="study-row-status" :class="{ 'is-due': !show_archived && card_learning_status(card)==='due', 'is-weak':!show_archived&&card_learning_status(card)==='weak', 'is-mastered':!show_archived&&card_learning_status(card)==='mastered' }"><b>{{ show_archived ? '已归档' : card_status_label(card) }}</b><small v-if="!show_archived">{{ card.reviewCount ? `已复习 ${card.reviewCount} 次` : '尚未复习' }}</small></div>
					<div class="study-row-actions" @click.stop><button class="icon-action" type="button" aria-label="更多操作" @click="open_card_detail(card)">···</button></div>
				</article>
			</div>
			<div v-else-if="!company_pending_questions.length" class="interview-empty-large"><span class="interview-empty-glyph" aria-hidden="true">Q</span><h4>{{ show_archived ? '目前没有已归档题目' : query || category_filter !== 'all' ? '没有符合筛选条件的题目' : '自己的题库从这里开始' }}</h4><p>可以从面试中记录真实问题，也可以手动整理知识点。每道题都会先展示问题，再展开自己的答案重点。</p><button v-if="!show_archived && !query && category_filter === 'all'" class="btn primary" type="button" @click="open_card()">新增第一道题</button><button v-else-if="!show_archived" class="btn" type="button" @click="query = ''; category_filter = 'all'">清除筛选</button></div>
		</section>

		<section v-else-if="active_tab === 'learning' && learning_view === 'review'" class="interview-panel review-workspace">
			<div class="interview-learning-switch" role="group" aria-label="题库与复习视图"><button type="button" aria-pressed="false" @click="learning_view = 'library'; exit_practice()">题库 <span>{{ cards.length }}</span></button><button type="button" aria-pressed="true" class="learning-switch-active">复习 <span>{{ due_cards.length }}</span></button></div>
			<div class="review-heading"><p class="interview-eyebrow">根据面试表现和复习记录安排</p><h3>今日复习</h3><p>面经里“答得不稳”和“没答出来”的题会优先安排。题库的下次复习时间和来源都能查到。</p></div>
			<section class="practice-builder" aria-label="选择一组练习题">
				<div><h4>按方向和薄弱题组一组练习</h4><p>选择知识方向或资料来源，也可以只练曾经答错或答得吃力的题。</p></div>
				<div class="practice-filters"><label>知识方向<select v-model="practice_category"><option value="all">全部方向</option><option v-for="category in categories" :key="category" :value="category">{{ category }}</option></select></label><label>公司<select v-model="practice_company"><option value="all">全部公司</option><option v-for="company in companies" :key="company" :value="company">{{ company }}</option></select></label><label>资料来源<select v-model="practice_source"><option value="all">全部来源</option><option value="unspecified">未注明来源</option><option v-for="source in practice_sources" :key="source" :value="source">{{ source }}</option></select></label><label class="practice-weak-toggle"><input v-model="practice_weak_only" type="checkbox">只练薄弱题</label></div>
				<div class="practice-builder-foot"><span>{{ practice_candidates.length }} 道符合条件</span><div><button v-if="practice_active" class="btn" type="button" @click="exit_practice">退出本组</button><button class="btn primary" type="button" :disabled="!practice_candidates.length" @click="start_practice">{{ practice_active ? '重新开始此组' : `开始练习 ${practice_candidates.length} 道` }}</button></div></div>
			</section>
			<div v-if="active_review_card" class="review-card">
				<div class="review-progress"><span>{{ practice_active ? '本组进度' : '今日进度' }}</span><b>{{ practice_active ? practice_completed + ' 已完成' : reviewed_today + ' 已完成' }}</b><span class="interview-badge">剩余 {{ practice_active ? practice_queue.length : due_cards.length + oral_cards.length }} 题</span></div>
				<div :key="active_review_card.id" class="review-question"><span class="interview-category">{{ category_label(active_review_card.category) }}</span><h2>{{ active_review_card.question }}</h2><p v-if="active_review_card.tags.length" class="study-tags">{{ active_review_card.tags.join(' · ') }}</p></div>
				<button v-if="!answer_visible" class="btn primary reveal-button" type="button" @click="answer_visible = true">{{ active_review_card.answer ? '显示回答与面试快照' : '完成口述，记录掌握程度' }}</button>
				<div v-else class="review-answer" aria-live="polite"><div v-if="active_review_card.answer"><span class="interview-eyebrow">{{ active_review_card.source.startsWith('面试记录 ·') ? '当时回答（面试快照）' : '回答重点' }}</span><p>{{ active_review_card.answer }}</p></div><p v-else>这道题还没有标准答案。请先口述你的理解，再按本次表现选择掌握程度。</p><div v-if="active_review_snapshots.length" class="review-interview-snapshots"><span class="interview-eyebrow">其他面试回答快照</span><article v-for="item in active_review_snapshots" :key="`${item.session.id}-${item.question.id}`"><small>{{ item.session.company }} · {{ item.session.title }} · {{ stage_label(item.session.stage) }}<template v-if="item.session.scheduledDate"> · {{ item.session.scheduledDate }}</template></small><p>{{ item.question.answer }}</p></article></div><div v-if="active_review_card.explanation"><span class="interview-eyebrow">题解 / 详细解释</span><p>{{ active_review_card.explanation }}</p></div><div v-if="active_review_card.followUps.length"><span class="interview-eyebrow">常见追问</span><ul><li v-for="item in active_review_card.followUps" :key="item">{{ item }}</li></ul></div><div v-if="active_review_card.pitfalls"><span class="interview-eyebrow">容易遗漏</span><p>{{ active_review_card.pitfalls }}</p></div><div v-if="active_review_card.example"><span class="interview-eyebrow">个人例子</span><p>{{ active_review_card.example }}</p></div><p v-if="active_review_card.source" class="review-source">来源 {{ active_review_card.source }}</p></div>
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
						<div class="question-editor-head"><div><p class="interview-eyebrow">面试题与复习入口</p><h3>本轮问题 <span>{{ form_questions.length }}</span></h3><p class="question-editor-subhead">先记录题目和现场回答。分类、复习评价可以稍后补，保存面经不会要求写完整题解。</p></div><button class="btn" type="button" @click="add_question">＋ 记录问题</button></div>
						<details class="interview-quick-capture"><summary>一次粘贴多道题</summary><p>支持编号列表或每行一道题。编号题目下的追问文字会保留在同一题里。识别后仍可逐题补现场回答和表现。</p><textarea v-model="quick_question_text" rows="4" maxlength="20000" :disabled="saving" aria-label="粘贴一组面试问题" placeholder="1. 线程池如何优雅关闭？\n2. Redis 缓存与数据库如何保持一致？\n3. 项目里遇到过什么并发问题？"></textarea><div><span v-if="quick_question_feedback" role="status">{{ quick_question_feedback }}</span><button class="btn" type="button" :disabled="saving||!quick_question_text.trim()" @click="append_quick_questions">拆成题目并继续补录</button></div></details>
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

	<dialog ref="card_detail_dialog" class="card-detail-dialog" aria-labelledby="card-detail-title">
		<template v-if="detail_card">
			<div class="card-detail-head"><div><span class="interview-category">{{ category_label(detail_card.category) }}</span><h2 id="card-detail-title">{{ detail_card.question }}</h2><div class="card-detail-meta"><span>{{ detail_card.difficulty }}</span><span v-if="detail_card.companies?.length">{{ detail_card.companies.join('、') }}</span><span v-if="detail_card.source">来源 {{ detail_card.source }}</span></div></div><button class="dialog-close" type="button" aria-label="关闭题目详情" @click="card_detail_dialog?.close()">×</button></div>
			<div class="card-detail-scroll">
				<section class="card-detail-section"><h3>回答重点</h3><p v-if="detail_card.answer">{{ detail_card.answer }}</p><p v-else class="card-detail-empty">这道题还没有整理回答，可以直接开始口述练习。</p></section>
				<section v-if="detail_card.explanation" class="card-detail-section"><h3>详细解释</h3><p>{{ detail_card.explanation }}</p></section>
				<section v-if="detail_card_snapshots.length" class="card-detail-section"><h3>面试现场回答快照</h3><article v-for="entry in detail_card_snapshots" :key="`${entry.session.id}-${entry.question.id}`" class="card-detail-interview-snapshot"><small>{{ entry.session.company }} · {{ entry.session.title }} · {{ stage_label(entry.session.stage) }}<template v-if="entry.session.scheduledDate"> · {{ entry.session.scheduledDate }}</template></small><p>{{ entry.question.answer }}</p></article></section>
				<section v-if="detail_card.followUps.length" class="card-detail-section"><h3>常见追问</h3><ul><li v-for="item in detail_card.followUps" :key="item">{{ item }}</li></ul></section>
				<section v-if="detail_card.pitfalls" class="card-detail-section"><h3>容易遗漏</h3><p>{{ detail_card.pitfalls }}</p></section>
				<section v-if="detail_card.example" class="card-detail-section"><h3>个人例子</h3><p>{{ detail_card.example }}</p></section>
				<section class="card-detail-section card-detail-review"><h3>复习状态</h3><p>{{ show_archived ? `已归档 · 复习 ${detail_card.reviewCount} 次` : detail_card.dueDate <= today ? '今天需要复习' : `下次复习 ${detail_card.dueDate}` }} · 已复习 {{ detail_card.reviewCount }} 次</p><div v-if="detail_card.reviews.length" class="card-detail-history"><span v-for="review in detail_card.reviews.slice(-4).reverse()" :key="review.id">{{ review.rating === 'good' ? '答得顺' : review.rating === 'hard' ? '有点卡' : '没答出' }} · {{ new Date(review.at).toLocaleDateString('zh-CN') }}</span></div></section>
			</div>
			<div class="card-detail-foot"><div class="card-detail-nav"><button class="btn" type="button" :disabled="detail_card_index<=0" @click="move_card_detail(-1)">上一题</button><span>{{ detail_card_index + 1 }} / {{ displayed_cards.length }}</span><button class="btn" type="button" :disabled="detail_card_index<0||detail_card_index>=displayed_cards.length-1" @click="move_card_detail(1)">下一题</button></div><div><button v-if="show_archived" class="btn" type="button" @click="restore_item('studyCardRestore', detail_card.id);card_detail_dialog?.close()">恢复</button><template v-else><button class="btn" type="button" @click="start_single_card_review(detail_card);card_detail_dialog?.close()">开始复习</button><button class="btn" type="button" @click="edit_detail_card">编辑</button><button class="btn danger-action" type="button" @click="archive_card(detail_card);card_detail_dialog?.close()">归档</button></template></div></div>
		</template>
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
				<label>分类，可多个，自定义名称用逗号分隔<input v-model="card_draft.categories" type="text" maxlength="2000" placeholder="例如 C++、Linux、线程同步"></label>
				<label>关联公司，多个公司用逗号分隔<input v-model="card_draft.companies" type="text" maxlength="3200" placeholder="面试过的公司或目标公司，可留空"></label>
				<label>难度<select v-model="card_draft.difficulty"><option>基础</option><option>进阶</option><option>深入</option></select></label>
				<label class="span-two">标签<input v-model="card_draft.tags" type="text" maxlength="1000" placeholder="逗号分隔，例如：线程池、并发"></label>
				<label class="span-two">资料来源<input v-model="card_draft.source" type="text" maxlength="1000" placeholder="书名、文章链接或自己的整理"></label>
			</div></div>
			<div class="interview-dialog-foot"><span>答案会在复习时先隐藏，帮助主动回忆</span><button class="btn" type="button" @click="card_dialog?.close()">取消</button><button class="btn primary" type="submit" :disabled="saving">{{ saving ? '保存中…' : '保存题目' }}</button></div>
		</form>
	</dialog>
</template>

<style scoped>
.study-status-filters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 12px;}
.study-status-filters>button:not(.btn){display:flex;align-items:center;gap:6px;min-height:31px;padding:0 9px;border:1px solid var(--rule);border-radius:6px;background:var(--paper);color:var(--ink-2);font:inherit;font-size:var(--t-sm);cursor:pointer;}
.study-status-filters>button.study-status-active{border-color:var(--seal);background:var(--seal-soft);color:var(--seal);}
.study-status-filters>button span{font-variant-numeric:tabular-nums;color:var(--ink-3);}
.study-row-status.is-weak b{color:var(--bad);}
.study-row-status.is-mastered b{color:var(--ok);}
.interview-quick-capture{display:grid;gap:8px;margin:10px 0;padding:11px 12px;border:1px solid var(--rule);border-radius:8px;background:var(--paper-sunk);}
.interview-quick-capture>summary{color:var(--ink-2);font-size:var(--t-sm);font-weight:700;cursor:pointer;}
.interview-quick-capture>p{margin:0;color:var(--ink-3);font-size:var(--t-sm);}
.interview-quick-capture textarea{width:100%;min-height:82px;padding:9px;border:1px solid var(--rule);border-radius:6px;background:var(--paper);color:var(--ink);font:inherit;resize:vertical;}
.interview-quick-capture>div{display:flex;align-items:center;justify-content:space-between;gap:10px;}
.interview-quick-capture [role=status]{color:var(--ink-2);font-size:var(--t-sm);}
.card-detail-interview-snapshot{display:grid;gap:5px;margin-top:9px;padding:10px 11px;border-left:2px solid var(--signal);background:var(--paper-sunk);}
.card-detail-interview-snapshot small{color:var(--ink-3);}
.card-detail-interview-snapshot p{white-space:pre-wrap;}
@media(max-width:620px){.interview-quick-capture>div{align-items:flex-start;flex-direction:column;}}
</style>
