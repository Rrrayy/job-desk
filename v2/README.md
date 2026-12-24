# jobdesk v2

**求职管线：把投递当事件流管。** 本地优先保存数据，CLI 与 API 共用核心业务规则。

最近发行版为 **v3.4.4**（Git 标签 `v3.4.4`），提供 Windows x64 便携版与 Ubuntu 24.04 amd64 安装包。下载与变更说明见 [GitHub Releases](https://github.com/Rrrayy/job-desk/releases/latest)，该版发布说明见 [docs/RELEASE-v3.4.4.md](docs/RELEASE-v3.4.4.md)。

**v3.4.4 版本内容**：统一 Vue 导航外壳、面经快速补录、简历工作室流程、题库学习界面、看板历史分组和 AI 辅助建议。今天、岗位池、日历、简历、日报和设置进入同一 Vue 路由与导航，页面内容仍由旧版前端渲染并在外壳内嵌入；漏斗、投递看板、面试与题库为 Vue 视图。另含面试题折叠编辑、多算法方向选择、紧凑题库卡片、简历 PDF 导入核对（保留原件预览并就地修正识别字段）与内容/版式/检查工作区。面经评分后会建立或关联题卡并安排复习，重复保存不会重复建卡；AI 岗位准备与题库整理只接受引用服务端给定来源 ID 的建议。完整验证结果与发布说明见 [测试报告](docs/TEST-REPORT.md) 与 [docs/RELEASE-v3.4.4.md](docs/RELEASE-v3.4.4.md)。

```bash
npm ci                         # Vue 前端开发与构建需要安装项目依赖
npm run dev                    # 启动本机 API 与 Vite，打开 http://127.0.0.1:5173/_vue/funnel
npm run build                  # 检查 Vue 类型并生成本机静态资源
npm start                      # 打开 http://127.0.0.1:5178
```

只运行 CLI 或旧版工作台仍可直接执行 `node bin/jobdesk.mjs`，不依赖 npm 安装。Vue、TypeScript 和 Vite 用于渐进迁移的页面；生产构建会把运行资源打包到本地，不使用 CDN。数据保存在 `data/events.jsonl`，可以直接打开、用 `git diff` 检查，也可供 AI 读取。

> 位置：`job-desk/v2/`。旧的 React 单文件 SPA（v1）已从当前分支移除，代码在 `v1.0.0` 标签里（`git checkout v1.0.0 -- app`）。

## 下载与升级

- **下载**：从 [GitHub Releases（Latest）](https://github.com/Rrrayy/job-desk/releases/latest) 获取 v3.4.4 资产。Windows x64 便携版 `jobdesk-3.4.4-win-x64.zip` 解压即用，用解压目录里的 `求职工作台.cmd` 或原有桌面快捷方式打开；Ubuntu 24.04 amd64 安装 `jobdesk_3.4.4_amd64.deb`。
- **升级前先退出旧后台**：若启动器发现端口上仍运行旧版 Job Desk 后台，会提示「当前端口上的 Job Desk 后台版本过旧。请退出旧后台，再重新打开求职工作台。」并按失败退出，不会静默打开旧页面。按提示退出后重新打开即可。
- **数据目录不要删**：升级不需要迁移数据，默认目录 `v2/data`，也可用 `JOBDESK_DATA` 指定；投递、简历和待办记录都留在原目录里。

---

## 界面预览

以下截图均使用**虚构示例数据**，只展示界面结构，不是真实投递记录：

**今天页**：今天要处理的事、求职进度、需要关注的岗位和近期面试安排。

![今天页：页首概览、最近投递动态与岗位建议](../docs/screenshots/today.png)

**投递看板**：纵向阶段分组，支持按阶段筛选与快速定位。

![投递看板：招聘阶段分组、批量录入与投递管理](../docs/screenshots/board.png)

**面试准备**：关联岗位和面试时间，记录轮次复盘，再进入面经题库与日常复习。

![面试准备：近期安排、面试记录与复习入口](../docs/screenshots/interviews.png)

**投递漏斗**：按当前招聘阶段查看投递分布。

![投递漏斗：招聘进展概览](../docs/screenshots/funnel.png)

**岗位详情**：查看招聘阶段、面试入口、跟进日期、备注和招聘时间线。

![投递操作：删除这条投递与最近删除入口](../docs/screenshots/application.png)

## 为什么是事件流

旧版的教训：**状态存字段，历史就丢了。**

一旦 `status` 是可覆盖的字段，就会长出一串必然的 bug：

- 「投递日期」变成独立字段 → 想看却没投的岗位也会被写上日期 → 统计把「看到」当成「投了」
- 「沉默几天」要单独维护 `lastActivityAt` → 和真实状态对不上
- 「漏斗」只能按当前状态算 → 中途被覆盖的轨迹永远丢失
- 「面试第几轮」要手填 → 和实际发生的事脱节

v2 只存三样：**发生了什么**（事件）、**什么时候**（时间戳）、**是哪一条投递**（appId）。
当前状态、投递日期、沉默天数、漏斗、面试轮次，全部现算。

所以有一条不变量，写死在模型里、测试里、网页体检里：

> **投递日期只可能由「进入 applied」这一件事产生。** 没有第二个入口。

## 用法

```bash
node bin/jobdesk.mjs add --company 示例甲 --title "后端开发实习生" --city 上海 --channel 内推
node bin/jobdesk.mjs move <id> shortlisted
node bin/jobdesk.mjs move <id> applied --note "官网投的，v3 简历"
node bin/jobdesk.mjs move <id> interview_1
node bin/jobdesk.mjs schedule <id> --at 2026-12-10 --what 一面

node bin/jobdesk.mjs list
```

看板支持「已沟通」与「已投」分开记录，以及笔试/测评、AI 面、一面、二面、三面、HR 面、Offer、已挂和放弃等阶段。BOSS 打招呼后可在看板顶部使用「打招呼后快速登记」填写岗位信息，岗位会进入「已沟通」并写入沟通日期；之后正式投递时再推进到「已投」，投递统计不会把打招呼误算成投递。重复登记会复用匹配的岗位记录，已推进的阶段不会被覆盖。

该登记入口由用户手动填写，不会读取或控制 BOSS 页面、账号或聊天内容。BOSS 直聘公开协议对未获许可的第三方工具接入有限制，因此当前版本不提供浏览器扩展自动监听；从手机端自动补同步也未获官方接入能力确认。

想先看界面可以运行 `node bin/jobdesk.mjs demo`：演示公司、岗位和简历全部虚构，写入独立的 `demo-data/` 目录，不会碰真实的 `data/`；本页示例中的公司名同样是虚构占位。

```bash
node bin/jobdesk.mjs today      # 该干什么：快到点 / 该跟进 / 沉默
node bin/jobdesk.mjs report     # 漏斗 + 不变量体检
node bin/jobdesk.mjs check      # CI 用：违规退出码 1

# 岗位池：抓一轮各厂官网
node bin/jobdesk.mjs scan
node bin/jobdesk.mjs jobs --new --limit 20

# 模型：任选一个 OpenAI 兼容端点
node bin/jobdesk.mjs ai --preset deepseek --key sk-xxxx
node bin/jobdesk.mjs score 3     # 序号来自 jobs，判断这条值不值得投
```

## 两条打分路径

**不用模型也能给结论**——`match` 是本地关键词匹配，几十毫秒、可复现：

```bash
node bin/jobdesk.mjs profile init        # 生成 data/profile.json（技能 / 项目栈 / 约束）
node bin/jobdesk.mjs jd 3 jd.txt         # 把招聘页 JD 正文存下来
node bin/jobdesk.mjs match 3             # 覆盖 7/8（88%）；缺 消息队列
```

**要判断（值不值得投、为什么）才用模型**：

```bash
node bin/jobdesk.mjs score 3 --jd jd.txt
```

两者分工：`match` 给**事实**（缺哪几项），`score` 给**判断**（该不该投）。
`score` 会先跑一遍 `match`，把覆盖率作为上下文喂给模型，避免它凭空发挥。

> 为什么要有 `match`：模型要 key、要网络、每次几秒，而且同样的输入可能给不同的答案。
> 「JD 要求 8 项技术我覆盖 7 项」是个确定性问题，本地算就够了。

## 从「看到」到「投出去」

```bash
jobdesk scan                 # 1. 抓一轮各厂官网
jobdesk jobs --new           # 2. 只看新增的
jobdesk jd 3 jd.txt          # 3. 把这条的 JD 正文存下来
jobdesk match 3              # 4. 本地算覆盖率：缺哪几项
jobdesk score 3              # 5. 模型判断该不该投（会带上第 4 步的结果）
jobdesk resume 3 --max 4     # 6. 按 JD 挑证据，出定向简历（md + 可打印 html）
jobdesk apply 3 --resume out/xxx.pdf   # 7. 记为已投，同时记下用了哪版简历
jobdesk follow <id>          # 8. 一周没动静，生成追问话术
```

第 6 步的取舍：**只重组，不编造**。

- 技能按 JD 提到的顺序重排（HR 从上往下看，前三行决定印象）
- 每个项目只保留与 JD 最相关的 N 条 bullet
- 被折叠的内容**不删除**，单独列出来让你核对
- 一条都不相关的项目**不进正文**——留个空标题只会招来「这个项目你做了什么」

文件落在 `data/resumes/`：`.md` 能贴进任何文档，`.html` 打开就能打印成 PDF。

## 每天自动跑

```bash
node bin/jobdesk.mjs daily          # 扫一轮 + 写日报到 data/digests/
node bin/jobdesk.mjs health         # 各源历史：成功率、连续失败、平均耗时
```

挂计划任务的写法见 [docs/DAILY.md](docs/DAILY.md)。

## 源健康

每轮扫描都会往 `data/health.jsonl` 追加一条记录。为什么要历史而不只看最新一轮：

**偶尔失败一次是正常的（限流、502、对方抽风），连续失败才是真坏了** ——
这两件事的处置完全不同，而只看最新快照你分不清。
连续失败 3 次才标红，1–2 次只提示「本轮失败」。

## JD 自动捕获

快手和 Moka 的接口直接给 JD 正文，扫描时会顺手存进 `data/leads/jd.json`——
**不用再打开页面全选复制**。北森和页面类源不给，那部分仍然要手贴（`jobdesk jd <序号> <文件>`）。

历史时点快照：早期七个源、1974 条岗位的实测中，1048 条带自动 JD。
当前 `sources/registry.mjs` 注册 **11 个源**（含 ncss、Greenhouse、Ashby），该统计不代表当前口径。

## 跨源去重

多源跑一轮会出现同一个岗位在多个渠道发布。历史时点快照：早期七个源跑一轮实测 2074 → 1974，合并 100 条。
去重键是「公司 + 岗位 + 城市」归一化后比较，括号全半角、空格、`-` 都算同一个字；
合并时保留**更具体的链接**（详情页 > 主页），并且用另一条补上缺失的薪资与 JD。

## 数据安全

```bash
node bin/jobdesk.mjs backup              # 整目录备份（每个文件带 sha256）
node bin/jobdesk.mjs backups             # 列出所有备份 + 完好性校验
node bin/jobdesk.mjs restore <目录> --force
```

恢复默认拒绝覆盖已有数据；加 `--force` 时，**会先把当前状态再备份一份**——
因为「恢复」本身也可能是个错误操作。

## MCP：让 AI 直接调用

```bash
node bin/jobdesk.mjs mcp        # stdio，JSON-RPC 2.0
```

八个工具：`scan / jobs / match / score / resume / apply / today / add`。
走 stdio，所以 Claude Code、Codex、Cursor、Cline、Windsurf 以及任何 MCP 客户端都能接，
不存在厂商绑定。接入配置见 [docs/MCP.md](docs/MCP.md)。

接上之后可以直接说：「抓一轮岗位，把新增里后端方向的挑出来，算匹配度」——
模型会自己排 `scan → jobs → match`。

## 跟 GitHub 上高星项目的对比
见 [docs/GITHUB-COMPARE.md](docs/GITHUB-COMPARE.md)：career-ops / AIHawk / JobSpy / job-ops / careerweaver / ApplyPilot / BossHunter，
抄了哪些结构、为什么不做自动投递。

## 岗位源

| 源 | 覆盖 | 说明 |
|---|---|---|
| 美团招聘官网 | 美团实习岗 | 公开 JSON 接口；`jobType=2` 只要实习 |
| 北森 SaaS | 多家公司的校招页 | 加公司只改 `sources/tenants.json` |
| Moka SaaS | 多家公司的校招页 | 同上；Moka 没有实习通道，只有校招 |
| 快手招聘 | 快手校招 + 实习 | 同一个接口，按 `positionNatureCode` 分通道 |
| 小红书招聘 | 小红书校招 + 实习 | 双通道；详情页是**真路由**，链接能直接打开 |
| B站招聘 | B站校招 + 实习 | 需要 csrf + lunar-id 三个头；`workTypeList` 分通道 |
| 实习僧 | 实习岗 | HTML + **PUA 字形解码**；字体表每次运行现场解（见下） |
| 智联招聘 | 校招 + 实习 + 入门社招 | 搜索页内嵌 `__INITIAL_STATE__`；本地剔除 3-5 年以上的岗 |
| 国家大学生就业服务平台（ncss） | 高校校招岗位 | 已注册于 `sources/registry.mjs` |
| Greenhouse（ATS） | 28 家企业岗位 | 通用 ATS 家族；企业清单在 `sources/ats/companies.json` |
| Ashby（ATS） | 19 家企业岗位 | 通用 ATS 家族；企业清单同上 |

当前共 **11 个源**（`sources/registry.mjs` 的 `SOURCES`）。北森 2 家、Moka 30 家租户见 `sources/tenants.json`。

### 实习僧的字形表为什么不能烤进代码

站点把数字、大写字母和约 30 个高频汉字换成了 PUA 码位，靠 `@font-face` 渲染。
直觉做法是把「码位 → 字符」的对照表签进仓库，但**实测这条路是错的**：

字体 URL 带随机参数（`?rand=0.948…`），**每次请求的码位分配都不一样** ——
同一批 98 个字符映射到 98 个不同的位置。签入的表只对生成它那一次有效，
拿它硬解得到的是**稳定的乱码**（而且程序不报错）。

所以 `sources/shixiseng.mjs` 每次运行都现场拉字体、现场解表；
签入的 `shixiseng-glyphs.json` 只是「字体拉不到时的兜底」，并在日志里明说退回了兜底。
解不出码位时会给警告，而不是把私用字符混进岗位名。

多租户源里，**北森和 Moka 是 SaaS 多租户**——加一家公司不改代码，只改 `sources/tenants.json` 的一行。

三种链接质量的差别（这点很容易踩）：

| 情况 | 例子 | 我们的处理 |
|---|---|---|
| 详情页真能打开 | 小红书（`/campus/position/<id>` 在路由表里）、B站 | 给岗位详情页 |
| SPA 空壳，真 id 与瞎编 id 返回字节相同 | 快手、北森 | **给公司校招主页，不给假入口** |
| 接口压根不给岗位级 URL | Moka | 同上看主页 |

**加一家公司不改代码**：北森填 `{subdomain, portalId, homeUrl}`，Moka 填 `{orgId, label, homeUrl}`。

三个源共用的清洗规则（都在 `sources/common.mjs`，纯函数可测）：

- 届别过滤：标题里写 `2026届` 的校招岗一律丢（当前在招的是明年那届）
- 陈旧过滤：最后更新超过 270 天丢；`0001-01-01` 这种占位符当「没有时间」处理
- 方向过滤：实习/校招里只要后端/基础架构/AI 相关，产品、销售、设计不进池

## AI 打分

不输出裸分数。输出三样东西：

```
投   方向对口，RPC + epoll 的经历直接对得上
为什么
  · JD 要求「熟悉 TCP/IP 与多路复用」——你写过 epoll LT/ET
  · 要求「有分布式项目」——示例项目：双节点压测吞吐量提升明显
差在哪
  · 岗位写「熟悉 Go」——简历里没有，但这是加分项不是硬门槛
```

模型配置只写在 `data/ai.json`，只在点「打分」时把这一条岗位的文本发到你配置的地址。
没有配置时，打分按钮会明确告诉你缺什么，不会静默失败。

状态机：

```
收件箱 → 想投 → 已沟通 → 已投 → 笔试/测评 → AI 面 → 一面 → 二面 → 三面 → HR 面 → Offer → 归档
                              ↘ 已挂 / 已放弃 ↗
```

非法迁移在**数据层**被拒绝（CLI 与网页走同一个校验），不靠按钮隐藏。

### 今天页与看板（v3.4.3）

- **今天页**：提供统一行动清单，集中展示逾期待办、当天安排、临近截止和到期复习，并将待跟进岗位、未来七天事项、本周沟通/投递/面试/Offer记录分区呈现。每项都可直接打开关联岗位、面试准备或日历。最近投递动态按活动时间排序，岗位建议只采用近期完整抓取、有职位描述且尚未记录的岗位，最多三条。
- **看板**：改为纵向阶段分组，支持按阶段筛选与快速定位；卡片突出下一步操作，推进或撤销后给出明确反馈，并回到变动的卡片。
- **投递删除与恢复**：Vue 看板可删除投递，并在「最近删除」入口恢复到删除前的阶段；删除期间冻结投递事件，误删可立即撤销。投递日期、备注与简历快照保留。
- **阶段撤销、更正与归档恢复**：误推进后回到事件轨迹推导的上一阶段；需要更早阶段时手动更正并重算面试轮次；归档卡片只显示「恢复到归档前阶段」，恢复不重复累计轮次。

阶段撤销、更正与归档恢复在旧版网页与 Vue 看板均可用，删除与恢复入口在 Vue 看板。这些操作都不改写投递日期、备注与简历快照，`stageVersion` 防止旧页面用过期状态覆盖新数据。桌面入口若发现端口上仍有旧后台，会提示先退出再重新打开。

## 日历与跟进

日历可以记录改简历、面试准备等待办，并可选关联到某条投递。投递详情可安排面试或笔试截止日期，日历显示投递、排期和关联待办；今天页会提醒临近事项，并可直接回到对应投递。无效日期和不存在的投递关联会被服务端拒绝。

## 简历工作台

打开「简历」先看「我的简历」，可保留 20 份在用简历。旧稿可归档，删除的草稿可从回收站恢复。模板支持空白起步和使用示例创建，示例稿须确认转为正式稿才能下载或绑定投递。岗位详情可创建并找回定向稿。要复用本地资料时，点「从我的求职档案填充」，可在网页填写档案并逐项确认。

左侧填写个人信息和各模块，可添加、删除或移动模块和条目。右侧预览 A4，并可调节字号、行距和页边距。编辑自动保存，出现写入冲突时保留当前输入并提示。新版简历的 HTML 预览和 PDF 使用同一个内容与排版模型。列表仍提供 Word、HTML 和 Markdown 导出。

已有简历使用原 ID。打开旧档案时，系统尝试把可识别的 Markdown 转为表单，原文可在编辑页展开核对。第一次保存表单后保留原文。PDF 导入需要文件有可读的文本层。

「岗位匹配」使用所选的已保存简历。配置模型后可对照 JD，勾选核对过的改写建议，再复制成一份独立的投递版本。只有能唯一定位原句的建议可以直接应用到副本。

岗位详情通过 `GET /api/leads/detail?key=...` 读取已记录的 JD，列表只提供 `hasJd`。在工作台选择「检查 PDF 文字」可通过 `format=check` 查看打印结果的文字层。HTTP 服务同时接受两份打印，满载时返回 429。

「选简历并记录投递」会把岗位、已投状态与文档快照作为一批事件追加。已有投递可以在详情补充快照，正文和排版随事件流备份。历史材料可以用投递 ID 和快照 ID 重新导出。已发送的文件如果后来在其他地方改过，台账仍以记录的快照为准。

网页主要接口包括 `/api/resume/mine`、`/api/resume/apply`、`/api/resume/workbench/paper`、`/api/resume/workbench/profile`、`/api/resume/import`、`/api/resume/export` 和 `/api/resume/fit`。

## 结构

```
core/model.mjs    状态机 + fold + 不变量        纯函数，零 IO
core/views.mjs    今天 / 漏斗 / 沉默            纯函数，零 IO
store/log.mjs     append-only JSONL             唯一落盘层
bin/jobdesk.mjs   唯一写入口（CLI）
server.mjs        本地 HTTP，只监听 127.0.0.1
sources/          11 个源的注册表与各源解析器
mcp/server.mjs    MCP stdio 服务，由 bin/jobdesk.mjs mcp 启动
web/              旧版只读视图，不写业务逻辑（仍在使用）
frontend/         Vue 3 + TS + Vite 迁移，构建产物 build/frontend
test/             node:test，零运行时依赖
```

前端是双轨：投递看板（`/board`）、漏斗（`/funnel`）与面试（`/interviews`）已迁入 Vue，由 `server.mjs` 一并服务 `/_vue/` 资源；
今天、日历、岗位池、简历、日报和设置已纳入同一 Vue 路由与导航外壳，但页面本身仍由 `web/` 渲染，在 `LegacyPageView` 内以 iframe 嵌入（`?embedded=1`，旧页隐藏自身侧栏与标题栏）。Vite 只用于开发与构建，
最终用户不跑 Vite，也不用 CDN。

简历相关模块：

```
core/resume-templates.mjs  12 个方向（内容骨架）+ 章节构造器 + 词边界
core/resume-samples.mjs    示例画像（缩略图用的确定性骨架内容）
core/resume-gallery.mjs    方向模板接口的组装（CLI 与旧接口兼容）
core/resume-layouts.mjs    旧版式渲染与 Markdown 解析
core/resume-document.mjs   表单模型、原文转换与 A4 排版
core/resume-store.mjs      本地档案、原文与版本保存
```

规则三条：

1. `web/` 不许有业务逻辑，不许写库。
2. `cli` 是唯一写入口，所有写操作都变成一条事件。
3. `core/` 不许 import 任何 IO —— 所以它能用纯函数穷举测试。

## 数据

`./data/events.jsonl`（`JOBDESK_DATA` 可改目录）。一行一个事件：

```json
{"at":"2026-12-03T13:00:00.000Z","type":"capture","appId":"a_x1","data":{"company":"示例甲","title":"后端开发实习生"}}
{"at":"2026-12-03T13:05:00.000Z","type":"transition","appId":"a_x1","from":"inbox","to":"applied"}
```

备份 = 复制这一个文件。

## 测试

```bash
npm test       # node --test "test/*.test.mjs"
npm run verify # 秘密扫描 + Vue 类型检查 + 全部自动测试 + MCP 12/12
```

**702 项**，分布在 67 个 `test/*.test.mjs` 文件中，覆盖：状态机完整性、非法迁移、
appliedAt 的产生条件与不可覆盖性、事件乱序、缺字段容错、悬空事件、沉默天数、漏斗口径；
简历侧另有 12 个方向的结构唯一性（章节顺序 / 结构签名 / terms 重合度）、
48 个「方向 × 版式」组合的缩略图渲染与确定性、三个模板库端点的状态码与**零写盘**、
网页层 12 张卡 + 搜索防抖 + 版式 chip + 套用 / 409 + 无 `attachShadow` 降级。

真实浏览器验收：

```bash
npm start                 # 另开一个终端
npm run audit:overflow    # 7 个宽度 × 8 个视图扫「撑破容器」
node build/probes/gen-gallery-page.mjs   # 生成 48 张对照页供人眼确认
```

## 路线

- [x] P0 事件溯源骨架：状态机 / fold / 不变量 / CLI / 只读网页
- [x] P1 岗位源：美团 + 北森 + Moka 多租户，统一 `Source` 接口，产物只进岗位池
- [x] P2 打分：JD + 画像 → 投/不投 + 理由 + 缺口（不输出裸分）
- [x] P3 简历工作台：结构化档案、12 方向 × 4 版式模板库、导入 / 编辑 / 导出与岗位定向简历
- [x] P4 MCP server：stdio JSON-RPC，8 个工具（`scan / jobs / match / score / resume / apply / today / add`），审计 12/12
- [x] P5 更多源：快手、小红书、B站、实习僧、智联、ncss、Greenhouse、Ashby 已并入 `sources/`；当前 11 源。
  早期计划中的字节、腾讯经实测不可用（详见 [docs/ARCHITECTURE-REVIEW.md](docs/ARCHITECTURE-REVIEW.md) 的历史复查），未纳入注册表。

## 环境备注（某台机器的历史问题，非通用要求）

> 下面记录的是某台 Windows 机器上发生过的完整性级别事件，不是项目运行或开发的通用前提。正常环境无需执行任何 `icacls` 命令。

`job-desk/` 根目录曾被标成 **Medium 完整性级别**，导致 Low IL 的进程（当时的 AI 会话）写入被 No-Write-Up 拒绝，只剩「读」和「新建不了」。

`v2/` 已经调到 Low，可正常写。如果其它子目录也要恢复可写，用同一条命令：

```powershell
icacls "F:\学习\06-求职\简历\求职工具\job-desk" /setintegritylevel '(OI)(CI)Low' /T
```
