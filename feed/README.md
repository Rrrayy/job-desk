# `feed/` —— 进程外抓取器（档 1.7：美团 + 实习僧 + Moka + 北森 + B站 + 快手 + 小红书）

把「公开招聘页上的新岗位」抓成一份 CSV，你在 app 里点一次导入就有。

```
feed/（Node，唯一会发请求的地方） ──写──> feed-out/jobs-YYYY-MM-DD.csv ──导入──> app（零网络）
```

**边界（不是「暂时这样」，是产品承诺）**

- 工作台页面本身**不发任何请求**，也不含能发请求的代码（`check:no-network` 扫 `app/src` + `extension`，allowlist 保持 0 条）。
- 抓取只发生在 `feed/` 里，只对源清单里声明的公开页做**幂等读取**，**不读 cookie、不带你的身份**。
- `feed/net.mjs` 是唯一网络出口，`feed/io.mjs` 是唯一 `node:` 内置模块出口 —— 这两条由 `app/scripts/check-feed-boundary.mjs` 守着（7 条规则，接在 `npm run verify` 里）。

---

## 快速开始

```bash
# 1) 先看会做什么，不写盘（推荐第一次这么跑）
node feed/cli.mjs --source meituan --dry-run

# 2) 真跑一次
node feed/cli.mjs --source meituan

# 3) 实习僧（脆源：6 h 一次，403 后 24 h 不重试）
node feed/cli.mjs --source shixiseng --dry-run
node feed/cli.mjs --source shixiseng

# 4) 校招情报源：Moka / 北森（多租户，链接给公司校招主页）
node feed/cli.mjs --source moka --dry-run
node feed/cli.mjs --source moka
node feed/cli.mjs --source beisen --dry-run
node feed/cli.mjs --source beisen

# 5) B站自建招聘源（校招 83 + 实习 293，真实岗位详情页链接，一轮 354 条）
node feed/cli.mjs --source=bilibili --dry-run
node feed/cli.mjs --source=bilibili

# 6) 快手自建招聘源（校招 465 + 实习 228，链接给 SPA 主页，一轮 690 条）
node feed/cli.mjs --source=kuaishou --dry-run
node feed/cli.mjs --source=kuaishou

# 7) 小红书自建招聘源（campus 池 533 条全覆盖 intern 池，真实详情页链接）
node feed/cli.mjs --source=xiaohongshu --dry-run
node feed/cli.mjs --source=xiaohongshu

# 8) 去 app 里导入 feed-out/jobs-<今天>.csv
```

**Windows 上本机 CA 不受信任时** Node 会报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。这是本机证书配置问题，不是代码问题：

```bash
NODE_OPTIONS=--use-system-ca node feed/cli.mjs --source meituan      # Git Bash
$env:NODE_OPTIONS='--use-system-ca'; node feed/cli.mjs --source meituan   # PowerShell
```

**绝不要**用 `NODE_TLS_REJECT_UNAUTHORIZED=0` 或 `rejectUnauthorized:false` 绕过 —— 那等于把「只读公开页」降级成「谁都能中间人」。

### 参数

| 参数 | 语义 |
| --- | --- |
| （无） | 跑一轮「到期」的源。到期 = 从未成功，或距上次成功 ≥ 该源的 `intervalHours` |
| `--source=<id>` | 只跑这一个源，**忽略到期判断**（人工触发就该跑） |
| `--force` | 忽略到期判断，跑所有源 |
| `--dry-run` | 不写 CSV / seen / health / STATUS / heartbeat，只打印条数与前 3 行预览 |
| `--out=<dir>` | 产物根目录，默认 `<repo>/feed-out` |
| `--verbose` | 打印每个请求的 URL / 状态码 / 耗时，以及 `denied` / `allowMiss` / `dropped` 的拆解 |

### 退出码

| 码 | 含义 |
| --- | --- |
| `0` | 被点到名的源都 ok（含「因未到期而跳过」） |
| `1` | 至少一个源失败；**已成功源的结果已经落盘**（每个源独立 try/catch，抓完立刻写） |
| `2` | 用法错误（未知参数 / 未知 `--source` / `--out` 不可写），什么都不写 |

> **一次只跑一个进程。** host 间隔（≥5 s）是进程内计数，两个进程并行跑会各算各的，等于把限流约束绕过去了。

---

## 产物（`feed-out/`，已被 .gitignore 忽略）

| 文件 | 读者 | 说明 |
| --- | --- | --- |
| `jobs-YYYY-MM-DD.csv` | 你 + app | 7 列，只输出**本次新增**的行；同一天多次跑是**追加**，不重写 |
| `state/seen.json` | 下一次运行的自己 | `jobKey → firstSeenDate`，幂等基线。**不要手改** |
| `health.json` | 机器 | 每个源的状态与 `lastResult` 计数 |
| `STATUS.md` | 你 | 出问题第一眼看这个（含「上次成功几小时前」） |
| `heartbeat.json` | 下次运行的 CLI | 距上次成功 > 36 h 会打 `⚠` |

CSV 表头固定为 `公司,岗位,城市,薪资,链接,来源,投递日期`，7 列全部命中 `app/src/lib/csvImport.ts` 的别名表（`npm run check:feed-contract` 就是钉这个的）。

### 两条必须知道的口径

1. **`投递日期` 是「发现日」，不是「我已投递日」**。它是该职位在本地**第一次被看到**的日期，存在 `seen.json` 里，此后永不覆盖。所以同一份源数据隔天再导一次，app 里**不会**新增行。如果哪天它开始每天多几行，那不是「数据问题」，是 bug。
2. **所有美团岗位的 `公司` 都是常量 `美团`**。这个接口没有公司字段，而「岗位发布在美团官网上」本身就是事实。副作用：你在公司档案里会看到「美团 N 条投递」——本来就是同一家。
3. **Moka / 北森是情报源，`链接` 给的是公司校招主页，不是岗位详情页**（用户 2026-12-01 裁决）。两家接口都不给岗位级 URL：Moka 需要 `siteId`（无公开接口），北森 `/campus/position/<id>` 是真 ID 与瞎编 ID 返回字节相同的 SPA 空壳。**宁给主页，不给假入口**；点进主页后自己找岗位投递。`公司` 列写 `tenants.json` 里的 `label`，不是平台名。
4. **B站链接是真实岗位详情页**（`https://jobs.bilibili.com/campus/positions/<id>`，实测 200 且页面含岗位名），不是主页降级。它的 `workTypeList` 是数字枚举：`"3"` = 校招（83 条）、`"0"` = 实习（293 条），**两种都要跑**才拿满 376 条。
5. **快手链接给 SPA 主页**（`https://campus.kuaishou.cn/#/campus/jobs`）：hash 路由详情页候选（`#/campus/jobs?positionId=<真id>` / `#/position/<真id>`）与瞎编 ID 返回 32924 字节完全相同——SPA 假绿，宁给主页不给假入口。校招/实习共用同一 POST 接口，靠 `positionNatureCode`（fulltime/intern）区分，两种都保留；无薪资字段。
6. **小红书链接是真实岗位详情页**（`https://job.xiaohongshu.com/<campus|intern>/position/<id>`，history 路由，实测 200）。`recruitType` 是**通道枚举**不是岗位属性：campus 池（533）**完整覆盖** intern 池（291），两通道都抓、按 `positionId` 去重后 union 仍是 533。`publishTime` 是纯日期（`2026-12-02`），原样透传；无薪资字段。

---

## 排错

先看 `feed-out/STATUS.md`，再看这一节。

| 症状 | 含义 | 处置 |
| --- | --- | --- |
| `STATE_CORRUPT` | `seen.json` 读坏了，已改名 `seen.json.corrupt-<ts>` 保留证据 | 不用管，本轮已按空基线继续；最坏结果是重复输出一批行，app 去重会吃掉（`added=0`） |
| `BLOCKED`（401/403/429/503 或命中 WAF 特征） | 被限流/封了 | 该源 24 h 内不再重试（自动）。**不要提高频率**、不要换 UA 硬撞 |
| `BLOCKED` 403 · **实习僧专属** | 实测「同一 URL 约 6 次后 403」，而且不是转瞬即解 —— 它按 IP 记一段时间 | 该源 24 h 不重试（自动）。`intervalHours = 6`（4 次/天）就是按这条定的，**别调成 4 h**（4 h = 6 次/天，正好贴在悬崖上）。不要换 UA / 换出口硬撞，撞一次多封一天 |
| `GLYPH_DECAY`（`glyphMisses / cards > 0.2`） | 实习僧的字形表跟不上了：页面换了那份 wOFF，PUA 码位重排 | 跑 `node feed/tools/refresh-glyphs.mjs --dry-run` 看 diff（新增/移除/变更）→ 人工确认 → 去掉 `--dry-run` 写盘 → 提交新 JSON。**绝不许把 0.2 阈值调高** —— 那等于把体温计砸了。表外码位是**逐行**降级（输出 `\uFFFD` 并计入 `glyphMisses`），单行不会整批丢 |
| `TIMEOUT` / `NETWORK` | 网络或证书问题 | 先看上面的 `NODE_OPTIONS=--use-system-ca`；只对这两类重试 1 次 |
| `SELECTOR_DECAY cards=0` | 整页没抓到（字段名/结构变了） | 整批丢弃，不产出半截数据。去看接口响应，改 `parseList` |
| `FIELD_DECAY completeness=0.xx` | 必填字段（公司/岗位/链接）完整率 < 0.8 | 同样整批丢弃。先确认不是解析写错了字段名 |
| `JOBTYPE_DRIFT` | **声明了 `expectIntern: true`** 的关键词批次里出现 `jobType ≠ 2`（实测 `后端实习` 20/20 都是 2） | 这才是真信号：接口语义或搜索行为变了。`expectIntern: false` 的批次（如 `后端`，17/20 是社招）设计上就混，静默过滤，`--verbose` 才打统计 |
| `FILTER_SUSPECT`（`kept=0` 且 `jobType2 ≥ 5`） | 有实习岗进来，但一条都没留下 | 白名单或搜索词可能写错了，也可能这批真的都不对。**`filtered` 大不算问题**（白名单本来就故意狠）；`kept ≥ 1` 一律不报 |
| `COUNTER_MISMATCH` | `cards ≠ jobType2+filteredSocial` 或 `jobType2 ≠ kept+filtered+dropped` | 计数漏了一行，属于 bug，不是数据问题 |

**`missingSalary` 恒等于 `cards` 是预期**：美团接口没有薪资字段，`toRecord` 在过滤前逐行累加，所以分母是卡片数。哪天它小于 `cards`，才说明美团开始返回薪资了。

### 字形表怎么重生成（手工，不进 verify）

```bash
node feed/tools/refresh-glyphs.mjs --font='<页面里 @font-face 的 url>' --dry-run   # 只看 diff，不写盘
node feed/tools/refresh-glyphs.mjs --font='<同上>'                                 # 确认后写盘
node feed/tools/refresh-glyphs.mjs                                                # 不知道 url 时走列表页（多 1 次请求）
```

- 加 `--font=` 是常态：查列表页拿字体 URL 会**多消耗一次列表页请求**，而实习僧的预算是这个源最硬的上限。
- 工具**失败必定 `exit 1` 且不覆盖现有 JSON**（现有 98 条是资产）；条数不在 `[90, 400]`、无名比例 > 5%、值不是单字符、`post` 表不是 2.0，一律拒绝写盘。
- 字体内容稳定：两个不同 `rand` 拉到的都是同一个 10,396 B 文件，98 条映射零差异。所以「今天解析出 97 条」不是字体在变，是解析或页面变了。

---

## 加一个源（例如学校就业网）

1. 写 `feed/sources/<id>.mjs`，导出：`id`、`label`、`channel`、`intervalHours`、`expect {minRows, minCompleteness}`、`endpoints`（GET 用 `urlPrefix`）、`readOnlyEndpoints`（非 GET 必须 `readOnly: true` + `reason` ≥10 字）、`filters`、`fetchJobs(ctx)`、`parseList(...)`。
2. 在 `sources/index.mjs` 的 `SOURCES` 里加一项。
3. 跑 `cd app && npm run check:feed-boundary`（R7 会动态 import 你的模块并校验导出完整性）。
4. 单测用 `feed/sources/__fixtures__/` 里的**最小片段**（2 条），不要签入整页。

**每个源必须在 `intervalHours` 旁边写清「为什么是这个数」**。写不出理由的源不许进清单 —— 源是易失效资产，不是一次性工程量。

---

## 定时（档 1 不自动安装）

计划任务是**护栏**：每 2 h 唤起一次，每个源按自己的 `intervalHours` 判断到期，所以美团最多 12 次/天。关机时不跑不是缺陷。

```
schtasks /create /tn "job-desk-feed" /tr "node \"<repo>\feed\cli.mjs\" --once" /sc hourly /mo 2 /f
```

第二道确认：`schtasks /query /v /tn "job-desk-feed" | findstr "Last Result"`。

---

## 本轮范围

**已实现**：`io` / `net` / `state` / `normalize` / `emit` / `cli` + `sources/meituan.mjs`（JSON 接口）
+ `sources/shixiseng.mjs`（HTML + PUA 字形解码）+ `sources/shixiseng-glyphs.json`（98 条）+ `tools/refresh-glyphs.mjs`
+ `sources/moka.mjs` / `sources/beisen.mjs` / `sources/tenants.json`（招聘 SaaS 多租户情报源，档 1.5）
+ `sources/bilibili.mjs`（B站自建招聘源，档 1.6）+ 两道门禁。

**快手源（档 1.7，2026-12-02 实测）**：单接口 `POST campus.kuaishou.cn/.../positions/simple`（body `{"pageNum":1,"pageSize":100}`）翻页拿全 **693 条**，剔除 3 条陈旧岗后 **690 条/轮**（校招 465 / 实习 228，靠 `positionNatureCode` 区分，同一接口两通道都保留）。链接按铁律给 SPA 主页——hash 详情候选真假 ID 返回字节完全相同，是假绿。城市取 `workLocationDicts`（`{name,code}` 数组，`/` 连接）；时间取 `updateTime`（epoch ms）/`releaseTime`（字符串）/`ifRecruitWebsiteHot` 三者**最近**的判 270 天陈旧，避免老首发+新更新被误杀；`postedAt` 用 updateTime → UTC ISO 带 Z。

**小红书源（档 1.7，2026-12-02 实测）**：`POST job.xiaohongshu.com/websiterecruit/position/pageQueryPosition`（body `{"pageNum":1,"pageSize":100,"recruitType":"campus"}`），campus 池 **533 条** 6 页拿完、intern 池 291 条 3 页（pageSize=100 完整生效），实测 intern 池是 campus 池的**子集**，去重后 **533 条/轮**（kept=524，titleDeny 滤 9）。headers 零特殊（全在 net.mjs 原有白名单）。`recruitType` 是通道枚举（campus/intern/social/top_intern，top_intern 接口不认）；校招池混实习岗（详情里 `recruitType:"intern_recruit"`），站点自己的组织方式。链接是真实 history 路由详情页（路由表有 `position/:id`，与北森假绿不同）。静态分析教训：主包只有反爬接口（`/api/p/pj` = getHoneypot），岗位 API 全在懒加载 chunk 里——从 runtime-main 的 webpack chunk map 挖出 51 个 chunk 后 grep `websiterecruit` 才命中。

**B站源（档 1.6，2026-12-01 实测）**：一轮 5 次请求拿全 **376 条**（校招 83 + 实习 293，`pageSize=100` 被完整接受），剔除 22 条 `STALE_AGE`（`pushTime` 超 270 天）后 **354 条**。**无浏览器也能跑**——命门是自造 `lunar-id` 请求头（`lunar-<时间戳>-<随机数>`），csrf 接口还要 `x-appkey: ops.ehr-api.auth`；这 5 个无身份头已加进 `net.mjs` 白名单并写明理由。直连报错里的 `ajSessionId不能为空` 是误导线索，别沿着 session 找。链接是真实岗位详情页（详情 URL 见口径第 4 条）。`公司` 列为常量 `哔哩哔哩`，`salary` 留空（接口无薪资字段，`missingSalary` 计数是预期）。

**租户清单（2026-12-01 实测）**：`tenants.json` 现有 **9 家 Moka**（星环科技 / 科华集团 / 移远通信 / 途游游戏 / 作业帮 / 途虎养车 / 思谋科技 / 未岚大陆 / 邦盛科技）+ **2 家北森**（北森自招 / 亚飞电子）。Moka 一轮 **438 条**（剔除 14 条陈旧岗），北森 44 条。加一家公司只改 `tenants.json` 一行——这是校招广度唯一可持续的扩容杠杆（BOSS/猎聘/51job 因 robots 明禁不接，逐家官网才是唯一路径）。租户 ID 靠高校就业网公告 grep，自动发现未实测。

**档 1.5 的新事实**：Moka 只有 `social` / `campus` 两种 mode（没有实习通道），北森 `Category=["2"]` 才是校招；
两家都不给岗位级 URL，所以链接降级为公司主页。校招池不清理陈旧岗，两个源都在 `toRecord` 之前用
`isStale` 剔除：标题届别 `N < 当前届`（`20\d{2}届` / `【\d{2}届】` / 裸 `27届`）⇒ `STALE_COHORT`；
读不出届别则 `updatedAt` / `ChangeDate` 超 270 天 ⇒ `STALE_AGE`。`intervalHours = 1`（R7 门禁要求 ≥1）。
加一家公司只改 `tenants.json`，解析器不动；只读端点声明由 `TENANTS.map` 自动生成，白名单随之更新。

**为什么先做美团**：美团是纯 JSON（无 HTML 解析、无字体、无限流悬崖），它是这套骨架的对照组 ——
骨头（并发/间隔/白名单、seen 幂等、CSV 追加、退出码）错在它身上会立刻暴露；先做实习僧的话，
「今天 0 行」有三种可疑原因（限流 → 解析 → 字形），排错成本翻三倍。

### 实习僧的三条守卫（缺一条这个源就该被移除）

1. **字形查不到就 `\uFFFD`，绝不留原码位冒充原文**。留原码位的话界面上一串豆腐块，而 `glyphMisses` 是 0，护栏不会响 —— 那是「静默错误」，比整批丢弃坏得多。
2. **绝不拼 URL**。页面没给绝对链接就空着，由 `normalize` 判 `MISSING_URL` 丢该行。`/intern/inn_xxx` 拼得出来，但拼出来的链接点进去未必是同一条职位。
3. **字段只 `trim()`**，不改写：不做全角半角归一、不补公司后缀、不猜城市。抓取器的工作是搬运，不是编辑。

实习僧那个源的**退出条件**（写死，不是「以后再看」）：连续 2 周 `GLYPH_DECAY` > 3 次，或字形表重生成连续 2 次失败 ⇒
直接从 `SOURCES` 移除并在本文记一行日期与原因，**不继续修**。宁要 3 个能长跑的源，不要 4 个里有一个天天坏的源。

---

## 测试

```bash
cd app
npm run test:feed            # feed/ 的 126 条纯函数测试（node --test）
npm run check:feed-boundary  # R1–R6 静态扫描 + R7 动态 import（35 个文件）
npm run check:feed-contract  # 表头 ↔ csvImport 别名表（4 条）
npm test                     # 上面两条 vitest 门禁也在里面（scripts/**/*.test.mjs）
```

`feed/` 的测试**一条真请求都不发**：发真请求的测试等于把「本机能不能连外网」变成测试通过的前提，
那种测试在公司网络里全是红的，红了之后大家就会开始忽略它。
