<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/v2-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/v2-banner-light.svg">
  <img src="assets/v2-banner-light.svg" alt="Job Desk v2" width="100%">
</picture>

**把投递当事件流管的求职管线。十个招聘源，零依赖，数据只在你机器上。**

[快速开始](#快速开始) · [十一个源](#十一个源) · [为什么不存状态](#为什么不存状态) · [设计决策](#设计决策) · [MCP](#mcp让-ai-直接调用) · [已知限制](#已知限制)

[![CI](https://img.shields.io/github/actions/workflow/status/Rrrayy/job-desk/v2.yml?branch=main&style=flat-square&label=CI)](https://github.com/Rrrayy/job-desk/actions/workflows/v2.yml)
[![tests](https://img.shields.io/badge/tests-428%20passing-3ecf8e?style=flat-square)](#测试)
[![deps](https://img.shields.io/badge/dependencies-0-5b8cff?style=flat-square)](#零依赖是刻意的)
[![license](https://img.shields.io/github/license/Rrrayy/job-desk?style=flat-square)](LICENSE)

</div>

<img src="assets/terminal.svg" alt="jobdesk 命令行：扫描十一个源 → 看岗位池 → 本地匹配 → 记为已投" width="100%">

<sub>上面是真实输出（早期一次运行，数字每天都在变）：十一个源一轮 2503 条岗位，其中 1258 条（50%）带 JD 正文。动画只是逐行显示，数字没有修饰。</sub>

---

## 这是什么

投了五十家之后，人会记不清哪家该催、哪家面试在今天、哪家已经沉默两周。市面上多数工具解决的是「找岗位」，但真正让人出错的是**投出去之后的账**。

**面向的人群不止一种**：2027 / 2028 届的校园招聘、日常实习、以及面向应届的社招，都在同一个池子里，每一条岗位都标了自己是哪个通道（`intern` / `campus` / 未知）。你可以只看实习，也可以只看校招，混着看也行。

Job Desk 把一次求职拆成一条事件流：每一条投递是一串事件（发现 → 想投 → 投了 → 笔试 → 面试 → 结果），当前状态、沉默天数、漏斗转化、面试轮次全部**由事件算出来**，不另存字段。

它**不**替你投递，**不**替你编简历，**没有**服务器。

3.0 把三件事连成一条链：

1. **岗位池** —— 11 个源自动汇总，按方向/届别/城市筛
2. **投递台账** —— 每一次投递是一串事件，状态、沉默天数、漏斗全由事件算出
3. **简历档案** —— 最多 5 份，导入 md/html/docx/pdf 编辑，导出 PDF/Word；内置 3 种场景版式（投递 / 展示 / 一页），排版取舍吸收了 [jsonresume-theme-even](https://github.com/rbardini/jsonresume-theme-even) 与 [jsonresume-theme-stackoverflow](https://github.com/phoinixi/jsonresume-theme-stackoverflow) 的做法（均为 MIT，见 [THIRD-PARTY.md](THIRD-PARTY.md)）

需要判断的地方（这岗值不值得投、简历哪里要补强）交给模型，但**用的是你自己的 key**，
而且结论要过一遍**独立评审**：另起一个上下文看草稿有没有编造、有没有越界。

```bash
git clone https://github.com/Rrrayy/job-desk && cd job-desk/v2
node bin/jobdesk.mjs scan          # 抓十一个源
node bin/jobdesk.mjs today         # 今天该干什么
node bin/jobdesk.mjs serve         # 打开本地网页（127.0.0.1）
```

不需要 `npm install`。Node 22+ 即可，没有构建步骤，没有前端框架。

## 界面

截图全部来自虚构的演示数据（`jobdesk demo`），不是任何人的真实投递记录。

| 今天：今天该动哪几家 | 岗位池：按方向 / 届别 / 城市筛 |
|---|---|
| ![今天](docs/screenshots/today.png) | ![岗位池](docs/screenshots/jobs.png) |

| 看板：每条投递是一串事件 | 简历：最多 5 份，导入后编辑再导出 |
|---|---|
| ![看板](docs/screenshots/board.png) | ![简历](docs/screenshots/resume.png) |

## 十一个源

| 源 | 覆盖 | 要点 |
| :--- | :--- | :--- |
| 美团招聘官网 | 实习岗 | 公开 JSON 接口；`jobType=2` 只要实习 |
| 北森 SaaS | 多家公司的校招页（当前 2 家） | **多租户**：加公司只改 `sources/tenants.json` |
| Moka SaaS | 多家公司的校招页（当前 30 家，含中兴、大疆、寒武纪、壁仞、燧原、天数、滴滴…） | 同上；Moka 无实习通道，只有校招 |
| 快手招聘 | 校招 + 实习 | 同一接口，按 `positionNatureCode` 分通道 |
| 小红书招聘 | 校招 + 实习 | 详情页是**真路由**，链接可直接打开 |
| B站招聘 | 校招 + 实习 | 需 csrf + lunar-id 三个头；`workTypeList` 分通道 |
| 实习僧 | 实习岗 | HTML + PUA 字形解码，字体表每次运行现场解 |
| **智联招聘** | 校招 + 实习 + 入门社招 | 搜索页内嵌 `__INITIAL_STATE__`；**列表接口直接给 JD 正文**；本地剔除 3-5 年 / 硕士要求的岗 |
| **国家大学生就业服务平台** | 教育部主管，覆盖全国高校校招 + 实习，**含央国企与机关事业单位** | 公开 GET 接口；property 参数可直接按「国有企业」筛；详情/JD 需登录，故只收列表字段 |
| **Greenhouse** | 28 家海外公司的全部岗位 | 一个 token 一家公司；默认只留中国/新加坡/不限地区远程 |
| **Ashby** | 19 家海外公司（OpenAI、Cohere、Perplexity…） | 同上；单家响应最大 14MB，需裁剪分页 |

海外 ATS 源的作用是**远程岗与外企**，不是校招主战场：47 家公司约 7800 条原始岗位，
按方向 + 地点过滤后只剩 **45 条**真正投得到的。默认开，`scan --only greenhouse` 可单独跑。
想看全量（含旧金山/伦敦）：`scan --all-locations`。

平台类（BOSS直聘 / 猎聘 / 前程无忧 / 牛客）**不登录抓不到**——实测证据与替代方案见 [docs/PLATFORMS.md](v2/docs/PLATFORMS.md)。那四家用 `jobdesk import` 导入：

```bash
# 平台上筛好岗位 → 复制表格 → 存成 tsv
jobdesk import jobs.tsv
```

加一个源 = 写一个导出 `fetchAll()` 的模块 + 在 `registry.mjs` 加一行。加一家公司 = 只改 JSON。

### 三条清洗规则

校招站的脏数据是有共性的，这三条在 `sources/common.mjs` 里，都有测试：

- **届别**：标题写 `2026届` 的校招岗一律丢。2026 年 12 月时在招的是 2027 届。
- **陈旧**：最后更新时间超 270 天丢；`0001-01-01` 这类占位日期当「没有时间信号」，不当两千年前。
- **链接**：见下。

### 自己的待办与日历

岗位池是「有哪些岗位」，看板是「投了哪些」，**待办是「我自己要做什么」**——三者互不替代。

```bash
jobdesk todo add 改简历 --date 明天
jobdesk todo add 一面前复习八股 --date 周三 --time 14:00
jobdesk todo add 交材料 --date 12-20
jobdesk todo                      # 列出未完成
jobdesk todo done <id>
jobdesk todo rm <id>
```

日期写法认得这几种（命令行里没人愿意每次都敲年份）：

| 写法 | 含义 |
| :--- | :--- |
| `今天` `明天` `后天` | 相对天数 |
| `周三` / `本周五` | 本周那一天；**已经过了就顺延到下周** |
| `12-06` | 当前年份 |
| `2026-12-06` | 完整日期 |

网页上有**日历**页：月视图 + 点某天看当天安排，点格子就能加一件事。
面试排期（`jobdesk schedule`）也会显示在日历上，和其它事一起看。

待办和投递**是两回事**，不互相依赖：改简历不需要先有投递，一面可以挂在某条投递上，也可以不挂。

## 别处投的岗位也能进来

岗位池只收抓得到的那些。你在 BOSS 上聊的、内推的、群里看到的，同一条看板里也要有：

```bash
jobdesk add --company 某公司 --title 后端开发实习生 \
            --city 南京 --channel BOSS直聘 --salary 200-300/天 --kind intern \
            --status applied
```

`--status applied` 就是「我已经投了」——投递日期由这一步产生，和池子里点「投」是同一套规则。

网页上按 **Ctrl+K**（或点右上角「记一条」），填完可以勾：

> ☑ 已经在别处投出去了（直接记为「已投」，投递日期记为今天）

一次请求同时写 capture 与 transition——分两步做的话，中间失败会留下
「躺在收件箱里、其实早就投了」的脏状态。

`--channel` 记的是**你从哪儿投的**，所以 `jobdesk report --by channel` 能回答
「BOSS 和官网，哪边回得多」。渠道输入框带候选：BOSS直聘 / 猎聘 / 前程无忧 / 智联 / 牛客 / 实习僧 / 内推 / 宣讲会 / 邮件。

## 岗位方向：25 个分类，先筛掉一半

只看「实习/校招」是不够的 —— 「市场专员」「算法工程师」「后端开发」混在一张表里没法用。

```bash
jobdesk directions              # 池子里都有什么方向
jobdesk jobs --direction 后端
jobdesk jobs --direction 后端,基础架构 --now --city 南京,上海
```

分类是**有序规则，先匹配先赢**，顺序本身就是知识：

| 标题 | 归到 | 为什么 |
| :--- | :--- | :--- |
| `数据产品经理` | 产品 | 「产品经理」优先于「数据」 |
| `AI Agent 全栈工程师` | 全栈 | 落点在全栈，不是大模型 |
| `多模态大模型算法工程师` | 大模型/AI 应用 | 带「大模型」的算力岗归大模型 |
| `外展实习生（英语）` | 其他 | 读不出方向就归其他，**不硬塞** |

25 个方向：产品 / 设计 / 运营 / 市场品牌 / 销售商务 / 职能 / 内容教育 / 管培储备 /
交付实施 / 供应链采购 / 全栈 / 大模型 AI 应用 / 算法 / 基础架构中间件 / 客户端 /
前端 / 测试 / 运维 SRE / 安全 / 嵌入式硬件 / 数据 / 游戏 / 后端 / 通用研发 / 其他。

实测 2182 条里「其他」只占 **9%** —— 剩下的都能归到具体方向。

## 该投校招还是实习：看时间，不看心情

同一个池子，对不同的你意味着不同的事。`jobdesk plan` 按你的毕业年份算出当前阶段：

```
$ jobdesk plan

大三上 · 日常实习 + 提前准备
  离毕业还有 18 个月（2028 届）

现在该投什么
  ● 现在  日常实习：现在投，为明年的暑期实习和秋招攒经历
  · 还早  校招还早：提前批在毕业前一年 6 月开放

下一个窗口
  暑期实习  2027-03（还有 3 个月）

池子里
  现在可投 511 条（实习 511 · 校招 0）
  窗口没开 13 条 · 届别不明 1011 条 · 与你无关 648 条
```

**校招 0 条** —— 这就是关键。2026 年 12 月，市面上的校招岗全是 2027 届的，
2028 届学生此刻唯一该做的事是投实习。

节奏表（`core/timeline.mjs` 里写死，有测试）：

| 时间 | 阶段 | 该投 |
| :--- | :--- | :--- |
| 毕业前一年 3–5 月 | 大三下 | **暑期实习**（转正率高，事实上的秋招预选） |
| 毕业前一年 6–8 月 | 暑假 | **秋招提前批** |
| 毕业前一年 9–11 月 | 大四上 | **秋招正式批**（主战场） |
| 毕业当年 3–4 月 | 大四下 | **春招补录** |
| 全年 | 任意 | **日常实习**（随时可投，但不是应届通道） |

`jobs --now` 只留「这个阶段真能投」的；网页岗位池有「现在能投」开关。

## 届别是硬门槛，所以它是一等字段

标题里写的届别会被抽出来存成 `cohort`：

```
2027届校招-后端              → 2027
【27届】后端开发              → 2027
后端开发工程师（广州）-2027校招  → 2027      ← 原来只认「届」，漏了这一整类
【2028】C++ 开发              → 2028
后端开发工程师                 → null（没写就不猜）
```

**为什么这件事重要**：2027 届的校招岗对 2028 届学生是废数据。实测池子 2183 条里
**647 条（30%）是 2027 届**——它们挂在池子里，`score` 一条条告诉你「别投」，每条都花钱。

现在按你画像里的 `constraints.graduationYear` 处理：

```bash
jobdesk jobs                      # 默认只留「没标注」或「不早于我」的岗位
jobdesk jobs --cohort 2027        # 只看某一届
jobdesk jobs --all-cohorts        # 全量
jobdesk score <一条 2027 届的>     # 会被拦住，提示加 --force，省一次模型调用
```

网页岗位池也有「只看 2028 届及以后」开关，早于你的届别会标红。

## 城市与薪资归一化

真实池子里**城市有 95 种写法**（「北京」和「北京市」是同一个地方；49 种带 `/` 或 `，` 的多城市；还有省级的「广东」），
**薪资只有 5% 覆盖、60 种写法**。

`core/normalize.mjs` 把这两件事做成纯函数，每个源产出岗位时顺手算好：

```
北京市，上海市  →  cities: ["北京","上海"]
Singapore (Remote) → cities: ["新加坡"]      Remote, Global → cities: ["远程"]
Shanghai        →  cities: ["上海"]          深圳市南山区   → cities: ["深圳"]
18-26K/月·14薪  →  pay: { min: 18000, max: 26000, unit: "month", months: 14 }
250-400/天      →  pay: { min: 250, max: 400, unit: "day" }   → 折合月薪 7150
```

归一化后池子里是 **95 种写法 → 25 个规范城市**。所以：

```bash
jobdesk jobs --city 北京          # 1115 条（含「北京市」和多城市岗位）
jobdesk jobs --city 南京,上海      # 多城市
jobdesk jobs --min-pay 20000      # 折合月薪 ≥ 2 万；日薪 ×22、年薪 ÷12
```

**解析不出就返回 null，绝不猜**：「面议」就是 null，不会变成 0。

### 链接质量分三档，宁可给主页

| 情况 | 例子 | 处理 |
| :--- | :--- | :--- |
| 详情页真能打开 | 小红书、B站 | 给岗位详情页 |
| SPA 空壳：真 id 与瞎编 id 返回**字节完全相同** | 快手、北森 | 给公司校招主页 |
| 接口压根不给岗位级 URL | Moka | 同上 |

第二档最坑：页面返回 200，看起来「绿的」，打开却是空壳。**宁给主页，不给假入口。**

## 先填画像，不然简历是废纸

```bash
jobdesk profile init     # 生成 data/profile.json
jobdesk profile          # 看还缺什么
```

`contact` 段是**必须有**的：姓名 / 邮箱 / 手机 / 学校 / 专业 / 学历 / 毕业年月 / 现居。
没有它，`resume` 生成的简历投出去 HR 联系不到你 —— 工具不替你编这一栏，
只会在生成前警告一次、在 ATS 检查里判为失败、在 HTML 里印一行红字。

```json
{
  "contact": {
    "name": "张三", "email": "you@example.com", "phone": "138…",
    "school": "示例大学", "major": "计算机相关专业", "degree": "本科",
    "graduation": "2028-06", "city": "南京",
    "links": ["github.com/you", "you.dev"]
  },
  "headline": "C++ 后端 / 基础架构",
  "skills": ["…"], "projects": ["…"], "constraints": { "…": "…" }
}
```

## 配模型（可选）

网页侧栏 → **设置** → 选服务商 / 填 key → 保存 → 点「测试连接」。
模型用**你自己的** key，费用记在你自己的账号上；本工具不提供、不代理、不上传密钥。
key 只写进本机 `data/ai.json`，接口只回打码值（`sk-c…6201`）。

命令行也一样：

```bash
jobdesk ai --preset deepseek --key sk-xxxx     # 写进 data/ai.json
jobdesk ai                                     # 看当前配置（key 打码）
jobdesk score 3                                # 用真实模型打分
```

不想把 key 写进文件：

```powershell
$env:JOBDESK_AI_KEY = 'sk-xxxx'                # PowerShell
jobdesk ai --preset deepseek                   # 地址与模型名仍要配一次
```

```bash
export JOBDESK_AI_KEY=sk-xxxx                  # bash
```

key 只在 `score` 时随那一条岗位的文本发到你配的地址，不上传别处。**不配也能用**——
`scan / jobs / match / resume / apply / today / report` 全部不需要模型。

## 一条完整链路

```bash
jobdesk scan                      # 抓一轮
jobdesk jobs --new                # 只看新增
jobdesk match 3                   # 本地算覆盖率：缺哪几项（不用模型）
jobdesk score 3                   # 模型判断该不该投（可选，需自己配 key）
jobdesk resume 3 --max 4 --check     # 按 JD 挑证据 + ATS 检查（能不能被机器解析）
jobdesk apply 3                   # 记为已投，投递日期自动产生
jobdesk follow <id>               # 一周没动静，生成追问话术
```

`resume --check` 是 8 项确定性检查，不是模型打分——答案在文本里是客观的：

```
ATS 检查：75 分（6/8 通过）
  ✔ 姓名与方向：张三 · C++ 后端
  ✔ JD 关键词覆盖：4/4（100%）
  ✔ 单条证据 ≤ 60 字：2 条都合格
  ✖ 联系方式：缺邮箱/手机号 —— 生成后必须手动补，否则投了也联系不上
```

最后一项是它真正抓出来的问题：工具能生成漂亮的结构，但**联系方式它不替你编**。

`match` 与 `score` 的分工是刻意的：

- **match 给事实**——「这条 JD 要求 8 项技术，你覆盖 7 项，缺 Kafka」。是个确定性问题，本地几十毫秒算完，同样的输入永远同样的输出。
- **score 给判断**——「该不该投、为什么、差在哪」。需要模型，会先拿到 match 的结果再回答，避免凭空发挥。

两者都**不输出裸分数**。一个「匹配度 87」没有信息量，也没法反驳。

## 为什么不存状态

这是整个项目唯一真正重要的设计，也是 v1 反复出 bug 的根因。

v1 把 `status` 存成可覆盖的字段。一旦这样，就会长出一串必然的 bug：

- 「投递日期」成了独立字段 → 想看却没投的岗位也会被写上日期 → 统计把「看到」当成「投了」
- 「沉默几天」要单独维护 `lastActivityAt` → 和真实状态对不上
- 「漏斗」只能按当前状态算 → 中途被覆盖的轨迹永远丢失

v2 只存三样：**发生了什么**、**什么时候**、**是哪一条投递**。其余全部算出来。

所以有一条不变量，写死在模型、测试和网页体检里：

> **投递日期只可能由「进入 applied」这一件事产生。没有第二个入口。**

「想投却有投递日期」这种状态在新结构里**不可能发生**——不是被拦住，是不存在。

<details>
<summary>状态机（点开）</summary>

```
inbox → shortlisted → applied → screening → interviewing → offer → archived
                          ↘ rejected / withdrawn ↗
```

非法迁移在数据层被拒绝（CLI 与网页走同一个校验函数），不靠按钮隐藏。
</details>

## 设计决策

每一条都带代价，不是「最佳实践」。

**零依赖是刻意的。** 运行时没有 npm 包，没有构建步骤。代价：没有 React、没有 ORM、网页是手写的 6 KB JS。收益：`git clone` 之后一条命令就能跑，三年后也不会因为依赖腐烂而跑不起来。

**数据是 JSONL，不是数据库。** 一行一个事件，能直接打开、能 `git diff`、能给 AI 读、坏一行只坏一行。代价：全量扫描比 SQL 慢；十万条以后需要换。

**岗位池不进事件流。** 「此刻在招什么」每天全量覆盖；「我做了什么」只追加。两者混在一起，时间线就没人看得懂了。

**抓取只做出网一次。** 所有网络请求过 `sources/net.mjs` 一个函数，超时、重试、UA 集中在一处。代价：特殊源（B站要 csrf）得自己拼头。收益：想审计「这个工具发了什么请求」只需要看一个文件。

**字形表不是常量。** 实习僧把数字和常用汉字换成 PUA 码位，靠 `@font-face` 渲染。直觉做法是把对照表签进仓库——**实测这条路是错的**：字体 URL 带随机参数，每次请求的码位分配都不一样，签入的表只对生成它那一次有效，硬解得到的是**稳定的乱码且不报错**。所以每次运行现场拉字体、现场解表（`sources/woff.mjs`），签入的那份降级为兜底，并在日志里明说退回了兜底。

**失败要吵，不能静默。** 一个源挂了不影响其它源，但必须在日报第一行写「2 个源失败：…」——否则「今天没岗位」和「抓取坏了」在终端里看起来一模一样。

## 测试

```bash
npm test            # 173 条

npm run verify      # 测试 + 八个 MCP 工具逐个真调
```

**428 条，48 个文件，全绿**，跑完约 0.5 秒。没有 mock 框架，只用 `node:test`。

覆盖的都是「错了也不会报错」的地方：

| 守住什么 | 例子 |
| :--- | :--- |
| 状态机完整 | 除归档外每个状态都有出口；所有迁移目标都是合法状态 |
| 不变量 | 想投状态永远没有投递日期；已投必须有；投递日期不可被后续状态覆盖 |
| 事件乱序 | 事件按 `at` 排序后结果一致 |
| 悬空引用 | 指向不存在投递的事件被忽略，不炸 |
| 去重 | 括号全半角/空格不同算同一条；跨源合并保留更具体的链接 |
| 部分扫描 | `scan --only` 不许把其它源的岗位抹掉 |
| 字形解码 | 实体后紧跟字母不许被吞；缺码位必须计数并告警 |
| 平台源 | 智联的内嵌 JSON 抠不出来时抛错，不返回空数组；3-5 年经验的岗被剔除 |
| 手动导入 | 引号里的逗号不切碎字段；表头认不出时报错；同一文件导两次 key 稳定 |
| MCP 协议 | 通知不回复；`id` 原样回传；未知方法走 `-32601` |
| 备份 | 篡改与缺失都能发现；恢复前先给自己再做一份 |
| 端到端 | 真起子进程跑 CLI，断言退出码与 stdout；真起服务打 HTTP；并发 20 条不丢 |
| 健壮性 | 数据文件被写坏、BOM、事件坏行、超长字段与 emoji、5000 条规模 |

完整的测试范围、10 个已修缺陷与**未覆盖的部分**见 [docs/TEST-REPORT.md](v2/docs/TEST-REPORT.md)。

`npm test` 为每个测试文件各起一个进程（能抓出「A 文件污染 B 文件」这类问题）。在限制 `spawn` 的沙箱里改用 `npm run test:inline`（同一进程跑完，0.5 秒）——`--test-isolation=none` 这个参数在 Node 22 上不存在，所以它不能当默认。

## 架构

```
v2/
├─ core/        纯逻辑。零 IO、零 UI、零依赖
│  ├─ model.mjs      状态机 + fold + 不变量
│  ├─ views.mjs      今天 / 漏斗 / 沉默 / 追问话术
│  ├─ match.mjs      JD ↔ 画像的本地匹配
│  ├─ resume.mjs     按 JD 挑证据，只重组不编造
│  ├─ digest.mjs     日报生成（CLI 与网页共用）
│  └─ ai.mjs         OpenAI 兼容客户端
├─ sources/     十一个源 + net.mjs（唯一出网点）+ woff.mjs（字形解析）
├─ store/       唯一真相：events.jsonl / leads / health / backup
├─ bin/jobdesk.mjs  唯一写入口
├─ mcp/server.mjs   MCP stdio 服务
└─ web/         只读视图，不写业务逻辑
```

三条规则，违反任何一条都会让这个结构退化：

1. `web/` 不许有业务逻辑，不许写库——它只能渲染 `GET /api/state` 拿到的东西。
2. 所有写操作都是「追加一条事件」，走同一个 `appendEvent`。
3. `core/` 不许 import 任何 IO——所以它能用纯函数穷举测试。

## 打包成软件：两种方式

### 推荐：便携版（签名完好，不触发 SmartScreen）

**双击后没反应怎么查**：`v2/data/open.log` 记着每次「打开浏览器」用了哪种方式、退出码、
失败原因。想确认浏览器到底有没有访问到页面，启动时加 `JOBDESK_ACCESS_LOG=1`，
`v2/data/access.log` 会记下每个请求和 UA（`Edg/…` 就是浏览器，`node` 是我自己的探活）。

**为什么用独立浏览器 profile**：普通 URL 是交给「已经在运行的浏览器」去开标签页，
这条 IPC 在快捷方式这种非交互进程里会静默失败（浏览器起来了、请求一个都没有）。
给 jobdesk 一个专用 profile 后它会自己起实例，导航是确定发生的，顺带得到一个
没有地址栏的应用窗口。profile 在 `data/browser-profile`（备份自动跳过）。

**打包时如果点击没反应，先看 `v2/data/open.log`** —— 那里记了每次打开浏览器的过程
（用了哪种方式、退出码、失败原因）。双击时控制台是最小化的，报错不会显示在屏幕上。

**便携版正在运行时不能重新打包**（Windows 锁定 `node.exe`）。构建脚本会检测到并提示
「先关掉正在跑的 jobdesk」；而且它会先在暂存目录构建 + 冒烟，成功后才替换正式目录，
失败会回滚 —— 不会留下「双击没反应」的残缺目录。

```bash
cd v2 && npm run build:portable
```

产出 `v2/release/portable/`：**原封不动的 `node.exe`** + `app.cjs` + `web/`。
双击的是 OpenJS 签名完好的 `node.exe`（`Get-AuthenticodeSignature` → `Valid`），
Windows 不会弹「已保护你的电脑」。

桌面快捷方式要指向 **`v2\求职工作台.cmd`**（不是 node.exe）：

```
目标     C:\Windows\System32\cmd.exe
参数     /c ""F:\…\v2\求职工作台.cmd""
起始位置 v2                    ← 数据目录取 .\data，这里才是你现有的投递
```

为什么不能直接指向 `node.exe`：从「被程序拉起的隐藏进程」里 spawn 浏览器，
经常是**浏览器进程起来了、窗口没出现**（`MainWindowHandle = 0`），
而 `cmd /c start "" <url>` 走的是正常 shell 关联，窗口会正常弹出。
启动脚本里 `open` 只负责把服务拉起来（`JOBDESK_NO_BROWSER=1`），浏览器交给 `start`。

那个 `.cmd` 必须是**纯 ASCII**：批处理里的中文注释会在 GBK 代码页下把整个脚本解析坏
（现象是「xxx 不是内部或外部命令」，一个字都不执行）。有测试盯着这条。

### 可选：单文件 exe（会触发 SmartScreen，原因写在下面）

```bash
cd v2 && npm run build:exe     # 产出 v2/release/jobdesk.exe，约 90 MB
```

**为什么它会弹警告**：SEA 的做法是把 blob 注入一份 `node.exe`，而注入会破坏
OpenJS 的数字签名（`Get-AuthenticodeSignature` → `NotSigned`）。
「被改动过的签名二进制」正是杀毒软件最敏感的模式，所以双击会拦。

想用也能用：对话框里点「更多信息 → 仍要运行」，或把文件加进 Defender 排除项。
但这需要每次或每台机器手动处理 —— 所以默认推荐便携版。
**改完代码忘了重新打包怎么办？** `open` / `serve` 会自己比时间：

```
⚠ 源码比 exe 新（不到 1 小时前）——双击 exe 跑的是旧代码。重新打包：npm run build:exe
```

只提醒、不阻塞 —— 调试时源码本来就该比 exe 新。

不想装 Node、也不想再面对「未知发布者」的弹窗，就打成一个 exe：

```bash
cd v2
npm run build:exe          # 需要联网一次（npx 拉 esbuild 与 postject）
```

产出 `v2/release/jobdesk.exe`（约 90 MB，内含 Node 运行时 + 全部前端资源）。
**双击就是命令行；要网页跑 `jobdesk.exe open`。**

打出来的 exe 是自包含的：复制到任何目录、那台机器不用装 Node，`data/` 会自己建出来。

两个构建依赖（`esbuild`、`postject`）走 npx 临时拉取，**不进 `package.json`** ——
运行时仍然零依赖，CI 里那条「依赖必须为 0」的检查照样成立。

三个必须记住的限制，都写在 `scripts/build-exe.mjs` 里：

| 限制 | 现象 | 处理 |
| :--- | :--- | :--- |
| SEA 只能跑**单文件** | 相对 `import` 直接报错 | 先用 esbuild 打成 bundle |
| SEA 把入口当 **CommonJS** | `Cannot use import statement outside a module` | bundle 必须是 `--format=cjs` |
| CJS 里 `import.meta.url` 是 `undefined` | `fileURLToPath` 抛 `ERR_INVALID_ARG_TYPE` | 取路径的地方都包 try，取不到就走内嵌资源 |

前端文件（`index.html` / `app.js` / `styles.css` / `icon.svg` / `manifest.webmanifest` / `sw.js`）
通过 SEA 的 `assets` 内嵌；`server.mjs` 里统一由 `readWebFile()` 出口读 ——
**给 server 加静态文件时，记得同时加到 `build-exe.mjs` 的 `WEB_ASSETS`**，有测试盯着这一致性。

## 装成一个应用

网页不是「静态页面」，它是本机的 Node 服务 + 一个手写前端。浏览器里点地址栏右侧的
**安装**（Chrome/Edge），就得到一个独立窗口的应用：任务栏图标、不占标签页、离线也能打开。

配套的东西都在 `web/`：

- `manifest.webmanifest` —— 名称、图标、`display: standalone`
- `icon.svg` —— 方形图标（any + maskable 两用）
- `sw.js` —— 只缓存外壳（HTML/JS/CSS/图标），**绝不缓存 `/api/`**，
  且外壳走 network-first：改完代码刷新就是新的，不会「改了没生效」

## 桌面快捷方式

推荐做法是让快捷方式指向 **`cmd.exe`**，而不是 `open.cmd`：

```
目标：C:\Windows\System32\cmd.exe
参数：/c cd /d <项目>\v2 && node bin\jobdesk.mjs open
```

**为什么不用 `.cmd`**：批处理文件没有数字签名，Windows 每次启动都会弹
「未知发布者 / 已保护你的电脑」。关掉 SmartScreen 是治标，改指向已签名的
`cmd.exe` 才是治本——命令行里直接带 `node bin\jobdesk.mjs serve --open` 效果一样。

`open.cmd` 保留给需要 `JOBDESK_NO_BROWSER` 的冒烟测试用。

## 网页能做什么

`jobdesk serve` 起的是**只读视图**，逻辑全在服务端。四个页面：

| 页面 | 内容 |
| :--- | :--- |
| 今天 | 快到点 / 该跟进 / 沉默，带追问话术一键复制 |
| 看板 | 每条投递走到哪一步，卡片上能直接迁移 |
| 岗位池 | 在招 / **已下线** 两个视图；按方向、城市、折合月薪筛；一键打出分数、投出去 |
| 日报 | 源健康（本轮 + 近 N 轮）+ 当日简报 |
| 漏斗 | 漏斗图 + **按来源的转化**（哪个源值得刷） |

城市与薪资筛的是**归一化后的字段**，所以「北京市」和「北京」是同一条，`--min-pay` 那套逻辑在网页上也成立。

## MCP：让 AI 直接调用

```bash
node bin/jobdesk.mjs mcp      # stdio，JSON-RPC 2.0
```

八个工具：`scan / jobs / match / score / resume / apply / today / add`。走 stdio，所以 Claude Code、Codex、Cursor、Cline、Windsurf 以及任何 MCP 客户端都能接，不存在厂商绑定。接入配置见 [docs/MCP.md](v2/docs/MCP.md)。

接上之后可以直接说：「抓一轮岗位，把新增里后端方向的挑出来，算一下匹配度」——模型会自己排 `scan → jobs → match`。

## 岗位的生命周期

池子只回答「此刻在招什么」，答不了「多少是死岗」。`leads/lifecycle.json` 记每条的第一次/最后一次见到：

```bash
jobdesk jobs --gone      # 已下线的岗位，附「挂了 N 轮」
```

只扫一部分源时，别的源的岗位不算下线——这条有测试盯着。
「挂了很久才下线」往往意味着一直没招到人，是个有用的信号。

## 哪个源值得刷

每条投递事件都带了来源 id，所以这件事一直能算，只是之前没人算：

```bash
jobdesk report --by source     # 每个来源：记入 / 已投 / 进面 / 面试率
jobdesk report --by city       # 按城市
jobdesk report --by kind       # 校招 vs 实习
```

样本小于 10 时它自己会提示「不要当成结论」。

## 每天自动跑

```bash
jobdesk daily          # 扫一轮 + 写 data/digests/日期.md
jobdesk health         # 各源历史：成功率、连续失败、平均耗时
```

健康记录判的是**连续失败**而不是「本轮失败」：偶尔失败一次是正常的（限流、502），连续失败才是真坏了，两者处置完全不同。挂计划任务的写法见 [docs/DAILY.md](v2/docs/DAILY.md)。

## 数据与备份

```
data/
├─ events.jsonl     投递事件（唯一真相，只追加）
├─ profile.json     你的技能/项目/约束（打分与匹配的输入）
├─ leads/latest.json  此刻在招的岗位（每天全量覆盖）
├─ leads/jd.json      自动捕获的 JD 正文
├─ leads/scores.json  打分结果
├─ health.jsonl       每轮扫描的健康记录
├─ digests/           每日简报
└─ resumes/           生成的定向简历
```

```bash
jobdesk backup                     # 整目录 + 每个文件的 sha256
jobdesk backups                    # 列出并校验完好性
jobdesk restore <目录> --force     # 恢复；会先把当前状态再备份一份
```

这一整套都在 `.gitignore` 里——**你的画像和简历不会进版本库**。

## AI 能做什么

网页里三处用得上模型，都不花钱就能试：

| 位置 | 做什么 | 需要模型吗 |
| :--- | :--- | :--- |
| 岗位池 → 点开岗位 → **AI 分析** | 把 JD 拆成要求，逐条对照画像：硬门槛 / 要求矩阵 / 优先补强 | 要 |
| **简历**页 → 方向模板 | 固定 6 份（后端 / 基础架构 / 大模型 / 算法 / 前端 / 测试），同一份画像按方向取舍 | **不要**，纯本地 |
| **简历**页 → 导入 JD | 粘贴文字，或丢一张截图让模型读（需要 qwen-vl / gpt-4o 这类多模态模型） | 截图必须要 |
| **简历**页 → 对比诊断 | 「我不配」还是「我没写清」：适合 / 补强 / 风险 / 具体改法 | 要 |

配置一次即可（key 只存在本机 `data/ai.json`）：

```bash
jobdesk ai --preset deepseek --key sk-xxxx      # 也支持 moonshot / zhipu / qwen / ollama / openai
```

### 为什么不「按岗位生成简历」

池子里两千多条岗位，一人一投 → 简历会碎成几百份互不一致的文件，改一处要改几百处，
也回答不了「我现在的主力简历是哪份」。

所以固定 6 份**方向模板**，面对具体 JD 只做两件事：**导入 JD** → **对比诊断**。
诊断回答的是三个不同的问题：

- **适合**：简历里哪些内容正好对上 JD，投的时候别删；
- **补强**：有素材但没写出来，或写得太弱；
- **风险**：会被面试官抓着问、或与硬门槛冲突（比如岗位写 2027 届、简历写 2028 届）。

模板还会标「相关性」：画像里一个该方向的关键词都没有时，直接告诉你
「这份模板基本等于通用版，别拿它去投这个方向」—— 不给一份看起来差不多的假简历。

### 三条硬约束（都写进了 prompt，也有测试盯着）

1. **不给裸分数**。「匹配度 87%」没有信息量也没法反驳；输出的是「要求 → 证据」矩阵，
   每条证据必须指回画像原文，指不到就写「未提供」。
2. **硬门槛单独列**。学历、届别、年限这类门槛不能被「技术栈对口」抵消 ——
   合在一起算总分就会出现「92 分但你投不了」。
3. **不许编造**。没有的数字不写百分比，没做过的事不写「主导」；
   每条改写都要注明「边界」（例如：团队成果不能写成个人成果）。

状态取值固定为：`已匹配 / 表达缺口 / 证据不足 / 真实缺口 / 待确认`，
结论四选一：`建议投递 / 补充材料后投递 / 谨慎投递 / 暂不建议投递`。

> 画像为空时不会拿示例数据冒充你 —— 以前 `server.mjs` 里有一段写死的示范画像兜底，
> 那会让分析结果看起来很有道理、实际全是臆测。现在画像缺失就照实说「未提供」。

## 界面为什么长这样

视觉方向是「**求职台账**」：纸、墨、表格、印章。不是 SaaS 卡片流。

三条纪律写进了 `test/design-guard.test.mjs`，谁破坏 CI 就红：

| 纪律 | 为什么 |
| :--- | :--- |
| 只用**一个**强调色（朱红），只标「需要你动作」 | 多个强调色 = 没有强调色 |
| 容器**不用圆角也不加阴影**，用线分隔 | 「统一圆角 + 同一层阴影的卡片堆」是 AI 生成页的头号特征 |
| 标题宋体、正文黑体、数字 `tabular-nums` | 等宽字体做小标签也是模板痕迹；账本的数字必须对齐 |

另外守住几条反模式：不许 `transition: all`、主体背景不许装饰性渐变、
`outline: none` 必须有 `:focus-within` 接管、文案里不许用中点拼接元信息。

参考：[anthropics/skills · frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design)
（避免模板化默认审美）、[vercel-labs/web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines)（可访问性底线）。

深色偏好下自动切换同一套 token（不是另写一套组件），`prefers-reduced-motion` 会关掉动效。

## 页面会自动重连

服务是本地进程，改代码、重新打包、换端口都会让它重启，**已经打开的页面在那一刻就断开了**。
所以前端有个轻量看护：

- 平时每 30 秒探一次 `GET /api/ping`（不读任何数据文件，几毫秒返回）
- 断开后改成每 3 秒探一次，底部出现一条横幅：「连接断开了，正在自动重连…」
- 探通的那一刻，自动清掉缓存数据、重新拉 `/api/state` 与当前页数据、重新渲染
- 切到后台标签页时暂停探活，切回来立刻探一次

也就是说：服务重启后，你**不用刷新页面**，它自己会恢复。

## 升级会不会动我的数据

**不会。** 升级 = `npm run build:portable` 重新打包，只替换 `release/portable/`
（代码 + 前端），`data/` 一个字节都不碰。实测：重新打包前后对 9 个关键数据文件做
SHA256 比对，全部一致。

而且数据是**只追加**的事件流（`data/events.jsonl`），代码从不改写历史行。
即使某次写入中途失败，最坏是多一条坏行（`check` 会数出来），不会把已有记录弄没。

### 真正的风险不在文件，在「新代码怎么读老事件」

| 改动 | 影响 |
| :--- | :--- |
| 新增事件类型 | 安全。老代码认不出就忽略（效果不生效，但不破坏已有数据） |
| 给事件加字段 | 安全 |
| 给事件**改名/删字段** | ⚠️ 老事件会被跳过 —— 表现是「投递凭空少了几条」 |
| 改 `lead.key` 格式 | ⚠️ 已有打分（`scores.json` 按 key 存）会对不上号 |

后两种风险有防线：

1. **`jobdesk check` 会报出被跳过的 capture**：不是静默丢失，而是明确告诉你
   「有 N 条 capture 没能解析，这些投递不会出现」
2. **`test/data-compat.test.mjs`** 把「读老数据」的语义钉死：老事件流、未知事件类型、
   多出来的字段、字段改名，每种情况都有断言。谁破坏兼容，CI 立刻红
3. **`jobdesk backup`** 随时留一份完整快照（含每个文件的 sha256）

### 升级前想更稳妥

```bash
jobdesk backup      # 先留一份
jobdesk check       # 确认现在没问题
```

## 你的数据在哪，会不会被看到

**不会进仓库。** `v2/data/`（投递、画像、模型 key）和 `demo-data/`、`backups/` 都在
`.gitignore` 里，且仓库里有 `npm run audit:secrets`：

- 扫**被 git 跟踪的文件**（不依赖 .gitignore，所以 `git add -A` 的手滑也拦得住）
- 撞上以下任何一条就失败：`sk-` 形态的 key、配置里的 `apiKey` 字段、
  11 位手机号、真实邮箱、被跟踪的 `data/` / `profile.json` / `events.jsonl`
- CI 里也跑（`② b 隐私检查`），合并前就挡住

第一次跑会输出 `✔ 没有发现被跟踪的个人数据或密钥`。

> 历史教训：我曾误把一份测试数据目录提交过（里面有个**编造的** key `sk-filekey12345`）。
> 文件已移除，但 git 历史里仍可见 —— 那是假值，不存在泄露；真 key 一旦进过历史，
> 只能吊销重发，删文件没用。

## 已知限制

**网页渲染层只用假 DOM 测过。** `test/dom-shim.mjs` 能验证结构（42 个格子、不许出现
`[object`、翻月后选中日跟着走），但它不是浏览器：焦点、键盘、原生 dialog、
真实滚动、触屏都不在其中。像素级排版只能人眼看。

**两个源的岗位不带薪资。** 快手的接口不返回薪资、小红书也不返回，所以池子里
只有 5% 的岗位能按薪资筛 —— 这是数据源的限制，不是解析的问题。

**方向分类是规则，不是模型。** 25 个方向的判断靠有序正则，2182 条里「其他」占 9%。
判错的样本已经固化成 golden 测试，但新的写法仍可能漏。

**日历只覆盖「天 + 可选时间点」。** 没有重复日程、没有时区转换、不做冲突检测
（v1 有；v2 暂未迁回）。

- **投递要你自己点**。不做自动投递：平台风控不可控，收益也不是当前缺的那块。
- **JD 一半靠自动，一半靠贴**。快手与 Moka 接口直接给正文，北森和页面类源不给，那部分仍要 `jobdesk jd` 手贴。
- **抓取是逆向的，会坏**。十一个源都是公开接口或页面结构，对方改版就红。红了会在健康记录里连成一条线，不会静默。
- **沉默阈值是经验值**。默认 7 天，`JOBDESK_SILENCE` 可改。
- **岗位池十万条以后要换存储**。当前是全量 JSON + 内存过滤，够用但不无限。
- **网页只是可用，不追求好看**。它存在的意义是让你不用记命令。

## 历史

2026-11 之前这个仓库是一套浏览器单文件应用（v1：`localStorage` + React，1506 条测试）。它积累了一批状态层 bug，根因是「状态存字段」——所以 v2 换了骨架重写，不是打补丁。

v1 的代码不在当前分支。需要翻的话：

```bash
git checkout v1.0.0 -- app
```

v2 并没有把 v1 的功能全部搬回来（看板、日历、简历模板、浏览器扩展都还没有），这一点不粉饰。
## 参与贡献

见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。评论之前请先跑 `npm test`。安全问题不要开公开 Issue，走 [`SECURITY.md`](SECURITY.md)。

## 许可

代码 MIT（[`LICENSE`](LICENSE)）。

<div align="center">
<sub>Job Desk · MIT License · 数据只在你机器上</sub>
</div>