import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBackup, verifyBackup, restoreBackup, listBackups } from '../store/backup.mjs';

function seed() {
  const root = mkdtempSync(join(tmpdir(), 'jobdesk-backup-'));
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'leads'), { recursive: true });
  writeFileSync(join(dataDir, 'events.jsonl'), '{"a":1}\n{"a":2}\n', 'utf8');
  writeFileSync(join(dataDir, 'profile.json'), '{"skills":["C++"]}\n', 'utf8');
  writeFileSync(join(dataDir, 'leads', 'latest.json'), '{"total":1,"leads":[]}\n', 'utf8');
  return { root, dataDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('备份：文件全量复制，manifest 记了 sha256 与计数', () => {
  const { dataDir, cleanup } = seed();
  try {
    const result = createBackup({ dataDir, now: new Date('2026-12-03T10:00:00Z') });
    assert.equal(result.files, 3);
    const manifest = JSON.parse(readFileSync(join(result.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.counts.events, 2);
    assert.equal(manifest.counts.profile, 'yes');
    assert.equal(manifest.files.length, 3);
    assert.match(manifest.files[0].sha256, /^[0-9a-f]{64}$/);
  } finally {
    cleanup();
  }
});

test('备份：默认落在数据目录之外，不会把备份自己卷进去', () => {
  const { root, dataDir, cleanup } = seed();
  try {
    const result = createBackup({ dataDir });
    assert.ok(result.dir.startsWith(join(root, 'backups')), result.dir);
    const second = createBackup({ dataDir });
    const manifest = JSON.parse(readFileSync(join(second.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.files.length, 3, '第二次备份不该包含第一次备份');
  } finally {
    cleanup();
  }
});

test('校验：没被动的备份通过', () => {
  const { dataDir, cleanup } = seed();
  try {
    const { dir } = createBackup({ dataDir });
    assert.deepEqual(verifyBackup(dir), []);
  } finally {
    cleanup();
  }
});

test('校验：文件被改动要能发现', () => {
  const { dataDir, cleanup } = seed();
  try {
    const { dir } = createBackup({ dataDir });
    writeFileSync(join(dir, 'events.jsonl'), '{"a":999}\n', 'utf8');
    const problems = verifyBackup(dir);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /内容被改动/);
  } finally {
    cleanup();
  }
});

test('校验：文件被删要能发现', () => {
  const { dataDir, cleanup } = seed();
  try {
    const { dir } = createBackup({ dataDir });
    rmSync(join(dir, 'profile.json'));
    assert.match(verifyBackup(dir)[0], /文件缺失/);
  } finally {
    cleanup();
  }
});

test('恢复：目标已有数据时默认拒绝', () => {
  const { dataDir, cleanup } = seed();
  try {
    const { dir } = createBackup({ dataDir });
    assert.throws(() => restoreBackup({ backupDir: dir, dataDir }), /已有数据/);
  } finally {
    cleanup();
  }
});

test('恢复：--force 会先给自己再做一份安全备份', () => {
  const { dataDir, cleanup } = seed();
  try {
    const { dir } = createBackup({ dataDir });
    writeFileSync(join(dataDir, 'events.jsonl'), '{"broken":true}\n', 'utf8');

    const result = restoreBackup({ backupDir: dir, dataDir, force: true });
    assert.equal(result.restored, 3);
    assert.ok(result.safety, '覆盖前必须先备份当前状态');
    assert.equal(readFileSync(join(dataDir, 'events.jsonl'), 'utf8'), '{"a":1}\n{"a":2}\n');
  } finally {
    cleanup();
  }
});

test('空目录也能备份 —— 刚 init 或数据被清空时不该 ENOENT', () => {
  const root = mkdtempSync(join(tmpdir(), 'jobdesk-empty-'));
  const dataDir = join(root, 'data');
  try {
    const result = createBackup({ dataDir });
    assert.equal(result.files, 0);
    const manifest = JSON.parse(readFileSync(join(result.dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.files.length, 0);
    assert.equal(manifest.counts.events, 0);
    assert.deepEqual(verifyBackup(result.dir), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('列表：新备份排前面', () => {
  const { dataDir, cleanup } = seed();
  try {
    createBackup({ dataDir, now: new Date('2026-12-01T10:00:00Z') });
    createBackup({ dataDir, now: new Date('2026-12-03T10:00:00Z') });
    const list = listBackups(dataDir);
    assert.equal(list.length, 2);
    assert.ok(list[0].name > list[1].name);
  } finally {
    cleanup();
  }
});
