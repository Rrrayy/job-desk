/**
 * core/resume-gallery.mjs —— 模板库的组装逻辑（**全纯函数，不碰 IO**）。
 *
 * ## 两个正交轴
 *
 * ```
 * 内容骨架（方向）            壳（版式）
 *   target / sections          clean / modern / sidebar / onepage
 *   sectionTitles / terms
 * ```
 *
 * 模板 id 规则（全链路统一，server 与 web 都按这一条走）：
 *   · 单卡模式（view=direction）：`id = direction.key`
 *   · 矩阵模式（view=matrix）  ：`id = `${direction.key}.${layout.key}``
 *
 * ## 缩略图必须与真实导出同源
 *
 * `buildThumb` 只做三件事：取 markdown → `parseResume` → `renderLayoutParts`。
 * 与「我的简历」导出走的是**同一段渲染代码**，所以缩略图不会说谎；
 * 唯一不同的是 markdown 来自示例画像（mode=sample）还是用户画像（mode=profile）。
 *
 * ## 写盘在哪
 *
 * 这里**不写**。套用模板只返回 markdown + warnings，落库由 server 调 `addResume`。
 * 写入口只有一处，错误码（409 上限）才有唯一的归属。
 */

import { RESUME_LAYOUTS, findLayout, isKnownLayout, parseResume, renderLayoutParts, recommendLayout } from './resume-layouts.mjs';
import { sampleMarkdownForDirection, SAMPLE_PROFILE } from './resume-samples.mjs';
import {
  RESUME_DIRECTION_FAMILIES,
  RESUME_DIRECTIONS,
  buildTemplate,
  renderDirectionResume,
  resolveDirection,
} from './resume-templates.mjs';

/** 支持的视图：单卡（12 张）/ 矩阵（48 张）。 */
export const GALLERY_VIEWS = ['direction', 'matrix'];
/** 支持的缩略图模式：示例骨架 / 我的内容。 */
export const THUMB_MODES = ['sample', 'profile'];

/** 族 → 中文组名（只用于界面分组，不影响内容）。 */
function familyLabel(key) {
  return RESUME_DIRECTION_FAMILIES.find((item) => item.key === key)?.label ?? key;
}

/** 一页装得下吗：沿用 `recommendLayout` 同一套启发式，避免两处口径打架。 */
function estimatePages(model, chars) {
  const entries = model.sections.reduce((sum, section) => sum + section.items.length, 0);
  return entries >= 6 || chars > 1400 ? 2 : 1;
}

/** 缩略图 html：`<style>` + body 片段，可以直接塞进 shadow root。 */
function thumbHtml(parts) {
  return `<style>${parts.css}</style>\n${parts.body}`;
}

/** 版式回落信息：非法 key 一律回落 clean，并给一句人话。 */
function resolveLayoutInput(raw, fallbackKey = 'clean') {
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  const key = text || fallbackKey;
  const layout = findLayout(key);
  const fallback = Boolean(text) && !isKnownLayout(text);
  const warnings = fallback ? [`版式 ${text} 不认识，已回落 ${layout.label}`] : [];
  return { layout, fallback, warnings };
}

/**
 * 一张缩略图。
 *
 * @param {{direction: string|object, layout?: string, mode?: string, profile?: object|null}} input
 * @returns {{direction:string, label:string, layout:string, mode:string, html:string, meta:object, fallback:boolean, warnings:string[]}}
 */
export function buildThumb({ direction, layout, mode = 'sample', profile = null } = {}) {
  const dir = typeof direction === 'string' ? resolveDirection(direction) : direction;
  if (!dir || !dir.key) throw new Error('未知方向：（空）');

  const thumbMode = String(mode ?? 'sample').trim() || 'sample';
  if (!THUMB_MODES.includes(thumbMode)) throw new Error(`不认识的模式：${thumbMode}（只能是 sample 或 profile）`);
  if (thumbMode === 'profile' && !profile) {
    // 不悄悄回退到示例：那会让人以为看到的是自己的内容
    throw new Error('还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份');
  }

  const { layout: picked, fallback, warnings } = resolveLayoutInput(layout, dir.defaultLayout ?? 'clean');

  const markdown = thumbMode === 'profile'
    ? renderDirectionResume(profile, dir).markdown
    : sampleMarkdownForDirection(dir);

  const model = parseResume(markdown);
  const parts = renderLayoutParts(model, picked.key);
  const entries = model.sections.reduce((sum, section) => sum + section.items.length, 0);

  return {
    direction: dir.key,
    label: dir.label,
    layout: picked.key,
    mode: thumbMode,
    html: thumbHtml(parts),
    fallback,
    warnings,
    meta: {
      chars: markdown.length,
      entries,
      estimatePages: estimatePages(model, markdown.length),
      headings: model.sections.map((section) => section.heading),
    },
  };
}

/** 已存草稿的索引：id → { edited, stale, updatedAt }。只读，不写。 */
function storedIndex(stored) {
  const map = new Map();
  for (const item of stored ?? []) {
    if (!item || typeof item.id !== 'string') continue;
    map.set(item.id, {
      edited: Boolean(item.edited),
      stale: Boolean(item.stale),
      updatedAt: item.updatedAt ?? '',
    });
  }
  return map;
}

/**
 * 模板库清单。
 *
 * @param {object} input
 * @param {object[]} [input.directions] 方向清单（默认 12 个）
 * @param {object[]} [input.layouts]    版式清单（默认 4 个）
 * @param {object|null} [input.profile] 画像；没有时 readiness=null、profileReady=false
 * @param {object[]} [input.stored]     `templates.json` 里的方向草稿（只读）
 * @param {'direction'|'matrix'} [input.view]
 * @param {string} [input.layout]       强制所有卡用这个版式（`?layout=` 深链/对比用；空串=各方向自己的 defaultLayout）
 * @param {boolean} [input.withThumbs]
 * @param {Date} [input.now]
 */
export function buildGallery({
  directions = RESUME_DIRECTIONS,
  layouts = RESUME_LAYOUTS,
  profile = null,
  stored = [],
  view = 'direction',
  layout = '',
  withThumbs = true,
  now = new Date(),
} = {}) {
  const mode = String(view ?? 'direction').trim() || 'direction';
  if (!GALLERY_VIEWS.includes(mode)) throw new Error(`不认识的视图：${mode}（只能是 direction 或 matrix）`);

  const layoutList = (layouts ?? RESUME_LAYOUTS).map((item) => ({
    key: item.key,
    label: item.label,
    atsSafe: item.atsSafe,
    columns: item.columns,
  }));
  const layoutKeys = layoutList.map((item) => item.key);
  const storedMap = storedIndex(stored);
  const profileReady = Boolean(profile);
  // `?layout=` 强制换壳：非法值回落到第一个版式（不报错，与 thumb 同一套口径）
  const forcedLayout = String(layout ?? '').trim() ? resolveLayoutInput(layout, layoutKeys[0] ?? 'clean').layout.key : '';

  const cards = [];
  const thumbs = {};

  for (const direction of directions) {
    const defaultLayout = direction.defaultLayout && layoutKeys.includes(direction.defaultLayout)
      ? direction.defaultLayout
      : layoutKeys[0] ?? 'clean';

    // readiness / stored 只在单卡模式算一次 —— 矩阵模式同一方向 4 张卡共享
    let readiness = null;
    if (profileReady) {
      try {
        const relevance = buildTemplate(profile, direction.key, { now }).relevance;
        readiness = {
          hits: relevance.hits,
          total: relevance.total,
          ready: relevance.hits > 0,
          words: relevance.words ?? [],
          // R4：没素材也允许套用，但必须明说，避免用户以为生成了对口内容
          notice: relevance.hits > 0 ? '' : '这个方向在你的画像里素材较少，套用后会偏空 —— 先补一个相关项目更稳。',
        };
      } catch {
        readiness = null;
      }
    }
    const saved = storedMap.get(direction.key) ?? { edited: false, stale: false, updatedAt: '' };

    const cardLayouts = mode === 'matrix' ? layoutKeys : [forcedLayout || defaultLayout];
    for (const layoutKey of cardLayouts) {
      const id = mode === 'matrix' ? `${direction.key}.${layoutKey}` : direction.key;
      cards.push({
        id,
        key: direction.key,
        family: direction.family ?? '',
        groupLabel: familyLabel(direction.family),
        order: direction.order ?? 0,
        label: direction.label,
        short: direction.short ?? direction.target,
        probe: direction.probe ?? '',
        target: direction.target,
        defaultLayout,
        layout: layoutKey,
        layouts: mode === 'matrix' ? [layoutKey] : layoutKeys,
        searchTags: direction.searchTags ?? [],
        sections: direction.sections ?? [],
        readiness,
        stored: saved,
      });

      if (withThumbs) {
        if (mode === 'matrix') {
          // 48 张缩略图不一次性下发（48 × ~9KB）：给个 lazy 标记，前端逐张拉
          thumbs[id] = { layout: layoutKey, html: '', lazy: true };
        } else {
          const thumb = buildThumb({ direction, layout: layoutKey, mode: 'sample' });
          thumbs[id] = {
            layout: thumb.layout,
            html: thumb.html,
            chars: thumb.meta.chars,
            entries: thumb.meta.entries,
            estimatePages: thumb.meta.estimatePages,
            headings: thumb.meta.headings,
          };
        }
      }
    }
  }

  return {
    profileReady,
    generatedAt: now.toISOString(),
    view: mode,
    count: cards.length,
    layouts: layoutList,
    families: RESUME_DIRECTION_FAMILIES.map(({ key, label }) => ({ key, label })),
    directions: cards,
    thumbs,
  };
}

/**
 * 「用这个模板」的前半步：生成 markdown + warnings。**不写盘**。
 *
 * @param {{profile: object, directionKey: string, layout?: string, title?: string}} input
 */
export function applyTemplate({ profile, directionKey, layout, title } = {}) {
  if (!profile) throw new Error('还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份');
  const direction = resolveDirection(directionKey);
  const { layout: picked, fallback, warnings } = resolveLayoutInput(layout, direction.defaultLayout ?? 'clean');

  const rendered = renderDirectionResume(profile, direction);
  const defaultTitle = `${direction.label.replace(/模板$/, '').trim()}`.trim();
  const finalTitle = String(title ?? '').trim() || defaultTitle || `${direction.target}简历`;

  return {
    direction: direction.key,
    directionLabel: direction.label,
    layout: picked.key,
    layoutFallback: fallback,
    title: finalTitle,
    markdown: rendered.markdown,
    keptProjects: rendered.keptProjects,
    bullets: rendered.bullets,
    warnings: [...warnings, ...(rendered.notice ? [rendered.notice] : [])],
  };
}

/**
 * 「预览我的内容」用的推荐版式：把 `recommendLayout` 包一层，让前端不用自己判。
 * 内容偏多时顺手提示「1 页装不下，可选『紧凑一页』」。
 */
export function suggestLayout(markdown) {
  const model = parseResume(markdown ?? '');
  const pick = recommendLayout(model);
  return { key: pick.key, reason: pick.reason };
}

/** 示例画像（server 与测试都从这里取，避免前端/服务端各抄一份假数据）。 */
export { SAMPLE_PROFILE };
