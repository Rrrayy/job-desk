/**
 * core/views.mjs —— 所有「统计」都是事件流的派生视图。纯函数，零 IO。
 *
 * 这里不保存任何计数。今天待办、沉默、漏斗，全部每次现算 ——
 * 算得比存得便宜，而且永远不会与真相不一致。
 */

import { PROCESS_STAGES, STATES } from './model.mjs';

const DAY = 86400000;

export function daysBetween(fromIso, nowIso) {
  const a = Date.parse(fromIso);
  const b = Date.parse(nowIso);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / DAY);
}

export function isoDay(iso) {
  return String(iso ?? '').slice(0, 10);
}

/**
 * 追问话术。纯函数：同样的投递 + 同样的日期，永远生成同样的话。
 *
 * 为什么放在 core 而不是 CLI 里拼字符串：网页也要用（点「话术」展开），
 * 两处各拼一遍，早晚会不一致。
 *
 * @param {object} app
 * @param {string} nowIso
 * @returns {string}
 */
export function followUpScript(app, nowIso) {
  const quiet = daysBetween(app.lastEventAt, nowIso);
  const applied = app.appliedAt ? app.appliedAt.slice(0, 10) : '';
  // 「投递贵司的岗位」比「投递『后端』」更像人话 —— 收件人知道自己在哪家公司
  const what = app.company ? `贵司「${app.title}」` : `「${app.title}」`;
  const lines = [];
  lines.push(applied ? `您好，我是 ${applied} 投递${what}的候选人。` : `您好，我是应聘${what}的候选人。`);
  if (app.rounds > 0) {
    lines.push(`目前已记录 ${app.rounds} 个面试环节，想确认一下后续安排。`);
  } else if (quiet >= 14) {
    lines.push('距离投递已经两周多，想确认一下简历是否有机会进入下一轮。');
  } else {
    lines.push('想确认一下简历是否有机会进入下一轮。');
  }
  lines.push('如果目前名额已满，也麻烦您告知一声，我就不再打扰了。');
  lines.push('如果方便，我可以补充一份针对这个岗位的项目说明。感谢！');
  return lines.join('\n');
}

/**
 * 今天要干什么。三类，按紧迫度排：
 * 1. 快到期的（due 在 N 天内）
 * 2. 面试中的（默认 2 天内该跟进）
 * 3. 沉默的（投出去 >= N 天没动静）
 *
 * 每条都自带 `script`（话术草稿），网页和 CLI 直接拿去用，不各拼一遍。
 *
 * @param {Array<object>} apps
 * @param {{ now: string, silenceDays?: number, dueWithin?: number }} opts
 */
export function todayView(apps, { now, silenceDays = 7, dueWithin = 3 }) {
  const due = [];
  const follow = [];
  const silence = [];

  for (const app of apps) {
    if (app.status === 'archived' || app.status === 'rejected' || app.status === 'withdrawn') continue;

    // 排期（笔试/面试时间）与「该跟进 / 沉默」的关系：
    // · 未来还有排期 → 它是当前的行动项，不再重复催（原来的 continue 是对的）
    // · 排期已经过期 → 不能继续挡住提醒，否则这条投递永远不会被催
    //   （审计发现的缺陷：过期 due 让人永远停在「快到点」里）
    if (app.due) {
      const left = daysBetween(isoDay(now), app.due);
      if (left >= 0) {
        if (left <= dueWithin) due.push({ ...app, daysLeft: left });
        continue;
      }
    }

    if ((PROCESS_STAGES.includes(app.status) && app.status !== 'screening') || app.status === 'offer') {
      follow.push({ ...app, quiet: daysBetween(app.lastEventAt, now), script: followUpScript(app, now) });
      continue;
    }

    if (app.status === 'applied' || app.status === 'screening') {
      const quiet = daysBetween(app.appliedAt || app.lastEventAt, now);
      if (quiet >= silenceDays) silence.push({ ...app, quiet, script: followUpScript(app, now) });
    }
  }

  due.sort((a, b) => a.daysLeft - b.daysLeft);
  follow.sort((a, b) => b.quiet - a.quiet);
  silence.sort((a, b) => b.quiet - a.quiet);

  return { due, follow, silence };
}

/** 漏斗：每个状态的当前数量 + 投递 → 面试的转化。 */
export function funnel(apps) {
  const counts = {};
  for (const state of STATES) counts[state] = 0;
  for (const app of apps) counts[app.status] = (counts[app.status] ?? 0) + 1;

  const applied = apps.filter((a) => a.appliedAt).length;
  const interviewed = apps.filter((a) => a.rounds > 0 || a.status === 'offer').length;
  const offered = apps.filter((a) => a.status === 'offer').length;

  return {
    counts,
    total: apps.length,
    applied,
    interviewed,
    offered,
    interviewRate: applied ? interviewed / applied : 0,
  };
}

/** 沉默总览：已投出去但 N 天没动静的。 */
export function silenceList(apps, { now, silenceDays = 7 }) {
  return apps
    .filter((a) => a.status === 'applied' || a.status === 'screening')
    .map((a) => ({ ...a, quiet: daysBetween(a.appliedAt || a.lastEventAt, now) }))
    .filter((a) => a.quiet >= silenceDays)
    .sort((a, b) => b.quiet - a.quiet);
}

/** 一次算齐，给 CLI 和 HTTP 共用，保证两边数字一致。 */
export function snapshot(events, apps, { now, silenceDays = 7 }) {
  return {
    now,
    apps,
    today: todayView(apps, { now, silenceDays }),
    funnel: funnel(apps),
    silence: silenceList(apps, { now, silenceDays }),
    events: events.length,
  };
}
