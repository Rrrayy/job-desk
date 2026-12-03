#!/usr/bin/env node
/**
 * fix-v21-keys.cjs — v2.1 补遗：修正 App.tsx 的 VIEW_KEYS 顺序
 *
 * 根因：fix-v21-order.cjs 只重写了 lib/api.ts 的 VIEWS 块（jobs hint '7' 在最后），
 * 但 App.tsx:241 的 VIEW_KEYS 仍是 ['today','jobs','board',...]，而键盘处理器
 * （App.tsx:2933-2935）按 VIEW_KEYS[n-1] 分发数字键 → 按 '2' 会切到 jobs，
 * 「快捷键 2 能切到看板」测试超时。
 *
 * 修复：把 VIEW_KEYS 重排成与 VIEWS 完全一致的顺序（jobs 在最后，不抢占 1-6）。
 * 幂等：已修复则跳过。
 */
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, 'app', 'src', 'App.tsx');

const OLD = "const VIEW_KEYS: ViewKey[] = ['today', 'jobs', 'board', 'list', 'calendar', 'insights', 'resume'];";
const NEW = [
  "// v2.1：顺序必须与 lib/api.ts 的 VIEWS 完全一致——数字键 n 走 VIEW_KEYS[n-1]，",
  "// jobs 放最后（不抢占文档化的 1-6 既有键位，ARCHITECTURE-v1.0.0 §6.8）。",
  "const VIEW_KEYS: ViewKey[] = ['today', 'board', 'list', 'calendar', 'insights', 'resume', 'jobs'];",
].join('\n');

let src = fs.readFileSync(FILE, 'utf8');

if (src.includes(NEW.split('\n')[2])) {
  console.log('✓ VIEW_KEYS 已是新顺序，跳过');
} else if (src.includes(OLD)) {
  src = src.replace(OLD, NEW);
  fs.writeFileSync(FILE, src);
  console.log('✓ App.tsx VIEW_KEYS 已重排为与 VIEWS 一致（jobs 在最后）');
} else {
  console.error('✗ 没有匹配到 VIEW_KEYS 原行——文件可能已被手工改动，请贴出该行内容');
  process.exit(1);
}

// 自检：顺序必须与 VIEWS 逐项一致
const api = fs.readFileSync(path.join(__dirname, 'app', 'src', 'lib', 'api.ts'), 'utf8');
const viewsOrder = [...api.matchAll(/key: '(\w+)', label: [^,]+, hint: '\d'/g)].map((m) => m[1]);
const keysOrder = src.match(/const VIEW_KEYS: ViewKey\[\] = \[([^\]]+)\]/);
if (!keysOrder) {
  console.error('✗ 自检失败：读不出 VIEW_KEYS');
  process.exit(1);
}
const keys = keysOrder[1].match(/'(\w+)'/g).map((s) => s.slice(1, -1));
if (JSON.stringify(viewsOrder) !== JSON.stringify(keys)) {
  console.error('✗ 自检失败：VIEWS=%j 与 VIEW_KEYS=%j 不一致', viewsOrder, keys);
  process.exit(1);
}
console.log('✓ 自检通过：VIEWS 与 VIEW_KEYS 顺序一致 =', keys.join(' < '));
