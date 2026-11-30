/**
 * feed/io.mjs —— **唯一**允许 import `node:` 内置模块的文件（net.mjs 除外）。
 *
 * 为什么要有这一层：`check-feed-boundary.mjs` 的 R2 规定「除 net.mjs / io.mjs 外
 * 任何 feed 文件不得 import `node:` 内置模块」。这不是洁癖 —— 档 1 的解析层
 * （normalize / emit / sources）必须能在「没有文件系统」的宿主里跑起来（将来换扩展
 * 当传输层时只改 net.mjs 一行），一旦某处随手 `import { readFileSync } from 'node:fs'`，
 * 那条可逆性就悄悄没了，而测试照样全绿。
 *
 * 同一理由也解释了本文件为什么比规格 §1 的导出清单多 4 个函数：
 * - `joinPath` —— emit.mjs 要拼 `<dir>/jobs-YYYY-MM-DD.csv`，它自己不能 import node:path；
 * - `writeTextAtomic` —— STATUS.md 是「全量覆盖的文本」，writeJsonAtomic 只能写 JSON；
 * - `listDir` / `removeDir` —— 测试要断言「坏文件被改名成 .corrupt-*」，测试同样不许 import node:fs。
 * 这 4 个都是 io 职责内的东西，加在唯一的 IO 出口里，不打破任何不变量。
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 仓库根 = `feed/` 的上一级。cli 用它算默认产物目录，绝不依赖 process.cwd()。 */
const REPO_ROOT = resolve(HERE, '..');

/**
 * 仓库根目录（绝对路径）。
 * @returns {string}
 */
export function repoRoot() {
  return REPO_ROOT;
}

/**
 * 产物根目录。
 *
 * `dir` 为空 ⇒ `<repo>/feed-out`；相对路径按**仓库根**解析（不是 cwd）——
 * 计划任务里 cwd 往往是 `C:\Windows\System32`，按 cwd 解析会把 CSV 写到系统目录。
 *
 * @param {string|null|undefined} dir
 * @returns {string}
 */
export function resolveOut(dir) {
  if (!dir) return join(REPO_ROOT, 'feed-out');
  return isAbsolute(dir) ? dir : resolve(REPO_ROOT, dir);
}

/**
 * 拼路径。emit / cli 用，避免它们 import `node:path`。
 * @param {string[]} parts
 * @returns {string}
 */
export function joinPath(...parts) {
  return join(...parts);
}

/**
 * 本地日期 `YYYY-MM-DD`。
 *
 * ★ 绝不能用 `toISOString().slice(0, 10)`：本机时区是 UTC+8（`getTimezoneOffset() === -480`），
 * 本地 00:00–07:59 跑的时候 UTC 还是前一天，文件名与 `投递日期` 会差一天，
 * 而 `firstSeenDate` 写进去之后**永不覆盖**（幂等的基石），错一次就是永久错。
 *
 * @param {Date} [now]
 * @returns {string}
 */
export function todayLocal(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 现在（ISO 8601，UTC，带 Z）。
 * @param {Date} [now]
 * @returns {string}
 */
export function nowIso(now = new Date()) {
  return now.toISOString();
}

/**
 * 目录建好（递归）。已存在不报错。
 * @param {string} dir
 */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

/**
 * 路径是否存在。
 * @param {string} file
 * @returns {boolean}
 */
export function exists(file) {
  return existsSync(file);
}

/**
 * 读文本。文件不存在返回 `null`（不是抛错、也不是空串 —— 调用方要能区分这三种情况）。
 * @param {string} file
 * @returns {string|null}
 */
export function readText(file) {
  if (!existsSync(file)) return null;
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * 读 JSON，**解析失败不抛**。
 *
 * 失败时的处置（规格 §3.4）：把原文件改名成 `xxx.corrupt-<epochMs>` 保留证据，
 * 打一行 `STATE_CORRUPT`，返回 `fallback`。
 * 后果评估：最坏是「同一批岗位重复导入、库里多几条」—— 可见、可撤回，
 * 比「抛错终止，一个源坏了拖垮整轮」好得多。
 *
 * @template T
 * @param {string} file
 * @param {T} fallback
 * @param {{ now?: Date }} [options]
 * @returns {T}
 */
export function readJson(file, fallback = null, options = {}) {
  if (!existsSync(file)) return fallback;
  let raw = '';
  try {
    raw = readFileSync(file, 'utf-8');
  } catch {
    return fallback;
  }
  const text = raw.replace(/^\uFEFF/, '');
  if (text.trim() === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    const now = options.now instanceof Date ? options.now : new Date();
    const backup = `${file}.corrupt-${now.getTime()}`;
    try {
      renameSync(file, backup);
    } catch {
      // 改名失败不能掩盖「读到了坏文件」这个事实，继续走 fallback
    }
    console.error(`[feed] STATE_CORRUPT ${file} → ${backup}（原文件已保留，本轮按 fallback 继续）`);
    return fallback;
  }
}

/**
 * 原子写 JSON：写 `<file>.tmp` 再 rename 覆盖。
 *
 * 为什么必须原子：`seen.json` 半截损坏 = 幂等基座塌了（重跑时判定不出「见过」，
 * 同一批岗位每天重新输出）。rename 在同一分区上是原子的。
 *
 * @param {string} file
 * @param {unknown} value
 */
export function writeJsonAtomic(file, value) {
  ensureDir(dirname(file));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
  renameSync(tmp, file);
}

/**
 * 原子写文本（STATUS.md 用；JSON 走 writeJsonAtomic）。
 * @param {string} file
 * @param {string} text
 */
export function writeTextAtomic(file, text) {
  ensureDir(dirname(file));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, 'utf-8');
  renameSync(tmp, file);
}

/**
 * 追加文本（CSV 用）。文件不存在就创建；父目录不存在就建。
 * @param {string} file
 * @param {string} text
 */
export function appendText(file, text) {
  ensureDir(dirname(file));
  appendFileSync(file, text, 'utf-8');
}

/**
 * 列目录（测试要断言 `.corrupt-*` 备份存在）。
 * @param {string} dir
 * @returns {string[]} 目录名数组；目录不存在返回空数组
 */
export function listDir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * 递归删除（只给测试清临时目录用；生产路径永不调用 —— 产物要留给用户）。
 * @param {string} dir
 */
export function removeDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 删不掉就算了：临时目录在 feed-out/ 下，已被 .gitignore 忽略
  }
}

/**
 * 本模块是否被**直接执行**（`node feed/cli.mjs`）而不是被 `import`。
 *
 * 为什么需要它：`cli.mjs` 要把 `judgeAlerts` 这类纯判定导出给 `cli.test.mjs` 用，
 * 但它的末尾是 `await main()` + `process.exit()` —— 被 import 时那两行会把测试进程
 * 直接带走（甚至真发一次请求）。所以主流程必须挂在这个判定后面。
 *
 * 为什么判定逻辑放在 io 而不是 cli：用 `pathToFileURL` / `resolve` 做URL 比较
 * 需要 `node:url` / `node:path`，而 cli.mjs 不许 import `node:`（R2）。
 *
 * @param {string} moduleUrl 调用方的 `import.meta.url`
 * @param {string|null} [argv1] 默认 `process.argv[1]`
 * @returns {boolean}
 */
export function isMainModule(moduleUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return moduleUrl === pathToFileURL(resolve(argv1)).href;
  } catch {
    return false;
  }
}

/**
 * zlib 解压（wOFF 的 `post`/`cmap` 表是 deflate 的；第二步 `tools/refresh-glyphs.mjs` 用）。
 * @param {Buffer|Uint8Array} buffer
 * @returns {Buffer}
 */
export function inflate(buffer) {
  return inflateSync(buffer);
}
