import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';
import { markdownToDocx } from '../core/docx.mjs';
import { findBrowser } from '../core/pdf-print.mjs';

/**
 * 「我的简历」：最多 5 份，导入 / 编辑 / 导出。
 *
 * 这一层的价值在边界：到上限怎么拒绝、导入失败怎么说话、导出是不是真的给出文件。
 */

async function withServer(run) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-mine-'));
  mkdirSync(join(dir, 'leads'), { recursive: true });
  writeFileSync(join(dir, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 0, leads: [] }), 'utf8');

  const originalLog = console.log;
  console.log = () => {};
  const { server, address } = await startServer({ port: 0, logFile: join(dir, 'events.jsonl'), dataDir: dir });
  try {
    return await run({ base: address, dir });
  } finally {
    console.log = originalLog;
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const post = (base, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('我的简历：初始是空的，上限 5', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/mine`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.used, 0);
    assert.equal(data.limit, 5);
    assert.deepEqual(data.resumes, []);
  });
});

test('我的简历：新增 / 改标题 / 改正文 / 删除', async () => {
  await withServer(async ({ base }) => {
    const added = await post(base, '/api/resume/mine', { title: '后端版', markdown: '# 示例同学\n\n## 项目经历\n- 甲' });
    assert.equal(added.status, 200);
    const { resume } = await added.json();
    assert.equal(resume.title, '后端版');
    assert.equal((await (await fetch(`${base}/api/resume/mine`)).json()).used, 1);

    const updated = await post(base, '/api/resume/mine/update', { id: resume.id, title: '后端版 v2', markdown: '# 改过了' });
    assert.equal(updated.status, 200);
    const after = await updated.json();
    assert.equal(after.resume.title, '后端版 v2');
    assert.match(after.resume.markdown, /改过了/);

    const removed = await post(base, '/api/resume/mine/delete', { id: resume.id });
    assert.equal(removed.status, 200);
    assert.equal(removed.status === 200 ? (await removed.json()).used : -1, 0);
  });
});

test('我的简历：到 5 份上限时报 409，并指出该删哪份', async () => {
  await withServer(async ({ base }) => {
    for (let i = 1; i <= 5; i += 1) {
      const res = await post(base, '/api/resume/mine', { title: `第 ${i} 份`, markdown: `# 甲 ${i}` });
      assert.equal(res.status, 200, `第 ${i} 份应该能存进去`);
    }

    const sixth = await post(base, '/api/resume/mine', { title: '第六份', markdown: '# 乙' });
    assert.equal(sixth.status, 409, '第 6 份必须被拒');
    const body = await sixth.json();
    assert.match(body.error, /最多只能存 5 份/);
    assert.ok(body.oldest?.title, '要指出哪份最久没改，方便用户删');

    // 删一份之后又能加
    const list = await (await fetch(`${base}/api/resume/mine`)).json();
    await post(base, '/api/resume/mine/delete', { id: list.resumes[0].id });
    const again = await post(base, '/api/resume/mine', { title: '第六份', markdown: '# 乙' });
    assert.equal(again.status, 200);
  });
});

test('导入：md / html / docx 都能转成 markdown；不认识的后缀明确拒绝', async () => {
  await withServer(async ({ base }) => {
    const md = await post(base, '/api/resume/import', {
      name: 'a.md',
      data: Buffer.from('# 示例同学\n\n- 甲').toString('base64'),
    });
    assert.equal(md.status, 200);
    assert.equal((await md.json()).format, 'md');

    const html = await post(base, '/api/resume/import', {
      name: 'b.html',
      data: Buffer.from('<h1>示例同学</h1><ul><li>项目 A</li></ul>').toString('base64'),
    });
    assert.equal(html.status, 200);
    const htmlBody = await html.json();
    assert.match(htmlBody.markdown, /# 示例同学/);
    assert.match(htmlBody.notice, /HTML 只保留/, '要如实说明保真度');

    const docxBuffer = markdownToDocx('# 示例同学\n\n## 项目经历\n- 甲');
    const docx = await post(base, '/api/resume/import', { name: 'c.docx', data: docxBuffer.toString('base64') });
    assert.equal(docx.status, 200);
    assert.match((await docx.json()).markdown, /示例同学/);

    const bad = await post(base, '/api/resume/import', { name: 'd.xlsx', data: Buffer.from('x').toString('base64') });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /不支持的文件类型/);
  });
});

test('导入：空文件 / 没有内容 都给出人话', async () => {
  await withServer(async ({ base }) => {
    const empty = await post(base, '/api/resume/import', { name: 'a.md', data: '' });
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /没有收到文件内容/);

    // base64 解出来是空 buffer 的情形：同样要拒绝，不能存一份空简历
    const zero = await post(base, '/api/resume/import', { name: 'b.md', data: '====' });
    assert.equal(zero.status, 400);
  });
});

test('导出：md / html / docx 返回真实文件，带下载头', async () => {
  await withServer(async ({ base }) => {
    const { resume } = await (await post(base, '/api/resume/mine', { title: '导出用', markdown: '# 示例\n\n- 一条' })).json();

    for (const [format, expectMime] of [
      ['md', 'text/markdown'],
      ['html', 'text/html'],
      ['docx', 'application/vnd.openxmlformats-officedocument'],
    ]) {
      const res = await post(base, '/api/resume/export', { id: resume.id, format });
      assert.equal(res.status, 200, `${format} 导出失败：${await res.clone().text()}`);
      assert.match(String(res.headers.get('content-type')), new RegExp(expectMime.replace(/[/.]/g, '\\$&')));
      assert.match(String(res.headers.get('content-disposition')), /attachment/);
      const buffer = Buffer.from(await res.arrayBuffer());
      // md 只有十几字节，门槛按最小可信值来
      assert.ok(buffer.length > 5, `${format} 应该有内容（实际 ${buffer.length} 字节）`);
    }
  });
});

test('导出：内容为空或格式不支持时 400', async () => {
  await withServer(async ({ base }) => {
    const noContent = await post(base, '/api/resume/export', { markdown: '   ', format: 'md' });
    assert.equal(noContent.status, 400);

    const badFormat = await post(base, '/api/resume/export', { markdown: '# 甲', format: 'rtf' });
    assert.equal(badFormat.status, 400);
    assert.match((await badFormat.json()).error, /不支持的导出格式/);
  });
});

test('导出 PDF：本机有浏览器时产出真正的 PDF；没有时明确报错', async (t) => {
  const browser = findBrowser();
  if (!browser) {
    // 没浏览器的机器（例如 CI）上，要验的是「明确报错」而不是静默失败
    await withServer(async ({ base }) => {
      const res = await post(base, '/api/resume/export', { markdown: '# 示例', format: 'pdf' });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /需要本机有 Edge 或 Chrome/);
    });
    t.diagnostic('没有浏览器，只验证了报错路径');
    return;
  }

  await withServer(async ({ base }) => {
    const res = await post(base, '/api/resume/export', { markdown: '# 示例同学\n\n## 项目经历\n- 甲', format: 'pdf' });
    assert.equal(res.status, 200, await res.clone().text());
    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(buffer.subarray(0, 5).toString('latin1'), '%PDF-', '要真的是 PDF');
    assert.ok(buffer.length > 5000, '不能只返回一个空壳');
  });
});
test('版式：接口能列出版式清单，导出按简历自己的版式走', async () => {
  await withServer(async ({ base }) => {
    const layouts = await (await fetch(`${base}/api/resume/layouts`)).json();
    assert.equal(layouts.layouts.length, 4, '三个投递向 + 一个展示向');
    assert.ok(layouts.layouts.some((item) => item.key === 'sidebar' && item.atsSafe === false), '双栏要标 ATS 慎用');
    assert.ok(layouts.layouts.some((item) => item.key === 'clean'), '要包含简洁单栏');

    const added = await (await post(base, '/api/resume/mine', {
      title: '双栏版',
      markdown: '# 示例同学\n\n## 项目经历\n### 甲\n- 一条',
      layout: 'sidebar',
    })).json();
    assert.equal(added.resume.layout, 'sidebar');

    const html = await post(base, '/api/resume/export', { id: added.resume.id, format: 'html', inline: true });
    assert.equal(html.status, 200);
    assert.match(String(html.headers.get('content-type')), /text\/html/);
    assert.match(await html.text(), /layout-sidebar/);

    // 改版式
    await post(base, '/api/resume/mine/update', { id: added.resume.id, layout: 'onepage' });
    const detail = await (await fetch(`${base}/api/resume/mine/one?id=${added.resume.id}`)).json();
    assert.equal(detail.layout, 'onepage');
  });
});

test('版式：非法版式不写入（回落经典单栏）', async () => {
  await withServer(async ({ base }) => {
    const added = await (await post(base, '/api/resume/mine', {
      title: '甲', markdown: '# 甲', layout: '乱写的版式',
    })).json();
    assert.equal(added.resume.layout, 'classic', '不认识的版式要回落到默认');
  });
});