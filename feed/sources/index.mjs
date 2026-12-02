/**
 * feed/sources/index.mjs —— 源注册表。
 *
 * 两个消费者：
 * - `cli.mjs` 用 `SOURCES` / `getSource(id)` 决定这轮跑谁；
 * - `net.mjs` 用 `allEndpoints()` 做白名单 —— **网络层自己校验订阅清单**，
 *   而不是相信调用方「我只会请求清单里的地址」。
 *
 * 加一个新源 = 在这里 import 一行 + 往数组里加一项，别的地方不用改。
 *
 * 执行顺序即数组顺序：美团（纯 JSON、骨架对照组）→ 实习僧（PUA 字形 + 403 防御）
 * → Moka / 北森（招聘 SaaS 多租户情报源，链接给主页、不给岗位详情页）
 * → B站（大厂自建源，校招+实习双通道，链接是真实岗位详情页）
 * → 快手（校招+实习同接口，SPA hash 路由无真详情页，链接给主页）
 * → 小红书（大厂自建源，校招+实习双通道按 positionId 去重，history 路由真实详情页）。
 */

import * as meituan from './meituan.mjs';
import * as shixiseng from './shixiseng.mjs';
import * as moka from './moka.mjs';
import * as beisen from './beisen.mjs';
import * as bilibili from './bilibili.mjs';
import * as kuaishou from './kuaishou.mjs';
import * as xiaohongshu from './xiaohongshu.mjs';

/**
 * 已启用的源。顺序 = CLI 默认执行顺序。
 * 美团在前：它 intervalHours 更短（2 h），且是纯 JSON，出问题时先确认「骨头」没坏。
 * @type {Array<object>}
 */
export const SOURCES = [meituan, shixiseng, moka, beisen, bilibili, kuaishou, xiaohongshu];

/**
 * 按 id 取源。
 * @param {string} id
 * @returns {object|null}
 */
export function getSource(id) {
  if (!id) return null;
  return SOURCES.find((source) => source.id === id) ?? null;
}

/**
 * 所有源声明的端点并集（白名单的唯一数据源）。
 *
 * 返回**扁平**数组，每项带 `kind`：
 * - `kind: 'get'` —— `{ sourceId, urlPrefix, reason }`（GET 用前缀匹配，因为要带 query）；
 * - `kind: 'readOnly'` —— `{ sourceId, method, url, readOnly, reason }`（非 GET 用**精确相等**）。
 *
 * `sources` 参数只给测试注入假源用；生产永远不传。
 * @param {readonly Array<object>} [sources]
 * @returns {Array<object>}
 */
export function allEndpoints(sources = SOURCES) {
  const out = [];
  for (const source of sources ?? []) {
    for (const endpoint of source.endpoints ?? []) {
      out.push({
        kind: 'get',
        sourceId: source.id,
        urlPrefix: endpoint.urlPrefix,
        reason: endpoint.reason ?? '',
      });
    }
    for (const endpoint of source.readOnlyEndpoints ?? []) {
      out.push({
        kind: 'readOnly',
        sourceId: source.id,
        method: String(endpoint.method ?? '').toUpperCase(),
        url: endpoint.url,
        readOnly: endpoint.readOnly === true,
        reason: endpoint.reason ?? '',
      });
    }
  }
  return out;
}
