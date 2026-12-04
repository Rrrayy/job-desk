/**
 * sources/registry.mjs —— 源注册表。
 *
 * 加一个源 = 写一个模块（导出 id / label / fetchAll）+ 在这里加一行。
 * 加一家公司 = 改 tenants.json，不改代码。
 */

import * as meituan from './meituan.mjs';
import * as beisen from './beisen.mjs';
import * as moka from './moka.mjs';
import * as kuaishou from './kuaishou.mjs';
import * as xiaohongshu from './xiaohongshu.mjs';
import * as bilibili from './bilibili.mjs';
import * as shixiseng from './shixiseng.mjs';
import * as zhaopin from './zhaopin.mjs';
import * as greenhouse from './ats/greenhouse.mjs';
import * as ashby from './ats/ashby.mjs';
import * as ncss from './ncss.mjs';

export const SOURCES = [meituan, beisen, moka, kuaishou, xiaohongshu, bilibili, shixiseng, zhaopin, ncss, greenhouse, ashby];

export function sourceById(id) {
  return SOURCES.find((source) => source.id === id) ?? null;
}

/**
 * 跑一批源。单个源失败不影响其它源 —— 一个站改版不该让整个汇总变空。
 *
 * @param {{ only?: string[], fetchImpl?: Function, now?: Date }} opts
 * @returns {Promise<{ leads: Array<object>, report: Array<object> }>}
 */
export async function scanAll({ only, fetchImpl, now = new Date(), allLocations = false } = {}) {
  const targets = only?.length ? SOURCES.filter((source) => only.includes(source.id)) : SOURCES;
  if (only?.length && targets.length === 0) {
    throw new Error(`--only 没有匹配的数据源：${only.join(', ')}。可用：${SOURCES.map((source) => source.id).join(', ')}`);
  }
  const leads = [];
  const report = [];

  for (const source of targets) {
    const started = Date.now();
    try {
      const result = await source.fetchAll({ fetchImpl, now, allLocations });
      leads.push(...result.leads);
      report.push({
        id: source.id,
        label: source.label,
        ok: true,
        count: result.leads.length,
        cards: result.cards ?? null,
        stale: result.stale ?? 0,
        // 源自己报的「不致命但要看一眼」的问题（比如字形表缺码位）。
        // 不抛错是因为它不该让整轮扫描失败，但也不该被吞掉。
        warning: result.warning ?? null,
        // 部分子租户/公司失败：这一轮数据不完整。commitScan 会把它和旧数据合并，
        // 而不是整体替换 —— 否则失败的子租户岗位会静默消失。
        partial: result.partial === true,
        ms: Date.now() - started,
        error: null,
      });
    } catch (error) {
      report.push({
        id: source.id,
        label: source.label,
        ok: false,
        count: 0,
        cards: 0,
        stale: 0,
        warning: null,
        ms: Date.now() - started,
        error: String(error?.message ?? error).slice(0, 200),
      });
    }
  }

  return { leads, report };
}
