/**
 * core/digest.mjs —— 日报的生成逻辑。纯函数，零 IO。
 *
 * CLI 的 `daily` 和网页的「日报」页共用这一份 —— 两处各拼一遍 markdown，
 * 早晚会出现「终端和网页显示的数字不一样」这种最难查的问题。
 */

import { funnel, todayView } from './views.mjs';

/**
 * 生成日报 markdown。
 *
 * @param {{
 *   apps: Array<object>,
 *   leads: Array<object>,
 *   report?: Array<object> | null,
 *   now?: Date,
 *   silenceDays?: number,
 *   scanNote?: string,
 * }} input
 * @returns {{ markdown: string, stats: object }}
 */
export function buildDigest({ apps, leads, report = null, now = new Date(), silenceDays = 7, scanNote = null }) {
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const view = todayView(apps, { now: iso, silenceDays });
  const f = funnel(apps);

  const fresh = leads.filter((lead) => lead.isNew);
  const total = view.due.length + view.follow.length + view.silence.length;

  let head = scanNote ?? '（本次没有抓取）';
  if (report && report.length) {
    const failed = report.filter((item) => !item.ok);
    const warned = report.filter((item) => item.ok && item.warning);
    head = `抓取 ${report.length} 个源，${leads.length} 条，新增 ${fresh.length}`;
    if (failed.length) head += `；${failed.length} 个源失败：${failed.map((item) => item.label).join('、')}`;
    if (warned.length) head += `；${warned.length} 个源有警告`;
  }

  const lines = [`# ${day} 求职简报`, '', head, ''];

  lines.push('## 漏斗', '', `总 ${f.total} · 已投 ${f.applied} · 进面 ${f.interviewed} · Offer ${f.offered}`, '');
  lines.push('## 今天要做', '');
  if (!total) {
    lines.push('- 没有待办。要么去投新的，要么歇着。');
  } else {
    for (const app of view.due) {
      lines.push(`- [${app.daysLeft < 0 ? `已过 ${-app.daysLeft} 天` : `还剩 ${app.daysLeft} 天`}] ${app.company} · ${app.title}`);
    }
    for (const app of view.follow) lines.push(`- [跟进] ${app.company} · ${app.title}（${app.quiet} 天没动）`);
    for (const app of view.silence) lines.push(`- [沉默] ${app.company} · ${app.title}（${app.quiet} 天）`);
  }

  if (fresh.length) {
    lines.push('', `## 新岗位 ${fresh.length} 条`, '');
    for (const lead of fresh.slice(0, 20)) {
      const tail = lead.url ? ` — ${lead.url}` : '';
      lines.push(`- ${lead.company} · ${lead.title}${lead.city ? ` · ${lead.city}` : ''}${tail}`);
    }
    if (fresh.length > 20) lines.push(`- ……还有 ${fresh.length - 20} 条`);
  }

  if (report?.length) {
    lines.push('', '## 源状态', '');
    for (const item of report) {
      if (!item.ok) {
        lines.push(`- ✖ ${item.label}：${item.error ?? '失败'}`);
      } else {
        lines.push(`- ✔ ${item.label}：${item.count} 条${item.stale ? `（剔除陈旧 ${item.stale}）` : ''}${item.warning ? ` ⚠ ${item.warning}` : ''}`);
      }
    }
  }

  return {
    markdown: `${lines.join('\n')}\n`,
    stats: {
      day,
      todo: total,
      due: view.due.length,
      follow: view.follow.length,
      silence: view.silence.length,
      newLeads: fresh.length,
      funnel: f,
      sources: report ?? null,
    },
  };
}