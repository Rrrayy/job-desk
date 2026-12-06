import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  GALLERY_VIEWS,
  THUMB_MODES,
  applyTemplate,
  buildGallery,
  buildThumb,
  suggestLayout,
} from '../core/resume-gallery.mjs';
import { RESUME_DIRECTIONS } from '../core/resume-templates.mjs';
import { RESUME_LAYOUTS, findLayout, parseResume, renderLayout } from '../core/resume-layouts.mjs';
import { SAMPLE_PROFILE, sampleMarkdownForDirection } from '../core/resume-samples.mjs';

/**
 * 模板库的纯函数层。
 *
 * 三件必须钉住的事：
 *   ① 48 个「方向 × 版式」组合全部能出图，且 html 是「<style> + body」形态；
 *   ② 缩略图与真实导出**同一条渲染路径**（renderLayoutParts 拼回必须字节相等）；
 *   ③ 全是纯函数：同一个入参两次调用字节相等，不打时钟、不读文件。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

const FIXED_NOW = new Date('2026-12-05T12:00:00.000Z');

const PROFILE = {
  name: '示例同学',
  skills: ['C++17/20', 'Linux', 'epoll', 'Java', 'JVM', 'Spring Boot', 'Go', 'goroutine', 'Kubernetes', 'Python', 'LLM', 'RAG', 'Vue', 'TypeScript', 'Pytest', 'JMeter'],
  projects: [
    { name: '轻量 RPC 框架', stack: ['C++'], bullets: ['基于 epoll 的事件循环，处理 TCP 粘包', '实现服务发现与一致性哈希'] },
    { name: '订单交易服务', stack: ['Java', 'Spring Boot'], bullets: ['JVM 调优把 Full GC 从 1.2s 降到 180ms'] },
    { name: '前端看板', stack: ['Vue', 'TypeScript'], bullets: ['组件化 + 虚拟列表，万级数据不掉帧'] },
  ],
  contact: { email: 'a@example.com', phone: '13800138000', school: '示例大学', graduation: '2028-06', city: '南京' },
};

test('48 个「方向 × 版式」组合全部能出缩略图，一个都不许抛', () => {
  let count = 0;
  for (const direction of RESUME_DIRECTIONS) {
    for (const layout of RESUME_LAYOUTS) {
      const thumb = buildThumb({ direction, layout: layout.key });
      count += 1;

      assert.equal(thumb.direction, direction.key);
      assert.equal(thumb.layout, layout.key);
      assert.equal(thumb.mode, 'sample');
      assert.equal(thumb.fallback, false);

      // 缩略图 html 必须能直接塞进 shadow root：<style> 打头，body 片段在里
      assert.match(thumb.html, /^<style>/, `${direction.key}.${layout.key} 要以 <style> 开头`);
      assert.match(thumb.html, /@page/, 'CSS 里要有 A4 的 @page');
      assert.match(thumb.html, /<\/style>\n<div class="/, 'CSS 之后要跟 body 片段');
      assert.match(thumb.html, /layout-|class="resume|class="modern|class="layout/, '要真的渲染了内容');

      // 元信息：字数、条目、页数估算、章节标题
      assert.ok(thumb.meta.chars > 300, `${direction.key}.${layout.key} 内容太少：${thumb.meta.chars}`);
      assert.ok(thumb.meta.entries > 0, `${direction.key}.${layout.key} 没有任何条目`);
      assert.ok([1, 2].includes(thumb.meta.estimatePages));
      assert.ok(thumb.meta.headings.length >= 3, `${direction.key} 章节太少`);
    }
  }
  assert.equal(count, 48, '数据层永远是 12 × 4 = 48 个合法组合');
});

test('缩略图与真实导出同源：renderLayoutParts 拆开再拼回，与 renderLayout 字节相等', () => {
  const markdown = sampleMarkdownForDirection('cpp');
  const model = parseResume(markdown);

  for (const layout of RESUME_LAYOUTS) {
    const full = renderLayout(model, layout.key, { title: '简历' });
    const thumb = buildThumb({ direction: 'cpp', layout: layout.key });

    // 缩略图里就是 renderLayout 的 <style> 与 <body> 两段，一字不差
    const css = /<style>([\s\S]*)<\/style>/.exec(full)?.[1] ?? '';
    const body = /<body class="layout-[a-z]+">\n([\s\S]*)\n<\/body>/.exec(full)?.[1] ?? '';
    assert.ok(css.length > 0 && body.length > 0);
    assert.equal(thumb.html, `<style>${css}</style>\n${body}`, `${layout.key} 缩略图必须与整份导出同源`);
  }
});

test('确定性：同一个入参两次调用字节相等（缩略图不会每次刷新都变）', () => {
  const first = buildThumb({ direction: 'llm', layout: 'modern' });
  const second = buildThumb({ direction: 'llm', layout: 'modern' });
  assert.equal(first.html, second.html);
  assert.deepEqual(first.meta, second.meta);

  const galleryA = buildGallery({ now: FIXED_NOW });
  const galleryB = buildGallery({ now: FIXED_NOW });
  assert.deepEqual(galleryA, galleryB);

  // 示例 markdown 也不许带时间戳
  assert.equal(sampleMarkdownForDirection('llm'), sampleMarkdownForDirection('llm'));
});

test('mode=profile 用夹具画像、无画像抛明确错误（不悄悄换成示例）', () => {
  const profileThumb = buildThumb({ direction: 'backend', mode: 'profile', profile: PROFILE });
  assert.match(profileThumb.html, /示例同学/, '要用画像里的姓名');
  assert.doesNotMatch(profileThumb.html, /样例同学/, '不能拿示例画像冒充');

  assert.throws(() => buildThumb({ direction: 'backend', mode: 'profile' }), /还没有画像/);
  assert.throws(() => buildThumb({ direction: 'backend', mode: '乱写' }), /不认识的模式/);
  assert.throws(() => buildThumb({ direction: '没有这个方向' }), /未知方向/);
});

test('版式非法：回落 clean 并给一句人话，不抛不 404', () => {
  const thumb = buildThumb({ direction: 'cpp', layout: '不存在的版式' });
  assert.equal(thumb.layout, 'clean');
  assert.equal(thumb.fallback, true);
  assert.ok(thumb.warnings.some((text) => /不认识/.test(text)));

  // 老 key 属于正常映射，不该被当成「不认识」
  const legacy = buildThumb({ direction: 'cpp', layout: 'showcase' });
  assert.equal(legacy.layout, 'sidebar');
  assert.equal(legacy.fallback, false);
});

test('gallery：单卡模式 12 张，矩阵模式 48 张，id 规则唯一', () => {
  const single = buildGallery({ now: FIXED_NOW });
  assert.equal(single.view, 'direction');
  assert.equal(single.count, 12);
  assert.equal(GALLERY_VIEWS.includes(single.view), true);
  assert.deepEqual(single.directions.map((card) => card.id), RESUME_DIRECTIONS.map((item) => item.key));
  assert.equal(Object.keys(single.thumbs).length, 12);

  const matrix = buildGallery({ view: 'matrix', now: FIXED_NOW });
  assert.equal(matrix.count, 48);
  assert.equal(new Set(matrix.directions.map((card) => card.id)).size, 48);
  assert.ok(matrix.directions.every((card) => card.id === `${card.key}.${card.layout}`));
  assert.ok(Object.values(matrix.thumbs).every((thumb) => thumb.html === '' && thumb.lazy === true));

  assert.throws(() => buildGallery({ view: '乱写的视图', now: FIXED_NOW }), /不认识的视图/);
});

test('gallery：readiness 只在有画像时给；没画像时卡照出（模板库不依赖模型）', () => {
  const noProfile = buildGallery({ now: FIXED_NOW });
  assert.equal(noProfile.profileReady, false);
  assert.ok(noProfile.directions.every((card) => card.readiness === null));
  assert.equal(noProfile.directions.length, 12);

  const withProfile = buildGallery({ profile: PROFILE, now: FIXED_NOW });
  assert.equal(withProfile.profileReady, true);
  const backend = withProfile.directions.find((card) => card.id === 'backend');
  assert.ok(backend.readiness.hits > 0);
  assert.equal(backend.readiness.ready, true);
  assert.equal(backend.readiness.notice, '');

  const security = withProfile.directions.find((card) => card.id === 'security');
  assert.equal(security.readiness.ready, false);
  assert.match(security.readiness.notice, /素材较少/, 'R4：允许套用，但必须明说素材少');
});

test('gallery：stored 只影响「你改过这份」标记，不改变生成内容', () => {
  const stored = [{ id: 'cpp', markdown: '# 我改过的', edited: true, bullets: 1, updatedAt: '2026-12-04T10:00:00.000Z' }];
  const gallery = buildGallery({ stored, now: FIXED_NOW });
  const cpp = gallery.directions.find((card) => card.id === 'cpp');
  assert.equal(cpp.stored.edited, true);
  assert.equal(cpp.stored.updatedAt, '2026-12-04T10:00:00.000Z');
  // 缩略图仍然是示例骨架，不拿用户手改内容去当「模板」
  assert.equal(cpp.label, findDirectionLabel('cpp'));
});

function findDirectionLabel(key) {
  return RESUME_DIRECTIONS.find((item) => item.key === key)?.label ?? '';
}

test('applyTemplate：返回 markdown + warnings，纯函数不写盘', () => {
  const applied = applyTemplate({ profile: PROFILE, directionKey: 'cpp' });
  assert.equal(applied.direction, 'cpp');
  assert.equal(applied.layout, 'clean', '没指定版式就用方向的 defaultLayout');
  assert.equal(applied.title, 'C++ 开发', '标题去掉「模板」二字');
  assert.match(applied.markdown, /C\+\+ 后端开发工程师/);
  assert.ok(applied.bullets > 0);
  assert.deepEqual(applied.warnings, []);

  // 两次调用字节相等
  assert.equal(applyTemplate({ profile: PROFILE, directionKey: 'cpp' }).markdown, applied.markdown);

  // 版式非法 → 回落 + warning
  const bad = applyTemplate({ profile: PROFILE, directionKey: 'cpp', layout: '乱写' });
  assert.equal(bad.layout, 'clean');
  assert.ok(bad.warnings.some((text) => /不认识/.test(text)));

  assert.throws(() => applyTemplate({ profile: null, directionKey: 'cpp' }), /还没有画像/);
  assert.throws(() => applyTemplate({ profile: PROFILE, directionKey: 'nope' }), /未知方向/);
});

test('applyTemplate：画像里没料的方向也允许套用，但 notice 必须透出', () => {
  const thin = { name: '甲', skills: ['C++'], projects: [{ name: 'RPC', stack: ['C++'], bullets: ['实现服务发现与接口封装'] }] };
  const applied = applyTemplate({ profile: thin, directionKey: 'security' });
  assert.ok(applied.markdown.length > 0, '不能因为没料就返回空简历');
  assert.match(applied.warnings.join(' '), /没有「安全模板」相关的项目/);
});

test('suggestLayout：内容多时推荐一页版，内容少时推荐单栏', () => {
  const small = suggestLayout(sampleMarkdownForDirection('cpp'));
  assert.equal(small.key, 'clean');

  const big = suggestLayout(`${sampleMarkdownForDirection('cpp')}\n\n## 实习经历\n### 甲\n- 一\n### 乙\n- 二\n### 丙\n- 三\n### 丁\n- 四`);
  assert.equal(big.key, 'onepage');
  assert.match(big.reason, /溢到第二页/);
});

test('core/ 不许 import 任何 IO（模板库纯函数层的铁律）', () => {
  for (const name of ['resume-gallery.mjs', 'resume-samples.mjs', 'resume-templates.mjs', 'resume-layouts.mjs']) {
    const source = readFileSync(join(HERE, '..', 'core', name), 'utf8');
    const imports = [...source.matchAll(/^import[\s\S]*?from\s+'([^']+)'/gm)].map((match) => match[1]);
    for (const spec of imports) {
      assert.ok(!spec.startsWith('node:'), `${name} 引了 IO 模块 ${spec} —— core/ 只能有纯函数`);
      assert.ok(!spec.startsWith('http'), `${name} 引了网络模块 ${spec}`);
    }
    assert.doesNotMatch(source, /Math\.random\(/, `${name} 不许用随机数（缩略图必须确定性）`);
  }

  // 缩略图这条链上的两个模块必须完全不看时钟：
  // 时间只能作为「可注入参数的默认值」出现，函数体里自己取当前时间就不可复现了。
  for (const name of ['resume-gallery.mjs', 'resume-samples.mjs']) {
    const source = readFileSync(join(HERE, '..', 'core', name), 'utf8');
    const withoutDefaults = source.replace(/now\s*=\s*new Date\(\)/g, 'now = /* 注入 */');
    assert.doesNotMatch(withoutDefaults, /new Date\(\)/, `${name} 函数体里不许自己取当前时间`);
    assert.doesNotMatch(withoutDefaults, /Date\.now\(\)/, `${name} 函数体里不许取时间戳`);
  }

  assert.deepEqual(THUMB_MODES, ['sample', 'profile']);
  assert.ok(SAMPLE_PROFILE.projects.length >= 10, '示例画像要覆盖 12 个方向');
});
