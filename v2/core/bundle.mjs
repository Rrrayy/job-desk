/**
 * core/bundle.mjs —— 数据包：把整个 data/ 打成一个文件带走。
 *
 * 为什么需要：工具的核心承诺是「数据只在本机」。那换电脑怎么办？
 * 手动拷 data/ 目录容易漏（尤其是只拷了 events.jsonl 而忘了 leads/）。
 * 所以给一个明确的「导出数据包 / 导入数据包」。
 *
 * ## 默认不打包的东西（这是有意的）
 *
 * · `ai.json` —— 里面是明文 API key。默认排除，要带必须显式 `--with-key`。
 * · `browser-profile/` —— 浏览器登录态，几十 MB，且是敏感的账号凭据。
 * · `*.log` —— 运行日志，没有迁移价值。
 *
 * 数据包里带一个 `manifest.json`，写明格式版本、导出时间、各文件条的校验，
 * 导入时先校验再落盘 —— 半个包导进去比导不进去更糟。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { readZip, writeZip } from './zip.mjs';

export const BUNDLE_FORMAT = 1;

/** 默认排除的路径（相对 data/ 的目录名或文件后缀）。 */
const EXCLUDE_DIRS = new Set(['browser-profile', '.browser-profile', 'tmp', 'cache']);
const EXCLUDE_SUFFIX = ['.log'];
const KEY_FILE = 'ai.json';

function walk(root, dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    if (EXCLUDE_DIRS.has(name)) continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(root, full, out);
    else out.push({ full, rel: relative(root, full).split(sep).join('/') });
  }
  return out;
}

/**
 * 打数据包。
 *
 * @param {string} dataDir
 * @param {{ withKey?: boolean, now?: Date }} [opts]
 * @returns {{ buffer: Buffer, manifest: object, skipped: string[] }}
 */
export function createBundle(dataDir, { withKey = false, now = new Date() } = {}) {
  if (!existsSync(dataDir)) throw new Error('还没有数据目录 —— 先跑一次 jobdesk init 或 jobdesk scan');

  const files = walk(dataDir);
  const entries = {};
  const skipped = [];
  const list = [];

  for (const file of files) {
    const base = file.rel.split('/').pop();
    if (base === KEY_FILE && !withKey) {
      skipped.push('ai.json（含明文 API key，默认不带；要带请加 --with-key）');
      continue;
    }
    if (EXCLUDE_SUFFIX.some((suffix) => base.endsWith(suffix))) continue;

    const content = readFileSync(file.full);
    entries[`data/${file.rel}`] = content;
    list.push({
      path: `data/${file.rel}`,
      bytes: content.length,
      sha256: createHash('sha256').update(content).digest('hex').slice(0, 16),
    });
  }

  if (!list.length) throw new Error('数据目录是空的，没有可打包的内容');

  const manifest = {
    format: BUNDLE_FORMAT,
    app: 'job-desk',
    exportedAt: now.toISOString(),
    fileCount: list.length,
    totalBytes: list.reduce((sum, item) => sum + item.bytes, 0),
    withKey: Boolean(withKey),
    files: list,
  };

  entries['manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`;

  // 数据本身已经是压过的（jsonl 文本压缩率不错），这里正常压缩
  return { buffer: writeZip(entries), manifest, skipped };
}

/** 校验一个数据包里有什么，不落盘。 */
export function inspectBundle(buffer) {
  const entries = readZip(buffer);
  const manifestRaw = entries['manifest.json'];
  if (!manifestRaw) throw new Error('这不是 job-desk 的数据包（缺少 manifest.json）');

  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.toString('utf8'));
  } catch {
    throw new Error('数据包的 manifest.json 损坏了');
  }

  if (manifest?.format !== BUNDLE_FORMAT) {
    throw new Error(`数据包格式版本不对（包里是 ${manifest?.format}，本工具支持 ${BUNDLE_FORMAT}）`);
  }

  // 逐条校验：清单里有、包里也要有，且大小对得上
  const problems = [];
  for (const item of manifest.files ?? []) {
    const content = entries[item.path];
    if (!content) problems.push(`清单里有但包里没有：${item.path}`);
    else if (content.length !== item.bytes) problems.push(`大小对不上：${item.path}`);
  }
  if (problems.length) throw new Error(`数据包不完整：\n  ${problems.slice(0, 5).join('\n  ')}`);

  return { manifest, entries };
}

/**
 * 导入数据包。
 *
 * 规则：**不覆盖已有文件时更安全，但用户想要的是"换电脑"** ——
 * 所以先写进 `data/`，遇到已存在的同名文件就备份成 `.bak`，
 * 而不是直接盖掉（万一导错包，原数据还在）。
 *
 * @returns {{ restored: number, backedUp: string[] }}
 */
export function restoreBundle(buffer, dataDir) {
  const { manifest, entries } = inspectBundle(buffer);
  mkdirSync(dataDir, { recursive: true });

  let restored = 0;
  const backedUp = [];

  for (const [name, content] of Object.entries(entries)) {
    if (name === 'manifest.json' || !name.startsWith('data/')) continue;
    const rel = name.slice('data/'.length);
    const target = join(dataDir, ...rel.split('/'));
    mkdirSync(join(target, '..'), { recursive: true });

    if (existsSync(target)) {
      const backup = `${target}.bak`;
      writeFileSync(backup, readFileSync(target));
      backedUp.push(relative(dataDir, backup).split(sep).join('/'));
    }
    writeFileSync(target, content);
    restored += 1;
  }

  return { restored, backedUp, manifest };
}