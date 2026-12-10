<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { loadApplicationState } from '../api';
import type { ApplicationState } from '../types';

const state = ref<ApplicationState | null>(null);
const error_message = ref('');
const loading = ref(true);
let request_controller: AbortController | null = null;

const status_maximum = computed(() => Math.max(1, ...Object.values(state.value?.funnel.counts ?? {})));
const source_rows = computed(() => {
	const totals = new Map<string, { total: number; applied: number; interviewed: number }>();
	for (const application of state.value?.apps ?? []) {
		const source_id = application.sourceId || '未知来源';
		const row = totals.get(source_id) ?? { total: 0, applied: 0, interviewed: 0 };
		row.total += 1;
		if (application.appliedAt) row.applied += 1;
		if ((application.rounds ?? 0) > 0 || application.status === 'offer') row.interviewed += 1;
		totals.set(source_id, row);
	}
	return [...totals.entries()]
		.map(([source_id, row]) => ({ source_id, ...row }))
		.sort((left, right) => right.applied - left.applied || right.total - left.total);
});

async function refresh(): Promise<void> {
	request_controller?.abort();
	const controller = new AbortController();
	request_controller = controller;
	loading.value = true;
	error_message.value = '';
	try {
		state.value = await loadApplicationState(controller.signal);
	} catch (error) {
		if (controller.signal.aborted) return;
		error_message.value = error instanceof Error ? error.message : '暂时读不到求职数据';
	} finally {
		if (request_controller === controller && !controller.signal.aborted) loading.value = false;
	}
}

onMounted(() => void refresh());
onUnmounted(() => request_controller?.abort());
</script>

<template>
	<div v-if="loading" class="skeleton" role="status" aria-label="正在读取投递数据">
		<i></i><i></i><i></i>
	</div>

	<section v-else-if="error_message" class="empty load-error" role="alert">
		<b class="load-error-title">读不到投递数据</b>
		<span class="load-error-detail">{{ error_message }}</span>
		<button class="btn primary" type="button" @click="refresh">重试</button>
	</section>

	<template v-else-if="state">
		<section class="kpis" aria-label="投递概况">
			<div class="kpi"><b>{{ state.funnel.total }}</b><span>总记录</span></div>
			<div class="kpi"><b>{{ state.funnel.applied }}</b><span>已投</span></div>
			<div class="kpi"><b>{{ state.funnel.interviewed }}</b><span>进面</span></div>
			<div class="kpi"><b>{{ Math.round(state.funnel.interviewRate * 100) }}%</b><span>简历 → 面试</span></div>
		</section>

		<section v-if="state.apps.length" class="bars" aria-label="投递阶段分布">
			<div v-for="status in state.states" :key="status" class="bar">
				<span class="label">{{ state.labels[status] ?? status }}</span>
				<div
					class="track"
					role="progressbar"
					:aria-label="`${state.labels[status] ?? status}数量`"
					:aria-valuemin="0"
					:aria-valuemax="status_maximum"
					:aria-valuenow="state.funnel.counts[status] ?? 0"
				>
					<div class="fill" :style="{ width: `${((state.funnel.counts[status] ?? 0) / status_maximum) * 100}%` }"></div>
				</div>
				<span class="num">{{ state.funnel.counts[status] ?? 0 }}</span>
			</div>
		</section>

		<div class="health" role="status">
			<i class="dot" :class="state.invariants.length ? 'bad' : 'ok'"></i>
			<span v-if="state.invariants.length">数据检查发现 {{ state.invariants.length }} 项问题：{{ state.invariants[0] }}</span>
			<span v-else>数据检查通过，投递日期与已投状态一致</span>
		</div>

		<section v-if="source_rows.length" class="section">
			<h2 class="section-head">按来源查看<span class="n">{{ source_rows.length }}</span></h2>
			<div class="rows">
				<div v-for="row in source_rows" :key="row.source_id" class="row">
					<div class="who"><b>{{ row.source_id }}</b></div>
					<div class="spacer"></div>
					<span class="pill">记录 {{ row.total }}</span>
					<span class="pill">已投 {{ row.applied }}</span>
					<span class="pill ok">进面 {{ row.interviewed }}</span>
					<span class="pill">{{ row.applied ? `${Math.round((row.interviewed / row.applied) * 100)}%` : '—' }}</span>
				</div>
			</div>
			<p class="hint-line">面试率 = 进面 ÷ 已投。记录少于 10 条时先作为参考。</p>
		</section>

		<p v-else class="empty" role="status">
			还没有投递记录。记下一次真实投递后，这里会显示阶段分布。
		</p>

		<p v-if="state.funnel.offered" class="page-sub">已有 {{ state.funnel.offered }} 个 Offer</p>
	</template>
</template>
