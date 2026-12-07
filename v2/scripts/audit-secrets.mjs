#!/usr/bin/env node
/**
 * scripts/audit-secrets.mjs —— 提交前/CI 里的「别把个人数据发出去」检查。
 *
 * 为什么需要它：这个项目是公开仓库，而 data/ 里放的是用户的真实投递、
 * 画像（含姓名/邮箱/手机）和模型 key。它们被 .gitignore 挡着，但 .gitignore
 * 挡不住「手滑 git add -A」—— 我就真的把一份测试数据目录（含 ai.json）提交过一次。
 *
 * 所以判据不依赖 .gitignore，而是**直接扫被 git 跟踪的文件**：
 * 一旦发现 key 形态的字符串、跟踪中的 data/ 目录、或真实的手机号/邮箱，直接失败。
 *
 * 用法：node scripts/audit-secrets.mjs [--staged]
 *   --staged 只看暂存区（可作为 pre-commit 钩子）
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = process.cwd();
const staged = process.argv.includes('--staged');

/** 取被跟踪的文件列表（--staged 时取暂存区）。 */
function listFiles() {
  const args = staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR'] : ['ls-files'];
  const out = execFileSync('git', args, { cwd: REPO, encoding: 'utf8' });
  return out.split(/\r?\n/).filter(Boolean);
}

/** 明显是二进制/生成的，跳过内容扫描。 */
const SKIP_EXT = /\.(png|jpe?g|ico|webp|gif|woff2?|ttf|pdf|zip|gz)$/i;

/** 不该被跟踪的路径。 */
const FORBIDDEN_PATH = [
  { pattern: /^v2\/data\//, why: '用户的真实数据目录（投递、画像、key）' },
  { pattern: /^v2\/demo-data\//, why: '演示数据目录' },
  { pattern: /^v2\/backups\//, why: '备份目录' },
  { pattern: /(^|\/)ai\.json$/, why: '模型配置文件（含 key）' },
  { pattern: /(^|\/)profile\.json$/, why: '个人画像（含姓名/邮箱/手机）' },
  { pattern: /(^|\/)events\.jsonl$/, why: '投递事件流' },
];

/** 内容里的泄露特征。故意写得保守：宁可漏报，也不要天天误报让人关掉它。 */
const CONTENT_RULES = [
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/, why: '极像模型 API key' },
  { pattern: /"(apiKey|api_key|apiSecret)"\s*:\s*"[^"]{8,}"/, why: '配置里写了密钥字段' },
  { pattern: /\b(?:\+?86)?1[3-9]\d{9}\b/, why: '11 位手机号' },
  { pattern: /[\w.+-]+@(?!example\.(com|org)|test\.|x\.)(?:[\w-]+\.)+[A-Za-z]{2,}/, why: '真实邮箱' },
  /**
   * 简历/画像里的「学校」字段：只允许虚构名。
   *
   * 为什么单独列这条：仓库是公开的，简历相关的示例和测试夹具很容易
   * 顺手写成「我自己的学校」。真实校名 + GitHub 用户名 = 把人定位出来 —— 真发生过一次。
   *
   * 为什么只匹配 school 字段而不匹配全文的「××大学」：
   * 全文匹配会把「国家大学生就业服务平台」和公开岗位数据里的**招聘单位**
   * （某某大学招人）全部误报 —— 第一版就是这样，17 条假警报，规则等于废掉。
   * 真正要防的是「把别人的真实履历写进示例」—— 那只出现在画像的 school 字段里。
   */
  {
    pattern: /"school"\s*:\s*"(?!示例大学|某大学|某某大学|你的大学)[^"]{2,30}"/,
    why: '画像示例里写了真实校名（示例请写「示例大学」）',
  },
];

/** 明确允许的虚构写法 —— 否则示例里正常的「示例大学」也会被误报。 */
const ALLOW_SCHOOL = new Set(['示例大学', '某大学', '某某大学', '你的大学']);

/** 允许出现的「假数据」白名单：测试夹具里故意写的样例。 */
const ALLOW = [
  /sk-test/,
  /sk-filekey/, // 历史里那份误提交，内容本身是编的
  /13800138000/, // 简历测试用的占位手机号
  /zhang@example\.com|zhangsan@example\.com|you@example\.com|a@b\.com/,
  /placeholder|example|mock|dummy|xxx/i,
];

const problems = [];

for (const file of listFiles()) {
  const path = file.replace(/\\/g, '/');

  for (const rule of FORBIDDEN_PATH) {
    if (rule.pattern.test(path)) {
      problems.push({ file: path, why: `不该被跟踪：${rule.why}` });
    }
  }

  if (SKIP_EXT.test(path)) continue;

  let text;
  try {
    text = readFileSync(join(REPO, file), 'utf8');
  } catch {
    continue; // 删掉的文件或读不了的，跳过
  }

  for (const rule of CONTENT_RULES) {
    // 逐处检查，而不是只看第一处 —— 一个文件里可能既有示例校名又有真校名
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const hit = match[0];
	  if(/^(?:v2\/)?scripts\/build-ubuntu\.sh$/.test(path)&&/^Rrrayy[@]users\.noreply\.github\.com$/.test(hit)) continue; // Debian 元数据使用仓库维护者公开的 GitHub 代用地址。
      if (ALLOW.some((allowed) => allowed.test(hit))) continue;
      if (ALLOW_SCHOOL.has(hit)) continue;
      if (rule.ignore?.test(hit)) continue;
      const line = text.slice(0, match.index).split('\n').length;
      problems.push({ file: `${path}:${line}`, why: `${rule.why}（${hit.slice(0, 12)}…）` });
    }
  }
}

if (!problems.length) {
  console.log('✔ 没有发现被跟踪的个人数据或密钥');
  process.exit(0);
}

console.error(`✖ 发现 ${problems.length} 处可能泄露的内容：\n`);
for (const item of problems) console.error(`  ${item.file}\n    ${item.why}`);
console.error('\n处理方式：');
console.error('  · 误提交的文件：git rm --cached <文件>，并确认它在 .gitignore 里');
console.error('  · 真的泄露了 key：立刻吊销重发，光删文件没用（历史里还在）');
process.exit(1);
