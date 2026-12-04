import test from 'node:test';
import assert from 'node:assert/strict';

import { RESUME_LAYOUTS, findLayout, parseResume, recommendLayout, renderLayout } from '../core/resume-layouts.mjs';
import { markdownToHtml } from '../core/resume-export.mjs';

/**
 * 简历版式：内容一份，壳三套（投递 / 展示 / 一页）。
 *
 * 这里最该保证的两件事：
 *   · 换版式不丢内容（好看是主观的，丢内容是 bug）
 *   · ATS 友好性必须明确标注，不能让人拿双栏去投递还以为是安全的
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

## 技能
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

test('解析：姓名 / 副标题 / 联系方式 / 分区条目都要认出来', () => {
  const model = parseResume(MD);

  assert.equal(model.name, '示例同学');
  assert.deepEqual(model.subtitleLines, ['C++ 后端 / 基础架构']);
  assert.equal(model.contacts.length, 1);
  assert.match(model.contacts[0], /138-0000-0000/);

  assert.deepEqual(
    model.sections.map((section) => section.heading),
    ['教育背景', '项目经历', '技能'],
  );
  assert.equal(model.sections[1].items.length, 1);
  assert.equal(model.sections[1].items[0].title, '轻量 RPC 框架（C++）');
  assert.equal(model.sections[1].items[0].bullets.length, 2);
  assert.match(model.sections[1].items[0].meta, /2025\.03/);
});

test('解析：技能分区自动拆成标签，其他分区不拆', () => {
  const model = parseResume(MD);
  const skills = model.sections.find((section) => section.heading === '技能');
  const projects = model.sections.find((section) => section.heading === '项目经历');

  assert.ok(skills.tags.length >= 4, '技能要拆成标签');
  assert.ok(skills.tags.includes('epoll'));
  assert.equal(projects.tags.length, 0, '项目经历不该被拆成标签');
});

test('渲染：三种场景版都不许丢内容', () => {
  const model = parseResume(MD);
  const mustHave = ['示例同学', '教育背景', '项目经历', '技能', '轻量 RPC 框架', '138-0000-0000', 'epoll'];

  for (const layout of RESUME_LAYOUTS) {
    const html = renderLayout(model, layout.key, { title: '测试' });
    for (const keyword of mustHave) {
      assert.ok(html.includes(keyword), `${layout.key} 丢内容了：${keyword}`);
    }
    assert.match(html, new RegExp(`layout-${layout.key}`), 'body 上要带版式类名');
  }
});

test('渲染：展示版是双栏，左栏放「查得到」的，右栏放「要读」的', () => {
  const html = renderLayout(parseResume(MD), 'showcase');

  assert.match(html, /class="cols"/);
  assert.match(html, /grid-template-columns: 58mm/);

  const aside = /<aside class="side">([\s\S]*?)<\/aside>/.exec(html)?.[1] ?? '';
  const main = /<main class="main">([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  assert.match(aside, /技能/, '技能归左栏');
  assert.match(aside, /138-0000-0000/, '联系方式归左栏');
  assert.match(main, /项目经历/, '经历归右栏');
  assert.doesNotMatch(main, /技能/, '右栏不该重复放技能');
});

test('渲染：投递版是单栏，时间靠右对齐', () => {
  const html = renderLayout(parseResume(MD), 'apply');

  assert.doesNotMatch(html, /<aside/, '单栏不该有侧栏');
  assert.match(html, /\.entry-head \{[^}]*justify-content: space-between/);
  assert.match(html, /\.date \{[^}]*tabular-nums/, '日期用等宽数字，纵线才对得齐');
});

test('版式清单：三种场景各司其职，并明确标 ATS 友好性', () => {
  assert.equal(RESUME_LAYOUTS.length, 3, '版式不是越多越好，三个场景够用');

  for (const layout of RESUME_LAYOUTS) {
    assert.match(layout.key, /^[a-z][a-z-]*$/);
    assert.ok(layout.label.length > 0);
    assert.ok(layout.note.length > 10, `${layout.key} 要写清用途`);
    assert.equal(typeof layout.atsSafe, 'boolean');
  }

  assert.equal(findLayout('showcase').atsSafe, false, '双栏必须标「投递慎用」');
  assert.equal(findLayout('apply').atsSafe, true);
});

test('推荐：内容多推荐一页版，内容少推荐投递版，且给出可解释的理由', () => {
  const small = recommendLayout(parseResume(MD));
  assert.equal(small.key, 'apply');
  assert.match(small.reason, /单栏/);

  const big = recommendLayout(parseResume(BIG_MD));
  assert.equal(big.key, 'onepage');
  assert.match(big.reason, /溢到第二页/, '理由要说人话');
});

test('未知版式回落到投递版，不报错也不给空壳', () => {
  assert.equal(findLayout('不存在的版式').key, 'apply');
  const html = markdownToHtml(MD, { layout: '不存在的版式' });
  assert.match(html, /class="layout-apply"/);
  assert.match(html, /示例同学/);
});

test('老版本存的版式 key 要能映射过来（升级不丢版式）', () => {
  assert.equal(findLayout('sidebar').key, 'showcase');
  assert.equal(findLayout('stackoverflow').key, 'showcase');
  assert.equal(findLayout('even').key, 'apply');
  assert.equal(findLayout('classic').key, 'apply');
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
  const html = renderLayout(model, 'apply');
  assert.match(html, /姓名/, '没有名字时给占位，不是空白');
});