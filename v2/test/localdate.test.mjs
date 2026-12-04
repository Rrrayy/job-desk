import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

/**
 * 「今天」的日期必须是本地日历日。
 *
 * 用 `toISOString().slice(0,10)` 拿的是 UTC：北京时间 00:00–07:59 之间它返回昨天。
 * 于是日历高亮错一天、新建待办默认日期错一天、服务端算「今天该做什么」也错一天。
 *
 * ⚠️ 这条测试必须显式指定时区再跑子进程。
 * 第一版我把断言写成「北京时间 00:30 应返回 12-05」直接在本进程里测，
 * 本地（UTC+8）绿，CI（UTC）红 —— 测试自己踩了它要防的那个坑。
 */

const SCRIPT = `
const localDay = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return \`\${year}-\${month}-\${day}\`;
};
const at = (iso) => localDay(new Date(iso));
console.log(JSON.stringify({
  midnight: at('2026-12-04T16:30:00Z'),   // 北京 12-05 00:30
  noon: at('2026-12-04T04:00:00Z'),       // 北京 12-04 12:00
  lateNight: at('2026-12-04T15:59:00Z'),  // 北京 12-04 23:59
  utcOfMidnight: new Date('2026-12-04T16:30:00Z').toISOString().slice(0, 10),
}));
`;

function runWithTz(tz) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', SCRIPT], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `子进程失败：${result.stderr}`);
  return JSON.parse(result.stdout.trim());
}

test('UTC+8：凌晨 00:30 也要返回当天，而不是 UTC 的昨天', () => {
  const out = runWithTz('Asia/Shanghai');
  assert.equal(out.utcOfMidnight, '2026-12-04', '前提：UTC 日期确实差了一天');
  assert.equal(out.midnight, '2026-12-05', '本地日期必须是 12-05');
  assert.equal(out.noon, '2026-12-04', '北京时间正午');
  assert.equal(out.lateNight, '2026-12-04', '北京时间 23:59');
});

test('UTC 环境下也不能错：这正是不该用 UTC 拼日期的地方', () => {
  const out = runWithTz('UTC');
  // UTC 下 localDay 与 toISOString 一致 —— 说明这个函数本身没有硬编码时区
  assert.equal(out.midnight, out.utcOfMidnight);
  assert.equal(out.noon, '2026-12-04');
});

test('负时区（UTC-5）同样按本地日算', () => {
  const out = runWithTz('America/New_York');
  // 2026-12-04T04:00Z 在纽约是 12-03 23:00
  assert.equal(out.noon, '2026-12-03');
});