/**
 * core/analyze.mjs —— AI 岗位分析：把 JD 拆成可核验的要求，再和画像逐条对照。
 *
 * 设计来自业界做法的两个共识：
 *
 * 1. **不给裸分数**。「匹配度 87」没有信息量，也没法反驳；
 *    有用的是一张「要求 → 证据」的对照表，每条都指得回画像原文。
 * 2. **硬门槛单独列**。学历、届别、年限这类门槛不能被「技术栈对口」抵消 ——
 *    合在一起算总分，就会出现「92 分但你投不了」的荒唐结论。
 *
 * 所以输出是四块：结论 / 硬门槛 / 要求矩阵 / 优先补强。
 */

/** 每条要求在画像里能找到的证据状态。 */
export const MATCH_STATUS = ['已匹配', '表达缺口', '证据不足', '真实缺口', '待确认'];
/** 硬门槛是否满足。 */
export const GATE_STATUS = ['已满足', '未满足', '待确认'];
/** 最终建议，四选一。 */
export const VERDICTS = ['建议投递', '补充材料后投递', '谨慎投递', '暂不建议投递'];
/** 补强动作的三类。 */
export const FIX_KINDS = ['调整表达', '补证据', '补能力'];

const MAX_GATES = 8;
const MAX_MATRIX = 12;
const MAX_FIXES = 5;

const SYSTEM = [
  '你是一名严格的求职顾问，服务对象是一名中国本科生（校招 / 实习）。',
  '任务：把岗位 JD 拆成可核验的要求，逐条对照他的画像，判断这条岗位值不值得投。',
  '',
  '硬性规则：',
  '1. 只依据我给的画像与 JD。画像里没有的经历，一律写「未提供」，严禁用常识补齐。',
  '2. 不要输出百分比、分数、等级。「匹配度 87%」这种表述一律禁止。',
  '3. 硬门槛（学历、届别、工作年限、地点、必备证书、语言）单独列，不要和其他优势混算。',
  '4. 每条要求的证据必须能指回画像里的具体说法；指不到就写「未提供」。',
  '5. 判断顺序：先硬门槛，再核心职责，最后加分项。',
  '6. 补强动作必须是几周内能做完的具体动作，不要写「多学习」「提升能力」。',
  '',
  '状态取值（只能从这里选）：',
  `  证据状态：${MATCH_STATUS.join(' / ')}`,
  `  门槛状态：${GATE_STATUS.join(' / ')}`,
  `  最终建议：${VERDICTS.join(' / ')}`,
  `  补强类型：${FIX_KINDS.join(' / ')}`,
  '',
  '含义约定：',
  '· 已匹配 = 有不含糊的事实或作品证据；',
  '· 表达缺口 = 他确实做过，但画像里没写清楚；',
  '· 证据不足 = 画像暗示可能具备，但撑不起对外表述；',
  '· 真实缺口 = 明确不满足，或他自己说还没做过；',
  '· 待确认 = 缺少决定性信息，不许猜。',
  '',
  '只输出 JSON，结构：',
  '{"summary":"一句话结论","verdict":"四选一",',
  ' "gates":[{"item":"硕士及以上","status":"未满足","note":"JD 写明硕士"}],',
  ' "matrix":[{"requirement":"C++ 多线程","weight":"核心","evidence":"画像：epoll + 线程池","status":"已匹配","next":""}],',
  ' "fixes":[{"kind":"调整表达","action":"把线程池项目提到第一条 bullet"}],',
  ' "strategy":"投递策略一句话"}',
].join('\n');

/** 把岗位压成一段简报（不含 JD 正文）。 */
export function leadBrief(lead) {
  return [
    `公司：${lead.company}`,
    `岗位：${lead.title}`,
    `城市：${lead.city || '（未写）'}`,
    `薪资：${lead.salary || '（未写）'}`,
    `类型：${lead.kind === 'intern' ? '实习' : lead.kind === 'campus' ? '校招' : '未标注'}`,
    lead.cohort ? `届别：${lead.cohort} 届` : '届别：（JD 里没写）',
    lead.url ? `链接：${lead.url}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 组装岗位分析请求。
 * @param {{ lead: object, jd?: string, profile: string }} input
 */
export function buildAnalyzeMessages({ lead, jd = '', profile = '' }) {
  const user = [
    '【我的画像】',
    String(profile).trim() || '（画像为空：所有要求都应记为「未提供」）',
    '',
    '【岗位】',
    leadBrief(lead),
    jd ? `\n【JD 正文】\n${String(jd).slice(0, 6000)}` : '\n【JD 正文】\n（没有抓到 JD 正文：只能依据标题判断，结论里要说明这个局限）',
  ].join('\n');

  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: user },
  ];
}

/** 模型有时会包 ```json 或前后加一段话，都要能吃。 */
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

const clean = (value, max = 160) => String(value ?? '').trim().slice(0, max);

/**
 * 解析模型的岗位分析。
 *
 * 容错策略：结构不对不抛错（模型偶尔会漏字段），而是**降级并标注**——
 * 缺 verdict 就给最保守的「谨慎投递」，状态认不出就记「待确认」。
 * 宁可说得保守，也不能把不确定包装成确定。
 */
export function parseAnalysis(content) {
  const value = extractJson(content);

  const gates = (Array.isArray(value?.gates) ? value.gates : [])
    .map((item) => ({
      item: clean(item?.item, 60),
      status: GATE_STATUS.includes(clean(item?.status, 10)) ? clean(item?.status, 10) : '待确认',
      note: clean(item?.note, 120),
    }))
    .filter((item) => item.item)
    .slice(0, MAX_GATES);

  const matrix = (Array.isArray(value?.matrix) ? value.matrix : [])
    .map((item) => ({
      requirement: clean(item?.requirement, 80),
      weight: clean(item?.weight, 20) || '一般',
      evidence: clean(item?.evidence, 160) || '未提供',
      status: MATCH_STATUS.includes(clean(item?.status, 10)) ? clean(item?.status, 10) : '待确认',
      next: clean(item?.next, 120),
    }))
    .filter((item) => item.requirement)
    .slice(0, MAX_MATRIX);

  const fixes = (Array.isArray(value?.fixes) ? value.fixes : [])
    .map((item) => ({
      kind: FIX_KINDS.includes(clean(item?.kind, 10)) ? clean(item?.kind, 10) : '补证据',
      action: clean(item?.action, 140),
    }))
    .filter((item) => item.action)
    .slice(0, MAX_FIXES);

  const verdictRaw = clean(value?.verdict, 20);
  const verdict = VERDICTS.includes(verdictRaw) ? verdictRaw : '谨慎投递';

  const summary = clean(value?.summary, 200);
  if (!summary) throw new Error('模型没给结论（summary 为空），这次分析不能用');

  return {
    summary,
    verdict,
    gates,
    matrix,
    fixes,
    strategy: clean(value?.strategy, 200),
  };
}

/** 有没有硬门槛未满足 —— 有的话，任何「技术栈对口」都不该让人去投。 */
export function blockingGates(analysis) {
  return (analysis?.gates ?? []).filter((gate) => gate.status === '未满足');
}