import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReviewMessages, parseReview } from '../core/review.mjs';

/**
 * 第二双眼睛：审计 AI 自己的结论。
 *
 * 这里测的是「约束有没有写进去」和「评审者乱来时怎么兜」，
 * 不是"评审得对不对"——那要靠真实模型。
 */

const DRAFT = {
  summary: '方向对口',
  verdict: '建议投递',
  gates: [{ item: '学历', status: '已满足', note: 'JD 本科即可' }],
  matrix: [{ requirement: 'C++ 多线程', evidence: '画像：线程池', status: '已匹配' }],
  fixes: [],
};

test('评审 prompt：只审不改、必须引用原话、不许挑刺凑数', () => {
  const [system] = buildReviewMessages({ kind: 'analysis', draft: DRAFT, jd: '要求 C++', profile: '会 C++' });
  const text = system.content;

  assert.match(text, /不是重写，而是审计/);
  assert.match(text, /不许改写草稿，不许给新建议，只指出问题/);
  assert.match(text, /引用草稿里的原话或 JD 里的原话/);
  assert.match(text, /不要为了显得有用而硬挑/);
  assert.match(text, /不要评价文笔、结构、语气/);

  // 三块输出都要在 prompt 里写清楚
  assert.match(text, /groundedness/);
  assert.match(text, /overreach/);
  assert.match(text, /missed/);
});

test('评审 prompt：把草稿、JD、画像一起给评审者，但**不给起草推理**', () => {
  const [, user] = buildReviewMessages({ kind: 'analysis', draft: DRAFT, jd: '要求 C++ 多线程', profile: '会 C++' });
  const text = user.content;

  assert.match(text, /【候选人的画像】/);
  assert.match(text, /【岗位 JD】/);
  assert.match(text, /待审草的岗位分析/);
  assert.match(text, /"summary": "方向对口"/, '要把草稿 JSON 原样带上');
});

test('评审 prompt：简历诊断要额外带上当前简历', () => {
  const [, user] = buildReviewMessages({
    kind: 'fit',
    draft: { summary: 'x', verdict: '改一改再投' },
    jd: '要求 C++',
    profile: '会 C++',
    resumeMarkdown: '# 示例同学\n- 一条经历',
  });
  assert.match(user.content, /【候选人当前的简历】/);
  assert.match(user.content, /一条经历/);
  assert.match(user.content, /简历诊断/);
});

test('解析：三类问题分别归类，数量封顶', () => {
  const review = parseReview(
    JSON.stringify({
      verdict: '需修正',
      unsupported: [{ claim: 'JD 写明硕士', why: 'JD 里没有这句' }],
      overreach: [{ claim: '主导了 RPC 框架', why: '画像写的是参与' }],
      missed: [{ requirement: '熟悉 Redis', why: '这是硬性要求但草稿没提' }],
    }),
  );

  assert.equal(review.verdict, '需修正');
  assert.equal(review.unsupported.length, 1);
  assert.equal(review.overreach.length, 1);
  assert.equal(review.missed.length, 1);
  assert.equal(review.total, 3);
});

test('自相矛盾：判「需修正」却一条问题都没列 → 按可用处理', () => {
  const review = parseReview('{"verdict":"需修正","unsupported":[],"overreach":[],"missed":[]}');
  assert.equal(review.verdict, '可用', '不能拿空问题吓人');
  assert.equal(review.total, 0);
});

test('认不出的 verdict 归为可用', () => {
  const review = parseReview('{"verdict":"看起来还行","unsupported":[{"claim":"甲","why":"乙"}]}');
  assert.equal(review.verdict, '可用');
});

test('空 claim / 空 requirement 被丢弃', () => {
  const review = parseReview(
    JSON.stringify({
      verdict: '需修正',
      unsupported: [{ claim: '', why: 'x' }],
      overreach: [{ claim: '有依据的强动词', why: '' }],
      missed: [{ requirement: '', why: 'y' }],
    }),
  );
  assert.equal(review.unsupported.length, 0);
  assert.equal(review.overreach.length, 1, 'claim 有就保留，why 空也能用');
  assert.equal(review.missed.length, 0);
});

test('没有 JSON 时抛错（调用方应当降级，而不是整次分析失败）', () => {
  assert.throws(() => parseReview('我觉得还行'), /没给 JSON/);
});