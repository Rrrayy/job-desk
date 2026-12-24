<script setup lang="ts">
import { legacyPage } from './api';
import { computed, ref, watchEffect } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';

const route = useRoute();
const legacy_page = ref<{ open_quick_add: () => void } | null>(null);
const board_route = computed(() => route.name === 'board' || route.name === 'jobs');
const page_titles: Record<string, { title: string; description: string }> = {
	today: { title: '今天', description: '只显示该动手的事' },
	board: { title: '岗位与投递', description: '岗位池与投递记录统一处理' },
	jobs: { title: '岗位与投递', description: '筛选岗位、补充信息并连接投递记录' },
	calendar: { title: '日历', description: '面试、笔试与求职安排放在一起' },
	resume: { title: '简历工作室', description: '编辑简历、预览排版并准备投递版本' },
	daily: { title: '今日简报', description: '回看最近变化和需要处理的事情' },
	settings: { title: '设置', description: '管理本地数据与模型连接' },
	funnel: { title: '数据分析', description: '查看每个阶段的记录和转化情况' },
	interviews: { title: '面试与学习', description: '把每轮面试、实际问题和复习安排连在一起' },
};

watchEffect(() => {
	document.title = `求职台账 · ${page_titles[String(route.name)]?.title ?? '工作台'}`;
});
</script>

<template>
	<div class="shell">
		<aside class="rail" aria-label="主导航">
			<div class="brand">
				<span class="mark" aria-hidden="true">台</span>
				<b>求职台账</b>
			</div>
			<nav class="nav" aria-label="求职功能">
				<p class="nav-group-label">每天使用</p>
				<RouterLink class="nav-item" to="/today" :class="{ 'is-active': route.name === 'today' }" :aria-current="route.name === 'today' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 1.2v2M8 12.8v2M1.2 8h2M12.8 8h2" /></svg>
					<span>今天</span>
				</RouterLink>
				<RouterLink class="nav-item" to="/board" :class="{ 'is-active': board_route }" :aria-current="board_route ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="3.4" height="10" rx="1" /><rect x="6.3" y="3" width="3.4" height="6.5" rx="1" /><rect x="10.6" y="3" width="3.4" height="8.5" rx="1" /></svg>
					<span>岗位与投递</span>
				</RouterLink>
				<RouterLink class="nav-item" to="/calendar" :class="{ 'is-active': route.name === 'calendar' }" :aria-current="route.name === 'calendar' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.4" width="12" height="10.4" rx="1.4" /><path d="M2 6.6h12M5.4 1.8v2.4M10.6 1.8v2.4" /></svg>
					<span>日历</span>
				</RouterLink>
				<RouterLink class="nav-item" to="/resume" :class="{ 'is-active': route.name === 'resume' }" :aria-current="route.name === 'resume' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.4" y="2" width="9.2" height="12" rx="1.2" /><path d="M5.6 5.6h4.8M5.6 8h4.8M5.6 10.4h3" /></svg>
					<span>简历工作室</span>
				</RouterLink>
				<RouterLink class="nav-item" to="/interviews" :class="{ 'is-active': route.name === 'interviews' }" :aria-current="route.name === 'interviews' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 3.2h11.6v7.5H7l-3.2 2.1v-2.1H2.2z" /><path d="M5 6h6M5 8.3h4" /></svg>
					<span>面试与学习</span>
				</RouterLink>
				<p class="nav-group-label nav-group-secondary">复盘与设置</p>
				<RouterLink class="nav-item nav-secondary" to="/funnel" :class="{ 'is-active': route.name === 'funnel' }" :aria-current="route.name === 'funnel' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.4 3h11.2L9.4 8.6V13l-2.8-1.6V8.6z" /></svg>
					<span>数据分析</span>
				</RouterLink>
				<RouterLink class="nav-item nav-secondary" to="/daily" :class="{ 'is-active': route.name === 'daily' }" :aria-current="route.name === 'daily' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2.4" width="10" height="11.2" rx="1.4" /><path d="M5.4 6h5.2M5.4 8.6h5.2M5.4 11.2h3" /></svg>
					<span>今日简报</span>
				</RouterLink>
				<RouterLink class="nav-item nav-secondary" to="/settings" :class="{ 'is-active': route.name === 'settings' }" :aria-current="route.name === 'settings' ? 'page' : undefined" aria-label="设置：接入自己的模型">
					<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2" /><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3" /></svg>
					<span>设置</span>
				</RouterLink>
			</nav>
			<div class="rail-foot">
				<span class="local-mark" title="数据保存在本机">本地</span>
			</div>
		</aside>

		<main class="main" id="vue-app-main" tabindex="-1">
			<header class="page-head">
				<div :key="route.name" class="page-title">
					<h1>{{ page_titles[String(route.name)]?.title ?? '求职工作台' }}</h1>
					<p>{{ page_titles[String(route.name)]?.description ?? '' }}</p>
				</div>
				<RouterLink v-if="route.name === 'board'" class="btn" to="/jobs">浏览岗位池</RouterLink>
				<RouterLink v-else-if="route.name === 'interviews'" class="btn" to="/board">打开岗位档案</RouterLink>
				<RouterLink v-else-if="route.name === 'funnel'" class="btn primary" to="/board">查看岗位与投递</RouterLink>
				<RouterLink v-else-if="route.name === 'resume'" class="btn" to="/today">回到今天</RouterLink>
				<button v-else-if="route.name === 'today'" class="btn primary" type="button" @click="legacy_page?.open_quick_add()">记一条</button>
			</header>
			<div id="app">
				<RouterView v-slot="{ Component }">
					<component :is="Component" ref="legacy_page" />
				</RouterView>
			</div>
		</main>
	</div>
</template>

<style scoped>
.nav-group-label{margin:14px 12px 4px;color:var(--spine-ink-3);font-size:10px;font-weight:700;letter-spacing:.04em;}
.nav-group-secondary{margin-top:20px;}
.nav-secondary{color:var(--spine-ink-3);}
</style>
