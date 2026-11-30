/**
 * 撤销栈的数据形状：`Undo` 联合类型 + `UndoEntry` + 栈深上限。
 *
 * 为什么单独一个文件：`Undo` 的每个 kind 都由 `store/performUndo.ts` 的 switch 消费，
 * 两者**必须在同一次提交里搬动** —— 类型在 A 处、分支在 B 处，一旦错配就是
 * 「撤销点了没反应 / 撤错了东西」，而这种错配**不会有任何测试红**（编译期 Typed 联合
 * 只在 switch 穷尽性上帮你，运行时的错配是静默的）。放在一起，改动的人至少会看见对方。
 *
 * 本文件**只有类型与常量，零运行时副作用**（`import type` 全部擦除），
 * 所以搬出来不改变产物字节数。
 */

import type { DB, OfferDecision, OfferDetail } from '../types';
import type { StatusUndo } from '../lib/rules';
import type { QuestionBatchUndo, QuestionEditUndo } from '../lib/interview';
import type { ResumeSlice } from '../resume/versions';
import type { BindUndo } from '../resume/bind';
import type { AiUndo } from '../ai/types';
import type { SyncUndo } from '../lib/sync/types';

/** 一次可撤销的操作。v0.2 起不再只有状态变更，v0.4.1 起加入「删除投递」 */
export type Undo =
  | { kind: 'status'; status: StatusUndo }
  /** v0.5：软删除后只需按 id 把标记清掉 —— 面试/备注本来就没被动过 */
  | { kind: 'delete'; appId: string }
  /** v0.5：导入合并。整库快照回滚是这里唯一允许的「整库级」撤销 ——
   *  因为导入本身就是一次全库级操作，按条撤销没有意义 */
  | { kind: 'import'; previous: DB }
  | { kind: 'sync'; sync: SyncUndo }
  /** v0.8：接受 AI 建议（目标写入 + 状态翻转一体回退，见 ai/suggestions.revertAi） */
  | { kind: 'ai'; ai: AiUndo }
  /** v0.9 / T-QB：题库行内编辑（只回退被改字段，不碰复习调度） */
  | { kind: 'question'; question: QuestionEditUndo }
  /** v0.9 / T-QB：快记一次落库（面经壳 + 一批题，⌘Z 整批回退） */
  | { kind: 'batch'; batch: QuestionBatchUndo }
  /**
   * v0.9 / T05：简历与版本的结构操作。
   * 只回滚三块（resumes / resumeVersions / defaultResumeVersionId）——
   * 删一个版本不该把「刚记的一场面试」一起撤掉。
   */
  | { kind: 'resume'; resume: ResumeSlice }
  /**
   * v0.9.1 / R-RES-9：绑定 / 改绑 / 归类旧数据。
   * 只回退一条投递的**四个绑定字段**（versionId / version / bindLog / updatedAt）——
   * 撤销一次绑定不该把「绑定之后用户又改了状态」一起退回去。
   */
  | { kind: 'bind'; bind: BindUndo }
  /**
   * v1.0 / D-10：批量放弃是「N 条状态变更」，但**只能有一个撤销点** ——
   * 循环 changeStatus 会得到 N 个撤销点，一次 ⌘Z 只回滚 1 条，那不叫撤销。
   */
  | { kind: 'multiStatus'; entries: StatusUndo[] }
  /** v1.0：Offer 详情改写。只回退那一条投递的 `offer` 字段，不碰状态与时间线 */
  | { kind: 'offer'; appId: string; previous: OfferDetail | null }
  /** v1.0：决策改写（全局单例，previous = null 表示撤销后「还没记」） */
  | { kind: 'decision'; previous: OfferDecision | null };

/** 撤销栈里的一格：撤销动作 + 给用户看的名字 +（可选）重做动作 */
export interface UndoEntry {
  label: string;
  undo: Undo;
  /** 同步合并无法重放（当时确认过的合并计划已经消费掉了），留空即「不可重做」 */
  redo?: () => void;
}

/** 撤销栈深度：10 步足够覆盖「手滑连点」，全部是字段级快照，不占内存 */
export const UNDO_LIMIT = 10;

/**
 * 入栈并保持深度上限：**超出时丢最老的那条**。
 *
 * 这几行原本长在 `App.pushUndo` 里，抽出来的唯一理由是「栈深上界」需要一个
 * 能直接断言的入口 —— 在测试里照抄一遍 `splice` 等于自证（我抄错了它也过）。
 * 行为与搬出来之前逐字一致，没有顺手改任何东西。
 */
export function pushUndoEntry(stack: UndoEntry[], entry: UndoEntry): void {
  stack.push(entry);
  if (stack.length > UNDO_LIMIT) stack.splice(0, stack.length - UNDO_LIMIT);
}
