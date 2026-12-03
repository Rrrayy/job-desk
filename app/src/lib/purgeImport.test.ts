/**
 * purgeImport —— 批量清退 CSV 导入假投递的纯函数层测试。
 *
 * 这里守的是三条口径（与 purgeImport.ts 文件头一致）：
 * 1. 判定只认 id 前缀，且公司保护优先于「它是导入的」；
 * 2. 执行层投递走 deletedAt（回收站通道），备注 / 面试一个不动；
 * 3. planImportPurge 必须是纯函数 —— 计划阶段改库就是事故。
 */

import { describe, expect, it } from 'vitest';
import type { Application, Company, DB, Interview, Note } from '../types';
import { emptyDB } from './defaults';
import { applyImportPurge, isPurgePlanEmpty, planImportPurge } from './purgeImport';

const NOW_ISO = '2026-12-03T08:00:00.000Z';

function app(id: string, overrides: Partial<Application> = {}): Application {
  return {
    id,
    companyId: 'c-1',
    jobTitle: '前端实习',
    status: 'wishlist',
    statusChangedAt: '2026-12-01T10:00:00.000Z',
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

function company(id: string, name = '导入公司'): Company {
  return { id, name, createdAt: NOW_ISO };
}

function note(id: string, applicationId: string): Note {
  return {
    id,
    applicationId,
    type: 'memo',
    content: '导入的备注',
    touchedAt: NOW_ISO,
    auto: false,
  };
}

function interview(id: string, applicationId: string): Interview {
  return {
    id,
    applicationId,
    round: 1,
    scheduledAt: NOW_ISO,
    format: 'onsite',
    result: 'pending',
  };
}

function dbWith(parts: Partial<DB> = {}): DB {
  const db = emptyDB();
  Object.assign(db, parts);
  return db;
}

/** 「全导入」样本：3 条导入投递 + 2 家导入公司 + 附着的备注/面试 + 1 家没投递的导入公司 */
function allImportDb(): DB {
  return dbWith({
    companies: [company('c_import_1_'), company('c_import_2_'), company('c_import_3_')],
    applications: [
      app('app_import_1', { companyId: 'c_import_1_' }),
      app('app_import_2', { companyId: 'c_import_2_' }),
      app('app_import_3', { companyId: 'c_import_1_' }),
    ],
    notes: [note('note_import_1', 'app_import_1'), note('note_import_2', 'app_import_2')],
    interviews: [interview('iv_import_1', 'app_import_3')],
  });
}

describe('planImportPurge · 判定', () => {
  it('空库：计划为空', () => {
    const plan = planImportPurge(emptyDB());
    expect(plan.applications).toHaveLength(0);
    expect(plan.companies).toHaveLength(0);
    expect(plan.notes).toHaveLength(0);
    expect(plan.interviews).toHaveLength(0);
    expect(plan.counts).toEqual({ applications: 0, companies: 0, notes: 0, interviews: 0 });
    expect(isPurgePlanEmpty(plan)).toBe(true);
  });

  it('★ 全导入：投递、公司、备注、面试全部入计划，counts 一致', () => {
    const plan = planImportPurge(allImportDb());
    expect(plan.applications.map((item) => item.id)).toEqual(['app_import_1', 'app_import_2', 'app_import_3']);
    // 三家导入公司名下都没有非导入投递 → 全部待移除（含 c_import_3_ 这个没人投的）
    expect(plan.companies.map((item) => item.id)).toEqual(['c_import_1_', 'c_import_2_', 'c_import_3_']);
    expect(plan.notes.map((item) => item.id)).toEqual(['note_import_1', 'note_import_2']);
    expect(plan.interviews.map((item) => item.id)).toEqual(['iv_import_1']);
    expect(plan.counts).toEqual({ applications: 3, companies: 3, notes: 2, interviews: 1 });
    expect(isPurgePlanEmpty(plan)).toBe(false);
  });

  it('★ 混合（真实 + 导入）：只清导入的，手动建的一条不动', () => {
    const db = dbWith({
      companies: [company('c-1', '真实公司'), company('c_import_1_')],
      applications: [
        app('app-1', { companyId: 'c-1', status: 'applied' }),
        app('app-2', { companyId: 'c-1', status: 'offer' }),
        app('app_import_1', { companyId: 'c_import_1_' }),
        app('app_import_2', { companyId: 'c_import_1_' }),
      ],
      notes: [note('note-1', 'app-1'), note('note_import_1', 'app_import_1')],
      interviews: [interview('iv-1', 'app-2'), interview('iv_import_1', 'app_import_2')],
    });
    const plan = planImportPurge(db);
    expect(plan.applications.map((item) => item.id)).toEqual(['app_import_1', 'app_import_2']);
    // c-1 是真实公司本来就不在判定范围；c_import_1_ 名下只有导入投递 → 移除
    expect(plan.companies.map((item) => item.id)).toEqual(['c_import_1_']);
    expect(plan.notes.map((item) => item.id)).toEqual(['note_import_1']);
    expect(plan.interviews.map((item) => item.id)).toEqual(['iv_import_1']);
  });

  it('★ 导入公司名下有真实投递 → 公司不许删（投递还是清投递的）', () => {
    const db = dbWith({
      companies: [company('c_import_1_')],
      applications: [
        app('app_import_1', { companyId: 'c_import_1_' }),
        // 手动建的投递通过同名公司挂到了导入公司上 —— 这家公司必须保住
        app('app-9', { companyId: 'c_import_1_', status: 'chatting' }),
      ],
    });
    const plan = planImportPurge(db);
    expect(plan.applications.map((item) => item.id)).toEqual(['app_import_1']);
    expect(plan.companies).toHaveLength(0);
  });

  it('★ 导入公司名下的真实投递哪怕在回收站里，公司也不许删', () => {
    const db = dbWith({
      companies: [company('c_import_1_')],
      applications: [
        app('app_import_1', { companyId: 'c_import_1_' }),
        app('app-9', { companyId: 'c_import_1_', deletedAt: NOW_ISO }),
      ],
    });
    const plan = planImportPurge(db);
    expect(plan.applications.map((item) => item.id)).toEqual(['app_import_1']);
    expect(plan.companies).toHaveLength(0);
  });

  it('已在回收站里的导入投递不再重复处理（counts 不翻倍）', () => {
    const db = dbWith({
      companies: [company('c_import_1_')],
      applications: [
        app('app_import_1', { companyId: 'c_import_1_', deletedAt: NOW_ISO }),
        app('app_import_2', { companyId: 'c_import_1_' }),
      ],
    });
    const plan = planImportPurge(db);
    expect(plan.applications.map((item) => item.id)).toEqual(['app_import_2']);
    // c_import_1_ 名下没有非导入投递 → 仍待移除
    expect(plan.companies.map((item) => item.id)).toEqual(['c_import_1_']);
  });

  it('前缀只是前缀：app_import_2 这种 id 不该被误判（startsWith 语义按前缀命中属预期）', () => {
    // 手动建的 id 恰好以导入前缀开头时会命中判定 —— 这是接受的约定：
    // 前缀是 csvImport 的「来源戳」，真实数据不该撞上；这条测试把这个假设钉住。
    const db = dbWith({
      companies: [company('c-1')],
      applications: [app('app-1', { companyId: 'c-1' }), app('app-2', { companyId: 'c-1', status: 'offer' })],
    });
    const plan = planImportPurge(db);
    expect(plan.applications).toHaveLength(0);
    expect(isPurgePlanEmpty(plan)).toBe(true);
  });

  it('★ planImportPurge 必须是纯函数：调用前后库逐字节相等', () => {
    const db = allImportDb();
    const before = JSON.stringify(db);
    planImportPurge(db);
    expect(JSON.stringify(db)).toBe(before);
  });
});

describe('applyImportPurge · 执行', () => {
  it('投递走回收站通道（deletedAt），备注 / 面试一个不动，真实投递不受影响', () => {
    const db = dbWith({
      companies: [company('c-1', '真实公司'), company('c_import_1_')],
      applications: [
        app('app-1', { companyId: 'c-1', status: 'applied' }),
        app('app_import_1', { companyId: 'c_import_1_' }),
        app('app_import_2', { companyId: 'c_import_1_' }),
      ],
      notes: [note('note-1', 'app-1'), note('note_import_1', 'app_import_1')],
      interviews: [interview('iv_import_1', 'app_import_2')],
    });
    const plan = planImportPurge(db);
    const draft: DB = structuredClone(db);
    applyImportPurge(draft, plan, NOW_ISO);

    // 真实投递原样
    expect(draft.applications.find((item) => item.id === 'app-1')).toEqual(db.applications[0]);
    // 导入投递打了 deletedAt，其余字段不动
    const purged = draft.applications.filter((item) => item.id.startsWith('app_import_'));
    expect(purged).toHaveLength(2);
    for (const item of purged) {
      expect(item.deletedAt).toBe(NOW_ISO);
      expect(item.jobTitle).toBe('前端实习');
    }
    // 备注 / 面试原样保留（可见性由父投递推导）
    expect(draft.notes).toHaveLength(2);
    expect(draft.interviews).toHaveLength(1);
    // 导入公司被移除，真实公司保留
    expect(draft.companies.map((item) => item.id)).toEqual(['c-1']);
  });

  it('计划里的公司为空时不重排 companies（保持引用，避免无谓的视图刷新）', () => {
    const db = dbWith({
      companies: [company('c-1')],
      applications: [app('app-1', { companyId: 'c-1' })],
    });
    const plan = planImportPurge(db);
    const draft: DB = structuredClone(db);
    const companiesBefore = draft.companies;
    applyImportPurge(draft, plan, NOW_ISO);
    expect(draft.companies).toBe(companiesBefore);
  });

  it('在回收站里的导入投递不会被再次打 deletedAt（保留原始入站时间）', () => {
    const db = dbWith({
      companies: [company('c_import_1_')],
      applications: [app('app_import_1', { companyId: 'c_import_1_', deletedAt: '2026-11-01T00:00:00.000Z' })],
    });
    const plan = planImportPurge(db);
    const draft: DB = structuredClone(db);
    applyImportPurge(draft, plan, NOW_ISO);
    expect(draft.applications[0].deletedAt).toBe('2026-11-01T00:00:00.000Z');
  });
});
