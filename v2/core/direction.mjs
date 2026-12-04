/**
 * core/direction.mjs —— 岗位方向分类。纯函数，零 IO。
 *
 * 为什么要它：池子里 2100+ 条岗位，只有「实习/校招」一个维度是不够的 ——
 * 「市场专员」「算法工程师」「后端开发」混在一张表里，筛不了、也没法统计。
 *
 * 分类原则：
 * 1. **规则有序，先匹配先赢**。「数据产品经理」是产品经理，不是数据开发；
 *    「AI Agent 全栈工程师」落点在全栈。顺序本身就是知识。
 * 2. **只看标题，标题判不出才看 JD 开头**。判不出来的进「其他」，不硬塞进最近的一类。
 * 3. 粒度以「能不能帮我排除掉一半岗位」为准，不求学术准确。
 */

/** 方向定义。顺序即优先级（前面的先匹配）。 */
export const DIRECTIONS = [
  // 具体/专门的技术方向优先于业务方向泛词。
  // 例如「安全工程师（安全运营）」是安全，不是运营；「数据工程师」是数据，不是设计。
  { key: 'security', label: '安全', pattern: /(网络安全|安全工程师|安全研究|安全研发|安全测试|信息安全|渗透测试|渗透|攻防|逆向|安全合规)/i },
  { key: 'embedded', label: '嵌入式/硬件', pattern: /(嵌入式|硬件|单片机|FPGA|PCB|驱动|固件|射频|电路|电气|机械|结构工程|工艺|制造技术|器件|光学)/i },
  { key: 'infra', label: '基础架构/中间件', pattern: /(基础架构|架构师|中间件|分布式|存储|数据库|内核|编译器|虚拟机|容器|消息队列|调度|Linux)/i },
  { key: 'data', label: '数据', pattern: /(数据工程师|数据开发|数据分析|数据科学|数仓|数据仓库|数据平台|数据治理|数据管线|BI\b|ETL|数据挖掘|大数据)/i },
  { key: 'trainee', label: '管培/储备', pattern: /(管培生|管理培训生|储备干部|管培)/i },
  { key: 'product', label: '产品', pattern: /(产品经理|产品专员|产品助理|产品规划|产品设计|产品开发专员)/i },
  { key: 'design', label: '设计', pattern: /(交互设计|视觉设计|UI\s*设计|UX|用户体验|平面设计|美术|设计师|设计助理)/i },
  { key: 'operation', label: '运营', pattern: /(运营|用户增长|内容增长|社区|活动策划|增长)/i },
  { key: 'marketing', label: '市场/品牌', pattern: /(市场|品牌|投放|营销|公关|广告|商务拓展|BD|校园大使|校园合伙人)/i },
  { key: 'sales', label: '销售/商务', pattern: /(销售|客户经理|渠道|大客户|客户成功|售前|商务)/i },
  { key: 'support', label: '职能', pattern: /(HR|人力|招聘|行政|财务|会计|法务|合规专员|学术合作|证券事务|培训助理|党群)/i },
  { key: 'delivery', label: '交付/实施', pattern: /(交付|实施|技术支持|支持顾问|项目经理|项目管理|TPM)/i },
  { key: 'supply', label: '供应链/采购', pattern: /(采购|供应链|关务|物流|仓储|计划工程师|SQE|质检|选品)/i },
  { key: 'content', label: '内容/教育', pattern: /(主讲|教师|教研|课程|编辑|内容审核|译者|翻译)/i },
  // 全栈排在「大模型」「后端」之前：「AI Agent 全栈工程师」的落点在全栈
  { key: 'fullstack', label: '全栈', pattern: /(全栈|Full\s*-?\s*Stack)/i },
  { key: 'llm', label: '大模型/AI 应用', pattern: /(大模型|LLM|AIGC|Agent|RAG|Prompt|推理优化|训练优化|AI\s*应用|生成式|向量检索)/i },
  { key: 'algorithm', label: '算法', pattern: /(算法|机器学习|深度学习|计算机视觉|视觉|多模态|NLP|推荐|搜索|语音|感知|运动控制|具身)/i },
  { key: 'client', label: '客户端', pattern: /(iOS|Android|安卓|客户端|桌面端|Electron|Flutter|React\s*Native|鸿蒙|HarmonyOS)/i },
  { key: 'frontend', label: '前端', pattern: /(前端|H5|Vue|React|Angular|小程序|Node\.js)/i },
  { key: 'test', label: '测试', pattern: /(测试|QA|测开|质量保障|质量工程师|研发质量|自动化测试)/i },
  { key: 'sre', label: '运维/SRE', pattern: /(运维|SRE|DevOps|K8s|Kubernetes|DBA|系统管理|IT\s*支持|网络工程)/i },
  { key: 'game', label: '游戏', pattern: /(游戏|引擎|U3D|Unity|Unreal|图形|渲染)/i },
  { key: 'backend', label: '后端', pattern: /(后端|服务端|后台开发|Java|Golang|Go\s*开发|Python\s*开发|C\+\+|C#|PHP|Ruby|微服务|API\s*开发)/i },
  { key: 'swe', label: '通用研发', pattern: /(软件工程师|软件开发|软件研发|研发工程师|开发工程师|程序员|技术专家)/i },
];

const LABELS = new Map(DIRECTIONS.map((item) => [item.key, item.label]));

/**
 * 判断一条岗位的方向。
 *
 * @param {string} title 岗位名
 * @param {string} [jd] JD 正文（标题判不出时才用）
 * @returns {{ key: string, label: string }}
 */
export function classifyDirection(title, jd = '') {
  const headline = String(title ?? '');
  for (const direction of DIRECTIONS) {
    if (direction.pattern.test(headline)) return { key: direction.key, label: direction.label };
  }

  // 标题判不出才看 JD —— 只看开头 300 字，结尾的「其他职责」容易误伤
  const body = String(jd ?? '').slice(0, 300);
  if (body) {
    for (const direction of DIRECTIONS) {
      if (direction.pattern.test(body)) return { key: direction.key, label: direction.label };
    }
  }

  return { key: 'other', label: '其他' };
}

/** 方向的展示名。未知 key 回退到 key 本身，方便排查。 */
export function directionLabel(key) {
  return LABELS.get(key) ?? (key === 'other' ? '其他' : String(key ?? ''));
}

/** 统计一批岗位的方向分布，按数量降序。 */
export function countDirections(leads) {
  const counts = new Map();
  for (const lead of leads ?? []) {
    const key = lead?.direction ?? 'other';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, label: directionLabel(key), count }))
    .sort((a, b) => b.count - a.count);
}