import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 设计准则守卫。
 *
 * 这一层防的不是「写错」，而是「慢慢退回 AI 默认审美」：
 * 加点渐变、把所有容器都做成圆角卡片、给每个交互加 transition: all ——
 * 单次改动都看着无害，攒起来就变成又一个模板站。
 *
 * 规则来自两份公开准则：
 *   · anthropics/skills · frontend-design（避免模板化默认审美）
 *   · vercel-labs/web-interface-guidelines（可访问性底线）
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, '..', 'web');
const read = (name) => readFileSync(join(WEB, name), 'utf8');

test('不许 transition: all（Vercel 明确的反模式）', () => {
  const css = read('styles.css');
  assert.doesNotMatch(css, /transition:\s*all/, '要列出具体属性，否则会触发大量无用重排');
});

test('主体背景不许用装饰性渐变（模板感头号来源）', () => {
  const css = read('styles.css');
  assert.doesNotMatch(css, /radial-gradient|linear-gradient/, '纸面是纯色，渐变会立刻显得像生成的页面');
});

test('必须有可见焦点、减少动效、数字对齐', () => {
  const css = read('styles.css');
  assert.match(css, /:focus-visible/, '键盘用户需要看得见焦点');
  assert.match(css, /prefers-reduced-motion/, '要尊重系统的减少动效设置');
  assert.match(css, /font-variant-numeric:\s*tabular-nums/, '账本里的数字必须等宽对齐');
});

test('不许 outline: none 而没有替代焦点样式', () => {
  const css = read('styles.css');
  const kills = [...css.matchAll(/outline:\s*none/g)];
  if (!kills.length) return;

  // 允许「输入框不画环、由外层容器亮」这种写法 —— 但必须真的存在 :focus-within 替代，
  // 否则就是纯纯地把焦点指示抹掉了。
  assert.match(css, /:focus-within/, `有 ${kills.length} 处 outline: none，却没有 :focus-within 接管焦点`);
});

test('弹窗要有 overscroll-behavior，避免滚动穿透', () => {
  const css = read('styles.css');
  assert.match(css, /dialog[\s\S]{0,400}overscroll-behavior/, '弹窗滚动到底不该带着整页滚');
});

test('应用主题色与中性工作区背景保持一致', () => {
  const html = read('index.html');
  assert.match(html, /name="theme-color"/);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.theme_color.toLowerCase(), '#f7f8f5');
  assert.equal(manifest.background_color.toLowerCase(), '#f7f8f5');
});

test('视觉主色使用石墨与深松绿，避免回到通用蓝灰主题', () => {
  const css = read('styles.css');
  assert.match(css, /--paper-sunk:\s*#f7f8f5/i);
  assert.match(css, /--ink:\s*#252b28/i);
  assert.match(css, /--seal:\s*#176b55/i);
  assert.match(css, /--sans:[^;]*IBM Plex Sans/);
  assert.doesNotMatch(css, /#3559c7|#2949aa|#85a1ff|#9bb1ff/i);
	assert.doesNotMatch(css, /#dce5e0/i);
});

test('链接导航与按钮样式清除浏览器默认下划线', () => {
	const css = read('styles.css');
	const nav_rule = /\.nav-item\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
	const button_rule = /\.btn\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
	assert.match(nav_rule, /text-decoration:\s*none/);
	assert.match(button_rule, /text-decoration:\s*none/);
});

test('全局提示要能被读屏播报', () => {
  const js = read('app.js');
  assert.match(js, /aria-live/, 'toast 是异步反馈，没有 aria-live 读屏用户完全感知不到');
  assert.match(js, /role:\s*bad\s*\?\s*'alert'\s*:\s*'status'/);
});

test('图标按钮要有 aria-label', () => {
  const js = read('app.js');
  for (const match of js.matchAll(/class:\s*'icon-btn'[^}]*\}/g)) {
    assert.match(match[0], /aria-label/, `图标按钮缺少 aria-label：${match[0].slice(0, 60)}`);
  }
});

test('跳过导航链接：键盘第一下就能跳过侧栏', () => {
  const html = read('index.html');
  assert.match(html, /class="skip-link"/);
  assert.match(html, /href="#app"/);
});

test('书脊里不许塞长句（60px 宽放不下，会挤成几行小字）', () => {
  const js = read('app.js');
  const css = read('styles.css');

  // 书脊只有 60px，任何超过 8 个字的文本都会被折行挤成一坨。
  // 现在的做法：只放一个「本地」标记，详细数字和文件路径放到日报页的注脚里。
  assert.match(js, /local-mark/, '书脊底部应该只有一个短的本地标记');
  assert.match(js, /provenance/, '数据出处应该在页面底部（日报），而不是书脊');
  assert.doesNotMatch(js, /数据只在本地 · data\/events\.jsonl/, '这句长文案不该再出现在书脊里');
  assert.match(css, /\.provenance/, '注脚要有样式（线 + 小字）');
});

test('文案里不要用中点拼接元信息（模板痕迹）', () => {
  const js = read('app.js');
  // 允许注释里出现，允许个别必要场景；但成排的 join(' · ') 是模板痕迹
  const joins = [...js.matchAll(/join\(' · '\)/g)];
  assert.equal(joins.length, 0, `用 metaLine() 或全角空格代替中点拼接：找到 ${joins.length} 处`);
});
test('日历：格子样式必须挂在 .cal-cell 上，不能挂到 .cal-day（那只是日期数字）', () => {
  const css = read('styles.css');
  const js = read('app.js');

  // JS 的约定：按钮 = .cal-cell，日期数字 = .cal-day
  assert.match(js, /'cal-cell'/, 'JS 里格子用 cal-cell');
  assert.match(js, /class: 'cal-day'/, 'JS 里日期数字用 cal-day');

  // 格子级尺寸必须在 .cal-cell 上
  const cellRule = /\.cal-cell\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(cellRule, /min-height/, '.cal-cell 才是格子，尺寸写在这里');

  // .cal-day 只是数字：不许出现格子级属性
  const dayRule = /\.cal-day\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.doesNotMatch(
    dayRule,
    /min-height|border-right|flex-direction/,
    '.cal-day 是日期数字，挂上格子样式会把数字撑出格子（真踩过）',
  );
});
test('看板：泳道稳定、不折行，已投泳道可扩展并在窄屏回到单列', () => {
  const css = read('styles.css');
  const boardRule = /\.board\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

  // 不能用 auto-fit 自动折行：窄一点就会有一列被挤到第二行（真发生过）
  assert.doesNotMatch(boardRule, /grid-template-columns|auto-fit/, '看板不该用 grid 自动折行');
  assert.match(boardRule, /display:\s*flex/);
  assert.match(boardRule, /overflow-x:\s*auto/, '放不下时必须整块横向滚动，而不是撑破页面');

  // 列要有下限和上限：下限保证可读，上限避免三列时被拉得又宽又空
  const colRule = /\.col\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(colRule, /min-width:\s*\d+px/);
  assert.match(colRule, /max-width:\s*\d+px/);
  assert.match(colRule, /flex:\s*1 1 0/);

  assert.match(css, /\.col\[data-status="applied"\]\[data-columns="2"\]/, '已投超过阈值时要扩展到两列宽');
  assert.match(css, /\.col\[data-status="applied"\]\[data-columns="3"\]/, '已投达到较大数量时要扩展到三列宽');
  assert.match(css, /\.col-body\[data-columns="3"\][\s\S]*?grid-template-columns:\s*repeat\(3,/, '桌面已投泳道要实际呈现三列');
  assert.match(css, /@media\s*\(max-width:\s*640px\)[\s\S]*?\.col-body\[data-columns="3"\][\s\S]*?flex-direction:\s*column/, '窄屏已投记录恢复为单列');
  assert.match(css, /\.board-stage-select:focus-visible/, '键盘操作阶段选择器时必须显示焦点');
});

/* ------------------------- 模板库：缩略图纪律 ------------------------- */

/** 把 CSS 规则压成一行，方便按 `属性: 值` 断言（不必为每种空格写法写正则）。 */
const squash = (text) => String(text ?? '').replace(/[ \t\r\n]+/g, ' ');

test('缩略图是装饰：aria-hidden + pointer-events: none + 不挂事件', () => {
  const js = read('app.js');
  const css = read('styles.css');

  // JS：缩略图容器必须 aria-hidden（读屏用户不该被 12 份简历念一遍），
  // 并且里面没有任何 onclick —— 点击入口是外面那个 button
	assert.match(js,/class:'resume-thumb','aria-hidden':'true'/); // 读屏使用可见的编辑按钮。
	const markup=/function resumePaperThumb[^]*?^}/m.exec(js)?.[0]??''; // 缩略图容器本身是装饰。
	assert.doesNotMatch(markup,/onclick/); // 点击事件在外层按钮。
	const thumb_rule=/\.resume-thumb\s*\{([^}]*)\}/.exec(css)?.[1]??''; // 读取真实纸面容器样式。
	assert.match(thumb_rule,/overflow:\s*hidden/); // 裁切放不下的边缘。
	const frame_rule=/\.resume-thumb iframe\s*\{([^}]*)\}/.exec(css)?.[1]??''; // 同一个 A4 页面缩小展示。
	assert.match(frame_rule,/width:\s*794px.*height:\s*1123px/); // 维持 A4 比例。
	assert.match(frame_rule,/pointer-events:\s*none/); // 不阻挡外层按钮。
	assert.match(frame_rule,/zoom:/); // 整体缩放真实纸面。
});

test('模板库不做「卡片堆」审美：无渐变、无 transition: all、卡片不圆角不阴影', () => {
  const css = read('styles.css');
  assert.doesNotMatch(css, /transition:\s*all/);
  assert.doesNotMatch(css, /radial-gradient|linear-gradient/);

  const cardRule = squash(/\.resume-library-card\s*\{([^}]*)\}/.exec(css)?.[1] ?? '');
  assert.ok(!cardRule.includes('border-radius'), '卡片是纸上的分割线，不是圆角块');
  assert.ok(!cardRule.includes('box-shadow'), '不用阴影');
	assert.match(read('app.js'),/loading:'lazy'/); // 档案卡片延迟加载纸面。
});
