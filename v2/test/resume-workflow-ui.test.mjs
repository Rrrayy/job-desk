import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read=(path)=>readFileSync(join(process.cwd(),path),'utf8');

test('简历工作室提供岗位到正式投递版本的连续步骤',()=>{
	const app=read('web/app.js');
	const styles=read('web/styles.css');
	for(const label of ['确定岗位','选择基础简历','检查匹配差距','编辑岗位版本','核对并绑定'])assert.ok(app.includes(`title:'${label}'`),`缺少简历工作步骤 ${label}`);
	assert.match(app,/createTargetResume\(picked,job/);
	assert.match(app,/openLeadDetail\(job\.key\)/);
	assert.match(app,/target_draft=.*jobTarget\?\.key===job\.key/);
	assert.match(styles,/\.resume-job-flow\{/);
	assert.match(styles,/\.resume-flow-steps\{display:grid;grid-template-columns:repeat\(5/);
	assert.match(styles,/@media\(max-width:620px\)\{\.resume-job-flow-head/);
});

test('PDF 导入流程保留原件预览并允许同步核对结构化内容',()=>{
	const app=read('web/app.js');
	assert.match(app,/class:'resume-pdf-frame',src:value\.previewUrl/);
	assert.match(app,/class:'resume-import-fields'/);
	assert.match(app,/确认导入并编辑/);
	assert.match(app,/原文件保留在本机/);
});
