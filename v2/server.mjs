/**
 * server.mjs —— 本地 HTTP 服务。零依赖，只用 node:http。
 *
 * 网页是只读视图：它只发两类请求 —— GET /api/state 和 POST /api/events。
 * 所有写入都还原成一条事件，跟 CLI 走同一个 appendEvent。
 *
 * 只监听 127.0.0.1，不接受外部连接。
 */

import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendEvent, appendEvents, newId, readEvents } from './store/log.mjs';
import { commitScan, readJdMap, readLeads, readManualJd, saveJd } from './store/leads.mjs';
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
import { MAX_RESUMES, activeResumeCount, addResume, findResume, moveResume, readMine, resumeShelf, updateResume } from './core/resume-store.mjs';
import { importToMarkdown } from './core/resume-import.mjs';
import { exportResume, markdownToHtml } from './core/resume-export.mjs';
import { htmlToPdf } from './core/pdf-print.mjs';
import { extractPdfText } from './core/pdf-text.mjs'; // 检查正式打印结果的文字层。
import { findLayout, isKnownLayout, RESUME_LAYOUTS } from './core/resume-layouts.mjs'; // 复用版式清单与别名。
import { createBundle, inspectBundle, restoreBundle } from './core/bundle.mjs';
import { applyProfileEdits, editableProfile, isTemplate, profileToText } from './core/profile.mjs';
import { fold, foldDetailed, canCorrectStage, canTransition, isKnownStatus, matchLeadApplication, LABEL, STATES, nextStates, checkInvariants } from './core/model.mjs';
import { snapshot } from './core/views.mjs';
import { buildDigest } from './core/digest.mjs';
import { describeHealth, readHealth, summarizeHealth } from './store/health.mjs';
import { readGone } from './store/lifecycle.mjs';
import { nextWindow, recruitPhase } from './core/timeline.mjs';
import { DIRECTIONS } from './core/direction.mjs';
import { foldTodos, parseTodo, todoDigest } from './core/todo.mjs';
import { parseCalendarDate } from './core/date.mjs';
import { foldInterview, INTERVIEW_RATING_TO_REVIEW, INTERVIEW_STAGES, normalizeStudyQuestion, parseInterviewSession, parseStudyCard, parseStudyMarkdown, STUDY_RATINGS } from './core/interview.mjs';
import { buildJobPrepMessages, parseJobPrep } from './core/job-prep-ai.mjs';
import { buildInterviewImportMessages, parseInterviewImport } from './core/interview-import-ai.mjs';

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
let FRONTEND = null;
for (const candidate of [importMetaDir(), bundledDir()]) {
  if (!candidate) continue;
  const dir = join(candidate, 'web');
  if (existsSync(dir)) {
    WEB = dir;
  }
  const frontend_dirs = [join(candidate, 'build', 'frontend'), join(candidate, 'web-vue')];
  FRONTEND = frontend_dirs.find((dir) => existsSync(join(dir, 'index.html'))) ?? FRONTEND;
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

function safeFrontendPath(name) {
	const parts = String(name).split('/');
	return parts.length > 0 && parts.every((part) => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..');
}

async function readFrontendFile(name) {
	if (!safeFrontendPath(name)) throw new Error('前端资源路径无效');
	const asset_key = `vue:${name}`;
	const from_sea = await loadSeaAssets();
	if (from_sea) {
		try {
			return Buffer.from(from_sea(asset_key));
		} catch {
			/* 旧版单文件程序没有 Vue 资源时回退到源码界面。 */
		}
	}
	if (FRONTEND) return readFileSync(join(FRONTEND, ...name.split('/')));
	throw new Error(`找不到 Vue 页面资源 ${name}`);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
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
for(const route of ['today','board','calendar','jobs','funnel','resume','daily','settings']) STATIC.set(`/${route}`,'index.html'); // 干净页面路径仍由同一个工作台入口处理。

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

const resume_file_limit=12*1024*1024; // 简历原文件上限。
const resume_request_limit=4*Math.ceil(resume_file_limit/3)+8*1024; // Base64 正文加文件名与 JSON 开销。
const resume_save_request_limit=64*1024*1024; // 结构化文档与保留原文会同时进入保存请求。
const jd_image_file_limit=8*1024*1024; // 岗位截图原文件上限。
const jd_image_request_limit=4*Math.ceil(jd_image_file_limit/3)+64*1024; // Base64 图片与 JSON 开销。
const bundle_file_limit=32*1024*1024; // 网页数据包允许上传的 ZIP 大小。
const bundle_json_limit=4*Math.ceil(bundle_file_limit/3)+8*1024; // 兼容仍使用 Base64 JSON 的客户端。
const bundle_options={maxBytes:128*1024*1024}; // 限制网页备份实际解压后的内存用量。
const bundle_limit_message='网页数据包上限为 32 MB，解压后最多 128 MB。更大的数据包请使用命令行处理。'; // 导入和导出都说明限制。

class BodyLimitError extends Error {}

function readBody(req,limit=256*1024,{binaryBody=false}={}) {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
		if(chunks.length) chunks.length=0; // 超限后释放已缓冲的内容，继续排空请求。
		reject(new BodyLimitError('请求体过大')); // 保持连接可返回明确的 HTTP 错误。
        return;
      }
      chunks.push(chunk);
    });
	req.on('end',()=>{ // 原始 ZIP 无需转为 UTF-8。
		const body=Buffer.concat(chunks); // 仅合并未超限的内容。
		resolvePromise(binaryBody?body:body.toString('utf8')); // 普通 JSON 保持原来的返回值。
	});
    req.on('error', reject);
  });
}

async function readBundleUpload(req,res){
	const type=String(req.headers['content-type']??'').split(';')[0].trim().toLowerCase(); // 新网页传 ZIP，旧网页仍可传 JSON。
	let buffer; // 两种传输格式共用解压与文件大小检查。
	if(['application/zip','application/octet-stream'].includes(type)){
		buffer=await readBody(req,bundle_file_limit,{binaryBody:true}).catch((error)=>{
			if(!(error instanceof BodyLimitError)) throw error; // 连接故障沿用通用处理。
			json(res,413,{error:bundle_limit_message}); // 直接告知网页 ZIP 上限。
			return null; // 超限不进入后续解析。
		});
		if(!buffer) return null; // 响应已发送。
	}else{
		const body=await readJsonBody(req,res,bundle_json_limit,bundle_limit_message); // 保留 Ubuntu 验证脚本和旧客户端的协议。
		if(!body) return null; // JSON 请求已报错。
		buffer=Buffer.from(String(body.data??''),'base64'); // 校验解码后的文件。
	}
	if(buffer.length>bundle_file_limit){json(res,413,{error:bundle_limit_message});return null;} // 防止 JSON 额外空间绕过文件上限。
	if(!buffer.length){json(res,400,{error:'请选择有效的 ZIP 数据包'});return null;} // 提示空文件。
	return buffer; // 原始 ZIP 可直接检查或恢复。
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
  const {apps,deleted}=foldDetailed(events); // 共享正常列表和最近删除的同一份事件快照。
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
      contacted: event.type === 'capture' && (event.contacted === true || event.applied === true || event.data?.contacted === true),
    });
  }

  return {
    ...data,
    deletedApplications:deleted.map(({id,company,title,status,stageVersion,deletedAt})=>({id,company,title,status,stageVersion,deletedAt})).sort((left,right)=>right.deletedAt.localeCompare(left.deletedAt)), // 仅返回恢复列表需要的字段。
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
	const latest_scan=readHealth(dataDir,{limit:1})[0]; // 包括未更新岗位池的全失败尝试。
	const scan=latest_scan&&(!generatedAt||latest_scan.at>=generatedAt)?latest_scan:sources?.length?{at:generatedAt,sources}:null; // 兼容只有岗位池快照的旧数据。
	const bodies=readJdMap(dataDir); // 列表只携带正文状态，按需读取实际内容。
	return {generatedAt,sources,scan,total:total??leads.length,leads:leads.map(({jd,...lead})=>({...lead,hasJd:Boolean(String(bodies[lead.key]??jd??'').trim())})),scores:readScores(dataDir)}; // 旧存档的正文也留到详情按需读取。
}

const sample_review_required='请先在简历编辑器中核对示例内容，并确认转为正式稿'; // 导出与投递共用提示。

function findJobTarget(data_dir,key){
	const lead=readLeads(data_dir).leads.find((item)=>item.key===key); // 只采用真实岗位池元数据。
	return lead?{key:lead.key,company:lead.company,title:lead.title,city:lead.city}:null; // 草稿保留岗位名称，即使以后下线。
}

function resumeSnapshot(data_dir,resume_id){
	const resume=findResume(data_dir,String(resume_id)); // 始终从服务器本地读取已保存的版本。
	if(!resume?.markdown.trim()) return null; // 没有正文时不能冻结投递材料。
	return {id:newId('rs'),title:resume.title,markdown:resume.markdown,document:resume.document,layout:resume.layout,resumeId:resume.id,revision:resume.updatedAt,jobTarget:resume.jobTarget}; // 将内容、排版和岗位一起冻结。
}

function hasResumeSnapshot(app,resume_id,revision){
	return revision!==undefined&&Boolean(app?.resumeSnapshots?.some((item)=>item.resumeId===String(resume_id)&&item.revision===revision)); // 同一草稿的同一版本只保存一次。
}

function resumeLibrary(data_dir){
	const groups={resumes:[],archived:[],trash:[]}; // 每份档案只出现在所属位置。
	for(const item of readMine(data_dir).resumes){
		groups[resumeShelf(item)].push({
			id:item.id,title:item.title,source:item.source,layout:item.layout, // 只传列表所需字段。
			sampleDraft:item.document?.sampleDraft===true,jobTarget:item.jobTarget,importedFrom:item.importedFrom, // 保留工作流所需标记。
			chars:item.markdown.length,createdAt:item.createdAt,updatedAt:item.updatedAt, // 正文按需打开。
			archivedAt:item.archivedAt,deletedAt:item.deletedAt, // 用于显示归档和删除时间。
		});
	}
	return {limit:MAX_RESUMES,used:groups.resumes.length,...groups}; // 原列表继续只表示在用档案。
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
async function readJsonBody(req,res,limit,limit_message){
	let raw; // 超限时先返回易懂的提示，再结束当前接口。
	try{raw=await readBody(req,limit);}catch(error){
		if(!(error instanceof BodyLimitError)||!limit_message) throw error; // 其他请求使用通用错误处理。
		json(res,413,{error:limit_message}); // 简历上传提供文件大小上限。
		return null; // 不进入解析。
	}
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

function leadDetail(data_dir,lead){
	const jd=String(readJdMap(data_dir)[lead.key]??lead.jd??'').trim(); // 手工正文、扫描正文和旧存档按顺序兼容。
	const manual=Object.hasOwn(readManualJd(data_dir),lead.key); // 只允许网页编辑用户补充的正文。
	return {...lead,jd,hasJd:Boolean(jd),manualJd:manual,resumeDirection:recommendRoleTemplate(lead.title,lead.direction)}; // 详情和保存共用同一形状。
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

function readProfileEditor(file){
	const raw=existsSync(file)?readFileSync(file,'utf8'):''; // 同时从同一份文件计算版本与读取内容。
	const profile=raw?JSON.parse(raw.replace(/^\uFEFF/,'')):{}; // 空的新安装可直接创建档案。
	if(!profile||typeof profile!=='object'||Array.isArray(profile)) throw new Error('本机求职档案格式无法读取'); // 保护既有文件。
	const revision=createHash('sha256').update(raw).digest('hex'); // 发现另一个网页或 CLI 对原文件的修改。
	return {profile,revision}; // 编辑入口只返回整理过的可编辑字段。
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

export function startServer({ port = 5178, logFile, dataDir, printPdf=htmlToPdf, scanJobs=scanAll }) {
	let active_prints=0; // 每个服务实例限制浏览器打印并发。
	let scan_busy=false; // 网页简报和岗位池共用扫描锁。
	const scan_and_commit=async()=>{
		if(scan_busy) throw Object.assign(new Error('已在抓取岗位，请稍候'),{status:409}); // 防止两个网页请求同时覆盖扫描结果。
		scan_busy=true; // 先标记再启动各来源。
		try{
			const {leads,report}=await scanJobs({}); // 使用正常的招聘源入口。
			return {...commitScan(dataDir,leads,{report}),report}; // 扫描统计与历史记录一致。
		}finally{scan_busy=false;} // 成功失败都允许下一轮。
	};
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
        json(res, 200, { ok: true, at: new Date().toISOString(), applicationTrash: true });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        json(res, 200, buildState(logFile));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/interviews') {
        const events = readEvents(logFile).events;
        const applications = fold(events);
        json(res, 200, foldInterview(events, applications));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/interviews/summary') {
        const events = readEvents(logFile).events;
        const applications = fold(events);
        const day = localDay(new Date());
		const review_due = foldInterview(events, applications).cards.filter((card) => (card.answer || card.reviewCount > 0) && card.dueDate <= day).length;
        json(res, 200, { day, reviewDue: review_due });
        return;
      }

		if(req.method==='POST'&&url.pathname==='/api/interviews/import-preview'){
			const body=await readJsonBody(req,res,1024*1024,'题库预览请求过大，请拆分文件后重试'); // JSON 换行转义会扩大合法 Markdown 的传输体积。
			if(!body) return;
			const parsed=parseStudyMarkdown(body.markdown);
			if(parsed.error){json(res,400,{error:parsed.error});return;}
			const events=readEvents(logFile).events;
			const current=foldInterview(events,fold(events));
			const active=new Set(current.cards.map((card)=>normalizeStudyQuestion(card.question)));
			const archived=new Set(current.archivedCards.map((card)=>normalizeStudyQuestion(card.question)));
			const cards=parsed.cards.map((card)=>{
				const normalized=normalizeStudyQuestion(card.question);
				return {...card,sourceId:String(card.sourceLine??''),sourceQuestion:card.question,importStatus:active.has(normalized)?'已有题目':archived.has(normalized)?'已归档':card.duplicateLines?.length?'文件内重复':'待导入'};
			});
			json(res,200,{cards,totalCount:parsed.totalCount,uniqueCount:cards.length,duplicates:parsed.duplicates,filename:String(body.filename??'').trim().slice(0,200)});
			return;
		}

		if(req.method==='POST'&&url.pathname==='/api/interviews/import-assist'){
			const body=await readJsonBody(req,res,512*1024,'AI 整理请求过大，请减少题目数量或分批处理'); // 每次仅发送明确选择的题目。
			if(!body) return;
			const parsed=parseStudyMarkdown(body.markdown); // 服务端重新解析，不能信任浏览器传来的题目内容。
			if(parsed.error) return json(res,400,{error:parsed.error});
			const selected_ids=Array.isArray(body.sourceIds)?[...new Set(body.sourceIds.map((item)=>String(item)))] : []; // 限制到用户明确选择的稳定行号。
			if(!selected_ids.length||selected_ids.length>50) return json(res,400,{error:'请先选择 1 至 50 道题目进行 AI 整理'});
			const selected=parsed.cards.filter((card)=>selected_ids.includes(String(card.sourceLine??'')));
			if(selected.length!==selected_ids.length) return json(res,400,{error:'部分题目来源已变化，请重新解析后再试'});
			const events=readEvents(logFile).events; // 本地题库是唯一可信候选集。
			const current=foldInterview(events,fold(events));
			const all_candidates=[
				...parsed.cards.filter((card)=>!selected_ids.includes(String(card.sourceLine??''))).map((card)=>({kind:'import',sourceId:String(card.sourceLine??''),question:card.question})),
				...current.cards.map((card)=>({kind:'active',sourceId:card.id,question:card.question})),
				...current.archivedCards.map((card)=>({kind:'archived',sourceId:card.id,question:card.question})),
			];
			const grams=(value)=>{const normalized=normalizeStudyQuestion(value);const result=new Set();for(let index=0;index<normalized.length-1;index++)result.add(normalized.slice(index,index+2));if(!result.size&&normalized)result.add(normalized);return result;}; // 以字符二元组粗筛中英文近似题。
			const existing=[];
			for(const question of selected){
				const source_grams=grams(question.question);
				const ranked=all_candidates.map((candidate)=>{const candidate_grams=grams(candidate.question);let shared=0;for(const value of candidate_grams)if(source_grams.has(value))shared++;const score=shared/Math.max(1,source_grams.size+candidate_grams.size-shared);return {candidate,score};}).filter((item)=>item.score>=0.08).sort((left,right)=>right.score-left.score).slice(0,4);
				for(const item of ranked) if(!existing.some((candidate)=>candidate.kind===item.candidate.kind&&candidate.sourceId===item.candidate.sourceId)) existing.push(item.candidate);
			}
			const config=loadAiConfig(dataDir);
			if(!config) return json(res,400,{error:'还没配置模型：请先在 AI 设置中配置后再使用整理建议'});
			try{
				const suggestions=parseInterviewImport(await chat(config,buildInterviewImportMessages({questions:selected.map((card)=>({sourceId:String(card.sourceLine),question:card.question,categories:card.categories})),existing}),{json:true,timeoutMs:60000}),selected.map((card)=>({sourceId:String(card.sourceLine),question:card.question})),existing);
				if(suggestions.error) return json(res,502,{error:suggestions.error});
				return json(res,200,{model:config.model,...suggestions});
			}catch(error){return json(res,error instanceof AiError?502:500,{error:error instanceof Error?error.message:'AI 整理建议暂时不可用'});}
		}

		if(req.method==='POST'&&url.pathname==='/api/interviews/job-prep'){
			const body=await readJsonBody(req,res,64*1024,'岗位准备请求无效'); // 仅传投递编号，资料由服务端按当前数据读取。
			if(!body) return;
			const events=readEvents(logFile).events;
			const applications=fold(events);
			const application=applications.find((item)=>item.id===String(body.appId??''));
			if(!application) return json(res,404,{error:'岗位已移除，请刷新看板后重试'});
			const app_events=events.filter((item)=>item.appId===application.id);
			const capture=app_events.find((item)=>item.type==='capture');
			const lead=application.leadKey?readLeads(dataDir).leads.find((item)=>item.key===application.leadKey):null;
			const saved_jd=application.leadKey?readJdMap(dataDir)[application.leadKey]??lead?.jd??'':'';
			const jd=String(capture?.data?.jd??saved_jd??'').trim();
			const sources=[];
			if(jd) sources.push({id:'job-description',type:'job description',label:'岗位描述',text:jd});
			const snapshot_event=app_events.filter((item)=>item.type==='resumeSnapshot').at(-1);
			const resume_text=String(snapshot_event?.data?.markdown??'').trim();
			if(resume_text) sources.push({id:'resume-snapshot',type:'resume snapshot',label:'最近投递简历快照',text:resume_text});
			const recent_sessions=foldInterview(events,applications).sessions.filter((item)=>item.appId===application.id).slice(-5);
			for(const session of recent_sessions){
				for(const question of session.questions){
					if(question.question.trim()) sources.push({id:`interview-${question.id}`,type:'interview question',label:`${INTERVIEW_STAGES[session.stage]??session.stage}面经问题`,text:question.question});
				}
			}
			const interview_state=foldInterview(events,applications);
			const relevant_cards=interview_state.cards.filter((card)=>card.companies.includes(application.company)||recent_sessions.some((session)=>session.questions.some((question)=>question.studyCardId===card.id))).slice(0,10);
			for(const card of relevant_cards) sources.push({id:`card-${card.id}`,type:'study card',label:`题库 · ${card.categories.join(' / ')||card.category}`,text:card.question});
			if(!sources.length) return json(res,400,{error:'这个岗位还没有 JD、面经或投递简历等可供分析的材料。补充材料后再试。'});
			const config=loadAiConfig(dataDir);
			if(!config) return json(res,400,{error:'还没配置模型：请先在 AI 设置中配置后再生成岗位准备建议'});
			const input={company:application.company,title:application.title,stage:LABEL[application.status]??application.status,sources:sources.slice(0,25)};
			try{
				const result=parseJobPrep(await chat(config,buildJobPrepMessages(input),{json:true,timeoutMs:60000}),input.sources);
				if(result.error) return json(res,502,{error:result.error});
				return json(res,200,{model:config.model,job:{company:application.company,title:application.title,stage:input.stage},sources:input.sources.map(({id,type,label})=>({id,type,label})),...result});
			}catch(error){return json(res,error instanceof AiError?502:500,{error:error instanceof Error?error.message:'岗位准备建议暂时不可用'});}
		}

		if(req.method==='POST'&&url.pathname==='/api/interviews/job-prep/save'){
			const body=await readJsonBody(req,res,16*1024,'准备任务内容过大');
			if(!body) return;
			const application=fold(readEvents(logFile).events).find((item)=>item.id===String(body.appId??''));
			if(!application) return json(res,404,{error:'岗位已移除，请刷新看板后重试'});
			const request_id=String(body.requestId??'');
			if(!/^[0-9a-f-]{36}$/i.test(request_id)) return json(res,400,{error:'准备任务请求编号无效，请重新确认'});
			if(!Array.isArray(body.plans)||!body.plans.length||body.plans.length>5) return json(res,400,{error:'请选择 1 至 5 项准备计划'});
			const plans=body.plans.map((item)=>({title:String(item?.title??'').trim().slice(0,160),minutes:Math.max(5,Math.min(120,Number(item?.minutes)||15)),sources:Array.isArray(item?.sources)?item.sources.map((source)=>String(source).trim().slice(0,100)).filter(Boolean).slice(0,5):[]}));
			if(plans.some((item)=>!item.title)||new Set(plans.map((item)=>item.title)).size!==plans.length) return json(res,400,{error:'准备计划标题不能为空且不能重复'});
			const prior_events=readEvents(logFile).events;
			const todo_ids=plans.map((_,index)=>`jobprep-${request_id}-${index}`);
			const already_saved=todo_ids.filter((id)=>prior_events.some((event)=>event.type==='todo'&&event.todoId===id)).length;
			if(already_saved===todo_ids.length) return json(res,200,{state:buildState(logFile),saved:todo_ids.length,replayed:true});
			if(already_saved) return json(res,409,{error:'准备任务批次状态不完整，请刷新今天页后再核对'});
			const at=new Date().toISOString();
			const date=localDay(new Date());
			const records=plans.map((item,index)=>({at,type:'todo',todoId:todo_ids[index],data:{title:`${application.company} · ${item.title}`,date,note:`AI 建议 · ${item.minutes} 分钟${item.sources.length?` · 依据：${item.sources.join('、')}`:''}`,appId:application.id}}));
			appendEvents(logFile,records); // 整批待办一次写入，失败时不会出现半批状态。
			return json(res,200,{state:buildState(logFile),saved:records.length});
		}

      if (req.method === 'GET' && url.pathname === '/api/leads') {
        json(res, 200, buildLeads(dataDir));
        return;
      }

		if(req.method==='GET'&&url.pathname==='/api/applications/original'){
			const app_id=url.searchParams.get('appId'); // 按投递编号关联原文。
			const {events}=readEvents(logFile); // 读取一份一致的事件快照。
			const app=fold(events).find(item=>item.id===app_id); // 已删除岗位按不存在处理。
			if(!app) return json(res,404,{error:'岗位已移除，请刷新看板'}); // 不暴露已删除内容。
			const event=events.find(item=>item.type==='capture'&&item.appId===app_id); // 读取首次确认时的原文。
			const lead=app.leadKey?readLeads(dataDir).leads.find(item=>item.key===app.leadKey):null; // 只查精确关联岗位。
			const jd=app.leadKey?readJdMap(dataDir)[app.leadKey]??lead?.jd??'':''; // 沿用岗位池保存的 JD。
			const capture_jd=typeof event?.data?.jd==='string'?event.data.jd:''; // 截图识别内容属于首次登记材料。
			return json(res,200,{original:typeof event?.data?.original==='string'?event.data.original:'',jd:capture_jd|| (typeof jd==='string'?jd:''),jd_source:capture_jd?'capture':jd?'pool':''}); // 大文本不进入列表状态并标明来源。
		}

		if(req.method==='GET'&&url.pathname==='/api/leads/detail'){
			const key=url.searchParams.get('key'); // 按唯一键读取当前岗位。
			const {leads}=readLeads(dataDir); // 旧记录匹配需要检查池中是否存在歧义。
			const lead=leads.find((item)=>item.key===key); // 校验该键仍在岗位池。
			if(!lead) return json(res,404,{error:'岗位池里没有这条岗位'}); // 让过期列表可以提示刷新。
			const application=matchLeadApplication(fold(readEvents(logFile).events),lead,leads); // 展示服务端会沿用的投递。
			return json(res,200,{...leadDetail(dataDir,lead),applicationId:application?.id??null}); // 正文与已确认的投递关联一起返回。
		}

		if(req.method==='POST'&&url.pathname==='/api/leads/jd'){
			const body=await readJsonBody(req,res); // 接收用户确认粘贴的文本。
			if(!body) return; // 非法请求已经反馈。
			const lead=readLeads(dataDir).leads.find((item)=>item.key===body.key); // 禁止写入不存在的岗位。
			if(!lead) return json(res,404,{error:'岗位池里没有这条岗位'}); // 岗位可能已下线。
			const jd=typeof body.jd==='string'?body.jd.replace(/\r\n?/g,'\n').trim():''; // 保留正文的段落和换行。
			if(!jd||jd.length>20000) return json(res,400,{error:'请粘贴 1 至 20000 字的职位描述'}); // 避免保存空内容或截断正文。
			const current=leadDetail(dataDir,lead); // 与用户打开详情时的内容比较。
			if(current.manualJd&&jd===current.jd) return json(res,200,current); // 同一保存重试安全。
			if((current.hasJd&&!current.manualJd)||body.expectedJd!==current.jd) return json(res,409,{error:'职位描述已更新。请先保留本次输入，再重新打开岗位核对内容。'}); // 陈旧页面不可覆盖已存在的正文。
			saveJd(dataDir,lead.key,jd); // 手工正文供所有入口复用。
			return json(res,200,leadDetail(dataDir,lead)); // 更新详情与列表筛选标记。
		}

      if (req.method === 'GET' && url.pathname === '/api/health') {
        const rounds = readHealth(dataDir);
        const summary = summarizeHealth(rounds);
        const entries = Object.values(summary).map((entry) => ({ ...entry, health: describeHealth(entry) }));
        json(res, 200, { rounds: rounds.length, from: rounds[0]?.at ?? null, to: rounds.at(-1)?.at ?? null, sources: entries });
        return;
      }

		if(url.pathname==='/api/profile/editor'&&['GET','POST'].includes(req.method)){
			const body=req.method==='POST'?await readJsonBody(req,res):null; // 先读完请求再检查文件版本。
			if(req.method==='POST'&&!body) return; // 通用校验已处理非法请求。
			const file=join(dataDir,'profile.json'); // 与 CLI、匹配和备份共用原档案。
			try{
				const {profile,revision}=readProfileEditor(file); // 读取现有资料，保护坏文件。
				if(req.method==='GET') return json(res,200,{value:editableProfile(profile),revision}); // 只在用户主动编辑时返回资料。
				if(body.revision!==revision) return json(res,409,{error:'求职档案已在另一处修改。请保留当前输入，重新打开后再修改。'}); // 防止过期页面覆盖。
				const updated=applyProfileEdits(profile,body.value); // 合并本次受管理的字段。
				const temporary=file+'.'+randomUUID()+'.tmp'; // 在同一目录准备完整新文件。
				mkdirSync(dataDir,{recursive:true}); // 新安装首次填写时创建数据目录。
				try{
					writeFileSync(temporary,JSON.stringify(updated,null,2)+'\n','utf8'); // 写入完整档案。
					renameSync(temporary,file); // 原子替换，避免中断后出现半个文件。
				}finally{rmSync(temporary,{force:true});} // 释放临时文件。
				return json(res,200,{saved:true}); // 后续按需要重新读取填充资料。
			}catch(error){
				return json(res,400,{error:error instanceof SyntaxError?'本机求职档案无法读取，请检查文件或恢复备份':error.message}); // 保留编辑输入和原文件。
			}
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
		let report; // 简报读取同一轮扫描报告。
		try{({report}=await scan_and_commit());}catch(error){if(error.status||error.code==='SCAN_ALL_FAILED') return json(res,error.status??502,{error:error.message});throw error;} // 已生成的失败记录仍可在岗位池查看。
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
		try{return json(res,200,await scan_and_commit());}catch(error){if(error.status||error.code==='SCAN_ALL_FAILED') return json(res,error.status??502,{error:error.message});throw error;} // 网页失败后仍能读取最近报告。
      }

      if (req.method === 'POST' && ['/api/apply','/api/leads/shortlist'].includes(url.pathname)) {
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
		const shortlist=url.pathname==='/api/leads/shortlist'; // 收藏和投递共用岗位身份。
		const next_status=shortlist?'shortlisted':'applied'; // 两种操作分别更新到正确状态。
		const resume_id=shortlist?null:body.resumeId; // 收藏不绑定投递材料。
		const existing=matchLeadApplication(fold(readEvents(logFile).events),lead,leads); // 旧收藏也能沿用原记录。
		if(existing&&(existing.appliedAt||existing.status===next_status)&&!resume_id) return json(res,200,buildState(logFile)); // 无材料的重复操作无需写盘。
		if(hasResumeSnapshot(existing,resume_id,body.resumeUpdatedAt)) return json(res,200,buildState(logFile)); // 已保存版本即使原稿后来变化也能安全重试。
		if(existing&&!existing.appliedAt&&!canTransition(existing.status,next_status)) return json(res,409,{error:'这条岗位当前无法执行此操作'}); // 保持台账状态约束。
		const appId=existing?.id??newId(); // 已收藏的岗位沿用原记录。
		const material=resume_id?resumeSnapshot(dataDir,resume_id):null; // 用户可选已保存的投递版本。
		if(resume_id&&!material) return json(res,400,{error:'所选简历没有可保存的内容'}); // 校验失败不写入投递。
		if(material?.document?.sampleDraft) return json(res,409,{error:sample_review_required}); // 示例稿不能绑定到新投递。
		if(material?.jobTarget&&material.jobTarget.key!==lead.key) return json(res,409,{error:'这份定向简历关联了其他岗位'}); // 防止跨岗位误选。
		if(material&&body.resumeUpdatedAt!==undefined&&body.resumeUpdatedAt!==material.revision) return json(res,409,{error:'简历已更新，请重新选择实际投递的版本'}); // 选择之后发生改动时要求重新核对。
		if(existing?.appliedAt){
			if(hasResumeSnapshot(existing,material.resumeId,material.revision)) return json(res,200,buildState(logFile)); // 兼容未传版本的旧客户端重试。
			if(existing.resumeSnapshots?.length) return json(res,409,{error:'这条岗位已保存其他投递快照，请打开投递记录核对'}); // 两个窗口选择不同稿时明确报告冲突。
			appendEvent(logFile,{type:'resumeSnapshot',appId,data:material}); // 另一个窗口已记为投递时补上缺失的快照。
			return json(res,200,buildState(logFile)); // 沿用首次投递时间。
		}
		const at=new Date().toISOString(); // 同一批事件保持确定顺序。
		const data={company:lead.company,title:lead.title,city:lead.city,salary:lead.salary,url:lead.url,channel:lead.channel,kind:lead.kind,sourceId:lead.sourceId,leadKey:lead.key}; // 投递保留岗位唯一键。
		const records=existing?[]:[{at,type:'capture',appId,data}]; // 新岗位才需要创建记录。
		records.push({at,type:'transition',appId,from:existing?.status??'inbox',to:next_status,...(existing&&!existing.leadKey?{data:{leadKey:lead.key}}:{})}); // 升级旧收藏时同时固定岗位身份。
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
			if(hasResumeSnapshot(app,body.resumeId,body.resumeUpdatedAt)) return json(res,200,buildState(logFile)); // 已写入的版本可安全重试。
			const material=resumeSnapshot(dataDir,body.resumeId); // 从已保存版本冻结一份内容。
			if(!material) return json(res,400,{error:'请先保存有内容的简历'}); // 空白草稿无法绑定。
			if(material.document?.sampleDraft) return json(res,409,{error:sample_review_required}); // 已记录的投递也须选择正式稿。
			if(app.leadKey&&material.jobTarget&&material.jobTarget.key!==app.leadKey) return json(res,409,{error:'这份定向简历关联了其他岗位'}); // 已投记录补传时同样核对岗位。
			if(body.resumeUpdatedAt!==undefined&&body.resumeUpdatedAt!==material.revision) return json(res,409,{error:'简历已更新，请重新选择实际投递的版本'}); // 版本已变化时禁止补绑。
			if(hasResumeSnapshot(app,material.resumeId,material.revision)) return json(res,200,buildState(logFile)); // 旧客户端重复提交也不产生多份快照。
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
          const jdMap=readJdMap(dataDir); // 优先使用本机补充的职位描述。
          const jd=jdMap[lead.key]??lead.jd??''; // 兼容早期直接记录在岗位上的正文。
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

        const jd=lead?(readJdMap(dataDir)[lead.key]??lead.jd??''):''; // 与岗位详情使用相同正文。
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

        const jd=lead?(readJdMap(dataDir)[lead.key]??lead.jd??''):''; // 与岗位详情使用相同正文。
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
			const job_target=body.leadKey?findJobTarget(dataDir,body.leadKey):null; // 从岗位入口套用模板时保存关联。
			if(body.leadKey&&!job_target) return json(res,404,{error:'岗位池里没有这条岗位'}); // 避免保存悬空的新关联。
			if(include_sample&&!direction) throw new Error('请先选择岗位模板'); // 范例必须来自已知模板。
			if(body.layout&&!isKnownLayout(body.layout)) throw new Error('找不到这个简历版式'); // 校验模板参数。
			const layout=findLayout(body.layout??direction?.defaultLayout??'clean').key; // 将旧版式名转换为当前 ID。
			const document=direction?roleTemplateDocument(direction.key,{sample:include_sample}):normalizeDocument(); // 使用岗位范例或相同的空白结构。
			if(include_sample) document.sampleDraft=true; // 只标记由范例创建的稿件。
			if(!direction&&body.preset==='project') document.sections.unshift(document.sections.splice(1,1)[0]); // 兼容旧版式入口。
			const title=direction?direction.label.replace(/模板$/,'')+(include_sample?'示例简历':'简历'):'未命名简历'; // 列表中能区分范例与空白稿件。
			const resume=addResume(dataDir,{title:body.title??(job_target?job_target.company+' · '+job_target.title:title),document,layout,source:'template',jobTarget:job_target}); // 标题优先显示目标岗位。
			json(res,200,{resume,used:activeResumeCount(dataDir),limit:MAX_RESUMES,warnings:[]}); // 返回新的编辑目标。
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
			const resume=id?findResume(dataDir,id,{includeArchived:true}):null; // 归档仍可预览，回收站须先恢复。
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
        const body=await readJsonBody(req,res,jd_image_request_limit,'岗位截图不能超过 8 MB，请压缩后重试'); // 截图编码后会比原图大约三分之一。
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
          const image_match=/^data:image\/[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(body.image); // 只接受浏览器生成的图片 Base64 数据 URL。
          if(!image_match) return json(res,400,{error:'岗位截图格式无效，请重新选择图片'}); // 避免把无效内容交给模型。
          const image_buffer=Buffer.from(image_match[1],'base64'); // 按实际解码大小检查文件上限。
          if(image_buffer.length>jd_image_file_limit) return json(res,413,{error:'岗位截图不能超过 8 MB，请压缩后重试'}); // 明确报告图片本身超限。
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
		json(res,200,resumeLibrary(dataDir)); // 按在用、归档、回收站返回摘要。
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
        const body = await readJsonBody(req,res,resume_save_request_limit,'简历内容过大，请减少内容后重试'); // 导入后的结构化内容允许超过通用小请求上限。
        if (!body) return;
        try {
			const job_target=body.leadKey?findJobTarget(dataDir,body.leadKey):null; // 保存定向副本时校验岗位引用。
			if(body.leadKey&&!job_target) return json(res,404,{error:'岗位池里没有这条岗位'}); // 岗位下线时明确提示。
          const resume = addResume(dataDir, {
            title: body.title??(job_target?job_target.company+' · '+job_target.title:undefined),
            markdown: body.markdown,
            source: body.source ?? 'manual',
            importedFrom: body.importedFrom ?? '',
            layout: body.layout ?? 'classic',
			document:body.document, // 保存新建、导入或复制的结构化内容。
			originalMarkdown:body.originalMarkdown, // 保留旧内容或导入原文。
			jobTarget:job_target, // 普通新建与复制无需提供岗位。
          });
		  json(res,200,{resume,used:activeResumeCount(dataDir),limit:MAX_RESUMES}); // 归档不占新建配额。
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
        const body = await readJsonBody(req,res,resume_save_request_limit,'简历内容过大，请减少内容后重试'); // 编辑大篇幅导入简历时使用与新建相同上限。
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
			reviewSample:body.reviewSample===true, // 只有明确确认才能清除示例标记。
			expectedUpdatedAt:body.expectedUpdatedAt, // 校验页面打开时读到的版本。
          });
		  json(res,200,{resume,used:activeResumeCount(dataDir),limit:MAX_RESUMES}); // 保存只统计在用稿件。
        } catch (error) {
			json(res,error?.name==='ResumeConflictError'?409:400,{error:String(error?.message??error)}); // 告知页面保留冲突草稿。
        }
        return;
      }

	  const move_action=url.pathname.match(/^\/api\/resume\/mine\/(archive|delete|restore|unarchive)$/)?.[1]; // 使用同一套状态写入。
	  if(req.method==='POST'&&move_action){
        const body = await readJsonBody(req, res);
        if (!body) return;
        try {
			const resume=moveResume(dataDir,String(body.id??''),move_action,{expectedUpdatedAt:body.expectedUpdatedAt}); // 检查页面打开时的修订版本。
			const removed=move_action==='delete'?{id:resume.id,title:resume.title}:undefined; // 兼容旧删除调用的返回字段。
			json(res,200,{...resumeLibrary(dataDir),shelf:resumeShelf(resume),removed}); // 返回更新后的列表和目标位置。
        } catch (error) {
			json(res,error.status??(error.name==='ResumeLimitError'?409:400),{error:error.message,...error.detail}); // 容量不足时引导先归档。
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/resume/import') {
		const limit_message='简历文件不能超过 12 MB，请压缩后重试'; // 上传体和文件超限使用一致提示。
		const body=await readJsonBody(req,res,resume_request_limit,limit_message); // 只有简历导入使用文件上传额度。
        if (!body) return;

        const name = String(body.name ?? '');
        const base64 = String(body.data ?? '');
        if (!base64) {
          json(res, 400, { error: '没有收到文件内容' });
          return;
        }
        try {
          const buffer = Buffer.from(base64, 'base64');
		  if(buffer.length>resume_file_limit){ // 再校验解码后的原文件大小。
			json(res,413,{error:limit_message}); // 保留统一的文件超限响应。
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
		const resume=body.snapshotId?saved_snapshot?.data:body.id?findResume(dataDir,String(body.id),{includeArchived:true}):null; // 已归档稿仍可下载，历史快照独立。
        try {
			if((body.id||body.snapshotId)&&!resume) return json(res,404,{error:'找不到这份简历'}); // 避免用其他内容替代不存在的档案。
			const document=!body.snapshotId&&body.document!==undefined?normalizeDocument(body.document):resume?.document; // 历史版本只能使用其冻结的内容。
			if(!body.snapshotId&&(resume?.document?.sampleDraft||document?.sampleDraft)&&!(format==='html'&&inlinePreview)&&format!=='check') return json(res,409,{error:sample_review_required}); // 允许继续预览和检查，正式下载前确认。
			if(body.id&&body.resumeUpdatedAt!==undefined&&resume.updatedAt!==body.resumeUpdatedAt) return json(res,409,{error:'简历已更新，请重新打开岗位详情后导出'}); // 使用详情中看到的版本。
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
		  const {buffer}=createBundle(dataDir,{withKey,...bundle_options}); // 网页导出和导入使用同一额度。
		  if(buffer.length>bundle_file_limit) return json(res,413,{error:bundle_limit_message}); // 避免提供无法在网页导回的包。
          binary(res, 200, buffer, {
            mime: 'application/zip',
            filename: `jobdesk-bundle-${new Date().toISOString().slice(0, 10)}.zip`,
          });
        } catch (error) {
		  const oversized=error.code==='ERR_BUFFER_TOO_LARGE'; // 大型数据也可通过 CLI 迁移。
		  json(res,oversized?413:400,{error:oversized?bundle_limit_message:String(error?.message??error)});
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/bundle/inspect') {
		const buffer=await readBundleUpload(req,res); // 和正式恢复共用上传校验。
		if(!buffer) return; // 错误已反馈。
        try {
		  const {manifest}=inspectBundle(buffer,bundle_options); // 校验 ZIP 与解压体积。
          json(res, 200, { manifest });
        } catch (error) {
		  const oversized=error.code==='ERR_BUFFER_TOO_LARGE'; // 两个入口给出一致的超限提示。
		  json(res,oversized?413:400,{error:oversized?bundle_limit_message:String(error?.message??error)});
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/bundle/restore') {
		const buffer=await readBundleUpload(req,res); // 支持网页上传同一个原始 ZIP。
		if(!buffer) return; // 错误已反馈。
        try {
		  const result=restoreBundle(buffer,dataDir,bundle_options); // 写盘前使用相同的解压限制。
          json(res, 200, {
            restored: result.restored,
            backedUp: result.backedUp.length,
            exportedAt: result.manifest.exportedAt,
          });
        } catch (error) {
		  const oversized=error.code==='ERR_BUFFER_TOO_LARGE'; // 报告文件过大或恢复失败。
		  json(res,oversized?413:400,{error:oversized?bundle_limit_message:String(error?.message??error)});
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
        const raw = await readBody(req,1024*1024);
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
        if(['stageCorrection','applicationDelete','applicationRestore'].includes(body.type)){
          // 更正事件必须排在已有事件的**严格之后**。transition 仍接受客户端 at
          // （兼容既有行为，包括未来时间），所以「服务器当前时间」并不天然更晚：
          // 若直接写 now，日志按 at 排序后更正会落在未来事件之前，fold 直接忽略它，
          // 而接口照样返回 200 —— 这就是「假成功」。取 max(now, lastEventAt + 1ms)。
          const { events: prior } = readEvents(logFile);
          let lastAt = '';
          for (const event of prior) {
            if (typeof event.at === 'string' && event.at > lastAt) lastAt = event.at;
          }
          const nowMs = Date.now();
          const lastMs = lastAt ? Date.parse(lastAt) : NaN;
          const atMs = Number.isFinite(lastMs) && lastMs >= nowMs ? lastMs + 1 : nowMs;
          body.at = new Date(atMs).toISOString();
        }
        if (body.type.startsWith('interview') || body.type.startsWith('study')) {
          try {
            const records = buildInterviewRecords(body, logFile);
			if (records.length) appendEvents(logFile, records);
				const response_body = {
              state: buildState(logFile),
              interviews: foldInterview(readEvents(logFile).events, fold(readEvents(logFile).events)),
				};
			if (body.type === 'studyCardImport') {
					const parsed = parseStudyMarkdown(body.markdown);
				const added = records.find((record) => record.type === 'studyCardImport')?.cards.length ?? 0;
				response_body.importResult = records.importResult??{added,skipped:parsed.totalCount-added};
				}
				if(body.type==='interviewSession'||body.type==='interviewSessionEdit'){
					const session=response_body.interviews.sessions.find((item)=>item.id===body.sessionId);
					const marked_questions=session?.questions.filter((question)=>question.rating)??[];
					response_body.interviewResult={marked:marked_questions.length,linked:marked_questions.filter((question)=>question.studyCardId).length,scheduled:records.interviewResult?.reviewed??0,added:records.interviewResult?.added??0};
				}
				if(body.type==='studyCategoryUpdate') response_body.categoryUpdateResult=records.categoryUpdateResult;
				json(res, 200, response_body);
          } catch (error) {
            json(res, 400, { error: String(error?.message ?? error) });
          }
          return;
        }
		let records;
		if(body.type==='capture'&&body.contacted===true){
			const data=body.data;
			const normalized=(value)=>String(value??'').trim().toLocaleLowerCase();
			const normalized_url=(value)=>{try{const url=new URL(String(value));return `${url.origin.toLocaleLowerCase()}${url.pathname}${url.search}`;}catch{return String(value??'').trim();}};
			const matches=fold(readEvents(logFile).events).filter((application)=>normalized(application.company)===normalized(data.company)&&normalized(application.title)===normalized(data.title)&&(!application.city||!data.city||normalized(application.city)===normalized(data.city))&&(!application.url||!data.url||normalized_url(application.url)===normalized_url(data.url)));
			if(matches.length>1) return json(res,409,{error:'找到多条同名岗位，请补充城市或岗位链接后再登记'});
			if(matches.length===1){
				const existing=matches[0];
				const at=new Date().toISOString();
				const contact_note=`BOSS 打招呼（手动登记） · ${localDay(new Date())}`;
				if(existing.notes.some((note)=>note.text===contact_note)) return json(res,200,buildState(logFile));
				records=[];
				if(existing.status!=='contacted'&&!existing.appliedAt&&canTransition(existing.status,'contacted')) records.push({at,type:'transition',appId:existing.id,to:'contacted',data:{channel:'boss'}});
				records.push({at,type:'note',appId:existing.id,data:{text:contact_note}});
			}else{
				const at=new Date().toISOString();
				records=[{...body,at},{at,type:'transition',appId:body.appId,from:'inbox',to:'contacted',data:{channel:'boss'}},{at,type:'note',appId:body.appId,data:{text:`BOSS 打招呼（手动登记） · ${localDay(new Date())}`}}];
			}
		}else if(body.type==='capture'&&body.applied===true){
			const at=new Date().toISOString();
			records=[{...body,at},{at,type:'transition',appId:body.appId,from:'inbox',to:'applied'}];
		}else records=[{...body,at:body.at??new Date().toISOString()}];
        // 两条事件先序列化，再通过 appendEvents 单次同步写入；不能出现只写了 capture、
        // transition 因 IO 错误没写的半状态。
        appendEvents(logFile, records);
        json(res, 200, buildState(logFile));
        return;
      }

      if (req.method === 'GET' && url.searchParams.get('embedded') === '1' && ['/today', '/board', '/calendar', '/jobs', '/funnel', '/interviews', '/resume', '/daily', '/settings'].includes(url.pathname)) {
		const content = await readWebFile('index.html');
		res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
		res.end(content);
		return;
	  }

      if (req.method === 'GET' && ['/', '/today', '/board', '/calendar', '/jobs', '/funnel', '/interviews', '/resume', '/daily', '/settings'].includes(url.pathname)) {
		let content = null;
		try {
			content = await readFrontendFile('index.html');
		} catch {
			/* 尚未构建新前端时使用原工作台，便携发行包也保留旧程序回退。 */
		}
		if (content) {
			res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
			res.end(content);
			return;
		}
	  }

	  if (req.method === 'GET' && url.pathname.startsWith('/_vue/')) {
		let name = '';
		try {
			name = decodeURIComponent(url.pathname.slice('/_vue/'.length));
		} catch {
			json(res, 400, { error: '前端资源路径无效' });
			return;
		}
		if (!name.startsWith('assets/') || !safeFrontendPath(name)) {
			json(res, 404, { error: '没有这个前端资源' });
			return;
		}
		try {
			const content = await readFrontendFile(name);
			const extension = name.slice(name.lastIndexOf('.'));
			res.writeHead(200, { 'content-type': MIME[extension] ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' });
			res.end(content);
		} catch {
			json(res, 404, { error: '没有这个前端资源' });
		}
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
	  json(res,error instanceof BodyLimitError?413:500,{error:String(error?.message??error)}); // 普通接口仍保留原请求体上限。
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

function planStudyCardImport(parsed, existing_cards) {
	const seen = new Set(existing_cards.map((card) => normalizeStudyQuestion(card.question)));
	const cards = [];
	for (const card of parsed.cards) {
		const normalized = normalizeStudyQuestion(card.question);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		cards.push(card);
	}
	return { cards, skipped: parsed.totalCount - cards.length };
}

function same_interview_draft(existing, incoming) {
	if(!existing||!incoming) return false;
	const session_fields=['appId','company','title','stage','status','scheduledDate','time','format','result','summary'];
	if(session_fields.some((field)=>String(existing[field]??'')!==String(incoming[field]??''))) return false;
	if(existing.questions.length!==incoming.questions.length) return false;
	return existing.questions.every((question,index)=>{
		const candidate=incoming.questions[index];
		const fields=['id','question','questionType','category','algorithmCategory','answer','rating'];
		return fields.every((field)=>String(question[field]??'')===String(candidate[field]??''))&&JSON.stringify(question.algorithmCategories??[])===JSON.stringify(candidate.algorithmCategories??[])&&JSON.stringify(question.followUps)===JSON.stringify(candidate.followUps);
	});
}

/** 写入前的校验：只信任事件，不信任网页传来的状态。 */
export function validateEvent(body, logFile) {
  if (!body || typeof body !== 'object') return '事件必须是对象';
  if (Object.hasOwn(body, 'at') && (typeof body.at !== 'string' || !Number.isFinite(Date.parse(body.at)))) {
    return '事件时间格式无效'; // 非法时间会破坏日志排序，可能让后续阶段更正落到旧事件之前。
  }

  if (body.type?.startsWith('interview') || body.type?.startsWith('study')) {
    const events = readEvents(logFile).events;
    const applications = fold(events);
    const current = foldInterview(events, applications);
    if (body.type === 'interviewSession' || body.type === 'interviewSessionEdit') {
      if (!body.sessionId) return '面试记录缺少编号';
      const existing = [...current.sessions, ...current.archivedSessions].find((item) => item.id === body.sessionId);
	  const parsed = parseInterviewSession(body.data, applications, { allow_missing_application: Boolean(existing && body.data?.appId === existing.appId) });
	  if (parsed.error) return parsed.error;
	  if (body.type === 'interviewSession' && existing && !same_interview_draft(existing, parsed.session)) return '面试记录编号已存在，请刷新后重试';
      if (body.type === 'interviewSession' && existing?.archivedAt) return '这条面试记录已归档，请刷新后重试';
      if (body.type === 'interviewSessionEdit' && (!existing || existing.archivedAt)) return '找不到可编辑的面试记录';
      const card_ids = new Set([...current.cards, ...current.archivedCards].map((card) => card.id));
      if (parsed.session.questions.some((item) => item.studyCardId && !card_ids.has(item.studyCardId))) return '关联的题目不存在或已归档';
      return null;
    }
    if (body.type === 'interviewSessionArchive' || body.type === 'interviewSessionRestore') {
      const pool = body.type === 'interviewSessionArchive' ? current.sessions : current.archivedSessions;
      const session = pool.find((item) => item.id === body.sessionId);
      return session ? null : body.type === 'interviewSessionArchive' ? '找不到可归档的面试记录' : '找不到可恢复的面试记录';
    }
    if (body.type === 'interviewQuestionToCard') {
      if (!body.sessionId || !body.questionId || !body.cardId) return '转存题目缺少必要编号';
      const session = current.sessions.find((item) => item.id === body.sessionId);
      if (!session) return '找不到这轮面试';
      if (!session.questions.some((item) => item.id === body.questionId)) return '找不到这条面试问题';
      if ([...current.cards, ...current.archivedCards].some((item) => item.id === body.cardId)) return '题目编号已存在，请刷新后重试';
      const question = session.questions.find((item) => item.id === body.questionId);
      const parsed = parseStudyCard({ ...body.data, question: body.data?.question || question.question, answer: body.data?.answer || question.answer, followUps: body.data?.followUps || question.followUps }, { allow_missing_answer: true }); // 未答或待整理的问题也可先入题库。
      if (parsed.error) return parsed.error;
      const normalized = normalizeStudyQuestion(parsed.card.question);
      if (current.cards.some((card) => normalizeStudyQuestion(card.question) === normalized)) return '题库里已有相同问题，请从面试记录关联已有题目';
      return null;
    }
    if(body.type==='interviewQuestionLinkExistingCard'){
		if(!body.sessionId||!body.questionId||!body.cardId)return '关联面经题目缺少必要编号'; // 只接收明确选择的关系。
		const session=current.sessions.find((item)=>item.id===body.sessionId); // 只改活动面经。
		const question=session?.questions.find((item)=>item.id===body.questionId); // 问题必须属于这轮面试。
		const card=current.cards.find((item)=>item.id===body.cardId); // 只关联活动题卡。
		if(!session||!question)return '找不到这轮面试问题'; // 过期面经要求刷新。
		if(!card)return '题库题目已归档或不存在，请刷新题库'; // 不把来源关联到归档记录。
		if(normalizeStudyQuestion(question.question)!==normalizeStudyQuestion(card.question))return '这道面经问题与所选题卡不同，不能建立关联'; // 名称近似必须由服务端精确核对。
		return null;
	}
    if (body.type === 'studyCard' || body.type === 'studyCardEdit') {
      if (!body.cardId) return '题目缺少编号';
      const all_cards = [...current.cards, ...current.archivedCards];
      const existing = all_cards.find((card) => card.id === body.cardId);
      if (body.type === 'studyCard' && existing) return '题目编号已存在，请刷新后重试';
      if (body.type === 'studyCardEdit' && (!existing || existing.archivedAt)) return '找不到可编辑的题目';
      const parsed = parseStudyCard(body.data);
      if (parsed.error) return parsed.error;
      if((Array.isArray(body.data?.categories)&&(body.data.categories.length>20||body.data.categories.some((value)=>typeof value!=='string'||value.length>100)))||(Array.isArray(body.data?.companies)&&(body.data.companies.length>20||body.data.companies.some((value)=>typeof value!=='string'||value.length>160)))) return '分类最多 20 个且每个不超过 100 字，公司最多 20 个且每个不超过 160 字';
      const normalized = normalizeStudyQuestion(parsed.card.question);
      if (current.cards.some((card) => card.id !== body.cardId && normalizeStudyQuestion(card.question) === normalized)) return '题库里已有相同问题，请编辑已有题目';
      return null;
    }
    if(body.type==='studyCardsMetadata'){
		const ids=body.cardIds; // 批量分类只接受明确选中的活动题卡。
		if(!Array.isArray(ids)||!ids.length||ids.length>1000||new Set(ids).size!==ids.length) return '请选择 1 到 1000 道不重复的题目';
		if(ids.some((id)=>!current.cards.some((card)=>card.id===id))) return '部分题目已变化或已归档，请刷新后重试';
		if(!Array.isArray(body.categories)||!Array.isArray(body.companies)||body.categories.length>20||body.companies.length>20) return '分类或公司数量无效';
		if(body.categories.some((value)=>typeof value!=='string'||!value.trim()||value.length>100)||body.companies.some((value)=>typeof value!=='string'||!value.trim()||value.length>160)) return '分类或公司名称无效';
		return null;
    }
    if(body.type==='studyCategoryUpdate'){
		if(!['rename','remove'].includes(body.action)||typeof body.category!=='string'||!body.category.trim()||body.category.length>100) return '分类操作无效';
		if(body.action==='rename'&&(typeof body.target!=='string'||!body.target.trim()||body.target.length>100)) return '请输入有效的新分类名称';
		const all_cards=[...current.cards,...current.archivedCards];
		if(!all_cards.some((card)=>(card.categories??[card.category]).includes(body.category))) return '这个分类已不存在，请刷新题库';
		return null;
    }
    if (body.type === 'studyCardImport') {
      const parsed = parseStudyMarkdown(body.markdown);
      if (parsed.error) return parsed.error;
	  if(body.selectedCards!==undefined){
		if(!Array.isArray(body.selectedCards)||body.selectedCards.length>1000) return '导入题目选择无效，请重新核对文件';
		const source_questions=new Set(parsed.cards.map((card)=>normalizeStudyQuestion(card.question)));
		const selected_questions=new Set();
		for(const item of body.selectedCards){
			const source_question=normalizeStudyQuestion(item?.sourceQuestion);
			const has_overflow=String(item?.question??'').length>2000||String(item?.answer??'').length>12000||String(item?.explanation??'').length>24000||String(item?.pitfalls??'').length>6000||String(item?.example??'').length>6000||String(item?.category??'').length>100||String(item?.source??'').length>1000||(Array.isArray(item?.categories)&&(item.categories.length>20||item.categories.some((value)=>String(value).length>100)))||(Array.isArray(item?.companies)&&(item.companies.length>20||item.companies.some((value)=>String(value).length>160)))||(Array.isArray(item?.followUps)&&(item.followUps.length>30||item.followUps.some((value)=>String(value).length>1000)))||(Array.isArray(item?.tags)&&(item.tags.length>30||item.tags.some((value)=>String(value).length>60)));
			const checked=parseStudyCard(item,{allow_missing_answer:true});
			if(!source_question||!source_questions.has(source_question)||checked.error||has_overflow) return '导入题目内容无效或超过字段长度，请重新核对文件';
			const selected_question=normalizeStudyQuestion(checked.card.question);
			if(selected_questions.has(selected_question)) return '导入选择包含重复题目，请刷新后重试';
			selected_questions.add(selected_question);
		}
	  }
      return null;
    }
    if (body.type === 'studyCardArchive' || body.type === 'studyCardRestore') {
      const pool = body.type === 'studyCardArchive' ? current.cards : current.archivedCards;
      const target = pool.find((card) => card.id === body.cardId);
      if (!target) return body.type === 'studyCardArchive' ? '找不到可归档的题目' : '找不到可恢复的题目';
      if (body.type === 'studyCardRestore') {
        const normalized = normalizeStudyQuestion(target.question);
        if (current.cards.some((card) => normalizeStudyQuestion(card.question) === normalized)) return '题库中已有相同问题，请先处理重复题目';
      }
      return null;
    }
    if(body.type==='studyCardsArchive'||body.type==='studyCardsRestore'){
		const ids=body.cardIds;
		if(!Array.isArray(ids)||!ids.length||ids.length>250||new Set(ids).size!==ids.length) return '请选择 1 到 250 道不重复的题目';
		const source=body.type==='studyCardsArchive'?current.cards:current.archivedCards;
		const target=body.type==='studyCardsArchive'?current.archivedCards:current.cards;
		if(ids.some((id)=>!source.some((card)=>card.id===id))) return body.type==='studyCardsArchive'?'部分题目已变化，请刷新后重试':'部分归档题目已变化，请刷新后重试';
		if(body.type==='studyCardsRestore'){
			const selected=source.filter((card)=>ids.includes(card.id));
			const normalized=selected.map((card)=>normalizeStudyQuestion(card.question));
			if(normalized.some((question,index)=>target.some((card)=>normalizeStudyQuestion(card.question)===question)||normalized.indexOf(question)!==index)) return '恢复选择中存在重复题目，请先处理后重试';
		}
		return null;
	}
    if (body.type === 'studyReview') {
      if (!body.cardId || !body.reviewId) return '复习记录缺少编号';
      if (!STUDY_RATINGS.includes(body.rating)) return '请选择有效的复习评价';
      if (!current.cards.some((card) => card.id === body.cardId)) return '这道题不存在或已归档';
      if (events.some((event) => event.type === 'studyReview' && event.reviewId === body.reviewId)) return '复习记录已保存，请刷新后继续';
      return null;
    }
    return `未知面试或复习事件类型：${body.type}`;
  }

  // 待办：独立于投递，只校验自身字段
  if (body.type === 'todo') {
    if (!body.todoId) return 'todo 需要 todoId';
    const parsed = parseTodo(body.data ?? {});
    if (parsed.error) return parsed.error;
    const { events } = readEvents(logFile);
		if(parsed.todo.appId&&!fold(events).some((app)=>app.id===parsed.todo.appId)) return '关联的投递记录不存在'; // 防止待办指向已不存在的投递。
    if (foldTodos(events).some((item) => item.id === body.todoId)) return `todoId 已存在：${body.todoId}`;
    return null;
  }
  if (body.type === 'todoDone' || body.type === 'todoDrop' || body.type === 'todoEdit') {
    if (!body.todoId) return `${body.type} 需要 todoId`;
    const { events } = readEvents(logFile);
    const todo = foldTodos(events).find((item) => item.id === body.todoId);
    if (!todo) return `找不到待办：${body.todoId}`;
    if (todo.interviewSessionId) return '这是面试安排，请在面试页面修改、完成或取消，避免日历和面试记录不同步';
    if (todo.doneAt || todo.droppedAt) return `待办「${todo.title}」已经结束，不能再改`;
    if (body.type === 'todoEdit') {
      const parsed = parseTodo({ ...todo, ...(body.data ?? {}) });
      if (parsed.error) return parsed.error;
		if(Object.hasOwn(body.data??{},'appId')&&parsed.todo.appId&&!fold(events).some((app)=>app.id===parsed.todo.appId)) return '关联的投递记录不存在'; // 修改关联时校验，旧记录仍可编辑其他字段。
    }
    return null;
  }

  if (body.type === 'capture') {
    const company = String(body.data?.company ?? '').trim();
    const title = String(body.data?.title ?? '').trim();
    if (!company || !title) return '公司名和岗位名不能都空';
    if (!body.appId) return 'capture 需要 appId';
    if(body.contacted!==undefined&&body.contacted!==true) return 'contacted 必须为 true';
    if(company.length>200||title.length>200||String(body.data?.city??'').length>100||String(body.data?.salary??'').length>100) return '岗位信息超出长度限制';
	if(body.data?.original!==undefined&&(typeof body.data.original!=='string'||body.data.original.length>20000))return '单条岗位原文最多 2 万字'; // 原文按用户确认保存。
	if(body.data?.jd!==undefined&&(typeof body.data.jd!=='string'||body.data.jd.length>8000))return '岗位描述最多 8000 字'; // 截图识别正文与岗位池使用同一长度。
    if(body.contacted===true&&String(body.data?.url??'')&&!/^https?:\/\//i.test(String(body.data.url))) return '岗位链接必须以 http:// 或 https:// 开头';
    const { events } = readEvents(logFile);
    if (events.some((event)=>event.type==='capture'&&event.appId===body.appId)) return `appId 已存在：${body.appId}`; // 删除后仍保留原 ID。
    return null;
  }
  if (body.type === 'transition') {
    if (!body.appId) return 'transition 需要 appId';
    if (!isKnownStatus(body.to)) return `未知状态：${body.to}`;
    const { events } = readEvents(logFile);
    const app = fold(events).find((item) => item.id === body.appId);
    if (!app) return '找不到这条投递';
    if (!canTransition(app.status, body.to, app.restoreStatus)) return `不允许 ${app.status} → ${body.to}`;
    return null;
  }
  if(body.type==='applicationDelete'||body.type==='applicationRestore'){
	const {apps,deleted}=foldDetailed(readEvents(logFile).events); // 按操作查找对应的记录。
	const app=(body.type==='applicationDelete'?apps:deleted).find(item=>item.id===body.appId); // 限制操作状态。
	if(!app||app.stageVersion!==body.stageVersion) return '投递记录已变更，请刷新后再试';
	return null;
  }
  if(body.type==='stageCorrection'){
	const app=fold(readEvents(logFile).events).find((item)=>item.id===body.appId); // 使用写入前的最新状态。
	if(!app) return '找不到这条投递';
	if(body.stageVersion!==app.stageVersion) return '阶段已更新，请刷新后再试';
	if(!canCorrectStage(app,body.to)||(body.undo&&body.to!==app.undoStage)) return '当前无法更正到这个阶段';
	return null;
  }
  if (body.type === 'note') {
    if (!body.appId || !String(body.data?.text ?? '').trim()) return 'note 需要 appId 和内容';
    if(foldDetailed(readEvents(logFile).events).deleted.some(app=>app.id===body.appId)) return '这条投递已删除'; // 拒绝旧窗口写入。
    return null;
  }
  if (body.type === 'schedule') {
    if(!body.appId) return 'schedule 需要 appId';
    if(!parseCalendarDate(String(body.data?.at??'').slice(0,10))) return 'schedule 需要有效的 YYYY-MM-DD 日历日期';
	if(!fold(readEvents(logFile).events).some((app)=>app.id===body.appId)) return '找不到这条投递'; // 行程必须有真实投递作为归属。
    return null;
  }
  return `未知事件类型：${body.type}`;
}

function buildInterviewRecords(body, logFile) {
	const previous = readEvents(logFile).events;
	const applications = fold(previous);
	const current = foldInterview(previous, applications);
	const todos = foldTodos(previous);
	const records = [];
	let last_time = previous.reduce((latest, event) => Math.max(latest, Date.parse(event.at) || 0), 0);
	const add = (record) => {
		last_time = Math.max(Date.now(), last_time + 1);
		records.push({ at: new Date(last_time).toISOString(), ...record });
	};
	const session_title = (session) => `${session.company} · ${session.title} · ${INTERVIEW_STAGES[session.stage]}`;
	const todo_data = (session, session_id) => ({
		title: session_title(session).slice(0, 300),
		date: session.scheduledDate,
		time: session.time,
		note: '面试安排。可从「面试」页面查看准备内容并记录面后复盘。',
		appId: session.appId,
		interviewSessionId: session_id,
	});
	const add_todo = (session, session_id, todo_id) => add({ type: 'todo', todoId: todo_id, data: todo_data(session, session_id) });
	const add_schedule_update = (session, session_id, old_session) => {
		const old_todo = todos.find((todo) => todo.id === old_session?.todoId);
		const open_todo = old_todo && !old_todo.doneAt && !old_todo.droppedAt;
		const needs_todo = session.status === 'planned' && session.scheduledDate;
		if (needs_todo && open_todo) {
			session.todoId = old_todo.id;
			add({ type: 'todoEdit', todoId: old_todo.id, data: todo_data(session, session_id) });
		} else if (needs_todo) {
			session.todoId = newId('t');
			add_todo(session, session_id, session.todoId);
		} else {
			session.todoId = '';
			if (open_todo) add({ type: session.status === 'completed' ? 'todoDone' : 'todoDrop', todoId: old_todo.id });
		}
	};
	if (body.type === 'interviewSession' || body.type === 'interviewSessionEdit') {
		const existing = current.sessions.find((session) => session.id === body.sessionId);
		const parsed = parseInterviewSession(body.data, applications, { allow_missing_application: Boolean(existing && body.data?.appId === existing.appId) });
		if (parsed.error) throw new Error(parsed.error);
		const session = { ...parsed.session };
		for(const question of session.questions){
			const old_question=existing?.questions.find((item)=>item.id===question.id);
			const same_question=Boolean(old_question&&normalizeStudyQuestion(old_question.question)===normalizeStudyQuestion(question.question));
			if(old_question&&!same_question&&question.studyCardId===old_question.studyCardId) question.studyCardId='';
			if(old_question&&same_question&&!question.studyCardId) question.studyCardId=old_question.studyCardId;
			if(same_question&&question.rating===old_question.rating){
				question.reviewedRating=old_question.reviewedRating;
				question.reviewId=old_question.reviewId;
			}else if(same_question&&question.rating===old_question.reviewedRating){
				question.reviewedRating=old_question.reviewedRating;
				question.reviewId=old_question.reviewId;
			}else{
				question.reviewedRating='';
				question.reviewId='';
			}
		}
		const same_draft=Boolean(existing&&same_interview_draft(existing,session));
		const needs_review_link=session.questions.some((question)=>question.rating&&(!question.studyCardId||question.reviewedRating!==question.rating));
		if(same_draft&&!needs_review_link) return records;
		if(body.type==='interviewSession'&&existing&&!same_draft) throw new Error('面试记录编号已存在，请刷新后再试');
		if(!same_draft){
			add_schedule_update(session, body.sessionId, existing);
			add({ type: body.type, sessionId: body.sessionId, data: session });
		}
		const known_cards=new Map([...current.cards,...current.archivedCards].map((card)=>[normalizeStudyQuestion(card.question),card]));
		let linked_count=0;
		let reviewed_count=0;
		let added_count=0;
		for(const question of session.questions){
			if(!question.rating) continue;
			let card=question.studyCardId?[...current.cards,...current.archivedCards].find((item)=>item.id===question.studyCardId):known_cards.get(normalizeStudyQuestion(question.question));
			if(card?.archivedAt){add({type:'studyCardRestore',cardId:card.id});card={...card,archivedAt:''};}
			if(!card){
				added_count+=1;
				const card_id=newId('sc');
				const source=`面试记录 · ${session.company} · ${session.title} · ${INTERVIEW_STAGES[session.stage]}`;
				const question_categories=question.questionType==='算法题'?(question.algorithmCategories??[]):[question.category].filter((category)=>category&&category!=='未分类'); // 算法方向和普通知识分类使用同一题库字段。
				const card_data=parseStudyCard({question:question.question,answer:question.answer,followUps:question.followUps,category:question_categories[0]??'未分类',categories:question_categories,companies:[session.company],tags:[question.questionType,session.title].filter(Boolean),source,difficulty:'进阶'},{allow_missing_answer:true});
				if(card_data.error) throw new Error(card_data.error);
				add({type:'studyCardImport',cards:[{id:card_id,...card_data.card}]});
				card={id:card_id,...card_data.card};
				known_cards.set(normalizeStudyQuestion(card.question),card);
			}
			question.studyCardId=card.id;
			linked_count+=1;
			if(question.reviewedRating!==question.rating){
				question.reviewId=newId('rv');
				question.reviewedRating=question.rating;
				add({type:'studyReview',cardId:card.id,reviewId:question.reviewId,rating:INTERVIEW_RATING_TO_REVIEW[question.rating],sessionId:body.sessionId,questionId:question.id,source:`${session.company} · ${session.title} · ${INTERVIEW_STAGES[session.stage]}`});
				reviewed_count+=1;
			}
		}
		if(linked_count){
			add({type:'interviewSessionEdit',sessionId:body.sessionId,data:session});
			records.interviewResult={linked:linked_count,reviewed:reviewed_count,added:added_count};
		}
		return records;
	}
	if (body.type === 'interviewSessionArchive') {
		const session = current.sessions.find((item) => item.id === body.sessionId);
		if (session?.todoId) {
			const todo = todos.find((item) => item.id === session.todoId);
			if (todo && !todo.doneAt && !todo.droppedAt) add({ type: 'todoDrop', todoId: todo.id });
		}
		add({ type: 'interviewSessionArchive', sessionId: body.sessionId });
		return records;
	}
	if (body.type === 'interviewSessionRestore') {
		const session = current.archivedSessions.find((item) => item.id === body.sessionId);
		if (!session) throw new Error('找不到可恢复的面试记录');
		const restored_session = { ...session };
		add_schedule_update(restored_session, session.id, session);
		add({ type: 'interviewSessionRestore', sessionId: session.id });
		if (restored_session.todoId !== session.todoId) add({ type: 'interviewSessionEdit', sessionId: session.id, data: restored_session });
		return records;
	}
	if (body.type === 'interviewQuestionToCard') {
		const session = current.sessions.find((item) => item.id === body.sessionId);
		const question = session?.questions.find((item) => item.id === body.questionId);
		const parsed = parseStudyCard({ ...body.data, question: body.data?.question || question?.question, answer: body.data?.answer || question?.answer, followUps: body.data?.followUps || question?.followUps }, { allow_missing_answer: true }); // 入库先保留题目，标准回答可以稍后整理。
		if (!session || !question || parsed.error) throw new Error(parsed.error || '找不到这条面试问题');
		add({ type: 'studyCard', cardId: body.cardId, data: parsed.card });
		const updated_session = { ...session, questions: session.questions.map((item) => item.id === question.id ? { ...item, studyCardId: body.cardId } : item) };
		add({ type: 'interviewSessionEdit', sessionId: session.id, data: updated_session });
		return records;
	}
	if(body.type==='interviewQuestionLinkExistingCard'){
		const session=current.sessions.find((item)=>item.id===body.sessionId); // 从同一数据快照取面经。
		const card=current.cards.find((item)=>item.id===body.cardId); // 仅活动题卡可被关联。
		const question=session?.questions.find((item)=>item.id===body.questionId); // 只修改选定的一条问题。
		if(!session||!question||!card||normalizeStudyQuestion(question.question)!==normalizeStudyQuestion(card.question))throw new Error('这条面经题与题库状态已变化，请刷新后重试'); // 拒绝过期请求。
		if(question.studyCardId===card.id)return records; // 网络重试不会重复写入。
		const updated_session={...session,questions:session.questions.map((item)=>item.id===question.id?{...item,studyCardId:card.id}:item)}; // 保留原现场回答与表现。
		add({type:'interviewSessionEdit',sessionId:session.id,data:updated_session}); // 只存关联关系，不创建重复题卡。
		return records;
	}
	if (body.type === 'studyCard' || body.type === 'studyCardEdit') {
		const parsed = parseStudyCard(body.data);
		if (parsed.error) throw new Error(parsed.error);
		add({ type: body.type, cardId: body.cardId, data: parsed.card });
		return records;
	}
	if (body.type === 'studyCardImport') {
		const parsed = parseStudyMarkdown(body.markdown);
		if (parsed.error) throw new Error(parsed.error);
		const filename = String(body.filename ?? '').trim().slice(0, 200);
		let import_source=parsed;
		let unselected_count=parsed.totalCount-parsed.cards.length; // 文件内重复已合并，仍计入跳过数量。
		if(Array.isArray(body.selectedCards)){
			const source_questions=new Set(parsed.cards.map((card)=>normalizeStudyQuestion(card.question)));
			const selected_cards=[];
			for(const item of body.selectedCards){
				if(!source_questions.has(normalizeStudyQuestion(item?.sourceQuestion))) throw new Error('导入题目不属于当前文件，请重新核对');
				const checked=parseStudyCard(item,{allow_missing_answer:true});
				if(checked.error) throw new Error(checked.error);
				selected_cards.push(checked.card);
			}
			unselected_count=Math.max(0,parsed.totalCount-selected_cards.length); // 同时计入文件内重复与用户未勾选题目。
			import_source={...parsed,cards:selected_cards,totalCount:selected_cards.length};
		}
		const active=new Map(current.cards.map((card)=>[normalizeStudyQuestion(card.question),card])); // Duplicate imports only merge organization metadata into active cards.
		const archived=new Set(current.archivedCards.map((card)=>normalizeStudyQuestion(card.question))); // Archived questions are never silently restored by import.
		const taken_ids=new Set([...current.cards,...current.archivedCards].map((card)=>card.id)); // 导入的每张新卡都必须拿到未被占用的编号，否则读回时会互相覆盖。
		const imported_cards=[];
		let linked=0;
		let skipped=0;
		for(const card of import_source.cards){
			const normalized=normalizeStudyQuestion(card.question);
			const existing=active.get(normalized);
			if(existing){
				const merged=parseStudyCard({...existing,categories:[...new Set([...(existing.categories??[existing.category]),...(card.categories??[card.category])])],companies:[...new Set([...(existing.companies??[]),...(card.companies??[])])],tags:[...new Set([...existing.tags,...card.tags])]}, {allow_missing_answer:true});
				if(merged.error) throw new Error(merged.error);
				if(JSON.stringify(merged.card.categories)!==JSON.stringify(existing.categories??[existing.category])||JSON.stringify(merged.card.companies)!==JSON.stringify(existing.companies??[])||JSON.stringify(merged.card.tags)!==JSON.stringify(existing.tags)){
					add({type:'studyCardEdit',cardId:existing.id,data:{...existing,...merged.card},importMerge:true});
					linked+=1;
				}else skipped+=1;
				continue;
			}
			if(archived.has(normalized)){skipped+=1;continue;}
			let card_id=newId('sc');
			while(taken_ids.has(card_id)) card_id=newId('sc'); // 极端情况下重抽，保证同批题卡编号唯一。
			taken_ids.add(card_id);
			imported_cards.push({
			id: card_id,
			...card,
			source: card.source || filename,
			});
		}
		if(imported_cards.length) add({ type: 'studyCardImport', cards: imported_cards });
		records.importResult={added:imported_cards.length,...(linked?{linked}:{}),skipped:skipped+unselected_count};
		return records;
	}
	if(body.type==='studyCardsMetadata'){
		for(const card_id of body.cardIds){
			const card=current.cards.find((item)=>item.id===card_id);
			const parsed=parseStudyCard({...card,categories:[...new Set([...(card.categories??[card.category]),...body.categories])],companies:[...new Set([...(card.companies??[]),...body.companies])]}, {allow_missing_answer:true});
			if(parsed.error) throw new Error(parsed.error);
			add({type:'studyCardEdit',cardId:card.id,data:{...card,...parsed.card}});
		}
		return records;
	}
	if(body.type==='studyCategoryUpdate'){
		for(const card of [...current.cards,...current.archivedCards]){
			const categories=card.categories?.length?card.categories:[card.category];
			if(!categories.includes(body.category)) continue;
			const next_categories=body.action==='rename'?categories.map((category)=>category===body.category?body.target:category):categories.filter((category)=>category!==body.category);
			const normalized_categories=[...new Set(next_categories.filter(Boolean))];
			const parsed=parseStudyCard({...card,categories:normalized_categories,category:normalized_categories[0]??'未分类'},{allow_missing_answer:true});
			if(parsed.error) throw new Error(parsed.error);
			add({type:'studyCardMetadataEdit',cardId:card.id,data:{...card,...parsed.card}});
		}
		records.categoryUpdateResult={changed:records.length};
		return records;
	}
	if (body.type === 'studyCardArchive') {
		add({ type: 'studyCardArchive', cardId: body.cardId });
		return records;
	}
	if(body.type==='studyCardsArchive'||body.type==='studyCardsRestore'){
		for(const card_id of body.cardIds) add({type:body.type==='studyCardsArchive'?'studyCardArchive':'studyCardRestore',cardId:card_id});
		return records;
	}
	if (body.type === 'studyCardRestore') {
		add({ type: 'studyCardRestore', cardId: body.cardId });
		return records;
	}
	if (body.type === 'studyReview') {
		add({ type: 'studyReview', cardId: body.cardId, reviewId: body.reviewId, rating: body.rating });
		return records;
	}
	throw new Error(`未知事件类型：${body.type}`);
}
