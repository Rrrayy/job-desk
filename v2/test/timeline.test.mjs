import test from 'node:test';
import assert from 'node:assert/strict';

import { channelAdvice, nextWindow, phaseFocus, recruitPhase } from '../core/timeline.mjs';

/**
 * 这套判断回答的是「我现在该投校招还是实习」，跟岗位质量无关，只跟时间和届别有关。
 * 搞错的代价很直接：2028 届的学生在 2026 年底去投 2027 届秋招，是白投。
 */

const TODAY = '2026-12-04T00:00:00Z';

test('2028 届在 2026-12：大三上，还有 18 个月', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  assert.equal(phase.code, 'junior-fall');
  assert.equal(phase.monthsLeft, 18);
  assert.match(phase.label, /日常实习期/);
});

test('阶段按离毕业的月数切换', () => {
  const at = (today) => recruitPhase({ graduationYear: 2028, today }).code;
  assert.equal(at('2027-09-01'), 'senior-fall', '大四上 = 秋招');
  assert.equal(at('2028-03-01'), 'senior-spring', '大四下 = 春招');
  assert.equal(at('2027-04-01'), 'junior-summer', '大三下 = 暑期实习');
  assert.equal(at('2026-03-01'), 'sophomore', '还早');
  assert.equal(at('2028-09-01'), 'graduated');
});

test('大三上该投实习，校招"还早"', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  const focus = phaseFocus(phase);
  const intern = focus.find((item) => item.channel === 'intern');
  const campus = focus.find((item) => item.channel === 'campus');
  assert.equal(intern.when, 'now');
  assert.equal(campus.when, 'later');
});

test('大四上该投校招，这是主战场', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: '2027-10-01' });
  const campus = phaseFocus(phase).find((item) => item.channel === 'campus');
  assert.equal(campus.when, 'now');
  assert.match(campus.text, /秋招/);
});

test('下一个窗口：2028 届在 2026-12 看到的是 2027-03 暑期实习', () => {
  const next = nextWindow({ graduationYear: 2028, today: TODAY });
  assert.equal(next.label, '暑期实习');
  assert.equal(next.at, '2027-03');
  assert.equal(next.monthsAway, 3);
});

test('窗口过了会顺延到下一个', () => {
  const next = nextWindow({ graduationYear: 2028, today: '2027-07-01' });
  assert.equal(next.label, '秋招正式批', '暑期实习和提前批都过了，下一个是秋招正式批');
});

test('实习：全年可投，除非已毕业', () => {
  const junior = recruitPhase({ graduationYear: 2028, today: TODAY });
  assert.equal(channelAdvice({ kind: 'intern', cohort: null }, { myCohort: 2028, phase: junior }).verdict, 'now');

  const graduated = recruitPhase({ graduationYear: 2028, today: '2028-09-01' });
  assert.equal(channelAdvice({ kind: 'intern', cohort: null }, { myCohort: 2028, phase: graduated }).verdict, 'no');
});

test('校招：届别不对直接 out', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  assert.equal(channelAdvice({ kind: 'campus', cohort: 2027 }, { myCohort: 2028, phase }).verdict, 'no');
  assert.equal(channelAdvice({ kind: 'campus', cohort: 2029 }, { myCohort: 2028, phase }).verdict, 'no');
});

test('校招：同届但窗口没开 = later，不是 now 也不是 no', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  const advice = channelAdvice({ kind: 'campus', cohort: 2028 }, { myCohort: 2028, phase });
  assert.equal(advice.verdict, 'later');
  assert.match(advice.reason, /窗口还没开/);
});

test('校招：同届且进入秋招期 = now', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: '2027-10-01' });
  assert.equal(channelAdvice({ kind: 'campus', cohort: 2028 }, { myCohort: 2028, phase }).verdict, 'now');
});

test('校招：没标届别 = unknown，不猜也不直接放行', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  const advice = channelAdvice({ kind: 'campus', cohort: null }, { myCohort: 2028, phase });
  assert.equal(advice.verdict, 'unknown');
  assert.match(advice.reason, /确认/);
});

test('真实场景：2026-12 的 2028 届，校招一条都投不了', () => {
  const phase = recruitPhase({ graduationYear: 2028, today: TODAY });
  const pool = [
    { kind: 'intern', cohort: null },
    { kind: 'intern', cohort: null },
    { kind: 'campus', cohort: 2027 },
    { kind: 'campus', cohort: 2028 },
    { kind: 'campus', cohort: null },
  ];
  const now = pool.filter((lead) => channelAdvice(lead, { myCohort: 2028, phase }).verdict === 'now');
  assert.equal(now.length, 2, '只有两条实习能投');
  assert.ok(now.every((lead) => lead.kind === 'intern'));
});