/**
 * store/backup.mjs —— 备份与恢复。
 *
 * 为什么是「整目录复制 + 一份 manifest」而不是 zip：
 * 1. 不想引依赖（这个项目至今零依赖，不想为了备份破例）；
 * 2. 明文目录能直接 `git diff`、能 grep、能在文件管理器里翻 —— 出问题时人还能救；
 * 3. manifest 里带每个文件的 sha256，恢复前能验「这份备份没坏」。
 *
 * 备份目录默认在数据目录之外（`<dataDir>/../backups`），否则备份会把上一次备份也复制进去。
 */

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

/** 备份时不要复制进去的目录 / 文件（备份自身、临时产物）。 */
/**
 * 备份时不要复制进去的目录 / 文件。
 *
 * `browser-profile` 是「双击桌面图标」时给浏览器准备的专用 profile（几十 MB
 * 的缓存和 cookies）—— 它不是用户数据，进备份只会让备份臃肿。
 */
const EXCLUDE_DIRS = new Set(['backups', 'node_modules', '.git', 'browser-profile', '.browser-profile']);
const EXCLUDE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'access.log', 'open.log']);

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** 递归收集要备份的文件（相对路径）。 */
export function collectFiles(root, base = root) {
  const result = [];
  if (!existsSync(root)) return result;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      result.push(...collectFiles(join(root, entry.name), base));
    } else if (entry.isFile()) {
      if (EXCLUDE_FILES.has(entry.name)) continue;
      result.push(relative(base, join(root, entry.name)));
    }
  }
  return result.sort();
}

function countLines(file) {
  if (!existsSync(file)) return 0;
  const text = readFileSync(file, 'utf8');
  return text.split('\n').filter((line) => line.trim()).length;
}

/**
 * 建一份备份。
 *
 * @param {{ dataDir: string, outDir?: string, now?: Date }} opts
 * @returns {{ dir: string, files: number, bytes: number, manifest: object }}
 */
export function createBackup({ dataDir, outDir, now = new Date() }) {
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = outDir ?? join(dirname(dataDir), 'backups', stamp);

  // 同一秒内连做两次（测试里很常见，真人也可能）会撞名。
  // 撞了就依次试 -2 / -3 …，而不是抛错 —— 备份这种「做了就一定比没做强」的操作，
  // 不应该因为文件名重复就失败。
  let target = base;
  for (let n = 2; existsSync(target); n += 1) target = `${base}-${n}`;

  const files = collectFiles(dataDir);
  const entries = [];
  let bytes = 0;

  // 先建目录：数据目录可能是空的（刚 init、或者全被清空），
  // 那种情况下循环一次都不进，目录就永远不存在，写 manifest 会 ENOENT。
  mkdirSync(target, { recursive: true });

  for (const rel of files) {
    const source = join(dataDir, rel);
    const destination = join(target, rel);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    const size = statSync(source).size;
    bytes += size;
    entries.push({ path: rel.split('\\').join('/'), bytes: size, sha256: sha256(source) });
  }

  const manifest = {
    version: 1,
    createdAt: now.toISOString(),
    source: basename(dataDir),
    files: entries,
    bytes,
    // 便于人一眼看出「这份备份里到底有多少东西」
    counts: {
      events: countLines(join(dataDir, 'events.jsonl')),
      leads: countLines(join(dataDir, 'leads', 'latest.json')),
      scores: existsSync(join(dataDir, 'leads', 'scores.json')) ? 'yes' : 'no',
      profile: existsSync(join(dataDir, 'profile.json')) ? 'yes' : 'no',
    },
  };

  writeFileSync(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { dir: target, files: entries.length, bytes, manifest };
}

/**
 * 校验一份备份。返回问题列表，空数组 = 没问题。
 * @param {string} backupDir
 */
export function verifyBackup(backupDir) {
  const manifestFile = join(backupDir, 'manifest.json');
  if (!existsSync(manifestFile)) return [`缺少 manifest.json：${backupDir}`];

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return ['manifest.json 不是合法 JSON'];
  }

  const problems = [];
  for (const entry of manifest.files ?? []) {
    const file = join(backupDir, entry.path);
    if (!existsSync(file)) {
      problems.push(`文件缺失：${entry.path}`);
      continue;
    }
    if (sha256(file) !== entry.sha256) problems.push(`内容被改动：${entry.path}`);
  }
  return problems;
}

/**
 * 恢复。默认拒绝覆盖已有数据 —— 恢复是破坏性操作，必须显式 --force。
 *
 * @param {{ backupDir: string, dataDir: string, force?: boolean }} opts
 */
export function restoreBackup({ backupDir, dataDir, force = false }) {
  const problems = verifyBackup(backupDir);
  if (problems.length) throw new Error(`备份校验失败：\n  ${problems.join('\n  ')}`);

  const manifest = JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
  const hasData = existsSync(join(dataDir, 'events.jsonl')) && countLines(join(dataDir, 'events.jsonl')) > 0;
  if (hasData && !force) {
    throw new Error('目标目录已有数据。恢复会覆盖它 —— 确认的话加 --force');
  }

  // 先备份当前状态，再覆盖：恢复本身也可能是个错误操作
  let safety = null;
  if (hasData) safety = createBackup({ dataDir }).dir;

  let restored = 0;
  for (const entry of manifest.files ?? []) {
    const source = join(backupDir, entry.path);
    const destination = join(dataDir, entry.path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
    restored += 1;
  }

  return { restored, safety };
}

/** 列出可恢复的备份（新→旧）。 */
export function listBackups(dataDir) {
  const root = join(dirname(dataDir), 'backups');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const dir = join(root, entry.name);
      const manifestFile = join(dir, 'manifest.json');
      let manifest = null;
      try {
        manifest = JSON.parse(readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, ''));
      } catch {
        manifest = null;
      }
      return { name: entry.name, dir, manifest };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** 删掉一份备份。 */
export function removeBackup(dir) {
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}
