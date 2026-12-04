import test from 'node:test';
import assert from 'node:assert/strict';

import { RESUME_DIRECTIONS, buildAllTemplates, buildTemplate, findDirection, mergeTemplates } from '../core/resume-templates.mjs';
import { buildJdImageMessages, buildJdTextMessages, looksLikeJd, normalizeJdText, parseJdExtract } from '../core/jd-import.mjs';
import { FIT_VERDICTS, buildFitMessages, parseFit } from '../core/resume-fit.mjs';

/**
 * 方向模板 + JD 导入 + 简历诊断。
 *
 * 这一组测的是「用户那张照片/那段粘贴文字，最后能不能变成一句可执行的修改建议」。
 */

const PROFILE = {
  name: '示例同学',
  headline: '后端方向',
  skills: ['C++', 'Linux', 'epoll', 'Redis', 'Python'],
  projects: [
    {
      name: '分布式 RPC 框架',
      stack: ['C++', 'muduo', 'Protobuf'],
      bullets: [
        '基于 muduo 实现 RPC，含服务发现与一致性哈希',
        '设计长度前缀协议处理 TCP 粘包',
      ],
    },
    {
      name: '前端看板',
      stack: ['Vue', 'TypeScript'],
      bullets: ['用 Vue 做了一个岗位看板，支持筛选与拖拽'],
    },
  ],
  contact: { email: 'a@example.com', phone: '13800138000', school: '示例大学', graduation: '2028-06' },
  constraints: { graduationYear: 2028 },
};

test('方向模板：每个方向都能从同一份画像生成，且取舍不同', () => {
  const templates = buildAllTemplates(PROFILE, { now: new Date('2026-12-04T00:00:00Z') });
  assert.equal(templates.length, RESUME_DIRECTIONS.length);
  assert.ok(templates.length >= 4, '固定几个方向，不该只有一两个');

  for (const template of templates) {
    assert.ok(template.markdown.includes('示例同学'), `${template.id} 应包含基本信息`);
    assert.equal(template.edited, false);
    assert.ok(template.bullets > 0, `${template.id} 应该有入选的 bullet`);
  }

  // 后端方向应优先选 RPC 项目，而不是前端项目
  const backend = templates.find((item) => item.id === 'backend');
  const frontend = templates.find((item) => item.id === 'frontend');
  assert.match(backend.markdown, /RPC/);
  assert.ok(backend.markdown !== frontend.markdown, '不同方向应该产出不同取舍');
});

test('方向模板：未知方向直接报错，不静默返回空简历', () => {
  assert.throws(() => buildTemplate(PROFILE, '不存在的方向'), /没有这个简历方向/);
  assert.equal(findDirection('nope'), null);
});

test('方向模板：没有画像时报错（不拿示例数据充数）', () => {
  assert.throws(() => buildTemplate(null, 'backend'), /缺少画像/);
});

test('手改过的模板不会被重新生成覆盖', () => {
  const generated = buildAllTemplates(PROFILE);
  const edited = generated.map((item) =>
    item.id === 'backend' ? { ...item, markdown: '# 我手改的版本', edited: true, bullets: 99 } : item,
  );

  const merged = mergeTemplates(edited, buildAllTemplates(PROFILE));
  const backend = merged.find((item) => item.id === 'backend');

  assert.equal(backend.markdown, '# 我手改的版本', '手改内容必须保住');
  assert.equal(backend.stale, true, '画像证据变了要标成「可更新」');
});

test('JD 文本：清理多余空白、去连续空行、封顶长度', () => {
  const messy = '  岗位职责：\r\n\r\n\r\n  负责  后端开发  \u00a0\r\n';
  const clean = normalizeJdText(messy);
  assert.equal(clean.includes('\r'), false);
  assert.match(clean, /负责 后端开发/);
  assert.equal(clean.split('\n').filter((line) => line === '').length, 0, '不该留下空行');

  const huge = normalizeJdText('啊'.repeat(20000));
  assert.equal(huge.length, 8000, '超长 JD 要截断，别把 prompt 撑爆');
});

test('看起来像 JD 的判定：太短或没有关键词就拦下', () => {
  assert.equal(looksLikeJd('某某公司'), false);
  assert.equal(looksLikeJd('随便一段话，没有任何招聘相关的词汇，只是凑长度而已，再来点字'), false);
  assert.equal(
    looksLikeJd('岗位职责：负责后端服务开发。任职要求：熟悉 C++，2027 届本科及以上。'),
    true,
  );
});

test('JD 识别：正常 JSON 能解析，字段被裁剪', () => {
  const extracted = parseJdExtract(
    JSON.stringify({
      company: '示例公司',
      title: '后端开发实习生',
      city: '南京',
      jd: '岗位职责：\n负责服务端开发。\n\n任职要求：\n熟悉 C++。',
      hardRequirements: ['2027 届', '本科及以上', '', 'x'.repeat(100)],
      keywords: ['C++', 'Redis'],
    }),
  );

  assert.equal(extracted.company, '示例公司');
  assert.equal(extracted.city, '南京');
  assert.match(extracted.jd, /熟悉 C\+\+/);
  assert.equal(extracted.hardRequirements.length, 3, '空字符串要被丢掉');
  assert.ok(extracted.hardRequirements.every((item) => item.length <= 40));
});

test('JD 识别：没提取到正文就报错，不返回空 JD', () => {
  assert.throws(() => parseJdExtract('{"company":"某公司","jd":""}'), /没提取到岗位正文/);
  assert.throws(() => parseJdExtract('这张图看不清'), /没给 JSON/);
});

test('JD 识别请求：文本与图片两种形态的消息结构', () => {
  const textMessages = buildJdTextMessages({ text: '岗位职责：负责后端' });
  assert.equal(textMessages.length, 2);
  assert.match(textMessages[1].content, /招聘页文字/);

  const imageMessages = buildJdImageMessagesForTest();
  assert.equal(Array.isArray(imageMessages[1].content), true, '图片请求要用 content 数组');
  const parts = imageMessages[1].content;
  assert.ok(parts.some((part) => part.type === 'text'));
  assert.ok(parts.some((part) => part.type === 'image_url' && part.image_url.url.startsWith('data:image')));
});

// 单独抽出来，避免顶部再 import 一次
function buildJdImageMessagesForTest() {
  return buildJdImageMessages({ imageDataUrl: 'data:image/png;base64,AAA' });
}

test('简历诊断：解析出适合 / 补强 / 风险 / 改法', () => {
  const fit = parseFit(
    JSON.stringify({
      summary: '技术栈对口，但届别不符',
      verdict: '这条别投',
      fits: [{ point: 'C++ 高并发', where: '项目一第一条 bullet' }],
      gaps: [{ point: '缺 Redis 实践', where: '技能栏', action: '把课程项目里的缓存用法写进技能栏' }],
      risks: [{ point: '岗位要 2027 届', why: '简历写 2028 届，筛简历会被直接过滤' }],
      actions: [{ where: '项目一第一条', before: '基于 muduo 实现 RPC', after: '参与实现基于 muduo 的 RPC 框架，负责服务发现模块' }],
    }),
  );

  assert.equal(fit.verdict, '这条别投');
  assert.equal(fit.fits.length, 1);
  assert.equal(fit.gaps[0].action.includes('缓存'), true);
  assert.equal(fit.risks[0].why.includes('2028'), true);
  assert.equal(fit.actions[0].after.includes('服务发现'), true);
});

test('简历诊断：认不出的结论取中间档；缺 summary 整份作废', () => {
  const fit = parseFit(JSON.stringify({ summary: '还行', verdict: '随便吧' }));
  assert.equal(FIT_VERDICTS.includes(fit.verdict), true);
  assert.equal(fit.verdict, '改一改再投');

  assert.throws(() => parseFit('{"fits":[]}'), /summary 为空/);
});

test('简历诊断的 prompt：必须禁止百分比、要求指出具体位置', () => {
  const [system] = buildFitMessages({ resumeMarkdown: '# 简历', jd: '要求 C++', directionLabel: '后端' });
  assert.match(system.content, /不许输出百分比、分数、等级/);
  assert.match(system.content, /具体位置/);
  assert.match(system.content, /不要写「多学习」/);
});
test('方向模板：画像里没料的方向要明确警告，而不是给一份看起来一样的简历', () => {
  const profile = {
    name: '同学',
    headline: '后端',
    skills: ['C++', 'Linux', 'Redis'],
    projects: [{ name: 'RPC', bullets: ['基于 muduo 实现 RPC'] }],
  };
  const templates = buildAllTemplates(profile);
  const backend = templates.find((item) => item.id === 'backend');
  const frontend = templates.find((item) => item.id === 'frontend');

  assert.ok(backend.relevance.hits > 0, '后端方向应该命中关键词');
  assert.equal(backend.notice, '');
  assert.equal(frontend.relevance.hits, 0);
  assert.match(frontend.notice, /画像里没有/, '没料的方向必须说实话');
});

test('方向模板：标题要带方向，六份一眼可辨', () => {
  const templates = buildAllTemplates(PROFILE);
  for (const template of templates) {
    assert.match(template.markdown.split('\\n')[0], new RegExp(template.name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')));
  }
  assert.equal(new Set(templates.map((item) => item.markdown)).size, templates.length, '每份都应该不同');
});