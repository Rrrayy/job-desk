/**
 * `feed/` 的边界门禁（规格 §8.1）。
 *
 * 为什么需要它：`check:no-network` 管的是「**交付的页面**不发请求」（扫 `app/src` + `extension`，
 * allowlist 保持 0 条）。档 1 新增的 `feed/` 是**故意会发请求**的 sidecar，所以它不能进
 * `check:no-network` 的扫描根 —— 那会逼着往 allowlist 里写条目，而「allowlist 为空」本身就是承诺。
 *
 * 于是另开一道**反方向**的门禁：`feed/` 里可以发请求，但只能从一个文件、只能对订阅清单里的
 * 公开页、只能是幂等读取、且不带任何身份。七条规则，每条都对应一种「悄悄破掉承诺」的写法。
 *
 * 纯函数 `scanFeedSource(relPath, source)` 与 `check-no-network.mjs` 的 `scanSource` 同构，
 * 便于写自测（喂字符串，不碰磁盘）。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { stripComments } from './check-no-network.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(HERE, '..');
const repoRoot = resolve(appRoot, '..');

/** 扫这些目录（相对 repo 根）。 */
export const SCAN_ROOTS = ['feed'];

/** 只扫这些扩展名（`.json` 也扫：fixture 里混进一段 curl 命令同样算越界）。 */
const CODE_EXTS = new Set(['.mjs', '.js', '.json']);

/** 跳过这些目录。 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.tmp']);

/** 网络出口只许这一个文件。 */
const NET_FILE = 'feed/net.mjs';

/** `node:` 出口只许这两个文件。 */
const BUILTIN_FILES = new Set(['feed/net.mjs', 'feed/io.mjs']);

/** 测试文件的额外豁免（`node --test` 必须能 import 这两个）。 */
const TEST_BUILTIN_ALLOW = new Set(['node:test', 'node:assert/strict']);

/** R1：网络 API 只允许出现在 `feed/net.mjs`。 */
const NETWORK_PATTERNS = [
  { regex: /\bfetch\s*\(/, why: 'fetch 调用' },
  { regex: /\bXMLHttpRequest\b/, why: 'XMLHttpRequest' },
  { regex: /\bnew\s+WebSocket\b/, why: 'WebSocket' },
  { regex: /\bnew\s+EventSource\b/, why: 'EventSource（SSE）' },
  { regex: /\bnode:https?\b/, why: 'node:http(s)' },
  { regex: /require\s*\(\s*['"]https?:/, why: 'require(http)' },
];

/** R3：浏览器全局一律不许出现在 feed（它就该是个纯 Node 程序）。 */
const BROWSER_PATTERNS = [
  { regex: /\bdocument\./, why: 'document' },
  // allowFeedPayload 只对下面那一个产物字符串行生效，见 isFeedPayloadLine 的注释。
  { regex: /\bwindow\./, why: 'window', allowFeedPayload: true },
  { regex: /\blocalStorage\b/, why: 'localStorage' },
  { regex: /\bindexedDB\b/, why: 'indexedDB' },
  { regex: /\bnavigator\./, why: 'navigator' },
];

/**
 * R3 唯一的豁免点：`feed/emit.mjs` 生成 `job-feed.js` 的那一行产物载荷文本。
 *
 * 为什么必须豁免：feed 是 Node 抓取器，不执行浏览器代码；它只是把
 * `window.__JOB_FEED__=…;` 这几个字符**当文本写进文件**，供网页用 `<script src>` 读取
 * （`file://` 下 fetch 会被 CORS 挡掉）。所以这不是「feed 用浏览器全局」，
 * 而是「feed 产出网页要用的数据格式」。R3 按 `/\bwindow\./` 裸匹配，会把它误判成越界。
 *
 * 豁免精确到**文件路径 + 整行形状**：必须是 `feed/emit.mjs` 里
 * `const body = \`window.__JOB_FEED__=${…};\\n\`;` 这一条赋值；换文件、换变量名、
 * 同一行再写任何别的 window 用法，都仍然报 R3。不是「emit.mjs 里 window 随便用」。
 */
const FEED_PAYLOAD_FILE = 'feed/emit.mjs';
const FEED_PAYLOAD_LINE = /^\s*const\s+body\s*=\s*`window\.__JOB_FEED__=\$\{[^`]*\};\\n`;\s*$/;

/**
 * @param {string} rel 相对 repo 根的规范化路径
 * @param {string} line 已去注释的单行源码
 * @returns {boolean}
 */
function isFeedPayloadLine(rel, line) {
  return rel === FEED_PAYLOAD_FILE && FEED_PAYLOAD_LINE.test(line);
}

/**
 * R5：只匹配「像请求头的写法」，**不匹配这个词本身**。
 * 反例是 `shixiseng.mjs` 里那句正当的 `reason: '未登录可见的公开列表页（清空 cookie 打开内容相同）'` ——
 * 按词匹配会把这条正当理由打红，然后大家就会去放宽规则。
 */
const CREDENTIAL_PATTERNS = [
  // ★ 键名**带不带引号都要抓**：规格 §8.1 的例子写的是 `Authorization: 'Bearer x'`（无引号键），
  //   只匹配 `'Authorization':` 会放过最典型的写法 —— 门禁的假绿比没有门禁更糟。
  //   前置 `(?:^|[{,\s])` 保证它出现在「对象键」的位置，而不是句子中间。
  {
    regex: /(?:^|[{,\s])['"]?(?:Cookie|Authorization|Proxy-Authorization|X-Api-Key)['"]?\s*:/i,
    why: '凭据请求头字面量',
  },
  { regex: /credentials\s*:\s*['"]include['"]/, why: 'credentials: include' },
  { regex: /document\.cookie/, why: 'document.cookie' },
];

/** R2：`from 'node:x'` / `import('node:x')` 的模块 id。 */
const BUILTIN_IMPORT = /(?:from\s*|import\s*\(\s*)['"](node:[^'"]+)['"]/g;

/** R4：import 了 app 运行时模块（`import type` 放行）。 */
const APP_IMPORT = /from\s+['"]([^'"]*app\/src\/[^'"]*)['"]/;

/** R6：非 GET 方法。 */
const WRITE_METHOD = /method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i;

const normalizeRel = (relPath) => String(relPath).split(sep).join('/').replace(/^\.\//, '');

const isTestFile = (rel) => /^feed\/.*\.test\.mjs$/.test(rel);

const isSourceFile = (rel) => /^feed\/sources\/[^/]+\.mjs$/.test(rel) && !/^feed\/sources\/index\.mjs$/.test(rel) && !isTestFile(rel);

/**
 * `readOnlyEndpoints` 是否**非空**声明（清空数组也算没有 —— 那是 R6 最典型的破法）。
 * @param {string} source 已去注释的源码
 * @returns {boolean}
 */
function declaresReadOnlyEndpoint(source) {
  const match = /readOnlyEndpoints\s*=\s*\[([\s\S]*?)\n?\s*\]/.exec(source);
  if (!match) return false;
  const body = match[1];
  return /method\s*:/.test(body) && /url\s*:/.test(body);
}

/**
 * 扫一个文件。纯函数：吃 `(relPath, source)`，吐命中列表。
 *
 * @param {string} relPath 相对 repo 根的路径（分隔符不限）
 * @param {string} source 文件原文
 * @returns {Array<{ rule: string, line: number, snippet: string, why: string }>}
 */
export function scanFeedSource(relPath, source) {
  const rel = normalizeRel(relPath);
  const text = typeof source === 'string' ? source : '';
  const rawLines = text.split(/\r?\n/);
  const stripped = stripComments(text);
  const lines = stripped.split(/\r?\n/);
  const hits = [];

  const isNet = rel === NET_FILE;
  const isBuiltinOwner = BUILTIN_FILES.has(rel);
  const isTest = isTestFile(rel);

  const push = (rule, index, why) => {
    hits.push({ rule, line: index + 1, snippet: (rawLines[index] ?? '').trim().slice(0, 120), why });
  };

  // R1 网络 API 单点
  if (!isNet) {
    for (let i = 0; i < lines.length; i += 1) {
      for (const pattern of NETWORK_PATTERNS) {
        if (pattern.regex.test(lines[i])) push('R1', i, `network API outside ${NET_FILE}：${pattern.why}`);
      }
    }
  }

  // R2 node: 单点（测试文件额外允许 node:test / node:assert/strict）
  for (let i = 0; i < lines.length; i += 1) {
    BUILTIN_IMPORT.lastIndex = 0;
    let match = BUILTIN_IMPORT.exec(lines[i]);
    while (match) {
      const moduleId = match[1];
      const allowed = isBuiltinOwner || (isTest && TEST_BUILTIN_ALLOW.has(moduleId));
      if (!allowed) push('R2', i, `node: import outside ${NET_FILE}/${'feed/io.mjs'}：${moduleId}`);
      match = BUILTIN_IMPORT.exec(lines[i]);
    }
  }

  // R3 浏览器全局（唯一的精确豁免见 isFeedPayloadLine）
  for (let i = 0; i < lines.length; i += 1) {
    for (const pattern of BROWSER_PATTERNS) {
      if (!pattern.regex.test(lines[i])) continue;
      if (pattern.allowFeedPayload && isFeedPayloadLine(rel, lines[i])) continue;
      push('R3', i, `browser global：${pattern.why}`);
    }
  }

  // R4 不许 import app 运行时（import type 放行）
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*import\s+type\b/.test(lines[i])) continue;
    const match = APP_IMPORT.exec(lines[i]);
    if (match) push('R4', i, `imports app runtime module：${match[1]}`);
  }

  // R5 不带身份
  for (let i = 0; i < lines.length; i += 1) {
    for (const pattern of CREDENTIAL_PATTERNS) {
      if (pattern.regex.test(lines[i])) push('R5', i, `credential header：${pattern.why}`);
    }
  }

  // R6 非 GET 必须命中只读声明（只查 sources/*.mjs 与 net.mjs）
  if (isSourceFile(rel) || isNet) {
    const writeLine = lines.findIndex((line) => WRITE_METHOD.test(line));
    if (writeLine >= 0 && !declaresReadOnlyEndpoint(stripped)) {
      push('R6', writeLine, 'POST without readOnlyEndpoints entry');
    }
    // 只在「这个文件真的实现了请求函数」时才要求它调用 allowFetch ——
    // 否则任何一段提到 fetch 的片段都会被判成 net.mjs 少了运行时校验（测试里就撞过这个假红）。
    if (isNet && /\bexport\s+(?:async\s+)?function\s+request/.test(stripped) && !/\ballowFetch\s*\(/.test(stripped)) {
      push('R6', 0, 'net.mjs 没有调用 allowFetch(：运行时校验缺失，只剩声明');
    }
  }

  return hits;
}

/**
 * R7：源声明完整性（纯对象校验，方便自测）。
 *
 * @param {object} mod 模块命名空间
 * @param {string} name 报错里用的名字
 * @returns {string|null} 错误描述，通过返回 null
 */
export function validateSourceExports(mod, name) {
  if (!mod || typeof mod !== 'object') return `source ${name} 不是一个模块`;
  const problems = [];
  if (typeof mod.id !== 'string' || !mod.id) problems.push('id');
  if (typeof mod.label !== 'string' || !mod.label) problems.push('label');
  if (typeof mod.channel !== 'string' || !mod.channel) problems.push('channel');
  if (typeof mod.intervalHours !== 'number' || !(mod.intervalHours >= 1)) problems.push('intervalHours(≥1)');
  if (!mod.expect || typeof mod.expect !== 'object' || !(Number(mod.expect.minRows) >= 1)) problems.push('expect.minRows(≥1)');
  if (!Array.isArray(mod.endpoints)) problems.push('endpoints(array)');
  if (!Array.isArray(mod.readOnlyEndpoints)) problems.push('readOnlyEndpoints(array)');
  if (typeof mod.fetchJobs !== 'function') problems.push('fetchJobs(function)');
  if (problems.length === 0) return null;
  return `source ${mod.id || name} missing ${problems.join(' / ')}`;
}

/**
 * R7 的动态那一半：import 之后校验。
 * import 失败本身就是最有价值的一条报错（语法错、循环依赖、`glyphs.json` 坏了都会在这里红）。
 *
 * @param {string} file 绝对路径
 * @returns {Promise<string|null>}
 */
export async function auditSourceModule(file) {
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (error) {
    return `source ${relative(repoRoot, file).split(sep).join('/')} import 失败：${error instanceof Error ? error.message : String(error)}`;
  }
  return validateSourceExports(mod, relative(repoRoot, file).split(sep).join('/'));
}

/* ------------------------------ 文件收集 ------------------------------ */

function extOf(name) {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index).toLowerCase();
}

function collect(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) collect(full, out);
    else if (CODE_EXTS.has(extOf(name))) out.push(full);
  }
}

/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  const files = [];
  for (const root of SCAN_ROOTS) {
    const absolute = resolve(repoRoot, root);
    if (!existsSync(absolute)) continue;
    collect(absolute, files);
  }

  if (files.length === 0) {
    console.error('✗ 没找到要扫描的文件（feed/ 不存在？）—— 门禁空转比没有门禁更危险');
    process.exit(1);
  }

  const hits = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).split(sep).join('/');
    for (const hit of scanFeedSource(rel, readFileSync(file, 'utf-8'))) {
      hits.push({ rel, ...hit });
    }
  }

  const sourceProblems = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).split(sep).join('/');
    if (!isSourceFile(rel)) continue;
    const problem = await auditSourceModule(file);
    if (problem) sourceProblems.push({ rel, problem });
  }

  console.log(`扫描 ${files.length} 个文件（${SCAN_ROOTS.join('、')}），规则 R1–R6 静态 + R7 动态 import。`);

  if (hits.length === 0 && sourceProblems.length === 0) {
    console.log('✓ feed/ 边界清白：网络只在 net.mjs、node: 只在 net.mjs/io.mjs、不带身份、非 GET 全命中只读声明。');
    process.exit(0);
  }

  if (hits.length > 0) {
    console.error(`\n✗ 发现 ${hits.length} 处 feed 边界越界：\n`);
    for (const hit of hits) {
      console.error(`  ${hit.rel}:${hit.line}  [${hit.rule}] ${hit.why}`);
      console.error(`      ${hit.snippet}`);
    }
  }

  if (sourceProblems.length > 0) {
    console.error(`\n✗ ${sourceProblems.length} 个源声明不完整：\n`);
    for (const problem of sourceProblems) {
      console.error(`  ${problem.rel}  [R7] ${problem.problem}`);
    }
  }

  console.error('\n处理方式：把网络/IO 收回到 net.mjs / io.mjs；或者如果是正当声明，补全源导出。');
  console.error('不接受「这个源特殊，先这样」—— 边界一旦有例外，就等于没有边界。');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
