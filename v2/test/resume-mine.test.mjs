import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';
import { MAX_RESUMES } from '../core/resume-store.mjs';
import { markdownToDocx } from '../core/docx.mjs';
import { findBrowser } from '../core/pdf-print.mjs';
import { extractPdfText } from '../core/pdf-text.mjs'; // 验证新版 PDF 保留中文字层。

/**
 * 「我的简历」：最多 MAX_RESUMES 份（R3 从 5 提到 20），导入 / 编辑 / 导出。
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

test('旧简历迁入表单后保留 ID 和原文，旧窗口保存时返回冲突',async()=>{
	await withServer(async({base})=>{
		const markdown='# 示例同学\n\n## 自定义研究\n### 原始条目\n- 自定义成果'; // 模拟旧版本保存的数据。
		const {resume}=await (await post(base,'/api/resume/mine',{title:'迁移用',markdown})).json(); // 通过旧入口创建简历。
		const route='/api/resume/mine/one?id='+resume.id; // 重新读取同一个档案。
		const editable=await (await fetch(base+route)).json(); // 获取表单和备查原文。
		assert.equal(editable.document.sections[0].title,'自定义研究'); // 自定义章节进入表单。
		editable.document.sections[0].items[0].details='改过的成果'; // 修改可识别条目。
		const edit={id:resume.id,document:editable.document,expectedUpdatedAt:resume.updatedAt}; // 模拟第一次确认保存。
		assert.equal((await post(base,'/api/resume/mine/update',edit)).status,200); // 对原 ID 完成迁移。
		assert.equal((await post(base,'/api/resume/mine/update',edit)).status,409); // 拒绝覆盖已变更的档案。
		const restored=await (await fetch(base+route)).json(); // 模拟刷新后重新打开。
		assert.equal(restored.originalMarkdown,markdown); // 原始文字可以逐字核对。
		assert.match(restored.markdown,/改过的成果/); // 兼容接口匹配当前内容。
	});
});

test('结构化预览与 PDF 共用排版，中文长简历能在两页读回',async(t)=>{
	if(!findBrowser()) return t.skip('需要 Edge 或 Chrome'); // 没有浏览器时报告跳过。
	await withServer(async({base})=>{
		const sample={personal:{name:'中文验收简历',target:'后端开发'},sections:[{title:'项目经历',items:[]}]}; // 确定性纸面数据。
		for(const count of [3,22]){
			sample.sections[0].items=Array.from({length:count},(_,index)=>({title:'独立项目 '+(index+1),meta:'2026.12',details:'实现事件扫描与状态持久化。\n中文验收要点 '+(index+1)})); // 隔离单页和双页边界。
			const input={document:sample,layout:'clean'}; // 两种输出使用同一个编辑快照。
			const preview=await post(base,'/api/resume/export',{...input,format:'html',inline:true}); // 从工作台入口获得预览。
			assert.match(await preview.text(),/中文验收简历/); // HTML 保留中文。
			const response=await post(base,'/api/resume/export',{...input,format:'pdf'}); // 用相同数据实际调用本机浏览器打印。
			assert.equal(response.status,200); // 确认返回真正的导出文件。
			const pdf=Buffer.from(await response.arrayBuffer()); // 读取二进制并校验页数。
			const pages=(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)??[]).length; // PDF 页字典不包含页树对象。
			assert.equal(pages,count===3?1:2); // 防止产生空白页。
			const extracted=extractPdfText(pdf); // 读取可复制的 PDF 正文。
			if(!/[\u4e00-\u9fff]/u.test(extracted.text)) return t.skip('本机没有可用的中文 PDF 字体'); // 识别缺失中文字体的执行环境。
			assert.match(extracted.text,/中文验收简历/); // 中文姓名保持可提取。
			assert.ok(extracted.text.includes('中文验收要点 '+count)); // 最后一页末尾内容也被打印。
			if(count===3){
				const eof=pdf.lastIndexOf('%%EOF'); // 在文件结尾前加入合法 PDF 注释，不移动既有对象。
				assert.ok(eof>0); // 保证保留原有交叉引用。
				const comments=Buffer.from(('% '+'.'.repeat(76)+'\n').repeat(9200)); // 模拟约 700 KB 的真实上传体积。
				const upload=Buffer.concat([pdf.subarray(0,eof),comments,pdf.subarray(eof)]); // 使用可提取文字的有效 PDF。
				const imported=await post(base,'/api/resume/import',{name:'大文件简历.pdf',data:upload.toString('base64')}); // 超过旧请求限制仍可导入。
				assert.equal(imported.status,200); // 返回核对内容。
				assert.match((await imported.json()).markdown,/中文验收简历/); // 正文确实读出。
			}
		}
	});
});

test(`我的简历：初始是空的，上限 ${MAX_RESUMES}`, async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/resume/mine`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.used, 0);
    assert.equal(data.limit, MAX_RESUMES);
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

test(`我的简历：到 ${MAX_RESUMES} 份上限时报 409，并指出该删哪份`, async () => {
  await withServer(async ({ base }) => {
    for (let i = 1; i <= MAX_RESUMES; i += 1) {
      const res = await post(base, '/api/resume/mine', { title: `第 ${i} 份`, markdown: `# 甲 ${i}` });
      assert.equal(res.status, 200, `第 ${i} 份应该能存进去`);
    }

    const over = await post(base, '/api/resume/mine', { title: '超出的那份', markdown: '# 乙' });
    assert.equal(over.status, 409, `第 ${MAX_RESUMES + 1} 份必须被拒`);
    const body = await over.json();
    assert.match(body.error, new RegExp(`最多只能存 ${MAX_RESUMES} 份`));
    assert.ok(body.oldest?.title, '要指出哪份最久没改，方便用户删');

    // 归档一份后可新增，满额时恢复会明确提示。
    const list = await (await fetch(`${base}/api/resume/mine`)).json();
	const id=list.resumes[0].id; // 选择一份旧简历腾出在用名额。
	const archived=await (await post(base,'/api/resume/mine/archive',{id})).json(); // 保留旧稿内容。
	assert.equal(archived.used,MAX_RESUMES-1); // 归档不占在用名额。
	assert.equal(archived.archived[0].id,id); // 可随时到归档查看。
    const again = await post(base, '/api/resume/mine', { title: '超出的那份', markdown: '# 乙' });
    assert.equal(again.status, 200);
	assert.equal((await post(base,'/api/resume/mine/unarchive',{id})).status,409); // 满额时先腾位置。
	const trashed=await (await post(base,'/api/resume/mine/delete',{id})).json(); // 归档也可以移入回收站。
	assert.equal(trashed.trash[0].id,id); // 原归档记录仍可恢复。
	const restored=await (await post(base,'/api/resume/mine/restore',{id})).json(); // 满额不影响恢复到归档。
	assert.equal(restored.archived[0].id,id); // 恢复到删除前的位置。
	assert.equal(restored.used,MAX_RESUMES); // 在用计数保持原值。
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

test('简历导入超限返回可读 413，普通接口仍使用小请求额度',async()=>{
	await withServer(async({base})=>{
		const route='/api/resume/import'; // 使用浏览器同一入口。
		for(const size of [12*1024*1024+1,13*1024*1024]){
			const response=await post(base,route,{name:'超限.pdf',data:Buffer.alloc(size).toString('base64')}); // 分别触发文件上限和请求体上限。
			assert.equal(response.status,413); // 连接仍能收到错误响应。
			assert.match((await response.json()).error,/不能超过 12 MB/); // 页面可显示具体原因。
		}
		const ordinary=await post(base,'/api/profile/editor',{value:{notes:'A'.repeat(300*1024)}}); // 与简历无关的接口仍使用通用小请求上限。
		assert.equal(ordinary.status,413); // 保留普通请求的上限。
		assert.equal((await fetch(base+'/api/ping')).status,200); // 拒绝大文件后服务仍可用。
	});
});

test('大篇幅 Markdown 简历可完成导入、确认保存和读取',async()=>{
	await withServer(async({base})=>{
		const markdown='# 长简历\n\n## 项目经历\n'+('完成高并发服务优化与故障恢复，提升系统稳定性。\n'.repeat(7000)); // 正文超过旧请求体上限。
		assert.ok(Buffer.byteLength(markdown)>256*1024); // 保证命中之前无法保存的体量。
		const imported=await post(base,'/api/resume/import',{name:'long.md',data:Buffer.from(markdown).toString('base64')}); // 按用户实际入口上传 Markdown。
		assert.equal(imported.status,200); // 导入进入核对环节。
		const value=await imported.json(); // 拿到表单保存所需的结构化正文。
		const saved=await post(base,'/api/resume/mine',{title:'长简历',layout:'clean',document:value.document,originalMarkdown:value.markdown,source:'imported',importedFrom:value.format}); // 模拟核对后点击保存。
		assert.equal(saved.status,200); // 大请求不能再被通用上限拦截。
		const resume=await (await fetch(base+'/api/resume/mine/one?id='+encodeURIComponent((await saved.json()).resume.id))).json(); // 通过正常读取入口检查持久化结果。
		assert.equal(resume.originalMarkdown,value.markdown); // 导入原文完整保留。
		assert.match(resume.markdown,/提升系统稳定性/); // 结构化简历正文也完整保存。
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
