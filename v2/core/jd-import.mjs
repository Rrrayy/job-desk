/**
 * core/jd-import.mjs —— 把一段「贴进来的 JD」或「一张招聘截图」变成可分析的结构。
 *
 * 为什么要单独一层：
 * 1. 用户贴进来的 JD 往往混着导航文字、公司介绍、投递按钮文案；
 * 2. 截图里是图片，得先读成文字（这一步必须由支持视觉的模型做）；
 * 3. 两条入口最后要汇成同一个结构，后面的诊断才能一套逻辑。
 */

const MAX_JD_CHARS = 8000;

/** 把识别的/Paste 的文本收拾干净：去空行、去重复空白、封顶长度。 */
export function normalizeJdText(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    // 空行一律去掉：这段文本只用来喂模型和比对，留空行只会让 prompt 里全是空白
    .filter((line) => line !== '')
    .join('\n')
    .trim()
    .slice(0, MAX_JD_CHARS);
}

/** 看起来像不像一段 JD（用来挡住「把公司名贴进来就点分析」）。 */
export function looksLikeJd(text) {
  const value = String(text ?? '');
  // 门槛定在 24 字：一条精简的 JD（「岗位职责：…要求：…」）可能只有三十来字，
  // 卡 40 会把真实 JD 挡在外面；再短就真的不像招聘内容了。
  if (value.length < 24) return false;
  const hits = ['职责', '要求', '任职', '岗位', '负责', '熟悉', '掌握', '优先', '学历', '届', '实习', '薪资', '工作地点'];
  return hits.filter((word) => value.includes(word)).length >= 2;
}

const SYSTEM = [
  '你是一个招聘信息整理助手。用户会给你一段招聘页的文字，或一张招聘页截图。',
  '任务：把岗位要求整理成结构化字段。',
  '',
  '规则：',
  '1. 只提取页面上真实存在的信息，没有的字段留空字符串，不要编。',
  '2. 「jd」字段放整理后的正文：职责 + 要求，去掉导航、广告、公司简介、投递按钮这类噪音。',
  '3. 不要把「优先」「了解」「加分」升级成硬性要求，原样保留措辞。',
  '4. 如果看到明确的学历 / 届别 / 年限门槛，写进 hardRequirements。',
  '5. 薪资只填招聘页明确写出的范围，没有就留空字符串。',
  '',
  '只输出 JSON：',
  '{"company":"","title":"","city":"","salary":"","jd":"整理后的正文",',
  ' "hardRequirements":["硕士及以上","2027 届"],',
  ' "keywords":["C++","多线程"]}',
].join('\n');

/** 从纯文本构造识别请求。 */
export function buildJdTextMessages({ text }) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `【招聘页文字】\n${normalizeJdText(text)}` },
  ];
}

/**
 * 从截图构造识别请求（多模态）。
 *
 * 注意：这条路径要求模型本身支持看图（如 qwen-vl / gpt-4o）。
 * 不支持的模型会被服务端拒绝，前端会提示改用粘贴文本 —— 不假装能识别。
 */
export function buildJdImageMessages({ imageDataUrl }) {
  return [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: [
        { type: 'text', text: '这是招聘页的截图，请把岗位要求整理成 JSON。' },
        { type: 'image_url', image_url: { url: String(imageDataUrl) } },
      ],
    },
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

const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max);

/** 解析识别结果。 */
export function parseJdExtract(content) {
  const value = extractJson(content);
  const jd = normalizeJdText(value?.jd ?? '');
  if (!jd) throw new Error('模型没提取到岗位正文（可能这张图不是招聘页）');

  return {
    company: clean(value?.company, 60),
    title: clean(value?.title, 80),
    city: clean(value?.city, 30),
    salary: clean(value?.salary, 100),
    jd,
    hardRequirements: (Array.isArray(value?.hardRequirements) ? value.hardRequirements : [])
      .map((item) => clean(item, 40))
      .filter(Boolean)
      .slice(0, 8),
    keywords: (Array.isArray(value?.keywords) ? value.keywords : [])
      .map((item) => clean(item, 30))
      .filter(Boolean)
      .slice(0, 20),
  };
}
