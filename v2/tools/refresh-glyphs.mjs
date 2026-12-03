#!/usr/bin/env node
/**
 * tools/refresh-glyphs.mjs —— 把当前字体解出来的表签入成 fallback（手工跑）。
 *
 * ⚠ 先读这段再决定要不要跑：
 *
 * 字体 URL 带随机参数（`?rand=0.948…`），**每次请求的码位分配都不一样** ——
 * 同一批 98 个字符映射到 98 个不同的 PUA 位置。
 * 所以签入的表**只对生成它那一次有效**；`sources/shixiseng.mjs` 每次运行都会
 * 现场拉字体、现场解表（见 `fetchAll`），签入的那份只是「字体拉不到时的兜底」。
 *
 * 那这个工具还有用吗？有：兜底表越「像近期的真实映射」，字体临时拉不到时越不至于全乱。
 * 但它**不再是权威**，别指望靠重生成它来修乱码 —— 乱码的正解是让字体请求成功。
 *
 * 用法：
 *   node tools/refresh-glyphs.mjs                走列表页发现字体 URL
 *   node tools/refresh-glyphs.mjs --font=<url>   直接拉字体
 *   node tools/refresh-glyphs.mjs --dry-run      只解析 + diff，不写文件
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildGlyphTable, findFontUrl } from '../sources/woff.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = join(HERE, '..', 'sources', 'shixiseng-glyphs.json');
const LIST_URL = 'https://www.shixiseng.com/interns?keyword=%E5%90%8E%E7%AB%AF&city=%E5%85%A8%E5%9B%BD';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** 至少解出这么多条才允许覆盖（实测 98）。少一条就值得人看一眼。 */
const MIN_ENTRIES = 90;
/** 超过这个数说明解析错了（把非 PUA 也当字形了）。 */
const MAX_ENTRIES = 400;

async function getBytes(url, asText = false) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.shixiseng.com/' } });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
  return asText ? res.text() : new Uint8Array(await res.arrayBuffer());
}

/** 一条一行，便于 diff。 */
function serialize(table) {
  const keys = Object.keys(table).sort((a, b) => parseInt(a, 16) - parseInt(b, 16));
  const body = keys.map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(table[key])}`).join(',\n');
  return `{\n${body}\n}\n`;
}

function parseArgs(argv) {
  const options = { font: null, out: null, dryRun: false, help: false };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--font=')) options.font = arg.slice('--font='.length);
    else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length);
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`刷新兜底字形表（不是权威 —— 运行时每次都会重新解字体）

  node tools/refresh-glyphs.mjs
  node tools/refresh-glyphs.mjs --font=<url>
  node tools/refresh-glyphs.mjs --dry-run`);
    return;
  }

  const out = options.out ?? DEFAULT_OUT;
  const fontUrl = options.font ?? findFontUrl(await getBytes(LIST_URL, true));
  console.log(`字体：${fontUrl}`);

  const { table, stats } = buildGlyphTable(await getBytes(fontUrl));
  const entries = Object.keys(table).length;
  console.log(`解析：cmap ${stats.cmap} 项，PUA ${stats.pua} 个，解出 ${stats.named}，未解出 ${stats.unnamed}`);

  if (entries < MIN_ENTRIES) throw new Error(`只解出 ${entries} 条（下限 ${MIN_ENTRIES}），拒绝覆盖现有表`);
  if (entries > MAX_ENTRIES) throw new Error(`解出 ${entries} 条（上限 ${MAX_ENTRIES}），像是把非 PUA 也当字形了，拒绝覆盖`);

  const previous = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8').replace(/^\uFEFF/, '')) : {};
  const added = Object.keys(table).filter((key) => !(key in previous));
  const removed = Object.keys(previous).filter((key) => !(key in table));
  const changed = Object.keys(table).filter((key) => key in previous && previous[key] !== table[key]);

  console.log(`对比：新增 ${added.length}，删除 ${removed.length}，改变 ${changed.length}`);
  console.log('\n注意：每次拉字体映射都会变，所以「新增 97 / 删除 97」是正常现象，不代表上次的表是错的。');

  if (options.dryRun) {
    console.log('（--dry-run，未写文件）');
    return;
  }
  writeFileSync(out, serialize(table), 'utf8');
  console.log(`已写入 ${out}`);
}

main().catch((error) => {
  console.error(`失败：${error?.message ?? error}`);
  process.exit(1);
});