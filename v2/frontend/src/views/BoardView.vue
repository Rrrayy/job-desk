<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { loadApplicationState, saveApplicationEvent } from '../api';
import type { ApplicationRecord, ApplicationState } from '../types';

const state = ref<ApplicationState | null>(null);
const loading = ref(true);
const error_message = ref('');
const feedback = ref('');
const request_controller = new AbortController();
const moving_id = ref('');
const board = ref<HTMLElement | null>(null);
const actions_dialog = ref<HTMLDialogElement | null>(null);
const actions_application = ref<ApplicationRecord | null>(null);
const correction_target = ref('');
const selected_application = ref<ApplicationRecord | null>(null);
const detail_dialog = ref<HTMLDialogElement | null>(null);
const due_date = ref('');
const note_text = ref('');
const detail_busy = ref(false);
const exporting_snapshot = ref('');
const stage_filter = ref('');
const active_stage = ref('');
const expanded_stages = ref(new Set<string>());
const undo_application = ref<ApplicationRecord | null>(null);
const recently_deleted = computed(() => state.value?.deletedApplications ?? []);
const undo_deleted_id = ref('');
const show_deleted = ref(false);
const preview_limit = 6;
const selected_stages = ref<Record<string, string>>({});

const ordered_stages = computed(() => {
	if (!state.value) return [];
	return state.value.states.filter((status) => status === 'inbox' || state.value?.apps.some((application) => application.status === status));
});

const stage_applications = computed(() => {
	const grouped = new Map<string, ApplicationRecord[]>();
	for (const status of ordered_stages.value) {
		grouped.set(status, (state.value?.apps ?? []).filter((application) => application.status === status));
	}
	const applied = grouped.get('applied');
	if (applied) {
		applied.sort((left, right) => Date.parse(right.appliedAt ?? '') - Date.parse(left.appliedAt ?? ''));
	}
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

function date_heading(applications: ApplicationRecord[], index: number): string {
	const date = new Date(applications[index]?.appliedAt ?? '');
	if (!Number.isFinite(date.getTime())) return '';
	const previous = new Date(applications[index - 1]?.appliedAt ?? '');
	if (date.toDateString() === previous.toDateString()) return '';
	return date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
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

function label(status: string): string {
	return state.value?.labels[status] ?? status;
}

function restore_label(status: string): string {
	return status === 'offer' ? '恢复到 Offer' : `恢复到${label(status)}`;
}

function format_date(value?: string): string {
	if (!value) return '';
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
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
		state.value = await loadApplicationState(request_controller.signal);
	} catch (error) {
		if (request_controller.signal.aborted) return;
		error_message.value = error instanceof Error ? error.message : '暂时读不到投递数据';
	} finally {
		if (!request_controller.signal.aborted) loading.value = false;
	}
}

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

watch(selected_application, async (application) => {
	if (!application) return;
	await nextTick();
	due_date.value = application.due ?? '';
});

onMounted(() => {
	window.addEventListener('scroll', update_active_stage, { passive: true });
	void refresh();
});
onUnmounted(() => {
	window.removeEventListener('scroll', update_active_stage);
	request_controller.abort();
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
			<label for="board-stage-filter">招聘阶段</label>
			<select id="board-stage-filter" v-model="stage_filter" class="select-inline" :disabled="Boolean(moving_id)">
				<option value="">全部阶段（{{ state.apps.length }}）</option>
				<option v-for="status in ordered_stages" :key="status" :value="status">{{ label(status) }}（{{ stage_applications.get(status)?.length ?? 0 }}）</option>
			</select>
			<button id="board-recently-deleted" class="btn ghost" type="button" :aria-expanded="show_deleted" aria-controls="board-deleted-list" @click="show_deleted = !show_deleted">最近删除（{{ recently_deleted.length }}）</button>
			<nav v-if="!stage_filter" class="board-jump" aria-label="定位招聘阶段">
				<button v-for="status in ordered_stages" :key="status" type="button" class="board-jump-item" :aria-current="active_stage === status ? 'location' : undefined" @click="locate_stage(status)">
					{{ label(status) }} <span>{{ stage_applications.get(status)?.length ?? 0 }}</span>
				</button>
			</nav>
		</div>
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
					<button v-if="!stage_filter && (!(stage_applications.get(status)?.length) || (stage_applications.get(status)?.length ?? 0) > preview_limit)" class="btn ghost board-expand" type="button" :aria-expanded="show_all(status)" :aria-controls="`board-stage-body-${status}`" @click="show_all(status) ? expanded_stages.delete(status) : expanded_stages.add(status)">
						{{ show_all(status) ? '收起' : stage_applications.get(status)?.length ? `展开全部 ${stage_applications.get(status)?.length} 条` : '展开' }}
					</button>
				</header>
				<div v-if="stage_applications.get(status)?.length || show_all(status)" :id="`board-stage-body-${status}`" class="col-body">
					<div v-if="!stage_applications.get(status)?.length" class="empty">该阶段暂无记录</div>
					<template v-for="(application, index) in stage_applications.get(status)?.slice(0, show_all(status) ? undefined : preview_limit)" :key="application.id">
					<p v-if="status === 'applied' && date_heading(stage_applications.get(status) ?? [], index)" class="board-day">{{ date_heading(stage_applications.get(status) ?? [], index) }}</p>
					<article class="card" :data-app-id="application.id" tabindex="0" @click="open_details(application)" @keydown.enter.self.prevent="open_details(application)" @keydown.space.self.prevent="open_details(application)">
						<div class="top"><span class="avatar" aria-hidden="true">{{ application.company.slice(0, 1) }}</span><h3>{{ application.company }}</h3><span v-if="safe_url(application.url)" class="link-dot" title="有链接">链</span></div>
						<div class="sub">{{ application.title }}</div>
						<div class="meta">
							<span v-if="application.city" class="pill">{{ application.city }}</span>
							<span v-if="application.salary" class="pill ok">{{ application.salary }}</span>
							<span v-if="application.appliedAt" class="pill">投 {{ format_date(application.appliedAt) }}</span>
							<span v-if="application.rounds" class="pill warn">已记 {{ application.rounds }} 个面试环节</span>
						</div>
						<div class="card-stage-actions" @click.stop>
							<button v-for="target in [primary_action(application)].filter((stage): stage is string => Boolean(stage))" :key="target" class="btn" type="button" :disabled="Boolean(moving_id)" @click="move_application(application, target)">{{ application.status === 'archived' ? restore_label(target) : `推进到${label(target)}` }}</button>
							<button class="btn ghost" type="button" aria-haspopup="dialog" :aria-label="`${application.company}的更多操作`" :disabled="Boolean(moving_id)" @click="open_actions(application)">更多操作</button>
						</div>
					</article>
					</template>
				</div>
			</section>
		</div>
		<dialog ref="actions_dialog" class="stage-detail-dialog" aria-labelledby="stage-actions-title" @cancel="moving_id && $event.preventDefault()" @close="actions_application = null">
			<template v-if="actions_application">
				<div class="detail-head">
					<div><h2 id="stage-actions-title">更多操作</h2><p>{{ actions_application.company }} · {{ label(actions_application.status) }}</p></div>
					<button class="icon-btn" type="button" aria-label="关闭更多操作" autofocus :disabled="Boolean(moving_id)" @click="actions_dialog?.close()">×</button>
				</div>
				<div class="stage-action-list">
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
				<a v-if="safe_url(selected_application.url)" class="btn" :href="safe_url(selected_application.url)" target="_blank" rel="noopener noreferrer">打开岗位原链接</a>
				<section v-if="selected_application.undoStage || selected_application.correctionStages?.length" class="detail-block stage-correction"><h3>更正招聘阶段</h3><div class="toolbar"><button v-if="selected_application.undoStage" class="btn" type="button" :disabled="detail_busy" @click="correct_stage(selected_application, selected_application.undoStage, true)">撤销到{{ label(selected_application.undoStage) }}</button><select v-if="selected_application.correctionStages?.length" v-model="selected_stages[selected_application.id + '-detail-correction']" class="select-inline" aria-label="选择更正阶段"><option value="">选择阶段</option><option v-for="target in selected_application.correctionStages" :key="target" :value="target">{{ label(target) }}</option></select><button v-if="selected_stages[selected_application.id + '-detail-correction']" class="btn" type="button" :disabled="detail_busy" @click="correct_stage(selected_application, selected_stages[selected_application.id + '-detail-correction'])">保存更正</button></div></section>
				<section v-if="selected_application.resumeSnapshots?.length" class="stage-history"><h3>投递简历快照</h3><ul><li v-for="snapshot in selected_application.resumeSnapshots" :key="snapshot.id"><span>{{ snapshot.title }} · {{ new Date(snapshot.at).toLocaleDateString('zh-CN') }}</span><button class="btn" type="button" :disabled="exporting_snapshot === snapshot.id" @click="download_snapshot(snapshot.id, snapshot.title)">{{ exporting_snapshot === snapshot.id ? '正在生成 PDF' : '下载 PDF' }}</button></li></ul></section>
				<form class="detail-form" @submit.prevent="save_schedule"><label for="stage-due">下一次面试或截止日期</label><div><input id="stage-due" v-model="due_date" type="date" required><button class="btn primary" type="submit" :disabled="detail_busy">保存日期</button></div></form>
				<form class="detail-form" @submit.prevent="save_note"><label for="stage-note">跟进记录</label><div><input id="stage-note" v-model="note_text" maxlength="2000" placeholder="记录本次沟通或结果" required><button class="btn" type="submit" :disabled="detail_busy">添加记录</button></div></form>
				<section class="stage-history"><h3>历史记录</h3><ol><li v-for="(event, index) in state.history[selected_application.id] ?? []" :key="`${event.at}-${index}`"><time>{{ new Date(event.at).toLocaleString('zh-CN') }}</time><span>{{ event.type === 'transition' ? `阶段更新为${label(event.to ?? '')}` : event.type === 'stageCorrection' ? `更正到${label(event.to ?? '')}` : event.type === 'schedule' ? `安排日期 ${event.dueAt ?? ''}` : event.type === 'note' ? event.text : '创建投递记录' }}</span></li></ol></section>
				<p v-if="feedback" class="health" role="status">{{ feedback }}</p>
			</template>
		</dialog>
	</template>
</template>
