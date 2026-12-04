import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startServer } from '../server.mjs';
import { createBundle, inspectBundle, restoreBundle } from '../core/bundle.mjs';
import { writeZip } from '../core/zip.mjs';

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
    assert.throws(() => inspectBundle(bad), /数据包不完整/);
    assert.throws(() => restoreBundle(bad, out), /数据包不完整/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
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
    assert.match(readFileSync(join(dst, 'events.jsonl'), 'utf8'), /bundle/);
    assert.match(readFileSync(join(dst, 'events.jsonl.bak'), 'utf8'), /old/);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dst, { recursive: true, force: true });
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