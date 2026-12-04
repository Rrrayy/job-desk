/**
 * core/review.mjs —— 第二双眼睛：给 AI 的结论做「有据可查」审计。
 *
 * 为什么需要：同一个上下文里，模型会认同自己刚写的东西。
 * 行业做法（ai-job-search）是把草稿交给一个**全新上下文**的评审者，
 * 它看不到起草时的推理，只拿「草稿 + JD + 画像」独立判断。
 *
 * 评审者只做三件事，**不改写**：
 *   1. 找出没有依据的表述（groundedness）
 *   2. 找出越界的强动词（overreach）：只在"参与"却有"主导"
 *   3. 找出被漏掉的关键要求（missed）
 *
 * 代价：一次分析变成两次调用。所以只用在「值得的决策」上：
 * 岗位分析、简历诊断。打分这类轻判断仍然单次。
 */

const MAX_ITEMS = 6;

const SYSTEM = [
  '你是独立评审者。有人写好了一份求职分析，你的任务不是重写，而是审计它是否站得住。',
  '你看不到起草者的推理过程，只能依据这三样东西：草稿、岗位 JD、候选人画像。',
  '',
  '只做三件事：',
  '1. groundedness：草稿里哪些说法在 JD 或画像里**找不到依据**（列出原话片段）。',
  '2. overreach：哪些表述**超出了证据**（例如只在画像里"参与"却写成"主导/负责"）。',
  '3. missed：JD 里有哪些**明确要求**被草稿漏掉了。',
  '',
  '硬性规则：',
  '· 不许改写草稿，不许给新建议，只指出问题。',
  '· 每条都要引用草稿里的原话或 JD 里的原话，指不出来就不要写。',
  '· 找不到问题就判「可用」，不要为了显得有用而硬挑。',
  '· 不要评价文笔、结构、语气。',
  '',
  '只输出 JSON：',
  '{"verdict":"可用"|"需修正",',
  ' "unsupported":[{"claim":"草稿原话","why":"在哪里找不到依据"}],',
  ' "overreach":[{"claim":"草稿原话","why":"证据只支持到什么程度"}],',
  ' "missed":[{"requirement":"JD 原话","why":"为什么重要"}]}',
].join('\n');

const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);

function extractJson(text) {
  const raw = String(text ?? '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error(`评审者没给 JSON：${raw.slice(0, 120)}`);
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error(`评审者给的 JSON 不合法：${candidate.slice(0, 120)}`);
  }
}

/**
 * 组装评审请求。
 * @param {{ kind: 'analysis'|'fit', draft: object, jd?: string, profile?: string, resumeMarkdown?: string }} input
 */
export function buildReviewMessages({ kind, draft, jd = '', profile = '', resumeMarkdown = '' }) {
  const material = [
    '【候选人的画像】',
    String(profile).trim() || '（画像为空）',
    '',
    resumeMarkdown ? '【候选人当前的简历】' : '',
    resumeMarkdown ? String(resumeMarkdown).trim().slice(0, 6000) : '',
    '',
    '【岗位 JD】',
    String(jd).trim().slice(0, 6000) || '（没有 JD 正文，只能审"是否引用了不存在的 JD"）',
    '',
    `【待审草的${kind === 'fit' ? '简历诊断' : '岗位分析'}（JSON）】`,
    JSON.stringify(draft, null, 1).slice(0, 6000),
  ]
    .filter((line) => line !== '')
    .join('\n');

  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: material },
  ];
}

/**
 * 解析评审结果。
 *
 * 评审失败**不能拖垮主流程**：主结论已经产出了，评审只是附加信息。
 * 所以调用方（服务端）拿到异常时应当降级成「评审不可用」，而不是整次分析报错。
 */
export function parseReview(content) {
  const value = extractJson(content);

  const unsupported = (Array.isArray(value?.unsupported) ? value.unsupported : [])
    .map((item) => ({ claim: clean(item?.claim, 160), why: clean(item?.why, 200) }))
    .filter((item) => item.claim)
    .slice(0, MAX_ITEMS);

  const overreach = (Array.isArray(value?.overreach) ? value.overreach : [])
    .map((item) => ({ claim: clean(item?.claim, 160), why: clean(item?.why, 200) }))
    .filter((item) => item.claim)
    .slice(0, MAX_ITEMS);

  const missed = (Array.isArray(value?.missed) ? value.missed : [])
    .map((item) => ({ requirement: clean(item?.requirement, 160), why: clean(item?.why, 200) }))
    .filter((item) => item.requirement)
    .slice(0, MAX_ITEMS);

  const verdict = clean(value?.verdict, 10) === '需修正' ? '需修正' : '可用';
  const total = unsupported.length + overreach.length + missed.length;

  // 判了「需修正」却一条问题都没列 —— 这种自相矛盾按「可用」处理，别用空问题吓人
  return { verdict: verdict === '需修正' && total === 0 ? '可用' : verdict, unsupported, overreach, missed, total };
}