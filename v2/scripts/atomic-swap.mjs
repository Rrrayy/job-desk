/**
 * scripts/atomic-swap.mjs —— 原子替换目录。
 *
 * 场景：便携版要在「应用可能正在运行」的情况下重新打包。
 * 直接 `rmSync(旧目录)` 再写新的，一旦中途失败（Windows 锁住 node.exe），
 * 用户手里就只剩一个残缺目录，而桌面快捷方式正指着它 —— 双击没反应且没有任何报错。
 *
 * 正确做法：新版本先在暂存目录建好并冒烟，然后
 *   1. 旧目录 → 备份名（这句可能因文件被占用而失败）
 *   2. 暂存目录 → 正式名
 *   3. 删备份
 * 任何一步失败都要保证**正式目录回到可用状态**：
 *   · 第 1 步就失败 → 正式目录根本没动，什么都别做
 *   · 第 2 步失败 → 把备份改回正式名
 */

import { existsSync, renameSync, rmSync } from 'node:fs';

/**
 * 用 staging 替换 target。失败时保证 target 仍是替换前的内容。
 *
 * @param {string} staging 已构建好的新目录
 * @param {string} target  正式目录
 * @param {string} backup  备份名（临时用，结束后删除）
 * @param {{ rename?: Function, rm?: Function, exists?: Function }} [deps]
 *        可注入文件系统操作 —— 「挪走旧目录后替换失败」这条分支在真实 Windows 上
 *        很难稳定复现（把文件重命名成目录名居然会成功），只能靠注入来测。
 * @returns {{ ok: true } | { ok: false, error: Error, moved: boolean }}
 */
export function atomicSwap(staging, target, backup, deps = {}) {
  const rename = deps.rename ?? renameSync;
  const remove = deps.rm ?? rmSync;
  const exists = deps.exists ?? existsSync;

  if (!exists(staging)) {
    return { ok: false, error: new Error(`暂存目录不存在：${staging}`), moved: false };
  }

  // 清掉上一次失败留下的备份，避免拿它当「旧版本」恢复
  remove(backup, { recursive: true, force: true });

  let moved = false;
  try {
    if (exists(target)) {
      rename(target, backup);
      moved = true; // 从这一刻起 target 不存在，失败必须靠 backup 恢复
    }
    rename(staging, target);
  } catch (error) {
    // 只有「旧目录真的被挪走」时才需要恢复。
    // 否则旧目录还在原地，乱删反而会毁掉唯一可用的版本（这个坑踩过）。
    if (moved) {
      try {
        remove(target, { recursive: true, force: true });
        rename(backup, target);
      } catch {
        /* 恢复也失败：尽力而为，错误一并往上抛 */
      }
    }
    return { ok: false, error, moved };
  }
	try{
		remove(backup,{recursive:true,force:true}); // 新版本已就位，旧文件被占用时保留待清理的备份。
	}catch{
		return {ok:true,backupRetained:true}; // 清理可能已删除部分旧文件，回滚会破坏可用版本。
	}
	return {ok:true}; // 正式目录已切换。
}
