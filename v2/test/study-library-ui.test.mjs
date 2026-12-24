import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read=(path)=>readFileSync(join(process.cwd(),path),'utf8');
const squash=(value)=>value.replace(/[\t\r\n ]+/g,' ');

test('题库使用高密度题目行，详情显示答案解释和复习历史',()=>{
	const view=read('frontend/src/views/InterviewView.vue');
	const styles=squash(read('web/styles.css'));
	assert.match(view,/class="study-library-list"/);
	assert.match(view,/class="study-row"/);
	assert.match(view,/class="card-detail-dialog"/);
	assert.match(view,/详细解释/);
	assert.match(view,/复习状态/);
	assert.match(view,/move_card_detail\(-1\)/);
	assert.match(view,/move_card_detail\(1\)/);
	assert.match(styles,/\.study-library-list\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});

test('题目详情弹窗居中，移动端全屏且内部内容可独立滚动',()=>{
	const styles=squash(read('web/styles.css'));
	const dialog=/\.card-detail-dialog\{([^}]*)\}/.exec(styles)?.[1]??'';
	assert.match(dialog,/width:min\(720px/);
	assert.match(dialog,/margin:auto/);
	assert.match(dialog,/max-height:min\(84vh/);
	assert.match(styles,/\.card-detail-scroll\{[^}]*overflow:auto/);
	assert.match(styles,/@media \(max-width:620px\)\{[\s\S]*?\.card-detail-dialog\{width:100%;max-width:none;height:100%;max-height:none;margin:0/);
});

test('岗位档案突出一项下一步行动，并将 AI 准备建议收进按需展开入口',()=>{
	const board=read('frontend/src/views/BoardView.vue');
	assert.match(board,/这条岗位接下来最值得做的一步/);
	assert.match(board,/next_action\.label/);
	assert.match(board,/class="job-ai-action"/);
	assert.match(board,/open_ai_job_prep\(selected_application\)/);
});

test('按公司题库对账完整呈现面经来源问题和待整理入口',()=>{
	const view=read('frontend/src/views/InterviewView.vue');
	const styles=squash(read('web/styles.css'));
	assert.match(view,/company_interview_sources/);
	assert.match(view,/company_linked_count/);
	assert.match(view,/company_pending_questions/);
	assert.match(view,/条面经问题.*已入库.*待整理/);
	assert.match(view,/type:'interviewQuestionToCard'/);
	assert.match(view,/type:'interviewQuestionLinkExistingCard'/);
	assert.match(view,/加入题库/);
	assert.match(view,/关联已有题卡/);
	assert.match(styles,/\.company-question-reconcile\{/);
});
