<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { generateJobPrep, loadApplicationState, loadInterviewState, saveApplicationEvent, saveJobPrepTasks, type JobPrepSuggestion } from '../api';
import {review_contacts,type ContactCandidate} from '../contact' // 本地识别并核对岗位文本与截图。
import {job_brief} from '../job-brief' // 汇总本岗位日程与复盘。
import {job_timeline,timeline_groups} from '../job-timeline' // 合并面试和投递记录。
import type {ApplicationHistoryEvent} from '../types' // 历史记录字段。
import Input from '../components/ui/Input.vue';
import Table from '../components/ui/Table.vue';
import TableBody from '../components/ui/TableBody.vue';
import TableCell from '../components/ui/TableCell.vue';
import TableHead from '../components/ui/TableHead.vue';
import TableHeader from '../components/ui/TableHeader.vue';
import TableRow from '../components/ui/TableRow.vue';
import type { ApplicationRecord, ApplicationState, InterviewSession, InterviewState } from '../types';

const state = ref<ApplicationState | null>(null);
const loading = ref(true);
const error_message = ref('');
const feedback = ref('');
const request_controller = new AbortController();
const moving_id = ref('');
const board = ref<HTMLElement | null>(null);
const actions_dialog = ref<HTMLDialogElement | null>(null);
const contact_busy = ref(false);
const actions_application = ref<ApplicationRecord | null>(null);
const correction_target = ref('');
const selected_application = ref<ApplicationRecord | null>(null);
const interview_state = ref<InterviewState | null>(null);
const related_interviews = computed(() => selected_application.value ? (interview_state.value?.sessions ?? []).filter((session) => session.appId === selected_application.value?.id) : []);
const related_study_cards = computed(() => {
	const application=selected_application.value;
	if(!application||!interview_state.value)return [];
	const linked_ids=new Set(related_interviews.value.flatMap((session)=>session.questions.map((question)=>question.studyCardId).filter(Boolean)));
	return interview_state.value.cards.filter((card)=>card.companies.includes(application.company)||linked_ids.has(card.id)).slice(0,8);
});
const recent_answers = computed(() => related_interviews.value.flatMap((session)=>session.questions.filter((question)=>question.answer.trim()||question.rating).map((question)=>({session,question}))).sort((left,right)=>right.session.updatedAt.localeCompare(left.session.updatedAt)).slice(0,3));
const brief_time=ref(new Date()) // 页面长期打开时保持日程准确。
let brief_timer:number|undefined // 仅详情打开时刷新。
watch(selected_application,application=>{ // 切换记录时重置时钟。
	window.clearInterval(brief_timer) // 清理上一条记录。
	brief_time.value=new Date() // 打开立即核对时间。
	if(application)brief_timer=window.setInterval(()=>{brief_time.value=new Date()},30000) // 半分钟内更新过期提示。
}) // 关闭时停止。
onUnmounted(()=>window.clearInterval(brief_timer)) // 离开页面释放定时器。
const brief=computed(()=>job_brief(related_interviews.value,selected_application.value?.id??'',brief_time.value)) // 详情与已关联列表一致。
const next_action=computed(()=>{
	const application=selected_application.value;
	if(!application)return null;
	if(brief.value.next)return {label:'准备下一场面试',detail:`${stage_text(brief.value.next)} · ${brief.value.next.scheduledDate||'日期待定'}`,kind:'interview'};
	if(brief.value.pending.length)return {label:'补完面试复盘',detail:`有 ${brief.value.pending.length} 场安排已过时间`,kind:'interview'};
	if(application.due)return {label:'处理岗位截止日期',detail:`截止 ${application.due}`,kind:'schedule'};
	if(['applied','contacted','screening'].includes(application.status))return {label:'补充下一步安排',detail:'给这家公司留下一条清晰的跟进记录',kind:'note'};
	return {label:'查看招聘时间线',detail:'回顾这条岗位的全部进展',kind:'timeline'};
});
const detail_dialog = ref<HTMLDialogElement | null>(null);
const due_date = ref('');
const note_text = ref('');
const detail_busy = ref(false);
const prep_dialog=ref<HTMLDialogElement|null>(null) // AI 岗位准备仅在投递详情内启动。
const prep_result=ref<JobPrepSuggestion|null>(null) // 建议先预览，用户勾选后才写入待办。
const prep_busy=ref(false) // 防止重复调用模型。
const prep_error=ref('') // 展示配置、网络和模型错误。
const prep_selected=ref<number[]>([]) // 计划项目默认不保存，必须由用户主动勾选。
const prep_saving=ref(false) // 防止重复创建待办。
const prep_save_request_id=ref('') // 网络结果不确定时复用同一个幂等编号。
const prep_controller=new AbortController() // 离开页面时取消当前请求。
watch(prep_selected,()=>{if(!prep_saving.value)prep_save_request_id.value=''}) // 修改勾选内容后重新建立保存批次。
const exporting_snapshot = ref('');
const stage_filter = ref('');
const board_mode=ref<'active'|'attention'|'history'>('active');
const batch_dialog=ref<HTMLDialogElement|null>(null) // 独立核对窗口。
const batch_raw=ref('') // 仅在页面中保留粘贴文本。
const batch_message=ref('') // 保存进度或失败说明。
const batch_blocked=ref(false) // 网络中断后先刷新台账。
const keep_original=ref(true) // 默认把用户核对的岗位原文留在本机。
const screenshot_candidates=ref<ContactCandidate[]>([]) // 暂存截图识别结果。
const screenshot_files=ref<File[]>([]) // 截图先留在浏览器，等用户确认再发送。
const screenshot_urls=ref(new Map<File,string>()) // 管理本地预览地址并及时释放。
const image_busy=ref(false) // 顺序处理模型请求。
const image_message=ref('') // 截图识别进度和错误。
const original_state=ref({original:'',jd:'',jd_source:'',message:''}) // 详情只按需加载材料及来源。
const batch_review=computed(()=>{ // 文本或台账变化即重新核对。
	try{return {rows:review_contacts(batch_raw.value,state.value?.apps??[],screenshot_candidates.value),error:''}} // 预览文字与截图。
	catch(error){return {rows:[],error:error instanceof Error?error.message:'请检查格式'}} // 不截断大批量输入。
}) // 完成响应式核对。
const batch_ready=computed(()=>batch_review.value.rows.filter(row=>!row.reason)) // 仅提交通过核对的行。
async function save_batch(){ // 顺序写入以沿用服务端去重。
	if(contact_busy.value||moving_id.value)return // 避免重复点击。
	contact_busy.value=true // 锁定本批原文。
	let saved=0 // 只统计真实新增。
	let skipped=0 // 记录服务端复核结果。
	let current=0 // 指明本批失败序号。
	try{ // 每次保存前刷新，处理并发窗口和重试。
		state.value=await loadApplicationState(request_controller.signal) // 重新判断已写入岗位。
		if(batch_blocked.value){ // 请求失败后让用户重新核对。
			batch_blocked.value=false // 恢复保存操作。
			batch_message.value='台账已刷新，请核对剩余岗位。' // 不自动重试。
			return // 等待确认。
		} // 正常保存。
		const pending=batch_ready.value.slice() // 固定本次确认范围。
		for(const [index,row] of pending.entries()){ // 一条完成后再处理下一条。
			current=index+1 // 定位异常。
			batch_message.value='正在登记第 '+current+' 条' // 显示进度。
			const app_id=crypto.randomUUID() // 独立记录编号。
			const updated=await saveApplicationEvent({type:'capture',appId:app_id,contacted:true,data:{...row.fields,channel:'boss',...(keep_original.value?{original:row.original,...(row.jd?{jd:row.jd}:{})}:{})}},request_controller.signal) // 原文与 JD 按用户选择保存。
			state.value=updated // 即时同步看板。
			if(updated.apps.some(item=>item.id===app_id))saved++ // 服务端确认新增。
			else skipped++ // 已存在的岗位沿用原编号。
		} // 结束批次。
		if(saved&&stage_filter.value)stage_filter.value='contacted' // 展示新登记阶段。
		batch_message.value='新增 '+saved+' 条，服务端复用 '+skipped+' 条。未通过核对的项目已跳过。' // 提示实际结果。
		feedback.value=batch_message.value // 关闭后保留结果。
		undo_application.value=null // 清除上一条变更提示。
		if(saved+skipped===batch_review.value.rows.length&&saved+skipped>0){ // 全部处理才关闭。
			batch_raw.value='' // 释放原文。
			batch_dialog.value?.close() // 返回看板。
		} // 有跳过项时保留核对列表。
	}catch(error){ // 请求可能已成功落盘，重试前需刷新。
		batch_blocked.value=true // 防止盲目重发。
		batch_message.value='已新增 '+saved+' 条。'+(current?'第 '+current+' 条未确认。':'')+(error instanceof Error?error.message:'请检查连接') // 保留未确认项。
	}finally{contact_busy.value=false} // 恢复操作。
} // 完成登记。
const stage_query = ref<Record<string, string>>({});
const active_stage = ref('');
const expanded_stages = ref(new Set<string>());
const undo_application = ref<ApplicationRecord | null>(null);
const recently_deleted = computed(() => state.value?.deletedApplications ?? []);
const undo_deleted_id = ref('');
const show_deleted = ref(false);
const preview_limit = 6;
const selected_stages = ref<Record<string, string>>({});

const available_stages = computed(() => {
	if (!state.value) return [];
	return state.value.states.filter((status) => status === 'inbox' || state.value?.apps.some((application) => application.status === status));
});

const history_stages=new Set(['offer','rejected','withdrawn','archived']);
const active_stages=new Set(['inbox','shortlisted','contacted','applied','screening','ai_interview','interview_1','interview_2','interview_3','hr_interview']);
const attention_ids=computed(()=>{
	const today_state=(state.value as (ApplicationState&{today?:{due?:ApplicationRecord[];follow?:ApplicationRecord[];silence?:ApplicationRecord[]}})|null)?.today;
	const ids=new Set([...(today_state?.due??[]),...(today_state?.follow??[]),...(today_state?.silence??[])].map((application)=>application.id));
	for(const session of interview_state.value?.sessions??[])if(session.status==='planned'&&session.scheduledDate&&session.scheduledDate<=local_day())ids.add(session.appId);
	return ids;
});
const board_mode_counts=computed(()=>({active:(state.value?.apps??[]).filter((application)=>active_stages.has(application.status)).length,attention:(state.value?.apps??[]).filter((application)=>attention_ids.value.has(application.id)).length,history:(state.value?.apps??[]).filter((application)=>history_stages.has(application.status)).length}));

function local_day():string{
	const now=new Date();
	return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}

const ordered_stages = computed(() => available_stages.value.filter((status)=>{
	if(board_mode.value==='history')return history_stages.has(status);
	if(board_mode.value==='attention')return (state.value?.apps??[]).some((application)=>application.status===status&&attention_ids.value.has(application.id));
	return active_stages.has(status);
}));

const stage_applications = computed(() => {
	const grouped = new Map<string, ApplicationRecord[]>();
	for (const status of ordered_stages.value) {
		const rows=(state.value?.apps ?? []).filter((application) => application.status === status);
		grouped.set(status,board_mode.value==='attention'?rows.filter((application)=>attention_ids.value.has(application.id)):rows);
	}
	const applied = grouped.get('applied');
	if (applied) {
		applied.sort((left, right) => (right.appliedAt ?? '').localeCompare(left.appliedAt ?? '') || left.company.localeCompare(right.company, 'zh-CN'));
	}
	const rejected = grouped.get('rejected');
	if (rejected) rejected.sort((left, right) => (right.lastEventAt ?? '').localeCompare(left.lastEventAt ?? '') || left.company.localeCompare(right.company, 'zh-CN'));
	return grouped;
});

const visible_stages = computed(() => stage_filter.value ? [stage_filter.value] : ordered_stages.value);

function show_all(status: string): boolean {
	return Boolean(stage_filter.value) || expanded_stages.value.has(status);
}

function locate_stage(status: string): void {
	active_stage.value = status;
	const group = document.getElementById(`board-stage-${status}`);
	group?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
	group?.focus({ preventScroll: true });
}

function update_active_stage(): void {
	if (stage_filter.value || !board.value) return;
	const groups = [...board.value.querySelectorAll<HTMLElement>(':scope > section')];
	active_stage.value = groups.filter(group => group.getBoundingClientRect().top <= 175).at(-1)?.dataset.status ?? '';
}

const compact_list = (status: string): boolean => ['applied', 'rejected'].includes(status);

function filtered_applications(status: string): ApplicationRecord[] {
	const needle = (stage_query.value[status] ?? '').trim().toLocaleLowerCase();
	const rows = stage_applications.value.get(status) ?? [];
	return rows.filter((application) => !needle || [application.company, application.title, application.city, application.salary].join(' ').toLocaleLowerCase().includes(needle));
}

function stage_text(session: InterviewSession): string {
	const stages: Record<string, string> = { written_test: '笔试 / 测评', ai_interview: 'AI 面', first_round: '一面', second_round: '二面', third_round: '三面', hr_round: 'HR 面', other: '其他' };
	return stages[session.stage] ?? session.stage;
}

function next_interview(application:ApplicationRecord):InterviewSession|null{
	return [...(interview_state.value?.sessions??[])].filter((session)=>session.appId===application.id&&session.status==='planned'&&session.scheduledDate>=local_day()).sort((left,right)=>`${left.scheduledDate} ${left.time}`.localeCompare(`${right.scheduledDate} ${right.time}`))[0]??null;
}

function open_next_interview(application:ApplicationRecord):void{
	const session=next_interview(application);
	if(session)open_interview_prep(application,session);
}

function next_interview_label(application:ApplicationRecord):string{
	const session=next_interview(application);
	return session?`${stage_text(session)} · ${session.scheduledDate}`:'';
}

function open_study_bank():void{
	const base=import.meta.env.DEV?'/_vue/interviews':'/interviews';
	window.location.assign(`${base}?tab=bank`);
}
const available_edges = (application: ApplicationRecord): string[] => application.status === 'archived' && application.restoreStatus
	? [application.restoreStatus]
	: state.value?.edges[application.status] ?? [];

const primary_action = (application: ApplicationRecord): string | undefined => {
	const edges = available_edges(application);
	if (application.status === 'archived') return edges[0];
	return edges.find((target) => !['offer', 'rejected', 'withdrawn', 'archived'].includes(target))
		?? edges.find((target) => target === 'offer');
};

const extra_actions = (application: ApplicationRecord): string[] => {
	return available_edges(application).filter((target) => target !== primary_action(application));
};

const progress=computed(()=>{ // 切换岗位时重新读取对应历史。
	const job_id=selected_application.value?.id??'' // 空详情没有关联数据。
	return job_timeline(state.value?.history[job_id]??[],related_interviews.value,job_id) // 与档案共用面试来源。
}) // 页面只展示当前岗位。
const timeline_labels={all:'全部',interviews:'面试',follow:'跟进',stages:'阶段'} as const // 统一入口名称。
const timeline_filter=ref<keyof typeof timeline_labels>('all') // 默认展示完整历史。
const grouped_progress=computed(()=>timeline_groups(progress.value)) // 当前投递独立统计。
const visible_progress=computed(()=>grouped_progress.value[timeline_filter.value]) // 选择分类后保留时间顺序。
watch(()=>selected_application.value?.id,()=>{timeline_filter.value='all'}) // 切换岗位时恢复完整视图。
function history_label(event:ApplicationHistoryEvent){ // 兼容不同版本的事件。
	switch(event.type){ // 未知类型不误显示为创建投递。
		case 'capture':return '创建投递记录' // 首次登记。
		case 'transition':return '阶段更新为'+label(event.to??'') // 正常推进。
		case 'stageCorrection':return '更正到'+label(event.to??'') // 误操作回退。
		case 'schedule':return '安排日期 '+(event.dueAt??'') // 跟进日期。
		case 'note':return event.text||'跟进记录' // 保留完整备注。
		case 'resumeSnapshot':return '保存投递简历' // 可在上方查看材料。
		default:return '更新投递记录' // 兼容未来事件。
	} // 完成文案选择。
} // 统一时间线说明。
function label(status: string): string {
	return state.value?.labels[status] ?? status;
}

function restore_label(status: string): string {
	return status === 'offer' ? '恢复到 Offer' : `恢复到${label(status)}`;
}

function focus_detail_field(id:string):void{ // 将建议动作直接带到对应的档案输入项。
	document.getElementById(id)?.focus();
}

function format_date(value?: string): string {
	if (!value) return '';
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

function safe_url(value?: string): string {
	try {
		const url = new URL(value ?? '');
		return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
	} catch {
		return '';
	}
}

async function refresh(): Promise<void> {
	loading.value = true;
	error_message.value = '';
	try {
		const [application_state, learning_state] = await Promise.all([
			loadApplicationState(request_controller.signal),
			loadInterviewState(request_controller.signal).catch(() => null),
		]);
		state.value = application_state;
		interview_state.value = learning_state;
	} catch (error) {
		if (request_controller.signal.aborted) return;
		error_message.value = error instanceof Error ? error.message : '暂时读不到投递数据';
	} finally {
		if (!request_controller.signal.aborted) loading.value = false;
	}
}

function open_interview_prep(application: ApplicationRecord, session?: InterviewSession): void {
	const base = import.meta.env.DEV ? '/_vue/interviews' : '/interviews';
	const params = new URLSearchParams(session ? { session: session.id } : { appId: application.id });
	window.location.assign(`${base}?${params.toString()}`);
}

async function open_ai_job_prep(application:ApplicationRecord):Promise<void>{ // 生成带来源的岗位准备预览。
	prep_dialog.value?.showModal() // 先展示请求目的和加载状态。
	prep_result.value=null // 切换岗位时清理旧建议。
	prep_selected.value=[] // 不沿用上次勾选状态。
	prep_error.value='' // 清除上次错误。
	prep_busy.value=true // 锁定重复点击。
	try{prep_result.value=await generateJobPrep(application.id,prep_controller.signal)}catch(error){if(!prep_controller.signal.aborted)prep_error.value=error instanceof Error?error.message:'暂时无法生成准备建议'}finally{prep_busy.value=false} // 失败时保留详情与重试入口。
} // 完成预览加载。

async function save_prep_tasks():Promise<void>{ // 仅将明确勾选的计划写入今天待办。
	if(!prep_result.value||!prep_selected.value.length||prep_saving.value)return // 空选择不产生事件。
	prep_error.value='' // 重试前清除上次保存错误。
	prep_saving.value=true // 防止连续点击创建重复事件。
	try{const selected=prep_selected.value.map((index)=>prep_result.value?.plan[index]).filter((item):item is NonNullable<typeof item>=>Boolean(item));prep_save_request_id.value ||= crypto.randomUUID();const result=await saveJobPrepTasks(selected_application.value?.id??'',prep_save_request_id.value,selected.map((item)=>({title:item.title,minutes:item.minutes,sources:item.sourceIds.map((id)=>prep_result.value?.sources.find((source)=>source.id===id)?.label??id)})),prep_controller.signal);prep_save_request_id.value='';prep_dialog.value?.close();feedback.value=`已加入今天待办 ${result.saved} 项`}catch(error){prep_error.value=error instanceof Error?error.message:'保存准备任务失败'}finally{prep_saving.value=false} // 服务端批量原子写入，失败重试沿用请求编号。
} // 完成用户确认保存。

async function save_event(event: Parameters<typeof saveApplicationEvent>[0], success_message: string): Promise<boolean> {
	feedback.value = '';
	undo_application.value = null;
	try {
		state.value = await saveApplicationEvent(event, request_controller.signal);
		feedback.value = success_message;
		if (selected_application.value) {
			selected_application.value = state.value.apps.find((application) => application.id === selected_application.value?.id) ?? null;
		}
		return true;
	} catch (error) {
		feedback.value = error instanceof Error ? error.message : '保存失败，请重试';
		return false;
	}
}

async function change_stage(
	application: ApplicationRecord,
	event: Extract<Parameters<typeof saveApplicationEvent>[0], { to: string }>,
	message: string,
): Promise<void> {
	if (moving_id.value || detail_busy.value) return;
	moving_id.value = application.id;
	const find_card = () => board.value?.querySelector<HTMLElement>(`[data-app-id="${CSS.escape(application.id)}"]`);
	const source = find_card();
	const from_actions = Boolean(actions_dialog.value?.open);
	const restore_focus = from_actions || source?.contains(document.activeElement);
	const start = source?.getBoundingClientRect();
	try {
		if (!(await save_event(event, message))) return;
		if (from_actions) actions_dialog.value?.close();
		selected_stages.value[application.id + '-detail-correction'] = '';
		if (application.status === event.to) return;
		// Keep the changed card visible when the board is filtered.
		if (stage_filter.value) stage_filter.value = event.to;
		stage_query.value[event.to]='' // 避免移动后的记录被旧搜索隐藏。
		const target_index = stage_applications.value.get(event.to)?.findIndex(item => item.id === application.id) ?? -1;
		if (target_index >= preview_limit) expanded_stages.value.add(event.to);
		const updated = state.value?.apps.find(item => item.id === application.id);
		if (event.type === 'transition' && updated?.undoStage === application.status) undo_application.value = updated;
		await nextTick();
		const card = find_card();
		if (!card || detail_dialog.value?.open) return;
		card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
		if (restore_focus && document.activeElement === document.body) card.focus({ preventScroll: true });
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const end = card.getBoundingClientRect();
		// Bound the travel distance when the destination was outside the viewport.
		const offset_x = start ? Math.max(-96, Math.min(96, start.left - end.left)) : 0;
		const offset_y = start ? Math.max(-48, Math.min(48, start.top - end.top)) : 0;
		card.animate([
			{ translate: `${offset_x}px ${offset_y}px`, opacity: 0.55 },
			{ translate: '0 0', opacity: 1 },
		], { duration: 240, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' });
		card.animate([
			{ outline: '2px solid var(--stage-accent)', outlineOffset: '-2px' },
			{ outline: '2px solid transparent', outlineOffset: '-2px' },
		], { duration: 650, easing: 'ease-out' });
	} finally {
		moving_id.value = '';
	}
}

async function move_application(application: ApplicationRecord, target: string): Promise<void> {
	await change_stage(application, { type: 'transition', appId: application.id, to: target }, `已更新为「${label(target)}」`);
}

async function correct_stage(application: ApplicationRecord, target: string, undo = false): Promise<void> {
	await change_stage(application, { type: 'stageCorrection', appId: application.id, to: target, stageVersion: application.stageVersion ?? 0, undo }, undo ? `已撤销，回到「${label(target)}」` : `已更正为「${label(target)}」`);
}

async function open_actions(application: ApplicationRecord): Promise<void> {
	actions_application.value = application;
	correction_target.value = '';
	feedback.value = '';
	await nextTick();
	actions_dialog.value?.showModal();
}

async function open_contact_form(): Promise<void> {
	batch_raw.value='' // 新登记清除上一批原文。
	batch_message.value='' // 清空上一轮结果。
	batch_blocked.value=false // 解除旧请求的保护状态。
	clear_screenshots() // 释放上次截图预览和识别结果。
	image_message.value='' // 清除截图状态。
	undo_application.value=null // 取消旧记录的撤销提示。
	feedback.value = '';
	await nextTick();
	batch_dialog.value?.showModal();
}

function image_data_url(file:File):Promise<string>{ // 浏览器本地读取截图。
	return new Promise((resolve,reject)=>{ // 不写临时图片文件。
		const reader=new FileReader() // 使用当前浏览器的文件读取能力。
		reader.onload=()=>typeof reader.result==='string'?resolve(reader.result):reject(new Error('截图读取失败')) // 只接受图片数据 URL。
		reader.onerror=()=>reject(new Error('截图读取失败')) // 清楚报告读取失败。
		reader.readAsDataURL(file) // 转成多模态接口需要的格式。
	}) // 完成异步读取。
} // 原图片只有点识别后才会传输。

function add_screenshots(files:File[]):void{ // 先生成本地预览，不发送图片。
	if(image_busy.value||contact_busy.value)return // 避免修改正在识别或保存的批次。
	if(screenshot_candidates.value.length+screenshot_files.value.length+files.length>20){image_message.value='一次最多核对 20 张截图，请分批添加。';return} // 限制单批数量。
	for(const file of files){ // 校验并排队每张图片。
		if(!file.type.startsWith('image/')){image_message.value='只支持图片文件。';continue} // 拒绝其他附件。
		if(file.size>8*1024*1024){image_message.value='截图不能超过 8 MB：'+file.name;continue} // 与服务端限制一致。
		if(!screenshot_urls.value.has(file))screenshot_urls.value.set(file,URL.createObjectURL(file)) // 建立本机预览。
		screenshot_files.value.push(file) // 等待用户确认识别。
	} // 完成暂存。
	if(screenshot_files.value.length)image_message.value='已添加 '+screenshot_files.value.length+' 张截图。确认后才会发送给模型识别。' // 明确告知发送时机。
} // 图片本地暂存。

async function recognize_screenshot(candidate:ContactCandidate,file:File,index:number):Promise<void>{ // 识别单张并保留失败原图。
	if(!file.type.startsWith('image/'))throw new Error('所选文件不是图片') // 防御性校验。
	if(file.size>8*1024*1024)throw new Error('截图不能超过 8 MB') // 与服务端限制一致。
	image_message.value='正在识别第 '+(index+1)+' 张截图' // 展示排队进度。
	const image=await image_data_url(file) // 用户确认后才读取图片数据。
	const controller=new AbortController() // 单张请求可单独超时。
	const abort_request=()=>controller.abort() // 页面离开时取消网络请求。
	request_controller.signal.addEventListener('abort',abort_request,{once:true}) // 绑定页面生命周期。
	const timeout=window.setTimeout(()=>controller.abort(),45000) // 防止模型请求无限等待。
	try{ // 请求模型并核对响应。
		const response=await fetch('/api/jd/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({image}),signal:controller.signal}) // 使用已配置的模型。
		const result=await response.json().catch(()=>null) as {error?:string;company?:string;title?:string;city?:string;salary?:string;jd?:string}|null // 读取识别结果。
		if(!response.ok||!result)throw new Error(result?.error??'截图识别失败') // 缺配置时保留清楚错误。
		candidate.fields={company:result.company??'',title:result.title??'',city:result.city??'',salary:result.salary??'',url:''} // 不猜链接或缺失字段。
		candidate.jd=result.jd??'' // 单独保存提取到的 JD。
		candidate.original='截图识别：'+file.name+'\n公司：'+candidate.fields.company+'\n岗位：'+candidate.fields.title // 在档案注明识别来源。
		candidate.error=undefined // 成功后解除失败状态。
	}catch(error){ // 区分超时、离页取消和服务错误。
		if(controller.signal.aborted&& !request_controller.signal.aborted)throw new Error('识别等待超过 45 秒，请重试') // 为用户提供可操作说明。
		throw error // 保留原始错误信息。
	}finally{ // 释放监听器和超时器。
		window.clearTimeout(timeout) // 不留下后台定时器。
		request_controller.signal.removeEventListener('abort',abort_request) // 不累计取消监听。
	} // 单张识别完成。
} // 识别与登记相互独立。

async function import_screenshots():Promise<void>{ // 用户确认后按顺序识别所选截图。
	if(image_busy.value||contact_busy.value||!screenshot_files.value.length)return // 避免重复并发或空请求。
	image_busy.value=true // 锁住重复触发。
	image_message.value='' // 清理旧状态。
	let success=0 // 统计成功数量。
	let failed=0 // 统计失败数量。
	const files=screenshot_files.value.splice(0) // 固定用户本次确认的图片范围。
	for(const file of files){ // 逐张识别。
		const index=screenshot_candidates.value.length // 建立稳定序号。
		const candidate:ContactCandidate={line:-(index+1),fields:{company:'',title:'',city:'',salary:'',url:''},original:'截图文件：'+file.name,jd:'',image:file,preview:screenshot_urls.value.get(file)} // 保留图片以便核对与重试。
		try{await recognize_screenshot(candidate,file,index);success++}catch(error){candidate.error=error instanceof Error?error.message:'截图识别失败';failed++} // 单张失败不打断其他图片。
		screenshot_candidates.value.push(candidate) // 失败项也能移除或重试。
	} // 完成这一批截图。
	image_message.value='已识别 '+success+' 张，未识别 '+failed+' 张。请核对结果后再登记。' // 报告部分成功。
	image_busy.value=false // 允许核对和提交。
} // 图片识别不会自动保存岗位。

async function retry_screenshot(candidate:ContactCandidate):Promise<void>{ // 失败截图保留原文件并可单独重试。
	if(!candidate.image||image_busy.value||contact_busy.value)return // 只重试有原图的截图。
	image_busy.value=true // 阻止重复点击。
	try{await recognize_screenshot(candidate,candidate.image,screenshot_candidates.value.indexOf(candidate));image_message.value='截图识别完成，请核对字段。'}catch(error){candidate.error=error instanceof Error?error.message:'截图识别失败'}finally{image_busy.value=false} // 失败仍可继续重试。
} // 保留原图直到移除或关闭。

function handle_image_files(event:Event):void{ // 文件选择入口。
	const input=event.currentTarget as HTMLInputElement // 读取当前文件选择。
	add_screenshots(Array.from(input.files??[])) // 文件先进入本地预览队列。
	input.value='' // 同一张截图可重新选择。
} // 等待用户核对。

function handle_image_paste(event:ClipboardEvent):void{ // 识别粘贴板中的截图。
	const files=Array.from(event.clipboardData?.items??[]).filter(item=>item.kind==='file'&&item.type.startsWith('image/')).map(item=>item.getAsFile()).filter((file):file is File=>Boolean(file)) // 纯文本粘贴照常处理。
	if(!files.length)return // 不拦截普通文字。
	event.preventDefault() // 图片转到识别队列。
	add_screenshots(files) // 一次粘贴多张也先预览。
} // 完成粘贴入口。

function remove_screenshot(index:number):void{ // 清除错误或重复的截图。
	const [removed]=screenshot_candidates.value.splice(index,1) // 仅移除当前预览。
	if(removed?.image){const url=screenshot_urls.value.get(removed.image);if(url)URL.revokeObjectURL(url);screenshot_urls.value.delete(removed.image)} // 释放图片预览。
	for(const [position,item] of screenshot_candidates.value.entries())item.line=-(position+1) // 更新字段绑定位置。
} // 不写入历史。

function remove_pending_screenshot(index:number):void{ // 移除尚未发送的本地截图。
	const [removed]=screenshot_files.value.splice(index,1) // 从待识别队列移除。
	if(removed){const url=screenshot_urls.value.get(removed);if(url)URL.revokeObjectURL(url);screenshot_urls.value.delete(removed)} // 释放浏览器预览资源。
} // 不请求模型。

function clear_screenshots():void{ // 清除截图和预览资源。
	for(const url of screenshot_urls.value.values())URL.revokeObjectURL(url) // 释放所有本地预览。
	screenshot_urls.value.clear() // 丢弃 URL 索引。
	screenshot_files.value=[] // 清空待识别文件。
	screenshot_candidates.value=[] // 清空识别结果。
} // 不影响已保存的岗位。

function clear_batch():void{ // 清空当前智能录入草稿。
	batch_raw.value='' // 清除文字内容。
	clear_screenshots() // 释放原图和本地预览。
	batch_message.value='' // 清除保存反馈。
	image_message.value='' // 清除截图状态。
} // 已保存的数据不受影响。

async function change_deleted(
	application: Pick<ApplicationRecord, 'id' | 'company' | 'title' | 'status' | 'stageVersion'>,
	restore: boolean,
): Promise<void> {
	if (moving_id.value || detail_busy.value) return;
	if (!restore && !window.confirm(`删除「${application.company}」的「${application.title}」？可从最近删除恢复。`)) return;
	moving_id.value = application.id;
	try {
		const saved = await save_event(
			{ type: restore ? 'applicationRestore' : 'applicationDelete', appId: application.id, stageVersion: application.stageVersion ?? 0 },
			restore ? `已恢复到「${label(application.status)}」` : '投递已删除',
		);
		if (!saved) return;
		undo_deleted_id.value = restore ? '' : application.id; // 立即撤销只对应本次删除。
		if (!restore) {
			actions_dialog.value?.close();
			if (stage_filter.value && !ordered_stages.value.includes(stage_filter.value)) stage_filter.value = '';
			await nextTick();
			document.getElementById('board-recently-deleted')?.focus();
			return;
		}
		show_deleted.value = false;
		if (stage_filter.value) stage_filter.value = application.status;
		expanded_stages.value.add(application.status);
		await nextTick();
		const card = board.value?.querySelector<HTMLElement>(`[data-app-id="${CSS.escape(application.id)}"]`);
		card?.focus({ preventScroll: true });
		card?.scrollIntoView({ block: 'nearest' });
	} finally {
		moving_id.value = '';
	}
}

async function open_details(application: ApplicationRecord): Promise<void> {
	selected_application.value = application;
	due_date.value = application.due ?? '';
	note_text.value = '';
	await nextTick();
	detail_dialog.value?.showModal();
}

function close_details(): void {
	detail_dialog.value?.close();
	selected_application.value = null;
}

async function save_schedule(): Promise<void> {
	if (!selected_application.value || !due_date.value) return;
	detail_busy.value = true;
	await save_event({ type: 'schedule', appId: selected_application.value.id, data: { at: due_date.value } }, '后续日期已保存');
	detail_busy.value = false;
}

async function save_note(): Promise<void> {
	if (!selected_application.value || !note_text.value.trim()) return;
	detail_busy.value = true;
	const text = note_text.value.trim();
	await save_event({ type: 'note', appId: selected_application.value.id, data: { text } }, '跟进记录已保存');
	note_text.value = '';
	detail_busy.value = false;
}

async function download_snapshot(snapshot_id: string, title: string): Promise<void> {
	if (!selected_application.value) return;
	exporting_snapshot.value = snapshot_id;
	feedback.value = '';
	try {
		const response = await fetch('/api/resume/export', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ appId: selected_application.value.id, snapshotId: snapshot_id, format: 'pdf' }),
			signal: request_controller.signal,
		});
		if (!response.ok) {
			const payload = await response.json().catch(() => null) as { error?: string } | null;
			throw new Error(payload?.error ?? `导出失败（HTTP ${response.status}）`);
		}
		const object_url = URL.createObjectURL(await response.blob());
		const link = document.createElement('a');
		link.href = object_url;
		link.download = `${title || '投递简历'}.pdf`;
		link.click();
		window.setTimeout(() => URL.revokeObjectURL(object_url), 1000);
	} catch (error) {
		feedback.value = error instanceof Error ? error.message : '简历导出失败，请重试';
	} finally {
		exporting_snapshot.value = '';
	}
}

watch(selected_application, async (application,_previous,on_cleanup) => {
	original_state.value={original:'',jd:'',jd_source:'',message:''} // 切换岗位时清除旧材料。
	if (!application) return; // 关闭详情时停止读取。
	await nextTick(); // 等待详情状态完成。
	due_date.value = application.due ?? ''; // 预填当前提醒日期。
	const controller=new AbortController() // 当前岗位使用独立请求。
	on_cleanup(()=>controller.abort()) // 关闭或切换岗位时释放请求。
	try{ // 加载原始岗位资料。
		original_state.value.message='正在读取资料…' // 标明异步状态。
		const response=await fetch('/api/applications/original?appId='+encodeURIComponent(application.id),{signal:controller.signal}) // 只读本地接口。
		if(!response.ok)throw new Error('岗位资料读取失败') // 不把错误伪装为空资料。
		const data=await response.json() as {original?:string;jd?:string;jd_source?:string} // 接收可选的岗位原文及来源。
		if(selected_application.value?.id===application.id)original_state.value={original:data.original??'',jd:data.jd??'',jd_source:data.jd_source??'',message:''} // 防止切换岗位时串数据。
	}catch(error){if(!controller.signal.aborted)original_state.value={original:'',jd:'',jd_source:'',message:error instanceof Error?error.message:'岗位资料读取失败'}} // 允许用户重开详情重试。
});

onMounted(() => {
	window.addEventListener('scroll', update_active_stage, { passive: true });
	void refresh();
});
onUnmounted(() => {
	window.removeEventListener('scroll', update_active_stage);
	request_controller.abort();
	prep_controller.abort(); // 页面离开时取消岗位准备模型请求。
	for(const url of screenshot_urls.value.values())URL.revokeObjectURL(url); // 页面离开时释放图片预览。
});
</script>

<template>
	<div v-if="loading" class="skeleton" role="status" aria-label="正在读取投递数据"><i></i><i></i><i></i></div>
	<section v-else-if="error_message" class="empty load-error" role="alert">
		<b class="load-error-title">读不到投递数据</b>
		<span class="load-error-detail">{{ error_message }}</span>
		<button class="btn primary" type="button" @click="refresh">重试</button>
	</section>
	<template v-else-if="state">
		<div class="board-filter board-navigation">
			<button class="btn primary" type="button" @click="open_contact_form">智能录入岗位</button>
			<div class="board-mode-switch" role="group" aria-label="按招聘行动筛选">
				<button type="button" :aria-pressed="board_mode==='active'" :class="{'is-active':board_mode==='active'}" @click="board_mode='active';stage_filter='';expanded_stages.clear()">进行中 <span>{{ board_mode_counts.active }}</span></button>
				<button type="button" :aria-pressed="board_mode==='attention'" :class="{'is-active':board_mode==='attention'}" @click="board_mode='attention';stage_filter='';expanded_stages.clear()">需要行动 <span>{{ board_mode_counts.attention }}</span></button>
				<button type="button" :aria-pressed="board_mode==='history'" :class="{'is-active':board_mode==='history'}" @click="board_mode='history';stage_filter='';expanded_stages.clear()">结果与历史 <span>{{ board_mode_counts.history }}</span></button>
			</div>
			<label for="board-stage-filter">阶段</label>
			<select id="board-stage-filter" v-model="stage_filter" class="select-inline" :disabled="Boolean(moving_id)">
				<option value="">当前筛选全部</option>
				<option v-for="status in available_stages" :key="status" :value="status">{{ label(status) }}</option>
			</select>
			<button id="board-recently-deleted" class="btn ghost" type="button" :aria-expanded="show_deleted" aria-controls="board-deleted-list" @click="show_deleted = !show_deleted">最近删除（{{ recently_deleted.length }}）</button>
			<nav v-if="!stage_filter&&board_mode==='active'" class="board-jump" aria-label="定位招聘阶段">
				<button v-for="status in ordered_stages" :key="status" type="button" class="board-jump-item" :aria-current="active_stage === status ? 'location' : undefined" @click="locate_stage(status)">
					{{ label(status) }} <span>{{ stage_applications.get(status)?.length ?? 0 }}</span>
				</button>
			</nav>
		</div>
		<dialog ref="batch_dialog" class="stage-detail-dialog contact-capture-dialog" aria-labelledby="batch-title" @cancel="(contact_busy||image_busy) && $event.preventDefault()">
			<form class="contact-capture-form" @submit.prevent="save_batch">
				<div class="detail-head"><div><h2 id="batch-title">智能录入岗位</h2><p>粘贴文本或添加截图，核对后一次登记多条岗位。</p></div><button type="button" class="icon-btn" :disabled="contact_busy||image_busy" aria-label="关闭智能录入" @click="batch_dialog?.close()">×</button></div>
				<label>岗位信息<textarea autofocus rows="7" v-model="batch_raw" :disabled="contact_busy||image_busy" @paste="handle_image_paste" @input="batch_message=''" placeholder="粘贴 BOSS 分享内容、岗位信息或表格数据；多条岗位可空行分隔"></textarea></label>
				<div class="toolbar"><label for="job-screenshot-input" class="btn" :aria-disabled="contact_busy||image_busy">添加岗位截图</label><input id="job-screenshot-input" type="file" accept="image/*" multiple :disabled="contact_busy||image_busy" style="display:none" @change="handle_image_files"><small>也可在上方按 Ctrl+V 粘贴截图。</small></div>
				<small>图片只在点击“识别截图”后发送给设置中的模型。每张不超过 8 MB，每批最多 20 张。没有配置看图模型时，可继续粘贴文字。</small>
				<div v-if="screenshot_files.length" class="screenshot-preview-list" aria-label="待识别截图">
					<div v-for="(file,index) in screenshot_files" :key="file.name+'-'+file.lastModified+'-'+index" class="screenshot-preview"><img :src="screenshot_urls.get(file)" :alt="file.name"><span>{{ file.name }}</span><button class="btn ghost" type="button" :disabled="image_busy" @click="remove_pending_screenshot(index)">移除</button></div>
					<button class="btn primary" type="button" :disabled="image_busy||contact_busy" @click="import_screenshots">识别截图（{{ screenshot_files.length }}）</button>
				</div>
				<p v-if="image_message" role="status">{{ image_message }}</p>
				<label style="display:flex;align-items:center;gap:8px"><input v-model="keep_original" type="checkbox" style="width:auto" :disabled="contact_busy">将岗位原文和截图识别到的 JD 保存到本机档案（若含私人聊天内容，请先删掉）</label>
				<p v-if="batch_review.error" role="alert">{{ batch_review.error }}</p>
				<p v-else>识别 {{ batch_review.rows.length }} 条 · 可新增 {{ batch_ready.length }} 条 · 跳过 {{ batch_review.rows.length-batch_ready.length }} 条</p>
				<div v-if="batch_review.rows.length" style="max-height:30vh;overflow:auto" tabindex="0" aria-label="逐行核对">
					<div v-for="(row,index) in batch_review.rows" :key="row.line+'-'+index" style="padding:8px 0;border-bottom:1px solid var(--rule);overflow-wrap:anywhere">
						<b>第 {{ index+1 }} 条　{{ row.fields.company }}　{{ row.fields.title }}</b>
						<img v-if="row.line<0&&screenshot_candidates[-row.line-1]?.preview" class="screenshot-result-preview" :src="screenshot_candidates[-row.line-1].preview" :alt="screenshot_candidates[-row.line-1].image?.name||'岗位截图预览'">
						<div>{{ [row.fields.city,row.fields.salary,row.fields.url].filter(Boolean).join(' · ') }}</div>
						<div v-if="row.line<0" class="contact-capture-grid"><label>公司<input v-model="screenshot_candidates[-row.line-1].fields.company" maxlength="200" :disabled="contact_busy"></label><label>岗位<input v-model="screenshot_candidates[-row.line-1].fields.title" maxlength="200" :disabled="contact_busy"></label><label>城市<input v-model="screenshot_candidates[-row.line-1].fields.city" maxlength="100" :disabled="contact_busy"></label><label>薪资<input v-model="screenshot_candidates[-row.line-1].fields.salary" maxlength="100" :disabled="contact_busy"></label></div>
						<details><summary>核对原文和职位描述</summary><p style="white-space:pre-wrap">{{ row.original }}</p><p v-if="row.jd" style="white-space:pre-wrap">识别到的 JD：{{ row.jd }}</p></details>
						<small>{{ row.reason || '可新增' }}</small>
						<button v-if="row.line<0" class="btn ghost" type="button" :disabled="contact_busy" @click="remove_screenshot(-row.line-1)">移除这张截图</button>
						<button v-if="row.line<0&&screenshot_candidates[-row.line-1]?.error" class="btn" type="button" :disabled="contact_busy||image_busy" @click="retry_screenshot(screenshot_candidates[-row.line-1])">重试识别</button>
					</div>
				</div>
				<p role="status">{{ batch_message }}</p>
				<div class="toolbar"><button type="button" class="btn" :disabled="contact_busy||image_busy" @click="clear_batch">清空</button><button class="btn primary" type="submit" :disabled="contact_busy||image_busy||(!batch_blocked&&!batch_ready.length)">{{ batch_blocked?'刷新台账核对':'确认登记（'+batch_ready.length+'）' }}</button></div>
			</form>
		</dialog>
		<div v-if="feedback" class="board-feedback">
			<span role="status">{{ feedback }}</span>
			<button v-if="undo_application?.undoStage" class="btn ghost" type="button" :disabled="Boolean(moving_id)" @click="correct_stage(undo_application, undo_application.undoStage, true)">撤销</button>
			<button v-for="item in recently_deleted.filter(entry => entry.id === undo_deleted_id)" :key="item.id" class="btn ghost" type="button" :disabled="Boolean(moving_id)" @click="change_deleted(item, true)">撤销删除</button>
		</div>
		<section v-show="show_deleted" id="board-deleted-list" class="section" aria-labelledby="board-deleted-title">
			<h2 id="board-deleted-title" class="section-head">最近删除</h2>
			<p v-if="!recently_deleted.length">暂无删除记录</p>
			<ul v-else>
				<li v-for="item in recently_deleted" :key="item.id" class="row">
					<span class="who"><b>{{ item.company }}</b><span>{{ item.title }} · {{ label(item.status) }}</span></span>
					<button class="btn" type="button" :aria-label="`恢复${item.company}的投递`" :disabled="Boolean(moving_id)" @click="change_deleted(item, true)">恢复</button>
				</li>
			</ul>
		</section>
		<div ref="board" class="board board-stacked">
			<section v-for="status in visible_stages" :id="`board-stage-${status}`" :key="status" class="col" :data-status="status" :aria-labelledby="`board-stage-label-${status}`" tabindex="-1">
				<header class="col-head">
					<h2 :id="`board-stage-label-${status}`">{{ label(status) }}</h2>
					<span class="count">{{ stage_applications.get(status)?.length ?? 0 }}</span>
					<button v-if="!compact_list(status) && !stage_filter && (!(stage_applications.get(status)?.length) || (stage_applications.get(status)?.length ?? 0) > preview_limit)" class="btn ghost board-expand" type="button" :aria-expanded="show_all(status)" :aria-controls="`board-stage-body-${status}`" @click="show_all(status) ? expanded_stages.delete(status) : expanded_stages.add(status)">
						{{ show_all(status) ? '收起' : stage_applications.get(status)?.length ? `展开全部 ${stage_applications.get(status)?.length} 条` : '展开' }}
					</button>
				</header>
				<div v-if="stage_applications.get(status)?.length || show_all(status)" :id="`board-stage-body-${status}`" class="col-body" :class="{ 'board-compact-list': compact_list(status) }">
					<template v-if="compact_list(status)">
						<div class="board-table-tools"><Input v-model="stage_query[status]" type="search" class="board-list-search" :aria-label="`搜索${label(status)}`" :placeholder="`搜索${label(status)}的公司、岗位或城市`" /><span>{{ filtered_applications(status).length }} 条</span></div>
						<Table class="board-table-scroll">
							<TableHeader><TableRow><TableHead>公司 / 岗位</TableHead><TableHead>城市</TableHead><TableHead>薪资</TableHead><TableHead :aria-sort="status === 'applied' ? 'descending' : undefined">{{ status === 'applied' ? '投递日期 ↓' : '最近更新' }}</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
							<TableBody>
								<TableRow v-for="application in filtered_applications(status)" :key="application.id" tabindex="-1" :data-app-id="application.id">
									<TableCell><button class="board-table-company" type="button" @click="open_details(application)">{{ application.company }}</button><span class="board-table-title">{{ application.title }}</span><span class="board-table-mobile-meta">{{ [application.city, application.salary].filter(Boolean).join(' · ') }}</span></TableCell>
									<TableCell>{{ application.city || '—' }}</TableCell><TableCell>{{ application.salary || '—' }}</TableCell><TableCell>{{ format_date(status === 'applied' ? application.appliedAt : application.lastEventAt) || '—' }}</TableCell>
									<TableCell><button class="btn ghost board-table-action" type="button" :aria-label="`${application.company}的更多操作`" @click="open_actions(application)">更多</button></TableCell>
								</TableRow>
							</TableBody>
						</Table>
						<p v-if="!filtered_applications(status).length" class="empty board-list-empty">{{ stage_applications.get(status)?.length ? '没有找到匹配记录' : '该阶段暂无记录' }}</p>
					</template>
					<template v-else>
					<div v-if="!stage_applications.get(status)?.length" class="empty">该阶段暂无记录</div>
					<template v-for="application in stage_applications.get(status)?.slice(0, show_all(status) ? undefined : preview_limit)" :key="application.id">
					<article class="card" :data-app-id="application.id" tabindex="0" @click="open_details(application)" @keydown.enter.self.prevent="open_details(application)" @keydown.space.self.prevent="open_details(application)">
						<div class="top"><span class="avatar" aria-hidden="true">{{ application.company.slice(0, 1) }}</span><h3>{{ application.company }}</h3><span v-if="safe_url(application.url)" class="link-dot" title="有链接">链</span></div>
						<div class="sub">{{ application.title }}</div>
						<div class="meta">
							<span v-if="application.city" class="pill">{{ application.city }}</span>
							<span v-if="application.salary" class="pill ok">{{ application.salary }}</span>
							<span v-if="application.appliedAt" class="card-updated">{{ application.status==='applied'?'投递':'更新' }} {{ format_date(application.status==='applied'?application.appliedAt:application.lastEventAt) }}</span>
						</div>
						<button v-if="next_interview(application)" class="card-next-step" type="button" @click.stop="open_next_interview(application)"><span>下一场</span><b>{{ next_interview_label(application) }}</b></button>
						<div class="card-stage-actions" @click.stop>
							<button v-for="target in [primary_action(application)].filter((stage): stage is string => Boolean(stage))" :key="target" class="btn" type="button" :disabled="Boolean(moving_id)" @click="move_application(application, target)">{{ application.status === 'archived' ? restore_label(target) : `推进到${label(target)}` }}</button>
							<button class="btn ghost" type="button" aria-haspopup="dialog" :aria-label="`${application.company}的更多操作`" :disabled="Boolean(moving_id)" @click="open_actions(application)">更多操作</button>
						</div>
					</article>
					</template>
					</template>
				</div>
			</section>
		</div>
		<section v-if="board_mode==='attention'&&!board_mode_counts.attention" class="board-clear-state" role="status"><span class="board-clear-icon" aria-hidden="true">✓</span><div><h2>当前没有待处理的岗位</h2><p>有新的截止日期、久未跟进岗位或逾期面试安排时，会自动出现在这里。</p></div><button class="btn" type="button" @click="board_mode='active';stage_filter='';expanded_stages.clear()">查看进行中的岗位</button></section>
		<section v-else-if="board_mode==='history'&&!board_mode_counts.history" class="board-clear-state" role="status"><span class="board-clear-icon" aria-hidden="true">↺</span><div><h2>暂时没有历史记录</h2><p>Offer、已挂、放弃和归档的岗位会集中保存在这里。</p></div><button class="btn" type="button" @click="board_mode='active';stage_filter='';expanded_stages.clear()">返回进行中</button></section>
		<dialog ref="actions_dialog" class="stage-detail-dialog" aria-labelledby="stage-actions-title" @cancel="moving_id && $event.preventDefault()" @close="actions_application = null">
			<template v-if="actions_application">
				<div class="detail-head">
					<div><h2 id="stage-actions-title">更多操作</h2><p>{{ actions_application.company }} · {{ label(actions_application.status) }}</p></div>
					<button class="icon-btn" type="button" aria-label="关闭更多操作" autofocus :disabled="Boolean(moving_id)" @click="actions_dialog?.close()">×</button>
				</div>
				<div class="stage-action-list">
					<button v-for="target in [primary_action(actions_application)].filter((stage): stage is string => Boolean(stage))" :key="`primary-${target}`" class="btn" type="button" :disabled="Boolean(moving_id)" @click="move_application(actions_application, target)">{{ actions_application.status === 'archived' ? restore_label(target) : `推进到${label(target)}` }}</button>
					<button v-if="actions_application.undoStage" class="btn" type="button" :disabled="Boolean(moving_id)" @click="correct_stage(actions_application, actions_application.undoStage, true)">撤销到{{ label(actions_application.undoStage) }}</button>
					<button v-for="target in extra_actions(actions_application)" :key="target" class="btn" type="button" :disabled="Boolean(moving_id)" @click="move_application(actions_application, target)">{{ target === 'archived' ? '归档' : `移动到${label(target)}` }}</button>
				</div>
				<form v-if="actions_application.correctionStages?.length" class="detail-form stage-correction-form" @submit.prevent="correction_target && correct_stage(actions_application, correction_target)">
					<label for="card-stage-correction">更正招聘阶段</label>
					<div>
						<select id="card-stage-correction" v-model="correction_target" class="select-inline" :disabled="Boolean(moving_id)">
							<option value="">选择目标阶段</option>
							<option v-for="target in actions_application.correctionStages" :key="target" :value="target">{{ label(target) }}</option>
						</select>
						<button class="btn primary" type="submit" :disabled="!correction_target || Boolean(moving_id)">保存更正</button>
					</div>
				</form>
				<p v-if="feedback" class="health" role="status">{{ feedback }}</p>
				<div class="application-delete-action">
					<button class="btn" type="button" :disabled="Boolean(moving_id)" @click="change_deleted(actions_application, false)">删除这条投递</button>
				</div>
			</template>
		</dialog>
		<dialog ref="detail_dialog" class="stage-detail-dialog" @click.self="close_details" @close="selected_application = null">
			<template v-if="selected_application">
				<div class="detail-head"><div><p class="eyebrow">{{ label(selected_application.status) }}</p><h2>{{ selected_application.company }}</h2><p>{{ selected_application.title }}</p></div><button class="icon-btn" type="button" aria-label="关闭详情" @click="close_details">×</button></div>
				<div class="detail-grid"><div><span>城市</span><b>{{ selected_application.city || '未填写' }}</b></div><div><span>薪资</span><b>{{ selected_application.salary || '未填写' }}</b></div><div><span>投递时间</span><b>{{ selected_application.appliedAt ? new Date(selected_application.appliedAt).toLocaleString('zh-CN') : '尚未投递' }}</b></div></div>
				<section class="job-brief" aria-label="岗位档案">
					<div class="job-brief-heading"><div><h3>岗位档案</h3><p>这条岗位接下来最值得做的一步</p></div><span class="job-stage-chip">{{ label(selected_application.status) }}</span></div>
					<div v-if="next_action" class="job-next-action"><span class="job-next-mark" aria-hidden="true">↗</span><div><b>{{ next_action.label }}</b><small>{{ next_action.detail }}</small></div><button v-if="next_action.kind==='interview'&&brief.next" type="button" class="text-button" @click="open_interview_prep(selected_application,brief.next)">开始</button><button v-else-if="next_action.kind==='interview'&&brief.pending.length" type="button" class="text-button" @click="open_interview_prep(selected_application,brief.pending[0])">处理</button><button v-else-if="next_action.kind==='schedule'" type="button" class="text-button" @click="focus_detail_field('stage-due')">调整</button><button v-else-if="next_action.kind==='note'" type="button" class="text-button" @click="focus_detail_field('stage-note')">记录</button><button v-else type="button" class="text-button" @click="timeline_filter='all'">查看</button></div>
					<p v-if="!interview_state" role="status">面试资料暂时无法加载，请刷新页面重试。</p>
					<template v-else>
						<div v-if="brief.next" class="detail-head">
							<div><small>下一场 · {{ stage_text(brief.next) }}</small><p><b>{{ brief.next.scheduledDate }}　{{ brief.next.time || '时间待定' }}</b> {{ brief.next.format }}</p></div>
							<button type="button" class="btn primary" @click="open_interview_prep(selected_application,brief.next)">准备这场面试</button>
						</div>
						<p v-else-if="selected_application.due">跟进或截止日期　{{ selected_application.due }}</p>
						<p v-else>暂无已排期的面试</p>
						<button v-if="brief.pending.length" type="button" class="btn ghost" @click="open_interview_prep(selected_application,brief.pending[0])">核对已过时间的安排（{{ brief.pending.length }}）</button>
						<details class="job-ai-action"><summary>{{ prep_busy?'正在生成…':'AI 准备建议' }}</summary><p>结合本岗位材料生成可核对的准备计划，确认后才会加入待办。</p><button type="button" class="btn" :disabled="prep_busy" @click="open_ai_job_prep(selected_application)">{{ prep_busy?'正在生成准备建议…':'生成准备建议' }}</button></details>
						<p>已完成 {{ brief.completed.length }} 场面试 · 已存 {{ selected_application.resumeSnapshots?.length ?? 0 }} 份投递简历</p>
						<details v-if="brief.unanswered.length">
							<summary>待补答案（{{ brief.unanswered.length }}）</summary>
							<button v-for="entry in brief.unanswered" :key="entry.session.id+'-'+entry.item.id" class="btn ghost" type="button" style="white-space:normal;text-align:left;overflow-wrap:anywhere" @click="open_interview_prep(selected_application,entry.session)">{{ stage_text(entry.session) }} · {{ entry.item.question }}</button>
						</details>
					</template>
				</section>
				<details :key="selected_application.id" class="stage-history"><summary style="cursor:pointer;padding:10px 0">岗位原文与 JD</summary>
					<p v-if="original_state.message" role="status">{{ original_state.message }}</p>
					<div v-if="original_state.original"><h3>登记时保存的原文</h3><p style="white-space:pre-wrap;overflow-wrap:anywhere">{{ original_state.original }}</p></div>
					<div v-if="original_state.jd"><h3>{{ original_state.jd_source==='capture'?'截图识别的职位描述':'岗位池职位描述' }}</h3><p style="white-space:pre-wrap;overflow-wrap:anywhere">{{ original_state.jd }}</p></div>
					<p v-if="!original_state.message&&!original_state.original&&!original_state.jd">暂无已保存的岗位原文或职位描述</p>
				</details>
				<a v-if="safe_url(selected_application.url)" class="btn" :href="safe_url(selected_application.url)" target="_blank" rel="noopener noreferrer">打开岗位原链接</a>
				<section class="stage-history interview-detail-link"><div class="detail-head"><div><h3>面试准备</h3><p>{{ interview_state === null ? '面试资料暂时读不到，可稍后重试' : related_interviews.length ? `共 ${related_interviews.length} 条面试记录` : '记录这家公司每一轮面试与复盘' }}</p></div><button class="btn primary" type="button" :disabled="interview_state === null" @click="open_interview_prep(selected_application)">安排面试 / 准备八股</button></div><ul v-if="related_interviews.length"><li v-for="session in related_interviews" :key="session.id"><span>{{ stage_text(session) }} · {{ session.scheduledDate || '日期待定' }} · {{ session.questions.length }} 个问题</span><button class="btn" type="button" @click="open_interview_prep(selected_application, session)">打开面经</button></li></ul></section>
						<section v-if="recent_answers.length" class="stage-history job-recent-performance"><h3>最近回答表现</h3><ul><li v-for="entry in recent_answers" :key="entry.session.id+'-'+entry.question.id"><span>{{ entry.question.question }}<small>{{ stage_text(entry.session) }} · {{ entry.question.rating==='missed'?'没答出':entry.question.rating==='partial'?'答得不稳':entry.question.rating==='good'?'答得顺':'已记录回答' }}</small></span><button class="btn" type="button" @click="open_interview_prep(selected_application,entry.session)">查看复盘</button></li></ul></section>
						<section v-if="related_study_cards.length" class="stage-history job-related-study"><div class="detail-head"><div><h3>关联题库</h3><p>来自这家公司的面试记录或题库公司标签</p></div><button class="btn" type="button" @click="open_study_bank">打开题库</button></div><ul><li v-for="card in related_study_cards" :key="card.id"><span>{{ card.question }}<small>{{ card.categories.join(' / ')||card.category }} · {{ card.dueDate<=local_day()?'今日待复习':`下次复习 ${card.dueDate}` }}</small></span></li></ul></section>
				<section v-if="selected_application.undoStage || selected_application.correctionStages?.length" class="detail-block stage-correction"><h3>更正招聘阶段</h3><div class="toolbar"><button v-if="selected_application.undoStage" class="btn" type="button" :disabled="detail_busy" @click="correct_stage(selected_application, selected_application.undoStage, true)">撤销到{{ label(selected_application.undoStage) }}</button><select v-if="selected_application.correctionStages?.length" v-model="selected_stages[selected_application.id + '-detail-correction']" class="select-inline" aria-label="选择更正阶段"><option value="">选择阶段</option><option v-for="target in selected_application.correctionStages" :key="target" :value="target">{{ label(target) }}</option></select><button v-if="selected_stages[selected_application.id + '-detail-correction']" class="btn" type="button" :disabled="detail_busy" @click="correct_stage(selected_application, selected_stages[selected_application.id + '-detail-correction'])">保存更正</button></div></section>
				<section v-if="selected_application.resumeSnapshots?.length" class="stage-history"><h3>投递简历快照</h3><ul><li v-for="snapshot in selected_application.resumeSnapshots" :key="snapshot.id"><span>{{ snapshot.title }} · {{ new Date(snapshot.at).toLocaleDateString('zh-CN') }}</span><button class="btn" type="button" :disabled="exporting_snapshot === snapshot.id" @click="download_snapshot(snapshot.id, snapshot.title)">{{ exporting_snapshot === snapshot.id ? '正在生成 PDF' : '下载 PDF' }}</button></li></ul></section>
				<form class="detail-form" @submit.prevent="save_schedule"><label for="stage-due">下一次面试或截止日期</label><div><input id="stage-due" v-model="due_date" type="date" required><button class="btn primary" type="submit" :disabled="detail_busy">保存日期</button></div></form>
				<form class="detail-form" @submit.prevent="save_note"><label for="stage-note">跟进记录</label><div><input id="stage-note" v-model="note_text" maxlength="2000" placeholder="记录本次沟通或结果" required><button class="btn" type="submit" :disabled="detail_busy">添加记录</button></div></form>
				<section class="stage-history job-progress" aria-label="招聘时间线">
					<h3>招聘时间线</h3>
					<div v-if="progress.length" class="timeline-tabs" role="group" aria-label="筛选招聘时间线">
						<button v-for="(name,kind) in timeline_labels" :key="kind" type="button" :aria-pressed="timeline_filter===kind" @click="timeline_filter=kind">
							{{ name }} <span>{{ grouped_progress[kind].length }}</span>
						</button>
					</div>
					<p v-if="!visible_progress.length" role="status">{{ timeline_filter==='interviews'&&!interview_state?'面试资料暂时无法加载':timeline_filter==='all'?'暂无进展记录':'暂无'+timeline_labels[timeline_filter]+'记录' }}</p>
					<ol v-else>
						<li v-for="entry in visible_progress" :key="entry.key">
							<time>{{ entry.day || (entry.session ? '日期待定' : '日期未知') }} {{ entry.time }}</time>
							<div v-if="entry.session">
								<button class="btn ghost" type="button" @click="open_interview_prep(selected_application,entry.session)">
									{{ stage_text(entry.session) }} · {{ entry.session.status==='completed' ? '查看复盘' : entry.session.status==='cancelled' ? '已取消' : '查看安排' }}
								</button>
								<p v-if="entry.session.result">{{ entry.session.result }}</p>
								<details v-if="entry.session.summary"><summary>复盘摘要</summary><p>{{ entry.session.summary }}</p></details>
							</div>
							<span v-else-if="entry.event">{{ history_label(entry.event) }}</span>
						</li>
					</ol>
				</section>
				<p v-if="feedback" class="health" role="status">{{ feedback }}</p>
			</template>
		</dialog>
		<dialog ref="prep_dialog" class="stage-detail-dialog job-prep-dialog" aria-labelledby="job-prep-title" @cancel="prep_busy&&$event.preventDefault()">
			<div class="detail-head"><div><p class="eyebrow">岗位面试准备</p><h2 id="job-prep-title">{{ prep_result?.job.company??selected_application?.company }} · {{ prep_result?.job.title??selected_application?.title }}</h2></div><button class="icon-btn" type="button" aria-label="关闭岗位准备建议" :disabled="prep_busy||prep_saving" @click="prep_dialog?.close()">×</button></div>
			<p class="health">点击生成后，本岗位 JD、最近投递简历快照（如有）、近期面经和相关题目会发送到你在设置中配置的模型接口。AI 只生成预览，不会自动更改投递、面经或题库。</p>
			<p v-if="prep_busy" role="status">正在结合本机保存的岗位和面试材料生成建议…</p>
			<p v-if="prep_error" class="interview-error" role="alert">{{ prep_error }}</p>
			<template v-if="prep_result">
				<p>阶段：{{ prep_result.job.stage }} · 模型：{{ prep_result.model }}</p>
				<section class="job-prep-section"><h3>准备重点</h3><ul><li v-for="(item,index) in prep_result.focus" :key="`${item.topic}-${index}`"><b>{{ item.topic }}</b><p>{{ item.why }}</p><small>依据：{{ item.sourceIds.map((id)=>prep_result?.sources.find((source)=>source.id===id)?.label??id).join('、') }}</small></li></ul></section>
				<section class="job-prep-section"><h3>建议练习的问题</h3><ul><li v-for="(item,index) in prep_result.questions" :key="`${item.question}-${index}`">{{ item.question }}<small>依据：{{ item.sourceIds.map((id)=>prep_result?.sources.find((source)=>source.id===id)?.label??id)?.join('、') }}</small></li></ul></section>
				<section class="job-prep-section"><h3>准备计划</h3><label v-for="(item,index) in prep_result.plan" :key="`${item.title}-${index}`" class="job-prep-plan"><input v-model="prep_selected" type="checkbox" :disabled="prep_saving" :value="index"><span><b>{{ item.title }}</b><small>{{ item.minutes }} 分钟 · 依据：{{ item.sourceIds.map((id)=>prep_result?.sources.find((source)=>source.id===id)?.label??id).join('、') }}</small></span></label></section>
				<button class="btn primary" type="button" :disabled="prep_saving||!prep_selected.length" @click="save_prep_tasks">{{ prep_saving?'正在保存…':`将所选 ${prep_selected.length} 项加入今天待办` }}</button>
			</template>
			<button v-if="prep_error&&!prep_busy" class="btn" type="button" :disabled="!selected_application" @click="selected_application&&open_ai_job_prep(selected_application)">重试生成</button>
		</dialog>
	</template>
</template>

<style scoped>
.job-brief { padding:14px 0; border-block:1px solid var(--rule); margin-block:14px; } /* 让档案与编辑操作分开。 */
.job-brief-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.job-brief-heading h3{margin:0;}
.job-brief-heading p{margin:4px 0 0;color:var(--ink-3);font-size:var(--t-sm);}
.job-stage-chip{flex:none;padding:4px 9px;border:1px solid var(--rule);border-radius:999px;color:var(--ink-2);font-size:var(--t-sm);}
.board-mode-switch{display:flex;align-items:center;gap:3px;padding:3px;border:1px solid var(--rule);border-radius:9px;background:var(--paper-sunk);}
.board-mode-switch button{min-height:32px;padding:0 10px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--ink-2);font:inherit;font-size:var(--t-sm);cursor:pointer;}
.board-mode-switch button.is-active{border-color:var(--rule);background:var(--paper);color:var(--ink);font-weight:700;box-shadow:0 1px 2px rgba(20,24,21,.08);}
.board-mode-switch button span{margin-left:4px;color:var(--ink-3);font-variant-numeric:tabular-nums;}
.board-clear-state{display:flex;align-items:center;gap:14px;margin:14px 0;padding:18px;border:1px solid var(--rule);border-radius:10px;background:var(--paper-sunk);}
.board-clear-icon{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:50%;background:var(--seal-soft);color:var(--seal);font-weight:800;}
.board-clear-state>div{flex:1;min-width:0;}
.board-clear-state h2{font-size:var(--t-md);}
.board-clear-state p{margin-top:4px;color:var(--ink-3);font-size:var(--t-sm);}
.card-updated{align-self:center;color:var(--ink-3);font-size:10px;}
.card-next-step{display:flex;align-items:center;gap:8px;width:100%;margin-top:8px;padding:7px 9px;border:0;border-left:2px solid var(--signal);background:var(--paper-sunk);color:var(--ink-2);text-align:left;cursor:pointer;}
.card-next-step span{flex:none;color:var(--ink-3);font-size:10px;}
.card-next-step b{overflow:hidden;font-size:var(--t-sm);font-weight:650;text-overflow:ellipsis;white-space:nowrap;}
.job-recent-performance li,.job-related-study li{align-items:center;}
.job-recent-performance li>span,.job-related-study li>span{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere;}
.job-recent-performance small,.job-related-study small{color:var(--ink-3);font-size:var(--t-sm);}
.job-next-action{display:flex;align-items:center;gap:10px;margin:12px 0;padding:11px 12px;border:1px solid color-mix(in srgb,var(--signal) 24%,var(--rule));border-radius:8px;background:color-mix(in srgb,var(--signal) 5%,var(--paper));}
.job-next-mark{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--signal);color:white;font-weight:800;}
.job-next-action>div{display:grid;gap:3px;min-width:0;flex:1;}
.job-next-action b{font-size:var(--t-sm);}
.job-next-action small{color:var(--ink-3);}
.job-ai-action{position:relative;display:inline-block;margin-left:6px;}
.job-ai-action summary{padding:6px 9px;color:var(--ink-2);font-size:var(--t-sm);cursor:pointer;}
.job-ai-action[open]{min-width:260px;padding:9px;border:1px solid var(--rule);border-radius:8px;background:var(--paper);}
.job-ai-action[open] p{font-size:var(--t-sm);}
.screenshot-preview-list { display:flex; flex-wrap:wrap; align-items:flex-start; gap:10px; margin-block:10px; } /* 截图核对前集中预览。 */
.screenshot-preview { display:grid; grid-template-columns:64px minmax(80px,1fr) auto; align-items:center; gap:8px; max-width:360px; padding:8px; border:1px solid var(--rule); border-radius:10px; } /* 让每张图都能单独移除。 */
.screenshot-preview img,.screenshot-result-preview { width:64px; height:64px; object-fit:cover; border-radius:6px; background:var(--surface-2); } /* 统一缩略图尺寸。 */
.screenshot-preview span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } /* 长文件名不撑开弹窗。 */
.screenshot-result-preview { display:block; margin-block:8px; } /* 识别后仍可对照原截图。 */
.job-brief p { margin:6px 0; color:var(--ink-2); } /* 保持次要信息低对比。 */
.job-brief summary { cursor:pointer; padding:6px 0; } /* 可展开待补答案。 */
.job-progress li { display:grid; grid-template-columns:9rem minmax(0,1fr); gap:10px; align-items:start; } /* 日期与内容对齐。 */
.job-progress li > :is(div,span) { overflow-wrap:anywhere; white-space:pre-wrap; } /* 长备注自动折行。 */
.job-progress summary { cursor:pointer; padding-block:6px; } /* 按需展开复盘。 */
.timeline-tabs { display:flex; flex-wrap:wrap; gap:4px; margin:10px 0; } /* 小屏下自然换行。 */
.timeline-tabs button { padding:6px 10px; min-height:36px; border:1px solid transparent; border-radius:6px; color:var(--ink-2); background:transparent; font:inherit; cursor:pointer; } /* 沿用现有色板。 */
.timeline-tabs button[aria-pressed="true"] { color:var(--ink); background:var(--seal-soft); border-color:var(--rule); font-weight:600; } /* 选中状态同时使用字重和边框。 */
.timeline-tabs button:hover { border-color:var(--rule); } /* 鼠标定位反馈。 */
.timeline-tabs span { font-variant-numeric:tabular-nums; font-size:12px; } /* 数量对齐。 */
@media(max-width:520px){ .board-mode-switch{width:100%;justify-content:space-between;} .board-mode-switch button{flex:1;padding-inline:6px;} .job-progress li { grid-template-columns:1fr; gap:4px; } } /* 手机分行显示。 */
.job-brief details button { display:block; max-width:100%; margin-top:6px; } /* 长题干在弹窗内换行。 */
.job-prep-dialog { max-height:min(86vh,900px); overflow:auto; } /* 建议较多时保留弹窗内滚动。 */
.job-prep-section { padding-block:10px; border-top:1px solid var(--rule); } /* 按任务分组，来源仍贴近建议。 */
.job-prep-section ul { display:grid; gap:12px; padding-left:20px; } /* 避免信息挤成一段。 */
.job-prep-section p { margin:5px 0; } /* 解释与依据保持紧凑。 */
.job-prep-section small,.job-prep-plan small { display:block; color:var(--ink-2); margin-top:4px; } /* 明示 AI 建议证据。 */
.job-prep-plan { display:flex; gap:10px; align-items:flex-start; padding:10px; border:1px solid var(--rule); border-radius:10px; } /* 计划需逐项选择后才保存。 */
.job-brief .detail-head { flex-wrap:wrap; gap:8px; } /* 手机允许操作换行。 */
</style>
