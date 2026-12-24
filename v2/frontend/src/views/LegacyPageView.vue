<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { legacyPage } from '../api';

const route = useRoute();
const router = useRouter();
const frame = ref<HTMLIFrameElement | null>(null);
const page_path = computed(() => String(route.name ?? 'today'));
const frame_url = computed(() => legacyPage(page_path.value, true, { job: typeof route.query.job === 'string' ? route.query.job : undefined }));
const quick_add_pages = new Set(['today', 'jobs', 'calendar']);

function receive_legacy_message(event: MessageEvent) {
	if (event.source !== frame.value?.contentWindow || typeof event.data !== 'object' || event.data === null) return;
	if (event.data.type === 'jobdesk:navigate' && typeof event.data.path === 'string') {
		const target = new URL(event.data.path, window.location.origin);
		const next_path = target.pathname.replace(/^\/+/, '');
		if (['today', 'board', 'jobs', 'calendar', 'resume', 'funnel', 'interviews', 'daily', 'settings'].includes(next_path)) {
			const job = next_path === 'resume' ? target.searchParams.get('job') : null;
			void router.push(job ? { path: `/${next_path}`, query: { job } } : `/${next_path}`); // 岗位简历流程携带岗位编号进入地址栏，页面重建后仍停在该岗位。
		}
	}
}

function open_quick_add() {
	frame.value?.contentWindow?.postMessage({ type: 'jobdesk:open-add' }, '*');
}

onMounted(() => window.addEventListener('message', receive_legacy_message));
onUnmounted(() => window.removeEventListener('message', receive_legacy_message));

defineExpose({ open_quick_add, quick_add_pages });
</script>

<template>
	<div class="legacy-page-frame">
		<iframe
			ref="frame"
			:key="page_path"
			:title="`${page_path} 页面内容`"
			:src="frame_url"
			loading="eager"
			allow="clipboard-read; clipboard-write"
		/>
	</div>
</template>

<style scoped>
.legacy-page-frame{min-height:calc(100dvh - 104px);}
.legacy-page-frame iframe{display:block;width:100%;height:calc(100dvh - 104px);min-height:520px;border:0;background:var(--canvas);}
@media(max-width:720px){.legacy-page-frame{min-height:calc(100dvh - 88px);}.legacy-page-frame iframe{height:calc(100dvh - 88px);min-height:480px;}}
</style>
