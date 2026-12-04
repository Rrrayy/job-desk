/**
 * server.mjs —— 本地 HTTP 服务。零依赖，只用 node:http。
 *
 * 网页是只读视图：它只发两类请求 —— GET /api/state 和 POST /api/events。
 * 所有写入都还原成一条事件，跟 CLI 走同一个 appendEvent。
 *
 * 只监听 127.0.0.1，不接受外部连接。
 */

import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendEvent, appendEvents, newId, readEvents } from './store/log.mjs';
import { commitScan, readLeads } from './store/leads.mjs';
import { scanAll } from './sources/registry.mjs';
import { AiError, chat, loadAiConfig } from './core/ai.mjs';
import { buildScoreMessages, parseScore } from './core/score.mjs';
import { fold, canTransition, LABEL, STATES, nextStates, checkInvariants } from './core/model.mjs';
import { snapshot } from './core/views.mjs';
import { buildDigest } from './core/digest.mjs';
import { describeHealth, readHealth, summarizeHealth } from './store/health.mjs';
import { readGone } from './store/lifecycle.mjs';
import { nextWindow, recruitPhase } from './core/timeline.mjs';
import { DIRECTIONS } from './core/direction.mjs';
import { foldTodos, parseTodo, todoDigest } from './core/todo.mjs';

/**
 * 前端文件所在目录。
 *
 * 三种运行形态，依次尝试：
 * 1. 源码运行（node bin/jobdesk.mjs serve）：`import.meta.url` 就在 server.mjs 旁边
 * 2. 便携版（node.exe + app.cjs + web/ 同目录）：打包时用 banner 注入 `__jobdeskBundleDir`，
 *    因为 CJS bundle 里 `import.meta.url` 是 undefined
 * 3. 单文件 exe：没有 web/ 目录，交给 readWebFile 走内嵌资源
 *
 * 取不到就留 null —— 直接 `fileURLToPath(undefined)` 会抛 ERR_INVALID_ARG_TYPE，服务根本起不来。
 */
let WEB = null;
for (const candidate of [importMetaDir(), bundledDir()]) {
  if (!candidate) continue;
  const dir = join(candidate, 'web');
  if (existsSync(dir)) {
    WEB = dir;
    break;
  }
}

function importMetaDir() {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return null;
  }
}

function bundledDir() {
  try {
    // 打包脚本用 --banner 注入；源码运行时不存在
    return typeof globalThis.__jobdeskBundleDir === 'string' ? globalThis.__jobdeskBundleDir : null;
  } catch {
    return null;
  }
}

/**
 * 读一个静态文件。
 *
 * 两套来源，同一个出口：
 * - 平时（node bin/jobdesk.mjs serve）：从磁盘上的 web/ 读
 * - 打包成单文件 exe 后：从前面的 SEA 里内嵌的资源读
 *   （单文件 exe 里没有 web/ 目录，`readFileSync` 会 ENOENT，页面变白屏）
 *
 * `node:sea` 只在 SEA 运行时存在，所以用动态 import 探测，普通运行时走文件系统。
 */
let seaGetAsset = null;
let seaChecked = false;
async function loadSeaAssets() {
  if (seaChecked) return seaGetAsset;
  seaChecked = true;
  try {
    const sea = await import('node:sea');
    if (sea.isSea?.()) seaGetAsset = sea.getAsset;
  } catch {
    /* 不是 SEA 运行时 */
  }
  return seaGetAsset;
}

/** 静态资源的字节内容。SEA 里从内嵌资源取，否则读磁盘。 */
async function readWebFile(name) {
  const fromSea = await loadSeaAssets();
  if (fromSea) {
    const bytes = fromSea(name);
    if (bytes) return Buffer.from(bytes);
  }
  if (!WEB) {
    throw new Error(`读不到前端文件 ${name}：既没有内嵌资源，也定位不到 web/ 目录`);
  }
  return readFileSync(join(WEB, name));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/** 只允许这几个文件被静态读取，杜绝路径穿越。 */
const STATIC = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/styles.css', 'styles.css'],
  // 可安装应用需要这三样：图标、清单、离线外壳
  ['/icon.svg', 'icon.svg'],
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  ['/sw.js', 'sw.js'],
]);

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * 本地日历日。用 toISOString().slice(0,10) 会在 UTC+8 的凌晨返回昨天，
 * 于是「今天该做的事」整体错一天。
 */
function localDay(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function buildState(logFile, silenceDays = 7) {
  const { events, bad, unknown } = readEvents(logFile);
  const apps = fold(events);
  const data = snapshot(events, apps, { now: new Date().toISOString(), silenceDays });
  const todos = foldTodos(events);
  const today = localDay(new Date());

  // 每条投递的事件轨迹：详情面板要显示「什么时候记的、什么时候投的、说过什么」。
  // 只保留必要字段，避免把整个事件流塞进 /api/state。
  const history = {};
  for (const event of events) {
    const appId = event?.appId;
    if (!appId) continue;
    if (!history[appId]) history[appId] = [];
    history[appId].push({
      at: event.at,
      type: event.type,
      to: event.to ?? '',
      text: event.data?.text ?? '',
      dueAt: event.data?.at ?? '',
    });
  }

  return {
    ...data,
    bad,
    history,
    unknown: unknown ?? 0,
    states: STATES,
    labels: LABEL,
    edges: Object.fromEntries(STATES.map((s) => [s, nextStates(s)])),
    invariants: checkInvariants(apps),
    directions: [...DIRECTIONS.map(({ key, label }) => ({ key, label })), { key: 'other', label: '其他' }],
    // 自己记的待办与日程：独立于投递，今天页和日历都用这一份
    todos,
    todoDigest: todoDigest(todos, today),
    // 把「沉默几天算该催」告诉前端：空状态要说清「还差几天才会出现在这里」，
    // 否则用户看到「没有待办」会以为这一页坏了。
    settings: { silenceDays },
  };
}

function readScores(dataDir) {
  const file = join(dataDir, 'leads', 'scores.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function writeScores(dataDir, value) {
  const file = join(dataDir, 'leads', 'scores.json');
  mkdirSync(join(dataDir, 'leads'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 日报落盘，和 CLI 的 daily 写在同一个位置 —— 两边跑的应该是同一份文件。 */
function writeDigest(dataDir, day, markdown) {
  const dir = join(dataDir, 'digests');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${day}.md`), markdown, 'utf8');
}

function buildLeads(dataDir) {
  const { generatedAt, sources, total, leads } = readLeads(dataDir);
  return { generatedAt, sources, total: total ?? leads.length, leads, scores: readScores(dataDir) };
}

/** 画像：优先 data/profile.md，否则用一句话兜底。 */
function profileText(dataDir) {
  const file = join(dataDir, 'profile.md');
  if (existsSync(file)) return readFileSync(file, 'utf8');
  return '南京邮电大学计算机科学与技术本科，2028 届；C++17/20、Linux、epoll、多线程、RPC；Python/FastAPI；PostgreSQL/Redis。可 2027-01 起连续实习 6 个月。';
}

export function startServer({ port = 5178, logFile, dataDir }) {
  // 请求日志：默认关，设 JOBDESK_ACCESS_LOG=1 打开。
  // 用来回答「浏览器到底有没有访问到我」这类问题 —— 双击快捷方式时看不见屏幕，
  // 只能靠服务端有没有收到 GET / 来判断，而不是靠浏览器进程数或窗口标题。
  const accessLog = process.env.JOBDESK_ACCESS_LOG === '1' ? join(dataDir, 'access.log') : null;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (accessLog) {
        try {
          // 首次写入带 BOM：Windows 的 Get-Content 默认按本地代码页解码，没 BOM 会乱码
          const fresh = !existsSync(accessLog) || statSync(accessLog).size === 0;
          const line = `${new Date().toISOString()} ${req.method} ${url.pathname} ${req.headers['user-agent'] ?? ''}\n`;
          appendFileSync(accessLog, `${fresh ? '\uFEFF' : ''}${line}`, 'utf8');
        } catch {
          /* 记不了就算了 */
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/ping') {
        // 最轻的探活：不读事件、不读岗位池，只证明「服务活着」。
        // 前端靠它判断「服务是不是刚重启过」，然后自动把数据重新拉一遍。
        json(res, 200, { ok: true, at: new Date().toISOString() });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        json(res, 200, buildState(logFile));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/leads') {
        json(res, 200, buildLeads(dataDir));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        const rounds = readHealth(dataDir);
        const summary = summarizeHealth(rounds);
        const entries = Object.values(summary).map((entry) => ({ ...entry, health: describeHealth(entry) }));
        json(res, 200, { rounds: rounds.length, from: rounds[0]?.at ?? null, to: rounds.at(-1)?.at ?? null, sources: entries });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/profile') {
        // 只暴露网页判断需要的字段：届别与联系方式是否填全。
        // 完整画像（技能、项目、联系方式）不上网页 —— 它没有理由出现在浏览器里。
        let year = 0;
        let profile = null;
        try {
          profile = JSON.parse(readFileSync(join(dataDir, 'profile.json'), 'utf8').replace(/^\uFEFF/, ''));
          year = Number(profile?.constraints?.graduationYear) || 0;
        } catch {
          profile = null;
        }
        json(res, 200, {
          exists: Boolean(profile),
          constraints: profile?.constraints ?? {},
          contactComplete: Boolean(profile?.contact?.email || profile?.contact?.phone),
          // 阶段在服务端算：网页不该再实现一遍「离毕业几个月算大三上」这套日历逻辑
          phase: year ? { ...recruitPhase({ graduationYear: year, graduationMonth: Number(profile?.constraints?.graduationMonth) || 6 }), myCohort: year } : null,
          nextWindow: year ? nextWindow({ graduationYear: year }) : null,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/gone') {
        const { generatedAt } = readLeads(dataDir);
        json(res, 200, { generatedAt, leads: readGone(dataDir, generatedAt) });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/daily') {
        const { leads, report } = await scanAll({});
        commitScan(dataDir, leads, { report });
        const { leads: pool } = readLeads(dataDir);
        const { events } = readEvents(logFile);
        const { markdown, stats } = buildDigest({ apps: fold(events), leads: pool, report, now: new Date() });
        writeDigest(dataDir, stats.day, markdown);
        json(res, 200, { markdown, stats });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/digest') {
        const { leads } = readLeads(dataDir);
        const { events } = readEvents(logFile);
        const { markdown, stats } = buildDigest({
          apps: fold(events),
          leads,
          now: new Date(),
          scanNote: '（现算的，不含抓取明细；点「跑一次」会连抓取一起做）',
        });
        json(res, 200, { markdown, stats });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/scan') {
        const { leads, report } = await scanAll({});
        const result = commitScan(dataDir, leads, { report });
        // scanned = 本轮抓到；total = 合并后池子总量。两个数都要给，前端才不会把池子说成本轮
        json(res, 200, { ...result, report });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/apply') {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: '不是合法 JSON' });
          return;
        }
        const { leads } = readLeads(dataDir);
        const lead = leads.find((item) => item.key === body?.key);
        if (!lead) {
          json(res, 404, { error: '岗位池里没有这条' });
          return;
        }
        const appId = newId();
        appendEvent(logFile, {
          type: 'capture',
          appId,
          data: { company: lead.company, title: lead.title, city: lead.city, url: lead.url, channel: lead.channel, kind: lead.kind, sourceId: lead.sourceId },
        });
        appendEvent(logFile, { type: 'transition', appId, from: 'inbox', to: 'applied' });
        json(res, 200, buildState(logFile));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/score') {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: '不是合法 JSON' });
          return;
        }
        const { leads } = readLeads(dataDir);
        const lead = leads.find((item) => item.key === body?.key);
        if (!lead) {
          json(res, 404, { error: '岗位池里没有这条' });
          return;
        }
        const config = loadAiConfig(dataDir);
        if (!config) {
          json(res, 400, { error: '还没配置模型：终端里跑 jobdesk ai --preset deepseek --key sk-xxx' });
          return;
        }
        try {
          const content = await chat(config, buildScoreMessages(lead, profileText(dataDir)), { json: true });
          const score = parseScore(content);
          const scores = readScores(dataDir);
          scores[lead.key] = { ...score, at: new Date().toISOString(), model: config.model };
          writeScores(dataDir, scores);
          json(res, 200, { key: lead.key, score });
        } catch (error) {
          json(res, 400, { error: error instanceof AiError ? error.message : String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/events') {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: '不是合法 JSON' });
          return;
        }
        const error = validateEvent(body, logFile);
        if (error) {
          json(res, 400, { error });
          return;
        }
        const records = body.type === 'capture' && body.applied === true
          ? [
              { ...body, at: new Date().toISOString() },
              { at: new Date().toISOString(), type: 'transition', appId: body.appId, from: 'inbox', to: 'applied' },
            ]
          : [{ ...body, at: body.at ?? new Date().toISOString() }];
        // 两条事件先序列化，再通过 appendEvents 单次同步写入；不能出现只写了 capture、
        // transition 因 IO 错误没写的半状态。
        appendEvents(logFile, records);
        json(res, 200, buildState(logFile));
        return;
      }

      const file = STATIC.get(url.pathname);
      if (req.method === 'GET' && file) {
        const content = await readWebFile(file);
        res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(content);
        return;
      }

      json(res, 404, { error: '没有这个路径' });
    } catch (error) {
      json(res, 500, { error: String(error?.message ?? error) });
    }
  });

  return new Promise((resolvePromise, reject) => {
    // 端口被占是最常见的一种「起不来」：上一次的 serve 还开着。
    // 默认的未处理 'error' 事件会打一整页栈，让人以为是代码坏了 ——
    // 这里换成一句能直接照做的话。
    server.on('error', (error) => {
      if (error?.code === 'EADDRINUSE') {
        console.error(`\n  端口 ${port} 已被占用。`);
        console.error(`  · 可能是上一次的 jobdesk serve 还开着，先关掉它；`);
        console.error(`  · 或者换一个端口：jobdesk serve --port ${port + 1}\n`);
        const friendly = new Error(`端口 ${port} 已被占用`);
        friendly.expected = true;
        reject(friendly);
        return;
      }
      if (error?.code === 'EACCES') {
        console.error(`\n  没有权限绑定端口 ${port}（1024 以下的端口需要管理员）。换一个：--port ${port + 1}\n`);
        const friendly = new Error(`没有权限绑定端口 ${port}`);
        friendly.expected = true;
        reject(friendly);
        return;
      }
      reject(error);
    });

    server.listen(port, '127.0.0.1', () => {
      // 必须从 address() 取真实端口：传 0 时由系统分配，用入参拼出来的地址是错的
      // （测试就靠 port:0 起随机端口，拼错会让测试连到不存在的端口）。
      const actual = server.address()?.port ?? port;
      const address = `http://127.0.0.1:${actual}`;
      console.log(`\n  jobdesk 已启动  ${address}`);
      console.log(`  数据：${dataDir ?? logFile}`);
      console.log('  Ctrl+C 停止\n');
      resolvePromise({ server, address, port: actual });
    });
  });
}

/** 写入前的校验：只信任事件，不信任网页传来的状态。 */
export function validateEvent(body, logFile) {
  if (!body || typeof body !== 'object') return '事件必须是对象';

  // 待办：独立于投递，只校验自身字段
  if (body.type === 'todo') {
    if (!body.todoId) return 'todo 需要 todoId';
    const parsed = parseTodo(body.data ?? {});
    if (parsed.error) return parsed.error;
    const { events } = readEvents(logFile);
    if (foldTodos(events).some((item) => item.id === body.todoId)) return `todoId 已存在：${body.todoId}`;
    return null;
  }
  if (body.type === 'todoDone' || body.type === 'todoDrop' || body.type === 'todoEdit') {
    if (!body.todoId) return `${body.type} 需要 todoId`;
    const { events } = readEvents(logFile);
    const todo = foldTodos(events).find((item) => item.id === body.todoId);
    if (!todo) return `找不到待办：${body.todoId}`;
    if (todo.doneAt || todo.droppedAt) return `待办「${todo.title}」已经结束，不能再改`;
    if (body.type === 'todoEdit') {
      const parsed = parseTodo({ ...todo, ...(body.data ?? {}) });
      if (parsed.error) return parsed.error;
    }
    return null;
  }

  if (body.type === 'capture') {
    const company = String(body.data?.company ?? '').trim();
    const title = String(body.data?.title ?? '').trim();
    if (!company || !title) return '公司名和岗位名不能都空';
    if (!body.appId) return 'capture 需要 appId';
    const { events } = readEvents(logFile);
    if (fold(events).some((app) => app.id === body.appId)) return `appId 已存在：${body.appId}`;
    return null;
  }
  if (body.type === 'transition') {
    if (!body.appId) return 'transition 需要 appId';
    if (!STATES.includes(body.to)) return `未知状态：${body.to}`;
    const { events } = readEvents(logFile);
    const app = fold(events).find((item) => item.id === body.appId);
    if (!app) return '找不到这条投递';
    if (!canTransition(app.status, body.to)) return `不允许 ${app.status} → ${body.to}`;
    return null;
  }
  if (body.type === 'note') {
    if (!body.appId || !String(body.data?.text ?? '').trim()) return 'note 需要 appId 和内容';
    return null;
  }
  if (body.type === 'schedule') {
    if (!body.appId || !/^\d{4}-\d{2}-\d{2}/.test(String(body.data?.at ?? ''))) return 'schedule 需要合法日期';
    return null;
  }
  return `未知事件类型：${body.type}`;
}
