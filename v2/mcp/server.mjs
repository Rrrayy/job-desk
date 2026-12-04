/**
 * mcp/server.mjs —— MCP（Model Context Protocol）服务端。零依赖，走 stdio。
 *
 * 为什么是 stdio：MCP 的 stdio 传输是所有客户端都支持的那一种 ——
 * Claude Code、Codex、Cursor、Cline、Windsurf、Zed、Continue 全都是「起一个子进程，读写 stdin/stdout」。
 * 实现一次，全家可用；HTTP/SSE 只是部分客户端支持，做了收益反而小。
 *
 * 协议要点（踩过就懂的几条）：
 * 1. **stdout 只许出现 JSON-RPC 消息**。任何 console.log 都会把客户端打挂 —— 日志一律走 stderr。
 * 2. 收到 `notifications/*` **不能回复**（回了就是协议错误）。
 * 3. `initialize` 要回一个客户端认识的 protocolVersion，否则对方直接断开。
 * 4. `tools/call` 返回的是内容块数组，不是裸字符串。
 */

import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { appendEvent, newId, readEvents } from '../store/log.mjs';
import { commitScan, readLeads, saveJd, sortLeads } from '../store/leads.mjs';
import { scanAll } from '../sources/registry.mjs';
import { canTransition, checkInvariants, fold, LABEL, nextStates } from '../core/model.mjs';
import { daysBetween, followUpScript, funnel, todayView } from '../core/views.mjs';
import { describeMatch, matchJd } from '../core/match.mjs';
import { isTemplate } from '../core/profile.mjs';
import { buildResume, toMarkdown } from '../core/resume.mjs';
import { loadAiConfig, chat } from '../core/ai.mjs';
import { buildScoreMessages, parseScore } from '../core/score.mjs';

export const SERVER_NAME = 'jobdesk';
export const SERVER_VERSION = '2.0.0';

/** 我们支持的协议版本，新的在前。客户端要旧的也给得了。 */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/* ------------------------------ 读盘工具 ------------------------------ */

function readJsonSafe(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function loadApps(logFile) {
  const { events } = readEvents(logFile);
  return fold(events);
}

function findLead(dataDir, arg) {
  const { leads } = readLeads(dataDir);
  if (!leads.length) return { lead: null, leads };
  const ordered = sortLeads(leads);
  const index = Number(arg);
  if (Number.isInteger(index) && index > 0) return { lead: ordered[index - 1] ?? null, leads };
  return { lead: leads.find((item) => item.key === arg || item.key.endsWith(`:${arg}`)) ?? null, leads };
}

function profile(dataDir) {
  return readJsonSafe(join(dataDir, 'profile.json'), null);
}

function jdMap(dataDir) {
  return readJsonSafe(join(dataDir, 'leads', 'jd.json'), {});
}

/**
 * 解析这次要用的 JD，并且**如果是从参数里临时传的，顺手存下来**。
 *
 * 不存的话，用户为了接着调 resume 得再贴一遍同一段 JD —— 而它刚刚已经在上下文里了。
 */
function resolveJd(ctx, lead, inline) {
  const text = String(inline ?? '').trim();
  if (text) {
    saveJd(ctx.dataDir, lead.key, text);
    return text;
  }
  return jdMap(ctx.dataDir)[lead.key] ?? '';
}

/* ------------------------------ 工具实现 ------------------------------ */

const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });

async function toolScan(ctx, args) {
  const only = Array.isArray(args?.only) && args.only.length ? args.only : undefined;
  const { leads, report } = await scanAll({ only });
  const result = commitScan(ctx.dataDir, leads, { report });

  const lines = report.map((item) => `${item.ok ? '✓' : '✗'} ${item.label}：${item.count} 条${item.ok ? '' : `（${item.error}）`}`);
  lines.push('', `本轮 ${result.total} 条，新增 ${result.added}`);
  return text(lines.join('\n'));
}

async function toolJobs(ctx, args) {
  const { leads, generatedAt } = readLeads(ctx.dataDir);
  if (!leads.length) return text('岗位池是空的。先跑 scan。');

  let list = leads;
  if (args?.onlyNew) list = list.filter((lead) => lead.isNew);
  if (args?.q) {
    const q = String(args.q).toLowerCase();
    list = list.filter((lead) => `${lead.company}${lead.title}${lead.city}`.toLowerCase().includes(q));
  }
  list = sortLeads(list).slice(0, Number(args?.limit ?? 30));

  const lines = list.map((lead, index) => `${index + 1}. ${lead.company} · ${lead.title}${lead.city ? ` · ${lead.city}` : ''}${lead.salary ? ` · ${lead.salary}` : ''}${lead.isNew ? ' [NEW]' : ''}`);
  lines.unshift(`${generatedAt ?? '?'} 抓取，共 ${leads.length} 条`, '');
  return text(lines.join('\n'));
}

async function toolMatch(ctx, args) {
  const { lead } = findLead(ctx.dataDir, args?.index ?? args?.key);
  if (!lead) return { content: [{ type: 'text', text: '找不到这条岗位。' }], isError: true };

  const jd = resolveJd(ctx, lead, args?.jd);
  if (!jd) return { content: [{ type: 'text', text: '这条岗位没有 JD 正文。用 jd 参数传进来。' }], isError: true };

  const p = profile(ctx.dataDir);
  if (!p) return { content: [{ type: 'text', text: '还没有画像：先跑 jobdesk profile init。' }], isError: true };
  if (isTemplate(p)) {
    return {
      content: [{ type: 'text', text: '画像还是模板占位符，算覆盖率没有意义。先把 data/profile.json 填成你自己的。' }],
      isError: true,
    };
  }

  const result = matchJd(jd, p);
  return text(`${lead.company} · ${lead.title}\n${describeMatch(result)}`);
}

async function toolScore(ctx, args) {
  const { lead } = findLead(ctx.dataDir, args?.index ?? args?.key);
  if (!lead) return { content: [{ type: 'text', text: '找不到这条岗位。' }], isError: true };

  const config = loadAiConfig(ctx.dataDir);
  if (!config) return { content: [{ type: 'text', text: '还没配置模型：jobdesk ai --preset deepseek --key sk-xxx' }], isError: true };

  const p = profile(ctx.dataDir);
  const jd = resolveJd(ctx, lead, args?.jd);
  const content = await chat(config, buildScoreMessages(lead, JSON.stringify(p ?? {}, null, 2), jd), { json: true });
  const score = parseScore(content);

  const scores = readJsonSafe(join(ctx.dataDir, 'leads', 'scores.json'), {});
  scores[lead.key] = { ...score, at: new Date().toISOString(), model: config.model };
  mkdirSync(join(ctx.dataDir, 'leads'), { recursive: true });
  writeFileSync(join(ctx.dataDir, 'leads', 'scores.json'), `${JSON.stringify(scores, null, 2)}\n`, 'utf8');

  return text([`${lead.company} · ${lead.title}`, `结论：${score.verdict}`, score.summary, '', '为什么：', ...score.why.map((line) => `- ${line}`), '', '差在哪：', ...score.gaps.map((line) => `- ${line}`)].join('\n'));
}

async function toolApply(ctx, args) {
  const { lead } = findLead(ctx.dataDir, args?.index ?? args?.key);
  if (!lead) return { content: [{ type: 'text', text: '找不到这条岗位。' }], isError: true };

  const appId = newId();
  appendEvent(ctx.logFile, { type: 'capture', appId, data: { company: lead.company, title: lead.title, city: lead.city, url: lead.url, channel: lead.channel, kind: lead.kind, sourceId: lead.sourceId } });
  appendEvent(ctx.logFile, { type: 'transition', appId, from: 'inbox', to: 'applied' });
  if (args?.resume) appendEvent(ctx.logFile, { type: 'note', appId, data: { text: `简历：${args.resume}` } });

  return text(`已记为已投：${lead.company} · ${lead.title}（id=${appId}）`);
}

async function toolToday(ctx) {
  const apps = loadApps(ctx.logFile);
  const now = new Date().toISOString();
  const view = todayView(apps, { now });
  const total = view.due.length + view.follow.length + view.silence.length;
  if (!total) return text('今天没有待办。');

  const lines = [`今天 ${now.slice(0, 10)}，${total} 件事`, ''];
  for (const app of view.due) lines.push(`[快到点] ${app.company} · ${app.title}（${app.daysLeft < 0 ? `已过 ${-app.daysLeft}` : `还剩 ${app.daysLeft}`} 天）`);
  for (const app of view.follow) lines.push(`[该跟进] ${app.company} · ${app.title}（${app.quiet} 天没动）`);
  for (const app of view.silence) lines.push(`[沉默] ${app.company} · ${app.title}（${app.quiet} 天）`);
  return text(lines.join('\n'));
}

async function toolAdd(ctx, args) {
  const company = String(args?.company ?? '').trim();
  const title = String(args?.title ?? '').trim();
  if (!company || !title) return { content: [{ type: 'text', text: 'company 和 title 都要有。' }], isError: true };

  const appId = newId();
  appendEvent(ctx.logFile, { type: 'capture', appId, data: { company, title, city: String(args?.city ?? ''), channel: String(args?.channel ?? ''), url: String(args?.url ?? '') } });
  return text(`已记入收件箱：${company} · ${title}（id=${appId}）`);
}

async function toolResume(ctx, args) {
  const { lead } = findLead(ctx.dataDir, args?.index ?? args?.key);
  if (!lead) return { content: [{ type: 'text', text: '找不到这条岗位。' }], isError: true };

  const p = profile(ctx.dataDir);
  if (!p) return { content: [{ type: 'text', text: '还没有画像：jobdesk profile init' }], isError: true };

  const jd = resolveJd(ctx, lead, args?.jd);
  if (!jd) return { content: [{ type: 'text', text: '这条岗位没有 JD 正文。' }], isError: true };

  const resume = buildResume({ profile: p, lead, jd, maxBullets: Number(args?.maxBullets ?? 6) });
  return text(toMarkdown(resume));
}

/* ------------------------------ 工具清单 ------------------------------ */

const INDEX_SCHEMA = { type: 'integer', description: '岗位序号（来自 jobdesk jobs 或本工具的 jobs）' };

export const TOOLS = [
  {
    name: 'jobdesk_scan',
    description: '抓一轮各厂官网的在招岗位（美团 / 北森 / Moka / 快手），写入本地岗位池。',
    inputSchema: { type: 'object', properties: { only: { type: 'array', items: { type: 'string' }, description: '只跑指定源，例如 ["meituan"]' } } },
    run: toolScan,
  },
  {
    name: 'jobdesk_jobs',
    description: '查看岗位池：公司、岗位、城市、薪资、是否新增。',
    inputSchema: {
      type: 'object',
      properties: {
        onlyNew: { type: 'boolean', description: '只看这一轮新增的' },
        q: { type: 'string', description: '按公司/岗位/城市过滤' },
        limit: { type: 'integer', description: '最多返回几条，默认 30' },
      },
    },
    run: toolJobs,
  },
  {
    name: 'jobdesk_match',
    description: '本地关键词匹配（不用模型）：这条 JD 要求几项技术、我覆盖几项、缺哪几项。',
    inputSchema: { type: 'object', properties: { index: INDEX_SCHEMA, key: { type: 'string', description: '岗位 key，可替代 index' }, jd: { type: 'string', description: 'JD 正文；不传则用已保存的' } } },
    run: toolMatch,
  },
  {
    name: 'jobdesk_score',
    description: '让模型判断这条岗位值不值得投：结论 + 理由 + 差在哪。需要先配置模型。',
    inputSchema: { type: 'object', properties: { index: INDEX_SCHEMA, key: { type: 'string' }, jd: { type: 'string' } } },
    run: toolScore,
  },
  {
    name: 'jobdesk_resume',
    description: '按 JD 从画像里挑证据，生成一版定向简历（markdown）。只重组不编造，被折叠的内容单独列出。',
    inputSchema: { type: 'object', properties: { index: INDEX_SCHEMA, key: { type: 'string' }, maxBullets: { type: 'integer', description: '总共保留几条证据，默认 6' } } },
    run: toolResume,
  },
  {
    name: 'jobdesk_apply',
    description: '把一条岗位记为「已投」。投递日期由状态迁移自动产生，不需要传日期。',
    inputSchema: { type: 'object', properties: { index: INDEX_SCHEMA, key: { type: 'string' }, resume: { type: 'string', description: '这次投递用的简历文件路径' } } },
    run: toolApply,
  },
  {
    name: 'jobdesk_today',
    description: '今天该干什么：快到点的、该跟进的、投出去没动静的。',
    inputSchema: { type: 'object', properties: {} },
    run: toolToday,
  },
  {
    name: 'jobdesk_add',
    description: '手动记一条岗位（进收件箱）。',
    inputSchema: {
      type: 'object',
      properties: { company: { type: 'string' }, title: { type: 'string' }, city: { type: 'string' }, channel: { type: 'string' }, url: { type: 'string' } },
      required: ['company', 'title'],
    },
    run: toolAdd,
  },
];

/* ------------------------------ JSON-RPC ------------------------------ */

export function createHandler(ctx) {
  return async function handle(message) {
    const { id, method, params } = message ?? {};
    const isNotification = id === undefined || id === null;

    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: '求职管线：scan 抓岗位 → jobs 看 → match 算覆盖 → score 判断 → resume 出定向简历 → apply 记为已投 → today 看进展。',
        },
      };
    }

    if (isNotification) return null; // notifications/initialized、notifications/cancelled 等：一律不回复

    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
      };
    }

    if (method === 'tools/call') {
      const name = params?.name;
      const tool = TOOLS.find((item) => item.name === name);
      if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具：${name}` } };
      try {
        const result = await tool.run(ctx, params?.arguments ?? {});
        return { jsonrpc: '2.0', id, result };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `执行失败：${error?.message ?? error}` }], isError: true },
        };
      }
    }

    return { jsonrpc: '2.0', id, error: { code: -32601, message: `不支持的方法：${method}` } };
  };
}

/** stdio 主循环。串行处理，保证响应顺序与请求一致。 */
export function runStdio(ctx) {
  const handle = createHandler(ctx);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  process.stderr.write(`[jobdesk] MCP 已启动（stdio），数据目录 ${ctx.dataDir}\n`);

  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // 坏消息直接丢，不污染 stdout
    }

    chain = chain.then(async () => {
      const response = await handle(message);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  });

  return new Promise((resolvePromise) => rl.on('close', () => chain.then(resolvePromise)));
}
