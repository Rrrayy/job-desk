/**
 * core/resume-samples.mjs —— 模板库缩略图用的「示例画像」。
 *
 * ## 为什么缩略图不用用户自己的画像
 *
 * 1. 用户画像里只有后端项目时，12 张卡里 8 张会变成「画像里没有这个方向的项目」→
 *    模板库看起来像一堆警告，失去「给人看一份填好的样子」的作用；
 * 2. 卡片是**预置骨架**，展示的就该是一份成品；
 * 3. 把真实姓名/手机号渲染进 12 张缩略图，随手截个图分享就泄露了。
 *
 * 所以缩略图默认 `mode=sample`（示例画像 + 卡上「示例」水印），
 * 想看自己的内容再走 `mode=profile`。两种模式**共用同一条**
 * `renderDirectionResume → parseResume → renderLayout` 路径，只有 profile 入参不同。
 *
 * ## 确定性
 *
 * 不读时钟、不用随机、不读文件 —— 两次调用字节相等。
 * 否则缩略图每次刷新都「内容微变」，截图对比与视觉验收就没有意义了。
 */

import { renderDirectionResume, resolveDirection } from './resume-templates.mjs';

/**
 * 示例画像：10 个项目覆盖 12 个方向，保证每个方向都「留得下」1–2 个。
 *
 * 名字与联系方式全是明显的假数据（sample@example.com / 13800138000）。
 */
export const SAMPLE_PROFILE = {
  name: '样例同学',
  headline: '示例骨架，套用后会换成你的内容',
  contact: {
    name: '样例同学',
    email: 'sample@example.com',
    phone: '13800138000',
    school: '示例大学',
    major: '计算机科学与技术',
    degree: '本科',
    graduation: '2028-06',
    city: '南京',
    links: ['github.com/sample'],
  },
  skills: [
    'C++17/20', 'Linux', 'epoll', '多线程', 'Java', 'JVM', 'Spring Boot', 'Go', 'goroutine',
    'Kubernetes', 'Docker', 'Python', 'PyTorch', 'LLM', 'RAG', 'Agent', 'Vue', 'React',
    'TypeScript', 'Pytest', 'JMeter', 'Git',
  ],
  // 10 个项目：保证 12 个方向每个都能「留得下」1–2 个
  projects: [
    {
      name: '轻量 RPC 框架',
      stack: ['C++', 'Protobuf'],
      bullets: [
        '实现服务发现与一致性哈希，异步回调按 request_id 关联',
        '长度前缀协议处理 TCP 粘包，单连接支持并发请求',
        '基于 epoll 的事件循环，10k 连接下 P99 < 8ms',
      ],
    },
    {
      name: '线程安全内存池',
      stack: ['C++'],
      bullets: [
        'CAS 无锁空闲链表 + 分级 size class，分配耗时下降 42%',
        'ASan 与多线程基准测试覆盖',
      ],
    },
    {
      name: '订单交易服务',
      stack: ['Java', 'Spring Boot', 'MySQL'],
      bullets: [
        'JVM 调优把 Full GC 从 1.2s 降到 180ms',
        '本地消息表 + 定时补偿解决分布式事务',
      ],
    },
    {
      name: '云原生网关',
      stack: ['Go', 'Kubernetes'],
      bullets: [
        'goroutine + channel 实现限流与熔断',
        '按 context 超时串接下游，P99 稳定在 30ms',
      ],
    },
    {
      name: '法律文书问答（RAG）',
      stack: ['Python', 'PyTorch', '向量库'],
      bullets: [
        'chunk + embedding 召回，人工评测准确率 82%',
        '用 RAG 评测集做回归，幻觉率从 23% 降到 7%',
      ],
    },
    {
      name: 'Agent 工具编排',
      stack: ['Python', 'LLM'],
      bullets: [
        '把检索、SQL、网页抓取封装成工具，按意图路由',
        '失败重试与人工接管兜底，任务完成率 91%',
      ],
    },
    {
      name: '推荐排序模型',
      stack: ['PyTorch'],
      bullets: [
        '特征工程 + 双塔召回，AUC 提升 0.03',
        '离线/线上指标对齐，AB 实验显著',
      ],
    },
    {
      name: '岗位信息看板',
      stack: ['Vue', 'TypeScript'],
      bullets: [
        '组件化 + 虚拟列表，万级数据滚动不掉帧',
        '首屏 1.2s 优化到 400ms',
      ],
    },
    {
      name: '接口压测平台',
      stack: ['Pytest', 'JMeter'],
      bullets: [
        '用例参数化 + 全链路回归，回归时间从 3h 到 25min',
        '把缺陷按模块聚类，定位时间缩短一半',
      ],
    },
    {
      name: 'K8s 发布与监控',
      stack: ['Kubernetes', 'Prometheus'],
      bullets: [
        '灰度发布 + 自动回滚，发布失败率下降 60%',
        '按 SLO 建告警，告警噪音减少 70%',
      ],
    },
    {
      name: '代码审计与漏洞复现',
      stack: ['SAST', 'CTF'],
      bullets: [
        '用 SAST 扫出 12 处注入风险并给出修复',
        '复现 OWASP Top10 三类漏洞，产出加固清单',
      ],
    },
  ],
  internships: [
    { org: '示例科技', role: '服务端开发实习生', period: '2025.07 – 2025.10', bullets: ['负责订单查询接口，QPS 从 800 提到 2400'] },
  ],
  awards: [
    { title: '省赛一等奖', org: 'ACM/ICPC 区域赛', year: '2025' },
    { title: '最佳工程奖', org: '校内黑客松', year: '2025' },
  ],
};

/**
 * 某方向的示例 markdown（纯函数、确定性、无 Date/随机）。
 *
 * @param {object|string} direction 方向对象或 key
 * @param {{maxBullets?: number}} [opts]
 * @returns {string} markdown
 */
export function sampleMarkdownForDirection(direction, { maxBullets = 6 } = {}) {
  const resolved = typeof direction === 'string' ? resolveDirection(direction) : direction;
  if (!resolved || !resolved.key) throw new Error('缺少简历方向，生成不了示例内容');
  return renderDirectionResume(SAMPLE_PROFILE, resolved, { maxBullets }).markdown;
}
