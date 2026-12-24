import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitInterviewQuestions } from '../core/interview-quick-entry.mjs';

test('快速补录按编号和列表符号拆题，并保留每题多行内容', () => {
	const source = '1. 什么是虚函数？\n追问：析构函数为什么通常要虚？\n2、如何避免死锁？\n- 说出一种锁顺序策略';
	assert.deepEqual(splitInterviewQuestions(source), [
		'什么是虚函数？\n追问：析构函数为什么通常要虚？',
		'如何避免死锁？',
		'说出一种锁顺序策略',
	]);
});

test('快速补录支持每行一道题和空行分隔，并去掉重复空项', () => {
	assert.deepEqual(splitInterviewQuestions('什么是 RAII？\n为什么析构函数不能抛异常？\n\n什么是 RAII？'), ['什么是 RAII？', '为什么析构函数不能抛异常？']);
});

test('空文本不产生题目，最多拆分 100 道题', () => {
	assert.deepEqual(splitInterviewQuestions(' \n\n '), []);
	const source=Array.from({length:105},(_,index)=>`${index+1}. 题目 ${index+1}`).join('\n');
	assert.equal(splitInterviewQuestions(source).length,100);
});

test('面经记录支持快速补录和稍后分类，题库学习状态可直达薄弱题复习', () => {
	const view=readFileSync(join(process.cwd(),'frontend/src/views/InterviewView.vue'),'utf8');
	assert.match(view,/open_quick_report/);
	assert.match(view,/快速补面经/);
	assert.match(view,/一次粘贴多道题/);
	assert.match(view,/开始这组薄弱题/);
	assert.match(view,/start_single_card_review\(detail_card\)/);
	assert.match(view,/面试现场回答快照/);
});
