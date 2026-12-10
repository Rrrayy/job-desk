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
const selected_application = ref<ApplicationRecord | null>(null);
const detail_dialog = ref<HTMLDialogElement | null>(null);
const due_date = ref('');
const note_text = ref('');
const detail_busy = ref(false);
const exporting_snapshot = ref('');
const expanded_stages = ref(new Set<string>());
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

const visible_applications = (status: string): ApplicationRecord[] => {
	const applications = stage_applications.value.get(status) ?? [];
	return status === 'applied' || expanded_stages.value.has(status) ? applications : applications.slice(0, 5);
};

const available_edges = (application: ApplicationRecord): string[] => application.status === 'archived' && application.restoreStatus
	? [application.restoreStatus]
	: state.value?.edges[application.status] ?? [];

	const quick_actions = (application: ApplicationRecord): string[] => {
	const edges = available_edges(application);
	if (application.status === 'archived') return edges;
	const next = edges.find((target) => !['offer', 'rejected', 'withdrawn', 'archived'].includes(target));
	return [next, edges.includes('rejected') ? 'rejected' : undefined].filter((target): target is string => Boolean(target));
};

const extra_actions = (application: ApplicationRecord): string[] => {
	const quick = quick_actions(application);
	return available_edges(application).filter((target) => !quick.includes(target));
};

const column_count = (status: string): number => {
	const count = stage_applications.value.get(status)?.length ?? 0;
	return status === 'applied' ? count >= 10 ? 3 : count >= 5 ? 2 : 1 : 1;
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

function toggle_stage(status: string): void {
	const next = new Set(expanded_stages.value);
	if (next.has(status)) next.delete(status);
	else next.add(status);
	expanded_stages.value = next;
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

async function save_event(event: Parameters<typeof saveApplicationEvent>[0], success_message: string): Promise<void> {
	feedback.value = '';
	try {
		state.value = await saveApplicationEvent(event, request_controller.signal);
		feedback.value = success_message;
		if (selected_application.value) {
			selected_application.value = state.value.apps.find((application) => application.id === selected_application.value?.id) ?? null;
		}
	} catch (error) {
		feedback.value = error instanceof Error ? error.message : '保存失败，请重试';
	}
}

async function move_application(application: ApplicationRecord, target: string): Promise<void> {
	moving_id.value = application.id;
	await save_event({ type: 'transition', appId: application.id, to: target }, `已更新为「${label(target)}」`);
	selected_stages.value[application.id] = '';
	moving_id.value = '';
}

async function correct_stage(application: ApplicationRecord, target: string, undo = false): Promise<void> {
	moving_id.value = application.id;
	await save_event({ type: 'stageCorrection', appId: application.id, to: target, stageVersion: application.stageVersion ?? 0, undo }, undo ? `已撤销，回到「${label(target)}」` : `已更正为「${label(target)}」`);
	moving_id.value = '';
}

async function submit_selected_stage(application: ApplicationRecord, target: string): Promise<void> {
	if (!target) {
		feedback.value = '先选择要移动到的阶段';
		return;
	}
	await move_application(application, target);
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

onMounted(() => void refresh());
onUnmounted(() => request_controller.abort());
</script>

<template>
	<div v-if="loading" class="skeleton" role="status" aria-label="正在读取投递数据"><i></i><i></i><i></i></div>
	<section v-else-if="error_message" class="empty load-error" role="alert">
		<b class="load-error-title">读不到投递数据</b>
		<span class="load-error-detail">{{ error_message }}</span>
		<button class="btn primary" type="button" @click="refresh">重试</button>
	</section>
	<template v-else-if="state">
		<p v-if="feedback" class="health" role="status">{{ feedback }}</p>
		<div class="board">
			<section v-for="status in ordered_stages" :key="status" class="col" :data-status="status" :data-columns="column_count(status)">
				<header class="col-head"><span>{{ label(status) }}</span><span class="count">{{ stage_applications.get(status)?.length ?? 0 }}</span></header>
				<div class="col-body" :data-columns="column_count(status)">
					<div v-if="!stage_applications.get(status)?.length" class="empty">空</div>
					<article v-for="application in visible_applications(status)" :key="application.id" class="card" tabindex="0" @click="open_details(application)" @keydown.enter.prevent="open_details(application)" @keydown.space.prevent="open_details(application)">
						<div class="top"><span class="avatar" aria-hidden="true">{{ application.company.slice(0, 1) }}</span><h3>{{ application.company }}</h3><span v-if="safe_url(application.url)" class="link-dot" title="有链接">链</span></div>
						<div class="sub">{{ application.title }}</div>
						<div class="meta">
							<span v-if="application.city" class="pill">{{ application.city }}</span>
							<span v-if="application.salary" class="pill ok">{{ application.salary }}</span>
							<span v-if="application.appliedAt" class="pill">投 {{ format_date(application.appliedAt) }}</span>
							<span v-if="application.rounds" class="pill warn">已记 {{ application.rounds }} 个面试环节</span>
						</div>
						<div class="acts" @click.stop>
							<button v-if="application.undoStage" class="mini ghost" type="button" :disabled="moving_id === application.id" @click="correct_stage(application, application.undoStage, true)">撤销到{{ label(application.undoStage) }}</button>
							<select v-if="application.correctionStages?.length" v-model="selected_stages[application.id + '-correction']" class="select-inline board-stage-select" :aria-label="`更正${application.company}的阶段`"><option value="">更正阶段…</option><option v-for="target in application.correctionStages" :key="target" :value="target">{{ label(target) }}</option></select>
							<button v-if="selected_stages[application.id + '-correction']" class="mini ghost" type="button" :disabled="moving_id === application.id" @click="correct_stage(application, selected_stages[application.id + '-correction'])">更正</button>
							<button v-for="target in quick_actions(application)" :key="target" class="mini" :class="{ danger: target === 'rejected' || target === 'withdrawn' }" :disabled="moving_id === application.id" type="button" @click="move_application(application, target)">{{ application.status === 'archived' ? restore_label(target) : label(target) }}</button>
							<div v-if="extra_actions(application).length" class="board-stage-move">
								<select v-model="selected_stages[application.id]" class="select-inline board-stage-select" :aria-label="`为${application.company}选择阶段`" :disabled="moving_id === application.id">
									<option value="">其他阶段…</option>
									<option v-for="target in extra_actions(application)" :key="target" :value="target">{{ label(target) }}</option>
								</select>
								<button class="mini" type="button" :disabled="moving_id === application.id" @click="submit_selected_stage(application, selected_stages[application.id] ?? '')">移动</button>
							</div>
						</div>
					</article>
					<button v-if="status !== 'applied' && (stage_applications.get(status)?.length ?? 0) > 5" class="col-more" type="button" @click="toggle_stage(status)">{{ expanded_stages.has(status) ? '收起' : `还有 ${(stage_applications.get(status)?.length ?? 0) - 5} 条` }}</button>
				</div>
			</section>
		</div>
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
