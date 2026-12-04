import test from 'node:test';
import assert from 'node:assert/strict';

import { GATE_STATUS, MATCH_STATUS, VERDICTS, blockingGates, buildAnalyzeMessages, parseAnalysis } from '../core/analyze.mjs';

/**
 * AI 岗位分析：prompt 结构与解析容错。
 *
 * 这里测的不是「模型说得对不对」（那要靠真实调用），
 * 而是「我们的约束有没有写进 prompt」和「模型乱来时我们怎么兜」。
 */

const LEAD = {
  company: '某芯片公司',
  title: '编译工具链工程师',
  city: '上海',
  salary: '25-40K/月',
  kind: 'campus',
  cohort: 2027,
  url: 'https://example.com/job/1',
};

test('prompt 里必须明确禁止裸分数、要求单列硬门槛', () => {
  const messages = buildAnalyzeMessages({ lead: LEAD, jd: '要求硕士及以上，熟悉 C++', profile: '本科，C++，Linux' });
  const system = messages[0].content;

  assert.match(system, /不要输出百分比、分数、等级/);
  assert.match(system, /硬门槛（学历、届别、工作年限、地点、必备证书、语言）单独列/);
  assert.match(system, /禁止/);

  // 状态取值必须全部列出，模型才知道只能从这里选
  for (const status of MATCH_STATUS) assert.match(system, new RegExp(status));
  for (const status of GATE_STATUS) assert.match(system, new RegExp(status));
  for (const verdict of VERDICTS) assert.match(system, new RegExp(verdict));

  const user = messages[1].content;
  assert.match(user, /【我的画像】/);
  assert.match(user, /【岗位】/);
  assert.match(user, /某芯片公司/);
  assert.match(user, /2027 届/);
});

test('没有 JD 正文时，要明确告知「只能看标题」这个局限', () => {
  const messages = buildAnalyzeMessages({ lead: LEAD, jd: '', profile: 'x' });
  assert.match(messages[1].content, /没有抓到 JD 正文/);
});

test('画像为空时，prompt 里要写明「一律记未提供」', () => {
  const messages = buildAnalyzeMessages({ lead: LEAD, jd: 'x', profile: '' });
  assert.match(messages[1].content, /画像为空/);
});

test('解析正常结果', () => {
  const content = JSON.stringify({
    summary: '门槛不符，先别投',
    verdict: '暂不建议投递',
    gates: [{ item: '硕士及以上', status: '未满足', note: 'JD 写明硕士' }],
    matrix: [
      { requirement: 'C++ 多线程', weight: '核心', evidence: '画像：epoll + 线程池', status: '已匹配', next: '' },
      { requirement: '编译器后端', weight: '核心', evidence: '未提供', status: '真实缺口', next: '补一个 LLVM pass' },
    ],
    fixes: [{ kind: '补能力', action: '用 LLVM 写一个常量折叠 pass' }],
    strategy: '等硕士门槛放宽或换本科生通道再投',
  });

  const analysis = parseAnalysis(content);
  assert.equal(analysis.verdict, '暂不建议投递');
  assert.equal(analysis.gates.length, 1);
  assert.equal(analysis.matrix.length, 2);
  assert.equal(analysis.matrix[1].evidence, '未提供');
  assert.equal(analysis.fixes[0].kind, '补能力');

  // 有硬门槛未满足 → 上层应该能据此拦住
  assert.equal(blockingGates(analysis).length, 1);
});

test('模型包了 ```json 也要能解析', () => {
  const analysis = parseAnalysis('```json\n{"summary":"方向对口","verdict":"建议投递"}\n```');
  assert.equal(analysis.verdict, '建议投递');
  assert.equal(analysis.summary, '方向对口');
});

test('认不出的状态降级成「待确认」，不装成确定', () => {
  const analysis = parseAnalysis(
    JSON.stringify({
      summary: '拿不准',
      verdict: '看起来还行',
      gates: [{ item: '学历', status: '大概可以' }],
      matrix: [{ requirement: 'Go', status: '也许会' }],
      fixes: [{ kind: '瞎写', action: '学 Go' }],
    }),
  );

  assert.equal(analysis.verdict, '谨慎投递', '认不出的结论要给最保守的那个');
  assert.equal(analysis.gates[0].status, '待确认');
  assert.equal(analysis.matrix[0].status, '待确认');
  assert.equal(analysis.fixes[0].kind, '补证据', '认不出的补强类型要有默认值');
});

test('连 summary 都没有 → 抛错，不返回半成品', () => {
  assert.throws(() => parseAnalysis('{"verdict":"建议投递"}'), /summary 为空/);
  assert.throws(() => parseAnalysis('模型说：我觉得还行'), /没给 JSON/);
});

test('数量上限：门槛 8 / 矩阵 12 / 补强 5', () => {
  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const analysis = parseAnalysis(
    JSON.stringify({
      summary: '超量输入',
      verdict: '谨慎投递',
      gates: many(20, (i) => ({ item: `门槛${i}`, status: '待确认' })),
      matrix: many(30, (i) => ({ requirement: `要求${i}`, status: '待确认' })),
      fixes: many(20, (i) => ({ kind: '补证据', action: `动作${i}` })),
    }),
  );

  assert.equal(analysis.gates.length, 8);
  assert.equal(analysis.matrix.length, 12);
  assert.equal(analysis.fixes.length, 5);
});

test('空字段被丢弃，不产生空行', () => {
  const analysis = parseAnalysis(
    JSON.stringify({
      summary: '有结论',
      verdict: '建议投递',
      gates: [{ item: '', status: '已满足' }],
      matrix: [{ requirement: '', status: '已匹配' }],
      fixes: [{ kind: '调整表达', action: '' }],
    }),
  );
  assert.equal(analysis.gates.length, 0);
  assert.equal(analysis.matrix.length, 0);
  assert.equal(analysis.fixes.length, 0);
});