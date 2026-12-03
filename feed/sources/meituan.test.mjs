/**
 * 美团源的解析测试（5 条，规格 §9）。
 *
 * fixture 是**最小片段**（2 条卡片，不是整份响应）：把别人的响应整份签进仓库，
 * 等于在自己机器上建了一份招聘站镜像，而且整份 fixture 会让「站点改版」这件事
 * 在测试里永远是绿的。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import fixture from './__fixtures__/meituan-list.json' with { type: 'json' };
import * as meituan from './meituan.mjs';
import { toRecord } from '../normalize.mjs';

/** fixture 里的两张卡（深拷贝，避免某个用例改了影响下一个）。 */
function cards() {
  return JSON.parse(JSON.stringify(fixture.data.list));
}

describe('meituan · parseList', () => {
  it('① 解析出 2 条，jobId 取 jobUnionId（string），公司写常量「美团」', () => {
    const parsed = meituan.parseList(fixture);
    assert.equal(parsed.cards, 2);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.sourceId, 'meituan');
    assert.equal(parsed.glyphMisses, 0);
    assert.equal(parsed.rows[0].jobId, '4697320043');
    assert.equal(parsed.rows[0].company, '美团');
    assert.equal(parsed.rows[0].jobTitle, 'AI全栈工程师');
    assert.equal(parsed.rows[0].jobType, 2);
    assert.equal(parsed.rows[1].jobType, 3);
  });

  it('② detailUrl 逐字节等于实测形态（真浏览器渲染出过对应岗位名）', () => {
    assert.equal(
      meituan.detailUrl('4697320043'),
      'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
    );
    // 数字与字符串必须给出同一个结果（页面里的 jobUnionId 是 string）
    assert.equal(meituan.detailUrl('4697320043'), meituan.detailUrl(4697320043));
  });

  it('③ 多城市取第一个，其余丢（不新增字段）', () => {
    const parsed = meituan.parseList(fixture);
    assert.equal(parsed.rows[0].city, '北京市'); // cityList 有 4 个城市
    assert.equal(parsed.rows[1].city, '北京市'); // 只有 1 个
  });

  it('④ refreshTime(epoch ms) → ISO 8601', () => {
    const parsed = meituan.parseList(fixture);
    assert.equal(parsed.rows[0].postedAt, '2024-11-30T08:00:00.000Z');
    assert.equal(parsed.rows[1].postedAt, '2024-11-29T09:00:00.000Z');
    assert.ok(parsed.rows[0].postedAt.endsWith('Z'));
  });

  it('⑤ 薪资恒为空 ⇒ missingSalary 计数（该源没有薪资字段，是预期不是坏了）', () => {
    const parsed = meituan.parseList(fixture);
    assert.equal(parsed.rows[0].salary, '');
    const outcome = toRecord(parsed.rows[0], meituan);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.missingSalary, 1);
    assert.deepEqual(cards(), fixture.data.list);
  });

  it('⑥ kind 恒为 intern（filters.jobTypeAllow=[2] 保证留下来的都是实习）', () => {
    const parsed = meituan.parseList(fixture);
    assert.deepEqual(parsed.rows.map((row) => row.kind), ['intern', 'intern']);
    // fixture 第二条 jobType=3，parseList 仍如实打标；由 applyFilters 决定去留
    assert.equal(toRecord(parsed.rows[0], meituan).record.kind, 'intern');
  });
});
