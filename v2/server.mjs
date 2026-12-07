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
import { AiError, PRESETS, chat, loadAiConfig, saveAiConfig } from './core/ai.mjs';
import { buildScoreMessages, parseScore } from './core/score.mjs';
import { buildAnalyzeMessages, parseAnalysis } from './core/analyze.mjs';
import { buildResumeReviewMessages, parseResumeReview } from './core/resume-ai.mjs';
import { buildResume, checkAts, toMarkdown, contactLine } from './core/resume.mjs';
import { RESUME_DIRECTIONS, buildAllTemplates, buildTemplate, findDirection, mergeTemplates } from './core/resume-templates.mjs';
import { compareRoleProjects, listRoleTemplates, recommendRoleTemplate, roleTemplateDocument } from './core/resume-role-templates.mjs'; // 工作台岗位目录、范例和空白草稿。
import { buildGallery, buildThumb, SAMPLE_PROFILE } from './core/resume-gallery.mjs'; // 示例只使用公开的虚构资料。
import { documentFromMarkdown, documentFromProfile, documentMarkdown, normalizeDocument, renderResumeDocument } from './core/resume-document.mjs'; // 结构化编辑与打印共用文档模型。
import { buildJdImageMessages, buildJdTextMessages, looksLikeJd, normalizeJdText, parseJdExtract } from './core/jd-import.mjs';
import { buildFitMessages, parseFit } from './core/resume-fit.mjs';
import { buildReviewMessages, parseReview } from './core/review.mjs';
import { MAX_RESUMES, addResume, findResume, readMine, removeResume, updateResume } from './core/resume-store.mjs';
import { importToMarkdown } from './core/resume-import.mjs';
import { exportResume, markdownToHtml } from './core/resume-export.mjs';
import { htmlToPdf } from './core/pdf-print.mjs';
import { extractPdfText } from './core/pdf-text.mjs'; // 检查正式打印结果的文字层。
import { findLayout, isKnownLayout, RESUME_LAYOUTS } from './core/resume-layouts.mjs'; // 复用版式清单与别名。
import { createBundle, inspectBundle, restoreBundle } from './core/bundle.mjs';
import { isTemplate, profileToText } from './core/profile.mjs';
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

/** 下载类响应（导出简历 / 数据包）：把二进制直接写回去，带文件名。 */
function binary(res, status, buffer, { mime, filename }) {
  // 文件名里不能有路径分隔符和 Windows 保留字符，否则下载会失败或被改名
  const safe = String(filename || 'download').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
  res.writeHead(status, {
    'content-type': mime,
    'content-length': buffer.length,
    'cache-control': 'no-store',
    // 中文文件名走 RFC 5987 的 filename*，否则浏览器会显示成一串乱码
    'content-disposition': `attachment; filename="export"; filename*=UTF-8''${encodeURIComponent(safe)}`,
  });
  res.end(buffer);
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
	const bodies=readJd(dataDir); // 列表只携带正文状态，按需读取实际内容。
	return {generatedAt,sources,total:total??leads.length,leads:leads.map((lead)=>({...lead,hasJd:Boolean(String(bodies[lead.key]??lead.jd??'').trim())})),scores:readScores(dataDir)}; // 供列表筛选和详情加载。
}

function resumeSnapshot(data_dir,resume_id){
	const resume=findResume(data_dir,String(resume_id)); // 始终从服务器本地读取已保存的版本。
	if(!resume?.markdown.trim()) return null; // 没有正文时不能冻结投递材料。
	return {id:newId('rs'),title:resume.title,markdown:resume.markdown,document:resume.document,layout:resume.layout,resumeId:resume.id,revision:resume.updatedAt}; // 将内容与排版一起冻结。
}

/** 画像：优先 data/profile.md，否则用一句话兜底。 */
/**
 * 我的能力画像（喂给模型的纯文本）。
 *
 * 为什么不再有「示例画像」兜底：以前这里在画像缺失时会返回一段写死的示范文本
 * （某个具体学生的技术栈）。那会让 AI 分析**拿假画像当真**，输出看起来很有道理、
 * 实际全是臆测的建议。现在画像缺失就返回空串，prompt 里会明确写「画像为空 → 一律记未提供」。
 */
function profileText(dataDir) {
  const file = join(dataDir, 'profile.json');
  if (!existsSync(file)) return '';
  try {
    const profile = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!profile || isTemplate(profile)) return '';
    return profileToText(profile);
  } catch {
    return '';
  }
}

/**
 * 读一个 JSON 请求体；失败时已经回过 400，返回 null 让调用方直接 return。
 *
 * 三个新接口都是「读 body → 解析 → 回结果」，把这段抽出来，
 * 免得每个接口重复一遍 try/catch 还各自漏一种情况。
 */
async function readJsonBody(req, res) {
  const raw = await readBody(req);
  if (!raw) {
    json(res, 400, { error: '请求体为空' });
    return null;
  }
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object') {
      json(res, 400, { error: '请求体得是一个 JSON 对象' });
      return null;
    }
    return body;
  } catch {
    json(res, 400, { error: '不是合法 JSON' });
    return null;
  }
}

/** 岗位池里已存的 JD 正文（key → 文本）。 */
function readJd(dataDir) {
  const file = join(dataDir, 'leads', 'jd.json');
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** 画像 JSON（用于生成简历）；没有或还是模板就当没有。 */
function readProfileJson(dataDir) {
  const file = join(dataDir, 'profile.json');
  if (!existsSync(file)) return null;
  try {
    const profile = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!profile || isTemplate(profile)) return null;
    return profile;
  } catch {
    return null;
  }
}

/** 简历方向模板（data/resumes/templates.json）。 */
function readTemplates(dataDir) {
  const file = join(dataDir, 'resumes', 'templates.json');
  if (!existsSync(file)) return [];
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeTemplates(dataDir, value) {
  const dir = join(dataDir, 'resumes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'templates.json'), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 「能不能用 AI」的统一判断：配置、模型、key 是否到位。 */
function aiStatus(dataDir) {
  const config = loadAiConfig(dataDir);
  return {
    configured: Boolean(config?.baseUrl && config?.model),
    model: config?.model ?? '',
    baseUrl: config?.baseUrl ?? '',
    // 绝不把 key 回给前端，只说「有没有」和「长什么样」
    hasKey: Boolean(config?.apiKey),
    maskedKey: maskKey(config?.apiKey),
    fromEnv: Boolean(config?.fromEnv),
    profileReady: profileText(dataDir).trim().length > 0,
    // 预设清单给前端做下拉：用户选一个，地址和模型自动填好
    presets: Object.entries(PRESETS).map(([key, value]) => ({
      key,
      baseUrl: value.baseUrl,
      model: value.model,
      vision: Boolean(value.vision),
    })),
  };
}

/** 只露头尾，中间打码：`sk-a…6201`。密钥本身永远不出服务端。 */
function maskKey(key) {
  const text = String(key ?? '');
  if (!text) return '';
  if (text.length <= 8) return '••••';
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

/** AI 岗位分析落盘（按岗位 key）。 */
function readAnalysis(dataDir) {
  const file = join(dataDir, 'leads', 'analysis.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function writeAnalysis(dataDir, value) {
  const file = join(dataDir, 'leads', 'analysis.json');
  mkdirSync(join(dataDir, 'leads'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** AI 简历审阅落盘（按岗位 key；没有目标岗位时用 __general__）。 */
function readResumeReview(dataDir) {
  const file = join(dataDir, 'resumes', 'review.json');
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function writeResumeReview(dataDir, value) {
  const dir = join(dataDir, 'resumes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'review.json'), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function startServer({ port = 5178, logFile, dataDir, printPdf=htmlToPdf }) {
	let active_prints=0; // 每个服务实例限制浏览器打印并发。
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

		if(req.method==='GET'&&url.pathname==='/api/leads/detail'){
			const key=url.searchParams.get('key'); // 按唯一键读取当前岗位。
			const lead=readLeads(dataDir).leads.find((item)=>item.key===key); // 校验该键仍在岗位池。
			if(!lead) return json(res,404,{error:'岗位池里没有这条岗位'}); // 让过期列表可以提示刷新。
			const jd=String(readJd(dataDir)[key]??lead.jd??'').trim(); // 正文从独立存储取回。
			return json(res,200,{...lead,jd,hasJd:Boolean(jd),resumeDirection:recommendRoleTemplate(lead.title,lead.direction)}); // 岗位详情同时提供可用模板推荐。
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
		const material=body.resumeId?resumeSnapshot(dataDir,body.resumeId):null; // 用户可选已保存的投递版本。
		if(body.resumeId&&!material) return json(res,400,{error:'所选简历没有可保存的内容'}); // 校验失败不写入投递。
		const at=new Date().toISOString(); // 同一批事件保持确定顺序。
		const data={company:lead.company,title:lead.title,city:lead.city,salary:lead.salary,url:lead.url,channel:lead.channel,kind:lead.kind,sourceId:lead.sourceId}; // 同时记录已知薪资。
		const records=[{at,type:'capture',appId,data},{at,type:'transition',appId,from:'inbox',to:'applied'}]; // 一次提交完整的已投记录。
		if(material) records.push({at,type:'resumeSnapshot',appId,data:material}); // 将材料固定在本次投递。
		appendEvents(logFile,records); // 不留下中间状态。
        json(res, 200, buildState(logFile));
        return;
      }

		if(req.method==='POST'&&url.pathname==='/api/applications/resume'){
			const body=await readJsonBody(req,res); // 读取用户明确选择的投递和简历。
			if(!body) return; // 错误已由公共入口返回。
			const app=fold(readEvents(logFile).events).find((entry)=>entry.id===body.appId); // 保证投递存在。
			if(!app) return json(res,404,{error:'找不到这条投递'}); // 不产生悬空事件。
			const material=resumeSnapshot(dataDir,body.resumeId); // 从已保存版本冻结一份内容。
			if(!material) return json(res,400,{error:'请先保存有内容的简历'}); // 空白草稿无法绑定。
			appendEvent(logFile,{type:'resumeSnapshot',appId:app.id,data:material}); // 追加历史版本，已有快照仍可回看。
			return json(res,200,buildState(logFile)); // 用更新后的详情替换当前页面。
		}

      // ── AI：状态 / 岗位分析 / 简历 ────────────────────────────────
      //
      // 四个共用约束：
      // 1. 没配模型时返回 400 + 一句能照做的话，前端把它显示成引导而不是报错；
      // 2. key 永远不回给前端；
      // 3. 结果落盘，重新打开页面不用再花一次调用；
      // 4. 画像为空时照常分析，但 prompt 里会要求一律记「未提供」——
      //    绝不拿示例画像冒充用户。

      if (req.method === 'POST' && url.pathname === '/api/ai/config') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const baseUrl = String(body.baseUrl ?? '').trim();
        const model = String(body.model ?? '').trim();
        const apiKeyInput = String(body.apiKey ?? '').trim();

        if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
          json(res, 400, { error: '接口地址要以 http:// 或 https:// 开头' });
          return;
        }
        if (!model) {
          json(res, 400, { error: '模型名不能为空（例如 deepseek-chat）' });
          return;
        }

        const existing = loadAiConfig(dataDir);
        // 留空表示「不改 key」：用户不该被迫为了换个模型重新粘贴一遍密钥
        const apiKey = apiKeyInput || existing?.apiKey || '';

        const saved = saveAiConfig(dataDir, {
          baseUrl: baseUrl.replace(/\/+$/, ''),
          model,
          apiKey,
        });

        json(res, 200, { ...aiStatus(dataDir), saved: { baseUrl: saved.baseUrl, model: saved.model } });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/ai/test') {
        const config = loadAiConfig(dataDir);
        if (!config) {
          json(res, 400, { error: '还没配置模型：先在上面填地址、模型和 key 并保存' });
          return;
        }
        const started = Date.now();
        try {
          // 最小的一次真实调用：能回话就说明地址、模型、key 三者都对
          const reply = await chat(config, [
            { role: 'user', content: '只回复两个字：可用' },
          ], { timeoutMs: 20000 });
          json(res, 200, {
            ok: true,
            ms: Date.now() - started,
            model: config.model,
            reply: String(reply).trim().slice(0, 40),
          });
        } catch (error) {
          json(res, 400, {
            ok: false,
            ms: Date.now() - started,
            error: error instanceof AiError ? error.message : String(error?.message ?? error),
          });
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/ai') {
        json(res, 200, aiStatus(dataDir));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/analysis') {
        const key = url.searchParams.get('key') ?? '';
        const cached = readAnalysis(dataDir)[key];
        if (!cached) {
          json(res, 404, { error: '这条岗位还没做过 AI 分析' });
          return;
        }
        json(res, 200, cached);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/analyze') {
        const body = await readJsonBody(req, res);
        if (!body) return;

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
          const jdMap = readJd(dataDir);
          const jd = jdMap[lead.key] ?? '';
          const profile = profileText(dataDir);
          const content = await chat(config, buildAnalyzeMessages({ lead, jd, profile }), { json: true });
          const analysis = parseAnalysis(content);

          // 第二双眼睛：换一个上下文审计草稿（只审不改）。
          // 评审失败要降级成「评审不可用」，不能把主结论也弄丢。
          let review = null;
          let reviewError = '';
          try {
            const reviewContent = await chat(config, buildReviewMessages({ kind: 'analysis', draft: analysis, jd, profile }), { json: true });
            review = parseReview(reviewContent);
          } catch (error) {
            reviewError = String(error?.message ?? error).slice(0, 120);
          }

          const cached = {
            key: lead.key,
            analysis,
            review,
            reviewError,
            at: new Date().toISOString(),
            model: config.model,
            hasJd: Boolean(jd),
          };
          const all = readAnalysis(dataDir);
          all[lead.key] = cached;
          writeAnalysis(dataDir, all);
          json(res, 200, cached);
        } catch (error) {
          json(res, 400, { error: error instanceof AiError ? error.message : String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const profile = readProfileJson(dataDir);
        if (!profile) {
          json(res, 400, { error: '还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份' });
          return;
        }

        const { leads } = readLeads(dataDir);
        const lead = body?.key ? leads.find((item) => item.key === body.key) : null;
        if (body?.key && !lead) {
          json(res, 404, { error: '岗位池里没有这条' });
          return;
        }

        const jd = lead ? (readJd(dataDir)[lead.key] ?? '') : '';
        const resume = buildResume({ profile, lead, jd, maxBullets: Number(body?.maxBullets) || 6 });
        const markdown = toMarkdown(resume);
        const ats = checkAts(resume, { jd });
        json(res, 200, {
          key: lead?.key ?? '',
          target: lead ? { company: lead.company, title: lead.title } : null,
          markdown,
          ats,
          contact: contactLine(resume),
          hasJd: Boolean(jd),
          hasContact: Boolean(contactLine(resume).trim()),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/resume/review') {
        const key = url.searchParams.get('key') ?? '';
        const cached = readResumeReview(dataDir)[key || '__general__'];
        if (!cached) {
          json(res, 404, { error: '这份简历还没做过 AI 审阅' });
          return;
        }
        json(res, 200, cached);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/review') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const profile = readProfileJson(dataDir);
        if (!profile) {
          json(res, 400, { error: '还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份' });
          return;
        }

        const { leads } = readLeads(dataDir);
        const lead = body?.key ? leads.find((item) => item.key === body.key) : null;
        if (body?.key && !lead) {
          json(res, 404, { error: '岗位池里没有这条' });
          return;
        }

        const config = loadAiConfig(dataDir);
        if (!config) {
          json(res, 400, { error: '还没配置模型：终端里跑 jobdesk ai --preset deepseek --key sk-xxx' });
          return;
        }

        const jd = lead ? (readJd(dataDir)[lead.key] ?? '') : '';
        const resume = buildResume({ profile, lead, jd, maxBullets: Number(body?.maxBullets) || 6 });
        const resumeMarkdown = toMarkdown(resume);

        try {
          const content = await chat(
            config,
            buildResumeReviewMessages({ resumeMarkdown, profile: profileText(dataDir), lead, jd }),
            { json: true },
          );
          const review = parseResumeReview(content);
          const slot = lead?.key ?? '__general__';
          const cached = { key: slot, review, at: new Date().toISOString(), model: config.model };
          const all = readResumeReview(dataDir);
          all[slot] = cached;
          writeResumeReview(dataDir, all);
          json(res, 200, cached);
        } catch (error) {
          json(res, 400, { error: error instanceof AiError ? error.message : String(error?.message ?? error) });
        }
        return;
      }

      // ── 方向简历模板 / JD 导入 / 简历诊断 ──────────────────────────
      //
      // 为什么不再「一条岗位生成一份简历」：池子里两千多条岗位，
      // 那样会碎成几百份互不一致的文件，也没法回答「我现在的主力简历是哪份」。
      // 现在固定几个方向模板，面对具体 JD 只产出「该怎么调」的诊断。

      if (req.method === 'GET' && url.pathname === '/api/resume/templates') {
        const profile = readProfileJson(dataDir);
        if (!profile) {
          json(res, 200, { profileReady: false, templates: [], directions: RESUME_DIRECTIONS });
          return;
        }
        const stored = readTemplates(dataDir);
        const generated = buildAllTemplates(profile);
        const merged = mergeTemplates(stored, generated);
        writeTemplates(dataDir, merged);
        json(res, 200, { profileReady: true, templates: merged, directions: RESUME_DIRECTIONS });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/templates') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const profile = readProfileJson(dataDir);
        if (!profile) {
          json(res, 400, { error: '还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份' });
          return;
        }

        const stored = readTemplates(dataDir);

        // 保存手改内容
        if (typeof body.markdown === 'string') {
          const id = String(body.id ?? '');
          if (!findDirection(id)) {
            json(res, 400, { error: `没有这个简历方向：${id}` });
            return;
          }
          const text = body.markdown.trim();
          if (!text) {
            json(res, 400, { error: '内容不能为空（要清空请用「重新生成」）' });
            return;
          }
          const current = mergeTemplates(stored, buildAllTemplates(profile));
          const next = current.map((item) =>
            item.id === id ? { ...item, markdown: text, edited: true, updatedAt: new Date().toISOString() } : item,
          );
          writeTemplates(dataDir, next);
          json(res, 200, { templates: next });
          return;
        }

        // 重新生成（手改过的会被保留，除非显式 force）
        const id = body.id ? String(body.id) : '';
        if (id && !findDirection(id)) {
          json(res, 400, { error: `没有这个简历方向：${id}` });
          return;
        }
        const force = body.force === true;
        const base = force ? (stored ?? []).filter((item) => item.id !== id) : stored;
        const generated = id ? [buildTemplate(profile, id)] : buildAllTemplates(profile);
        const merged = mergeTemplates(base, generated);
        // 全部生成时，未涉及的其它方向要保留
        const mergedAll = id
          ? mergeTemplates(stored, buildAllTemplates(profile)).map((item) => (item.id === id ? merged[0] ?? item : item))
          : merged;
        writeTemplates(dataDir, mergedAll);
        json(res, 200, { templates: mergedAll });
        return;
      }

      // ── 模板库：清单 / 缩略图 / 套用 ──────────────────────────────
      //
      // 两个 GET 是**纯读**（不落盘），写盘只发生在 POST /api/resume/apply。
      // 老的 GET /api/resume/templates 每次都会 writeTemplates —— 那是既有行为，
      // 本次不动，只在 README 记一笔（见 R12）。

      if (req.method === 'GET' && url.pathname === '/api/resume/gallery') {
        const profile = readProfileJson(dataDir);
        // 只读：readTemplates 不写盘，stored 仅用于在卡片上标「你改过这份」
        const stored = readTemplates(dataDir);
        try {
          const payload = buildGallery({
            profile,
            stored,
            view: url.searchParams.get('view') ?? 'direction',
            layout: url.searchParams.get('layout') ?? '',
            withThumbs: url.searchParams.get('thumbs') !== '0',
          });
          json(res, 200, payload);
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/resume/thumb') {
        const mode = url.searchParams.get('mode') ?? 'sample';
        // 只有 profile 模式才读画像：sample 模式不需要、也不该读（缩略图不许带真人信息）
        const profile = mode === 'profile' ? readProfileJson(dataDir) : null;
        try {
          const payload = buildThumb({
            direction: url.searchParams.get('direction') ?? '',
            layout: url.searchParams.get('layout') ?? '',
            mode,
            profile,
          });
          json(res, 200, payload);
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

		if(req.method==='GET'&&url.pathname==='/api/resume/workbench/templates'){
			return json(res,200,{templates:listRoleTemplates()}); // 公共目录无需读取任何私人档案。
		}

      if (req.method === 'POST' && url.pathname === '/api/resume/apply') {
        const body = await readJsonBody(req, res);
        if (!body) return;

		try{
			const direction=body.direction?findDirection(body.direction):null; // 兼容旧链接中的岗位方向。
			if(body.direction&&!direction) throw new Error('找不到这个简历方向'); // 拒绝无效的方向值。
			const include_sample=body.includeSample===true; // 只在用户显式选择时复制范例正文。
			if(include_sample&&!direction) throw new Error('请先选择岗位模板'); // 范例必须来自已知模板。
			if(body.layout&&!isKnownLayout(body.layout)) throw new Error('找不到这个简历版式'); // 校验模板参数。
			const layout=findLayout(body.layout??direction?.defaultLayout??'clean').key; // 将旧版式名转换为当前 ID。
			const document=direction?roleTemplateDocument(direction.key,{sample:include_sample}):normalizeDocument(); // 使用岗位范例或相同的空白结构。
			if(include_sample) document.sampleDraft=true; // 只标记由范例创建的稿件。
			if(!direction&&body.preset==='project') document.sections.unshift(document.sections.splice(1,1)[0]); // 兼容旧版式入口。
			const title=direction?direction.label.replace(/模板$/,'')+(include_sample?'示例简历':'简历'):'未命名简历'; // 列表中能区分范例与空白稿件。
			const resume=addResume(dataDir,{title:body.title??title,document,layout,source:'template'}); // 保存独立的可编辑草稿。
			json(res,200,{resume,used:readMine(dataDir).resumes.length,limit:MAX_RESUMES,warnings:[]}); // 返回新的编辑目标。
        } catch (error) {
          if (error?.name === 'ResumeLimitError') {
            json(res, 409, { error: error.message, ...error.detail });
            return;
          }
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

		if(req.method==='GET'&&url.pathname==='/api/resume/workbench/profile'){
			const profile=readProfileJson(dataDir); // 仅在用户打开填充面板时读取档案。
			if(!profile) return json(res,404,{error:'本机还没有可填充的求职档案，你可以直接填写简历'}); // 给出可继续编辑的路径。
			const document=documentFromProfile(profile); // 尚未写进草稿。
			const direction=findDirection(url.searchParams.get('direction')); // 排序使用已知岗位目录。
			if(direction) document.sections.find((section)=>section.kind==='projects').items.sort(compareRoleProjects(direction.key)); // 相关项目优先，保留所有事实。
			return json(res,200,document); // 内容由用户勾选并确认后才进入草稿。
		}

		if(req.method==='GET'&&url.pathname==='/api/resume/workbench/paper'){
			const id=url.searchParams.get('id'); // 已有简历使用自己的文档。
			const resume=id?findResume(dataDir,id):null; // 未传 ID 时渲染虚构模板示例。
			if(id&&!resume) return json(res,404,{error:'找不到这份简历'}); // 已删除的记录不显示示例替代。
			const direction_id=url.searchParams.get('direction'); // 岗位预览从公共目录取例子。
			const direction=!id&&direction_id?findDirection(direction_id):null; // 私人档案由自己的内容决定。
			if(!id&&direction_id&&!direction) return json(res,404,{error:'找不到这个简历方向'}); // 无效岗位不退回成其他范例。
			const layout=resume?.layout??findLayout(url.searchParams.get('layout')??direction?.defaultLayout).key; // 获取当前版式。
			const project_indices=layout==='modern'?[4,5]:layout==='onepage'?[2,6]:[0,1]; // 每套版式用少量虚构项目展示成品效果。
			const sample={...SAMPLE_PROFILE,headline:'软件开发工程师',projects:project_indices.map((index)=>SAMPLE_PROFILE.projects[index]),skills:SAMPLE_PROFILE.skills.slice(0,9)}; // 示例在一页里展示代表性经历。
			const document=resume?(resume.document??documentFromMarkdown(resume.markdown)):direction?roleTemplateDocument(direction.key,{sample:true}):documentFromProfile(sample); // 岗位范例和真实文件独立取数。
			if(!resume&&!direction&&url.searchParams.get('preset')==='project') document.sections.unshift(document.sections.splice(1,1)[0]); // 兼容旧版预览 URL。
			res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}); // 不缓存含真实资料的 HTML。
			res.end(renderResumeDocument(document,{layout,title:resume?.title??'虚构示例'})); // 交给 A4 缩略图显示。
			return; // 结束当前请求。
		}

      if (req.method === 'POST' && url.pathname === '/api/jd/import') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        // ① 直接贴文字：不需要模型也能存下来（只是不做字段抽取）
        if (typeof body.text === 'string' && body.text.trim()) {
          const text = normalizeJdText(body.text);
          if (!looksLikeJd(text)) {
            json(res, 400, { error: '这段文字不太像岗位描述：至少要有职责或要求这类内容' });
            return;
          }
          const config = loadAiConfig(dataDir);
          if (!config || body.extract === false) {
            json(res, 200, {
              extracted: false,
              jd: text,
              company: '',
              title: '',
              city: '',
              hardRequirements: [],
              keywords: [],
            });
            return;
          }
          try {
            const content = await chat(config, buildJdTextMessages({ text }), { json: true });
            const parsed = parseJdExtract(content);
            json(res, 200, { extracted: true, ...parsed });
          } catch (error) {
            // 抽取失败不该丢掉用户贴进来的原文
            json(res, 200, {
              extracted: false,
              partialError: String(error?.message ?? error),
              jd: text,
              company: '',
              title: '',
              city: '',
              hardRequirements: [],
              keywords: [],
            });
          }
          return;
        }

        // ② 截图：必须有多模态模型
        if (typeof body.image === 'string' && body.image.startsWith('data:image/')) {
          const config = loadAiConfig(dataDir);
          if (!config) {
            json(res, 400, { error: '识别截图需要模型：终端里跑 jobdesk ai --preset qwen-vl --key sk-xxx' });
            return;
          }
          try {
            const content = await chat(config, buildJdImageMessages({ imageDataUrl: body.image }), { json: true, timeoutMs: 90000 });
            const parsed = parseJdExtract(content);
            json(res, 200, { extracted: true, ...parsed });
          } catch (error) {
            const detail = String(error?.message ?? error);
            // 最常见的原因就是「模型不会看图」，把它翻译成人话
            const hint = /image|vision|content|invalid/i.test(detail)
              ? '当前模型可能不支持看图：换成 qwen-vl / gpt-4o 这类多模态模型，或直接把 JD 文字粘贴进来。'
              : detail;
            json(res, 400, { error: hint });
          }
          return;
        }

        json(res, 400, { error: '要么给 text（贴的 JD），要么给 image（截图的 data URL）' });
        return;
      }

      // ── 我的简历：最多 5 份，导入 / 编辑 / 导出 ──────────────────

      if (req.method === 'GET' && url.pathname === '/api/resume/layouts') {
        json(res, 200, { layouts: RESUME_LAYOUTS });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/resume/mine') {
        const store = readMine(dataDir);
        json(res, 200, {
          limit: MAX_RESUMES,
          used: store.resumes.length,
          resumes: store.resumes.map((item) => ({
            id: item.id,
            title: item.title,
            source: item.source,
			layout:item.layout, // 列表保留已选版式。
            importedFrom: item.importedFrom,
            chars: item.markdown.length,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          })),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/resume/mine/one') {
        const resume = findResume(dataDir, url.searchParams.get('id') ?? '');
        if (!resume) {
          json(res, 404, { error: '找不到这份简历' });
          return;
        }
		json(res,200,{...resume,document:resume.document??documentFromMarkdown(resume.markdown),originalMarkdown:resume.originalMarkdown??(resume.document?undefined:resume.markdown)}); // 旧档案按需载入可编辑表单和原文。
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/mine') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
          const resume = addResume(dataDir, {
            title: body.title,
            markdown: body.markdown,
            source: body.source ?? 'manual',
            importedFrom: body.importedFrom ?? '',
            layout: body.layout ?? 'classic',
			document:body.document, // 保存新建、导入或复制的结构化内容。
			originalMarkdown:body.originalMarkdown, // 保留旧内容或导入原文。
          });
          json(res, 200, { resume, used: readMine(dataDir).resumes.length, limit: MAX_RESUMES });
        } catch (error) {
          // 到上限是「预期内的拒绝」，给 409 + 可操作的信息
          if (error?.name === 'ResumeLimitError') {
            json(res, 409, { error: error.message, ...error.detail });
            return;
          }
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/mine/update') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        if (!body.id) {
          json(res, 400, { error: '缺少简历 id' });
          return;
        }
        try {
          const resume = updateResume(dataDir, String(body.id), {
            title: body.title,
            markdown: body.markdown,
            layout: body.layout,
			document:body.document, // 更新编辑字段和排版。
			expectedUpdatedAt:body.expectedUpdatedAt, // 校验页面打开时读到的版本。
          });
          json(res, 200, { resume, used: readMine(dataDir).resumes.length, limit: MAX_RESUMES });
        } catch (error) {
			json(res,error?.name==='ResumeConflictError'?409:400,{error:String(error?.message??error)}); // 告知页面保留冲突草稿。
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/mine/delete') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
          const removed = removeResume(dataDir, String(body.id ?? ''));
          json(res, 200, { removed: { id: removed.id, title: removed.title }, used: readMine(dataDir).resumes.length, limit: MAX_RESUMES });
        } catch (error) {
          json(res, 404, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/import') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const name = String(body.name ?? '');
        const base64 = String(body.data ?? '');
        if (!base64) {
          json(res, 400, { error: '没有收到文件内容' });
          return;
        }
        try {
          // base64 体积上限 12MB：再大就不是简历了
          const buffer = Buffer.from(base64, 'base64');
          if (buffer.length > 12 * 1024 * 1024) {
            json(res, 400, { error: '文件太大了（超过 12MB）' });
            return;
          }
          const result = importToMarkdown({ name, buffer });
			json(res,200,{...result,name,chars:result.markdown.length,document:documentFromMarkdown(result.markdown)}); // 导入一次即可进入表单。
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/export') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const format = String(body.format ?? 'md');
        const inlinePreview = body.inline === true;
        // 支持「导出存好的那份」或「导出当前编辑内容」
		const saved_snapshot=body.snapshotId?readEvents(logFile).events.find((event)=>event.type==='resumeSnapshot'&&event.appId===body.appId&&event.data?.id===body.snapshotId):null; // 只在目标投递下查找历史材料。
		const resume=body.snapshotId?saved_snapshot?.data:body.id?findResume(dataDir,String(body.id)):null; // 复用正式导出路径处理历史版本。
        try {
			if((body.id||body.snapshotId)&&!resume) return json(res,404,{error:'找不到这份简历'}); // 避免用其他内容替代不存在的档案。
			const document=!body.snapshotId&&body.document!==undefined?normalizeDocument(body.document):resume?.document; // 历史版本只能使用其冻结的内容。
			const markdown=document?documentMarkdown(document):(resume?.markdown??String(body.markdown??'')); // 旧档案继续支持 Markdown。
			if(!markdown.trim()&&!(document&&format==='html'&&inlinePreview)) return json(res,400,{error:'请先填写简历内容'}); // 空草稿可以预览。
          const layout = resume?.layout ?? body.layout ?? 'classic';
			const title=resume?.title??String(body.title??'简历'); // 正式导出使用当前档案标题。
		if(format==='pdf'||format==='check'){
			if(active_prints>=2) return json(res,429,{error:'当前有两份简历正在打印，请稍后重试'}); // 防止并发启动过多浏览器。
			const cancellation=new AbortController(); // 客户端断开时取消该打印。
			const cancel=()=>cancellation.abort(); // 绑定本次 HTTP 响应的生命周期。
			res.once('close',cancel); // 响应中途关闭时触发取消。
			active_prints++; // 取得一个并发名额。
			try{
			const html=document?renderResumeDocument(document,{title,layout}):markdownToHtml(markdown,{title,layout}); // 和预览共用同一套结构化渲染。
				const pdf=await printPdf(html,{signal:cancellation.signal}); // 其他页面和自动保存仍能响应。
				if(res.destroyed) return; // 客户端离开后不再回写。
				if(format==='check') return json(res,200,extractPdfText(pdf)); // 返回本机提取到的原始阅读顺序。
				return binary(res,200,pdf,{mime:'application/pdf',filename:title+'.pdf'}); // 发送生成的投递文件。
			}finally{
				active_prints--; // 任何结果都释放并发名额。
				res.off('close',cancel); // 清理本次监听器。
			}
		}
			const out=document&&format==='html'?{buffer:Buffer.from(renderResumeDocument(document,{title,layout}),'utf8'),mime:'text/html; charset=utf-8',ext:'html'}:exportResume(markdown,format,{title,layout}); // Word 和 Markdown 继续走原导出器。
          if (inlinePreview && format === 'html') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            res.end(out.buffer);
            return;
          }
          binary(res, 200, out.buffer, { mime: out.mime, filename: `${resume?.title ?? '简历'}.${out.ext}` });
        } catch (error) {
			if(!res.destroyed) json(res,400,{error:String(error?.message??error)}); // 已断开的客户端无需响应。
        }
        return;
      }

      // ── 数据包：一个文件带走 / 带回来 ────────────────────────────

      if (req.method === 'GET' && url.pathname === '/api/bundle') {
        try {
          const withKey = url.searchParams.get('withKey') === '1';
          const { buffer, manifest } = createBundle(dataDir, { withKey });
          binary(res, 200, buffer, {
            mime: 'application/zip',
            filename: `jobdesk-bundle-${new Date().toISOString().slice(0, 10)}.zip`,
          });
          // 把清单塞进响应头，前端不用解压也能显示内容
          void manifest;
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/bundle/inspect') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
          const { manifest } = inspectBundle(Buffer.from(String(body.data ?? ''), 'base64'));
          json(res, 200, { manifest });
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/bundle/restore') {
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
          const result = restoreBundle(Buffer.from(String(body.data ?? ''), 'base64'), dataDir);
          json(res, 200, {
            restored: result.restored,
            backedUp: result.backedUp.length,
            exportedAt: result.manifest.exportedAt,
          });
        } catch (error) {
          json(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/fit') {
        const body = await readJsonBody(req, res);
        if (!body) return;

        const jd = normalizeJdText(body.jd ?? '');
        if (!looksLikeJd(jd)) {
          json(res, 400, { error: '这条 JD 太短或不像招聘内容，先补全再诊断' });
          return;
        }

		const mine=body.resumeId?findResume(dataDir,String(body.resumeId)):null; // 新入口诊断选定的投递档案。
		const picked=body.resumeId?(mine&&{...mine,name:mine.title}):readTemplates(dataDir).find((item)=>item.id===String(body.id??'')); // 旧调用仍可按方向模板 ID 诊断。
        if (!picked) {
			json(res,404,{error:'找不到选中的简历'}); // 已删除的档案需要重新选择。
          return;
        }
		if(!picked.markdown.trim()) return json(res,400,{error:'请先填写并保存这份简历'}); // 空白草稿不能用于匹配。

        const config = loadAiConfig(dataDir);
        if (!config) {
          json(res, 400, { error: '还没配置模型：终端里跑 jobdesk ai --preset deepseek --key sk-xxx' });
          return;
        }

        try {
          const content = await chat(
            config,
            buildFitMessages({ resumeMarkdown: picked.markdown, jd, directionLabel: picked.name }),
            { json: true },
          );
          const fit = parseFit(content);

          let review = null;
          let reviewError = '';
          try {
            const reviewContent = await chat(
              config,
              buildReviewMessages({ kind: 'fit', draft: fit, jd, profile: mine ? '' : profileText(dataDir), resumeMarkdown: picked.markdown }),
              { json: true },
            );
            review = parseReview(reviewContent);
          } catch (error) {
            reviewError = String(error?.message ?? error).slice(0, 120);
          }

          json(res, 200, {
            id: picked.id,
            name: picked.name,
            fit,
            review,
            reviewError,
            at: new Date().toISOString(),
            model: config.model,
            jdChars: jd.length,
			resumeUpdatedAt:mine?.updatedAt, // 复制建议前验证诊断使用的简历版本。
          });
        } catch (error) {
          json(res, 400, { error: error instanceof AiError ? error.message : String(error?.message ?? error) });
        }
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
