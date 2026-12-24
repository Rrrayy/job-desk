import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const view=readFileSync(join(process.cwd(),'frontend/src/views/BoardView.vue'),'utf8');
const squash=(value)=>value.replace(/[\t\r\n ]+/g,' ');

test('看板区分当前流程、需要行动和结果历史，历史不会默认占据主视图',()=>{
	assert.match(view,/board_mode=ref<'active'\|'attention'\|'history'>\('active'\)/);
	assert.match(view,/aria-label="按招聘行动筛选"/);
	assert.match(view,/board_mode==='history'/);
	assert.match(view,/board_mode==='attention'/);
	assert.match(view,/stage_filter='';expanded_stages\.clear\(\)/);
	assert.match(view,/当前没有待处理的岗位/);
	assert.match(view,/暂时没有历史记录/);
});

test('岗位卡片优先显示下一场安排，详情提供现场回答与相关题库',()=>{
	assert.match(view,/class="card-next-step"/);
	assert.match(view,/function next_interview\(/);
	assert.match(view,/job-recent-performance/);
	assert.match(view,/job-related-study/);
	assert.match(view,/open_study_bank/);
});

test('岗位详情保留面经、投递简历快照和岗位原文入口',()=>{
	assert.match(view,/interview-detail-link/);
	assert.match(view,/投递简历快照/);
	assert.match(view,/岗位原文与 JD/);
	assert.match(view,/招聘时间线/);
});

test('行动筛选有低噪音的可见状态和移动端操作宽度',()=>{
	const source=squash(view);
	assert.match(source,/\.board-mode-switch button\.is-active\{[^}]*font-weight:700/);
	assert.match(source,/@media\(max-width:520px\)\{ \.board-mode-switch\{width:100%;justify-content:space-between/);
});
