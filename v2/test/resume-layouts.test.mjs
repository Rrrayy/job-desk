import test from 'node:test';
import assert from 'node:assert/strict';

import { RESUME_LAYOUTS, findLayout, isKnownLayout, parseResume, recommendLayout, renderLayout, renderLayoutParts } from '../core/resume-layouts.mjs';
import { markdownToHtml } from '../core/resume-export.mjs';

/**
 * 简历版式：内容一份，四套壳（简洁单栏 / 居中抬头 / 深色侧栏 / 紧凑一页）。
 *
 * 这里保证三件事：
 *   · 换版式不丢内容
 *   · 双栏必须标「投递慎用」
 *   · 老版本存的 key 能映射过来，升级不丢版式
 */

const MD = `# 示例同学
C++ 后端 / 基础架构
138-0000-0000 | sample@example.com | 杭州

## 教育背景
### 示例大学 · 计算机相关专业 · 本科
> 2024.09 – 2028.06
- GPA 3.8/4.0

## 项目经历
### 轻量 RPC 框架（C++）
> 2025.03 – 2025.09
- 实现服务发现与一致性哈希
- 长度前缀协议处理粘包

## 专业技能
- C++17/20、Linux、epoll
- Python、FastAPI`;

const BIG_MD = `${MD}

## 实习经历
### 甲公司 · 后端实习生
- 一
### 乙公司 · 后端实习生
- 二
### 丙公司 · 后端实习生
- 三
### 丁公司 · 后端实习生
- 四
### 戊公司 · 后端实习生
- 五`;

test('解析：姓名 / 求职意向 / 联系方式 / 分区条目都要认出来', () => {
  const model = parseResume(MD);

  assert.equal(model.name, '示例同学');
  assert.deepEqual(model.subtitleLines, ['C++ 后端 / 基础架构']);
  assert.equal(model.contacts.length, 1);
  assert.match(model.contacts[0], /138-0000-0000/);

  assert.deepEqual(
    model.sections.map((section) => section.heading),
    ['教育背景', '项目经历', '专业技能'],
  );
  assert.equal(model.sections[1].items.length, 1);
  assert.equal(model.sections[1].items[0].title, '轻量 RPC 框架（C++）');
  assert.equal(model.sections[1].items[0].bullets.length, 2);
  assert.match(model.sections[1].items[0].meta, /2025\.03/);
});

test('解析：技能分区自动拆成标签，其他分区不拆', () => {
  const model = parseResume(MD);
  const skills = model.sections.find((section) => section.heading === '专业技能');
  const projects = model.sections.find((section) => section.heading === '项目经历');

  assert.ok(skills.tags.length >= 4, '技能要拆成标签');
  assert.ok(skills.tags.includes('epoll'));
  assert.equal(projects.tags.length, 0, '项目经历不该被拆成标签');
});

test('渲染：四套版式都不许丢内容', () => {
  const model = parseResume(MD);
  const mustHave = ['示例同学', '教育背景', '项目经历', '专业技能', '轻量 RPC 框架', '138-0000-0000', 'epoll'];

  for (const layout of RESUME_LAYOUTS) {
    const html = renderLayout(model, layout.key, { title: '测试' });
    for (const keyword of mustHave) {
      assert.ok(html.includes(keyword), `${layout.key} 丢内容了：${keyword}`);
    }
    assert.match(html, new RegExp(`layout-${layout.key}`), 'body 上要带版式类名');
  }
});

test('简洁单栏：分区标题左侧有竖条，时间靠右', () => {
  const html = renderLayout(parseResume(MD), 'clean');

  assert.match(html, /<span class="bar"><\/span>/, '分区标题要有竖条');
  assert.match(html, /\.item-head \{[^}]*justify-content: space-between/, '时间靠右');
  assert.match(html, /\.bar \{[^}]*width: 3px/, '竖条 3px');
  assert.doesNotMatch(html, /<aside/, '单栏不该有侧栏');
});

test('居中抬头：姓名居中，分区标题下一条主题色细线', () => {
  const html = renderLayout(parseResume(MD), 'modern');

  assert.match(html, /\.head-inner \{ text-align: center/);
  assert.match(html, /\.module-divider \{[^}]*background: #2f6feb/);
  assert.match(html, /class="module-title"/);
});

test('深色侧栏：左栏放联系方式与技能，右栏放经历', () => {
  const html = renderLayout(parseResume(MD), 'sidebar');

  assert.match(html, /class="side"/);
  assert.match(html, /\.side \{ width: 64mm/);

  const aside = /<aside class="side">([\s\S]*?)<\/aside>/.exec(html)?.[1] ?? '';
  const main = /<main class="main">([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  assert.match(aside, /专业技能/, '技能归左栏');
  assert.match(aside, /138-0000-0000/, '联系方式归左栏');
  assert.match(main, /项目经历/, '经历归右栏');
  assert.doesNotMatch(main, /专业技能/, '右栏不该重复放技能');
});

test('版式清单：四套各有用途，双栏明确标「投递慎用」', () => {
  assert.equal(RESUME_LAYOUTS.length, 4, '三个投递向 + 一个展示向');

  for (const layout of RESUME_LAYOUTS) {
    assert.match(layout.key, /^[a-z][a-z-]*$/);
    assert.ok(layout.label.length > 0);
    assert.ok(layout.note.length > 10, `${layout.key} 要写清用途`);
    assert.equal(typeof layout.atsSafe, 'boolean');
  }

  assert.equal(findLayout('sidebar').atsSafe, false, '双栏必须标「投递慎用」');
  assert.equal(findLayout('clean').atsSafe, true);
  assert.equal(findLayout('modern').atsSafe, true);
});

test('推荐：内容多推荐一页版，内容少推荐简洁单栏，理由要能看懂', () => {
  const small = recommendLayout(parseResume(MD));
  assert.equal(small.key, 'clean');
  assert.match(small.reason, /单栏/);

  const big = recommendLayout(parseResume(BIG_MD));
  assert.equal(big.key, 'onepage');
  assert.match(big.reason, /溢到第二页/);
});

test('未知版式回落到简洁单栏，不报错也不给空壳', () => {
  assert.equal(findLayout('不存在的版式').key, 'clean');
  const html = markdownToHtml(MD, { layout: '不存在的版式' });
  assert.match(html, /class="layout-clean"/);
  assert.match(html, /示例同学/);
});

test('老版本存的版式 key 要能映射过来（升级不丢版式）', () => {
  assert.equal(findLayout('apply').key, 'clean');
  assert.equal(findLayout('classic').key, 'clean');
  assert.equal(findLayout('even').key, 'clean');
  assert.equal(findLayout('timeline').key, 'clean');
  assert.equal(findLayout('showcase').key, 'sidebar');
  assert.equal(findLayout('stackoverflow').key, 'sidebar');
  assert.equal(findLayout('compact').key, 'onepage');
});

test('导出入口接受版式参数，并且 HTML 自包含（没有外链样式）', () => {
  const html = markdownToHtml(MD, { layout: 'onepage', title: '示例简历' });
  assert.match(html, /<style>/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/, '不能依赖外部 CSS');
  assert.match(html, /<title>示例简历<\/title>/);
});

test('解析空内容不炸', () => {
  const model = parseResume('');
  assert.equal(model.name, '');
  assert.deepEqual(model.sections, []);
  const html = renderLayout(model, 'clean');
  assert.match(html, /姓名/, '没有名字时给占位，不是空白');
});
test('导出闭环：四种版式的 PDF 都能被解析器读回文字（ATS 视角）', async (t) => {
  const { findBrowser } = await import('../core/pdf-print.mjs');
  if (!findBrowser()) {
    t.diagnostic('本机没有 Edge/Chrome，跳过 PDF 闭环检查');
    return;
  }

  const { htmlToPdf } = await import('../core/pdf-print.mjs');
  const { extractPdfText } = await import('../core/pdf-text.mjs');

  const md = ['# 示例同学', 'C++ 后端', '138-0000-0000 | sample@example.com', '', '## 项目经历', '### RPC 框架', '- 实现服务发现', '', '## 专业技能', '- C++、Linux'].join('\n');
  const model = parseResume(md);

  // 环境没有中文字体时（某些 CI 镜像），PDF 里的中文会渲染成空白 ——
  // 那是环境问题，不该记成模板的失败。先用一页已知中文探一下。
	const probe=extractPdfText(await htmlToPdf(renderLayout(model,'clean',{title:'probe'}))); // 等待异步打印。
  if (!/[\u4e00-\u9fa5]/.test(probe.text)) {
    t.diagnostic('本机没有中文字体，PDF 里的中文无法渲染，跳过闭环检查');
    return;
  }

  for (const layout of RESUME_LAYOUTS) {
		const pdf=await htmlToPdf(renderLayout(model,layout.key,{title:layout.key})); // 每种布局运行一次真实导出。
    const back = extractPdfText(pdf);

    assert.equal(back.hasTextLayer, true, `${layout.key} 的 PDF 没有文字层`);
    for (const keyword of ['示例同学', '项目经历', 'RPC 框架']) {
      assert.ok(back.text.includes(keyword), `${layout.key} 读回后缺「${keyword}」，实际：${back.text.slice(0, 60)}`);
    }
  }
});
test('renderLayoutParts：拆出的 css/body 拼回必须与 renderLayout 字节相等（防重构走形）', () => {
  // 模板库的缩略图直接用「<style> + body」这两段塞进 shadow root。
  // 一旦 renderLayout 的拼法变了而缩略图还按老写法拼，预览就会和导出不一样 ——
  // 所以这里用「拆开再拼回」把两者的等价关系钉死。
  const model = parseResume(MD);

  for (const layout of RESUME_LAYOUTS) {
    const full = renderLayout(model, layout.key, { title: '简历' });
    const parts = renderLayoutParts(model, layout.key);

    assert.equal(parts.layout.key, layout.key, '拆出来的版式 key 要对');
    assert.ok(parts.css.length > 100, 'CSS 不能是空的');
    assert.ok(parts.body.length > 100, 'body 不能是空的');
    assert.doesNotMatch(parts.body, /<style>/, 'body 里不该混进 <style>');
    assert.doesNotMatch(parts.css, /<div/, 'CSS 里不该混进 HTML');

    const rebuilt = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>简历</title>
<style>${parts.css}</style>
</head>
<body class="layout-${parts.layout.key}">
${parts.body}
</body>
</html>`;
    assert.equal(rebuilt, full, `${layout.key} 拼回后与 renderLayout 不一致`);
  }
});

test('isKnownLayout：4 个正式 key 与老 key 都算认识，乱写的不算', () => {
  for (const layout of RESUME_LAYOUTS) assert.equal(isKnownLayout(layout.key), true);
  for (const legacy of ['apply', 'classic', 'showcase', 'stackoverflow', 'compact']) {
    assert.equal(isKnownLayout(legacy), true, `老 key ${legacy} 要算认识（正常映射，不该报 fallback）`);
  }
  assert.equal(isKnownLayout('乱写的版式'), false);
  assert.equal(isKnownLayout(''), false);
});
