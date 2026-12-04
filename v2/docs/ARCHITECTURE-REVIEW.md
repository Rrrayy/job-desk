# 架构评审：对标高星项目，我们的来源与能力缺口在哪

> 2026-12-04 · 调研对象为 GitHub 上招聘相关高星项目（星数为当日 API 读数）· 所有"可用/不可用"结论都是本机实测，不是推测。

---

## 一、调研方法

两类证据，缺一不可：

1. **读代码仓库**：用 GitHub API 按星排序检索 8 组关键词，去重后 92 个项目，取前 45 逐个看；对其中最相关的 10 个拉 README 精读。
2. **打接口**：把候选数据源逐个请求一遍，看**能不能拿到≥3 条结构化岗位**。这一步比读 README 重要——README 说支持，不等于今天还通。

---

## 二、对标：每个项目最强的一点

| 项目 | ★ | 它真正解决问题的那一点 | 我们的状态 |
| :--- | ---: | :--- | :--- |
| **freehire** | 3.8k | **8.2M 岗位、184 个 ATS、486 个源**。核心不是抓取，是"**board catalog**"——一行一个公司，记录它在哪个 ATS、board id 是什么。另有 ghost-job 信号、append-only 事件账本 | 事件账本有；**catalog 完全没有** |
| **career-ops** | 86k | **门户扫描器**：180+ 公司预配置 + 55 个 provider 模块（ATS API / board feed / XML·RSS / markdown / 本地解析）。`discover` 模式把公司名解析成可扫的 ATS board。还有按 ATS 渠道统计推进率、repost 检测（假岗位信号） | 无 |
| **ai-job-search** | 74k | 把求职做成 **Claude Code 工作流**：`/apply <greenhouse url>`、完整性闸门 → 匹配评估 → 改稿循环直到"简历两页、求职信一页、ATS 文本层通过" | 无（但我们的 MCP 是同一条路） |
| **AIHawk** | 32k | 每投一个岗位生成一版简历 + 表单自动填 | 简历按 JD 挑证据有；填表不做 |
| **Resume-Matcher** | 29k | **ATS 分数 + 关键词高亮**，母版简历 → 多版定向 | 无 ATS 检查 |
| **get_jobs** | 10k | 四平台（BOSS/51前程/猎聘/智联）自动投，**持久化 Cookie**、AI 打招呼、图片简历、**过滤不活跃 HR 与猎头岗**、企业微信通知 | 无 |
| **JobSpy** | 4.9k | 九个板，**一个函数**，代理轮换，`hours_old` 时间窗，统一 schema | 统一 schema 有 |
| **boss-zhipin-scraper** | 1.8k | **Chrome CDP 复用你自己已登录的浏览器**，直接调搜索 API 拿明文 `salaryDesc`（绕开字体反爬）。隔离 profile，不碰主浏览器 Cookie | 无 |

一句总结：**高星项目共同的两件事是"源的数量级"与"入口的多样性"，而不是功能列表。** 我们的功能表并不寒酸，但我们只有 8 个源，且只有一种入口（抓公开接口 + 手贴）。

---

## 三、我们的位置：领先的与落后的

### 领先（这些别丢）

| 能力 | 对比 |
| :--- | :--- |
| **事件溯源 + 不变量** | 对标项目大多把状态存字段。freehire 是唯一也做 append-only ledger 的 |
| **match / score 分离** | "本地算事实、模型给判断"，比 Resume-Matcher 的单一 ATS 分数更可解释 |
| **来源健康度** | 判"连续失败"而不是"本轮失败"；对标项目里没见过 |
| **零依赖 + 零构建** | JobSpy 要 pip，career-ops 要 Node+Playwright，freehire 要 Go+PG+Meili 一整套 |
| **MCP 原生** | 只有 freehire / pinloop / pspanish 少数做了；career-ops 是 CLI 模式 |

### 落后的（本报告重点）

---

## 四、差距一：来源宽度，且缺一整层结构

### 现状

8 个源、1995 条。每个源都是"**单公司单站**"的定制解析器：

```
meituan  4 条    beisen  41 条   moka  431 条    kuaishou  616 条
xiaohongshu 518  bilibili 336    shixiseng 19    zhaopin 30
```

加一家公司要么写代码（美团/快手/小红书/B站），要么改 JSON（北森/Moka 两家 SaaS）。

### 实测：这条路能撑多大

freehire 用 184 个 ATS 撑到 820 万条。我抽查了它的核心假设——**"只要一个公司 token 就能拉全量岗位"**：

| ATS | 端点 | 实测 |
| :--- | :--- | :--- |
| **Greenhouse** | `boards-api.greenhouse.io/v1/boards/{token}/jobs` | stripe 761 · figma 135 · reddit 163 · gitlab 237 · discord 32 · duolingo 58 → **命中 6/8 家 guessed token** |
| **Ashby** | `api.ashbyhq.com/posting-api/job-board/{org}` | openai 885 · ramp 179 · linear 31 · posthog 9 → **命中 5/6**（单次响应 14.6 MB，必须分页/裁剪） |
| **Workday** | `{tenant}.wdN.myworkdayjobs.com/wday/cxs/...` | 429 限流 —— 端点对，但必须限速 |
| **Lever** | `api.lever.co/v0/postings/{token}` | 我猜的 6 个 token 全 404（token 猜不准，不代表不支持） |
| Workable / SmartRecruiters / Recruitee | — | 返回 200 但 0 条（需要真实 account id） |

**结论：这不是"能不能"的问题，是"有没有那张公司表"的问题。** 一个 Greenhouse 适配器 + 200 家公司的 token 表，就能把池子从 2 千推到几万，且不需要碰任何风控。

### 实测：国内大厂官网也能开一条

| 源 | 端点 | 结果 |
| :--- | :--- | :--- |
| **腾讯校招官网** | `careers.tencent.com/tencentcareer/api/post/Query` | ✅ 200，`Data.Posts` 10 条，字段齐（`RecruitPostName`/`LocationName`/`BGName`/`ComName`/`Responsibility`/`LastUpdateTime`/`PostURL`） |
| 字节 | `jobs.bytedance.com/api/...` | ❌ 405 / 返回猎头平台 HTML |
| 百度 / 网易 / 拼多多 / 滴滴 / 华为 / 京东 | 各自 portal | ❌ 空 JSON / 403 / 404 / 需签名 |
| 中国公共招聘网 | `job.mohrss.gov.cn` | ❌ 连接失败 |
| 应届生 / 牛客 / 南邮就业网 | — | ❌ SPA 空壳 或 连不上 |

**腾讯能开，其余暂时不行。** 腾讯一家就有校招 + 社招 + 实习三个池子，值得单独立一个源。

### 结构上缺什么

```
现在：sources/{meituan,kuaishou,...}.mjs        每个 = 一家公司
应该：
  sources/boards/     单公司定制解析（美团、快手…）
  sources/platforms/  平台（智联、BOSS…）
  sources/ats/        通用 ATS 家族 + 公司目录 ← 缺这一层
  sources/feeds/      订阅 / 邮件 / 远程聚合   ← 缺这一层
  data/companies.json 公司 → (ATS, board id)   ← 缺这张表
```

---

## 五、差距二：入口只有一种

我们只有"抓公开接口"和"手贴 CSV"。

| 入口 | 谁在做 | 我们能借鉴什么 |
| :--- | :--- | :--- |
| **持久化 Cookie + 浏览器自动化** | get_jobs（四平台）、AIHawk | 能覆盖 BOSS/猎聘/51前程，但等于把账号凭证交给工具 |
| **CDP 复用你自己已登录的浏览器** | boss-zhipin-scraper | 比存 Cookie 好：不落凭证、复用真实指纹，直接拿明文薪资 |
| **订阅邮件转发导入** | career-ops（LinkedIn alert 邮件） | 零风险，纯解析。国内对应：实习僧/牛客/BOSS 的"职位订阅"邮件 |
| **公开 API（keyless）** | freehire | 可选，但不是我们该做的（要运维） |

现在最便宜的一步是**邮件导入**：用户把订阅邮件正文粘进一个文件，我们解析成岗位。不碰账号、不碰风控。

---

## 六、差距三：数据质量还停在"不崩"的层次

对标 freehire 的 ghost-job 信号与 career-ops 的 repro 检测，我们的数据体检只做到"不重复、不缺字段"。真实数据里两个更基本的问题：

### 城里没归一化（实测）

```
不同城市写法：93 种
   471  北京          172  北京市          ← 同一个地方
   126  北京市，上海市  96   北京市，上海市，杭州市   ← 一条岗位多个城市
    58  广东          28   广西            ← 省级
    49 种写法里带 / 或 ，分隔
```

后果：`--city 北京` 只能靠子串匹配，多城市岗位筛不干净；93 种写法没法做城市统计。**这是 nightly 都能看见的噪音，不是边角。**

### 薪资只有 5%，且 60 种写法

```
有薪资的岗位：5%
写法示例：18-26K/月 | 250-400/天 | 1-1.5万·14薪 | 4000-5000元 | 面议
```

后果：没法按薪资筛、没法比较两个岗位、`score` 也拿不到这个信号。**5% 的覆盖率说明我们抓的源大多不给薪资**——这本身是一个"选源"的判断依据。

### 缺岗位生命周期

我们只知道"此刻在招什么"和"我第一次见到它是什么时候"。不知道：它什么时候下线、重新上架、改了标题、改了薪资。freehire 用这个做 ghost-job 信号，career-ops 用它算 repost。

---

## 七、差距四：简历侧偏薄

| 能力 | Resume-Matcher | career-ops | 我们 |
| :--- | :--- | :--- | :--- |
| 按 JD 挑证据 | ✅ | ✅ | ✅（且"只重组不编造"，与 freehire 同理念） |
| ATS 可解析性检查 | ✅ ATS score | ✅ `ats` 模式 | ❌ |
| PDF 生成 | ✅ | ✅ | 🟡 靠浏览器打印 HTML |
| 页码约束 | — | ✅ "两页"硬约束 | ❌ |
| 关键词覆盖可视化 | ✅ 高亮 | ✅ | 🟡 只有文字版"缺 X、Y" |

最该补的是 **ATS 文本层检查**：生成的 PDF 能不能被解析出关键词。这件事可验证、可测试，而且直接决定简历有没有被机器筛掉。

---

## 八、差距五：没有反馈闭环

现在有 `health`（源健康），但没有"**源 ROI**"：

- 从某个源投出去的，面试率是多少？
- 哪个城市/哪类岗位回应率最高？
- 哪一版简历（resume 生成物）命中率最高？

career-ops 做了"按 ATS 渠道的推进率"。我们的数据模型（事件流）天然支持这件事——**每条 `apply` 事件已经带了岗位来源，缺的只是一个派生视图**。这是性价比最高的一块：不用新数据，只需要算。

---

## 九、建议的架构调整

### 1. sources 分层（一次结构性改动，之后加源成本骤降）

```
sources/
├─ boards/      单公司定制（meituan / kuaishou / xiaohongshu / bilibili）
├─ platforms/   平台（zhaopin 已有；BOSS/猎聘 视入口而定）
├─ ats/         通用家族（greenhouse / ashby / workday / smartrecruiters / lever）
└─ feeds/       订阅与聚合（remoteok / remotive / 邮件导入）
```

配套：`data/companies.json` —— 一行一个公司：

```json
{ "company": "Stripe", "ats": "greenhouse", "token": "stripe", "region": "global", "tags": ["backend"] }
```

加公司 = 加一行。与现有 `tenants.json`（北森/Moka）是同一个思路，只是扩展到通用 ATS。

### 2. 归一化层（放在 core/，纯函数，可测）

- `normalizeCity()`：`北京市`/`北京`/`Beijing` → `北京`；`北京市，上海市` → `["北京","上海"]`；`广东` → 省级标记
- `normalizeSalary()`：`18-26K/月`、`250-400/天`、`1-1.5万·14薪`、`4000-5000元` → `{min, max, unit, months}`；解析不出就留原文，不猜
- 这两个函数一进 core，`jobs --city`、`--salary`、漏斗分析、日报全部受益

### 3. 岗位生命周期（事件流的自然延伸）

每轮扫描写一条 `seen` 记录；`latest.json` 之外的 `postings.jsonl` 记录首次/最后见到时间。派生：`新上线`、`已下线`、`重新上架`（同 key 消失后又出现）。

### 4. 源 ROI 视图

`jobdesk report --by source`：每个源 → 发现数 / 投递数 / 面试数 / 转化率。数据已经有了。

---

## 十、优先级路线

| 优先级 | 事项 | 为什么是现在 | 预估 |
| :--- | :--- | :--- | ---: |
| ~~P0~~ | ~~腾讯校招源~~ | **未做**：实测 `careers.tencent.com` 是社招站（48 条里只有 4 条「经验不限」），校园站在 join.qq.com 且接口藏在 SPA 里，成本高于收益。见下方「复查」 | — |
| ~~P0~~ | ~~城市 / 薪资归一化~~ | **已完成**（`core/normalize.mjs`）：95 种写法 → 25 个规范城市；`--city` / `--min-pay` 生效 | ✅ |
| ~~P0~~ | ~~多租户扩表~~ | **已完成**：Moka 租户 9 → 23 家（新增中兴、大疆、寒武纪、壁仞、吉利、知乎、搜狐、大华、TP-LINK、云从、蚂蚁…），全部实测可用 | ✅ |
| ~~P1~~ | ~~ATS 家族 + companies.json~~ | **已完成**：Greenhouse 20 家 / Ashby 8 家；`sources/ats/` 三个文件 + `companies.json` | ✅ |
| **P1** | 源 ROI 视图 | 零新数据，纯派生；给"该刷哪个源"一个答案 | 0.5 天 |
| **P1** | 岗位生命周期（下线/重发） | 补上"池子里有多少是死岗"这个盲区 | 1 天 |
| **P2** | 邮件导入（订阅邮件 → 岗位） | 覆盖订阅型平台，零风控 | 1 天 |
| **P2** | ATS 文本层检查（简历） | 决定简历会不会被机器筛掉 | 1 天 |
| **P2** | Workday 适配（限速） | 实测 429，说明端点对但需节流；外企/远程岗大头 | 1.5 天 |
| **P3** | CDP 采集（BOSS） | 技术上可行（对标项目验证过），但涉及登录态与平台规则，需先想清楚边界 | 3 天 |
| **P3** | 远程源（RemoteOK / Remotive） | 实测可用，但国内校招相关性低，作为可选桶 | 0.5 天 |
| **不做** | 自动投递 | 平台风控不可控；四家对标项目都做了，也都有账号风险 | — |
| **不做** | 自建公共 API / 多租户 SaaS | 那是另一个产品的体量 | — |

---

## 十一、成本与风险

| 项 | 代价 |
| :--- | :--- |
| ATS 家族 | 每个 ATS 一种分页/字段形态，测试夹具要跟；Ashby 单公司 14.6MB，需要字段裁剪 + 分页 |
| 公司目录 | 需要维护 token 表；token 会变（公司换 ATS），需要"失效即报错"而不是静默 0 条 |
| 归一化 | 城市/薪资规则一定会遇到例外，必须"解析不出就留原文"，不能猜 |
| CDP（若做） | 需要用户装浏览器插件或手动开调试端口；平台规则风险由用户承担，必须在 UI 里说清楚 |
| 源变多 | 扫描时间线性增长（现在 8 源 13 秒）。需要并发与单源超时预算 |

---

## 十二、给下一步的一句话

**我们的短板不是功能，是"公司目录"这一层。** 补上它，加一家公司从"写一个解析器"变成"加一行 JSON"；配合城市/薪资归一化，池子从能用变成好用。

顺序建议：腾讯源 + 归一化 → ATS 家族 + 目录 → ROI 与生命周期 → 入口多样性（邮件/CDP）。
---

## 十三、复查（2026-12-04 下午，P0 执行后）

### 做完了

1. **城市 / 薪资归一化** —— `core/normalize.mjs`，纯函数 + 18 条测试。
   实测 95 种城市写法 → **25 个规范城市**；`--city 北京` 现在能同时命中「北京」与「北京市」，
   多城市岗位（「北京市，上海市」）两个城市都能筛到。`--min-pay` 按折合月薪比较（日薪 ×22、年薪 ÷12）。
2. **多租户扩表** —— Moka 租户 9 → **23 家**。逐个实测过才写进 `tenants.json`：
   中兴 101、大疆 142、寒武纪 55、壁仞 44、吉利 2189、知乎 48、云从 27、搜狐 18、58 同城 14、
   大华 10、蚂蚁 5、TP-LINK 1。实测挖矿时被否掉的：字节、京东、拼多多、小米、蔚来、商汤、货拉拉…
   全部返回空（说明这些公司不用 Moka，或者 orgId 不是拼音）。
3. **顺带**：加了 `only: "tech"` 标记——吉利 2189 条里绝大多数是生产/质量岗，
   这类公司入库前按方向白名单过滤（1400 条原始 → 保留 549 条）。

池子：1995 → **2100**（+105），其中 Moka 从 431 → 533。

### 没做成：腾讯

`careers.tencent.com/tencentcareer/api/post/Query` 确实可用，但它是**社招站**：

```
后端 48 条：三年以上 22 · 一年以上 8 · 五年以上 9 · 两年以上 5 · 不限 4
```

对一个 2028 届学生，能投的只有「不限」那 4 条。校园招聘在 `join.qq.com`，
首页只有 1973 B、没有 script 标签，接口路径逆不出来（试了 5 个路径全 404）。

**结论：不做。** 与其加一个只有 4 条能投的源，不如把这一格留给后面的 ATS 家族。

### 下一步（P1，未动）

- ATS 家族 + `companies.json`（Greenhouse / Ashby 已验证命中率高）
- 源 ROI 视图
- 岗位生命周期
---

## 十四、P1 复查（2026-12-04 晚）

### 做完了

1. **ATS 家族** —— `sources/ats/{greenhouse,ashby,location}.mjs` + `companies.json`（20 + 8 家）。
   加公司 = 加一行 JSON。
2. **源 ROI** —— `report --by source|city|kind|channel`。为此让 capture 事件带上 `sourceId`
   （之前只记了渠道，算不出「哪个源值得刷」）。
3. **岗位生命周期** —— `leads/lifecycle.json` 记 first/last/runs，`jobs --gone` 看已下线 + 挂了多久。

### 三个必须记下来的坑

**① `Go` 会命中 `Government`。** 方向白名单原来是纯子串匹配，于是
`Senior Named Account Executive, Federal Government (Ottawa)` 被判成技术岗放进了池子。
现在英文按词边界匹配，中文仍用包含判断。

**② `isRemote` 不能说真话。** Ashby 里 OpenAI 的岗位 `isRemote: true` 但 `workplaceType: "Hybrid"`，
直接拼 `Remote` 前缀会把「旧金山混合办公」当成「不限地区远程」。

**③ 远程地点的反例列举不完。** `Remote, US`、`United States - Remote`、`Remote - California`、
`Remote (EMEA)` —— 用「remote 后面跟什么」去匹配永远漏。改成反过来：把地点串拆成词，
**除了 remote/global/apac 这类中性词以外还剩东西，就是有限制**。

### 效果与代价

- 28 家公司、6626 条原始岗位 → 过滤后 **45 条**（中国/新加坡/不限地区远程 + 技术方向）
- 全量扫描从 13 秒涨到 **27 秒**（Moka 23 租户 8.8→4.3 秒，靠并发 4 路；Ashby 单家 14MB 仍需 8 秒）

**结论要诚实**：ATS 对国内校招的帮助很小 —— 它是「远程/外企」这条支线的补充，不是主战场。
价值主要在架构：以后加第 3 个 ATS、第 100 家公司，成本是加一行。