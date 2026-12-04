import test from 'node:test';
import assert from 'node:assert/strict';

import { buildResumeReviewMessages, parseResumeReview } from '../core/resume-ai.mjs';

/**
 * AI 简历审阅：prompt 约束 + 解析容错。
 *
 * 最要紧的一条约束是「不许编数字/不许冒领主导」——
 * 它决定了这份建议能不能用，而不是好不好看。
 */

const RESUME = `# 张三
本科 · 南京邮电大学 · 计算机科学与技术 · 2028 届
## 项目经历
- 用 C++ 写了一个支持 epoll 的连接池，QPS 从 1k 提到 4k
`;

test('prompt 必须禁止造数字、限制强动词', () => {
  const [system] = buildResumeReviewMessages({ resumeMarkdown: RESUME, profile: '会 C++、Linux' });

  assert.match(system.content, /不得新增公司、项目、技术栈、指标或职级/);
  assert.match(system.content, /不要编百分比、用户量、延迟、排名/);
  assert.match(system.content, /「主导」「负责」「Owner」/);
  assert.match(system.content, /80-160 字/);
});

test('prompt 带上目标岗位与 JD', () => {
  const messages = buildResumeReviewMessages({
    resumeMarkdown: RESUME,
    profile: '会 C++',
    lead: { company: '某厂', title: '后端实习', city: '南京' },
    jd: '要求熟悉网络编程',
  });

  const user = messages[1].content;
  assert.match(user, /某厂｜后端实习（南京）/);
  assert.match(user, /要求熟悉网络编程/);
  assert.match(user, /当前简历/);
});

test('没有目标岗位时，明确说按通用技术岗审阅', () => {
  const messages = buildResumeReviewMessages({ resumeMarkdown: RESUME, profile: '' });
  assert.match(messages[1].content, /按通用技术岗审阅/);
});

test('解析正常结果', () => {
  const review = parseResumeReview(
    JSON.stringify({
      summary: '网络编程方向可以立住',
      positioning: '后端 / 基础架构',
      rewrites: [
        {
          original: '用 C++ 写了一个支持 epoll 的连接池',
          suggested: '用 C++ 实现基于 epoll 的连接池，支撑 4k QPS 的短连接压测',
          evidence: '原简历：epoll 连接池 + QPS 从 1k 到 4k',
          boundary: '团队压测工具不算个人成果，别写成「我设计了压测框架」',
        },
      ],
      gaps: ['缺少线上环境经验'],
      opener: { short: '你好，我是南京邮电大学计算机的大二学生…', full: '更完整的一版…' },
    }),
  );

  assert.equal(review.summary, '网络编程方向可以立住');
  assert.equal(review.positioning, '后端 / 基础架构');
  assert.equal(review.rewrites.length, 1);
  assert.match(review.rewrites[0].boundary, /团队压测工具/);
  assert.equal(review.gaps.length, 1);
  assert.match(review.opener.short, /南京邮电大学/);
});

test('rewrites 里没有 suggested 的条目被丢弃（避免空建议）', () => {
  const review = parseResumeReview(
    JSON.stringify({
      summary: '还行',
      rewrites: [{ original: '原句', suggested: '' }, { original: '', suggested: '有建议', evidence: '画像' }],
    }),
  );
  assert.equal(review.rewrites.length, 1);
  assert.equal(review.rewrites[0].suggested, '有建议');
});

test('缺 evidence 时写「未提供」，不假装有依据', () => {
  const review = parseResumeReview(
    JSON.stringify({ summary: 'x', rewrites: [{ original: 'a', suggested: 'b' }] }),
  );
  assert.equal(review.rewrites[0].evidence, '未提供');
});

test('没有 summary → 抛错', () => {
  assert.throws(() => parseResumeReview('{"rewrites":[]}'), /summary 为空/);
});

test('上限：改写 6 条、缺口 5 条', () => {
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const review = parseResumeReview(
    JSON.stringify({
      summary: '超量',
      rewrites: many(20, (i) => ({ original: `o${i}`, suggested: `s${i}` })),
      gaps: many(20, (i) => `gap${i}`),
    }),
  );
  assert.equal(review.rewrites.length, 6);
  assert.equal(review.gaps.length, 5);
});