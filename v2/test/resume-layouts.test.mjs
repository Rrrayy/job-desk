import test from 'node:test';
import assert from 'node:assert/strict';

import { RESUME_LAYOUTS, findLayout, parseResume, renderLayout } from '../core/resume-layouts.mjs';
import { markdownToHtml } from '../core/resume-export.mjs';

/**
 * 简历版式：内容一份，壳多套。
 *
 * 这里最该保证的是「换模板不丢内容」和「ATS 友好性有明确标注」——
 * 好看是主观的，丢内容是 bug。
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

test('解析：姓名 / 副标题 / 联系方式 / 分区条目都要认出来', () => {
  const model = parseResume(MD);

  assert.equal(model.name, '示例同学');
  assert.deepEqual(model.subtitleLines, ['C++ 后端 / 基础架构']);
  assert.equal(model.contacts.length, 1);
  assert.match(model.contacts[0], /138-0000-0000/);

  assert.deepEqual(
    model.sections.map((s) => s.heading),
    ['教育背景', '项目经历', '技能'],
  );
  assert.equal(model.sections[1].items.length, 1);
  assert.equal(model.sections[1].items[0].title, '轻量 RPC 框架（C++）');
  assert.equal(model.sections[1].items[0].bullets.length, 2);
  assert.match(model.sections[1].items[0].meta, /2025\.03/);
});

test('渲染：五种版式都不许丢内容', () => {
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

test('渲染：双栏版式把技能挪到侧栏，单栏版式不拆', () => {
  const model = parseResume(MD);

  const sidebar = renderLayout(model, 'sidebar');
  const aside = /<aside class="side">([\s\S]*?)<\/aside>/.exec(sidebar)?.[1] ?? '';
  const main = /<main class="main">([\s\S]*?)<\/main>/.exec(sidebar)?.[1] ?? '';
  assert.match(aside, /技能/, '技能应在左栏');
  assert.doesNotMatch(main, /技能/, '右栏不该再出现技能');
  assert.match(main, /项目经历/);

  const classic = renderLayout(model, 'classic');
  assert.doesNotMatch(classic, /<aside/, '单栏不该有侧栏');
});

test('版式清单：每个都要有说明，并且明确标 ATS 友好性', () => {
  assert.ok(RESUME_LAYOUTS.length >= 4);
  for (const layout of RESUME_LAYOUTS) {
    assert.match(layout.key, /^[a-z]+$/);
    assert.ok(layout.label.length > 0);
    assert.ok(layout.note.length > 10, `${layout.key} 要写清用途`);
    assert.equal(typeof layout.atsSafe, 'boolean');
  }
  // 双栏对 ATS 不友好，必须标出来
  assert.equal(findLayout('sidebar').atsSafe, false);
});

test('未知版式回落到经典单栏，不报错也不给空壳', () => {
  assert.equal(findLayout('不存在的版式').key, 'classic');
  const html = markdownToHtml(MD, { layout: '不存在的版式' });
  assert.match(html, /class="layout-classic"/);
  assert.match(html, /示例同学/);
});

test('导出入口接受版式参数，并且 HTML 自包含（没有外链样式）', () => {
  const html = markdownToHtml(MD, { layout: 'accent', title: '示例简历' });
  assert.match(html, /<style>/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/, '不能依赖外部 CSS');
  assert.match(html, /<title>示例简历<\/title>/);
});

test('解析空内容不炸', () => {
  const model = parseResume('');
  assert.equal(model.name, '');
  assert.deepEqual(model.sections, []);
  const html = renderLayout(model, 'classic');
  assert.match(html, /姓名/, '没有名字时给占位，不是空白');
});