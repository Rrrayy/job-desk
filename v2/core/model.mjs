/**
 * core/model.mjs —— 领域模型与状态机。纯函数，零 IO，零 UI，零依赖。
 *
 * 整个项目只有一个真相：事件流（events.jsonl，只追加）。
 * 当前状态不存字段，是 fold 出来的 —— 这样「投递日期」不可能脱离「投了」独立存在。
 */

/** 状态的线性顺序（用于粗排序与漏斗）。 */
import { parseCalendarDate } from './date.mjs';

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

/** 查找岗位池中已经关联的投递，旧记录只在身份唯一时回认。 */
export function matchLeadApplication(apps,lead,leads){
	const exact=apps.find((app)=>app.leadKey===lead.key); // 有岗位键的记录直接精确关联。
	if(exact) return exact; // 新记录无需推断旧字段。
	const same_job=(item)=>['company','title','city'].every((field)=>String(item[field]??'').trim().toLowerCase()===String(lead[field]??'').trim().toLowerCase()); // 旧记录至少公司、岗位和城市都相同。
	const same_legacy_job=(item)=>same_job(item)&&String(item.url??'').trim()===String(lead.url??'').trim(); // 有链接时也要求链接一致。
	if(leads.filter(same_legacy_job).length!==1) return null; // 岗位池里有重名项时不猜测。
	const candidates=apps.filter((app)=>!app.leadKey&&same_legacy_job(app)&&(app.appliedAt||['inbox','shortlisted'].includes(app.status))); // 只复用仍可继续或已经投递的旧记录。
	return candidates.length===1?candidates[0]:null; // 多条历史记录保持独立。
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
/**
 * 把事件流折叠成投递列表。
 *
 * 兼容性约定（升级时别破坏这些）：
 * - **未知事件类型忽略，不报错**：老版本写的事件新代码认不出时不至于崩，
 *   但那条事件的效果也会丢失 —— 所以新增类型可以，改名/删除不行。
 * - **未知字段忽略**：给事件加字段是安全的。
 * - **capture 缺 company/title 会被跳过**：这是唯一「静默丢数据」的地方，
 *   所以用 foldDetailed() 能拿到被跳过的条数，check 会提示。
 */
export function fold(events) {
  return foldDetailed(events).apps;
}

/**
 * 同 fold，但把「被跳过的 capture」也报出来。
 *
 * 为什么需要：如果哪天字段改名（company → employer），老事件会一条条被静默跳过，
 * 表现是「投递全没了」却没有任何报错。有这份诊断，至少能看见「N 条 capture 没解析出来」。
 */
export function foldDetailed(events) {
  const apps = new Map();
  const skipped = [];

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;

    if (ev.type === 'capture') {
      if (!ev.appId || !ev.data) {
        skipped.push({ at: ev.at ?? '', type: 'capture', reason: ev.appId ? '缺少 data' : '缺少 appId' });
        continue;
      }
      const company = String(ev.data.company ?? '').trim();
      const title = String(ev.data.title ?? '').trim();
      if (!company || !title) {
        skipped.push({ at: ev.at ?? '', type: 'capture', reason: '缺少公司或岗位名' });
        continue;
      }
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
		...(ev.data.leadKey?{leadKey:String(ev.data.leadKey)}:{}), // 按岗位唯一键区分同名岗位。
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

		if(ev.type==='resumeSnapshot'&&ev.data?.id){
			app.resumeSnapshots??=[]; // 旧投递在没有快照时保持原结构。
			app.resumeSnapshots.push({id:ev.data.id,title:ev.data.title,at:ev.at,...(ev.data.resumeId?{resumeId:ev.data.resumeId,revision:ev.data.revision}:{})}); // 保留对应的草稿版本供核对。
			continue; // 具体文档由单独接口按需读取。
		}

    app.lastEventAt = ev.at;

    if (ev.type === 'transition') {
      if (!canTransition(app.status, ev.to)) continue; // 非法迁移：忽略，不写坏状态
      app.status = ev.to;
	  if(!app.leadKey&&ev.data?.leadKey) app.leadKey=String(ev.data.leadKey); // 旧收藏转投递时沿用原记录并补齐岗位键。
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
      const at=parseCalendarDate(String(ev.data?.at ?? '').slice(0,10)); // 兼容旧日程的时间后缀并校验日历日期。
      if(at) app.due=at; // 非法日期不会污染看板和日历。
    }
  }

  return { apps: [...apps.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)), skipped };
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
