<script setup lang="ts">
import { legacyPage } from './api';
import { watchEffect } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';

const route = useRoute();
const page_titles: Record<string, { title: string; description: string }> = {
	board: { title: '投递看板', description: '查看并推进每条投递的招聘阶段' },
	funnel: { title: '投递漏斗', description: '查看每个阶段的记录和转化情况' },
	interviews: { title: '面试准备', description: '把每轮面试、实际问题和复习安排连在一起' },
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
				<a class="nav-item" :href="legacyPage('today')">
					<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 1.2v2M8 12.8v2M1.2 8h2M12.8 8h2" /></svg>
					<span>今天</span>
				</a>
				<RouterLink class="nav-item" to="/board" :class="{ 'is-active': route.name === 'board' }" :aria-current="route.name === 'board' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="3.4" height="10" rx="1" /><rect x="6.3" y="3" width="3.4" height="6.5" rx="1" /><rect x="10.6" y="3" width="3.4" height="8.5" rx="1" /></svg>
					<span>看板</span>
				</RouterLink>
				<a class="nav-item" :href="legacyPage('calendar')">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3.4" width="12" height="10.4" rx="1.4" /><path d="M2 6.6h12M5.4 1.8v2.4M10.6 1.8v2.4" /></svg>
					<span>日历</span>
				</a>
				<a class="nav-item" :href="legacyPage('jobs')">
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M3 8h10M3 11.5h6" /></svg>
					<span>岗位池</span>
				</a>
				<RouterLink class="nav-item" to="/funnel" :class="{ 'is-active': route.name === 'funnel' }" :aria-current="route.name === 'funnel' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.4 3h11.2L9.4 8.6V13l-2.8-1.6V8.6z" /></svg>
					<span>漏斗</span>
				</RouterLink>
				<a class="nav-item" :href="legacyPage('resume')">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.4" y="2" width="9.2" height="12" rx="1.2" /><path d="M5.6 5.6h4.8M5.6 8h4.8M5.6 10.4h3" /></svg>
					<span>简历</span>
				</a>
				<RouterLink class="nav-item" to="/interviews" :class="{ 'is-active': route.name === 'interviews' }" :aria-current="route.name === 'interviews' ? 'page' : undefined">
					<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.2 3.2h11.6v7.5H7l-3.2 2.1v-2.1H2.2z" /><path d="M5 6h6M5 8.3h4" /></svg>
					<span>面试</span>
				</RouterLink>
				<a class="nav-item" :href="legacyPage('daily')">
					<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="2.4" width="10" height="11.2" rx="1.4" /><path d="M5.4 6h5.2M5.4 8.6h5.2M5.4 11.2h3" /></svg>
					<span>日报</span>
				</a>
				<a class="nav-item" :href="legacyPage('settings')" aria-label="设置：接入自己的模型">
					<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2" /><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3" /></svg>
					<span>设置</span>
				</a>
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
				<RouterLink v-if="route.name === 'interviews'" class="btn" to="/board">查看投递看板</RouterLink>
				<RouterLink v-else-if="route.name === 'funnel'" class="btn primary" to="/board">查看投递看板</RouterLink>
				<RouterLink v-else class="btn" to="/funnel">查看投递漏斗</RouterLink>
			</header>
			<div id="app">
				<RouterView />
			</div>
		</main>
	</div>
</template>
