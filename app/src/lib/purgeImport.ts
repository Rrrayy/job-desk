/**
 * lib/purgeImport.ts —— 批量清退 CSV 导入的假投递（v2.1）。
 *
 * 背景：用户曾把 feed 导出的 2,042 行 CSV 当普通备份导入，`csvImport.ts`
 * 把每行都建成了 Application（默认「想投」），看板「想投」列被假记录淹没。
 * 本模块提供「一键清退这批导入」的计算与执行，且**绝不误伤手动创建的真实投递**。
 *
 * 可靠性来源：CSV 导入给四类记录都打了 id 前缀（lib/csvImport.ts，改那边必须同步这里）：
 *   `app_import_` / `c_import_` / `iv_import_` / `note_import_`
 *
 * 三条守住的口径：
 * 1. 投递走**既有回收站通道**（打 `deletedAt`，30 天内可恢复），绝不裸 splice；
 * 2. 公司只删「名下没有任何非导入投递」的 —— 手动建的投递挂在导入公司名下时，
 *    那家公司一个不动（即便它 id 是 c_import_）；
 * 3. 备注 / 面试记录**不单独删**：可见性由父投递推导（架构：trash.ts），
 *    恢复投递即恢复记录，到期 sweep 一并真删 —— 单独打标记必然漂移。
 */

import type { Application, Company, DB, Interview, Note } from '../types';

/** 四类导入 id 前缀，逐一对应 `lib/csvImport.ts` 的建行处 */
export const IMPORT_APP_PREFIX = 'app_import_';
export const IMPORT_COMPANY_PREFIX = 'c_import_';
export const IMPORT_INTERVIEW_PREFIX = 'iv_import_';
export const IMPORT_NOTE_PREFIX = 'note_import_';

/** 各类待清退记录的数量（给确认层用，一眼看清这次会动多少东西） */
export interface ImportPurgeCounts {
  applications: number;
  companies: number;
  notes: number;
  interviews: number;
}

/** 一次清退的完整计划：谁会被清退（attachments 附着谁），counts 给确认层 */
export interface ImportPurgePlan {
  /** 待清退的投递（导入的、且尚未在回收站里的） */
  applications: Application[];
  /** 待移除的导入公司（名下没有任何非导入投递，含回收站里的真实投递） */
  companies: Company[];
  /**
   * 随投递一并进回收站的导入备注 —— **不物理删除**，仅计数给确认层：
   * 可见性由父投递推导，恢复投递即恢复；投递到期被 sweep 时一并真删。
   */
  notes: Note[];
  /** 同 notes：随投递隐藏的导入面试 / 笔试记录 */
  interviews: Interview[];
  counts: ImportPurgeCounts;
}

const isImportApp = (app: Application): boolean => app.id.startsWith(IMPORT_APP_PREFIX);

const isImportCompany = (company: Company): boolean => company.id.startsWith(IMPORT_COMPANY_PREFIX);

/**
 * 待清退的投递：id 带导入前缀、且还没进回收站。
 * 已在回收站里的导入投递不重复处理（重复打 deletedAt 没有意义）。
 */
function doomedApplications(db: DB): Application[] {
  return db.applications.filter((app) => isImportApp(app) && !app.deletedAt);
}

/**
 * 待移除的导入公司：id 带导入前缀、且**名下没有任何非导入投递**。
 *
 * 判定刻意**不排除回收站里的真实投递**：用户手动建的投递可能通过同名公司
 * 挂到导入公司上（addApplication 按公司名找既有公司），哪怕它已被删进回收站、
 * 随时可能被恢复 —— 只要存在，这家公司就不许动。
 */
function doomedCompanies(db: DB): Company[] {
  const companiesWithRealApps = new Set<string>();
  for (const app of db.applications) {
    if (!isImportApp(app)) companiesWithRealApps.add(app.companyId);
  }
  return db.companies.filter((company) => isImportCompany(company) && !companiesWithRealApps.has(company.id));
}

/**
 * 计算清退计划。**纯函数**：只读 db，不改任何字段 —— 拦截与统计都在这层，
 * 调用方（UI / App）不重复实现判定逻辑。
 *
 * 注意：组件拿到的是「已摘掉回收站」的视图库；回收站里的导入投递看不见也
 * 不需要再处理（它们已经在等待 sweep），但回收站里的**真实投递**仍参与公司
 * 保护判定 —— App 侧执行时用全库重算一次计划，那里才是权威口径。
 */
export function planImportPurge(db: DB): ImportPurgePlan {
  const applications = doomedApplications(db);
  const appIds = new Set(applications.map((app) => app.id));
  const notes = db.notes.filter(
    (note) => note.id.startsWith(IMPORT_NOTE_PREFIX) && appIds.has(note.applicationId),
  );
  const interviews = db.interviews.filter(
    (item) => item.id.startsWith(IMPORT_INTERVIEW_PREFIX) && appIds.has(item.applicationId),
  );
  const companies = doomedCompanies(db);
  return {
    applications,
    companies,
    notes,
    interviews,
    counts: {
      applications: applications.length,
      companies: companies.length,
      notes: notes.length,
      interviews: interviews.length,
    },
  };
}

/** 清退计划是否为空（没有可清退的东西） */
export function isPurgePlanEmpty(plan: ImportPurgePlan): boolean {
  return plan.applications.length === 0 && plan.companies.length === 0;
}

/**
 * 执行清退（对 mutate 的 draft 就地改写，模式与 `lib/sync/engine.ts::revertSync` 一致）。
 *
 * - 投递：打 `deletedAt` 进回收站 —— 与单条 `deleteApplication` 完全同一通道；
 * - 公司：按计划物理移除（公司没有 deletedAt 字段，schema 不许改；失配只影响
 *   「从回收站单独恢复某条导入投递」时的公司名显示 —— `companyLabel` 有兜底）；
 * - 备注 / 面试：一个不动（见文件头口径 3）。
 *
 * 计划只被用来取 id 集合：draft 是深拷贝，与计划里的对象引用无关，不会串库。
 */
export function applyImportPurge(draft: DB, plan: ImportPurgePlan, deletedAt: string): void {
  const appIds = new Set(plan.applications.map((app) => app.id));
  draft.applications = draft.applications.map((app) =>
    appIds.has(app.id) && !app.deletedAt ? { ...app, deletedAt } : app,
  );

  if (plan.companies.length > 0) {
    const companyIds = new Set(plan.companies.map((company) => company.id));
    draft.companies = draft.companies.filter((company) => !companyIds.has(company.id));
  }
}
