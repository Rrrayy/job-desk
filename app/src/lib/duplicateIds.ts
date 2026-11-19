/**
 * 重复 application id 的**检测**（Q6）。
 *
 * 为什么需要检测：`validateV2` 只对 `pluginStorage` 去重，**不碰 `applications`**；
 * 而 `merge.ts` 导入时原样保留 incoming `id`。于是「导出 → 导入」往返一次，
 * 重复 id 会原样传播下去，并且在任何界面上都看不出来 —— 用户只会觉得
 * 「某条记录怎么改完又变回去了」。
 *
 * ★ 这个模块只做一件事：**把问题显示出来**。产品裁定是「判断权留给用户」：
 *
 *   1. 不在 `validateV2` 里加检查 —— 它在启动路径上（`storage.ts` 的 readDB 直接用），
 *      `ok:false` 会把人送进失败页，四个出口里只剩「空数据进入」，等于锁死用户；
 *   2. 不在 `validateImport` 里拒绝 —— `merge.ts` 原样保留 incoming id，
 *      一旦拒绝，用户就**导不回自己的备份**，而导出 JSON 是唯一完整恢复通道；
 *   3. **不去重、不改 id、不静默修复** —— 改哪个、留哪个只有用户知道，
 *      自动改 id 会让「投递 ↔ 面试 ↔ 提醒」的引用悄悄断掉。
 *
 * 所以这里唯一被允许的动作是「数出来给人看」。
 */

import type { DB } from '../types';

/**
 * 返回重复出现的 application id（每个 id 只出现一次，保持首次重复出现的顺序）。
 *
 * 判定是**纯 id 相等**：不做规范化、不看内容是否相同 —— 内容相同的两条不同 id
 * 是合法数据（同一家公司投了两个岗位很常见），不该被算成重复。
 *
 * @param db 只读 `applications`，所以传整个 DB 或只传这一张表都行
 * @returns 重复 id 列表；空数组 = 没有重复
 */
export function duplicateIdsOf(db: Pick<DB, 'applications'>): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const app of db.applications) {
    if (seen.has(app.id)) duplicated.add(app.id);
    else seen.add(app.id);
  }
  return [...duplicated];
}
