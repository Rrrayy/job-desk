import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBackup } from '../store/backup.mjs';

/**
 * 浏览器 profile 不能进备份。
 *
 * 「双击桌面图标」用的是独立浏览器 profile（否则地址会交给已运行的浏览器实例、
 * 静默不导航）。那个目录几十 MB 全是缓存和 cookies —— 它是实现细节，不是用户数据，
 * 一旦被备份带上，备份体积会莫名其妙翻好几倍。
 */

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'jobdesk-backup-'));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'events.jsonl'), '{"type":"x"}\n', 'utf8');
  return dir;
}

test('备份跳过 browser-profile（体积大且不是用户数据）', () => {
  const dir = fixture();
  try {
    const profile = join(dir, 'data', 'browser-profile');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'Cache'), 'x'.repeat(1024), 'utf8');

    const backup = createBackup({ dataDir: join(dir, 'data'), outDir: join(dir, 'out') });
    const files = backup.manifest.files.map((file) => file.path).join(' ');
    assert.doesNotMatch(files, /browser-profile/, `备份里不该有 browser-profile：${files}`);
    assert.match(files, /events\.jsonl/, '用户数据必须在备份里');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('备份跳过 open.log / access.log（诊断日志，随时可再生成）', () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, 'data', 'open.log'), 'x\n', 'utf8');
    writeFileSync(join(dir, 'data', 'access.log'), 'x\n', 'utf8');

    const backup = createBackup({ dataDir: join(dir, 'data'), outDir: join(dir, 'out') });
    const files = backup.manifest.files.map((file) => file.path).join(' ');
    assert.doesNotMatch(files, /open\.log/);
    assert.doesNotMatch(files, /access\.log/);
    assert.match(files, /events\.jsonl/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});