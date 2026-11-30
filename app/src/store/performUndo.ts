/**
 * 撤销的**唯一执行点**：按影响面回退，绝不整库回滚。
 *
 * 这里是 `Undo` 全部 kind 的唯一消费者 —— 每加一个 kind（U4 要加第 13 种），
 * 必须同时改 `store/undo.ts` 的联合类型与本文件的 switch，两边一起改才不会静默错配。
 *
 * `mutate` 由调用方注入（App 传自己的 clone-写库闭包；测试传一个直写草稿的函数），
 * 好处是这里只依赖「给我一个可改的 draft」，不认识 React、不认识 localStorage。
 *
 * 12 个分支的顺序与内容从 `App.tsx` 原样搬过来，**一个字符都没改** ——
 * 搬的是位置，不是逻辑。
 */

import type { DB } from '../types';
import { revertStatusChange } from '../lib/rules';
import { revertQuestionBatch, revertQuestionEdit } from '../lib/interview';
import { applyResumeSlice } from '../resume/versions';
import { revertBind } from '../resume/bind';
import { revertAi } from '../ai/suggestions';
import { revertSync } from '../lib/sync/engine';
import type { UndoEntry } from './undo';

/** 写库配方：拿到一个可改的 draft（调用方负责 clone 与持久化） */
export type MutateFn = (recipe: (draft: DB) => void) => void;

/**
 * 执行一次撤销。
 *
 * 注意每个分支只碰**自己那份字段**：
 * - `delete` 只清 `deletedAt`，面试/备注本来就没被动过（软删除）；
 * - `import` 是唯一的整库级回滚（导入本身就是全库级操作）；
 * - `offer` / `decision` 只回退那一个字段，不碰状态与时间线。
 * 「撤过头」的 bug 只会被「未受影响字段一字不变」这类断言抓住，改这里请连带看测试。
 */
export function performUndo(entry: UndoEntry, mutate: MutateFn): void {
  const undo = entry.undo;
  mutate((draft) => {
    if (undo.kind === 'status') revertStatusChange(draft, undo.status);
    else if (undo.kind === 'delete') {
      draft.applications = draft.applications.map((app) =>
        app.id === undo.appId ? { ...app, deletedAt: null } : app,
      );
    } else if (undo.kind === 'import') {
      // 整库恢复：导入这一次操作本来就是全库级的，按条撤销没有意义。
      // 先清空再赋值，保持 draft 的对象身份不变（mutate 依赖它被 recipe 改）
      Object.assign(draft, structuredClone(undo.previous));
    } else if (undo.kind === 'ai') revertAi(draft, undo.ai);
    else if (undo.kind === 'question') revertQuestionEdit(draft, undo.question);
    else if (undo.kind === 'batch') revertQuestionBatch(draft, undo.batch);
    else if (undo.kind === 'resume') applyResumeSlice(draft, undo.resume);
    else if (undo.kind === 'bind') revertBind(draft, undo.bind);
    else if (undo.kind === 'multiStatus') {
      // 逐条回滚：revertStatusChange 已经覆盖 status / 两个时间戳 / 挂的轮次 / 自动 note 五字段
      for (const entry of undo.entries) revertStatusChange(draft, entry);
    } else if (undo.kind === 'offer') {
      const target = draft.applications.find((app) => app.id === undo.appId);
      if (target) {
        if (undo.previous) target.offer = structuredClone(undo.previous);
        else delete target.offer;
      }
    } else if (undo.kind === 'decision') {
      if (undo.previous) draft.offerDecision = structuredClone(undo.previous);
      else delete draft.offerDecision;
    } else revertSync(draft, undo.sync);
  });
}
