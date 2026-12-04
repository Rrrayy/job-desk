/**
 * core/model.mjs —— 领域模型与状态机。纯函数，零 IO，零 UI，零依赖。
 *
 * 整个项目只有一个真相：事件流（events.jsonl，只追加）。
 * 当前状态不存字段，是 fold 出来的 —— 这样「投递日期」不可能脱离「投了」独立存在。
 */

/** 状态的线性顺序（用于粗排序与漏斗）。 */
export const STATES = [
  'inbox',
  'shortlisted',
  'applied',
  'screening',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  'archived',
];

/** 中文标签。UI 直接拿来用，不在组件里散写。 */
export const LABEL = {
  inbox: '收件箱',
  shortlisted: '想投',
  applied: '已投',
  screening: '笔试/测评',
  interviewing: '面试中',
  offer: 'Offer',
  rejected: '已挂',
  withdrawn: '已放弃',
  archived: '归档',
};

/** 允许的迁移。表之外的一律拒绝 —— 状态机写在数据层，不写在按钮里。 */
export const EDGES = {
  inbox: ['shortlisted', 'applied', 'withdrawn'],
  shortlisted: ['applied', 'withdrawn', 'inbox'],
  applied: ['screening', 'interviewing', 'rejected', 'withdrawn'],
  screening: ['interviewing', 'rejected', 'withdrawn'],
  interviewing: ['offer', 'rejected', 'withdrawn'],
  offer: ['archived', 'withdrawn'],
  rejected: ['archived'],
  withdrawn: ['archived'],
  archived: [],
};

/** 有这几个状态，就说明「投过」—— appliedAt 只在这些状态上有值。 */
export const APPLIED_GATE = new Set([
  'applied',
  'screening',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  'archived',
]);

export function canTransition(from, to) {
  return (EDGES[from] ?? []).includes(to);
}

/** 下一步能去哪（UI 用它生成按钮，不用手写）。 */
export function nextStates(from) {
  return EDGES[from] ?? [];
}

/**
 * 把事件流折叠成当前视图。
 *
 * 容错原则：坏事件跳过，不整批丢弃；指向不存在投递的事件忽略（悬空不炸）。
 *
 * @param {Array<object>} events 按时间正序
 * @returns {Array<object>} 投递列表（按创建时间倒序）
 */
export function fold(events) {
  const apps = new Map();

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;

    if (ev.type === 'capture') {
      if (!ev.appId || !ev.data) continue;
      const company = String(ev.data.company ?? '').trim();
      const title = String(ev.data.title ?? '').trim();
      if (!company || !title) continue;
      if (apps.has(ev.appId)) continue; // 重复 capture 不覆盖已有历史

      apps.set(ev.appId, {
        id: ev.appId,
        company,
        title,
        city: String(ev.data.city ?? ''),
        salary: String(ev.data.salary ?? ''),
        url: String(ev.data.url ?? ''),
        channel: String(ev.data.channel ?? ''),
        // 来源 id（meituan / moka / greenhouse…）。没有它就回答不了「哪个源值得刷」。
        sourceId: String(ev.data.sourceId ?? ''),
        kind: String(ev.data.kind ?? ''),
        status: 'inbox',
        createdAt: ev.at,
        appliedAt: '',
        lastEventAt: ev.at,
        due: '',
        rounds: 0,
        notes: [],
      });
      continue;
    }

    const app = apps.get(ev.appId);
    if (!app) continue;

    app.lastEventAt = ev.at;

    if (ev.type === 'transition') {
      if (!canTransition(app.status, ev.to)) continue; // 非法迁移：忽略，不写坏状态
      app.status = ev.to;
      // 唯一产生 appliedAt 的地方：进 applied 的那一刻。
      if (ev.to === 'applied' && !app.appliedAt) app.appliedAt = ev.at;
      if (ev.to === 'interviewing') app.rounds += 1;
      continue;
    }

    if (ev.type === 'note') {
      const text = String(ev.data?.text ?? '').trim();
      if (text) app.notes.push({ at: ev.at, text });
      continue;
    }

    if (ev.type === 'schedule') {
      const at = String(ev.data?.at ?? '');
      if (/^\d{4}-\d{2}-\d{2}/.test(at)) app.due = at.slice(0, 10);
    }
  }

  return [...apps.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** 不变量自检：任何时刻都该成立，测试里逐条压。 */
export function checkInvariants(apps) {
  const problems = [];
  for (const app of apps) {
    if (app.appliedAt && !APPLIED_GATE.has(app.status)) {
      problems.push(`${app.company}/${app.title}: 状态 ${app.status} 不该有投递日期`);
    }
    if (app.status === 'applied' && !app.appliedAt) {
      problems.push(`${app.company}/${app.title}: 已投却没有投递日期`);
    }
    if (app.appliedAt && app.appliedAt > app.lastEventAt) {
      problems.push(`${app.company}/${app.title}: 投递日期晚于最后活动`);
    }
  }
  return problems;
}
