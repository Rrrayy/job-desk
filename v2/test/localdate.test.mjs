import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * 「今天」的日期必须是本地日历日。
 *
 * 用 `toISOString().slice(0,10)` 拿的是 UTC：北京时间 00:00–07:59 之间它返回昨天。
 * 于是日历高亮错一天、新建待办默认日期错一天、服务端算「今天该做什么」也错一天。
 * 这个 bug 只在凌晨复现，白天怎么测都看不到 —— 所以单独钉一条测试。
 */

const localDay = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

test('凌晨 00:30 也要返回当天，而不是 UTC 的昨天', () => {
  // 北京时间 2026-12-05 00:30 == UTC 2026-12-04 16:30
  const date = new Date('2026-12-04T16:30:00Z');
  const utc = date.toISOString().slice(0, 10);
  assert.equal(utc, '2026-12-04', '前提：UTC 日期确实差了一天');
  assert.equal(localDay(date), '2026-12-05', '本地日期必须是 12-05');
});

test('正午、深夜都不出错', () => {
  assert.equal(localDay(new Date('2026-12-04T04:00:00Z')), '2026-12-04', '北京时间正午');
  assert.equal(localDay(new Date('2026-12-04T15:59:00Z')), '2026-12-04', '北京时间 23:59');
});