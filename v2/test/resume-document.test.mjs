import test from 'node:test';
import assert from 'node:assert/strict';

import { documentFromMarkdown } from '../core/resume-document.mjs';

test('导入简历：无 Markdown 标题的中文标签仍进入对应字段',()=>{
	const markdown=[
		'求职意向：后端实习',
		'姓名：示例候选人',
		'邮箱：sample@example.com | 手机：13800138000 | 城市：南京',
		'微信：sample-wechat',
		'教育背景',
		'示例大学，计算机专业，本科。',
	].join('\n');
	const document=documentFromMarkdown(markdown);

	assert.equal(document.personal.name,'示例候选人');
	assert.equal(document.personal.target,'后端实习');
	assert.equal(document.personal.email,'sample@example.com');
	assert.equal(document.personal.phone,'13800138000');
	assert.equal(document.personal.city,'南京');
	assert.match(document.personal.notes,/微信：sample-wechat/);
	assert.match(document.personal.notes,/教育背景/);
	assert.match(document.personal.notes,/示例大学/);
});

test('导入简历：没有标签的标准联系方式仍能自动识别',()=>{
	const document=documentFromMarkdown([
		'# 示例候选人',
		'后端开发工程师',
		'13800138000 | sample@example.com | https://example.test/profile',
		'## 项目经历',
		'### 示例项目',
		'- 为接口编写回归测试。',
	].join('\n'));

	assert.equal(document.personal.target,'后端开发工程师');
	assert.equal(document.personal.phone,'13800138000');
	assert.equal(document.personal.email,'sample@example.com');
	assert.equal(document.personal.links,'https://example.test/profile');
	assert.equal(document.personal.notes,'');
});
