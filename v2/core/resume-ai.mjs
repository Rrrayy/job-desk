/**
 * core/resume-ai.mjs —— AI 简历审阅：改写建议 + HR 开场白。
 *
 * 设计原则和岗位分析一致：**只做「有证据的改写」**。
 * 每条建议都要能说清：原句是什么、改成什么、依据哪条事实、哪里不能越界。
 * 没有数字就不许编数字；没负责过就不许写「主导」。
 */

const MAX_REWRITES = 6;

const SYSTEM = [
  '你是一名帮本科生改简历的顾问。你的任务不是把话说漂亮，而是让每个句子都能被追问、被证据支撑。',
  '',
  '硬性规则：',
  '1. 只使用我给你的画像与已有简历内容。不得新增公司、项目、技术栈、指标或职级。',
  '2. 没有可靠数字时，用可核验的定性结果，不要编百分比、用户量、延迟、排名。',
  '3. 「主导」「负责」「Owner」这类强动词，只有在能说明决策、交付、结果时才能用；否则写成「参与」或「团队负责」。',
  '4. 每条改写都要给出：原句、改写后、依据的事实（来自画像或原简历）、不能越界的说明。',
  '5. 开场白分两版：短版 80-160 字（Boss 直聘 / 微信），完整版稍长但仍简短。',
  '6. 找不出依据的改写就不要提；宁可少给两条。',
  '',
  '只输出 JSON，结构：',
  '{"summary":"一句话定位","positioning":"这版简历主打什么方向",',
  ' "rewrites":[{"original":"原句","suggested":"改写后","evidence":"依据的事实","boundary":"不能越界的地方"}],',
  ' "gaps":["还缺什么证据"],',
  ' "opener":{"short":"短版开场白","full":"完整版开场白"}}',
].join('\n');

const clean = (value, max = 300) => String(value ?? '').trim().slice(0, max);

/**
 * 组装简历审阅请求。
 * @param {{ resumeMarkdown: string, profile: string, lead?: object|null, jd?: string }} input
 */
export function buildResumeReviewMessages({ resumeMarkdown, profile = '', lead = null, jd = '' }) {
  const target = lead
    ? [`【目标岗位】`, `${lead.company}｜${lead.title}${lead.city ? `（${lead.city}）` : ''}`, jd ? `\n【JD 正文】\n${String(jd).slice(0, 4000)}` : ''].filter(Boolean).join('\n')
    : '【目标岗位】\n（没有指定岗位：按通用技术岗审阅）';

  const user = [
    '【我的画像】',
    String(profile).trim() || '（画像为空）',
    '',
    '【当前简历（markdown）】',
    String(resumeMarkdown).slice(0, 6000),
    '',
    target,
  ].join('\n');

  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: user },
  ];
}

function extractJson(text) {
  const raw = String(text ?? '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error(`模型没给 JSON：${raw.slice(0, 120)}`);
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error(`模型给的 JSON 不合法：${candidate.slice(0, 120)}`);
  }
}

/**
 * 解析简历审阅结果。
 *
 * 和岗位分析一样的思路：缺字段就降级，不把不确定装成确定。
 * 唯一的硬要求是 summary —— 连定位都给不出来，这次审阅就没意义。
 */
export function parseResumeReview(content) {
  const value = extractJson(content);

  const rewrites = (Array.isArray(value?.rewrites) ? value.rewrites : [])
    .map((item) => ({
      original: clean(item?.original, 240),
      suggested: clean(item?.suggested, 300),
      evidence: clean(item?.evidence, 200) || '未提供',
      boundary: clean(item?.boundary, 200),
    }))
    .filter((item) => item.suggested)
    .slice(0, MAX_REWRITES);

  const gaps = (Array.isArray(value?.gaps) ? value.gaps : [])
    .map((item) => clean(item, 160))
    .filter(Boolean)
    .slice(0, 5);

  const opener = {
    short: clean(value?.opener?.short, 240),
    full: clean(value?.opener?.full, 500),
  };

  const summary = clean(value?.summary, 200);
  if (!summary) throw new Error('模型没给定位（summary 为空），这次审阅不能用');

  return {
    summary,
    positioning: clean(value?.positioning, 240),
    rewrites,
    gaps,
    opener,
  };
}