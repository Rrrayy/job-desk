/**
 * core/resume-templates.mjs —— 12 个简历方向（内容骨架）。
 *
 * 为什么不是「每条岗位生成一份」：池子里两千多条岗位，一人一投 →
 * 简历会碎成几百份互不一致的文件，改一处要改几百处，也回答不了
 * 「我现在的主力简历是哪份」。
 *
 * ## 方向到底改变了什么（这是第一版最大的错误）
 *
 * 第一版只按方向关键词**重排** bullet，结果六份模板 26 行里只差 2–4 行（94% 相同）——
 * 因为当画像里只有后端项目时，重排根本改变不了内容。
 *
 * 真实做法（参考各岗位简历要点与 ATS 模板库）是**方向决定结构**：
 *
 *   1. **求职意向**：写死这个方向投什么岗，而不是「技术类岗位」
 *   2. **章节与顺序**：算法岗要论文/竞赛在前，后端岗项目在前
 *   3. **取舍不是排序**：不相关的项目**直接不出现**，而不是排到后面
 *   4. **技能围绕主栈**：投后端时不要把前端栈顶上去（技术超市是负信号）
 *   5. **素材不够就说不够**：宁可给一份短而诚实的简历，也不给一份看起来一样的假简历
 *
 * ## 12 个方向为什么必须真的不一样（模板库版）
 *
 * 简历页变成「模板库」之后，12 张缩略图并排摆着 —— 只要看起来一样，
 * 「94% 相同」就不再是文案问题而是肉眼可见的失败。所以差异靠三条**可测**的东西守住：
 *
 *   ① `sections` 章节顺序 12 个序列两两不同；
 *   ② `sectionTitles` 同一章节在不同方向里叫不同名字（llm 的「研究与项目」、security 的「安全实践」）；
 *   ③ `summaryLine` + `mustStack`（首屏那一行写什么）。
 *
 * 测试用 `structuralSignature()` 把这三条钉死。
 *
 * ## 12 个方向之间没有内容继承
 *
 * backend / cpp / java / go 是「后端族的主语言侧重」。`family` 只用于界面分组，
 * **内容字段一律各自写**（target / sections / sectionTitles / terms / mustStack / defaultLayout）。
 * 一旦让 cpp 继承 backend 的 sections，必然重新长出「94% 相同」。
 */

/** 技能分组：用来判断某个技能属于哪个方向，从而决定排序与取舍。 */
const SKILL_GROUPS = [
  { key: 'lang', pattern: /^(c\+\+|c#|java|go|golang|python|rust|javascript|typescript|php|ruby|kotlin|swift|sql)$/i },
  { key: 'backend', pattern: /(spring|django|flask|fastapi|express|muduo|rpc|grpc|protobuf|服务端|接口|并发|多线程|线程池|epoll|内存|连接池)/i },
  { key: 'data', pattern: /(mysql|postgres|postgresql|redis|sqlite|mongo|kafka|rabbit|mq|elasticsearch|pgvector|数仓|etl)/i },
  { key: 'infra', pattern: /(linux|docker|k8s|kubernetes|nginx|prometheus|cmake|gdb|git|ci|cd|github actions|jenkins|内核|网络|告警|监控)/i },
  { key: 'frontend', pattern: /(vue|react|angular|svelte|tailwind|css|html|webpack|vite|小程序|组件|前端|typescript)/i },
  { key: 'ai', pattern: /(pytorch|tensorflow|llm|大模型|rag|embedding|向量|推理|微调|lora|transformer|nlp|cv|agent|prompt)/i },
  { key: 'test', pattern: /(测试|jest|pytest|selenium|playwright|junit|用例|自动化|质量|压测|回归)/i },
  { key: 'security', pattern: /(安全|漏洞|注入|saST|ctf|owasp|渗透|加固|审计)/i },
];

/**
 * 方向族：**只用于界面分组与兜底**，不参与内容继承。
 *
 * 卡片上按族连排（后端族 4 张挨在一起），只是让「C++ / Java / Go 其实是三种 JD」
 * 这件事看起来有序，而不是让它们共用章节。
 */
export const RESUME_DIRECTION_FAMILIES = [
  { key: 'backend', label: '后端', defaultLayout: 'clean', fallbackSections: ['intent', 'projects', 'skills', 'education'] },
  { key: 'ai', label: '算法 / AI', defaultLayout: 'modern', fallbackSections: ['projects', 'intent', 'skills', 'education'] },
  { key: 'frontend', label: '前端', defaultLayout: 'modern', fallbackSections: ['projects', 'skills', 'intent', 'education'] },
  { key: 'test', label: '质量', defaultLayout: 'clean', fallbackSections: ['intent', 'skills', 'projects', 'education'] },
  { key: 'infra', label: '基础设施', defaultLayout: 'clean', fallbackSections: ['intent', 'projects', 'education', 'skills'] },
  { key: 'sre', label: '运维 / 安全', defaultLayout: 'clean', fallbackSections: ['intent', 'skills', 'projects', 'internships'] },
];

/** 章节默认标题；方向可以用 `sectionTitles` 改名。 */
export const DEFAULT_SECTION_TITLES = {
  intent: '求职意向',
  education: '教育背景',
  internships: '实习经历',
  projects: '项目经历',
  skills: '技能',
  awards: '奖项 / 竞赛',
};

/**
 * 简历方向（12 个）。
 *
 * `sections` 是章节顺序 —— 这是方向之间最本质的差别，不是装饰。
 * `keywords` 会被当成伪 JD 参与相关度计算（复用 buildResume 的排序能力）。
 * `terms` 是打分用的技术词：决定 bullet 取舍与「主栈」那一行。
 * `mustStack` 是主栈锚点：画像里一个技能都没命中时，至少还有一个能说的锚。
 */
export const RESUME_DIRECTIONS = [
  {
    key: 'backend',
    family: 'backend',
    order: 10,
    label: '后端 / 服务端',
    short: '后端 · 服务端开发',
    probe: '筛的是服务设计：接口、缓存、一致性、消息队列',
    target: '后端开发工程师',
    focus: '服务端接口、数据库、缓存、并发',
    keywords: '后端 服务端 微服务 API 高并发 C++ Java Go 分布式 数据库 Redis 缓存 消息队列 接口 线程池',
    // 打分用的技术词（和 JD 用语分开）：投后端时，bullet 里写「服务发现/请求/校验」才算数
    terms: ['接口', '服务发现', '请求', '校验', 'API', 'FastAPI', '数据库', '缓存', '一致性哈希', '异步', '回调'],
    mustStack: ['Java', 'Go', 'C++', 'Redis', 'MySQL', 'Kafka'],
    sections: ['intent', 'projects', 'skills', 'education'],
    sectionTitles: { intent: '求职意向', projects: '项目经历', skills: '技术栈' },
    summaryLine: '{target}方向 · {projects} 个相关项目 · 主栈 {stack}',
    searchTags: ['后端', '服务端', '微服务', 'API', '分布式'],
    defaultLayout: 'clean',
  },
  {
    key: 'cpp',
    family: 'backend',
    order: 20,
    label: 'C++ 开发模板',
    short: 'C++ · 后端开发',
    probe: '筛的是语言基本功：内存、并发、网络、编译',
    target: 'C++ 后端开发工程师',
    focus: '事件循环、内存管理、零拷贝、编译期优化',
    keywords: 'C++ 后端 服务端 高并发 epoll 内存池 网络编程 零拷贝 编译 多线程 Linux 事件循环 CMake',
    terms: ['C++', 'epoll', '内存池', '零拷贝', 'ASan', 'CMake', 'muduo', '粘包', 'size class', '无锁', '事件循环'],
    mustStack: ['C++17/20', 'Linux', 'epoll', '多线程'],
    // C++ 校招先看学校/课程/编译环境，再看「造轮子」项目
    sections: ['intent', 'education', 'projects', 'skills'],
    sectionTitles: {
      intent: '求职意向',
      education: '教育背景（课程与编译环境）',
      projects: '项目经历（造轮子）',
      skills: '技术栈（主栈 C++）',
    },
    summaryLine: '{target}：{projects} 个造轮子项目，主栈 {stack}',
    searchTags: ['C++', 'C++11', 'C++17', 'C++20', '后端', 'Linux', '底层'],
    defaultLayout: 'clean',
  },
  {
    key: 'java',
    family: 'backend',
    order: 30,
    label: 'Java 开发模板',
    short: 'Java · 后端开发',
    probe: '筛的是工程体系：JVM、GC、Spring、并发包',
    target: 'Java 后端开发工程师',
    focus: 'JVM 调优、Spring 体系、GC、线程池参数',
    keywords: 'Java 后端 JVM GC Spring MyBatis 线程池 微服务 分布式事务 中间件 监控',
    terms: ['Java', 'JVM', 'GC', 'Spring', 'MyBatis', '线程池', 'JDK', '分布式事务', '本地消息表', 'Full GC', '定时补偿'],
    mustStack: ['Java', 'JVM', 'Spring Boot', 'MySQL'],
    // Java 岗最看重「在 Java 体系里实习过」，实习提到最前
    sections: ['intent', 'internships', 'projects', 'skills', 'education'],
    sectionTitles: {
      intent: '求职定位',
      internships: '实习经历（Java 体系）',
      projects: '项目经历',
      skills: '技术栈（主栈 Java）',
    },
    summaryLine: '{target} · {projects} 个后端项目 · 主栈 {stack}',
    searchTags: ['Java', 'JDK', 'JVM', 'Spring', '后端', '服务端'],
    defaultLayout: 'clean',
  },
  {
    key: 'go',
    family: 'backend',
    order: 40,
    label: 'Go 开发模板',
    short: 'Go · 后端开发',
    probe: '筛的是云原生：goroutine、channel、调度、K8s',
    target: 'Go 后端开发工程师',
    focus: 'goroutine 调度、channel、context 超时、K8s 控制器',
    keywords: 'Go Golang 云原生 Kubernetes K8s 微服务 网关 goroutine channel 高并发 开源',
    terms: ['Go', 'Golang', 'goroutine', 'channel', 'context', 'Kubernetes', 'etcd', '限流', '熔断', '云原生'],
    mustStack: ['Go', 'Kubernetes', 'Docker', 'gRPC'],
    // Go/云原生岗看项目与开源，实习做补充
    sections: ['intent', 'projects', 'internships', 'skills'],
    sectionTitles: {
      intent: '求职定位',
      projects: '项目与开源',
      internships: '实习补充',
      skills: '技术栈（主栈 Go）',
    },
    summaryLine: '{target} · {projects} 个云原生项目 · 主栈 {stack}',
    searchTags: ['Go', 'Golang', '云原生', 'K8s', '后端'],
    defaultLayout: 'clean',
  },
  {
    key: 'llm',
    family: 'ai',
    order: 50,
    label: '大模型 / AI 应用',
    short: '大模型 · 应用开发',
    probe: '筛的是作品：RAG 效果、评测口径、幻觉率',
    target: '大模型 / AI 应用工程师',
    focus: 'RAG、Agent、推理与评测',
    keywords: '大模型 LLM RAG Agent 推理优化 向量检索 Prompt 微调 多模态 embedding 模型评测',
    terms: ['LLM', 'RAG', 'Agent', '向量', 'embedding', '推理', '模型', 'prompt', '检索', '幻觉', 'chunk'],
    mustStack: ['Python', 'PyTorch', 'LLM', 'RAG'],
    // RAG/Agent 作品就是硬通货，项目必须第一屏
    sections: ['projects', 'intent', 'skills', 'education'],
    sectionTitles: {
      intent: '自我定位',
      projects: '研究与项目',
      // 注意：技能章节名必须仍含「技术栈/技能」——
      // renderLayout 的标签化与侧栏归类都靠这个字面判断，改了字面会让整节内容消失。
      skills: '模型与工具（技术栈）',
    },
    summaryLine: '{target} · {projects} 个模型应用项目 · 主栈 {stack}',
    searchTags: ['大模型', 'LLM', 'RAG', 'Agent', 'AI', '向量'],
    defaultLayout: 'modern',
  },
  {
    key: 'agent',
    family: 'ai',
    order: 60,
    label: 'AI Agent 模板',
    short: 'AI Agent · 工程',
    probe: '筛的是编排能力：工具调用、失败重试、评测集',
    target: 'AI Agent 工程师',
    focus: '工具编排、意图路由、失败兜底、任务完成率',
    keywords: 'Agent 智能体 工具调用 function call 编排 意图路由 工作流 重试 评测 LLM',
    terms: ['Agent', '工具', '编排', '路由', '重试', '兜底', '任务', '意图', '工作流', 'function call'],
    mustStack: ['Python', 'LLM', 'Agent', 'Prompt'],
    // Agent 岗常见「黑客松/开源」加分项，奖项单独一节
    sections: ['intent', 'projects', 'awards', 'skills', 'education'],
    sectionTitles: {
      intent: '自我定位',
      projects: 'Agent 作品',
      awards: '竞赛 / 开源',
      skills: '工具链与技术栈',
    },
    summaryLine: '{target} · {projects} 个 Agent 作品 · 主栈 {stack}',
    searchTags: ['Agent', '智能体', 'LLM', '编排', 'AI'],
    defaultLayout: 'modern',
  },
  {
    key: 'algorithm',
    family: 'ai',
    order: 70,
    label: '算法',
    short: '算法 · 机器学习',
    probe: '筛的是实验：论文、竞赛、指标与消融',
    target: '算法工程师',
    focus: '模型、数据、实验指标',
    keywords: '算法 机器学习 深度学习 推荐 搜索 NLP 视觉 模型训练 特征工程 pytorch 指标',
    terms: ['算法', '模型', '训练', '特征', '指标', 'pytorch', 'AUC', '准确率', '数据集', '召回', '双塔'],
    mustStack: ['Python', 'PyTorch', '推荐 / CV', '论文'],
    // 算法岗先看论文/竞赛，技能反而最后
    sections: ['awards', 'projects', 'intent', 'education', 'skills'],
    sectionTitles: {
      intent: '自我定位',
      awards: '论文与竞赛',
      projects: '科研项目',
      skills: '技能与工具',
    },
    summaryLine: '{target}：{projects} 个科研项目 · 指标与消融齐备',
    searchTags: ['算法', '机器学习', '深度学习', '推荐', 'CV', 'NLP'],
    defaultLayout: 'onepage',
  },
  {
    key: 'frontend',
    family: 'frontend',
    order: 80,
    label: '前端 / 全栈',
    short: '前端 · 全栈',
    probe: '筛的是作品集：交互细节、工程化、首屏性能',
    target: '前端 / 全栈工程师',
    focus: '组件、工程化、性能优化',
    keywords: '前端 全栈 Vue React 小程序 Node.js TypeScript 组件 页面性能 工程化 webpack vite',
    terms: ['Vue', 'React', '组件', '页面', '样式', '交互', '小程序', 'webpack', 'vite', 'TypeScript', '虚拟列表'],
    mustStack: ['TypeScript', 'Vue / React', 'Vite', 'CSS'],
    // 前端看作品集与工程化，技能紧跟作品
    sections: ['projects', 'skills', 'intent', 'education'],
    sectionTitles: {
      intent: '一句话介绍',
      projects: '作品集',
      skills: '技术栈',
    },
    summaryLine: '{target} · {projects} 个作品 · 主栈 {stack}',
    searchTags: ['前端', '全栈', 'Vue', 'React', 'TypeScript'],
    defaultLayout: 'modern',
  },
  {
    key: 'test',
    family: 'test',
    order: 90,
    label: '测试 / 质量',
    short: '测试 · 质量',
    probe: '筛的是质量意识：用例设计、自动化、压测口径',
    target: '测试开发工程师',
    focus: '自动化、用例设计、质量保障',
    keywords: '测试 自动化测试 测开 质量保障 用例 压测 缺陷 回归 pytest selenium 工具链',
    terms: ['压测', '基准', '用例', '回归', '缺陷', 'ASan', '校验', '验证', 'QPS', '评测', '参数化'],
    mustStack: ['Pytest', 'Selenium', 'JMeter', 'CI'],
    // 测试岗先亮工具链（pytest/JUnit/压测），再看用在哪些项目
    sections: ['intent', 'skills', 'projects', 'education'],
    sectionTitles: {
      intent: '一句话介绍',
      skills: '测试技能与工具链',
      projects: '被测试的系统',
    },
    summaryLine: '{target} · {projects} 个被测系统 · 工具链 {stack}',
    searchTags: ['测试', '测开', '质量', '自动化', '压测'],
    defaultLayout: 'clean',
  },
  {
    key: 'infra',
    family: 'infra',
    order: 100,
    label: '基础架构 / 中间件',
    short: '基础架构 · 中间件',
    probe: '筛的是底层功底：协议、内存、调度、性能数据',
    target: '基础架构 / 中间件工程师',
    focus: '内核、网络、存储、性能优化',
    keywords: '基础架构 中间件 分布式 存储 内核 网络 协议 RPC 内存池 线程池 epoll 性能优化 编译器 连接池',
    terms: ['协议', '连接池', 'TCP', '粘包', '内存', '锁', 'CAS', '线程', '基准', 'tcmalloc', 'size class', 'epoll'],
    mustStack: ['C++', 'Linux', 'epoll', '性能分析'],
    // 底层造轮子项目最重，教育（OS/编译课程）紧随其后
    sections: ['intent', 'projects', 'education', 'skills'],
    sectionTitles: {
      intent: '我能做什么',
      projects: '项目经历（底层）',
      education: '教育背景（OS / 编译课程）',
      skills: '技术栈',
    },
    summaryLine: '{target} · {projects} 个底层项目 · 主栈 {stack}',
    searchTags: ['基础架构', '中间件', '底层', '内核', '性能'],
    defaultLayout: 'clean',
  },
  {
    key: 'ops',
    family: 'sre',
    order: 110,
    label: '运维开发模板',
    short: '运维 · DevOps',
    probe: '筛的是稳定性：发布、监控、SLO、告警治理',
    target: '运维开发 / DevOps 工程师',
    focus: 'K8s、CI/CD、监控告警、SLO',
    keywords: '运维 DevOps SRE 发布 灰度 回滚 监控 告警 日志 SLO Kubernetes Docker CI CD 稳定性',
    terms: ['Kubernetes', 'Docker', 'Prometheus', 'SLO', '告警', '灰度', '回滚', '监控', '发布', '日志'],
    mustStack: ['Kubernetes', 'Docker', 'Prometheus', 'CI/CD'],
    // 运维先看 K8s/监控/SLO 技能面板，再看项目落地
    sections: ['intent', 'skills', 'projects', 'internships'],
    sectionTitles: {
      intent: '我能做什么',
      skills: '运维技能与工具',
      projects: '运维实践',
      internships: '实习经历',
    },
    summaryLine: '{target} · {projects} 个运维实践 · 平台 {stack}',
    searchTags: ['运维', 'DevOps', 'SRE', 'K8s', '监控'],
    defaultLayout: 'clean',
  },
  {
    key: 'security',
    family: 'sre',
    order: 120,
    label: '安全模板',
    short: '安全 · 攻防 / 合规',
    probe: '筛的是攻防与合规：漏洞理解、加固清单、CTF',
    target: '安全工程师',
    focus: '漏洞复现、代码审计、加固、合规',
    keywords: '安全 渗透 攻防 漏洞 代码审计 加固 合规 OWASP CTF 越权 注入 等保',
    terms: ['SAST', 'CTF', '漏洞', '注入', 'OWASP', '加固', '审计', '越权', '合规', '渗透'],
    mustStack: ['SAST', 'Burp Suite', 'OWASP Top10', 'Linux'],
    // 安全岗看技能与 CTF 战绩，项目排后
    sections: ['intent', 'skills', 'awards', 'projects', 'education'],
    sectionTitles: {
      intent: '我能做什么',
      skills: '安全技能',
      awards: 'CTF / 证书',
      projects: '安全实践',
    },
    summaryLine: '{target} · {projects} 个安全实践 · 工具 {stack}',
    searchTags: ['安全', '渗透', '攻防', 'CTF', '合规'],
    defaultLayout: 'clean',
  },
];

const MAX_BULLETS = 6;
/** 一个项目里最多留几条 bullet（相关度高的项目多留，其余少留）。 */
const BULLETS_PER_PROJECT = [3, 2, 2, 1];
/** 项目相关度低于这个值就不进简历 —— 宁可短，也不凑。 */
const MIN_PROJECT_SCORE = 1;
/** 实习最多留几段（再多就把一页挤爆了）。 */
const MAX_INTERNSHIPS = 3;
/** 奖项最多留几条。 */
const MAX_AWARDS = 4;

export function findDirection(key) {
  return RESUME_DIRECTIONS.find((item) => item.key === key) ?? null;
}

/**
 * 按 key 取方向；不认识就抛 —— 调用方（server / gallery）据此回 400。
 *
 * 与 `findDirection` 的分工：`findDirection` 返回 null（给「有没有这个方向」的判断用），
 * `resolveDirection` 直接抛（给「必须有这个方向」的写路径用），避免把 null 一路传下去。
 */
export function resolveDirection(key) {
  const direction = findDirection(String(key ?? '').trim());
  if (!direction) throw new Error(`未知方向：${key}`);
  return direction;
}

/** 某方向某章节的显示标题。 */
export function sectionTitle(direction, key) {
  return direction?.sectionTitles?.[key] ?? DEFAULT_SECTION_TITLES[key] ?? key;
}

/**
 * 结构签名：把「这个方向长什么样」压成一行字符串。
 *
 * 12 个签名必须两两不同 —— 这一条挂掉，就说明又写成「94% 相同」了。
 */
export function structuralSignature(direction) {
  const titles = (direction?.sections ?? []).map((key) => sectionTitle(direction, key));
  return `${direction?.target ?? ''}|${titles.join('>')}|${direction?.mustStack?.[0] ?? ''}|${direction?.defaultLayout ?? ''}`;
}

/**
 * 词边界：中文按子串；英文按词边界，但**符号结尾的词（C++ / C#）只要求前缀边界**。
 *
 * 旧规则 `(^|[^a-z0-9])needle([^a-z0-9]|$)` 在 `C++11/14/17/20`（简历里的主流写法）上
 * 会判成不命中 —— 尾部紧跟的是数字。加 C++ 方向时这条会让「主栈」「相关项目」全空。
 * 纯子串又会把「多 Reactor」算成 React，所以只能按词首判定（前缀边界）。
 */
function termPattern(word) {
  const escaped = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symbolTail = /[^a-z0-9]$/i.test(String(word));
  return symbolTail
    ? new RegExp(`(^|[^a-z0-9])${escaped}`, 'i')
    : new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
}

/**
 * 一个词是否出现在文本里。
 *
 * 中文按子串匹配；**英文/数字必须按词边界匹配** —— 纯子串会出灾难：
 * 「React」会命中「多 Reactor」（muduo 的 Reactor 模式），
 * 于是纯后端项目被算成前端素材。这是实测踩到的。
 */
function matchesTerm(text, word) {
  const haystack = String(text ?? '').toLowerCase();
  const needle = String(word ?? '').toLowerCase();
  if (!needle) return false;
  // 含非 ASCII（中文/日文等）：子串匹配
  if (/[^\x00-\x7f]/.test(needle)) return haystack.includes(needle);
  return termPattern(needle).test(haystack);
}

/** 统计一段文本里命中多少个方向关键词。 */
export function scoreText(text, words) {
  // 注意：不能写成 `sum + 1 : 0` —— 那样不命中时会把累加值清零，
  // 结果是「只有最后一个关键词命中才算分」。这个 bug 让所有方向都判成 0 个项目。
  return words.reduce((sum, word) => sum + (matchesTerm(text, word) ? 1 : 0), 0);
}

/** 把扁平技能列表按方向重排：相关组优先，语言类始终靠前。 */
function orderSkillsByDirection(skills, words) {
  const scored = skills.map((skill, index) => {
    const groups = SKILL_GROUPS.filter((group) => group.pattern.test(skill)).map((group) => group.key);
    const hit = scoreText(skill, words);
    const langFirst = groups.includes('lang') ? 2 : 0;
    return { skill, index, score: hit * 10 + langFirst };
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.skill);
}

/** 联系方式一行；缺字段就明说缺。 */
function contactLine(contact) {
  const parts = [contact?.phone, contact?.email, contact?.city].filter(Boolean);
  return parts.length ? parts.join('　|　') : '';
}

/** 一句话定位：把 `{target}` / `{projects}` / `{stack}` 三个占位符填掉。 */
function fillSummaryLine(direction, { projects = 0, stack = '' } = {}) {
  const template = direction.summaryLine || '{target} · {projects} 个相关项目';
  return template
    .replace(/\{target\}/g, direction.target ?? '')
    .replace(/\{projects\}/g, String(projects))
    .replace(/\{stack\}/g, stack || (direction.mustStack ?? []).slice(0, 3).join(' / '));
}

/**
 * 按方向渲染一份简历（markdown）。
 *
 * 返回 { markdown, notice, keptProjects, bullets }。
 */
export function renderDirectionResume(profile, direction, { maxBullets = MAX_BULLETS } = {}) {
  // 打分用技术词（terms），展示用 JD 用语（keywords）—— 两者不能混
  const words = (direction.terms ?? direction.keywords.split(/\s+/)).filter(Boolean);
  const contact = profile?.contact ?? {};
  const name = profile?.name || contact?.name || '（姓名未填）';

  const lines = [];

  // ── 头部：姓名 + 求职意向 + 联系方式 ──────────────
  lines.push(`# ${name}`);
  const intent = [direction.target, contact.city ? `期望城市：${contact.city}` : '', contact.graduation ? `${contact.graduation} 毕业` : '']
    .filter(Boolean)
    .join('　|　');
  lines.push(intent);
  const contactText = contactLine(contact);
  if (contactText) lines.push(contactText);

  // ── 项目：先算相关度，再取舍 ─────────────────────
  const projects = (profile?.projects ?? []).map((project) => {
    const text = [project.name, ...(project.stack ?? []), ...(project.bullets ?? [])].join(' ');
    const score = scoreText(text, words);
    const rankedBullets = (project.bullets ?? [])
      .map((bullet, index) => ({ bullet, index, hit: scoreText(bullet, words) }))
      .sort((a, b) => b.hit - a.hit || a.index - b.index)
      .map((item) => item.bullet);
    return { ...project, score, rankedBullets };
  });

  const kept = projects
    .filter((project) => project.score >= MIN_PROJECT_SCORE)
    .sort((a, b) => b.score - a.score);

  const projectBlocks = [];
  let bulletBudget = maxBullets;
  kept.forEach((project, index) => {
    if (bulletBudget <= 0) return;
    const take = Math.min(BULLETS_PER_PROJECT[index] ?? 1, bulletBudget, project.rankedBullets.length);
    if (take <= 0) return;
    const bullets = project.rankedBullets.slice(0, take);
    bulletBudget -= take;
    projectBlocks.push({ project, bullets });
  });

  const keptBullets = projectBlocks.reduce((sum, block) => sum + block.bullets.length, 0);

  // ── 技能：主栈单独提一行（招聘方第一眼看的就是它） ──────
  const orderedSkills = orderSkillsByDirection(profile?.skills ?? [], words);
  const mainSkills = orderedSkills.filter((skill) => scoreText(skill, words) > 0).slice(0, 6);
  // 画像里一个技能都没命中时，退到方向的 mustStack：至少让首屏有话说，但不伪造经历
  const stackLine = (mainSkills.length ? mainSkills : (direction.mustStack ?? [])).slice(0, 4).join(' / ');

  const titleOf = (key) => sectionTitle(direction, key);

  // ── 按方向给的章节顺序拼装 ─────────────────────
  const sectionBuilders = {
    intent: () => {
      const summary = fillSummaryLine(direction, { projects: projectBlocks.length, stack: stackLine });
      // 用三级标题而不是普通段落：renderLayout 的四个版式都只渲染「条目」，
      // 纯段落会进 section.note 然后被丢掉 —— 首屏那一行就白写了。
      return [`## ${titleOf('intent')}`, '', `### ${summary}`, ''];
    },
    education: () => {
      const head = [contact.school, contact.major, contact.degree].filter(Boolean).join(' · ');
      const meta = contact.graduation ? `${contact.graduation} 毕业` : '';
      if (!head && !meta) return [];
      const out = [`## ${titleOf('education')}`, ''];
      if (head) out.push(`### ${head}`, '');
      if (meta) out.push(`> ${meta}`, '');
      return out;
    },
    internships: () => {
      const list = (profile?.internships ?? []).filter((item) => item && (item.org || item.role));
      if (!list.length) return [];
      const out = [`## ${titleOf('internships')}`, ''];
      for (const item of list.slice(0, MAX_INTERNSHIPS)) {
        out.push(`### ${[item.org, item.role].filter(Boolean).join(' · ')}`, '');
        if (item.period) out.push(`> ${item.period}`, '');
        for (const bullet of (item.bullets ?? []).filter(Boolean).slice(0, 2)) out.push(`- ${bullet}`);
        out.push('');
      }
      return out;
    },
    awards: () => {
      const list = (profile?.awards ?? []).filter((item) => item && item.title);
      if (!list.length) return [];
      const out = [`## ${titleOf('awards')}`, ''];
      for (const item of list.slice(0, MAX_AWARDS)) {
        const head = [item.title, item.org ? `（${item.org}）` : ''].join('');
        out.push(`### ${head}`, '');
        if (item.year) out.push(`> ${item.year}`, '');
      }
      return out;
    },
    projects: () => {
      if (!projectBlocks.length) {
        return [
          `## ${titleOf('projects')}`,
          '',
          // 素材不够就说清楚，不要拿别的方向的项目凑数
          `> 画像里没有与「${direction.label}」对得上的项目。这份简历只剩教育与技能，` +
            `投这个方向前先补一个相关项目，否则会被当成「什么都投」。`,
          '',
        ];
      }
      const out = [`## ${titleOf('projects')}`, ''];
      for (const { project, bullets } of projectBlocks) {
        const stack = (project.stack ?? []).length ? `（${project.stack.join(' / ')}）` : '';
        out.push(`### ${project.name}${stack}`, '');
        for (const bullet of bullets) out.push(`- ${bullet}`);
        out.push('');
      }
      return out;
    },
    skills: () => {
      const skills = orderedSkills;
      if (!skills.length) return [];
      // 用列表项而不是裸段落：`parseResume` 只把「条目」拆成标签，
      // 裸段落会进 section.note，四个版式都不渲染它 —— 技能就整节消失了。
      const out = [`## ${titleOf('skills')}`, ''];
      if (mainSkills.length) out.push(`- **主栈**：${mainSkills.join(' · ')}`);
      out.push(`- ${skills.join(' · ')}`, '');
      return out;
    },
  };

  const emitted = new Set();
  for (const key of direction.sections) {
    if (emitted.has(key)) continue;
    emitted.add(key);
    lines.push(...(sectionBuilders[key]?.() ?? []));
  }

  if (!contactText) {
    lines.push('> 画像里没有联系方式。投出去没人能联系你 —— 先补 profile 的 contact 段。');
  }

  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  return {
    markdown,
    keptProjects: projectBlocks.map((block) => block.project.name),
    bullets: keptBullets,
    notice: projectBlocks.length
      ? ''
      : `画像里没有「${direction.label}」相关的项目，这份简历只剩教育与技能 —— 别拿它去投这个方向。`,
  };
}

/**
 * 用画像生成某个方向的模板。
 */
export function buildTemplate(profile, directionKey, { maxBullets = MAX_BULLETS, now = new Date() } = {}) {
  const direction = findDirection(directionKey);
  if (!direction) throw new Error(`没有这个简历方向：${directionKey}`);
  if (!profile || typeof profile !== 'object') throw new Error('缺少画像，生成不了简历模板');

  const rendered = renderDirectionResume(profile, direction, { maxBullets });

  // 方向相关性：画像文本里出现这个方向关键词的个数
  const profileText = JSON.stringify(profile).toLowerCase();
  const words = direction.keywords.split(/\s+/).filter(Boolean);
  const hits = words.filter((word) => profileText.includes(word.toLowerCase()));

  return {
    id: direction.key,
    direction: direction.key,
    family: direction.family,
    name: direction.label,
    target: direction.target,
    markdown: rendered.markdown,
    keepProjects: rendered.keptProjects,
    bullets: rendered.bullets,
    relevance: { hits: hits.length, total: words.length, words: hits.slice(0, 6) },
    notice: rendered.notice,
    updatedAt: now.toISOString(),
    edited: false,
  };
}

/** 一次生成全部方向。 */
export function buildAllTemplates(profile, opts = {}) {
  const now = opts.now ?? new Date();
  return RESUME_DIRECTIONS.map((direction) => buildTemplate(profile, direction.key, { ...opts, now }));
}

/**
 * 合并「已存的模板」和「按画像重新生成的模板」。
 *
 * 规则：**用户手改过的优先**。`edited: true` 的模板不会被自动覆盖 ——
 * 后台重新生成一次就把人改的内容冲掉，是最不能接受的行为之一。
 */
export function mergeTemplates(existing, generated) {
  const byId = new Map((existing ?? []).map((item) => [item.id, item]));
  return generated.map((fresh) => {
    const old = byId.get(fresh.id);
    if (old?.edited && typeof old.markdown === 'string' && old.markdown.trim()) {
      return { ...old, stale: old.bullets !== fresh.bullets };
    }
    return fresh;
  });
}
