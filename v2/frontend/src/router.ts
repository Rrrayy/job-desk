import { createRouter, createWebHistory } from 'vue-router';
import FunnelView from './views/FunnelView.vue';
import BoardView from './views/BoardView.vue';
import InterviewView from './views/InterviewView.vue';

export const router = createRouter({
	history: createWebHistory(import.meta.env.DEV ? '/_vue/' : '/'),
	routes: [
		{ path: '/funnel', name: 'funnel', component: FunnelView },
		{ path: '/board', name: 'board', component: BoardView },
		{ path: '/interviews', name: 'interviews', component: InterviewView },
		{ path: '/:pathMatch(.*)*', redirect: '/funnel' },
	],
});
