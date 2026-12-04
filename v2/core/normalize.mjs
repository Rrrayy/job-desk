/**
 * core/normalize.mjs —— 城市与薪资归一化。纯函数，零 IO。
 *
 * 为什么必须做：真实岗位池里 **城市有 93 种写法**（「北京」471 条、「北京市」172 条
 * 是同一个地方；49 种写法带 `/` 或 `，` 分隔多个城市；还有省级的「广东」「福建」），
 * **薪资只有 5% 覆盖、60 种写法**（`18-26K/月`、`250-400/天`、`1-1.5万·14薪`、`4000-5000元`）。
 *
 * 不归一化的话：按城市筛会漏、按薪资排做不到、漏斗按城市切不了。
 *
 * 原则：**解析不出就返回 null，绝不猜。** 宁可让用户看到原文，也不要给一个错的数字。
 */

/**
 * 归一化规则的版本号。
 *
 * 为什么要有它：岗位落盘时会把「城市/薪资/届别/方向」算好存下来，之后读盘不再重算。
 * 规则一改，老数据里的结果就是旧的 —— 必须让版本号变一下才会重算。
 *
 * 这是踩过两次的坑：
 *   1. 改完 cohortYear 以为重扫就生效，结果一条没变（版本号没动，走了早退分支）
 *   2. 加了岗位方向规则，同样因为没升版本号，分布一个数都没变
 *
 * **改任何一个归一化/分类规则，都要把这里 +1。**
 */
export const NORM_VERSION = 7;

/** 直辖市：既是省也是市。 */
const MUNICIPALITIES = new Set(['北京', '上海', '天津', '重庆']);

/** 省级行政区（不含直辖市）。 */
const PROVINCES = new Set([
  '河北', '山西', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽', '福建', '江西',
  '山东', '河南', '湖北', '湖南', '广东', '海南', '四川', '贵州', '云南', '陕西',
  '甘肃', '青海', '台湾', '内蒙古', '广西', '西藏', '宁夏', '新疆', '香港', '澳门',
]);

/** 多城市分隔符：全角逗号、半角逗号、顿号、斜杠、竖线、分号、加号。 */
const SPLIT = /[，,、/｜|;；+＋·\u3001\uff0c]+/;

/** 常见后缀，剥掉后才是规范名。长的在前，避免「市」先吃掉「市辖区」这类。 */
const SUFFIXES = ['特别行政区', '自治区', '自治州', '新区', '地区', '市辖区', '省', '市', '区', '县'];

function stripSuffix(text) {
  let value = text.trim();
  for (const suffix of SUFFIXES) {
    if (value.length > suffix.length && value.endsWith(suffix)) {
      value = value.slice(0, -suffix.length);
      break;
    }
  }
  return value;
}

/** 常见外语城市/地名 → 规范中文名。海外 ATS 源会给出英文地名。 */
const ALIASES = new Map([
  ['singapore', '新加坡'],
  ['hong kong', '香港'],
  ['hongkong', '香港'],
  ['taipei', '台北'],
  ['taiwan', '台湾'],
  ['shanghai', '上海'],
  ['beijing', '北京'],
  ['shenzhen', '深圳'],
  ['hangzhou', '杭州'],
  ['guangzhou', '广州'],
  ['chengdu', '成都'],
  ['wuhan', '武汉'],
  ['nanjing', '南京'],
  ['suzhou', '苏州'],
  ['remote', '远程'],
  ['anywhere', '远程'],
  ['distributed', '远程'],
  ['global', '远程'],
]);

/**
 * 城市归一化。
 *
 * 招聘站地点常是复合串：`Beijing, China`、`Hybrid - Singapore`、`Remote - California`。
 * 不能把国家/工作方式当城市，也不能拿任意英文词当城市（`N/A` 会被拆成 N 和 A）。
 * 这里只接受：已知英文别名、中文地名、或显式「市/省/自治区」后缀；其他英文 token 跳过。
 *
 * @param {unknown} raw 原始城市字段
 * @returns {{ raw: string, cities: string[], provinces: string[] }}
 */
export function normalizeCity(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /^(n\/?a|not applicable|unknown|unspecified|remote)$/i.test(text)) {
    return { raw: text, cities: [], provinces: [] };
  }

  const cities = [];
  const provinces = [];
  // 括号通常是工作方式/地点补充，不应吞掉括号外的城市
  const cleaned = text.replace(/[（(][^）)]*[）)]/g, ' ');
  const parts = cleaned.split(/[，,、/｜|;；+＋·\u3001\uff0c]+/);

  for (const part of parts) {
    const pieces = part.split(/[-－—]/).map((value) => value.trim()).filter(Boolean);
    if (!pieces.length) continue;
    const head = pieces[0];

    // 连字符在不同源里既可能分城市，也可能是「北京-朝阳」这种 city-district。
    // 第一段是已知城市/省份时，只取它；若第一段是 Hybrid/Remote 等工作方式，
    // 忽略它并继续找后面的城市（例如「Hybrid - Singapore」）。
    const key = head.toLowerCase().replace(/\s+/g, ' ');

    // 工作方式在前、城市在后：`Hybrid - Singapore`。只取后面的已知城市；
    // `Remote - California` 则不把 California 猜成城市（可能是地点限制）。
    if (/^(hybrid|onsite|on-site|remote|distributed|wfh)$/i.test(head)) {
      for (const tail of pieces.slice(1)) {
        const tailKey = tail.toLowerCase().replace(/\s+/g, ' ');
        const canonical = ALIASES.get(tailKey);
        if (canonical && canonical !== '远程' && !cities.includes(canonical)) cities.push(canonical);
      }
      continue;
    }

    if (ALIASES.has(key)) {
      const canonical = ALIASES.get(key);
      if (canonical === '远程') continue; // 工作方式不是城市
      if (!cities.includes(canonical)) cities.push(canonical);
      continue;
    }

    // 国家名 / 地区限制 / 工作方式不算城市。ATS 的 overseas 固定地点不参与中国城市筛选。
    if (/^(china|prc|united states|usa|us|canada|uk|united kingdom|europe|emea|apac|asia|remote|hybrid|onsite|on-?site|distributed|global|worldwide)$/i.test(head)) continue;

    // 「深圳市南山区」「苏州市工业园区」：截到第一个「市」为止
    const cityEnd = head.indexOf('市');
    const core = cityEnd > 0 && cityEnd < head.length - 1 ? head.slice(0, cityEnd + 1) : head;
    const name = stripSuffix(core);
    if (!name) continue;

    if (MUNICIPALITIES.has(name)) {
      if (!cities.includes(name)) cities.push(name);
      if (!provinces.includes(name)) provinces.push(name);
      continue;
    }
    if (PROVINCES.has(name)) {
      if (!provinces.includes(name)) provinces.push(name);
      continue;
    }

    // 中文地点可保留（如合肥、青岛）；没有已知别名的纯英文词不猜是城市。
    if (/\p{Script=Han}/u.test(name) || /(?:市|州|地区|自治区)$/.test(head)) {
      if (!cities.includes(name)) cities.push(name);
    }
  }

  return { raw: text, cities, provinces };
}

/** 数字部分：允许千分位与小数。 */
const NUM = '([0-9]+(?:\\.[0-9]+)?)';

/** 「min-max」或单个值。 */
function rangeOf(text) {
  const both = new RegExp(`^${NUM}\\s*[-~至]\\s*${NUM}$`).exec(text.trim());
  if (both) return [Number(both[1]), Number(both[2])];
  const single = new RegExp(`^${NUM}$`).exec(text.trim());
  if (single) return [Number(single[1]), Number(single[1])];
  return null;
}

/**
 * 薪资归一化。
 *
 * 支持的写法（都来自真实数据）：
 * - `18-26K/月`、`18-26K·14薪`、`18-26K/月·14薪`
 * - `250-400/天`
 * - `1-1.5万`、`1-1.5万·13薪`
 * - `4000-5000元`
 * - `20-30K`（无单位时按「月」处理——这是招聘站的默认口径）
 *
 * @param {unknown} raw
 * @returns {{ min: number, max: number, unit: 'month'|'day'|'year', months: number, currency: 'CNY' } | null}
 */
export function normalizeSalary(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  // 「面议」「薪资面谈」「保密」这类不是数字，直接放弃
  if (!/[0-9]/.test(text)) return null;

  const monthsMatch = new RegExp(`(${NUM})\\s*薪`).exec(text);
  const months = monthsMatch ? Number(monthsMatch[1]) : 12;

  // 先看单位，再决定倍数
  const perDay = /\/\s*(天|日)|每天|日薪/.test(text);
  const perYear = /\/\s*年|年薪/.test(text);
  const inTenThousand = /万/.test(text);

  // 取「数字范围」那一段：去掉单位与「薪」后缀
  const core = text
    .replace(new RegExp(`${NUM}\\s*薪`, 'g'), '')
    .replace(/[Kk千]/g, '')
    .replace(/万/g, '')
    .replace(/元/g, '')
    .replace(/\/\s*(月|天|日|年|小时)/g, '')
    .replace(/[·・]/g, ' ')
    .trim();

  // 「18-26K/月·14薪」清完是 `18-26 `，取第一段
  const segment = core.split(/\s+/).find((piece) => /[0-9]/.test(piece)) ?? '';
  const range = rangeOf(segment);
  if (!range) return null;

  let [min, max] = range;
  // 单位决定倍数：万 → ×10000，K/千 → ×1000，元/天/年 → 原样
  const isWan = /万/.test(text);
  const isK = /[Kk千]/.test(text);
  const hasUnit = isWan || isK || /元|\/\s*(月|天|日|年)/.test(text);

  if (isWan) {
    min *= 10000;
    max *= 10000;
  } else if (isK) {
    min *= 1000;
    max *= 1000;
  } else if (!hasUnit) {
    // 「18-26」这种招聘站默认是 K；但「1」这种太模糊，宁可返回 null
    if (min < 5) return null;
    min *= 1000;
    max *= 1000;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= 0) return null;
  if (min > max) return null;

  return {
    min: Math.round(min),
    max: Math.round(max),
    unit: perDay ? 'day' : perYear ? 'year' : 'month',
    months: Number.isFinite(months) && months > 0 && months <= 24 ? months : 12,
    currency: 'CNY',
  };
}

/**
 * 折算成「元/月」，用于排序与筛选。日薪按 22 个工作日折，年薪按 12 个月折。
 * 解析不出返回 null。
 */
export function monthlyPay(pay) {
  if (!pay) return null;
  if (pay.unit === 'month') return Math.round((pay.min + pay.max) / 2);
  if (pay.unit === 'day') return Math.round(((pay.min + pay.max) / 2) * 22);
  if (pay.unit === 'year') return Math.round((pay.min + pay.max) / 2 / 12);
  return null;
}

/** 给人看的一行：`18-26K/月·14薪` → `18–26K/月`。解析不出就回原文。 */
export function describePay(raw) {
  const pay = normalizeSalary(raw);
  if (!pay) return String(raw ?? '');
  const unit = pay.unit === 'day' ? '天' : pay.unit === 'year' ? '年' : '月';
  const suffix = pay.months === 12 ? '' : `·${pay.months}薪`;

  // 千位以上统一用 K 表示，且「18-26K」而不是「18K-26K」
  if (pay.min >= 1000 && pay.max < 1_000_000) {
    const short = (value) => String(Math.round(value / 100) / 10);
    return `${short(pay.min)}-${short(pay.max)}K/${unit}${suffix}`;
  }
  return `${pay.min}-${pay.max}/${unit}${suffix}`;
}