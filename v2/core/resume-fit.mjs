/**
 * core/resume-fit.mjs —— 「我的这份简历，对这条 JD 来说差在哪」。
 *
 * 和 core/analyze.mjs 的区别：
 *   analyze   画像 vs JD    → 我这个人配不配这个岗
 *   resume-fit 简历 vs JD   → 我这份纸面材料能不能过筛、哪里会被追问
 *
 * 后者才是投递前的最后一道检查：很多「我不配」的错觉，其实是「简历没写清楚」；
 * 反过来也有「我配，但简历这句话会被面试官抓着问」的风险。
 *
 * 输出三块，对应三个真实问题：
 *   适合    —— 哪些点已经能打，投的时候别删
 *   补强    —— 哪些点有素材但没写出来 / 写法太弱
 *   风险    —— 哪些表述会被追问、或与 JD 硬门槛冲突
 */

const MAX_FITS = 6;
const MAX_GAPS = 6;
const MAX_RISKS = 5;
const MAX_ACTIONS = 6;

const SYSTEM = [
  '你是一名帮本科生改简历的顾问。用户会给你：一份**现成的简历**，和一条**目标 JD**。',
  '任务：判断这份简历对这条 JD 的适配情况，并指出怎么改。',
  '',
  '三块输出，各自对应一个问题：',
  '· fits   —— 适合：简历里哪些内容正好对上 JD，投的时候保留；',
  '· gaps   —— 补强：有素材但没写出来，或写得太弱的点；',
  '· risks  —— 风险：会被面试官抓着问、或与 JD 硬门槛冲突、或表述可能夸大的地方。',
  '',
  '硬性规则：',
  '1. 只能依据简历与 JD 里出现的内容，不要新增经历、技术栈、指标。',
  '2. 不许输出百分比、分数、等级。',
  '3. 每条都要指出**具体位置**（哪一句 / 哪一段），不要泛泛而谈。',
  '4. 建议必须是「改这一句怎么说」，不要写「多学习」「提升能力」。',
  '5. 如果 JD 有硬门槛（学历、届别、年限）而简历明显不符，必须进 risks，且 verdict 不能是「可以投」。',
  '',
  'verdict 四选一：直接投 / 改一改再投 / 补材料再投 / 这条别投',
  '',
  '只输出 JSON：',
  '{"summary":"一句话结论","verdict":"四选一",',
  ' "fits":[{"point":"对上 JD 的哪条要求","where":"简历里的哪一句"}],',
  ' "gaps":[{"point":"差在哪","where":"对应简历位置","action":"具体怎么改"}],',
  ' "risks":[{"point":"风险点","why":"为什么会被追问或扣分"}],',
  ' "actions":[{"where":"简历位置","before":"原句","after":"建议改成"}]}',
].join('\n');

const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/** 组装请求。 */
export function buildFitMessages({ resumeMarkdown, jd, directionLabel = '' }) {
  const user = [
    directionLabel ? `【这份简历的方向】${directionLabel}` : '【这份简历的方向】（未标注）',
    '',
    '【我的简历】',
    String(resumeMarkdown).trim().slice(0, 8000),
    '',
    '【目标 JD】',
    String(jd).trim().slice(0, 8000),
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

export const FIT_VERDICTS = ['直接投', '改一改再投', '补材料再投', '这条别投'];

/**
 * 解析诊断结果。
 *
 * 容错原则同上：认不出的 verdict 取「改一改再投」（中间档，既不鼓励裸投也不劝退），
 * 但 summary 缺失就整份作废 —— 连结论都没有的诊断没有价值。
 */
export function parseFit(content) {
  const value = extractJson(content);

  const fits = (Array.isArray(value?.fits) ? value.fits : [])
    .map((item) => ({ point: clean(item?.point, 120), where: clean(item?.where, 160) }))
    .filter((item) => item.point)
    .slice(0, MAX_FITS);

  const gaps = (Array.isArray(value?.gaps) ? value.gaps : [])
    .map((item) => ({
      point: clean(item?.point, 120),
      where: clean(item?.where, 160),
      action: clean(item?.action, 200),
    }))
    .filter((item) => item.point)
    .slice(0, MAX_GAPS);

  const risks = (Array.isArray(value?.risks) ? value.risks : [])
    .map((item) => ({ point: clean(item?.point, 120), why: clean(item?.why, 200) }))
    .filter((item) => item.point)
    .slice(0, MAX_RISKS);

  const actions = (Array.isArray(value?.actions) ? value.actions : [])
    .map((item) => ({
      where: clean(item?.where, 120),
      before: clean(item?.before, 240),
      after: clean(item?.after, 300),
    }))
    .filter((item) => item.after)
    .slice(0, MAX_ACTIONS);

  const summary = clean(value?.summary, 200);
  if (!summary) throw new Error('模型没给结论（summary 为空），这次诊断不能用');

  const verdictRaw = clean(value?.verdict, 20);
  const verdict = FIT_VERDICTS.includes(verdictRaw) ? verdictRaw : '改一改再投';

  return { summary, verdict, fits, gaps, risks, actions };
}