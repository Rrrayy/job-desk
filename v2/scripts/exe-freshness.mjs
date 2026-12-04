/**
 * scripts/exe-freshness.mjs —— 「源码比 exe 新」的提醒。
 *
 * 为什么需要：单文件 exe 把代码和前端都嵌进去了，改完源码不重新打包，
 * 双击 exe 跑的还是旧代码 —— 而界面看起来一切正常，这种「改了没生效」最难查。
 *
 * 所以每次 `open` / `serve` 时比一下时间：exe 比源码旧就提醒一句。
 * 只提醒、不阻塞：正在调试时源码本来就比 exe 新，那是正常状态。
 */

import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** v2 目录：本文件在 scripts/ 下，往上一级。取不到就返回 null（打包成 CJS 后 import.meta.url 是 undefined）。 */
function defaultRoot() {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), '..');
  } catch {
    return null;
  }
}

/** 参与比较的源码目录/文件（相对 v2/）。 */
const SOURCE_PATHS = ['bin', 'core', 'sources', 'store', 'web', 'server.mjs'];

/** 递归找最新的修改时间；读不到的跳过（比如目录不存在）。 */
function newestMtime(target) {
  let newest = 0;
  try {
    const info = statSync(target);
    if (info.isFile()) return info.mtimeMs;
    if (!info.isDirectory()) return 0;
  } catch {
    return 0;
  }

  let entries = [];
  try {
    entries = readdirSync(target, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const child = join(target, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(child) : safeMtime(child));
  }
  return newest;
}

function safeMtime(file) {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 比较 exe 与源码的时间。
 *
 * @param {{ root?: string, exePath?: string }} opts
 *   root     v2 目录（默认从本文件位置推）
 *   exePath  自定义 exe 路径（测试用）
 * @returns {{ built: boolean, stale: boolean, exePath: string, exeMtime: number, newestSource: number, lagHours: number }}
 *   built=false 表示还没打过包，不需要提醒
 */
export function exeFreshness({ root, exePath } = {}) {
  const v2 = root ?? defaultRoot();
  if (!v2) {
    // 打包成 exe 后在 exe 里跑，没有源码可比 —— 直接说「不需要提醒」
    return { built: false, stale: false, exePath: '', exeMtime: 0, newestSource: 0, lagHours: 0 };
  }
  const exe = exePath ?? join(v2, 'release', 'jobdesk.exe');

  const exeMtime = safeMtime(exe);
  if (!exeMtime) {
    return { built: false, stale: false, exePath: exe, exeMtime: 0, newestSource: 0, lagHours: 0 };
  }

  let newestSource = 0;
  for (const relative of SOURCE_PATHS) {
    newestSource = Math.max(newestSource, newestMtime(join(v2, relative)));
  }

  const stale = newestSource > exeMtime;
  const lagHours = stale ? Math.max(0, (newestSource - exeMtime) / 3600000) : 0;
  return { built: true, stale, exePath: exe, exeMtime, newestSource, lagHours };
}

/** 人话版本的提醒文本；不 stale 时返回空串。 */
export function describeStaleness(info, { rebuildCommand = 'npm run build:exe' } = {}) {
  if (!info.stale) return '';
  // 「约 不到 1 小时」这种叠加很别扭，所以两种情况各自给完整说法
  const lag = info.lagHours < 1 ? '不到 1 小时前' : `约 ${Math.round(info.lagHours)} 小时前`;
  return `源码比 exe 新（${lag}）——双击 exe 跑的是旧代码。重新打包：${rebuildCommand}`;
}