import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { randomBytes } from 'node:crypto';

import { startServer } from '../server.mjs';
import { createBundle, inspectBundle, restoreBundle } from '../core/bundle.mjs';
import { readZip, writeZip } from '../core/zip.mjs';
import net from 'node:net';

/**
 * 数据包：换电脑搬家。
 *
 * 这一层最该测的是**边界**：key 不能默认被打进去、坏包不能半个导进去、
 * 覆盖前必须留一份。
 */

async function withServer(run) {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-bundle-'));
  mkdirSync(join(dir, 'leads'), { recursive: true });
  writeFileSync(join(dir, 'leads', 'latest.json'), JSON.stringify({ generatedAt: '2026-12-04T00:00:00.000Z', sources: [], total: 0, leads: [] }), 'utf8');
  writeFileSync(join(dir, 'events.jsonl'), '{"kind":"applied"}\n', 'utf8');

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

test('数据包：默认不含 API key，但包含投递与岗位池', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-bd-'));
  try {
    mkdirSync(join(dir, 'leads'), { recursive: true });
    writeFileSync(join(dir, 'events.jsonl'), '{"kind":"applied"}\n', 'utf8');
    writeFileSync(join(dir, 'ai.json'), JSON.stringify({ apiKey: 'sk-test-abc' }), 'utf8');

    const { buffer, manifest, skipped } = createBundle(dir);
    const { entries } = inspectBundle(buffer);

    assert.ok(entries['data/events.jsonl'], '要带上投递事件');
    assert.equal(entries['data/ai.json'], undefined, '默认不能带 key');
    assert.match(skipped[0], /ai\.json/);
    assert.equal(manifest.withKey, false);

    // 显式要才给
    const withKey = createBundle(dir, { withKey: true });
    assert.ok(inspectBundle(withKey.buffer).entries['data/ai.json'], '--with-key 时才带上');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('数据包：空数据目录明确报错，不产出空壳', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-bd-'));
  try {
    assert.throws(() => createBundle(dir), /没有可打包的内容/);
    assert.throws(() => createBundle(join(dir, '不存在')), /还没有数据目录/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('数据包：导出不会跟随符号链接读取 data 目录之外的文件', (t) => {
	const root=mkdtempSync(join(tmpdir(),'jobdesk-bundle-symlink-')); // 创建隔离的临时数据目录。
	const data=join(root,'data'); // 打包范围。
	const outside=join(root,'outside-secret.txt'); // 模拟数据目录之外的私人文件。
	mkdirSync(data); // 建立待打包目录。
	writeFileSync(join(data,'events.jsonl'),'{}\n','utf8'); // 确保数据包仍有正常文件。
	writeFileSync(outside,'private content','utf8'); // 链接目标不能进入归档。
	try{
		symlinkSync(outside,join(data,'linked.txt')); // 创建指向数据目录之外的文件链接。
	}catch(error){
		rmSync(root,{recursive:true,force:true}); // 当前 Windows 环境不允许创建符号链接时清理夹具。
		return t.skip(`当前环境不能创建符号链接：${error.code}`); // 其余平台仍执行安全检查。
	}
	try{
		const bundle=createBundle(data); // 走用户实际的数据包导出逻辑。
		assert.ok(bundle.skipped.some((item)=>item.includes('linked.txt'))); // 明示跳过链接。
		assert.equal(inspectBundle(bundle.buffer).entries['data/linked.txt'],undefined); // 归档中不包含外部目标。
	}finally{
		rmSync(root,{recursive:true,force:true}); // 清理临时资料。
	}
});

test('ZIP：内容 CRC 与中央目录不一致时拒绝读取',()=>{
	const zip=writeZip({'payload.txt':'zip content'},{store:true}); // 构造可定位正文的简单归档。
	const changed=Buffer.from(zip); // 不修改原始夹具。
	const offset=changed.indexOf(Buffer.from('zip content')); // 找到 ZIP 中正文位置。
	assert.ok(offset>=0); // 确认测试修改的是文件内容。
	changed[offset]^=1; // 模拟传输或磁盘损坏。
	assert.throws(()=>readZip(changed),/校验失败/); // CRC 不符必须被拦截。
});

test('数据包：坏包必须拦住，不能半个导进去', () => {
  assert.throws(() => inspectBundle(Buffer.from('这不是 zip')), /不是有效的 zip/);

  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-bd-'));
  const out = mkdtempSync(join(tmpdir(), 'jobdesk-bd-'));
  try {
    writeFileSync(join(dir, 'events.jsonl'), '{"kind":"applied"}\n', 'utf8');
    const { buffer } = createBundle(dir);
    const { entries } = inspectBundle(buffer);

    // 打一个「清单说 100 字节、实际不是」的包
    const lying = {
      'manifest.json': JSON.stringify({
        format: 1,
        app: 'job-desk',
        exportedAt: '2026-12-04T00:00:00.000Z',
        fileCount: 2,
        totalBytes: 999,
        files: [
          { path: 'data/events.jsonl', bytes: 100 },
        ],
      }),
      'data/events.jsonl': entries['data/events.jsonl'],
    };
    const bad = writeZip(lying);
    assert.throws(() => inspectBundle(bad), /数据包(?:不完整|文件数量)/);
    assert.throws(() => restoreBundle(bad, out), /数据包(?:不完整|文件数量)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('数据包：校验摘要与路径冲突，拒绝包内清单之外的文件',()=>{
	const content=Buffer.from('原始数据'); // 生成一份结构完整的小包。
	const wrong_digest=createHash('sha256').update('另一份内容').digest('hex').slice(0,16); // 构造同长度正文对应的错误摘要。
	const valid={format:1,app:'job-desk',exportedAt:'2026-12-07T00:00:00.000Z',fileCount:1,totalBytes:content.length,files:[{path:'data/events.jsonl',bytes:content.length,sha256:wrong_digest}]}; // 保持尺寸正确以单独检查摘要。
	const wrong_hash=writeZip({'manifest.json':JSON.stringify(valid),'data/events.jsonl':content}); // 压成合法 ZIP。
	assert.throws(()=>inspectBundle(wrong_hash),/校验不匹配/); // 同长度篡改不能通过。
	const traversal={...valid,files:[{path:'data/..\\outside.json',bytes:content.length}]}; // 目录回跳不能指向数据目录外。
	const invalid_path=writeZip({'manifest.json':JSON.stringify(traversal),'data/..\\outside.json':content}); // 将危险名字一同放进 ZIP。
	assert.throws(()=>inspectBundle(invalid_path),/路径/); // 在恢复前拦截。
	const conflict={...valid,fileCount:2,totalBytes:content.length*2,files:[{path:'data/state',bytes:content.length},{path:'data/state/child',bytes:content.length}]}; // 文件与子目录冲突。
	const conflict_zip=writeZip({'manifest.json':JSON.stringify(conflict),'data/state':content,'data/state/child':content}); // 两个条目各自有效。
	assert.throws(()=>inspectBundle(conflict_zip),/路径互相冲突/); // 不能依赖写入顺序。
	const aliases={...valid,fileCount:2,totalBytes:content.length*2,files:[{path:'data/Resume.jsonl',bytes:content.length},{path:'data/resume.jsonl',bytes:content.length}]}; // 大小写不同的名称在 Windows 上指向同一文件。
	const alias_zip=writeZip({'manifest.json':JSON.stringify(aliases),'data/Resume.jsonl':content,'data/resume.jsonl':content}); // 在大小写敏感系统上也模拟目标别名。
	assert.throws(()=>inspectBundle(alias_zip),/目标系统上重名/); // 任何平台都提前拒绝不可移植的归档。
});

test('数据包：导入时不覆盖不留后路 —— 同名文件先备份成 .bak', () => {
  const src = mkdtempSync(join(tmpdir(), 'jobdesk-bd-src-'));
  const dst = mkdtempSync(join(tmpdir(), 'jobdesk-bd-dst-'));
  try {
    writeFileSync(join(src, 'events.jsonl'), '{"kind":"applied","from":"bundle"}\n', 'utf8');
    const { buffer } = createBundle(src);

    writeFileSync(join(dst, 'events.jsonl'), '{"kind":"applied","from":"old"}\n', 'utf8');
    const result = restoreBundle(buffer, dst);

    assert.equal(result.restored, 1);
    assert.equal(result.backedUp.length, 1, '旧文件要留一份 .bak');
	assert.equal(result.backedUp[0],'events.jsonl.bak'); // 接口返回有效的相对备份路径。
    assert.match(readFileSync(join(dst, 'events.jsonl'), 'utf8'), /bundle/);
    assert.match(readFileSync(join(dst, 'events.jsonl.bak'), 'utf8'), /old/);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
  }
});

test('数据包：暂存准备或写入失败时保留原目录全部文件',async()=>{
	const src=mkdtempSync(join(tmpdir(),'jobdesk-bundle-rollback-src-')); // 包只在临时目录准备。
	const dst=mkdtempSync(join(tmpdir(),'jobdesk-bundle-rollback-dst-')); // 验证目标是独立数据目录。
	const listener=net.createServer(); // Unix 平台用 socket 模拟不能复制的现有文件。
	try{
		writeFileSync(join(src,'events.jsonl'),'bundle events','utf8'); // 本应恢复进去的内容。
		const {buffer}=createBundle(src); // 先创建有效包，再替换为会触发写入失败的长路径。
		writeFileSync(join(dst,'events.jsonl'),'original events','utf8'); // 原数据必须保持原状。
		let failing_bundle=buffer; // 默认通过有效包触发本机文件系统失败。
		if(process.platform==='win32'){
			const content=Buffer.from('staged content'); // 暂存目录最终需要写入的数据。
			const manifest={format:1,app:'job-desk',exportedAt:'2026-12-07T00:00:00.000Z',fileCount:1,totalBytes:content.length,files:[{path:'data/invalid<name.txt',bytes:content.length}]}; // Windows 不允许文件名包含尖括号。
			failing_bundle=writeZip({'manifest.json':JSON.stringify(manifest),'data/invalid<name.txt':content}); // ZIP 合法，落盘时会因文件名失败。
		}else{
			await new Promise((resolve,reject)=>listener.once('error',reject).listen(join(dst,'unreadable.sock'),resolve)); // 创建不能作为普通文件复制的 socket。
		}
		assert.throws(()=>restoreBundle(failing_bundle,dst)); // 暂存阶段失败必须中止整个恢复。
		assert.equal(readFileSync(join(dst,'events.jsonl'),'utf8'),'original events'); // 原数据不可部分覆盖。
		assert.equal(existsSync(join(dst,'events.jsonl.bak')),false); // 未提交时也不改动备份。
		assert.equal(existsSync(join(dst,'events.jsonl.new')),false); // 新包文件只在暂存目录存在。
	}finally{
		if(process.platform!=='win32') await new Promise((resolve)=>listener.close(resolve)); // 释放 Unix socket 文件。
		rmSync(src,{recursive:true,force:true}); // 清理包来源目录。
		rmSync(dst,{recursive:true,force:true}); // 清理保留原状的目标目录。
	}
});

test('接口：GET /api/bundle 返回可下载的 zip', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/api/bundle`);
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get('content-type')), /application\/zip/);
    assert.match(String(res.headers.get('content-disposition')), /filename\*=/);

    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(buffer.subarray(0, 2).toString('latin1'), 'PK', '要是 zip');
    const { manifest } = inspectBundle(buffer);
    assert.ok(manifest.fileCount >= 2);
  });
});

test('接口：导入返回恢复了几个文件（端到端）', async () => {
  await withServer(async ({ base }) => {
    const exported = Buffer.from(await (await fetch(`${base}/api/bundle`)).arrayBuffer());

    const res = await fetch(`${base}/api/bundle/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: exported.toString('base64') }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.ok(body.restored >= 2);
    assert.match(body.exportedAt, /^\d{4}-\d{2}-\d{2}/);
  });
});

test('接口：超过旧请求门槛的数据包可下载、预检并恢复',async()=>{
	await withServer(async({base,dir})=>{
		const file=join(dir,'leads','archive.json'); // 只使用临时目录里的测试数据。
		const original=JSON.stringify({fixture:randomBytes(360*1024).toString('hex')}); // 压缩后仍大于旧请求限制。
		writeFileSync(file,original); // 通过正常网页接口导出。
		const exported=await fetch(base+'/api/bundle'); // 获取用户实际会下载的 ZIP。
		assert.equal(exported.status,200); // 文件体积处于受支持范围。
		const zip=Buffer.from(await exported.arrayBuffer()); // 复用同一份导出文件。
		assert.ok(zip.length>256*1024); // 确认真正越过旧门槛。
		const upload={method:'POST',headers:{'content-type':'application/zip'},body:zip}; // 模拟新网页直接提交文件。
		const inspected=await fetch(base+'/api/bundle/inspect',upload); // 先确认清单。
		assert.equal(inspected.status,200); // 报错已修复。
		assert.ok((await inspected.json()).manifest.files.some((item)=>item.path==='data/leads/archive.json')); // 清单包含待恢复文件。
		writeFileSync(file,'{}'); // 模拟备份之后发生的更改。
		const restored=await fetch(base+'/api/bundle/restore',upload); // 确认后导回。
		assert.equal(restored.status,200); // 文件恢复成功。
		assert.equal(readFileSync(file,'utf8'),original); // 恢复的内容逐字一致。
	});
});

test('数据包解压限制以实际输出计算',()=>{
	const zip=writeZip({'example.txt':'测试内容'.repeat(1000)}); // 小压缩包可解压出更多数据。
	assert.throws(()=>inspectBundle(zip,{maxBytes:1000}),{code:'ERR_BUFFER_TOO_LARGE'}); // 输入小于限制也不能超额解压。
});
test('CLI：jobdesk bundle 不带参数也能跑（默认文件名用本机日期）', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, existsSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const dataDir = mkdtempSync(join(tmpdir(), 'jobdesk-cli-data-'));
  const cwd = mkdtempSync(join(tmpdir(), 'jobdesk-cli-cwd-'));
  try {
    writeFileSync(join(dataDir, 'events.jsonl'), '{"at":"2026-12-04T00:00:00.000Z","type":"capture","appId":"a1","data":{"company":"示例公司","title":"后端实习"}}\n', 'utf8');

    const { fileURLToPath } = await import('node:url');
    const bin = fileURLToPath(new URL('../bin/jobdesk.mjs', import.meta.url));
    execFileSync(process.execPath, [bin, 'bundle'], {
      cwd,
      env: { ...process.env, JOBDESK_DATA: dataDir },
      stdio: 'pipe',
    });

    const produced = readdirSync(cwd).filter((name) => name.endsWith('.zip'));
    assert.equal(produced.length, 1, '应当在当前目录产出一个 zip');
    assert.match(produced[0], /^jobdesk-bundle-\d{4}-\d{2}-\d{2}\.zip$/);
    assert.ok(existsSync(join(cwd, produced[0])));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('CLI：jobdesk unbundle 能把包导回去', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const src = mkdtempSync(join(tmpdir(), 'jobdesk-cli-src-'));
  const dst = mkdtempSync(join(tmpdir(), 'jobdesk-cli-dst-'));
  const cwd = mkdtempSync(join(tmpdir(), 'jobdesk-cli-cwd2-'));
  try {
    writeFileSync(join(src, 'events.jsonl'), '{"at":"2026-12-04T00:00:00.000Z","type":"capture","appId":"a1","data":{"company":"示例公司","title":"后端实习"}}\n', 'utf8');

    const { fileURLToPath } = await import('node:url');
    const bin = fileURLToPath(new URL('../bin/jobdesk.mjs', import.meta.url));
    execFileSync(process.execPath, [bin, 'bundle', join(cwd, 'pack.zip')], { cwd, env: { ...process.env, JOBDESK_DATA: src }, stdio: 'pipe' });
    execFileSync(process.execPath, [bin, 'unbundle', join(cwd, 'pack.zip')], { cwd, env: { ...process.env, JOBDESK_DATA: dst }, stdio: 'pipe' });

    assert.match(readFileSync(join(dst, 'events.jsonl'), 'utf8'), /示例公司/);
  } finally {
    for (const dir of [src, dst, cwd]) rmSync(dir, { recursive: true, force: true });
  }
});
test('CLI：jobdesk init 真的把数据目录建出来（不能只打印一句）', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const root = mkdtempSync(join(tmpdir(), 'jobdesk-init-'));
  const dataDir = join(root, 'data');
  try {
    const bin = fileURLToPath(new URL('../bin/jobdesk.mjs', import.meta.url));
    execFileSync(process.execPath, [bin, 'init'], { cwd: root, env: { ...process.env, JOBDESK_DATA: dataDir }, stdio: 'pipe' });

    assert.ok(existsSync(dataDir), 'init 之后数据目录必须存在');
    assert.ok(existsSync(join(dataDir, 'events.jsonl')), 'events.jsonl 也要就位');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
