/**
 * `check-feed-boundary` 的自测（9 条，规格 §8.1）。
 *
 * 门禁脚本也是产品的一部分：一条「写了但从不执行」的规则等于没有规则。
 * 这里对 R1–R6 各喂一段**故意越界**的源码（断言规则号与行号），
 * 再给 R5 一条**反例**（注释里写 cookie 不许红 —— 否则规则会被迫放宽），
 * R7 用临时目录造真模块，正例/反例各一条。
 *
 * 另有一组 R3 精确豁免测试：只有 `feed/emit.mjs` 写 `window.__JOB_FEED__=` 产物载荷
 * 那一行放行；换文件、换写法、夹带其它 window 用法都必须继续报 R3。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { auditSourceModule, scanFeedSource, validateSourceExports } from './check-feed-boundary.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tmpRoot = resolve(here, '../node_modules/.tmp/feed-boundary');

let seq = 0;

/** 往临时目录写一个模块，返回绝对路径。文件名带序号，避免同名模块命中 ESM cache。 */
function writeTempSource(filename, source) {
  mkdirSync(tmpRoot, { recursive: true });
  seq += 1;
  const dir = join(tmpRoot, `case-${process.pid}-${seq}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, filename);
  writeFileSync(file, source, 'utf-8');
  return file;
}

/** 一个「合格源」的模块源码（R7 正例）。 */
const GOOD_SOURCE = `
export const id = 'demo';
export const label = '演示源';
export const channel = '官网';
export const intervalHours = 2;
export const endpoints = [];
export const readOnlyEndpoints = [
  { method: 'POST', url: 'https://demo.example/api/list', readOnly: true,
    reason: '分页搜索接口；服务端无写入，同一 body 连发两次返回同一批数据' },
];
export const expect = { minRows: 1, minCompleteness: 0.8 };
export async function fetchJobs() { return { cards: 0, rows: [], glyphMisses: 0, sourceId: 'demo' }; }
`;

describe('check-feed-boundary · R1–R6 静态规则', () => {
  it('R1 网络 API 出现在 net.mjs 之外 → 红，并给出行号', () => {
    const source = `export function load() {\n  return fetch('https://x.example/a');\n}\n`;
    const hits = scanFeedSource('feed/normalize.mjs', source);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ rule: 'R1', line: 2 });
    expect(hits[0].why).toContain('network API outside feed/net.mjs');
  });

  it('R1 只有 feed/net.mjs 里允许 fetch（正例不该红）', () => {
    expect(scanFeedSource('feed/net.mjs', `const r = await fetch(url, {});\n`)).toEqual([]);
  });

  it('R2 在 io.mjs / net.mjs 之外 import node:fs → 红', () => {
    const source = `import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n`;
    const hits = scanFeedSource('feed/normalize.mjs', source);
    expect(hits.map((hit) => hit.rule)).toContain('R2');
    expect(hits[0].line).toBe(1);
  });

  it('R2 测试文件只额外豁免 node:test / node:assert/strict，node:fs 仍然红', () => {
    const okTest = `import test from 'node:test';\nimport assert from 'node:assert/strict';\n`;
    expect(scanFeedSource('feed/state.test.mjs', okTest)).toEqual([]);

    const badTest = `import { readFileSync } from 'node:fs';\n`;
    expect(scanFeedSource('feed/state.test.mjs', badTest).map((hit) => hit.rule)).toEqual(['R2']);
  });

  it('R3 浏览器全局（localStorage）→ 红', () => {
    const hits = scanFeedSource('feed/emit.mjs', `export function save() {\n  localStorage.setItem('a', 'b');\n}\n`);
    expect(hits.map((hit) => hit.rule)).toEqual(['R3']);
    expect(hits[0].line).toBe(2);
  });

  it('R3 正例：emit.mjs 的 window.__JOB_FEED__= 产物载荷行不红（真文件也过）', () => {
    // 单引号避免 ${…} 被测试自己的模板字符串插值；末尾是源码里的字面 \n 两字符。
    const payloadLine = '  const body = `window.__JOB_FEED__=${JSON.stringify(payload)};\\n`;';
    expect(scanFeedSource('feed/emit.mjs', `${payloadLine}\n`)).toEqual([]);

    const real = readFileSync(resolve(here, '../../feed/emit.mjs'), 'utf-8');
    expect(scanFeedSource('feed/emit.mjs', real).filter((hit) => hit.rule === 'R3')).toEqual([]);
  });

  it('R3 反例①：emit.mjs 里写 window.document 仍红（豁免不是「这个文件 window 随便用」）', () => {
    const hits = scanFeedSource('feed/emit.mjs', 'const node = window.document;\n');
    expect(hits.map((hit) => hit.rule)).toEqual(['R3']);
    expect(hits[0].why).toContain('browser global：window');
  });

  it('R3 反例②：其它 feed 文件写同一产物字符串仍红（豁免绑定文件路径）', () => {
    const payloadLine = '  const body = `window.__JOB_FEED__=${JSON.stringify(payload)};\\n`;';
    const hits = scanFeedSource('feed/sources/meituan.mjs', `${payloadLine}\n`);
    expect(hits.map((hit) => hit.rule)).toEqual(['R3']);
  });

  it('R3 反例③：emit.mjs 里换个变量名 / 夹带别的 window 用法都仍红（豁免绑定整行形状）', () => {
    const renamed = '  const payload = `window.__JOB_FEED__=${JSON.stringify(p)};\\n`;\n';
    expect(scanFeedSource('feed/emit.mjs', renamed).map((hit) => hit.rule)).toEqual(['R3']);

    const payloadLine = '  const body = `window.__JOB_FEED__=${JSON.stringify(payload)};\\n`;';
    const smuggled = `${payloadLine.slice(0, -1)} window.document;\n`;
    expect(scanFeedSource('feed/emit.mjs', smuggled).map((hit) => hit.rule)).toEqual(['R3']);
  });

  it('R3 豁免不影响 R1/R2/R5/R6：四条已知违规喂进去全部仍红', () => {
    const source = [
      `import { readFileSync } from 'node:fs';`,
      `const headers = { Authorization: 'Bearer secret' };`,
      `export function load() { return fetch(readFileSync('x') + headers.A + 'https://x.example/a'); }`,
      `export const request = { method: 'POST', url: 'https://x.example/a' };`,
      ``,
    ].join('\n');
    const hits = scanFeedSource('feed/sources/demo.mjs', source);
    expect(hits.map((hit) => hit.rule).sort()).toEqual(['R1', 'R2', 'R5', 'R6']);
  });

  it('R4 import 了 app/src 运行时模块 → 红；import type 放行', () => {
    const bad = `import { safeHref } from '../../app/src/lib/util';\n`;
    const hits = scanFeedSource('feed/normalize.mjs', bad);
    expect(hits.map((hit) => hit.rule)).toEqual(['R4']);

    const typeOnly = `import type { Application } from '../../app/src/types';\n`;
    expect(scanFeedSource('feed/normalize.mjs', typeOnly)).toEqual([]);
  });

  it('R5 凭据头字面量 → 红', () => {
    const source = `const headers = {\n  Authorization: 'Bearer secret',\n};\n`;
    const hits = scanFeedSource('feed/net.mjs', source);
    expect(hits.map((hit) => hit.rule)).toEqual(['R5']);
    expect(hits[0].line).toBe(2);
    expect(hits[0].why).toContain('credential header');
  });

  it('R5 反例：注释 / 文案里出现「cookie」这个词不许红', () => {
    const source = [
      `// 这个接口不需要 cookie，清空 cookie 打开内容相同`,
      `export const endpoints = [`,
      `  { urlPrefix: 'https://www.example.com/interns', reason: '未登录可见的公开列表页（清空 cookie 打开内容相同）' },`,
      `];`,
      ``,
    ].join('\n');
    expect(scanFeedSource('feed/sources/demo.mjs', source)).toEqual([]);
  });

  it('R6 留下 method:POST 但清空 readOnlyEndpoints → 红', () => {
    const source = [
      `export const readOnlyEndpoints = [];`,
      `export const request = {`,
      `  method: 'POST',`,
      `  url: 'https://demo.example/api/list',`,
      `};`,
      ``,
    ].join('\n');
    const hits = scanFeedSource('feed/sources/demo.mjs', source);
    expect(hits.map((hit) => hit.rule)).toEqual(['R6']);
    expect(hits[0].why).toBe('POST without readOnlyEndpoints entry');
  });
});

describe('check-feed-boundary · R7 源声明完整性（动态 import）', () => {
  it('R7 正例：导出齐全的源模块通过', async () => {
    const file = writeTempSource('good.mjs', GOOD_SOURCE);
    expect(await auditSourceModule(file)).toBeNull();
  });

  it('R7 反例：删掉 expect → 报 missing expect.minRows', async () => {
    const broken = GOOD_SOURCE.replace(/export const expect = \{[^}]*\};\n/, '');
    const file = writeTempSource('bad.mjs', broken);
    const problem = await auditSourceModule(file);
    expect(problem).toContain('expect.minRows');

    // 纯对象校验那一半也直接测（不依赖磁盘）
    expect(validateSourceExports({ id: 'x', label: 'y', channel: '官网', intervalHours: 2 }, 'x')).toContain('expect');
  });

  it('R7 import 失败本身也是一条最有价值的报错（语法错）', async () => {
    const file = writeTempSource('syntax-error.mjs', 'export const id = ;\n');
    const problem = await auditSourceModule(file);
    expect(problem).toContain('import 失败');
    rmSync(tmpRoot, { recursive: true, force: true });
  });
});
