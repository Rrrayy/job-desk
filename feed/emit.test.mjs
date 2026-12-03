/**
 * emit.mjs 的测试（8 条，规格 §9）。
 *
 * 临时目录放在 `<repo>/feed-out/.tmp/...` 下：feed-out 已被 .gitignore 忽略，
 * 而且它是产物的老家，测试不去碰仓库里别的地方。每个用例自己先删后建，
 * 所以重复跑、乱序跑都不会因为「上一次留下的文件」而假绿/假红。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CSV_HEADERS, JOB_FEED_FIELDS, appendCsv, csvHeaderLine, toCsvRow, writeJobFeed } from './emit.mjs';
import { ensureDir, joinPath, readText, removeDir, resolveOut } from './io.mjs';

/** 一条样本记录（`appliedAt` 是 seen 里的 firstSeenDate，不是「现在」）。 */
function sampleRecord(overrides = {}) {
  return {
    company: '美团',
    jobTitle: 'AI全栈工程师',
    city: '北京市',
    salary: '',
    url: 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
    channel: '官网',
    appliedAt: '2026-11-30',
    ...overrides,
  };
}

/**
 * 干净的临时目录。
 * @param {string} name
 * @returns {string}
 */
function freshDir(name) {
  const dir = joinPath(resolveOut(), '.tmp', name);
  removeDir(dir);
  ensureDir(dir);
  return dir;
}

/** 把 CSV 文本切行（去掉 BOM 与末尾空行）。 */
function linesOf(text) {
  return text.replace(/^\uFEFF/, '').trimEnd().split('\n');
}

describe('emit · 表头', () => {
  it('① CSV_HEADERS 是 7 列', () => {
    assert.equal(CSV_HEADERS.length, 7);
    assert.deepEqual(CSV_HEADERS, ['公司', '岗位', '城市', '薪资', '链接', '来源', '投递日期']);
  });

  it('② csvHeaderLine() 逐字节等于「公司,岗位,城市,薪资,链接,来源,投递日期」', () => {
    assert.equal(csvHeaderLine(), '公司,岗位,城市,薪资,链接,来源,投递日期');
  });
});

describe('emit · 字段编码', () => {
  it('③ 含逗号的字段被双引号包裹', () => {
    const row = toCsvRow(sampleRecord({ company: '美团,北京' }));
    assert.equal(row, '"美团,北京",AI全栈工程师,北京市,,https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043,官网,2026-11-30');
    assert.ok(row.startsWith('"美团,北京"'));
  });

  it('④ 含双引号的字段：内部 " → ""，整体再包一层引号', () => {
    const row = toCsvRow(sampleRecord({ jobTitle: '后端"初级"实习' }));
    assert.ok(row.includes('"后端""初级""实习"'));
    assert.equal(row.split(',')[1], '"后端""初级""实习"');
  });
});

describe('emit · 追加写', () => {
  it('⑤ 首次创建的文件首行带 BOM', () => {
    const dir = freshDir('emit-bom');
    const { file } = appendCsv(dir, '2026-11-30', [sampleRecord()]);
    const text = readText(file);
    assert.ok(text.startsWith('\uFEFF'));
    assert.ok(text.startsWith('\uFEFF公司,岗位,城市,薪资,链接,来源,投递日期\n'));
    removeDir(dir);
  });

  it('⑥ 第一次 appendCsv：写表头 + N 行', () => {
    const dir = freshDir('emit-first');
    const records = [sampleRecord(), sampleRecord({ jobTitle: '大数据开发实习生' })];
    const { file, appended } = appendCsv(dir, '2026-11-30', records);
    const lines = linesOf(readText(file));
    assert.equal(appended, 2);
    assert.equal(lines.length, 1 + 2);
    assert.equal(lines[0], '公司,岗位,城市,薪资,链接,来源,投递日期');
    assert.equal(lines[2].split(',')[1], '大数据开发实习生');
    removeDir(dir);
  });

  it('⑦ 第二次 appendCsv：只追加，表头不再写（行数 = 1 + N + M）', () => {
    const dir = freshDir('emit-append');
    const first = appendCsv(dir, '2026-11-30', [sampleRecord(), sampleRecord({ jobTitle: '运维研发实习生' })]);
    appendCsv(dir, '2026-11-30', [sampleRecord({ jobTitle: '数据科学实习生' })]);
    const lines = linesOf(readText(first.file));

    assert.equal(lines.length, 1 + 2 + 1);
    assert.equal(lines[0], '公司,岗位,城市,薪资,链接,来源,投递日期');
    assert.equal(lines.filter((line) => line.startsWith('公司,岗位')).length, 1);
    removeDir(dir);
  });

  it('⑧ appliedAt 只取 record 里的值：同一批记录隔天再写，日期仍是记录里的日期', () => {
    // 函数内不读 Date.now() ⇒ 用固定记录断言输出字符串就够了；
    // 这条是「投递日期写成今天 ⇒ 每天多一行」那个事故的唯一钉子。
    const record = sampleRecord({ appliedAt: '2026-11-30' });
    assert.equal(toCsvRow(record).split(',')[6], '2026-11-30');

    const dir = freshDir('emit-date');
    const { file } = appendCsv(dir, '2026-12-31', [record]);
    const lines = linesOf(readText(file));
    assert.equal(lines[1].split(',')[6], '2026-11-30');
    removeDir(dir);
  });
});

describe('emit · job-feed.js 字段契约（网页按位置解析）', () => {
  /** 旧快照的第 7 列位置，逐字节钉死。 */
  const OLD_FIELDS = ['company', 'jobTitle', 'city', 'salary', 'url', 'channel', 'appliedAt'];

  it('⑨ JOB_FEED_FIELDS 只能扩为 8 列：前 7 列不变，kind 追加在末尾', () => {
    assert.equal(JOB_FEED_FIELDS.length, 8);
    assert.deepEqual(JOB_FEED_FIELDS.slice(0, 7), OLD_FIELDS);
    assert.equal(JOB_FEED_FIELDS[7], 'kind');
    assert.equal(new Set(JOB_FEED_FIELDS).size, 8);
  });

  it('⑩ writeJobFeed：前 7 列与旧文件逐项一致；旧记录没有 kind 时第 8 列为空串', () => {
    const dir = freshDir('emit-feed-fields');
    const modern = sampleRecord({ appliedAt: '2026-11-30', kind: 'intern' });
    const legacy = sampleRecord({ appliedAt: '2026-12-01' });
    delete legacy.kind; // 模拟旧快照 / 未打标的源

    const out = writeJobFeed(dir, [modern, legacy], { generatedAt: '2026-12-03T00:00:00.000Z' });
    const text = readText(out.file);
    const payload = JSON.parse(
      text.trim().replace(/^window\.__JOB_FEED__=/, '').replace(/;$/, ''),
    );

    assert.equal(out.count, 2);
    assert.ok(out.bytes > 0);
    assert.deepEqual(payload.fields, JOB_FEED_FIELDS);
    assert.equal(payload.total, 2);
    assert.deepEqual(payload.jobs[0], [
      '美团',
      'AI全栈工程师',
      '北京市',
      '',
      'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
      '官网',
      '2026-11-30',
      'intern',
    ]);
    // 关键兼容点：旧记录写出的前 7 列与加字段之前逐字节相同，末尾只多一个空串
    assert.deepEqual(payload.jobs[1].slice(0, 7), [
      '美团',
      'AI全栈工程师',
      '北京市',
      '',
      'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
      '官网',
      '2026-12-01',
    ]);
    assert.equal(payload.jobs[1][7], '');
    assert.equal(payload.jobs[1].length, 8);
    removeDir(dir);
  });
});
