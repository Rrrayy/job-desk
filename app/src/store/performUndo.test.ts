/**
 * `performUndo` 的**执行级**测试：12 个 kind 各走一遍真实调用路径。
 *
 * ## 为什么必须走真实路径
 *
 * 这个文件存在的唯一理由，是原先 `lib/rules.test.ts` 里有一段「照着实现手写一遍」的模拟：
 * 注释写着「撤销 = performUndo 的 multiStatus 分支」然后自己 `for` 循环调 `revertStatusChange`。
 * 那种测试只能证明「revertStatusChange 是对的」，**证明不了 performUndo 的 switch 接对了**——
 * 分支写串、case 漏掉、kind 错配，模拟版全绿。所以这里只做一件事：
 * 构造一份真库，把 `mutate` 实现成「clone → recipe(draft) → 换库」（与 `App.mutate` 同构），
 * 然后调真函数，看库里发生了什么。
 *
 * ## 每条用例必须断言两件事
 *
 * 1. **目标字段被正确回退**；
 * 2. **未受影响的字段一字不变** —— 这条才是重点。`performUndo.ts` 的文件头自己写着
 *    「『撤过头』的 bug 只会被『未受影响字段一字不变』这类断言抓住」。
 *    实现方式：撤销前把「不该动的那几格」做一份投影快照，撤销后**逐字段**比较。
 *    刻意**不用** `expect(db).toEqual(before)` 整库深比 —— 整库深比在「目标字段和不该动的
 *    字段一起被撤」时仍然可能绿（两边同时错），而且红了也定位不到是哪一格。
 *
 * ## 关于「栈为空时没有可撤销项」
 *
 * 这一条**故意没有**（见文件末尾 `pushUndoEntry` 那个 describe 的说明）：空栈早退发生在
 * `App.tsx` 的 `undoLast` 里，是组件内的 `useCallback`，只能通过 ⌘Z 键盘路径触达。
 * 要测它得改 `App.test.tsx`（本次只允许提交五个路径），所以不开一条测 `Array.prototype.pop`
 * 的假用例来凑数。
 */

import { describe, expect, it } from 'vitest';
import { applyStatusChange, type StatusUndo } from '../lib/rules';
import { emptyDB } from '../lib/defaults';
import type { BindUndo } from '../resume/bind';
import type {
  AISuggestion,
  Application,
  DB,
  OfferDecision,
  OfferDetail,
  Question,
  Resume,
  ResumeVersion,
  StagedSyncItem,
} from '../types';
import { performUndo, type MutateFn } from './performUndo';
import { UNDO_LIMIT, pushUndoEntry, type UndoEntry } from './undo';

/* ============================== 测试宿主 ============================== */

/**
 * 与 `App.mutate` 同构的最小写库实现：clone → recipe → 换库。
 *
 * 用 `structuredClone` 而不是 JSON 往返：库里有 `undefined` 值（如 `settings.sync.riskAckAt`），
 * JSON 会把它悄悄抹掉，让「未受影响字段一字不变」的断言失去意义。
 */
interface Host {
  readonly read: () => DB;
  readonly mutate: MutateFn;
  /** 写库次数 —— 一次 mutate = 一个撤销点，用来验证「批量回退只产出一个撤销点」 */
  readonly writes: () => number;
}

function createHost(seed: DB): Host {
  let db = seed;
  let writes = 0;
  const mutate: MutateFn = (recipe) => {
    const draft = structuredClone(db);
    recipe(draft);
    db = draft;
    writes += 1;
  };
  return { read: () => db, mutate, writes: () => writes };
}

/* ============================== 造数小工具 ============================== */

function seedDB(patch: Partial<DB> = {}): DB {
  const db = emptyDB();
  db.companies = [{ id: 'c-1', name: '某某科技', createdAt: '2026-10-01T00:00:00.000Z' }];
  Object.assign(db, patch);
  return db;
}

function makeApp(overrides: Partial<Application> = {}): Application {
  return {
    id: 'app-1',
    companyId: 'c-1',
    jobTitle: '前端实习',
    status: 'applied',
    statusChangedAt: '2026-10-20T01:00:00.000Z',
    lastActivityAt: '2026-10-20T01:00:00.000Z',
    createdAt: '2026-10-20T01:00:00.000Z',
    updatedAt: '2026-10-20T01:00:00.000Z',
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q-1',
    experienceId: 'exp-1',
    category: null,
    difficulty: 2,
    text: '题干',
    mastery: 0,
    tags: [],
    reviewCount: 0,
    createdAt: '2026-10-20T01:00:00.000Z',
    updatedAt: '2026-10-20T01:00:00.000Z',
    ...overrides,
  };
}

/** 取一份「字段级投影」，只装本次断言关心的那几格 */
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) out[String(key)] = value[key];
  return out;
}

/**
 * 逐字段比较投影（不是整库深比）。
 * 键集也要比：少比一格等于给「撤过头」留一个躲藏的地方。
 */
function expectSameFields(
  actual: Record<string, unknown>,
  expected: Record<string, unknown>,
  what: string,
): void {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
  for (const key of Object.keys(expected)) {
    expect(actual[key], `${what} 的 ${key} 不该被这次撤销碰到`).toEqual(expected[key]);
  }
}

/* ============================== 12 个 kind ============================== */

describe('performUndo · 12 个 kind 的执行级回退', () => {
  it('status：回退状态四列 + 精确删掉本次自动 note，未受影响的投递一字不变', () => {
    const db = seedDB({
      applications: [
        makeApp({ id: 'app-1' }),
        makeApp({ id: 'app-2', jobTitle: '不该动的岗位', status: 'offer' }),
      ],
      notes: [
        {
          id: 'note-user',
          applicationId: 'app-1',
          type: 'chat',
          content: 'HR 说下周给答复',
          touchedAt: '2026-10-22T09:00:00.000Z',
        },
      ],
    });
    const APP_KEYS = ['id', 'companyId', 'jobTitle', 'city', 'channel', 'createdAt'] as const;
    const app2Before = pick(db.applications[1], [
      'jobTitle',
      'status',
      'statusChangedAt',
      'lastActivityAt',
      'updatedAt',
    ]);

    // 用真实产出方造 StatusUndo（applyStatusChange 是 App.changeStatus 的同一路径）
    const statusUndo = applyStatusChange(db, 'app-1', 'interviewing', {
      at: '2026-10-25T08:00:00.000Z',
      noteId: 'note-auto',
      text: '状态：面试中',
    });
    if (!statusUndo) throw new Error('应该拿到撤销快照');

    const host = createHost(db);
    // 撤销前先确认「真的被改过」，否则后面的「回退成功」可能只是没动过
    expect(host.read().applications[0].status).toBe('interviewing');
    expect(host.read().notes.map((note) => note.id)).toEqual(['note-user', 'note-auto']);

    performUndo({ label: '状态变更', undo: { kind: 'status', status: statusUndo } }, host.mutate);

    const dbAfter = host.read();
    const app = dbAfter.applications[0];
    expect(app.status).toBe('applied');
    expect(app.statusChangedAt).toBe('2026-10-20T01:00:00.000Z');
    expect(app.rejectedAtRound ?? null).toBeNull();
    // 自动 note 按 id 精确删除，用户手写的那条原样留着（内容也不许动）
    expect(dbAfter.notes.map((note) => note.id)).toEqual(['note-user']);
    expect(dbAfter.notes[0].content).toBe('HR 说下周给答复');
    // ★ lastActivityAt 走「按剩下的时间线重算」，不是把 prevLastActivityAt 抄回来：
    //   这里重算结果（10-22 那条手写备注）≠ prevLastActivityAt（10-20），
    //   所以「直接把旧值贴回去」的写法会被这一条抓住
    expect(app.lastActivityAt).toBe('2026-10-22T09:00:00.000Z');
    expectSameFields(pick(app, APP_KEYS), pick(makeApp({ id: 'app-1' }), APP_KEYS), 'app-1');
    expectSameFields(
      pick(dbAfter.applications[1], ['jobTitle', 'status', 'statusChangedAt', 'lastActivityAt', 'updatedAt']),
      app2Before,
      'app-2',
    );
    expect(host.writes()).toBe(1);
  });

  it('delete：只清 deletedAt，该投递的面试与备注原样留着', () => {
    const db = seedDB({
      applications: [
        makeApp({ id: 'app-1', deletedAt: '2026-10-24T08:00:00.000Z' }),
        makeApp({ id: 'app-2', jobTitle: '没删的那条' }),
      ],
      interviews: [
        {
          id: 'iv-1',
          applicationId: 'app-1',
          round: 1,
          scheduledAt: '2026-10-22T02:00:00.000Z',
          format: 'video',
          result: 'pending',
        },
      ],
      notes: [
        {
          id: 'note-1',
          applicationId: 'app-1',
          type: 'chat',
          content: '删前写的备注',
          touchedAt: '2026-10-23T09:00:00.000Z',
        },
      ],
    });
    const APP_KEYS = [
      'id',
      'companyId',
      'jobTitle',
      'status',
      'statusChangedAt',
      'lastActivityAt',
      'createdAt',
      'updatedAt',
    ] as const;
    const appBefore = pick(db.applications[0], APP_KEYS);
    const interviewsBefore = structuredClone(db.interviews);
    const notesBefore = structuredClone(db.notes);

    const host = createHost(db);
    performUndo({ label: '删除投递', undo: { kind: 'delete', appId: 'app-1' } }, host.mutate);

    const dbAfter = host.read();
    expect(dbAfter.applications[0].deletedAt).toBeNull();
    expectSameFields(pick(dbAfter.applications[0], APP_KEYS), appBefore, 'app-1');
    // 软删除时面试/备注只是「藏起来」，撤销也不许动它们 —— 这条是「撤过头」的典型现场
    expect(dbAfter.interviews).toEqual(interviewsBefore);
    expect(dbAfter.notes).toEqual(notesBefore);
    expect(dbAfter.applications[1].deletedAt).toBeUndefined();
    expect(host.writes()).toBe(1);
  });

  it('import：整库就地替换（draft 的对象身份不变），且不污染撤销栈里的快照', () => {
    const previous = seedDB({
      applications: [makeApp({ id: 'old-app', jobTitle: '旧岗位' })],
      notes: [
        {
          id: 'old-note',
          applicationId: 'old-app',
          type: 'chat',
          content: '导入前的备注',
          touchedAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    });
    const previousSnapshot = structuredClone(previous);

    const imported = seedDB({
      applications: [makeApp({ id: 'new-1' }), makeApp({ id: 'new-2' })],
    });
    imported.settings = { ...imported.settings, warnAfterDays: 99 };

    const host = createHost(imported);
    const appsBeforeUndo = host.read().applications;

    performUndo({ label: '导入合并', undo: { kind: 'import', previous } }, host.mutate);

    const dbAfter = host.read();
    expect(dbAfter.applications.map((app) => app.id)).toEqual(['old-app']);
    expect(dbAfter.applications[0].jobTitle).toBe('旧岗位');
    expect(dbAfter.notes.map((note) => note.id)).toEqual(['old-note']);
    expect(dbAfter.settings.warnAfterDays).toBe(3);
    // ★ 就地替换的证据：`Object.assign(draft, …)` 只能改到 mutate 递进来的那个 draft，
    //   数组引用一定是新的。若实现写成 `draft = structuredClone(previous)`，
    //   db 一个字节都不会变，这条和上面的内容断言会一起红。
    expect(dbAfter.applications).not.toBe(appsBeforeUndo);
    // 撤销栈里的快照不能被库共享引用：否则下一次写库就把撤销点改坏了
    expect(dbAfter).not.toBe(previous);
    expect(previous).toEqual(previousSnapshot);
    expect(host.writes()).toBe(1);
  });

  it('sync：按 id 精确回退投递/备注/公司/暂存区，未涉及的一字不变', () => {
    const appBeforeSync = makeApp({ id: 'app-1', jobTitle: '同步前的岗位' });
    const stageAdded: StagedSyncItem = {
      id: 'stage-added',
      platform: 'boss',
      parsed: { companyName: '同步新增', confidence: {}, overall: 'high' },
      reason: 'unmapped',
      capturedAt: '2026-10-25T08:00:00.000Z',
    };
    const stageKeep: StagedSyncItem = {
      id: 'stage-keep',
      platform: 'boss',
      parsed: { companyName: '早就有的', confidence: {}, overall: 'medium' },
      reason: 'ambiguous',
      capturedAt: '2026-10-20T00:00:00.000Z',
    };
    const stageRestored: StagedSyncItem = {
      id: 'stage-old',
      platform: 'boss',
      parsed: { companyName: '用户处理掉的', confidence: {}, overall: 'low' },
      reason: 'conflict',
      capturedAt: '2026-10-19T00:00:00.000Z',
    };

    const db = seedDB({
      companies: [
        { id: 'c-1', name: '某某科技', createdAt: '2026-10-01T00:00:00.000Z' },
        { id: 'c-new', name: '同步新建的公司', createdAt: '2026-10-25T08:00:00.000Z' },
      ],
      applications: [
        makeApp({
          id: 'app-1',
          status: 'interviewing',
          statusChangedAt: '2026-10-25T08:00:00.000Z',
          lastActivityAt: '2026-10-25T08:00:00.000Z',
          updatedAt: '2026-10-25T08:00:00.000Z',
        }),
        makeApp({ id: 'app-new', jobTitle: '同步新建的投递' }),
        makeApp({ id: 'app-untouched', jobTitle: '没参与同步的那条' }),
      ],
      notes: [
        {
          id: 'note-sync',
          applicationId: 'app-1',
          type: 'sync',
          content: '平台状态：邀请面试',
          touchedAt: '2026-10-25T08:00:00.000Z',
        },
        {
          id: 'note-new',
          applicationId: 'app-new',
          type: 'sync',
          content: '平台状态：沟通中',
          touchedAt: '2026-10-25T08:00:00.000Z',
        },
        {
          id: 'note-user',
          applicationId: 'app-1',
          type: 'chat',
          content: '用户手写的那条',
          touchedAt: '2026-10-22T09:00:00.000Z',
        },
      ],
      staging: [stageAdded, stageKeep],
    });
    const untouchedBefore = pick(db.applications[2], [
      'id',
      'jobTitle',
      'status',
      'statusChangedAt',
      'lastActivityAt',
      'updatedAt',
    ]);

    const host = createHost(db);
    performUndo(
      {
        label: '同步写库',
        undo: {
          kind: 'sync',
          sync: {
            id: 'sync-1',
            at: '2026-10-25T08:00:00.000Z',
            platform: 'boss',
            apps: [
              { appId: 'app-1', before: appBeforeSync },
              { appId: 'app-new', before: null },
            ],
            createdCompanyIds: ['c-new'],
            noteIds: ['note-sync'],
            stagedAddedIds: ['stage-added'],
            stagedRemoved: [{ id: 'stage-old', item: stageRestored }],
            source: { platform: 'boss', capturedAt: '2026-10-25T08:00:00.000Z' },
          },
        },
      },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.applications.map((app) => app.id)).toEqual(['app-1', 'app-untouched']);
    expect(dbAfter.applications[0]).toEqual(appBeforeSync);
    // 本次新建的投递连它的备注一起走；用户手写的那条不受影响
    expect(dbAfter.notes.map((note) => note.id)).toEqual(['note-user']);
    // 只有「已无投递引用」的本次新建公司才删；原有的公司不动
    expect(dbAfter.companies.map((company) => company.id)).toEqual(['c-1']);
    // 暂存区：本次新增的移除、用户处理掉的放回、其余原样
    expect(dbAfter.staging.map((item) => item.id)).toEqual(['stage-keep', 'stage-old']);
    expectSameFields(
      pick(dbAfter.applications[1], [
        'id',
        'jobTitle',
        'status',
        'statusChangedAt',
        'lastActivityAt',
        'updatedAt',
      ]),
      untouchedBefore,
      'app-untouched',
    );
    expect(host.writes()).toBe(1);
  });

  it('ai：建议回到 pending、目标字段写回原值、本次新建行移除，未参与的建议不动', () => {
    const suggestionUndone: AISuggestion = {
      id: 's-1',
      pluginId: 'builtin:d14',
      targetType: 'question',
      targetId: 'q-1',
      fieldPath: 'text',
      content: 'AI 改写的题干',
      status: 'accepted',
      createdAt: '2026-10-25T07:00:00.000Z',
      decidedAt: '2026-10-25T08:00:00.000Z',
    };
    const suggestionKept: AISuggestion = {
      id: 's-2',
      pluginId: 'builtin:d14',
      targetType: 'question',
      targetId: 'q-2',
      fieldPath: 'text',
      content: '另一条建议',
      status: 'accepted',
      createdAt: '2026-10-24T07:00:00.000Z',
      decidedAt: '2026-10-24T08:00:00.000Z',
    };

    const db = seedDB({
      questions: [
        makeQuestion({ id: 'q-1', text: 'AI 改写的题干', myAnswer: 'AI 补的答案' }),
        makeQuestion({ id: 'q-2', text: '没被这次确认碰过的题' }),
      ],
      notes: [
        {
          id: 'note-ai',
          applicationId: 'app-1',
          type: 'chat',
          content: 'AI 写的话术',
          touchedAt: '2026-10-25T08:00:00.000Z',
        },
      ],
      aiSuggestions: [suggestionUndone, suggestionKept],
    });
    const q2Before = pick(db.questions[1], [
      'id',
      'text',
      'myAnswer',
      'mastery',
      'nextReviewAt',
      'createdAt',
      'updatedAt',
    ]);

    const host = createHost(db);
    performUndo(
      {
        label: '接受 AI 建议',
        undo: {
          kind: 'ai',
          ai: {
            suggestions: [{ ...suggestionUndone }],
            targets: [
              { table: 'questions', id: 'q-1', field: 'text', prevValue: '原始题干', rowExisted: true },
              { table: 'notes', id: 'note-ai', field: '', prevValue: undefined, rowExisted: false },
            ],
          },
        },
      },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.questions[0].text).toBe('原始题干');
    // targets 只点了 text —— 没点到的字段（myAnswer）不许跟着退
    expect(dbAfter.questions[0].myAnswer).toBe('AI 补的答案');
    // rowExisted=false 的行整行移除
    expect(dbAfter.notes).toEqual([]);
    // 建议恢复成 pending，连 decidedAt 一起抹掉
    expect(dbAfter.aiSuggestions[0].status).toBe('pending');
    expect('decidedAt' in dbAfter.aiSuggestions[0]).toBe(false);
    // 没参与本次确认的建议原样保留
    expect(dbAfter.aiSuggestions[1]).toEqual(suggestionKept);
    expectSameFields(
      pick(dbAfter.questions[1], ['id', 'text', 'myAnswer', 'mastery', 'nextReviewAt', 'createdAt', 'updatedAt']),
      q2Before,
      'q-2',
    );
    expect(host.writes()).toBe(1);
  });

  it('question：只回退被编辑的字段，复习调度一个字都不许动', () => {
    const db = seedDB({
      questions: [
        makeQuestion({
          id: 'q-1',
          text: '编辑后的题干',
          category: 'concept',
          mastery: 0,
          myAnswer: '编辑后的回答',
          nextReviewAt: '2026-11-01',
          reviewCount: 3,
          tags: ['js'],
        }),
      ],
    });
    const untouchedBefore = pick(db.questions[0], [
      'text',
      'difficulty',
      'nextReviewAt',
      'reviewCount',
      'tags',
      'createdAt',
      'updatedAt',
    ]);

    const host = createHost(db);
    performUndo(
      {
        label: '编辑题目',
        undo: {
          kind: 'question',
          question: {
            questionId: 'q-1',
            before: { category: 'algo', mastery: 2, myAnswer: '编辑前的回答' },
          },
        },
      },
      host.mutate,
    );

    const question = host.read().questions[0];
    expect(question.category).toBe('algo');
    expect(question.mastery).toBe(2);
    expect(question.myAnswer).toBe('编辑前的回答');
    // 行内编辑不该碰复习调度（nextReviewAt / reviewCount）与标签
    expectSameFields(
      pick(question, ['text', 'difficulty', 'nextReviewAt', 'reviewCount', 'tags', 'createdAt', 'updatedAt']),
      untouchedBefore,
      'q-1',
    );
    expect(host.writes()).toBe(1);
  });

  it('batch：删掉这一批题并回收本批新建的空壳，别的场次与题不动', () => {
    const db = seedDB({
      experiences: [
        {
          id: 'exp-new',
          companyName: '本批新建的场次',
          interviewDate: '2026-10-24',
          result: 'unknown',
          source: 'self',
          createdAt: '2026-10-25T08:00:00.000Z',
          updatedAt: '2026-10-25T08:00:00.000Z',
        },
        {
          id: 'exp-old',
          companyName: '早就有的场次',
          interviewDate: '2026-10-20',
          result: 'passed',
          source: 'self',
          createdAt: '2026-10-20T08:00:00.000Z',
          updatedAt: '2026-10-20T08:00:00.000Z',
        },
      ],
      questions: [
        makeQuestion({ id: 'q-b1', experienceId: 'exp-new', text: '这一批的题 1' }),
        makeQuestion({ id: 'q-b2', experienceId: 'exp-new', text: '这一批的题 2' }),
        makeQuestion({ id: 'q-old', experienceId: 'exp-old', text: '别的场次的题' }),
      ],
    });
    const existingExperience = structuredClone(db.experiences[1]);
    const untouchedQuestion = structuredClone(db.questions[2]);

    const host = createHost(db);
    performUndo(
      {
        label: '快记一次',
        undo: { kind: 'batch', batch: { questionIds: ['q-b1', 'q-b2'], createdExperienceId: 'exp-new' } },
      },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.questions.map((question) => question.id)).toEqual(['q-old']);
    expect(dbAfter.questions[0]).toEqual(untouchedQuestion);
    // 本批新建的壳已经空了 → 一起回收；别人的场次不许动
    expect(dbAfter.experiences.map((experience) => experience.id)).toEqual(['exp-old']);
    expect(dbAfter.experiences[0]).toEqual(existingExperience);
    expect(host.writes()).toBe(1);
  });

  it('batch：复用已有场次时（createdExperienceId 为空）只删题，场次一个都不许删', () => {
    const reuseExperience = {
      id: 'exp-old',
      companyName: '复用的场次',
      interviewDate: '2026-10-20',
      result: 'passed' as const,
      source: 'self' as const,
      createdAt: '2026-10-20T08:00:00.000Z',
      updatedAt: '2026-10-20T08:00:00.000Z',
    };
    const db = seedDB({
      experiences: [reuseExperience],
      questions: [
        makeQuestion({ id: 'q-add1', experienceId: 'exp-old' }),
        makeQuestion({ id: 'q-add2', experienceId: 'exp-old' }),
      ],
    });

    const host = createHost(db);
    performUndo(
      { label: '补录题目', undo: { kind: 'batch', batch: { questionIds: ['q-add1', 'q-add2'], createdExperienceId: null } } },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.questions).toEqual([]);
    // 壳是用户早先建的，撤销这一批录入不许连它一起删掉
    expect(dbAfter.experiences).toEqual([reuseExperience]);
  });

  it('resume：只回滚三块（resumes/versions/主版本指针），投递与其它设置不动', () => {
    const resumeNow: Resume = {
      id: 'r-1',
      name: '改后的名字',
      templateId: 'tech-single',
      content: { sections: [] },
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-25T08:00:00.000Z',
    };
    const resumeBefore: Resume = { ...resumeNow, name: '改前的名字', updatedAt: '2026-10-20T00:00:00.000Z' };
    const versionNow: ResumeVersion = {
      id: 'v-2',
      resumeId: 'r-1',
      label: 'v2',
      templateId: 'tech-single',
      content: { sections: [] },
      createdAt: '2026-10-25T08:00:00.000Z',
    };
    const versionBefore: ResumeVersion = { ...versionNow, id: 'v-1', label: 'v1', createdAt: '2026-10-20T00:00:00.000Z' };

    const db = seedDB({
      resumes: [resumeNow],
      resumeVersions: [versionNow],
      applications: [makeApp({ id: 'app-1', resumeVersionId: 'v-2', resumeVersion: 'v2' })],
      questions: [makeQuestion({ id: 'q-1' })],
    });
    db.settings = { ...db.settings, defaultResumeVersionId: 'v-2', staleAfterDays: 9 };
    const settingsBefore = { warnAfterDays: db.settings.warnAfterDays, staleAfterDays: db.settings.staleAfterDays };
    const appBefore = pick(db.applications[0], ['id', 'jobTitle', 'status', 'resumeVersionId', 'resumeVersion', 'updatedAt']);

    const host = createHost(db);
    performUndo(
      {
        label: '删简历版本',
        undo: {
          kind: 'resume',
          resume: { resumes: [resumeBefore], versions: [versionBefore], defaultVersionId: 'v-1' },
        },
      },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.resumes.map((resume) => resume.name)).toEqual(['改前的名字']);
    expect(dbAfter.resumeVersions.map((version) => version.id)).toEqual(['v-1']);
    expect(dbAfter.settings.defaultResumeVersionId).toBe('v-1');
    // 其它设置项不许被「整份 settings 换掉」顺手带走
    expect(dbAfter.settings.warnAfterDays).toBe(settingsBefore.warnAfterDays);
    expect(dbAfter.settings.staleAfterDays).toBe(settingsBefore.staleAfterDays);
    // 投递上指向 v-2 的绑定额悬空是设计的一部分：撤销删版本不许改投递
    expectSameFields(
      pick(dbAfter.applications[0], ['id', 'jobTitle', 'status', 'resumeVersionId', 'resumeVersion', 'updatedAt']),
      appBefore,
      'app-1',
    );
    expect(dbAfter.questions.map((question) => question.id)).toEqual(['q-1']);
    expect(host.writes()).toBe(1);
  });

  it('bind：只回退四个绑定字段，撤销之后改过的状态不许一起退', () => {
    const prevBindLog = [{ versionId: 'v-1', label: 'v1', at: '2026-10-20T00:00:00.000Z' }];
    const bindUndo: BindUndo = {
      appId: 'app-1',
      prevVersionId: 'v-1',
      prevVersion: 'v1',
      prevBindLog,
      prevUpdatedAt: '2026-10-20T01:00:00.000Z',
    };

    const db = seedDB({
      applications: [
        makeApp({
          id: 'app-1',
          resumeVersionId: 'v-2',
          resumeVersion: 'v2',
          resumeBindLog: [{ versionId: 'v-2', label: 'v2', at: '2026-10-24T08:00:00.000Z' }],
          updatedAt: '2026-10-24T08:00:00.000Z',
          // 绑定之后用户又改了状态 —— 撤销绑定不许把状态也退回去
          status: 'interviewing',
          statusChangedAt: '2026-10-25T08:00:00.000Z',
          lastActivityAt: '2026-10-25T08:00:00.000Z',
          rejectedAtRound: 2,
        }),
        makeApp({ id: 'app-2', jobTitle: '没参与绑定的那条' }),
      ],
    });
    const untouchedBefore = pick(db.applications[0], [
      'id',
      'jobTitle',
      'status',
      'statusChangedAt',
      'lastActivityAt',
      'rejectedAtRound',
      'createdAt',
    ]);
    const app2Before = pick(db.applications[1], ['id', 'jobTitle', 'status', 'updatedAt']);

    const host = createHost(db);
    performUndo({ label: '绑定简历', undo: { kind: 'bind', bind: bindUndo } }, host.mutate);

    const dbAfter = host.read();
    const app = dbAfter.applications[0];
    expect(app.resumeVersionId).toBe('v-1');
    expect(app.resumeVersion).toBe('v1');
    expect(app.resumeBindLog).toEqual(prevBindLog);
    expect(app.updatedAt).toBe('2026-10-20T01:00:00.000Z');
    // 深拷贝：撤销栈里的 prevBindLog 不许和库共享引用（后续改绑会把它写坏）
    expect(app.resumeBindLog).not.toBe(prevBindLog);
    expectSameFields(
      pick(app, ['id', 'jobTitle', 'status', 'statusChangedAt', 'lastActivityAt', 'rejectedAtRound', 'createdAt']),
      untouchedBefore,
      'app-1',
    );
    expectSameFields(pick(dbAfter.applications[1], ['id', 'jobTitle', 'status', 'updatedAt']), app2Before, 'app-2');
    expect(host.writes()).toBe(1);
  });

  it('multiStatus：N 条一起回退且只写一次库（一个撤销点）', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5'];
    const db = seedDB({
      applications: [
        makeApp({ id: 'a1', jobTitle: '岗位 1', status: 'chatting' }),
        makeApp({ id: 'a2', jobTitle: '岗位 2', status: 'applied' }),
        makeApp({ id: 'a3', jobTitle: '岗位 3', status: 'interviewing', rejectedAtRound: 2 }),
        makeApp({ id: 'a4', jobTitle: '岗位 4', status: 'written' }),
        makeApp({ id: 'a5', jobTitle: '岗位 5', status: 'offer' }),
        makeApp({ id: 'a6', jobTitle: '不在这一批里', status: 'chatting' }),
      ],
    });
    /**
     * 契约里的五列（ARCH R-09）。`rejectedAtRound` 统一折成 `?? null`：
     * `revertStatusChange` 回写的是 `prevRejectedAtRound`（快照里就是 `?? null`），
     * 所以「本来没有这个字段」撤销后会变成 `null` —— 这是既有契约，不是 bug。
     */
    function contractOf(app: Application): Record<string, unknown> {
      return {
        status: app.status,
        statusChangedAt: app.statusChangedAt,
        lastActivityAt: app.lastActivityAt,
        rejectedAtRound: app.rejectedAtRound ?? null,
      };
    }
    const before = new Map(ids.map((id) => [id, contractOf(db.applications.find((app) => app.id === id)!)]));
    const a6Before = pick(db.applications[5], ['id', 'jobTitle', 'status', 'statusChangedAt', 'lastActivityAt', 'updatedAt']);

    // 与 App.batchDrop 同一条路径：一次批量里循环 applyStatusChange，只攒出一个 multiStatus
    const entries: StatusUndo[] = ids.map((id, index) => {
      const entry = applyStatusChange(db, id, 'dropped', {
        at: `2026-10-25T08:0${index}:00.000Z`,
        noteId: `note-${id}`,
        text: '状态：已放弃',
      });
      if (!entry) throw new Error(`应该拿到撤销快照：${id}`);
      return entry;
    });
    expect(db.notes).toHaveLength(5);

    const host = createHost(db);
    performUndo({ label: '批量放弃', undo: { kind: 'multiStatus', entries } }, host.mutate);

    const dbAfter = host.read();
    for (const id of ids) {
      const app = dbAfter.applications.find((item) => item.id === id)!;
      expectSameFields(contractOf(app), before.get(id)!, id);
    }
    // 5 条自动 note 一条都不许剩（否则时间线上留着 5 条假记录）
    expect(dbAfter.notes).toEqual([]);
    // 不在这一批里的投递一个字都不许动
    expectSameFields(
      pick(dbAfter.applications[5], ['id', 'jobTitle', 'status', 'statusChangedAt', 'lastActivityAt', 'updatedAt']),
      a6Before,
      'a6',
    );
    // ★ N 条回退只写一次库 = 只产生一个撤销点（循环 mutate 会变成 N 个撤销点）
    expect(host.writes()).toBe(1);
  });

  it('offer：有 previous → 把快照写回该投递的 offer 字段，其它字段不动', () => {
    const previousOffer: OfferDetail = {
      monthlySalary: 6000,
      salaryMonths: 14,
      scores: { salary: 3 },
      updatedAt: '2026-10-20T01:00:00.000Z',
    };
    const db = seedDB({
      applications: [
        makeApp({
          id: 'app-1',
          status: 'offer',
          statusChangedAt: '2026-10-24T08:00:00.000Z',
          lastActivityAt: '2026-10-24T08:00:00.000Z',
          updatedAt: '2026-10-24T08:00:00.000Z',
          offer: { monthlySalary: 8000, salaryMonths: 16, commuteMin: 40, updatedAt: '2026-10-25T08:00:00.000Z' },
        }),
      ],
    });
    const untouchedBefore = pick(db.applications[0], [
      'id',
      'jobTitle',
      'status',
      'statusChangedAt',
      'lastActivityAt',
      'updatedAt',
    ]);

    const host = createHost(db);
    performUndo(
      { label: '改写 Offer', undo: { kind: 'offer', appId: 'app-1', previous: previousOffer } },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.applications[0].offer).toEqual(previousOffer);
    // 深拷贝回写，别让库和撤销栈共享同一个对象
    expect(dbAfter.applications[0].offer).not.toBe(previousOffer);
    expectSameFields(
      pick(dbAfter.applications[0], ['id', 'jobTitle', 'status', 'statusChangedAt', 'lastActivityAt', 'updatedAt']),
      untouchedBefore,
      'app-1',
    );
    expect(dbAfter.notes).toEqual([]);
    expect(host.writes()).toBe(1);
  });

  it('offer：previous 为 null → 删掉 offer 字段（不是设成 null）', () => {
    const db = seedDB({
      applications: [
        makeApp({
          id: 'app-1',
          status: 'offer',
          offer: { monthlySalary: 8000, updatedAt: '2026-10-25T08:00:00.000Z' },
        }),
      ],
    });
    const untouchedBefore = pick(db.applications[0], ['id', 'jobTitle', 'status', 'statusChangedAt', 'updatedAt']);

    const host = createHost(db);
    performUndo(
      { label: '记 Offer', undo: { kind: 'offer', appId: 'app-1', previous: null } },
      host.mutate,
    );

    const app = host.read().applications[0];
    // 「还没记」= 字段不存在；设成 null 会让下游 `if (app.offer)` 与 `'offer' in app` 两套判断分叉
    expect('offer' in app).toBe(false);
    expect(app.offer).toBeUndefined();
    expectSameFields(pick(app, ['id', 'jobTitle', 'status', 'statusChangedAt', 'updatedAt']), untouchedBefore, 'app-1');
  });

  it('decision：有 previous → 写回顶层 offerDecision，其余表不动', () => {
    const previousDecision: OfferDecision = {
      applicationId: 'app-1',
      decidedAt: '2026-10-20',
      reasonTags: ['薪资'],
      note: '第一版',
    };
    const db = seedDB({
      applications: [makeApp({ id: 'app-1', status: 'offer' }), makeApp({ id: 'app-2', status: 'offer' })],
    });
    db.offerDecision = {
      applicationId: 'app-2',
      decidedAt: '2026-10-25',
      reasonTags: ['城市'],
      note: '改选',
      declinedIds: ['app-1'],
    };
    const appsBefore = structuredClone(db.applications);

    const host = createHost(db);
    performUndo(
      { label: '记录最终选择', undo: { kind: 'decision', previous: previousDecision } },
      host.mutate,
    );

    const dbAfter = host.read();
    expect(dbAfter.offerDecision).toEqual(previousDecision);
    expect(dbAfter.offerDecision).not.toBe(previousDecision);
    // 决策是全局单例，撤销它不该动任何投递
    expect(dbAfter.applications).toEqual(appsBefore);
    expect(host.writes()).toBe(1);
  });

  it('decision：previous 为 null → 删掉顶层 offerDecision 字段（不是设成 null）', () => {
    const db = seedDB({ applications: [makeApp({ id: 'app-1', status: 'offer' })] });
    db.offerDecision = { applicationId: 'app-1', decidedAt: '2026-10-25', reasonTags: ['薪资'] };

    const host = createHost(db);
    performUndo({ label: '记录最终选择', undo: { kind: 'decision', previous: null } }, host.mutate);

    const dbAfter = host.read();
    expect('offerDecision' in dbAfter).toBe(false);
    expect(dbAfter.offerDecision).toBeUndefined();
    expect(dbAfter.applications.map((app) => app.id)).toEqual(['app-1']);
  });
});

/* ============================== 撤销栈 ============================== */

describe('撤销栈：深度上限与淘汰顺序（pushUndoEntry）', () => {
  function step(n: number): UndoEntry {
    return { label: `第 ${n} 步`, undo: { kind: 'delete', appId: `app-${n}` } };
  }

  function fill(count: number): UndoEntry[] {
    const stack: UndoEntry[] = [];
    for (let n = 1; n <= count; n += 1) pushUndoEntry(stack, step(n));
    return stack;
  }

  /**
   * 「栈为空时没有可撤销项」这一条**故意没写**。
   * 空栈早退发生在 `App.tsx` 的 `undoLast`（`const entry = stack.pop(); if (!entry) { … return; }`），
   * 它是组件内的 `useCallback`，只能通过 ⌘Z 键盘路径触达 —— 要测就得改 `App.test.tsx`，
   * 而本次只允许提交 `App/store/rules` 这五个路径。在这里新造一条「断言 Array.pop 返回
   * undefined」的用例，只是给覆盖率凑数，抓不到任何真 bug。
   */

  it('推到恰好 UNDO_LIMIT(10) 条：不淘汰，最老的还在栈底', () => {
    expect(UNDO_LIMIT).toBe(10);
    const stack = fill(UNDO_LIMIT);
    expect(stack).toHaveLength(UNDO_LIMIT);
    expect(stack[0].label).toBe('第 1 步');
    expect(stack[UNDO_LIMIT - 1].label).toBe('第 10 步');
  });

  it('推第 11 条：淘汰最老的那条，长度仍是 10，栈底变成原第 2 条', () => {
    const stack = fill(UNDO_LIMIT + 1);
    expect(stack).toHaveLength(UNDO_LIMIT);
    // 最新的那条在栈顶（撤销从这里弹）
    expect(stack[UNDO_LIMIT - 1].label).toBe('第 11 步');
    // 原第 1 条已淘汰，原第 2 条成为栈底
    expect(stack[0].label).toBe('第 2 步');
    expect(stack.map((entry) => entry.label)).not.toContain('第 1 步');
  });
});
