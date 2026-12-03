/**
 * 视图与「操作 API」的类型契约。
 * App.tsx 负责实现，视图组件只依赖这里的类型 —— 避免组件之间互相 import 造成循环依赖。
 */

import type {
  AppSettings,
  Application,
  CalendarEvent,
  Company,
  DB,
  ExperienceResult,
  Interview,
  InterviewExperience,
  InterviewFormat,
  InterviewKind,
  Mastery,
  NoteType,
  OfferScoreKey,
  PlatformId,
  Question,
  QuestionCategory,
  Resume,
  ResumeContent,
  ResumeVersion,
  Status,
  TemplateId,
} from '../types';
import type { OfferCandidate } from './offer/compare';
import type { DecisionView } from './offer/decision';
import type { CompanyExtraPatch } from './company/fields';
import type { ConfirmedCapture } from './capture/parse';

export type { CompanyExtraPatch };
import type { MergePlan, PlannedRow } from './sync/types';
import type { FileLinkCapability } from './fileLink/handle';
import type { PluginPermission, PluginRegistration } from '../plugins/types';
import type { ProbeResult } from '../ai/types';
import type { BulkAdoptInput, BulkAdoptResult } from '../ai/experienceBulk';
import type { AiRunInput, AiRunOutcome } from '../ai/types';
import type { SaveVersionResult } from '../resume/versions';
import type { ImportPurgePlan } from './purgeImport';

export type ViewKey = 'today' | 'jobs' | 'board' | 'list' | 'calendar' | 'insights' | 'resume';

export const VIEWS: Array<{ key: ViewKey; label: string; hint: string }> = [
  { key: 'today', label: '今日', hint: '1' },
  { key: 'board', label: '看板', hint: '2' },
  { key: 'list', label: '列表', hint: '3' },
  { key: 'calendar', label: '日历', hint: '4' },
  { key: 'insights', label: '复盘', hint: '5' },
  { key: 'resume', label: '简历', hint: '6' },
  // v2.1：「岗位」= 招聘信息流。放在最后是刻意的：1-6 是既有快捷键
  // （ARCHITECTURE-v1.0.0 §6.8 已文档化），新视图不抢占既有键位。
  { key: 'jobs', label: '岗位', hint: '7' },
];

/** 复盘内的二级 tab（PRD §E.1：不新增一级 tab） */
export type InsightsTab = 'data' | 'interview';

/** 二级 tab 与视图一起记忆（第二次按 5 不重置） */
export interface UIViewState {
  view: ViewKey;
  insightsTab: InsightsTab;
}

/** 新增日程（日历「记一件事」/ 课表导入共用） */
export interface NewCalendarEventInput {
  title: string;
  start: string;
  end: string;
  /** true = 每周固定（课），看 weekday；false = 某一天的事，看 date */
  weekly?: boolean;
  weekday?: number;
  date?: string;
  kind?: CalendarEvent['kind'];
}

/** 课表导入的一节课（courseImport.ts 的解析产物） */
export interface ParsedCourseInput {
  weekday: number;
  start: string;
  end: string;
  name: string;
}

/** 新增投递：只要求公司名 + 岗位名 */export interface NewApplicationInput {
  companyName: string;
  jobTitle: string;
  status?: Status;
  city?: string;
  channel?: Application['channel'];
  appliedAt?: string;
  resumeVersion?: string;
  salaryText?: string;
  daysPerWeek?: number;
  durationMonths?: number;
  jdUrl?: string;
  priority?: 1 | 2 | 3;
}

export interface NewInterviewInput {
  applicationId: string;
  /** v0.8 起允许 0（笔试记录，kind 固定 'written'） */
  round?: number;
  /** v0.8：面试类型；缺省 = 未标注 */
  kind?: InterviewKind;
  scheduledAt: string;
  format: InterviewFormat;
  durationMin?: number;
  locationOrLink?: string;
  interviewer?: string;
  result?: Interview['result'];
  notes?: string;
}

/** 拖拽落列后的 3 字段轻面板 */
export interface StatusChangeOpts {
  /** 发生时间（ISO），默认现在 */
  at?: string;
  /** 备注 */
  note?: string;
  /** 轮次（rejected 时写 rejectedAtRound） */
  round?: number;
  /**
   * v0.8 备注：面试段列的轮次/类型**不走**这里 —— DropPanel 直接调
   * `addInterview`（结构化写入），status 变更与面试记录保持两条独立 mutate，
   * 与「⌘Z 只回退状态、用户手写内容不丢」的既有撤销语义一致（共享知识 #7）。
   */
}

/** 快记的带入上下文（来自投递详情 / 今日待复盘卡片） */
export interface QuickNoteContext {
  applicationId?: string;
  companyName?: string;
  jobTitle?: string;
  round?: number;
  interviewDate?: string;
}

/**
 * 快记一条题：文字必填，掌握度 / 分类可选。
 * 不带这两个字段 = 旧行为（不会 + 未分类），所以老的 `addQuestions(id, ['题干'])` 调用照常成立。
 */
export interface NewQuestionInput {
  text: string;
  /** 默认 0（不会）—— 快记时多一个必填项就是多一个放弃的理由 */
  mastery?: Mastery;
  /** 默认 null（未分类） */
  category?: QuestionCategory | null;
}

/** addQuestions 的入参：裸字符串 = 全默认，对象 = 可指定掌握度 / 分类 */
export type QuestionDraft = string | NewQuestionInput;

/** 新增面经：companyName + interviewDate 必填，其余可空 */
export interface NewExperienceInput {
  applicationId?: string | null;
  companyName: string;
  jobTitle?: string;
  round?: number | null;
  interviewDate: string;
  result: ExperienceResult;
  overallNote?: string;
  source?: InterviewExperience['source'];
  originFile?: string;
}

/**
 * 快记一次落库（PRD §20.2）：**面经壳 + 全部待记题一起写**。
 *
 * 为什么合成一个入口而不是 addExperience + addQuestions 串着调：
 * 那样是两次 mutate、两个撤销点，而用户眼里「记了 3 题」是一次动作 ——
 * 按一次 ⌘Z 应该整批回退，而不是回退成「一场 0 题的空面经」。
 */
export interface QuickNoteInput {
  experience: NewExperienceInput;
  items: QuestionDraft[];
}

/** 快记落库结果：写了几条、跳过几条（重复/超长/空题干），以及落在哪场面经下 */
export type QuickNoteResult =
  | { ok: true; experienceId: string; written: number; skipped: number }
  | { ok: false; reason: string };

/**
 * R-AI-11 一次「全部采用」的入参与结果（实现与撤销配方在 ai/experienceBulk.ts）。
 * 与 addQuickNote 同构：一次调用 = 一次 mutate = 一个撤销点（⌘Z 整批回退）。
 *
 * v0.9.2：原先写成内联 `import('../ai/experienceBulk').X`，被
 * `@typescript-eslint/consistent-type-imports` 记为两条 warning。
 * 改为顶层 `import type` 后类型在编译期擦除，**零运行时依赖**，
 * 不会与 experienceBulk 形成环（它只反向依赖 types / lib/util）。
 */
export type { BulkAdoptInput, BulkAdoptResult };

/** ① → ② 的结果 */
export type SyncPlanOutcome =
  | { ok: true; plan: MergePlan; adapterId: PlatformId; adapterStale: boolean }
  | { ok: false; error: string };

/* ---------------- 简历与版本（v0.9 / T05） ---------------- */

/**
 * 简历页要用到的全部读写动作。
 *
 * 分层口径（改这里之前先对齐）：**结构操作入撤销栈，字段编辑不入**。
 * - 新建 / 复制 / 改名 / 切模板 / 存版本 / 改名版本 / 设主版本 / 删 / 恢复 / 以此版本为草稿
 *   → 每个都是**一个**撤销点（`⌘Z` 一次退一个操作）；
 * - 编辑器里逐字改内容 → 走 `updateResumeContent`（400 ms 防抖，A-07），刻意不入栈。
 *   否则「改了一行字」会占满 10 层撤销栈，用户想撤回「删了版本」时回头无路。
 */
export interface ResumeApi {
  /** 列表态的简历（软删的走 `trashed`） */
  list: Resume[];
  /** 回收站里的简历，删得最晚的在前 */
  trashed: Resume[];
  /** 正在编辑的简历 id（null = 列表态） */
  openedId: string | null;
  open: (id: string) => void;
  close: () => void;

  create: (input: { name: string; templateId: TemplateId }) => string;
  /** 复制简历（**不带版本历史**）；源不存在返回 null */
  duplicate: (id: string) => string | null;
  rename: (id: string, name: string) => void;
  setTemplate: (id: string, templateId: TemplateId) => void;
  softDelete: (id: string) => void;
  restore: (id: string) => void;
  /** 永久删除（连同其下全部版本），不可撤销 —— 调用方必须二次确认 */
  purge: (id: string) => void;

  versionsOf: (resumeId: string) => ResumeVersion[];
  trashedVersionsOf: (resumeId: string) => ResumeVersion[];
  /** 接近上限时的灰字（Q12：第 28 个起显示） */
  quotaHint: (resumeId: string) => string | null;
  /**
   * 把当前草稿冻结成版本。**调用方必须先 flush 草稿**（最后 400 ms 的输入不在库里）；
   * 满 30 个时返回 `{ ok:false }`，不是异常。
   */
  saveVersion: (resumeId: string, label: string) => SaveVersionResult;
  renameVersion: (versionId: string, label: string) => void;
  setPrimary: (versionId: string) => void;
  deleteVersion: (versionId: string) => void;
  restoreVersion: (versionId: string) => void;
  purgeVersion: (versionId: string) => void;
  /** 冻结版本 → 草稿（深拷贝，不回写版本）；会覆盖当前草稿，调用方要二次确认 */
  adoptAsDraft: (versionId: string) => void;
  /** 引用了这个版本的投递数（删除确认文案要报数字） */
  referencesOf: (versionId: string) => number;
  /** 主版本（settings.defaultResumeVersionId）；没设过是 null */
  primaryVersionId: string | null;
  /**
   * v0.9.1 / R-RES-10：「再留 7 天」。推迟 `deletedAt` 即延长到期时间。
   * 与投递侧的 `extendTrash` 并列而不合并 —— 两者改的是不同的表（架构 B-08 / §7-3）。
   */
  extendTrash: (resumeId: string) => void;
}

/* ---------------- 模块一：Offer 决策台（v1.0.0） ---------------- */

/**
 * 写 Offer 详情的一次补丁。
 * `null` / `undefined` = **清空该字段**（写库时删键，不写空串、不写 0 冒充「没填」）。
 */
export interface OfferPatch {
  /** `null` = 清空该字段（回到缺省「按月」），写库时删键而不是写脏枚举 */
  payMode?: 'monthly' | 'daily' | null;
  monthlySalary?: number | null;
  salaryMonths?: number | null;
  dailyRate?: number | null;
  signOnBonus?: number | null;
  equityText?: string | null;
  level?: string | null;
  commuteMin?: number | null;
  scores?: Partial<Record<OfferScoreKey, 1 | 2 | 3 | 4 | 5>> | null;
  notes?: string | null;
}

export interface SaveDecisionInput {
  applicationId: string;
  /** YYYY-MM-DD（用户可改，便于补记） */
  decidedAt: string;
  reasonTags: string[];
  note?: string;
  declinedIds?: string[];
}

export interface OfferApi {
  /** 可对比的投递（status ∈ {offer, onboarded}，已排除回收站） */
  candidates: OfferCandidate[];
  weights: Record<OfferScoreKey, number>;
  /** 拖动滑块结束即写 settings.offerWeights（不入撤销栈，D-04） */
  setWeights: (weights: Record<OfferScoreKey, number>) => void;
  /** 写 Offer 详情：一次 mutate = 一个撤销点；不动 lastActivityAt、不写 note */
  saveOffer: (appId: string, patch: OfferPatch) => void;
  /** 保存决策（覆盖式）。调用方必须已完成二次确认 */
  saveDecision: (input: SaveDecisionInput) => void;
  /** 决策视图（悬空时 companyLabel = '（投递已删除）'）；没决策 = null */
  decision: DecisionView | null;
  /**
   * 打开决策台。
   *
   * 入口有四处（今日卡 / 看板列头下方 / 详情抽屉 / 键盘），开合状态必须留在 App ——
   * 否则 `Esc` 与「一次只开一个浮层」的既有约定管不到它（D-03）。
   */
  open: () => void;
}

/* ---------------- 模块二：公司档案 ---------------- */

export interface CompanyApi {
  dossierId: string | null;
  openDossier: (companyId: string) => void;
  closeDossier: () => void;
  /** 五字段就地编辑（逐字写库，不入撤销栈） */
  saveExtras: (companyId: string, patch: CompanyExtraPatch) => void;
  /** COM-6：归一化后同名的既有公司（只提示，不拦、不合并） */
  sameName: (name: string, excludeId?: string) => Company[];
  /** COM-3：跳题库并按这批 companyName 精确筛选（集合来自 dossier.experienceNames） */
  openQuestionBank: (companyNames: string[]) => void;
}

/* ---------------- 模块三：一句话快记 ---------------- */

export interface CaptureApi {
  /** 已确认的草案 → 顺序执行写库步骤（D-13：N 步 = N 个撤销点） */
  commit: (draft: ConfirmedCapture) => void;
}

/* ---------------- 模块四：沉默待办 ---------------- */

export interface SilenceApi {
  /** 一次 mutate 写完 N 条 dropped，入栈一个 multiStatus 撤销（SIL-4） */
  batchDrop: (ids: string[]) => void;
  /** 一次 mutate 写完 N 条 mutedUntil（SIL-5，不入栈：静音可再点一次取消） */
  batchMute: (ids: string[], until: string) => void;
  /** 只对 confirmedIds 写 followup note（SIL-3：生成话术 ≠ 发了消息） */
  batchFollowup: (ids: string[], confirmedIds: string[]) => number;
}

export interface AppApi {
  db: DB;
  now: Date;
  view: ViewKey;
  selectedId: string | null;
  highlightedId: string | null;

  setView: (view: ViewKey) => void;
  openDetail: (id: string) => void;
  closeDetail: () => void;
  /** 跳到看板并高亮某条投递 */
  focusApp: (id: string) => void;
  openNew: (initialStatus?: Status) => void;
  openSettings: () => void;
  toast: (text: string) => void;

  addApplication: (input: NewApplicationInput) => string;
  updateApplication: (id: string, patch: Partial<Application>) => void;
  /**
   * v0.9 / T06：绑定 / 改绑 / 解绑（`versionId = null`）。
   * 内部走 `bindResumeVersion` 纯函数：写 `resumeBindLog`（≤20 条）、
   * 刻意**不**碰 `lastActivityAt` 与 notes/时间线（F9）。
   * 返回 false = 目标不存在或没变化，调用方无需提示。
   */
  bindResumeVersion: (appId: string, versionId: string | null) => boolean;
  /**
   * v0.9.1 / R-AI-10：删一份诊断报告。
   *
   * **不入撤销栈**（架构 Q4）：报告是 AI 的只读产出、可再生缓存，不是用户写的资产。
   * 但调用方必须二次确认并明确「不可撤销」—— 铁律 6 禁的是静默，不是删除。
   * 这条通道存在的意义正是「把扔东西的动作从代码手里交回用户手里」（B-10）。
   */
  deleteReport: (reportId: string) => void;
  changeStatus: (id: string, status: Status, opts?: StatusChangeOpts) => void;
  deleteApplication: (id: string) => void;
  /** v0.5 回收站：从回收站恢复（面试与沟通记录原样回来） */
  restoreApplication: (id: string) => void;
  /** v0.5 回收站：永久删除一条，不可撤销 */
  purgeApplication: (id: string) => void;
  /** v0.5 回收站：清空 */
  emptyTrash: () => void;
  /** v0.5 回收站：把到期时间再推 7 天 */
  extendTrash: (id: string) => void;
  /**
   * v2.1：批量清退 CSV 导入的假投递（看板头部入口）。
   *
   * 判定与统计在 `lib/purgeImport.ts::planImportPurge`（纯函数层），
   * 这里负责把执行收敛成**一次 mutate + 一个撤销点**：
   * 投递打 deletedAt 进回收站（与单条删除同通道），导入公司按计划移除。
   * 返回执行用的计划（来自**全库**重算，含回收站里的真实投递保护判定）；
   * 没有可清退的东西时返回 null，调用方据此提示「没有可清退的导入记录」。
   */
  purgeImported: () => ImportPurgePlan | null;

  addNote: (applicationId: string, type: NoteType, content: string, at?: string) => void;
  deleteNote: (noteId: string) => void;

  addInterview: (input: NewInterviewInput) => void;
  updateInterview: (id: string, patch: Partial<Interview>) => void;
  deleteInterview: (id: string) => void;

  updateCompany: (id: string, patch: Partial<Company>) => void;
  updateSettings: (patch: Partial<AppSettings>) => void;

  /* ---------------- v1.0.0 四个模块的写库 + 派生入口 ---------------- */
  offer: OfferApi;
  company: CompanyApi;
  capture: CaptureApi;
  silence: SilenceApi;
  /** 列表页二级 tab：'jobs' = 职位消息（默认，岗位情报），'all' = 全部投递，'silence' = 沉默待办 */
  listTab: 'jobs' | 'all' | 'silence';
  setListTab: (tab: 'jobs' | 'all' | 'silence') => void;
  /** COM-3：题库的公司筛选集合；null = 用下拉单选（既有行为） */
  interviewCompanyFilter: string[] | null;
  setInterviewCompanyFilter: (names: string[] | null) => void;

  /* ---------------- 简历草稿（v0.9 · T02 写入通道） ---------------- */
  /**
   * 落库一份草稿内容（**只写 `Resume.content` + `updatedAt`，不入撤销栈**）。
   *
   * 为什么单独开一个入口而不是让组件直接 `mutate`：
   * 1. 编辑期的写盘必须收敛到一个地方 —— 调用方是 `useResumeDraft` 的 400 ms 防抖
   *    通道（A-07），逐字调 `mutate` 会在 500 条投递时卡出可见掉帧；
   * 2. 撤销栈的语义是「操作级」（`⌘Z` 回退一次操作，不是回退一次打字），
   *    所以这里**刻意不 pushUndo**：编辑期不入栈，只有「存为新版本」这类结构操作入栈（T05）。
   *
   * 传进来的 `content` 会被深拷贝后写库：草稿对象仍归 React 状态所有，
   * 库里的那份不能被组件后续的 setState 连带改掉。
   */
  updateResumeContent: (id: string, content: ResumeContent) => void;

  /* ---------------- 简历页（v0.9 · T05） ---------------- */
  resume: ResumeApi;

  loadSampleData: () => void;
  clearAllData: () => void;

  /* ---------------- 日历日程（v0.4） ---------------- */
  /** 手动记一件事 */
  addCalendarEvent: (input: NewCalendarEventInput) => void;
  deleteCalendarEvent: (id: string) => void;
  /** 导入课表：替换全部「每周固定的课」，保留手动记的事。返回导入节数 */
  importCourseEvents: (courses: ParsedCourseInput[]) => number;
  /** 完整备份（JSON，可无损往返 —— 这是唯一能「搬回本应用」的格式） */
  exportData: () => void;
  /** 投递表 CSV（单向导出，给 Excel / Numbers 看） */
  exportCsv: () => void;
  /** 面试日历 ICS（单向导出，导进系统日历） */
  exportIcs: () => void;
  importData: (file: File) => void;
  /**
   * 便携包（v0.5 / D5）：应用本体 + 当前数据打成一个 zip。
   * 与 `exportData` 的区别：那个只有数据，别人拿到还得先找到 index.html。
   */
  exportPortable: () => Promise<void>;
  /**
   * 存储用量与配额（v0.5）。localStorage 后端拿不到真实配额，
   * 只有 IndexedDB 后端才有值；返回 null 时 UI 不展示。
   */
  checkStorage: () => Promise<{ usage: number; quota: number; ratio: number } | null>;
  /** 当前存储后端名（localStorage / IndexedDB），用于设置页如实告知 */
  storageBackend: () => string;

  /* ---------------- 文件联动（v0.6 / D8） ---------------- */
  fileLink: {
    /** 能力探测结果；`full` 之外的一切都走手动导入导出 */
    capability: FileLinkCapability;
    /** 已连接的文件名（null = 没连） */
    fileName: string | null;
    /** 只读原因（null = 可写） */
    readOnlyMessage: string | null;
    /** 有没有一条中断的写入等着重放 */
    hasPending: boolean;
    busy: boolean;
    connect: () => Promise<void>;
    disconnect: () => void;
    retryPermission: () => Promise<void>;
    replayPending: () => Promise<void>;
    /** 只读三出口之一：下载当前库原文（不碰联动文件） */
    downloadRaw: () => void;
    /** 只读三出口之三：另存为新文件（并切换联动目标） */
    saveAs: () => Promise<void>;
    /** 开启 / 关闭导出加密；返回错误文案或 null */
    toggleEncryption: (enabled: boolean, password: string) => Promise<string | null>;
  };

  /* ---------------- 复盘二级 tab（v2） ---------------- */
  insightsTab: InsightsTab;
  setInsightsTab: (tab: InsightsTab) => void;

  /* ---------------- 同步（全部是动作，不是视图） ---------------- */
  syncOpen: boolean;
  openSync: () => void;
  closeSync: () => void;
  /** 最近一次解析出的计划（null = 还没解析） */
  syncPlan: MergePlan | null;
  /** 计划对应的平台与「适配器可能已失效」标记 */
  syncAdapterId: PlatformId | null;
  syncAdapterStale: boolean;
  /** ① → ②：对原始文本跑适配器 + 合并计划。返回计划供面板渲染 */
  planSync: (input: { text: string; platform?: PlatformId; capturedAt: string }) => SyncPlanOutcome;
  /** ④ 确认合并。rows 是用户最终勾选的行 */
  commitSync: (rows: PlannedRow[]) => void;
  /** 暂存区逐条处理。status 为 null = 忽略（丢弃） */
  resolveStaged: (stagedId: string, status: Status | null) => void;
  clearStaging: () => void;
  ackSyncRisk: () => void;

  /* ---------------- 面经 ---------------- */
  addExperience: (input: NewExperienceInput) => string;
  updateExperience: (id: string, patch: Partial<InterviewExperience>) => void;
  deleteExperience: (id: string) => void;
  /** 批量加题（快记用），返回实际写入条数。裸字符串 = 不会 + 未分类（v0.8 行为不变） */
  addQuestions: (experienceId: string, items: QuestionDraft[]) => number;
  /**
   * 快记一次落库：**一次 mutate** 写完面经壳 + 全部待记题 → **一个撤销点**（⌘Z 整批回退）。
   * 见 QuickNoteInput 注释 —— 拆成两个调用会退化成「回退成空面经」。
   */
  addQuickNote: (input: QuickNoteInput) => QuickNoteResult;
  /**
   * R-AI-11 整段录入「全部采用」：单次 mutate 写 1 面经（补录路径复用已有壳）
   * + N 题 + overallNote 前缀段，复合撤销单元走 AiUndo（createdExperiences + targets）。
   */
  adoptBulk: (input: BulkAdoptInput) => BulkAdoptResult;
  /** 静默改字段：不进撤销栈。输入框逐字写库用这个（ExperienceEditor 的实时编辑） */
  updateQuestion: (id: string, patch: Partial<Question>) => void;
  /**
   * 表单式编辑：一次 mutate + 一条撤销栈（题库行内编辑「保存」用）。
   * 与 updateQuestion 分开，是因为后者被实时输入框高频调用，进撤销栈会把栈冲爆。
   */
  editQuestion: (id: string, patch: Partial<Question>) => void;
  deleteQuestion: (id: string) => void;
  /** 复习一次：reviewCount+1、lastReviewedAt、nextReviewAt 按新 mastery 重算 */
  reviewQuestion: (id: string, mastery: Mastery) => void;
  /** 快记浮层 */
  quickNote: QuickNoteContext | null;
  openQuickNote: (ctx?: QuickNoteContext) => void;
  closeQuickNote: () => void;
  exportExperienceMarkdown: (experiences: InterviewExperience[], opts: { desensitize: boolean }) => void;
  /** 社区题库导入（P1）：拖入/粘贴已下载的 .json */
  importCommunityFile: (file: File) => void;

  /*
   * v0.2 实现补充（架构 §2.7 未列，但 T05-6 要求详情抽屉里能直接「看已有 N 题」）：
   * 面经编辑器是一个跨视图浮层，状态必须在中枢，不能塞进某个视图组件里。
   */
  experienceEditorId: string | null;
  openExperience: (id: string) => void;
  closeExperience: () => void;

  /* ---------------- AI（v0.8 / T03；场景 UI 由 T05 消费） ---------------- */
  ai: {
    /** 就绪判定（baseURL + model 已配置）；false 时入口置灰 + 内联原因，不弹错误轰炸 */
    ready: boolean;
    readyReason: string | null;
    /** 接受勾选的建议：单次 mutate 写目标表 + 一个撤销点（⌘Z 整体回退） */
    acceptSuggestions: (ids: string[]) => void;
    /** 忽略勾选的建议（rejected，留 7 天后启动 sweep 清理） */
    rejectSuggestions: (ids: string[]) => void;
    /** 一键清空请求日志（日志本就不含原文，清空只为省空间） */
    clearRequestLog: () => void;
    /**
     * 跑一次内置场景（D14/D15/D17 + v0.9 四场景）：**只能在 D13 预览确认之后调用**。
     * 内部走 gateway（唯一 fetch 点）+ RequestLog + 建议/报告入库；失败只回原因字符串。
     */
    runScenario: (input: AiRunInput) => Promise<AiRunOutcome>;
    /** v0.9 / T07：打开「投递分析」面板（d20-analysis，targetId = 投递 id） */
    analyzeApplication: (appId: string) => void;
    /**
     * v0.10 / L1-2：连通性自检。**只由用户点击「测试连接」触发**（不参与启动流程）。
     * 结果同时写回 settings.ai.lastCheck 供下次打开设置页回显。
     */
    probe: () => Promise<ProbeResult>;
  };

  /** v0.9 / T07：简历编辑器注册它的草稿 flush（AI 写回 / 打印 / 存版本前都要先落库） */
  registerResumeFlush: (fn: (() => void) | null) => void;

  /** v0.8：插件宿主分组（T04）。协议在 plugins/broker，存储在 plugins/storage */
  plugins: {
    /** 注册表（持久化在 pluginStorage 的 host 命名空间） */
    list: () => PluginRegistration[];
    setEnabled: (pluginId: string, enabled: boolean) => void;
    uninstall: (pluginId: string) => void;
    /** 逐项授权（granted 是清单声明的子集） */
    setPermission: (pluginId: string, permission: PluginPermission, granted: boolean) => void;
    /** 一键清空请求日志（同 ai.clearRequestLog） */
    clearLogs: () => void;
    /** 加载插件包（单 html，内联 manifest）；返回错误文案或 null */
    loadPackageFile: (file: File) => Promise<string | null>;
    /** 沙箱 iframe 挂载后注册 contentWindow（broker 来源校验用） */
    registerWindow: (pluginId: string, win: Window | null) => void;
  };
}
