#!/usr/bin/env node
/**
 * bin/jobdesk.mjs —— 唯一写入口。所有能力先有命令，网页只是它的视图。
 *
 * 用法：
 *   jobdesk init
 *   jobdesk add --company 字节跳动 --title "后端开发实习生" --city 上海 --channel 内推
 *   jobdesk move <id> applied --note "官网投的，简历版本 v3"
 *   jobdesk list [--status applied]
 *   jobdesk today
 *   jobdesk report
 *   jobdesk serve [--port 5178]
 */

import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseList as parseMeituanFixture } from '../sources/meituan.mjs';
import { parseList as parseBeisenFixture } from '../sources/beisen.mjs';
import { parseList as parseMokaFixture } from '../sources/moka.mjs';
import { PROFILE_TEMPLATE, checkContact, isTemplate, profileToText } from '../core/profile.mjs';
import { describeMatch, matchJd } from '../core/match.mjs';
import { buildResume, checkAts, formatAts, toHtml, toMarkdown } from '../core/resume.mjs';
import { addResume } from '../core/resume-store.mjs'; // 演示模式生成一份可编辑的虚构简历。
import package_info from '../package.json' with { type: 'json' }; // CLI 和发布包使用同一版本号。
import { createBackup, listBackups, restoreBackup, verifyBackup } from '../store/backup.mjs';
import { createBundle, inspectBundle, restoreBundle } from '../core/bundle.mjs';
import { buildDigest } from '../core/digest.mjs';
import { describeHealth, readHealth, summarizeHealth } from '../store/health.mjs';
import { appendEvent, appendEvents, newId, readEvents } from '../store/log.mjs';
import { commitScan, readJdMap, readLeads, saveJd, sortLeads } from '../store/leads.mjs';
import { readGone, readLongRunning } from '../store/lifecycle.mjs';
import { foldTodos, openTodos, parseTodo, shiftDay, todoDigest } from '../core/todo.mjs';
import { channelAdvice, nextWindow, phaseFocus, recruitPhase } from '../core/timeline.mjs';
import { DIRECTIONS, countDirections } from '../core/direction.mjs';
import { scanAll } from '../sources/registry.mjs';
import { parseImport } from '../sources/import.mjs';
import { AiError, PRESETS, chat, loadAiConfig, saveAiConfig } from '../core/ai.mjs';
import { buildScoreMessages, parseScore } from '../core/score.mjs';
import { APPLIED_GATE, LABEL, STATES, canTransition, checkInvariants, fold, foldDetailed, isKnownStatus, matchLeadApplication, nextStates } from '../core/model.mjs';
import { daysBetween, followUpScript, funnel, snapshot, todayView } from '../core/views.mjs';

const DATA_DIR = process.env.JOBDESK_DATA ?? resolve(process.cwd(), 'data');
const LOG_FILE = join(DATA_DIR, 'events.jsonl');
/**
 * 浏览器专用 profile 目录。
 *
 * 用独立 profile 起 Edge/Chrome 的目的是拿到一个**确定会发生导航**的实例：
 * 复用默认 profile 时，地址是交给已运行的实例去开标签页，这条路径在
 * 非交互进程（快捷方式）里会静默失败 —— 浏览器起来了、请求一个都没有。
 *
 * 为什么放在 data/ 而不是 %TEMP%：实测把 --user-data-dir 指到临时目录时
 * Edge 直接以退出码 21 退出（在 Temp 里跑自定义 profile 是杀软很敏感的模式），
 * 而 data/ 下正常。备份已排除这个目录，不会让它把备份撑大。
 */
const BROWSER_PROFILE = join(DATA_DIR, 'browser-profile');

/* ------------------------------ 参数解析 ------------------------------ */

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=');
      if (inline !== undefined) {
        flags[key] = inline;
      } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[i + 1];
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * 读 JSON，容忍 BOM。
 * Windows 记事本、PowerShell 的 `utf8`、部分编辑器都会偷偷加 BOM，
 * 而 `JSON.parse` 见到 BOM 直接抛 —— 用户不会知道是编码问题，只会觉得「文件打不开」。
 */
function readJsonLoose(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function loadState() {
  const { events, bad } = readEvents(LOG_FILE);
  const apps = fold(events);
  return { events, apps, bad };
}

/* ------------------------------ 输出helpers ------------------------------ */

/**
 * 颜色：只在真终端里出。
 *
 * 重定向到文件（计划任务、CI、`> log.txt`）时，ANSI 转义会变成一堆 `[1m` 垃圾 ——
 * 而计划任务的输出正好是最需要人读的那种日志。
 * `NO_COLOR` 是跨工具的事实标准（no-color.org），顺手支持。
 */
const useColor = !process.env.NO_COLOR && Boolean(process.stdout.isTTY);
const paint = (code) => (text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));

const dim = paint(2);
const bold = paint(1);
const green = paint(32);
const yellow = paint(33);
const red = paint(31);

/** 显示宽度：中文算 2，其余算 1。表格对齐全靠它。 */
function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) width += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(char) ? 2 : 1;
  return width;
}

function pad(text, width) {
  return String(text) + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

/**
 * 按显示宽度截断。
 *
 * 必须截断：公司名动辄二十几个字，不截会把后面所有列挤歪 ——
 * 而表格一旦歪了，人就不看了，等于没做这个视图。
 */
function clip(text, width) {
  const source = String(text ?? '');
  if (displayWidth(source) <= width) return source;
  let out = '';
  let used = 0;
  for (const char of source) {
    const w = /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(char) ? 2 : 1;
    if (used + w > width - 1) break;
    out += char;
    used += w;
  }
  return `${out}…`;
}

function statusColor(status) {
  if (status === 'offer') return green(LABEL[status]);
  if (status === 'rejected' || status === 'withdrawn') return red(LABEL[status]);
  if (['screening', 'ai_interview', 'interview_1', 'interview_2', 'interview_3', 'hr_interview'].includes(status)) return yellow(LABEL[status]);
  return LABEL[status];
}

function printApps(apps) {
  if (!apps.length) {
    console.log(dim('（空）'));
    return;
  }
  console.log(dim(`${pad('ID', 16)}${pad('公司', 16)}${pad('岗位', 26)}${pad('状态', 12)}${pad('投递', 12)}最后活动`));
  for (const app of apps) {
    console.log(
      `${pad(app.id, 16)}${pad(app.company, 16)}${pad(app.title.slice(0, 24), 26)}` +
        `${pad(LABEL[app.status] ?? app.status, 12)}${pad(app.appliedAt ? app.appliedAt.slice(0, 10) : '—', 12)}` +
        `${dim(app.lastEventAt.slice(0, 10))}`,
    );
  }
}

/* ------------------------------ 命令 ------------------------------ */

function cmdInit() {
  // 真的建出来，而不是"打印一句已创建"。
  // 以前这里只 loadState()，而 loadState 是只读的 —— 于是 init 什么都不落地，
  // 紧接着 bundle / serve 会说「还没有数据目录」。
  mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(LOG_FILE)) writeFileSync(LOG_FILE, '', 'utf8');

  const { events } = loadState();
  console.log(`数据目录：${DATA_DIR}`);
  console.log(`事件文件：${LOG_FILE}（已就绪）`);
  console.log(`当前事件：${events.length} 条`);
  console.log(dim('\n下一步：jobdesk scan 抓岗位，或 jobdesk demo 看演示数据'));
}

function cmdAdd({ flags }) {
  const company = String(flags.company ?? '').trim();
  const title = String(flags.title ?? '').trim();
  if (!company || !title) {
    console.error(red('需要 --company 与 --title'));
    process.exit(1);
  }
  const appId = newId();
  const record = appendEvent(LOG_FILE, {
    type: 'capture',
    appId,
    data: {
      company,
      title,
      city: String(flags.city ?? ''),
      salary: String(flags.salary ?? ''),
      url: String(flags.url ?? ''),
      channel: String(flags.channel ?? ''),
      kind: String(flags.kind ?? ''),
    },
  }, nowIso());

  console.log(`${green('已记入收件箱')} ${bold(company)} · ${title}`);
  console.log(dim(`id = ${appId}   下一步：jobdesk move ${appId} shortlisted`));

  if (flags.status) {
    cmdMove({ positional: [appId, String(flags.status)], flags: {} });
  }
  if (flags.start) {
    cmdMove({ positional: [appId, 'applied'], flags: {} });
  }
  return record;
}

function cmdMove({ positional, flags }) {
  const id = positional[0];
  const to = positional[1];
  if (!id || !to) {
    console.error(red('用法：jobdesk move <id> <状态> [--note "..."]'));
    process.exit(1);
  }
  if (!isKnownStatus(to)) {
    console.error(red(`未知状态：${to}（可用：${STATES.join(' / ')}）`));
    process.exit(1);
  }
  const { apps } = loadState();
  const app = apps.find((item) => item.id === id || item.id.startsWith(id));
  if (!app) {
    console.error(red(`找不到投递：${id}`));
    process.exit(1);
  }
  if (!canTransition(app.status, to, app.restoreStatus)) {
    console.error(red(`不允许 ${LABEL[app.status]} → ${LABEL[to]}`));
    console.error(dim(`可去：${nextStates(app.status, app.restoreStatus).map((s) => LABEL[s]).join(' / ') || '（终态）'}`));
    process.exit(1);
  }

  appendEvent(LOG_FILE, { type: 'transition', appId: app.id, from: app.status, to }, nowIso());
  if (flags.note) {
    appendEvent(LOG_FILE, { type: 'note', appId: app.id, data: { text: String(flags.note) } }, nowIso());
  }
  if (to === 'applied') {
    console.log(`${green('已标记投递')} ${bold(app.company)} · ${app.title} —— 投递日期已自动记为今天`);
  } else {
    console.log(`${green('已更新')} ${bold(app.company)} · ${app.title}：${LABEL[app.status]} → ${LABEL[to]}`);
  }
}

function cmdNote({ positional, flags }) {
  const id = positional[0];
  const text = String(flags.text ?? positional.slice(1).join(' ')).trim();
  if (!id || !text) {
    console.error(red('用法：jobdesk note <id> <内容>'));
    process.exit(1);
  }
  const { apps } = loadState();
  const app = apps.find((item) => item.id === id || item.id.startsWith(id));
  if (!app) {
    console.error(red(`找不到投递：${id}`));
    process.exit(1);
  }
  appendEvent(LOG_FILE, { type: 'note', appId: app.id, data: { text } }, nowIso());
  console.log(green('已记一条'));
}

function cmdSchedule({ positional, flags }) {
  const id = positional[0];
  const at = String(flags.at ?? positional[1] ?? '');
  if (!id || !/^\d{4}-\d{2}-\d{2}/.test(at)) {
    console.error(red('用法：jobdesk schedule <id> --at 2026-12-10 [--what "一面"]'));
    process.exit(1);
  }
  const { apps } = loadState();
  const app = apps.find((item) => item.id === id || item.id.startsWith(id));
  if (!app) {
    console.error(red(`找不到投递：${id}`));
    process.exit(1);
  }
  appendEvent(LOG_FILE, { type: 'schedule', appId: app.id, data: { at, what: String(flags.what ?? '') } }, nowIso());
  console.log(green(`已排期 ${at.slice(0, 10)}`) + dim(` ${app.company} · ${app.title}`));
}

/**
 * 把「明天 / 12-06 / 2026-12-06」这类写法统一成 YYYY-MM-DD。
 *
 * 命令行里没人愿意每次都敲年份。只做这几种确定无歧义的换算，其余照原样交给 parseTodo 判错。
 */
function resolveDate(input) {
  const text = String(input ?? '').trim();
  if (!text) return '';
  const today = nowIso().slice(0, 10);

  const relative = { 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 };
  if (text in relative) return shiftDay(today, relative[text]);

  // 周三 / 本周三 —— 只认「本周」语义，跨周的猜法不可靠
  const weekdayMatch = /^(?:本)?(?:周|星期)([一二三四五六日天])$/.exec(text);
  if (weekdayMatch) {
    const map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
    const target = map[weekdayMatch[1]];
    const base = new Date(`${today}T00:00:00`);
    const current = ((base.getDay() + 6) % 7) + 1; // 周一=1 … 周日=7
    const delta = target - current;
    // 已经过了就顺延到下周：「周三」在周五说，指的是下周三，不是三天前
    return shiftDay(today, delta > 0 ? delta : delta + 7);
  }

  // 12-06 / 12/06 → 当前年份
  const short = /^(\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (short) {
    const month = short[1].padStart(2, '0');
    const day = short[2].padStart(2, '0');
    return `${today.slice(0, 4)}-${month}-${day}`;
  }

  return text;
}

function cmdTodo({ positional, flags }) {
  const sub = String(positional[0] ?? 'list');

  if (sub === 'add' || sub === '记' || sub === 'new') {
    // 支持 `jobdesk todo add 改简历 --date 12-06`
    const title = String(positional.slice(1).join(' ') || flags.title || '').trim();
    const parsed = parseTodo({
      title,
      date: resolveDate(flags.date ?? flags.on ?? flags.at),
      time: flags.time,
      note: flags.note,
      appId: flags.app,
    });
    if (parsed.error) {
      console.error(red(parsed.error));
      console.error(dim('  例：jobdesk todo add 改简历 --date 明天'));
      process.exit(1);
    }

    const todoId = `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    appendEvent(LOG_FILE, { type: 'todo', todoId, data: parsed.todo }, nowIso());
    console.log(`${green('已记下')} ${bold(parsed.todo.title)}`);
    console.log(dim(`  ${parsed.todo.date}${parsed.todo.time ? ` ${parsed.todo.time}` : ''}   id = ${todoId}`));
    return;
  }

  if (sub === 'done' || sub === '完成') {
    const id = positional[1];
    if (!id) {
      console.error(red('用法：jobdesk todo done <id>'));
      process.exit(1);
    }
    const todos = foldTodos(readEvents(LOG_FILE).events);
    const target = todos.find((todo) => todo.id === id || todo.id.startsWith(id));
    if (!target) {
      console.error(red(`找不到待办：${id}`));
      process.exit(1);
    }
    if (target.doneAt) {
      console.log(dim(`「${target.title}」早就完成了（${target.doneAt.slice(0, 10)}）`));
      return;
    }
    if (target.droppedAt) {
      console.error(red(`「${target.title}」已经被删掉了`));
      process.exit(1);
    }
    appendEvent(LOG_FILE, { type: 'todoDone', todoId: target.id }, nowIso());
    console.log(`${green('已完成')} ${target.title}`);
    return;
  }

  if (sub === 'rm' || sub === '删除') {
    const id = positional[1];
    if (!id) {
      console.error(red('用法：jobdesk todo rm <id>'));
      process.exit(1);
    }
    const todos = foldTodos(readEvents(LOG_FILE).events);
    const target = todos.find((todo) => todo.id === id || todo.id.startsWith(id));
    if (!target) {
      console.error(red(`找不到待办：${id}`));
      process.exit(1);
    }
    if (target.droppedAt) {
      console.log(dim(`「${target.title}」已经删过了`));
      return;
    }
    if (target.doneAt) {
      console.error(red(`「${target.title}」已经完成，不能再删`));
      process.exit(1);
    }
    appendEvent(LOG_FILE, { type: 'todoDrop', todoId: target.id }, nowIso());
    console.log(`${green('已删掉')} ${target.title}`);
    return;
  }

  // 默认：列表
  const todos = foldTodos(readEvents(LOG_FILE).events);
  const open = openTodos(todos).sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  if (!open.length) {
    console.log(dim('没有待办。加一条：jobdesk todo add 改简历 --date 明天'));
    return;
  }
  const today = nowIso().slice(0, 10);
  console.log(bold(`\n待办 ${open.length} 条\n`));
  for (const todo of open) {
    const mark = todo.date < today ? red('逾期') : todo.date === today ? yellow('今天') : dim(todo.date.slice(5));
    const when = todo.time ? ` ${todo.time}` : '';
    // 标题按显示宽度截断：中文占两列，直接 pad 会把 id 挤到标题后面粘在一起
    console.log(`  ${pad(mark, 8)}${pad(clip(todo.title, 30), 32)}${dim(todo.id)}${dim(when)}`);
  }
  console.log(dim('\n  完成：jobdesk todo done <id>    删除：jobdesk todo rm <id>'));
}

function cmdList({ flags }) {
  const { apps, bad } = loadState();
  const filtered = flags.status ? apps.filter((app) => app.status === flags.status) : apps;
  printApps(filtered);
  if (bad) console.log(dim(`\n（跳过 ${bad} 行坏数据）`));
}

function cmdToday() {
  const { apps } = loadState();
  const now = nowIso();
  const view = todayView(apps, { now, silenceDays: Number(process.env.JOBDESK_SILENCE ?? 7) });

  console.log(bold(`\n今天 · ${now.slice(0, 10)}\n`));

  // 阶段摆在最上面：投递待办再多，「现在该投校招还是实习」也是更上游的问题
  const phase = currentPhase();
  if (phase) {
    const nowFocus = phaseFocus(phase).filter((item) => item.when === 'now');
    console.log(dim(`  ${phase.label}（${phase.myCohort} 届 · 离毕业 ${phase.monthsLeft} 个月）`));
    for (const item of nowFocus) console.log(dim(`  · ${item.text}`));
    const next = nextWindow({ graduationYear: phase.myCohort });
    if (next) console.log(dim(`  · 下一个窗口：${next.label} ${next.at}（还有 ${next.monthsAway} 个月）`));
    console.log('');
  }

  // 自己记的待办排在最前面：那是你主动决定要做的事，比系统推算的优先级更高
  const todos = foldTodos(readEvents(LOG_FILE).events);
  const digest = todoDigest(todos, now.slice(0, 10));
  if (digest.overdue.length || digest.today.length) {
    console.log(bold('待办'));
    for (const todo of digest.overdue) {
      console.log(`  ${pad(red('逾期'), 8)}${pad(todo.title, 30)}${dim(todo.date.slice(5))}`);
    }
    for (const todo of digest.today) {
      console.log(`  ${pad(yellow('今天'), 8)}${pad(todo.title, 30)}${dim(todo.time)}`);
    }
    console.log('');
  }
  if (digest.upcoming.length && !digest.today.length && !digest.overdue.length) {
    console.log(dim(`  接下来：${digest.upcoming[0].date.slice(5)} ${digest.upcoming[0].title}（还有 ${digest.upcoming.length} 条）`));
    console.log('');
  }

  if (view.due.length) {
    console.log(bold('快到点'));
    for (const app of view.due) {
      const warn = app.daysLeft < 0 ? red(`已过 ${-app.daysLeft} 天`) : yellow(`${app.daysLeft} 天内`);
      console.log(`  ${pad(app.company, 14)}${pad(app.title.slice(0, 20), 22)}${warn}`);
    }
    console.log('');
  }

  if (view.follow.length) {
    console.log(bold('招聘流程中，该跟进'));
    for (const app of view.follow) {
      console.log(`  ${pad(app.company, 14)}${pad(app.title.slice(0, 20), 22)}${dim(`${app.quiet} 天没动`)}`);
    }
    console.log('');
  }

  if (view.silence.length) {
    console.log(bold('投出去没动静'));
    for (const app of view.silence) {
      console.log(`  ${pad(app.company, 14)}${pad(app.title.slice(0, 20), 22)}${dim(`沉默 ${app.quiet} 天`)}`);
    }
    console.log('');
  }

  if (!view.due.length && !view.follow.length && !view.silence.length) {
    // 说的是「没有要跟进的投递」，不是「今天没事」——上面可能还有自己记的待办
    console.log(dim('没有要跟进的投递。要么去投新的，要么去追问。'));
  }
}

/**
 * 分组统计。回答的是「哪个源/哪个城市/哪类岗位值得花时间」——
 * 数据早就在事件流里（每条 apply 都带了 sourceId），只是之前没人算。
 */
function cmdReport({ flags }) {
  const { apps } = loadState();
  const f = funnel(apps);
  const problems = checkInvariants(apps);
  const now = nowIso();
  const view = snapshot([], apps, { now });

  const by = flags.by ? String(flags.by) : null;

  if (by) {
    const keyOf = (app) => {
      if (by === 'source') return app.sourceId || '(未知来源)';
      if (by === 'city') return (app.city || '').split(/[，,、/]/)[0].trim() || '(未知城市)';
      if (by === 'kind') return app.kind === 'intern' ? '实习' : app.kind === 'campus' ? '校招' : '(未知)';
      if (by === 'channel') return app.channel || '(未知渠道)';
      return '?';
    };

    const groups = new Map();
    for (const app of apps) {
      const key = keyOf(app);
      if (!groups.has(key)) groups.set(key, { key, total: 0, applied: 0, interviewed: 0, offered: 0, rejected: 0 });
      const entry = groups.get(key);
      entry.total += 1;
      if (app.appliedAt) entry.applied += 1;
      if (app.rounds > 0 || app.status === 'offer') entry.interviewed += 1;
      if (app.status === 'offer') entry.offered += 1;
      if (app.status === 'rejected') entry.rejected += 1;
    }

    const rows = [...groups.values()].sort((a, b) => b.applied - a.applied || b.total - a.total);
    console.log(bold(`\n按${by === 'source' ? '来源' : by === 'city' ? '城市' : by === 'kind' ? '通道' : '渠道'}统计\n`));
    console.log(dim(`${pad('分组', 22)}${pad('记入', 8)}${pad('已投', 8)}${pad('进面', 8)}${pad('面试率', 10)}Offer`));
    for (const row of rows) {
      const rate = row.applied ? `${Math.round((row.interviewed / row.applied) * 100)}%` : '—';
      console.log(`${pad(row.key, 22)}${pad(String(row.total), 8)}${pad(String(row.applied), 8)}${pad(String(row.interviewed), 8)}${pad(rate, 10)}${row.offered || ''}`);
    }
    if (!apps.length) {
      console.log(dim('\n  还没有投递记录。jobdesk apply <序号> 之后这里才有数。'));
    } else {
      console.log(dim('\n  面试率 = 进面 / 已投。样本小于 10 时不要当成结论。'));
    }
    return;
  }

  console.log(bold('\n漏斗\n'));
  for (const state of STATES) {
    if (!f.counts[state]) continue;
    console.log(`  ${pad(LABEL[state], 10)}${String(f.counts[state]).padStart(3)}  ${'█'.repeat(f.counts[state])}`);
  }
  console.log('');
  console.log(`  总投递 ${bold(String(f.total))}   已投 ${bold(String(f.applied))}   进面 ${bold(String(f.interviewed))}   Offer ${bold(String(f.offered))}`);
  console.log(dim(`  投递率 ${(f.total ? f.applied / f.total * 100 : 0).toFixed(0)}%   简历→面试 ${(f.interviewRate * 100).toFixed(0)}%`));

  if (view.silence.length) {
    console.log(yellow(`\n  沉默待办 ${view.silence.length} 条`));
  }
  if (problems.length) {
    console.log(red(`\n  不变量违规 ${problems.length} 条`));
    for (const problem of problems) console.log(red(`    ${problem}`));
  } else {
    console.log(green('\n  不变量全部成立'));
  }
  console.log(dim('\n  按来源看转化：jobdesk report --by source'));
}

function cmdCheck() {
  const { apps, bad } = loadState();
  const problems = checkInvariants(apps);
  const { skipped } = foldDetailed(readEvents(LOG_FILE).events);
  console.log(`事件 ${readEvents(LOG_FILE).events.length} 条，投递 ${apps.length} 条，坏行 ${bad}`);

  // 被跳过的 capture 是「静默丢数据」的唯一入口（比如字段改名后老事件认不出）。
  // 不算失败 —— 可能确实有无效记录 —— 但必须让人看见。
  if (skipped.length) {
    console.log(yellow(`  有 ${skipped.length} 条 capture 没能解析，这些投递不会出现：`));
    for (const item of skipped.slice(0, 5)) {
      console.log(dim(`    ${String(item.at).slice(0, 19)}  ${item.reason}`));
    }
    if (skipped.length > 5) console.log(dim(`    …还有 ${skipped.length - 5} 条`));
  }

  if (problems.length) {
    for (const problem of problems) console.log(red(`  ${problem}`));
    process.exit(1);
  }
  console.log(green('不变量全部成立'));
}

/** 探测服务是否已经在跑（跑着就只开浏览器，不重复起进程）。 */
async function probeServer(url) {
  try {
    const res=await fetch(`${url}/api/ping`,{signal:AbortSignal.timeout(1200),redirect:'error'}); // 检查后台支持的功能。
    const ping=res.ok?await res.json():null; // 旧版探活响应仍可识别。
    if(ping?.ok!==true) return 'unavailable';
    return ping.applicationTrash===true?'ready':'outdated';
  } catch {
    return 'unavailable';
  }
}

/**
 * 记一行「开浏览器」的过程日志。
 *
 * 为什么要写文件：双击快捷方式时控制台是最小化的，出什么错都没人看得见 ——
 * 用户看到的就是「双击没反应」，而我这边也拿不到任何线索。
 * 有了 data/open.log，事后一看就知道是哪一步断的。
 */
/**
 * 往数据目录里追加一行日志。
 *
 * 文件首次创建时写 UTF-8 BOM：Windows 上 `Get-Content xxx.log` 默认按本地代码页
 * 解码，没有 BOM 的中文日志会显示成一堆乱码（用户实际遇到了这个）。
 */
function appendDataLog(file, line) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const fresh = !existsSync(file) || statSync(file).size === 0;
    appendFileSync(file, `${fresh ? '\uFEFF' : ''}${line}`, 'utf8');
  } catch {
    /* 日志失败不该影响主流程 */
  }
}

function logOpenAttempt(line) {
  appendDataLog(join(DATA_DIR, 'open.log'), `${new Date().toISOString()}  ${line}\n`);
}

/**
 * 双击快捷方式时控制台是最小化的，`console.error` 等于打印到虚空。
 * 这种情况用系统弹窗说一句 —— 否则用户看到的就是「双击没反应」。
 * 弹窗失败就算了，不能因为提示而拖垮主流程。
 */
async function notifyUser(text) {
  if (process.platform !== 'win32') return;
  try {
    const { spawn } = await import('node:child_process');
    const safe = String(text).replace(/'/g, "''");
    spawn(
      'powershell',
      [
        '-NoProfile', '-WindowStyle', 'Hidden', '-Command',
        `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${safe}','jobdesk') | Out-Null`,
      ],
      { detached: true, stdio: 'ignore', windowsHide: true },
    ).unref();
  } catch {
    /* 提示失败不影响主流程 */
  }
}

/**
 * 找出系统默认浏览器的可执行文件。
 *
 * 为什么要绕这一圈：`cmd /c start "" url` 会返回 0，**但浏览器不一定真的打开**
 * （用户机器上就是这样：日志写着「已打开」，Edge 窗口还停在别的页面）。
 * `start` 只是把请求交给 shell 关联，链路中间任何一环出问题都静默失败。
 *
 * 直接从注册表读关联链，拿到 exe 再自己 spawn，成功与否是可判断的：
 *   HKCU\...\UrlAssociations\http\UserChoice      → ProgId（如 MSEdgeHTM）
 *   HKLM|HKCU\SOFTWARE\Classes\<ProgId>\shell\open\command → "…\msedge.exe" --single-argument %1
 */
function defaultBrowserExe() {
  if (process.platform !== 'win32') return null;
  const run = (args) => {
    try {
      return execFileSync('reg', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  };

  const choice = run(['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice', '/v', 'ProgId']);
  const progId = /ProgId\s+REG_SZ\s+(\S+)/i.exec(choice)?.[1];
  if (!progId) return null;

  for (const root of ['HKLM\\SOFTWARE\\Classes', 'HKCU\\SOFTWARE\\Classes']) {
    const output = run(['query', `${root}\\${progId}\\shell\\open\\command`, '/ve']);
    const command = /REG_(?:SZ|EXPAND_SZ)\s+(.+)/i.exec(output)?.[1]?.trim();
    if (!command) continue;

    // 命令形如 `"C:\…\msedge.exe" --single-argument %1` 或 `C:\…\firefox.exe -osint -url "%1"`
    const exe = /^"([^"]+)"/.exec(command)?.[1] ?? command.split(/\s+/)[0];
    if (exe && existsSync(exe)) return exe;
  }
  return null;
}

/**
 * 用系统默认浏览器打开地址。
 *
 * Windows 上逐个试几种打开方式：`cmd /c start` 最常用，
 * 但在没有交互控制台（快捷方式最小化、任务计划）或 `start` 被策略禁用时会静默失败，
 * 所以再退 `rundll32 url.dll` 与 PowerShell 两条路。有一条成功就算成功。
 */
async function openInBrowser(url) {
  // 与 open.cmd 同一个约定：设了就不开浏览器（冒烟测试、调度任务里用）
  if (process.env.JOBDESK_NO_BROWSER === '1') {
    console.log(url);
    logOpenAttempt('JOBDESK_NO_BROWSER=1，只打印地址');
    return;
  }

  const { spawn } = await import('node:child_process');

  if (process.platform !== 'win32') {
    const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
    try {
      spawn(command, [url], { detached: true, stdio: 'ignore' }).unref();
      logOpenAttempt(`已用 ${command} 打开 ${url}`);
    } catch (error) {
      logOpenAttempt(`${command} 失败：${error?.message ?? error}`);
      console.log(dim(`  打不开浏览器，手动访问：${url}`));
    }
    return;
  }

  const attempts = [];

  // ① Chromium 系（Edge / Chrome）：用**专用 profile + 应用窗口**打开。
  //
  //    为什么不用「普通 URL + 默认 profile」：那种做法是把地址交给已经运行着的浏览器实例
  //    去开标签页，而这条 IPC 在快捷方式这种非交互进程里会静默失败 ——
  //    浏览器进程起来了，却一条请求都没发到我们的服务（用 access.log 验证过）。
  //    给了独立 profile 之后它会自己起一个新实例，导航是确定发生的；
  //    顺带得到一个没有地址栏的应用窗口，更像一个「软件」。
  const browser = defaultBrowserExe();
  if (browser && /msedge|chrome|chromium/i.test(basename(browser))) {
    // 不自己 mkdir：实测打包后的进程对 %TEMP% 下这个路径 mkdir 会 EPERM，
    // 而浏览器自己会创建 --user-data-dir 指定的目录。少一步就少一个失败点。
    attempts.push({
      label: `应用窗口（${basename(browser)}）`,
      command: browser,
      args: [
        `--user-data-dir=${BROWSER_PROFILE}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1200,860',
        `--app=${url}`,
      ],
    });
  }

  // ② 直接把地址交给默认浏览器（交互式终端里可靠，作为第二选择）
  if (browser) {
    attempts.push({ label: `默认浏览器 ${basename(browser)}`, command: browser, args: [url] });
  }

  // ③ 传统兜底
  attempts.push(
    { label: 'cmd /c start', command: 'cmd', args: ['/c', 'start', '', url] },
    { label: 'rundll32 url.dll', command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] },
  );

  for (const attempt of attempts) {
    const ok = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(attempt.command, attempt.args, { detached: true, stdio: 'ignore', windowsHide: true });
      } catch (error) {
        logOpenAttempt(`${attempt.label} 起不来：${error?.message ?? error}`);
        resolve(false);
        return;
      }

      let settled = false;
      const done = (value, note) => {
        if (settled) return;
        settled = true;
        if (note) logOpenAttempt(`${attempt.label} ${note}`);
        resolve(value);
      };

      child.on('error', (error) => done(false, `出错：${error?.message ?? error}`));
      // `start` 会立刻返回 0；拿不到退出码就当作「交出去了」
      child.on('exit', (code) => done(code === 0 || code === null, `退出码 ${code}`));
      child.unref();
      setTimeout(() => done(true, '超时未返回，按已交出去处理'), 1500);
    }).catch((error) => {
      // 组合参数阶段（比如路径拼接）出错，也只记录不当失败：服务已经起来了
      logOpenAttempt(`${attempt.label} 异常：${error?.message ?? error}`);
      return false;
    });

    if (ok) {
      logOpenAttempt(`已用 ${attempt.label} 打开 ${url}`);
      console.log(dim(`  已在浏览器打开：${url}`));
      return;
    }
  }

  logOpenAttempt(`三种方式都没打开，让用户手动访问 ${url}`);
  console.log(yellow(`  打不开浏览器，手动访问：${url}`));
}

/**
 * open：双击桌面快捷方式时干的事。
 *
 * 为什么不是直接 `serve --open`：端口被占用时 serve 会报错退出，而快捷方式的窗口
 * 是最小化的 —— 用户看到的就是「双击没反应」。这个命令先看有没有在跑：
 * 跑着就只开浏览器，没跑才起服务。旧版 open.cmd 就是这个行为，改指向 cmd.exe 时丢了。
 */
/**
 * 如果打过 exe 而源码比它新，提一句。
 *
 * 只提醒、不阻塞：调试时源码本来就该比 exe 新。
 * 但在 exe 里跑时 import.meta.url 拿不到，函数会自己判定「不需要提醒」。
 */
async function warnIfExeStale() {
  try {
    const { exeFreshness, describeStaleness } = await import('../scripts/exe-freshness.mjs');
    const text = describeStaleness(exeFreshness());
    if (text) console.log(yellow(`\n  ⚠ ${text}\n`));
  } catch {
    /* 提醒失败不值得影响主流程 */
  }
}

async function cmdOpen({ flags }) {
  await warnIfExeStale();
  const port = Number(flags.port ?? process.env.JOBDESK_PORT ?? 5178);
  const url = `http://127.0.0.1:${port}`;

  const running=await probeServer(url); // 先判断能否复用已运行的后台。
  if(running==='outdated'){
    const message='当前端口上的 Job Desk 后台版本过旧。请退出旧后台，再重新打开求职工作台。';
    console.error(red(message));
    if(process.env.JOBDESK_NO_BROWSER!=='1') await notifyUser(message);
    process.exitCode=1;
    return;
  }
  if(running==='ready'){
    console.log(dim(`已在运行：${url}`));
    await openInBrowser(url);
    return;
  }

  console.log(`启动服务 ${url} …`);
  const { spawn } = await import('node:child_process');

  // 第一次运行（尤其是刚下载的单文件 exe）时，data/ 目录还不存在 ——
  // 直接 openSync('data/serve.log') 会 ENOENT，而且报错信息完全看不出是「缺目录」。
  mkdirSync(DATA_DIR, { recursive: true });
  const logFd = openSync(join(DATA_DIR, 'serve.log'), 'a');

  // 三种运行形态，起子进程的方式不同：
  // · 源码：node bin/jobdesk.mjs open → 子进程要带入口脚本路径
  // · 便携版：node.exe app.cjs open → import.meta.url 是 undefined，但 argv[1] 就是 app.cjs
  // · 单文件 exe：就是一个 exe，直接把自己再拉起来，不要脚本参数
  //   （把 'serve' 当脚本名传给 node.exe 会直接 MODULE_NOT_FOUND）
  const selfScript = (() => {
    try {
      return fileURLToPath(import.meta.url);
    } catch {
      return process.argv[1] || null;
    }
  })();
  const args = selfScript ? [selfScript, 'serve', '--port', String(port)] : ['serve', '--port', String(port)];

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: process.env,
    cwd: process.cwd(),
  });
  child.unref();

  // 等到端口真的应答再开浏览器，否则会打开一个「无法访问」的页面
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if ((await probeServer(url))==='ready') {
      await openInBrowser(url);
      return;
    }
  }

  console.error(red(`服务没能起来，看一眼日志：${join(DATA_DIR, 'serve.log')}`));
  // 双击场景下控制台是最小化的，光 print 等于没提示
  await notifyUser(`jobdesk 启动失败。\n\n看一眼日志：${join(DATA_DIR, 'serve.log')}`);
  process.exit(1);
}

async function cmdServe({ flags }) {
  await warnIfExeStale();
  const { startServer } = await import('../server.mjs');
  const { address } = await startServer({
    port: Number(flags.port ?? process.env.JOBDESK_PORT ?? 5178),
    logFile: LOG_FILE,
    dataDir: DATA_DIR,
  });

  // --open：让桌面快捷方式能直接指向 node.exe。
  // .cmd 启动器在 Windows 上会被 SmartScreen 提示「未知发布者」——
  // 因为批处理文件没法签名。绕开的办法不是关防护，是别用 .cmd 当入口。
  if (flags.open) {
    const { spawn } = await import('node:child_process');
    const viaCmd = process.platform === 'win32';
    const command = viaCmd ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    // Windows 上必须走 `cmd /c start`：直接 spawn 一个 http URL 会被当文件名
    const args = viaCmd ? ['/c', 'start', '', address] : [address];
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}

/**
 * demo：往一个独立的演示目录里灌一批带历史的样本，让你一眼看到界面长什么样。
 * 演示目录与真实数据分开，不会污染你的库。
 */
function cmdDemo() {
  // 默认写 ./demo-data，**不碰 ./data** —— 演示数据绝不能落进真实库。
  // 但如果用户显式设了 JOBDESK_DATA，就按他说的来：冒烟测试和 CI 都靠这个
  // 把演示数据放进临时目录，否则测的其实是上一次留下的旧目录。
  const dir = process.env.JOBDESK_DATA ? DATA_DIR : join(process.cwd(), 'demo-data');
  const file = join(dir, 'events.jsonl');
  if (existsSync(file)) {
    console.log(yellow(`演示数据已存在：${file}`));
    console.log(dim(`想重来就先删掉这个目录`));
    return;
  }

  const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString();
  const seeds = [
    { company: '云栖数据', title: '后端开发实习生（基础架构）', city: '杭州', channel: '内推', path: ['shortlisted', 'applied', 'screening'], age: 21 },
    { company: '北辰科技', title: '服务端开发实习生', city: '上海', channel: '官网', path: ['shortlisted', 'applied'], age: 15 },
    { company: '青禾网络', title: 'C++ 研发实习生', city: '南京', channel: '官网', path: ['applied', 'ai_interview', 'interview_1'], age: 12 },
    { company: '星野智能', title: '中间件研发实习生', city: '北京', channel: '内推', path: ['shortlisted'], age: 9 },
    { company: '南风软件', title: '通用软件开发', city: '南京', channel: '官网', path: ['applied', 'rejected'], age: 30 },
    { company: '渡鸦数据', title: '分布式存储实习生', city: '深圳', channel: '内推', path: ['shortlisted', 'applied', 'screening', 'interview_1', 'interview_2', 'hr_interview', 'offer'], age: 40 },
    { company: '墨白科技', title: 'Agent 平台实习生', city: '上海', channel: '官网', path: [], age: 3 },
    { company: '霜降科技', title: '编译器工具链实习生', city: '北京', channel: '内推', path: [], age: 1 },
  ];

  seeds.forEach((seed, index) => {
    const appId = `a_demo${String(index + 1).padStart(2, '0')}`;
    appendEvent(file, {
      type: 'capture',
      appId,
      data: { company: seed.company, title: seed.title, city: seed.city, channel: seed.channel },
    }, day(seed.age));

    seed.path.forEach((to, step) => {
      appendEvent(file, { type: 'transition', appId, to }, day(seed.age - 1 - step));
    });
  });

  // 岗位池：全部虚构，不掺任何真实公司。演示要能看出结构，但不能让人误以为是真的在招。
  const demoLeads = [
		{company:'云栖数据',title:'后端开发实习生（基础架构）',city:'杭州',salary:'300-400/天',kind:'intern',jd:'岗位职责：参与检索服务、接口设计与日志分析。任职要求：熟悉 Node.js 或 Python，了解数据库索引，有可演示的个人项目。'}, // 演示有正文的岗位。
		{company:'北辰科技',title:'C++ 服务端实习生',city:'上海',salary:'250-350/天',kind:'intern',jd:'岗位职责：协助维护服务端和编写测试。任职要求：熟悉 C++ 基础，了解计算机网络或 Linux。'}, // 保留可对照的第二份正文。
    { company: '青禾网络', title: '高性能计算实习生', city: '南京', salary: '200/天', kind: 'intern' },
    { company: '星野智能', title: '推理引擎实习生', city: '北京', salary: '', kind: 'intern' },
    { company: '南风软件', title: '中间件研发（2028 届校招）', city: '南京', salary: '18-25K/月', kind: 'campus' },
    { company: '渡鸦数据', title: '分布式存储校招（2028 届）', city: '深圳', salary: '20-30K/月', kind: 'campus' },
    { company: '墨白科技', title: 'Agent 平台校招（2028 届）', city: '上海', salary: '22-28K/月', kind: 'campus' },
    { company: '霜降科技', title: '编译器工具链校招（2028 届）', city: '北京', salary: '', kind: 'campus' },
  ].map((item, index) => ({
    key: `demo:${index + 1}`,
    sourceId: 'demo',
    channel: '官网',
    url: '',
    postedAt: null,
    ...item,
  }));
  commitScan(dir, demoLeads, { now: new Date().toISOString() });
	const demo_resume=addResume(dir,{title:'后端实习 · 演示简历',layout:'clean',document:{ // 在隔离数据目录添加示例。
		personal:{name:'示例同学',target:'后端开发实习生',email:'demo@example.com',city:'南京'}, // 虚构联系资料。
		sections:[
			{title:'项目经历',items:[{title:'岗位检索与提醒平台',meta:'Node.js / SQLite',details:'实现职位搜索、去重与收藏。\n为筛选和去重规则编写回归测试。'}]}, // 可在工作台打开预览。
			{title:'教育背景',items:[{title:'示例大学',meta:'软件工程 · 本科'}]}, // 使用虚构学校。
		],
	}}); // 通过正式档案存储生成。
	appendEvent(file,{type:'resumeSnapshot',appId:'a_demo01',data:{...demo_resume,id:'rs_demo01',resumeId:demo_resume.id,revision:demo_resume.updatedAt}},day(18)); // 看板里可演示历史版本。
  console.log(dim(`演示岗位池 ${demoLeads.length} 条（全部虚构，不是真实在招岗位）`));

  console.log(green(`\n演示数据已写入 ${file}`));
  console.log(dim(`\n看界面：\n  $env:JOBDESK_DATA="${dir}"\n  node bin/jobdesk.mjs serve\n`));
}

/* ------------------------------ 岗位池 ------------------------------ */

/** 没有 profile.json 时的占位画像。**故意全是占位符**：宁可打分难看，也不替你编经历。 */
const DEFAULT_PROFILE = `【这是占位画像，请替换】
先跑 \`jobdesk profile init\` 生成 data/profile.json，把技能与项目填进去；
填完再打分，结论才有意义。`;

function loadProfile() {
  const file = join(DATA_DIR, 'profile.md');
  if (existsSync(file)) return readFileSync(file, 'utf8');
  return DEFAULT_PROFILE;
}

async function cmdScan({ flags }) {
  const only = flags.only ? String(flags.only).split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  console.log(dim(`扫描 ${only ? only.join(' / ') : '全部源'} …\n`));

  // 源名写错、全源失败都不能变成「一整页栈」或「静默清空池子」。
  // 这两类错误是用户最容易踩的（敲错一个字母），必须给一句能照做的话。
  let leads;
  let report;
  try {
    ({ leads, report } = await scanAll({ only, allLocations: Boolean(flags['all-locations']) }));
  } catch (error) {
    console.error(red(String(error?.message ?? error)));
    process.exit(1);
  }
  for (const item of report) {
    const mark = item.ok ? green('✔') : red('✖');
    const extra = item.ok
      ? dim(`原 ${item.cards ?? 0} 条${item.stale ? `，剔除陈旧 ${item.stale}` : ''}，${item.ms}ms`)
      : red(item.error ?? '');
    console.log(`  ${mark} ${pad(item.label, 22)}${pad(String(item.count), 6)}条  ${extra}`);
    if (item.warning) console.log(`    ${yellow(`⚠ ${item.warning}`)}`);
  }

  let result;
  try {
    result = commitScan(DATA_DIR, leads, { report });
  } catch (error) {
    console.error(red(String(error?.message ?? error)));
    process.exit(1);
  }
  console.log('');
  // 「本轮」和「池子」是两个数，混着说会误导：只扫一个源时，池子里其它源的岗位还在。
  const dedupeNote = result.received > result.scanned ? `（去重前 ${result.received} 条）` : '';
  console.log(`  本轮 ${bold(String(result.scanned))} 条${dedupeNote}，池子共 ${String(result.total)} 条，新增 ${green(String(result.added))}`);
  if (result.jd) console.log(dim(`  其中 ${result.jd} 条带 JD 正文（已存进 leads/jd.json）`));
  console.log(dim(`  已写入 ${join(DATA_DIR, 'leads', 'latest.json')}`));
  if (result.total) console.log(dim(`\n  看：jobdesk jobs --new`));
}

/**
 * 我的届别（毕业年份）。用来判断「这条校招岗跟我有没有关系」。
 *
 * 优先读 profile.constraints.graduationYear；没填就返回 null（不做过滤，
 * 因为不知道你是哪一届的时候，猜一个比不过滤更糟）。
 */
function myCohort() {
  const profile = loadProfileJson();
  const year = Number(profile?.constraints?.graduationYear);
  return Number.isFinite(year) && year > 2000 ? year : null;
}

/**
 * 当前阶段。没有毕业年份就返回 null —— 不知道你在哪一年，给的阶段建议都是错的。
 */
function currentPhase() {
  const mine = myCohort();
  if (!mine) return null;
  const profile = loadProfileJson();
  const month = Number(profile?.constraints?.graduationMonth) || 6;
  return { ...recruitPhase({ graduationYear: mine, graduationMonth: month }), myCohort: mine };
}

/** 求职日历：现在该投什么、下一个窗口什么时候开。 */
function cmdPlan({ flags }) {
  const phase = currentPhase();
  if (!phase) {
    console.log(yellow('画像里没有毕业年份，算不出你在哪个阶段。'));
    console.log(dim('  在 data/profile.json 的 constraints.graduationYear 填上，例如 2028'));
    return;
  }

  const { leads } = readLeads(DATA_DIR);
  const mine = phase.myCohort;

  console.log(bold(`\n${phase.label}`));
  console.log(dim(`  离毕业还有 ${phase.monthsLeft} 个月（${mine} 届）\n`));

  const focus = phaseFocus(phase);
  console.log(bold('现在该投什么'));
  for (const item of focus) {
    const mark = item.when === 'now' ? green('● 现在') : item.when === 'soon' ? yellow('○ 即将') : dim('· 还早');
    console.log(`  ${mark}  ${item.text}`);
  }

  const next = nextWindow({ graduationYear: mine });
  if (next) {
    console.log(bold('\n下一个窗口'));
    console.log(`  ${next.label}  ${green(next.at)}（还有 ${next.monthsAway} 个月）`);
    console.log(dim(`  ${next.note}`));
  }

  // 池子里现在真能投的有多少 —— 把「阶段」和「数据」对上，而不是只讲道理
  if (leads.length) {
    const buckets = { now: [], later: [], unknown: [], no: [] };
    for (const lead of leads) {
      const advice = channelAdvice(lead, { myCohort: mine, phase });
      buckets[advice.verdict].push(lead);
    }
    console.log(bold('\n池子里'));
    console.log(`  现在可投 ${green(String(buckets.now.length))} 条（实习 ${buckets.now.filter((l) => l.kind === 'intern').length} · 校招 ${buckets.now.filter((l) => l.kind !== 'intern').length}）`);
    console.log(dim(`  窗口没开 ${buckets.later.length} 条 · 届别不明 ${buckets.unknown.length} 条 · 与你无关 ${buckets.no.length} 条`));
    if (buckets.now.length) {
      console.log(dim('\n  看这些：jobdesk jobs --now'));
    }
  }
  console.log('');
}

/** 方向分布：先看清池子里都有什么，再决定筛什么。 */
function cmdDirections() {
  const { leads } = readLeads(DATA_DIR);
  if (!leads.length) {
    console.log(dim('岗位池是空的。先跑 jobdesk scan'));
    return;
  }

  const rows = countDirections(leads);
  const max = Math.max(...rows.map((row) => row.count));
  console.log(bold(`\n方向分布 · 共 ${leads.length} 条\n`));
  for (const row of rows) {
    if (!row.count) continue;
    console.log(
      `${pad(row.label, 16)}${String(row.count).padStart(5)}  ${'█'.repeat(Math.max(1, Math.round((row.count / max) * 28)))}`,
    );
  }
  const other = rows.find((row) => row.key === 'other');
  if (other) {
    console.log(dim(`\n  「其他」占 ${Math.round((other.count / leads.length) * 100)}% —— 标题里读不出方向的归这里，不硬塞。`));
  }
  console.log(dim('  按方向筛：jobdesk jobs --direction 后端'));
}

function cmdJobs({ flags }) {
  const { leads, generatedAt } = readLeads(DATA_DIR);
  if (!leads.length) {
    console.log(dim('岗位池是空的。先跑 jobdesk scan'));
    return;
  }

  // --gone：看已经下线的岗位（最后一轮没再出现）
  if (flags.gone) {
    const gone = readGone(DATA_DIR, generatedAt);
    if (!gone.length) {
      console.log(dim('没有下线的岗位（要么只扫过一轮，要么它们都还在）。'));
      return;
    }
    console.log(dim(`${gone.length} 条已下线（最后见到时间早于本轮抓取）\n`));
    console.log(dim(`${pad('公司', 22)}${pad('岗位', 34)}${pad('城市', 12)}${pad('挂了', 8)}最后见到`));
    for (const item of gone.slice(0, Number(flags.limit ?? 30))) {
      console.log(
        `${pad(clip(item.company, 20), 22)}${pad(clip(item.title, 32), 34)}${pad(item.city || '—', 12)}` +
          `${pad(`${item.runs} 轮`, 8)}${item.last.slice(0, 10)}`,
      );
    }
    console.log(dim(`\n  「挂了 N 轮」= 它在池子里待过几轮。挂很久才下线，往往说明一直没招到人。`));
    return;
  }

  // 序号必须是**全局**的：过滤只决定显示哪些，不改变它们的编号。
  // 否则 `jobs --q 快手` 里看到的第 1 条，和 `score 1` 打的那条不是同一个 ——
  // 这种错不会报错，只会让你以为点错了人。
  const ordered = sortLeads(leads).map((lead, index) => ({ lead, index: index + 1 }));

  let list = ordered;
  if (flags.new) list = list.filter((item) => item.lead.isNew);

  // 届别：默认全部显示，按「27 届 / 27 届之后 / 没写」分类筛。
  // 以前默认按自己的毕业年份藏掉 27 届，会让人以为池子里没有校招 ——
  // 实际上现在在招的就是 27 届，它该被看见、被分类，而不是被藏起来。
  const mine = myCohort();
  if (flags.cohort) {
    const wanted = String(flags.cohort).replace(/[届年]/g, '').trim();
    if (wanted === 'after') {
      list = list.filter((item) => item.lead.cohort != null && item.lead.cohort > 2027);
    } else if (wanted === 'none') {
      list = list.filter((item) => item.lead.cohort == null);
    } else {
      list = list.filter((item) => String(item.lead.cohort ?? '') === wanted);
    }
  } else if (flags.mine && mine) {
    list = list.filter((item) => item.lead.cohort == null || item.lead.cohort >= mine);
  }
  // 单位性质：国家大学生就业服务平台会给「国有企业 / 机关事业单位 / 民营…」
  // 注意「国有企业」不包含「国企」两个连续字，所以要先把口语别名映射成数据里的写法，
  // 否则 `--owner 国企` 会一条都筛不到（这个坑第一次就踩了）。
  if (flags.owner) {
    const aliases = { 国企: '国有', 央企: '国有', 事业: '机关', 机关: '机关', 民营: '民营', 外企: '外商', 合资: '合资', 上市: '上市' };
    const wanted = String(flags.owner).split(/[,，]/).map((value) => {
      const text = value.trim();
      return aliases[text] ?? text;
    }).filter(Boolean);
    list = list.filter((item) => {
      const owner = String(item.lead.owner ?? '');
      return wanted.some((word) => owner.includes(word));
    });
  }
  if (flags.kind) {
    const kinds = String(flags.kind).split(',').map((value) => value.trim().toLowerCase());
    list = list.filter((item) => kinds.includes((item.lead.kind || '').toLowerCase()));
  }

  // 阶段过滤：--now 只留「这个阶段真能投」的。
  // 实习全年可投；同届校招要等秋招/春招窗口开 —— 这两类不是一回事。
  const phase = currentPhase();
  if (flags.now) {
    if (!phase) {
      console.error(yellow('画像里没有毕业年份，算不出你该投哪一类。'));
      console.error(dim('  在 data/profile.json 的 constraints.graduationYear 填上，例如 2028'));
      process.exit(1);
    }
    list = list.filter((item) => channelAdvice(item.lead, { myCohort: phase.myCohort, phase }).verdict === 'now');
  }

  // 方向：`--direction 后端` 或 `--direction backend` 都认，多个用逗号隔开
  if (flags.direction) {
    const wanted = String(flags.direction)
      .split(/[,，]/)
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        const byLabel = DIRECTIONS.find((item) => item.label === value);
        return byLabel ? byLabel.key : value;
      });
    list = list.filter((item) => wanted.includes(item.lead.direction ?? 'other'));
  }
  if (flags.city) {
    const wanted = String(flags.city).split(/[,，]/).map((value) => value.trim()).filter(Boolean);
    // 用归一化后的 cities：这样「北京市」和「北京」是一条，多城市的岗位也能命中
    list = list.filter((item) => {
      const cities = item.lead.cities ?? [];
      if (wanted.some((city) => cities.includes(city))) return true;
      // 老数据没有 cities 时退回原文包含判断
      if (!cities.length) return wanted.some((city) => String(item.lead.city ?? '').includes(city));
      return false;
    });
  }
  if (flags['min-pay']) {
    const floor = Number(flags['min-pay']);
    if (Number.isFinite(floor) && floor > 0) {
      // 按折合月薪比：日薪 ×22、年薪 ÷12。没有薪资的岗位在这种筛选下一律不出现
      list = list.filter((item) => (item.lead.payMonthly ?? 0) >= floor);
    }
  }
  if (flags.q) {
    const q = String(flags.q).toLowerCase();
    list = list.filter((item) => `${item.lead.company}${item.lead.title}${item.lead.city}`.toLowerCase().includes(q));
  }

  const limit = Number(flags.limit ?? 40);
  const suffix = [
    flags.new ? '新增' : '',
    flags.kind ? `通道 ${flags.kind}` : '',
    flags.city ? `城市 ${flags.city}` : '',
    flags['min-pay'] ? `月薪 ≥ ${flags['min-pay']}` : '',
    flags.q ? `匹配「${flags.q}」` : '',
    flags.direction ? `方向 ${flags.direction}` : '',
    flags.cohort ? `届别 ${flags.cohort === 'after' ? '27 届之后' : flags.cohort === 'none' ? '没写届别' : `${flags.cohort} 届`}` : flags.mine && mine ? `只看 ${mine} 届及以后` : '',
  ].filter(Boolean).join(' · ');
  console.log(dim(`${generatedAt ?? '?'} 抓取 · 池子共 ${leads.length} 条${suffix ? ` · ${suffix} ${list.length}` : ''}\n`));

  // 池子按届别分了几类，直接印出来 —— 这是「池子里到底有多少校招」的唯一答案
  if (!flags.cohort) {
    const cohorts = { 2027: 0, after: 0, none: 0 };
    for (const item of ordered) {
      const cohort = item.lead.cohort;
      if (cohort == null) cohorts.none += 1;
      else if (cohort === 2027) cohorts[2027] += 1;
      else if (cohort > 2027) cohorts.after += 1;
    }
    console.log(dim(`  27 届 ${cohorts[2027]} 条 · 27 届之后 ${cohorts.after} 条 · 没写届别 ${cohorts.none} 条`));
    console.log(dim(`  筛：--cohort 2027 / --cohort after / --cohort none     只看自己这届：--mine\n`));
  }
  console.log(dim(`${pad('#', 6)}${pad('公司', 26)}${pad('岗位', 36)}${pad('城市', 10)}${pad('薪资', 18)}通道`));

  for (const { lead, index } of list.slice(0, limit)) {
    const kind = lead.kind === 'intern' ? '实习' : lead.kind === 'campus' ? '校招' : '—';
    const cohort = lead.cohort ? `${lead.cohort}届` : '';
    console.log(
      `${pad(String(index), 6)}${pad(clip(lead.company, 24), 26)}${pad(clip(lead.title, 34), 36)}` +
        `${pad(lead.city || '—', 10)}${pad(lead.salary || '—', 18)}${pad(kind, 6)}${cohort ? yellow(cohort) : ''}${lead.isNew ? green(' NEW') : ''}`,
    );
  }
  if (list.length > limit) console.log(dim(`\n  ……还有 ${list.length - limit} 条，用 --limit 调`));
  console.log(dim(`\n  看详情：jobdesk score <序号>   投它：jobdesk apply <序号>`));
  console.log(dim(`  只看实习：--kind intern    只看校招：--kind campus`));
  console.log(dim(`  只看城市：--city 南京,上海    按薪资：--min-pay 15000（折合月薪）`));
}

/* ------------------------------ AI ------------------------------ */

/** 调用一个最小的请求，确认 key / 地址 / 模型名三样都通。 */
async function verifyAi(config) {
  const started = Date.now();
  try {
    const reply = await chat(config, [{ role: 'user', content: '回复 ok 两个字母，不要别的。' }], { timeoutMs: 30000 });
    console.log(green(`✔ 模型通了（${Date.now() - started}ms）：${String(reply).trim().slice(0, 40)}`));
    return true;
  } catch (error) {
    const message = String(error?.message ?? error);
    console.error(red(`✖ 模型没通：${message.slice(0, 200)}`));
    if (/401|Authentication|invalid/i.test(message)) {
      console.error(dim('  401 是 key 的问题，不是网络问题。常见三种：'));
      console.error(dim('    · 复制时漏了/多了字符（key 应该是连续的一长串，中间没有点）'));
      console.error(dim('    · 拿的是控制台的登录态 token，不是 API key'));
      console.error(dim('    · key 来自别的服务商，那么 --base 也要换成那家的地址'));
    }
    return false;
  }
}

/**
 * key 形状体检。不联网，只看它像不像一个 API key。
 *
 * 为什么要有这个：401 之前如果已经在本地拦一下，人就知道是「粘错了」而不是「服务挂了」。
 * 判据很保守 —— 只报明显的异常（带点号、过长、带空白），不猜各家格式。
 */
function checkKeyShape(key) {
  const text = String(key ?? '');
  const problems = [];
  if (!text) problems.push('空');
  if (/[\s]/.test(text)) problems.push('含空白或换行');
  if (text.includes('.')) problems.push('含点号 —— API key 通常没有点，这更像登录态 token 或 JWT');
  if (text.length > 80) problems.push(`长度 ${text.length}，偏长（常见 API key 约 30–60 字符）`);
  return problems;
}

async function cmdAi({ flags }) {
  if (!flags.base && !flags.preset) {
    const config = loadAiConfig(DATA_DIR);
    if (!config) {
      console.log('还没配置模型。');
      console.log(dim(`\n  jobdesk ai --preset deepseek --key sk-xxx`));
      console.log(dim(`  可选 preset：${Object.keys(PRESETS).join(' / ')}`));
      if (process.env.JOBDESK_AI_KEY) {
        console.log(yellow('\n  检测到 JOBDESK_AI_KEY，但还缺地址与模型名 —— 只给 key 是不够的：'));
        console.log(dim('  jobdesk ai --preset deepseek      # 会自动用环境变量里的 key'));
      }
      return;
    }
    const masked = config.apiKey ? `${config.apiKey.slice(0, 4)}…${config.apiKey.slice(-4)}` : '（无）';
    console.log(`  地址 ${config.baseUrl}`);
    console.log(`  模型 ${config.model}`);
    console.log(`  密钥 ${masked}${config.fromEnv ? '（来自 JOBDESK_AI_KEY，不落盘）' : ''}`);
    if (!config.fromEnv) console.log(dim('  不想把 key 写进文件：设环境变量 JOBDESK_AI_KEY 覆盖即可'));

    const shape = checkKeyShape(config.apiKey);
    if (shape.length) console.log(yellow(`\n  这个 key 看起来不对：${shape.join('；')}`));

    if (flags.verify || flags.check) {
      console.log('');
      await verifyAi(config);
    } else {
      console.log(dim('\n  确认能不能用：jobdesk ai --verify'));
    }
    return;
  }

  const preset = flags.preset ? PRESETS[String(flags.preset)] : null;
  if (flags.preset && !preset) {
    console.error(red(`没有这个预设：${flags.preset}（可选：${Object.keys(PRESETS).join(' / ')}）`));
    process.exit(1);
  }

  const config = {
    baseUrl: String(flags.base ?? preset?.baseUrl ?? '').replace(/\/+$/, ''),
    model: String(flags.model ?? preset?.model ?? ''),
    apiKey: flags.key ? String(flags.key) : loadAiConfig(DATA_DIR)?.apiKey ?? '',
  };
  if (!config.baseUrl || !config.model) {
    console.error(red('需要 --base 与 --model（或者 --preset）'));
    process.exit(1);
  }
  saveAiConfig(DATA_DIR, config);
  console.log(green(`已保存模型配置：${config.model} @ ${config.baseUrl}`));
  console.log(dim('  密钥只写在本机 data/ai.json，不会上传到任何地方'));

  const shape = checkKeyShape(config.apiKey);
  if (shape.length) {
    console.log(yellow(`\n  但这个 key 看起来不对：${shape.join('；')}`));
    console.log(dim('  401 之前先在这里拦住，比等模型报错好查。'));
  }

  // --verify：真发一次最小请求，立刻知道通不通
  if (flags.verify || flags.check) {
    await verifyAi(config);
  } else {
    console.log(dim('\n  想立刻确认能不能用：jobdesk ai --verify'));
  }
}

function ensureConfig() {
  const config = loadAiConfig(DATA_DIR);
  if (!config) {
    console.error(red('还没配置模型：jobdesk ai --preset deepseek --key sk-xxx'));
    process.exit(1);
  }
  return config;
}

function readScores() {
  return readJsonLoose(join(DATA_DIR, 'leads', 'scores.json'), {});
}

async function cmdScore({ positional, flags }) {
  const { leads } = readLeads(DATA_DIR);
  if (!leads.length) {
    console.error(red('岗位池是空的。先跑 jobdesk scan'));
    process.exit(1);
  }

  const arg = positional[0];
  if (!arg) {
    console.error(red('用法：jobdesk score <序号>   （序号来自 jobdesk jobs）'));
    process.exit(1);
  }

  const index = Number(arg);
  const ordered = sortLeads(leads);
  const lead = Number.isInteger(index) && index > 0 ? ordered[index - 1] : leads.find((item) => item.key === arg || item.key.endsWith(`:${arg}`));
  if (!lead) {
    console.error(red(`找不到岗位：${arg}`));
    process.exit(1);
  }

  const config = loadAiConfig(DATA_DIR);
  if (!config) {
    console.error(red(`不能给「${lead.company} · ${lead.title}」打分：还没配置模型`));
    console.error(dim('  jobdesk ai --preset deepseek --key sk-xxx'));
    process.exit(1);
  }

  // 届别不符的岗位别花这个钱 —— 结论一定是「不投」，而这一点看标题就知道。
  const mineCohort = myCohort();
  if (mineCohort && lead.cohort && lead.cohort < mineCohort && !flags.force) {
    console.error(yellow(`这条是 ${lead.cohort} 届的岗，你是 ${mineCohort} 届 —— 大概率在届别上就被筛掉。`));
    console.error(dim(`  ${lead.company} · ${lead.title}`));
    console.error(dim('  确实要花这次调用：加 --force'));
    process.exit(1);
  }
  const profileJson = loadProfileJson();
  const fallbackProfile = profileJson ? profileToText(profileJson) : loadProfile();
  const jdInline = flags.jd && existsSync(String(flags.jd)) ? readFileSync(String(flags.jd), 'utf8') : '';
  // 传过就留下：先 score 再 resume 时不用再贴一遍
  if (jdInline) saveJd(DATA_DIR, lead.key, jdInline);
  const jd=jdInline||readJdMap(DATA_DIR)[lead.key]||''; // 复用网页补充的正文。

  console.log(dim(`问模型中…（${lead.company} · ${lead.title}）\n`));
  if (profileJson && isTemplate(profileJson)) {
    console.log(yellow('画像还是模板里的占位符，结论仅供参考。先跑 jobdesk profile init。\n'));
  }
  if (jd) console.log(dim(`本地匹配：${describeMatch(matchJd(jd, profileJson ?? {}))}\n`));

  let result;
  try {
    const content = await chat(config, buildScoreMessages(lead, fallbackProfile, jd), { json: true });
    result = parseScore(content);
  } catch (error) {
    console.error(red(error instanceof AiError ? error.message : String(error?.message ?? error)));
    process.exit(1);
  }

  const color = result.verdict === '投' ? green : result.verdict === '不投' ? red : yellow;
  console.log(`${bold(lead.company)} · ${lead.title}`);
  console.log(`${color(bold(result.verdict))}  ${result.summary}\n`);
  if (result.why.length) {
    console.log(bold('为什么'));
    for (const line of result.why) console.log(`  · ${line}`);
    console.log('');
  }
  if (result.gaps.length) {
    console.log(bold('差在哪'));
    for (const line of result.gaps) console.log(`  · ${line}`);
  }

  const scores = readScores();
  scores[lead.key] = { ...result, at: nowIso(), model: config.model };
  writeJsonSafe(join(DATA_DIR, 'leads', 'scores.json'), scores);
}

function writeJsonSafe(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/* ------------------------------ 画像 / JD / 匹配 ------------------------------ */

function profileFile() {
  return join(DATA_DIR, 'profile.json');
}

function loadProfileJson() {
  return readJsonLoose(profileFile());
}

function cmdProfile({ positional }) {
  const sub = positional[0] ?? 'show';
  const file = profileFile();

  if (sub === 'init') {
    if (existsSync(file)) {
      console.log(yellow(`已经存在：${file}`));
      console.log(dim('  想重来就先备份再删掉它'));
      return;
    }
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(file, `${JSON.stringify(PROFILE_TEMPLATE, null, 2)}\n`, 'utf8');
    console.log(green(`已生成画像模板：${file}`));
    console.log(dim('  填完技能和项目，再跑 jobdesk match / score'));
    return;
  }

  const profile = loadProfileJson();
  if (!profile) {
    console.log('还没有画像。');
    console.log(dim('  jobdesk profile init'));
    return;
  }

  console.log(bold(profile.headline ?? '（没写方向）'));
  const contactState = checkContact(profile);
  if (contactState.ok) {
    const c = profile.contact ?? {};
    console.log(`联系：${[c.name, c.email, c.phone, c.school, c.major, c.degree, c.graduation].filter((v) => String(v ?? '').trim()).join(' · ')}`);
  } else {
    console.log(yellow(`联系：还没填 —— 缺 ${contactState.missing.join('、')}`));
    console.log(dim('  简历上会空着，投出去没人能联系你。补 data/profile.json 的 contact 段。'));
  }
  if (profile.skills?.length) console.log(`技能：${profile.skills.join('、')}`);
  for (const project of profile.projects ?? []) {
    console.log(`项目：${project.name}${project.stack?.length ? dim(`（${project.stack.join(' / ')}）`) : ''}`);
    for (const bullet of project.bullets ?? []) console.log(dim(`  · ${bullet}`));
  }
  if (isTemplate(profile)) {
    console.log(yellow('\n这还是模板：里面是占位符，match / score 的结论不会准。'));
  }
}

function cmdJd({ positional }) {
  const arg = positional[0];
  const path = positional[1];
  if (!arg || !path) {
    console.error(red('用法：jobdesk jd <序号> <jd.txt>   （把招聘页 JD 正文存下来）'));
    process.exit(1);
  }
  const { leads } = readLeads(DATA_DIR);
  const index = Number(arg);
  const lead = Number.isInteger(index) && index > 0 ? sortLeads(leads)[index - 1] : leads.find((item) => item.key === arg);
  if (!lead) {
    console.error(red(`找不到岗位：${arg}`));
    process.exit(1);
  }
  if (!existsSync(path)) {
    console.error(red(`读不到文件：${path}`));
    process.exit(1);
  }
  const text = readFileSync(path, 'utf8');
	saveJd(DATA_DIR,lead.key,text); // 和网页共用手工正文存储。
  console.log(green(`已保存 JD（${text.length} 字）：${lead.company} · ${lead.title}`));
  console.log(dim(`  下一步：jobdesk match ${arg}`));
}

function resolveLead(arg) {
  const { leads } = readLeads(DATA_DIR);
  if (!leads.length) return null;
  const index = Number(arg);
  if (Number.isInteger(index) && index > 0) return sortLeads(leads)[index - 1] ?? null;
  return leads.find((item) => item.key === arg || item.key.endsWith(`:${arg}`)) ?? null;
}

function cmdMatch({ positional, flags }) {
  const lead = resolveLead(positional[0]);
  if (!lead) {
    console.error(red('用法：jobdesk match <序号>   （先用 jobdesk jd <序号> <文件> 存 JD）'));
    process.exit(1);
  }
  const profile = loadProfileJson();
  if (!profile) {
    console.error(red('还没有画像：jobdesk profile init'));
    process.exit(1);
  }

  let jd=readJdMap(DATA_DIR)[lead.key]??''; // 优先读手工补充的正文。
  if (flags.jd) {
    if (!existsSync(String(flags.jd))) {
      console.error(red(`读不到文件：${flags.jd}`));
      process.exit(1);
    }
    jd = readFileSync(String(flags.jd), 'utf8');
    // 传过就留下：接着调 resume / score 时不用再贴一遍
    saveJd(DATA_DIR, lead.key, jd);
  }

  if (!jd) {
    console.error(red('这条岗位还没有 JD 正文。'));
    console.error(dim('  快手 / Moka 的岗位扫描时会自动存 JD；其它源要自己贴：'));
    console.error(dim(`  jobdesk jd ${positional[0]} jd.txt`));
    console.error(dim('  只拿岗位标题做关键词匹配没有意义，我宁可不给你一个假数字。'));
    process.exit(1);
  }

  // 模板画像算出来的覆盖率是假的（占位符里列举的技术词会被当成「你会」）。
  // 与其给一个 0% 让人以为「我什么都不会」，不如直接说清楚缺什么。
  if (isTemplate(profile)) {
    console.error(red('画像还是模板占位符，算覆盖率没有意义。'));
    console.error(dim('  先把 data/profile.json 里的技能与项目填成你自己的，再跑这条命令。'));
    console.error(dim('  jobdesk profile      看现在是什么内容'));
    process.exit(1);
  }

  const result = matchJd(jd, profile);
  console.log(bold(`${lead.company} · ${lead.title}`));
  console.log(`${describeMatch(result)}\n`);

  if (result.required.length) {
    console.log(dim('JD 要求'));
    console.log(`  ${result.required.map((k) => (result.covered.includes(k) ? green(`✓${k}`) : red(`✗${k}`))).join('  ')}`);
  }
}

/* ------------------------------ 导出 / 跟进 ------------------------------ */

function cmdExport({ flags }) {
  const { apps } = loadState();
  const header = ['公司', '岗位', '城市', '状态', '投递日期', '轮次', '链接'];
  const lines = [header.join(',')];
  const escape = (value) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  for (const app of apps) {
    lines.push([app.company, app.title, app.city, LABEL[app.status], app.appliedAt.slice(0, 10), app.rounds || '', app.url].map(escape).join(','));
  }
  const body = `\uFEFF${lines.join('\n')}\n`;
  if (flags.out) {
    writeFileSync(String(flags.out), body, 'utf8');
    console.log(green(`已导出 ${apps.length} 条：${flags.out}`));
  } else {
    process.stdout.write(body);
  }
}

function cmdFollow({ positional }) {
  const app = loadState().apps.find((item) => item.id === positional[0] || item.id.startsWith(String(positional[0] ?? '#')));
  if (!app) {
    console.error(red('用法：jobdesk follow <id>'));
    process.exit(1);
  }
  const now = nowIso();
  const quiet = daysBetween(app.lastEventAt, now);
  console.log(bold(`${app.company} · ${app.title}`));
  console.log(dim(`最后活动：${app.lastEventAt.slice(0, 10)}（已 ${quiet} 天）\n`));
  console.log('—— 追问模板（改两句就能发）——\n');
  console.log(followUpScript(app, now));
}

/** 一眼看完今天：几件事、漏斗什么样、先干哪件。 */
function cmdDigest() {
  const { apps } = loadState();
  const now = nowIso();
  const view = todayView(apps, { now, silenceDays: Number(process.env.JOBDESK_SILENCE ?? 7) });
  const f = funnel(apps);
  const total = view.due.length + view.follow.length + view.silence.length;

  console.log(bold(`\n${now.slice(0, 10)}  ·  ${total ? `${total} 件事` : '没有待办'}\n`));

  const parts = [
    view.due.length ? yellow(`${view.due.length} 快到点`) : '',
    view.follow.length ? yellow(`${view.follow.length} 该跟进`) : '',
    view.silence.length ? `${view.silence.length} 沉默` : '',
  ].filter(Boolean);
  if (parts.length) console.log(`  ${parts.join(' · ')}`);

  console.log(dim(`  漏斗：总 ${f.total} · 已投 ${f.applied} · 进面 ${f.interviewed} · Offer ${f.offered}`));

  const first = view.due[0] ?? view.silence[0] ?? view.follow[0];
  if (first) {
    console.log(`\n  先做这件：${bold(first.company)} · ${first.title}`);
    console.log(dim(`  jobdesk follow ${first.id}`));
  } else if (f.applied === 0) {
    console.log(`\n  还没投过。jobdesk scan → jobdesk jobs → jobdesk apply <序号>`);
  } else {
    console.log(dim('\n  没有待办。要么去投新的，要么歇着。'));
  }
  console.log('');
}

/* ------------------------------ 定向简历 / 一键投递 ------------------------------ */

function safeName(text) {
  return String(text ?? '').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'untitled';
}

function cmdResume({ positional, flags }) {
  const lead = resolveLead(positional[0]);
  if (!lead) {
    console.error(red('用法：jobdesk resume <序号> [--jd 文件]'));
    process.exit(1);
  }
  const profile = loadProfileJson();
  if (!profile) {
    console.error(red('还没有画像：jobdesk profile init'));
    process.exit(1);
  }

  let jd=readJdMap(DATA_DIR)[lead.key]??''; // 优先读手工补充的正文。
  if (flags.jd) {
    if (!existsSync(String(flags.jd))) {
      console.error(red(`读不到文件：${flags.jd}`));
      process.exit(1);
    }
    jd = readFileSync(String(flags.jd), 'utf8');
    saveJd(DATA_DIR, lead.key, jd);
  }
  if (!jd) {
    console.error(red('这条岗位还没有 JD 正文。先跑：jobdesk jd <序号> <文件>'));
    process.exit(1);
  }

  if (!checkContact(profile).ok) {
    console.warn(yellow(`画像里缺：${checkContact(profile).missing.join('、')} —— 这份简历投出去没人能联系你。`));
    console.warn(dim('  补 data/profile.json 的 contact 段（邮箱/手机/学校/毕业年月）。'));
  }

  const resume = buildResume({ profile, lead, jd, maxBullets: Number(flags.max ?? 6) });
  const dir = flags.out ? String(flags.out) : join(DATA_DIR, 'resumes');
  mkdirSync(dir, { recursive: true });

  const base = `${new Date().toISOString().slice(0, 10)}-${safeName(lead.company)}-${safeName(lead.title)}`;
  const mdPath = join(dir, `${base}.md`);
  const htmlPath = join(dir, `${base}.html`);
  writeFileSync(mdPath, toMarkdown(resume), 'utf8');
  writeFileSync(htmlPath, toHtml(resume), 'utf8');

  const kept = resume.projects.reduce((sum, project) => sum + project.bullets.length, 0);
  console.log(bold(`${lead.company} · ${lead.title}`));
  console.log(`保留 ${kept} 条证据，折叠 ${resume.dropped.length} 条；技能按 JD 重排。\n`);
  console.log(green(`  ${mdPath}`));
  console.log(green(`  ${htmlPath}`));
  console.log(dim(`\n  HTML 用浏览器打开 → 打印 → 存成 PDF。折叠的内容没删，自己去核对。`));

  if (flags.check) {
    const report = checkAts(resume, { jd });
    console.log('');
    console.log(formatAts(report));
    if (report.score < 100) {
      console.log(dim('\n  一项没过不一定致命，但「缺联系方式」「占位符残留」这两项必须修。'));
    }
  } else {
    console.log(dim('\n  加 --check 看这份简历能不能被机器解析：jobdesk resume <序号> --check'));
  }
  if (resume.dropped.length) {
    console.log(dim('\n  被折叠：'));
    for (const item of resume.dropped.slice(0, 6)) console.log(dim(`    · ${item}`));
  }
}

function cmdApply({ positional, flags }) {
  const lead = resolveLead(positional[0]);
  if (!lead) {
    console.error(red('用法：jobdesk apply <序号> [--resume 路径]'));
    process.exit(1);
  }

  const {apps}=loadState(); // 与网页共享同一投递事件流。
  const {leads}=readLeads(DATA_DIR); // 旧记录回认需要检查岗位池身份是否唯一。
  const existing=matchLeadApplication(apps,lead,leads); // 已存在的网页或 CLI 投递应沿用原记录。
  if(existing?.appliedAt){
	console.log(green('已经记为已投：')+`${bold(lead.company)} · ${lead.title}`); // 重复操作不再追加投递记录。
	console.log(dim(`  沿用 id = ${existing.id}   投递日期 = ${existing.appliedAt.slice(0,10)}`)); // 告知用户实际保留的记录。
	return; // 保持已有投递、简历与备注完整。
  }
  if(existing&&!canTransition(existing.status,'applied')){
	console.error(red(`这条岗位当前状态为「${LABEL[existing.status]??existing.status}」，不能记为已投`)); // 遵守与网页相同的状态机。
	process.exit(1);
  }
  const appId=existing?.id??newId(); // 收藏记录和旧收件箱记录都沿用原 ID。
  const at=nowIso(); // 本次操作的关联事件使用同一时间。
  const records=existing?[]:[{at,type:'capture',appId,data:{company:lead.company,title:lead.title,city:lead.city,url:lead.url,channel:lead.channel,kind:lead.kind,sourceId:lead.sourceId,leadKey:lead.key}}]; // 新投递固定岗位键，后续入口可精确去重。
  records.push({at,type:'transition',appId,from:existing?.status??'inbox',to:'applied',...(existing&&!existing.leadKey?{data:{leadKey:lead.key}}:{})}); // 已有记录只做合法状态迁移。
  if (flags.resume) {
    records.push({at,type:'note',appId,data:{text:`简历：${flags.resume}`}}); // 备注仍归属本次投递。
  }
  if (flags.note) {
    records.push({at,type:'note',appId,data:{text:String(flags.note)}}); // 保留用户附加备注。
  }
  appendEvents(LOG_FILE,records); // 关联事件一次追加，避免只写入 capture 或 transition。

  console.log(green('已记为已投：') + `${bold(lead.company)} · ${lead.title}`);
  console.log(dim(`  id = ${appId}   投递日期 = 今天（由状态迁移产生）`));
  if (flags.resume) console.log(dim(`  简历：${flags.resume}`));
}

/* ------------------------------ 源健康 ------------------------------ */

function cmdHealth() {
  const rounds = readHealth(DATA_DIR);
  if (!rounds.length) {
    console.log(dim('还没有扫描记录。jobdesk scan 或 jobdesk daily'));
    return;
  }
  const summary = summarizeHealth(rounds);
  const entries = Object.values(summary).sort((a, b) => b.consecutiveFailures - a.consecutiveFailures);

  console.log(dim(`${rounds.length} 轮记录 · ${rounds[0].at.slice(0, 16).replace('T', ' ')} → ${rounds.at(-1).at.slice(0, 16).replace('T', ' ')}\n`));
  console.log(dim(`${pad('源', 22)}${pad('成功率', 9)}${pad('连续失败', 10)}${pad('平均', 8)}状态`));
  for (const entry of entries) {
    const health = describeHealth(entry);
    const color = health.level === 'bad' ? red : health.level === 'warn' ? yellow : green;
    console.log(
      `${pad(entry.label, 22)}${pad(`${Math.round(entry.okRate * 100)}%`, 9)}` +
        `${pad(String(entry.consecutiveFailures), 10)}${pad(`${entry.avgMs}ms`, 8)}${color(health.text)}`,
    );
  }

  const broken = entries.filter((entry) => entry.consecutiveFailures >= 3);
  if (broken.length) {
    console.log(red(`\n  ${broken.length} 个源已经连续失败 3 次以上：${broken.map((entry) => entry.label).join('、')}`));
    console.log(dim('  先单独跑：jobdesk scan --only <id>  看具体报错'));
  }
}

/* ------------------------------ 手动导入 ------------------------------ */

/**
 * 把从任何平台复制出来的数据灌进岗位池。
 *
 * 存在的理由：BOSS直聘 / 猎聘 / 前程无忧 / 牛客 都有登录态与风控，不登录抓不到
 * （实测证据在 docs/PLATFORMS.md）。但它们页面上你看得见岗位 ——
 * 与其假装能抓，不如给一条「你复制、我解析」的路。
 */
function cmdImport({ positional, flags }) {
  const file = positional[0];
  if (!file) {
    console.error(red('用法：jobdesk import <文件>   （支持 JSON / CSV / TSV，表头中英文都行）'));
    console.error(dim('  从 BOSS / 猎聘 / 前程无忧 / 牛客 页面复制出来的表格，存成 .tsv 就能直接导'));
    process.exit(1);
  }
  if (!existsSync(file)) {
    console.error(red(`读不到文件：${file}`));
    process.exit(1);
  }

  let parsed;
  try {
    parsed = parseImport(readFileSync(file, 'utf8'), { channel: String(flags.channel ?? '导入') });
  } catch (error) {
    console.error(red(String(error.message ?? error)));
    process.exit(1);
  }

  if (!parsed.leads.length) {
    console.error(red('没有解析出任何岗位。'));
    console.error(dim('  至少需要「公司」和「岗位」两列，或者 JSON 里带 company/title。'));
    process.exit(1);
  }

  const report = [{ id: 'import', label: '手动导入', ok: true, count: parsed.leads.length, cards: parsed.leads.length + parsed.skipped, stale: 0, ms: 0, error: null }];
  const result = commitScan(DATA_DIR, parsed.leads, { report });

  console.log(green(`已导入 ${parsed.leads.length} 条（${parsed.format}）`));
  if (parsed.skipped) console.log(dim(`  跳过 ${parsed.skipped} 行：缺公司名或岗位名`));
  console.log(dim(`  岗位池现在 ${result.total} 条，本次新增 ${result.added}`));
}

/* ------------------------------ 每日简报 ------------------------------ */

/**
 * 一键跑完「扫 + 出简报」，适合挂到系统计划任务里每天自动跑。
 *
 * 为什么写成文件而不是只打印：计划任务跑出来的终端输出没人看。
 * 落成 markdown，你每天打开一个文件就知道今天该干什么，而且能翻历史。
 *
 * @param {{ doScan: boolean }} opts
 */
async function cmdDaily({ flags }) {
  const now = new Date();
  let report = null;

  if (!flags['no-scan']) {
    const scanned = await scanAll({});
    commitScan(DATA_DIR, scanned.leads, { report: scanned.report });
    report = scanned.report;
  }

  const { apps } = loadState();
  const { leads } = readLeads(DATA_DIR);
  const { markdown, stats } = buildDigest({
    apps,
    leads,
    report,
    now,
    silenceDays: Number(process.env.JOBDESK_SILENCE ?? 7),
  });

  const dir = join(DATA_DIR, 'digests');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${stats.day}.md`);
  writeFileSync(file, markdown, 'utf8');

  const failed = report?.filter((item) => !item.ok) ?? [];
  const warned = report?.filter((item) => item.ok && item.warning) ?? [];

  console.log(bold(`\n${stats.day} 简报`));
  if (report) console.log(dim(`  抓取 ${report.length} 个源，新增 ${stats.newLeads} 条`));
  console.log(`  待办 ${stats.todo} 件（快到点 ${stats.due} · 该跟进 ${stats.follow} · 沉默 ${stats.silence}）`);
  if (failed.length) console.log(red(`  ${failed.length} 个源失败：${failed.map((item) => item.label).join('、')}`));
  if (warned.length) console.log(yellow(`  ${warned.length} 个源有警告`));
  console.log(green(`  ${file}`));
}

/* ------------------------------ 备份 / 恢复 ------------------------------ */

function cmdBackup() {
  const result = createBackup({ dataDir: DATA_DIR });
  const c = result.manifest.counts;
  console.log(green(`已备份 ${result.files} 个文件（${(result.bytes / 1024).toFixed(1)} KB）`));
  console.log(dim(`  ${result.dir}`));
  console.log(dim(`  含 ${c.events} 条事件 · 画像 ${c.profile} · 打分 ${c.scores}`));
}

function cmdBackups() {
  const list = listBackups(DATA_DIR);
  if (!list.length) {
    console.log(dim('还没有备份。jobdesk backup'));
    return;
  }
  console.log(dim(`${pad('时间', 22)}${pad('文件', 8)}${pad('事件', 8)}校验`));
  for (const item of list) {
    const problems = verifyBackup(item.dir);
    const mark = problems.length ? red(`坏（${problems.length}）`) : green('完好');
    console.log(
      `${pad(item.manifest?.createdAt?.slice(0, 19).replace('T', ' ') ?? item.name, 22)}` +
        `${pad(String(item.manifest?.files?.length ?? '?'), 8)}` +
        `${pad(String(item.manifest?.counts?.events ?? '?'), 8)}${mark}`,
    );
  }
}

function cmdRestore({ positional, flags }) {
  const dir = positional[0] ? resolve(String(positional[0])) : listBackups(DATA_DIR)[0]?.dir;
  if (!dir || !existsSync(dir)) {
    console.error(red('找不到这份备份。jobdesk backups 看看有哪些'));
    process.exit(1);
  }
  try {
    const result = restoreBackup({ backupDir: dir, dataDir: DATA_DIR, force: Boolean(flags.force) });
    console.log(green(`已恢复 ${result.restored} 个文件`));
    if (result.safety) console.log(dim(`覆盖前的状态已另存：${result.safety}`));
  } catch (error) {
    console.error(red(String(error.message ?? error)));
    process.exit(1);
  }
}

/**
 * 数据包：一个文件带走 / 带回来。
 *
 * 和 `backup` 的区别：backup 是「本地多留几份快照」（防手滑），
 * bundle 是「换电脑时搬家」—— 单个文件，带清单校验，默认不含 API key。
 */
function cmdBundle({ positional, flags }) {
  // --inspect 后面的路径可能被当成 flag 的值，两种写法都要认
  if (flags.inspect) {
    const path = typeof flags.inspect === 'string' ? flags.inspect : positional[0];
    return cmdInspectBundle({ positional: path ? [path] : [] });
  }
  // 默认文件名用本机日期（不是 UTC —— 东八区晚上会差一天）
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const target = positional[0] ? resolve(String(positional[0])) : join(process.cwd(), `jobdesk-bundle-${stamp}.zip`);
  try {
    const { buffer, manifest, skipped } = createBundle(DATA_DIR, { withKey: Boolean(flags['with-key']) });
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, buffer);
    console.log(green(`已打包 ${manifest.fileCount} 个文件（${(buffer.length / 1024).toFixed(0)} KB）`));
    console.log(dim(`  ${target}`));
    if (manifest.withKey) console.log(yellow('  注意：这个包里有明文 API key，别发给别人'));
    else if (skipped.length) console.log(dim(`  没打包：${skipped[0]}`));
    console.log(dim('  换电脑后：jobdesk unbundle <这个文件>'));
  } catch (error) {
    console.error(red(String(error.message ?? error)));
    process.exit(1);
  }
}

/** 导入数据包。先校验清单，再落盘；同名文件先备份成 .bak。 */
function cmdUnbundle({ positional, flags }) {
  const file = positional[0] ? resolve(String(positional[0])) : '';
  if (!file || !existsSync(file)) {
    console.error(red('用法：jobdesk unbundle <数据包.zip>'));
    process.exit(1);
  }
  try {
    const result = restoreBundle(readFileSync(file), DATA_DIR);
    console.log(green(`已导入 ${result.restored} 个文件`));
    console.log(dim(`  来自 ${result.manifest.exportedAt?.slice(0, 19).replace('T', ' ')}，${result.manifest.fileCount} 个条目`));
    if (result.backedUp.length) console.log(yellow(`  ${result.backedUp.length} 个已有文件被另存为 .bak`));
    if (!flags.force) console.log(dim('  提示：导入会覆盖同名文件。想先看看包里有什么，用 jobdesk bundle --inspect <文件>'));
  } catch (error) {
    console.error(red(String(error.message ?? error)));
    process.exit(1);
  }
}

/** 只看不导：这个包里有什么。 */
function cmdInspectBundle({ positional }) {
  const file = positional[0] ? resolve(String(positional[0])) : '';
  if (!file || !existsSync(file)) {
    console.error(red('用法：jobdesk bundle --inspect <数据包.zip>'));
    process.exit(1);
  }
  try {
    const { manifest } = inspectBundle(readFileSync(file));
    console.log(`导出时间 ${manifest.exportedAt?.slice(0, 19).replace('T', ' ')}`);
    console.log(`${manifest.fileCount} 个文件，原始 ${(manifest.totalBytes / 1024 / 1024).toFixed(1)} MB`);
    console.log(manifest.withKey ? yellow('含明文 API key') : dim('不含 API key'));
    for (const item of (manifest.files ?? []).slice(0, 12)) {
      console.log(dim(`  ${pad(String(item.bytes), 9)}${item.path}`));
    }
    if ((manifest.files ?? []).length > 12) console.log(dim(`  …还有 ${manifest.files.length - 12} 个`));
  } catch (error) {
    console.error(red(String(error.message ?? error)));
    process.exit(1);
  }
}

/** MCP：把同一套能力暴露给任何 MCP 客户端（Claude Code / Codex / Cursor / Cline …）。 */
async function cmdMcp() {
  const { runStdio } = await import('../mcp/server.mjs');
  await runStdio({ dataDir: DATA_DIR, logFile: LOG_FILE });
}

/* ------------------------------ 入口 ------------------------------ */

const COMMANDS = {
  init: cmdInit,
  add: cmdAdd,
  move: cmdMove,
  note: cmdNote,
  schedule: cmdSchedule,
  todo: cmdTodo,
  list: cmdList,
  today: cmdToday,
  plan: cmdPlan,
  report: cmdReport,
  check: cmdCheck,
  demo: cmdDemo,
  scan: cmdScan,
  jobs: cmdJobs,
  import: cmdImport,
  ai: cmdAi,
  score: cmdScore,
  profile: cmdProfile,
  jd: cmdJd,
  match: cmdMatch,
  resume: cmdResume,
  apply: cmdApply,
  export: cmdExport,
  follow: cmdFollow,
  digest: cmdDigest,
  health: cmdHealth,
  daily: cmdDaily,
  bundle: cmdBundle,
  unbundle: cmdUnbundle,
  backup: cmdBackup,
  backups: cmdBackups,
  restore: cmdRestore,
  mcp: cmdMcp,
  serve: cmdServe,
  open: cmdOpen,
  directions: cmdDirections,
};

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
	if(command==='--version'||command==='-v'){
		console.log(package_info.version); // 便携包验收可直接查询版本。
		return; // 版本命令不读写应用数据。
	}

  if (!command || command === '--help' || command === '-h') {
    console.log(`jobdesk —— 把投递当事件流管

  init                              初始化数据目录
  add --company X --title Y         记一条岗位（进收件箱）
      [--city] [--salary] [--url] [--channel] [--kind] [--start]
  move <id> <状态> [--note "…"]      迁移状态（applied 会自动记投递日期）
  note <id> <内容>                   记一条备注
  schedule <id> --at YYYY-MM-DD     给某条投递排一个截止/面试（会进「快到点」）
  todo [add|done|rm|list]          自己的待办与日程（与投递无关的也能记）
  list [--status applied]           列表
  today                             今天该干什么
  report [--by source|city|kind|channel]  漏斗 / 分组转化 + 不变量体检
  scan [--only greenhouse]          抓一轮岗位（10 个源：公司官网 + 平台 + 海外 ATS）
      [--all-locations]             海外 ATS 不限地点（默认只留中国 / 新加坡 / 不限地区远程）
  plan                              我现在该投什么（阶段 / 窗口 / 池子里能投多少）
  jobs [--new] [--now] [--q 词] [--kind intern] [--direction 后端] [--city 南京] [--limit N]
  directions                        方向分布（池子里都有什么）
      [--now]                     只留这个阶段真能投的（实习 vs 校招窗口）
      [--owner 国企]              按单位性质筛（国企 / 机关 / 民营…，来自国家大学生就业服务平台）
      [--cohort 2027|after|none]  按届别筛：27 届 / 27 届之后 / 没写届别
      [--mine]                    只看自己这届及以后
      [--gone]                   看已下线的岗位（挂了多久、什么时候消失）
  import <文件>                     导入从任何平台复制出来的数据（JSON / CSV / TSV）
  ai --preset deepseek --key sk-xx  配置模型（OpenAI 兼容）；加 --verify 立刻试一次
  score <序号> [--jd 文件]          让模型判断这条值不值得投
  profile [init]                    我的事实库（技能 / 项目 / 约束）
  jd <序号> <文件>                  存下这条岗位的 JD 正文
  match <序号>                      本地区配：覆盖几项、缺哪几项（不用模型）
  resume <序号> [--jd 文件]          按 JD 挑证据，生成一版定向简历（md + 可打印 html）
  apply <序号> [--resume 路径]       一键记为已投（投递日期自动产生）
  export [--out x.csv]              导出投递表
  follow <id>                       生成追问话术
  digest                            一眼看完今天：几件、漏斗、先干哪件
  health                            各源历史：成功率、连续失败、平均耗时
  daily [--no-scan]                 扫一轮 + 生成日报（data/digests/日期.md），适合挂计划任务
  backup                            整目录备份（带 sha256 校验）
  backups                           列出所有备份及完好性
  restore [目录] [--force]          恢复；默认拒绝覆盖已有数据
  mcp                               以 MCP stdio 服务运行（Claude Code / Codex / Cursor / Cline …）
  demo                              灌一批演示数据（全部虚构）
  open [--port 5178]              打开网页（没起服务就自动起；桌面快捷方式用这个）
  serve [--port 5178] [--open]     起服务不退出（--open 顺带开浏览器）

状态：${STATES.map((status) => LABEL[status]).join(' / ')}
数据目录：${DATA_DIR}（用 JOBDESK_DATA 覆盖）`);
    return;
  }

  const handler = COMMANDS[command];
  if (!handler) {
    console.error(red(`未知命令：${command}`));
    console.error(dim('jobdesk --help'));
    process.exit(1);
  }

  const { positional, flags } = parseArgs(argv.slice(1));
  await handler({ positional, flags });
}

main().catch((error) => {
  // 「预期内的失败」（端口被占、文件读不到）只打一行原因，不打栈 ——
  // 栈是给写代码的人看的，而这些错误是给用的人看的。
  const message = error?.expected ? String(error.message) : String(error?.stack ?? error);
  console.error(red(message));
  process.exit(1);
});

export { APPLIED_GATE };
