import test from 'node:test';
import assert from 'node:assert/strict';

import { buildResume, checkAts, contactLine, educationLine, toHtml, toMarkdown } from '../core/resume.mjs';
import { PROFILE_TEMPLATE, checkContact } from '../core/profile.mjs';

const fullProfile = {
  contact: {
    name: '张三',
    email: 'zhang@example.com',
    phone: '13800138000',
    school: '某大学',
    major: '计算机科学与技术',
    degree: '本科',
    graduation: '2028-06',
    city: '南京',
    links: ['github.com/zhangsan'],
  },
  headline: 'C++ 后端',
  skills: ['C++17', 'Linux'],
  projects: [{ name: 'RPC 框架', stack: ['C++'], bullets: ['实现连接池'] }],
  constraints: { graduationYear: 2028 },
};

test('简历头部：联系方式与教育背景各一行，空的自动跳过', () => {
  const resume = buildResume({ profile: fullProfile });
  assert.equal(contactLine(resume), 'zhang@example.com · 13800138000 · 南京');
  assert.match(educationLine(resume), /某大学 · 计算机科学与技术 · 本科 · 2028\.06 毕业/);
  assert.match(educationLine(resume), /github\.com\/zhangsan/);
});

test('markdown 与 html 都要把联系方式放在最上面', () => {
  const resume = buildResume({ profile: fullProfile, lead: { company: '甲', title: '后端', city: '上海' } });
  const markdown = toMarkdown(resume);
  const html = toHtml(resume);

  assert.ok(markdown.indexOf('zhang@example.com') < markdown.indexOf('## 技能'), '联系方式要在技能之前');
  assert.match(html, /class="contact"/);
  assert.ok(html.indexOf('zhang@example.com') < html.indexOf('技能'), 'HTML 里也要在最上面');
});

test('没有 contact 段时明确告警，而不是静默生成一份没法投的简历', () => {
  const resume = buildResume({ profile: { headline: '后端', skills: ['C++'], projects: [] } });
  assert.equal(contactLine(resume), '');
  assert.match(toMarkdown(resume), /没有联系方式/);
  assert.match(toHtml(resume), /缺联系方式/);
});

test('ATS 检查：联系方式现在能真正通过', () => {
  const report = checkAts(buildResume({ profile: fullProfile }), {});
  const contact = report.checks.find((item) => item.name === '联系方式');
  assert.equal(contact.ok, true);
  assert.match(contact.detail, /zhang@example\.com/);
});

test('ATS 检查：只有占位符不算通过', () => {
  const template = { contact: { email: '【you@example.com】', phone: '【手机号】' }, headline: 'x', skills: ['C++'], projects: [] };
  const report = checkAts(buildResume({ profile: template }), {});
  assert.equal(report.checks.find((item) => item.name === '联系方式').ok, false);
});

test('checkContact：模板算没填，填全才算通过', () => {
  assert.equal(checkContact(PROFILE_TEMPLATE).ok, false);
  assert.deepEqual(checkContact(PROFILE_TEMPLATE).missing.includes('邮箱或手机'), true);
  assert.equal(checkContact(fullProfile).ok, true);
  assert.deepEqual(checkContact(fullProfile).missing, []);
});

test('checkContact：邮箱和手机有其一即可，学校和毕业年月仍要填', () => {
  const onlyEmail = { contact: { name: '张三', email: 'a@b.com', school: '某大学', graduation: '2028-06' } };
  assert.equal(checkContact(onlyEmail).ok, true);
  const noSchool = { contact: { name: '张三', email: 'a@b.com', graduation: '2028-06' } };
  assert.equal(checkContact(noSchool).ok, false);
  assert.ok(checkContact(noSchool).missing.includes('学校'));
});

test('HTML 转义：联系方式里的特殊字符不能破坏结构', () => {
  const evil = { ...fullProfile, contact: { ...fullProfile.contact, name: '<img onerror=x>' } };
  const html = toHtml(buildResume({ profile: evil }));
  assert.ok(!html.includes('<img onerror=x>'));
  assert.match(html, /&lt;img/);
});