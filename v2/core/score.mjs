/**
 * core/score.mjs —— 用模型给一条岗位打分。纯函数组装 prompt，解析结果。
 *
 * 设计取舍：**不输出裸分数**。
 * 一个「匹配度 87」没有信息量，也没法反驳。输出必须是三样东西：
 *   fit   —— 一句话判断（该不该投）
 *   why   —— 为什么匹配（2-3 条，必须引用 JD 里的具体词）
 *   gaps  —— 差在哪（2-3 条，必须是我能补的东西）
 * 这样它才是「投递依据」，而不是占卜。
 */

/** 简化的岗位形状（来自 sources 或岗位池）。 */
export function leadBrief(lead) {
  return [
    `公司：${lead.company}`,
    `岗位：${lead.title}`,
    `城市：${lead.city || '（未写）'}`,
    `薪资：${lead.salary || '（未写）'}`,
    `类型：${lead.kind === 'intern' ? '实习' : lead.kind === 'campus' ? '校招' : '未知'}`,
    lead.url ? `链接：${lead.url}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 组装打分请求。
 * @param {object} lead
 * @param {string} profile 我的能力画像（markdown 纯文本）
 * @param {string} [jd] 岗位详情正文（可选，抓不到就只看标题）
 */
export function buildScoreMessages(lead, profile, jd = '') {
  const system = [
    '你是一个严格的求职顾问，服务对象是一名中国本科生。',
    '你的任务：判断这条岗位值不值得投，并说明理由。',
    '',
    '规则：',
    '1. 只依据我给你的画像和岗位信息，不要编造我的经历。',
    '2. 不要给「匹配度 87 分」这种裸分数。',
    '3. 理由必须引用岗位描述里的具体词。',
    '4. 缺口必须是「几周内能补」或「必须在简历里改写法」的具体动作，不要写「多学习」。',
    '5. 如果岗位明显不匹配（届别不符、要求硕士、方向不对），直接说不建议投，不要客气。',
    '',
    '只输出 JSON，格式：',
    '{"verdict":"投"|"不投"|"先补再投","summary":"一句话判断","why":["...","..."],"gaps":["...","..."]}',
  ].join('\n');

  const user = [
    '【我的画像】',
    profile.trim(),
    '',
    '【岗位】',
    leadBrief(lead),
    jd ? `\n【JD 正文】\n${jd.slice(0, 4000)}` : '',
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * 解析模型回复。模型经常会包一层 ```json，或者前后多写一段话 —— 都要能吃。
 * @param {string} content
 * @returns {{ verdict: string, summary: string, why: string[], gaps: string[] }}
 */
export function parseScore(content) {
  const text = String(content ?? '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`模型没给 JSON：${text.slice(0, 120)}`);
  }

  let value;
  try {
    value = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error(`模型给的 JSON 不合法：${candidate.slice(0, 120)}`);
  }

  const verdict = String(value?.verdict ?? '').trim();
  const why = Array.isArray(value?.why) ? value.why.map(String).filter(Boolean) : [];
  const gaps = Array.isArray(value?.gaps) ? value.gaps.map(String).filter(Boolean) : [];

  return {
    verdict: ['投', '不投', '先补再投'].includes(verdict) ? verdict : '先补再投',
    summary: String(value?.summary ?? '').trim(),
    why: why.slice(0, 4),
    gaps: gaps.slice(0, 4),
  };
}
