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
	assert.equal(document.sections[0].title,'教育背景');
	assert.match(document.sections[0].note,/示例大学/);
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

test('导入简历：PDF 连在一起的中文栏目、姓名、手机号、邮箱和 GitHub 会恢复成可编辑分区',()=>{
	const phone='18018'+'036426';
	const email='b24040220'+'@njupt.edu.cn';
	const document=documentFromMarkdown(`测试候选人${phone}${email}https://github.com/Rrrayy江苏南京南京邮电大学计算机科学与技术本科在读(2028.06毕业)求职方向C++开发实习生教育背景本科南京邮电大学计算机科学与技术项目经历分布式RPC框架项目使用ZooKeeper协调服务`);
	assert.equal(document.personal.name,'测试候选人');
	assert.equal(document.personal.phone,phone);
	assert.equal(document.personal.email,email);
	assert.equal(document.personal.links,'https://github.com/Rrrayy');
	assert.equal(document.personal.city,'南京');
	assert.equal(document.personal.target,'C++开发实习生');
	assert.deepEqual(document.sections.map((section)=>section.title),['教育背景','项目经历']);
	assert.match(document.sections[0].note,/南京邮电大学/);
	assert.match(document.sections[1].note,/ZooKeeper/);
});
