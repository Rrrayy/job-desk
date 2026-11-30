/**
 * 告警判定的测试（`judgeAlerts` / `judgeJobTypeDrift`）。
 *
 * 这两条告警之前是**每轮都响**的（`filtered > 15` 的绝对阈值 + 对每个关键词都断言 `jobType`），
 * 结果是「狼来了」：第一次看会紧张，第三次就不看了，真出事那次也不会看。
 * 判据改成条件触发后，必须有一条测试钉住**今天的真实数字不许响** ——
 * 否则某次「顺手调一下」就会把它改回常驻噪声，而没人会发现。
 *
 * 纯函数测试：不建临时目录、不 mock 时钟、不发请求。`cli.mjs` 的主流程挂在
 * `io.isMainModule()` 后面，所以 import 它不会真的跑一轮。
 *
 * ⚠ 这些数字是 2026-11-30 真跑的量：`cards=39 jobType2=22 kept=4 filteredSocial=17 filtered=18`。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { judgeAlerts } from './cli.mjs';
import { judgeJobTypeDrift } from './sources/meituan.mjs';

/** 美团的原始列表项（只需要 jobType 参与判定）。 */
const intern = (id) => ({ jobUnionId: id, jobType: 2 });
const social = (id) => ({ jobUnionId: id, jobType: 3 });

describe('cli · judgeAlerts（FILTER_SUSPECT 只在 kept=0 时响）', () => {
  it('① 今天的真实数（jobType2=22 kept=4 filtered=18）⇒ 不报（这是防回归的关键一条）', () => {
    const alerts = judgeAlerts({ jobType2: 22, kept: 4, filtered: 18 });
    assert.equal(alerts.filterSuspect, false);
    assert.equal(alerts.text, null);
  });

  it('② 有 22 条实习岗进来但一条没留下 ⇒ 报', () => {
    const alerts = judgeAlerts({ jobType2: 22, kept: 0, filtered: 22 });
    assert.equal(alerts.filterSuspect, true);
    assert.match(alerts.text, /有 22 条实习岗进来、kept=0/);
  });

  it('③ 只进来 2 条实习且都没留下 ⇒ 不报（样本太小，说明不了白名单有问题）', () => {
    assert.equal(judgeAlerts({ jobType2: 2, kept: 0, filtered: 2 }).filterSuspect, false);
  });

  it('④ 留下 1 条就是不报（kept >= 1 一律不报，filtered 多大都算设计选择）', () => {
    assert.equal(judgeAlerts({ jobType2: 22, kept: 1, filtered: 21 }).filterSuspect, false);
    // 边界：filtered 大到离谱也不报 —— 只要 kept >= 1
    assert.equal(judgeAlerts({ jobType2: 100, kept: 1, filtered: 99 }).filterSuspect, false);
  });
});

describe('meituan · judgeJobTypeDrift（只对 expectIntern 的批次断言）', () => {
  it('⑤ expectIntern:true 的批次混入 1 条社招 ⇒ 报 drift；expectIntern:false 的批次 17/20 社招 ⇒ 不报', () => {
    const shouldAllBeIntern = [intern('1'), intern('2'), intern('3'), social('4')];
    const drifted = judgeJobTypeDrift(shouldAllBeIntern, true);
    assert.equal(drifted.drift, true);
    assert.equal(drifted.social, 1);
    assert.equal(drifted.total, 4);

    // 「后端」那批：实测 17/20 是社招 —— 设计上就该混，报 drift 是噪声
    const mixed = [...Array.from({ length: 17 }, (_, i) => social(`s${i}`)), ...Array.from({ length: 3 }, (_, i) => intern(`i${i}`))];
    const quiet = judgeJobTypeDrift(mixed, false);
    assert.equal(quiet.drift, false);
    assert.equal(quiet.social, 17);
    assert.equal(quiet.total, 20);

    // 反向：同样这批数据，若错标成 expectIntern:true，就该报（证明上面那条不是永假）
    assert.equal(judgeJobTypeDrift(mixed, true).drift, true);
  });
});
