import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describeStaleness, exeFreshness } from '../scripts/exe-freshness.mjs';

/**
 * 「源码比 exe 新」的提醒。
 *
 * 这件事的价值全在「改了代码、双击 exe、看到的是旧界面」那一刻 ——
 * 界面一切正常，所以人不会想到去重新打包。提醒一句就够了。
 */

/** 造一个假的 v2 目录：exe + 几个源码文件，时间可控。 */
function fixture({ exeAgeHours = 0, sourceAgeHours = 0, withExe = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'jobdesk-fresh-'));
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'web'), { recursive: true });
  mkdirSync(join(root, 'release'), { recursive: true });

  const now = Date.now();
  const at = (hours) => new Date(now - hours * 3600000);

  writeFileSync(join(root, 'server.mjs'), '// server\n', 'utf8');
  writeFileSync(join(root, 'core', 'model.mjs'), '// model\n', 'utf8');
  writeFileSync(join(root, 'web', 'app.js'), '// app\n', 'utf8');

  for (const file of ['server.mjs', 'core/model.mjs', 'web/app.js']) {
    utimesSync(join(root, file), at(sourceAgeHours), at(sourceAgeHours));
  }

  const exePath = join(root, 'release', 'jobdesk.exe');
  if (withExe) {
    writeFileSync(exePath, 'fake-exe', 'utf8');
    utimesSync(exePath, at(exeAgeHours), at(exeAgeHours));
  }

  return { root, exePath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('还没打过包：不需要提醒', () => {
  const { root, cleanup } = fixture({ withExe: false });
  try {
    const info = exeFreshness({ root });
    assert.equal(info.built, false);
    assert.equal(info.stale, false);
    assert.equal(describeStaleness(info), '');
  } finally {
    cleanup();
  }
});

test('exe 比源码新：不提醒', () => {
  const { root, cleanup } = fixture({ exeAgeHours: 0, sourceAgeHours: 5 });
  try {
    const info = exeFreshness({ root });
    assert.equal(info.built, true);
    assert.equal(info.stale, false);
    assert.equal(describeStaleness(info), '');
  } finally {
    cleanup();
  }
});

test('源码比 exe 新：要提醒，并给出重新打包的命令', () => {
  const { root, cleanup } = fixture({ exeAgeHours: 10, sourceAgeHours: 0 });
  try {
    const info = exeFreshness({ root });
    assert.equal(info.stale, true);
    const text = describeStaleness(info);
    assert.match(text, /源码比 exe 新/);
    assert.match(text, /npm run build:exe/);
  } finally {
    cleanup();
  }
});

test('差不到 1 小时时说「不到 1 小时」，别说「0 小时」', () => {
  const { root, cleanup } = fixture({ exeAgeHours: 0.5, sourceAgeHours: 0 });
  try {
    const text = describeStaleness(exeFreshness({ root }));
    assert.match(text, /不到 1 小时/);
  } finally {
    cleanup();
  }
});

test('深层目录里的改动也算（改了 core/ 也要提醒）', () => {
  const { root, cleanup } = fixture({ exeAgeHours: 10, sourceAgeHours: 20 });
  try {
    assert.equal(exeFreshness({ root }).stale, false, '整体都旧，不该提醒');

    // 只把 core/ 下的文件改成刚刚
    const now = new Date();
    utimesSync(join(root, 'core', 'model.mjs'), now, now);
    assert.equal(exeFreshness({ root }).stale, true, 'core/ 改了也要提醒');
  } finally {
    cleanup();
  }
});

test('exe 路径不存在时不抛，当作没打包', () => {
  const { root, cleanup } = fixture({ withExe: false });
  try {
    const info = exeFreshness({ root, exePath: join(root, 'release', 'nope.exe') });
    assert.equal(info.built, false);
  } finally {
    cleanup();
  }
});