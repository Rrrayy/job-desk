<script setup lang="ts">
import { legacyPage } from './api';
import { watchEffect } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';

const route = useRoute();
const page_titles: Record<string, { title: string; description: string }> = {
	board: { title: '投递看板', description: '查看并推进每条投递的招聘阶段' },
	funnel: { title: '投递漏斗', description: '查看每个阶段的记录和转化情况' },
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
				<a class="nav-item" :href="legacyPage('today')"><span>今天</span></a>
				<RouterLink class="nav-item" to="/board" :class="{ 'is-active': route.name === 'board' }" :aria-current="route.name === 'board' ? 'page' : undefined"><span>看板</span></RouterLink>
				<a class="nav-item" :href="legacyPage('calendar')"><span>日历</span></a>
				<a class="nav-item" :href="legacyPage('jobs')"><span>岗位池</span></a>
				<RouterLink class="nav-item" to="/funnel" :class="{ 'is-active': route.name === 'funnel' }" :aria-current="route.name === 'funnel' ? 'page' : undefined"><span>漏斗</span></RouterLink>
				<a class="nav-item" :href="legacyPage('resume')"><span>简历</span></a>
				<a class="nav-item" :href="legacyPage('daily')"><span>日报</span></a>
				<a class="nav-item" :href="legacyPage('settings')"><span>设置</span></a>
			</nav>
			<div class="rail-foot">
				<span class="local-mark" title="数据保存在本机">本地</span>
			</div>
		</aside>

		<main class="main" id="vue-app-main" tabindex="-1">
			<header class="page-head">
				<div class="page-title">
					<h1>{{ page_titles[String(route.name)]?.title ?? '求职台账' }}</h1>
					<p>{{ page_titles[String(route.name)]?.description ?? '' }}</p>
				</div>
				<RouterLink v-if="route.name === 'funnel'" class="btn primary" to="/board">查看投递看板</RouterLink>
				<RouterLink v-else class="btn" to="/funnel">查看投递漏斗</RouterLink>
			</header>
			<div id="app">
				<RouterView />
			</div>
		</main>
	</div>
</template>
