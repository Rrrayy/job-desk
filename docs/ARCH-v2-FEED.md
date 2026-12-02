# ARCH-v2-FEED：招聘信息流的可行性方案

> 定标：**单人自用**。使用者是大三学生（2028 届），自用这个工具准备 2027 年 1 月后端/AI Agent 日常实习。
> 不给 300 个用户做爬虫。合法性、稳定性、维护成本的验收线是「一个人一个月花 0 小时维护还能跑」，
> 不是「商业产品的 SLA」。凡按商业标准才成立的方案，在 §2 里标出代价。
> 事实与推断分开：带「实测」/「复验」的句子是终端里跑出来的结果；带「我认为」的是判断，没有外部证据。

---

## 1. 数据源分层表

探测方式：`curl`（UA = Chrome 124 桌面版），2026-11-30 执行，单请求、无并发、无重试。
「服务端可直取」= 不带 Cookie 的 GET 能拿到含职位信息的 HTML；「接口」= 能拿到 JSON。
**凡标「未验证」= 我试过但没拿到可用结果，不许当结论用。**

| 来源 | 接口 / RSS | 服务端可直取 | 必须浏览器 | 登录/风控 | robots.txt 实测 | 协议态度 | 难度 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 美团 `zhaopin.meituan.com` | **有·实测**：`POST /api/official/job/getJobList`，body `{"page":{"pageNo":1,"pageSize":10},"keywords":"后端"}` → 200，20 条，键 `list/page/traceId`，**总数在 `data.page.totalCount/totalPage`**；字段含 `jobUnionId/name/jobDuty/jobRequirement/cityList/jobType/refreshTime/expiredTime`。**复验**：20 条里 15 条 `refreshTime` 在 7 天内（最新=当天），5 条全在 `2026-08-17`；`expiredTime` **20/20 为空**。**两处已更正**（初版写错、实测推翻）：① 初版记「无 total」——错，`data.page.totalCount` 在（`keywords:"校招"` 时为 27）；② 初版 body 是 `{"pageNo":…,"keyword":…}`——**单数 `keyword` 与顶层 `pageNo/pageSize` 会被服务端静默忽略**，返回全站最新 20 条而非关键词结果；正确形状见左，判定过程见 `IMPL-feed-v1.md` §0 第 2 行。 | 否（SPA 302） | 是（SPA；接口可不带 Cookie 直调） | 无登录 | 302，未拿到规则 | 未见公开 API 条款 | 低 |
| 字节 `jobs.bytedance.com` | 未验证：`POST /api/v1/search/job/posts` → **405**；`GET` 同路径返回猎头平台 HTML | 否（`/campus` HTML 924 KB，但 `href="/campus/position/数字"` 命中 **0**） | 是 | 无 | Allow `/campus` `/society`，Disallow `/referral` | 校招页显式 Allow | 高 |
| 腾讯 `join.qq.com` | 未验证：首页 1.9 KB 壳、`post.html` 1.9 KB 壳；JS 无 Referer **403**，带 Referer 200 但 5.6 KB 内无 `api` | 否 | 是 | 无 | 301，未拿到规则 | 未验证 | 高 |
| 京东 `campus.jd.com` | 部分·实测：`umi.js` 暴露 `/api/wx/position/page` 等 15 条；`GET` 405 / `POST` 400（参数未摸清） | 否 | 是 | 无 | 404（无 robots.txt） | 未验证 | 中高 |
| 阿里 `talent.alibaba.com` / 华为 `career.huawei.com` / 网易 `hr.163.com` | 三条都未验证：阿里 7.9 KB 壳、华为 301 → `/cn`、网易 6 KB 壳，均未找到 JSON 端点 | 否 | 是 | 无 | 阿里 404；华为/网易返回 HTML（三者都无 robots.txt） | 未验证 | 高 |
| 拼多多 `careers.pinduoduo.com` | 否·实测：`robots.txt` → **403 `{"error_code":40003}`** | 否 | 是 | WAF | **403 拒绝** | 拒绝 | 不可取 |
| 小米 `hr.xiaomi.com` | 路径在（`api.js` 暴露 `/cli/api/hrportal/domestic/*`），实测 **302 → `cas.mioffice.cn` 登录** | 否 | 是 | **需登录（CAS）** | 返回页面 | 未验证 | 不可取 |
| 比亚迪 `job.byd.com` | 未验证：927 B 跳转壳 → `/portal/pc` | 否 | 是 | 无 | 未取（页面 `noindex`） | 未验证 | 中高 |
| 实习僧 `shixiseng.com` | **有一条路·实测**：`GET /interns?keyword=后端&city=全国` → 200，591 KB，SSR 出 **44 个 `.intern-wrap`**，详情 `/intern/inn_<12位>`；**同一 URL 约 6 次请求后转 403**（带不带 Origin 都 403），恢复窗口未验证 | **是（静态 HTML）** | 否 | 无登录，低阈值限流 | 200 空文件（无 Disallow） | 未见禁止列表页 | **低**（须严格限速） |
| 牛客 `nowcoder.com` | 未验证：`gw-c.nowcoder.com/api/sparta/job/list` → 404 | 否 | 是 | 无 | Disallow `/search` `/nccommon` | 未验证 | 中 |
| 应届生 `yingjiesheng.com` | 未验证：首页 185 KB 静态，`/intern/` 404，真实列表路径没找到 | 部分 | 否 | 无 | 允许（禁 `/cache/` 等） | 未验证 | 中 |
| 招聘 SaaS（Moka `api.mokahr.com` / 北森 `*.zhiye.com`） | **有·实测**（2026-11-30，配方见 §1.1）：Moka `GET /api-platform/v1/jobs/{orgId}?mode=campus`；北森 `POST /api/Jobad/GetJobAdPageList`。**初版两个路径都是错的**（`POST /api/outer/campus/jobs` → `{"code":-1}`、`/campus_apply/baidu/28236` → 404 空体），已被实测推翻 | 否（页面是 SPA 壳：北森页 16,295 B / 0 个岗位名） | **否**（接口可直调，无需浏览器） | 无登录（Moka 不带任何鉴权头即 200） | 未取 | 未验证 | **低**（**一个解析器 + 每公司 1~3 个参数**，边界见 §1.1） |
| 拉勾 `lagou.com` | 否·实测：返回阿里云 WAF 挑战页（`aliyun_waf_aa`） | 否 | 是 | **WAF** | 返回 WAF 页 | 未验证 | 不可取 |
| BOSS `zhipin.com` | 否·实测：`robots.txt` **Disallow `/*?query=*` `/*?city=*` `/job_detail/l*.html`** | 否 | 是 | 强风控 | 搜索参数显式禁 | 明确限制 | 不可取 |
| 猎聘 `liepin.com` | 否·实测：`robots.txt` **Disallow `/*?*`** + `/api/com.liepin.campus*` | 否 | 是 | 强风控 | **带参数 URL 全禁** | 明确禁止 | 不可取 |
| 前程无忧 `51job.com` / 智联 `zhaopin.com` | 51job 否·实测（302 → `/in/missing.php`）；智联未验证（robots 禁 `/user/*` `/source/*` `/*.js*`） | 否 | 是 | 未取 | 未取 / 部分禁止 | 未验证 | 不可取 / 高 |
| 国聘 `iguopin.com` | 未验证：1.5 KB 壳；`POST /api/job/list` → 405 | 否 | 是 | 无 | **`Disallow:` 空 = 全允许** | 未验证 | 中 |
| 国家大学生就业平台 `ncss.cn` | 未验证：`/student/jobs/index.html` 200 / 103 KB，职位需 JS | 否 | 是 | 无 | 返回页面 | 未验证 | 中高 |
| 清华就业网 `career.tsinghua.edu.cn` | 未验证：首页 200 / 38 KB；匿名系统 `xsglxt/f/jyxt/anony/xxfb` 212 KB 但职位行需 JS | 否 | 是 | 校内系统 | 404 | 未验证 | 高 |
| 上交就业网 `job.sjtu.edu.cn` | 未验证：本机 `curl` 失败（`CONNECT tunnel failed, 502`） | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |

**硬结论**：24 个站里只有 **2 个**能出结构化职位——美团公开 JSON、实习僧静态 HTML；京东接口路径已找到但参数未通；其余需浏览器渲染或逆向。
**另有 2 个招聘 SaaS 平台（Moka / 北森）提供匿名 JSON 接口，一家平台覆盖多家公司，见 §1.1。**
这里**不写「共 4 个源能用」**：Moka/北森 是**平台**不是公司，一家公司 = 一行配置（Moka 填 `orgId`；北森填子域 + `PortalId` + `DisplayFields`），能接多少家取决于你手上有多少个租户 ID。
所以方案不能设计成「把 20 个源都接上」，必须设计成「**加一个源 ≤ 30 行的插拔成本**」，且「加一家公司 ≈ 加一行参数」。

### 华为校招接口（已摸通、当前空集，待重启）

2026-11-30 实测：接口免登录、200 JSON，但 `totalRows=0` —— **现在没有数据，因此不建源**（建了就是永远空跑、天天被判 `FIELD_DECAY`）。

```
GET https://career.huawei.com/reccampportal/services/portal/portalpub/getJob/newHr/page/{pageSize}/{curPage}
    ?jobTypes=2&jobType=0&language=zh_CN&orderBy=ISS_STARTDATE_DESC_AND_IS_HOT_JOB&reqTime=<毫秒>
Referer: https://career.huawei.com/reccampportal/portal5/campus-recruitment.html?jobTypes=2
→ 200 application/json;charset=UTF-8  155 B  0.354 s
{"pageVO":{"totalRows":0,"curPage":1,"pageSize":20,"resultMode":0,"orderBy":null,"filterStr":null,"startIndex":1,"endIndex":20,"totalPages":0},"result":[]}
```

- **两处 URL 坑**：① contextPath 是 `/reccampportal` 不是页面目录——`/reccampportal/portal5/services/…` → 404、`/reccampportal/services/…` → 200（4 次请求里 1 次花在这）；② 分页只在 query 生效——路径段写 `/{10}/{1}` 响应仍回 `pageSize:20`，所以必须同时给 query 的 `curPage`/`pageSize`。
- **必带 `Referer`**（上面那条）；`X-Requested-With: XMLHttpRequest` 当时带了，但**没单独验证是否必需**。
- 枚举（**源码实证** = 从 `HwPortalReccamp.js` / 页面内联脚本读到；**推断** = 只有间接证据）：

| 字段 | 值 | 含义 | 证据 |
| --- | --- | --- | --- |
| `jobType` | `0` / `1` | 校招 / 社招（社招另域 `/socRecruitment/services/portal3/portalnew/getJobList/page/…`） | 源码实证：`seachParam.jobType='0' //招聘类型 0：校招`；`findJobListSoc` 里 `jobType="1"` |
| `jobType` | `2` | 实习 | **推断**：`if (formData.jobType=="2") formData.jobTypes=null`，未验证 |
| `jobTypes` | `2` / `-3` / `7` | 本硕 / 中方博士 / 非中文环境默认（海外） | 源码实证：页面内联注释 + `getCurlanguage()=='zh_CN'?2:7` |

- **字段名**：`result[]` 内 `jobId`、`jobName`、`jobArea`、`jobAddress`、`jobFamily`、`halfStart`；**详情/投递链接未验证**（投递串需要登录态 `edocId`，所以只能给招聘主页当入口）。
- **限流结论**：累计 8 次请求全部 200/404，无 403/429、无 `Retry-After`、无 WAF 指纹（与拉勾/应届生的 `aliyun_waf_*` 不同）⇒ **宽松，不需要 `fragile`**。
- **重启条件**：2027 年 8 月起（或任一天 `totalRows > 0`）按上方配方复验一次；若仍 0 条，先去 `jobTypes` 只留 `jobType=0`，再试 `jobType=1` 验证社招域是否通。

### 1.1 招聘 SaaS 平台（校招通道，已实测）

2026-11-30 实测：Moka、北森都是**招聘 SaaS 平台**（一家平台托管 N 家公司的招聘官网），职位列表走**免登录 JSON 接口**。
**它们是「平台」不是「公司」**——接一家公司 = 往配置里加一行参数，不是写一个新源。

```
# Moka：orgId 是租户别名（实测 transwarp / kehua）
GET https://api.mokahr.com/api-platform/v1/jobs/{orgId}?mode=campus&limit=5&offset=0
→ 200 application/json  13,237 B
  Access-Control-Allow-Origin: *   RateLimit-Limit: 100   RateLimit-Reset: 60
  {"jobs":[…],"total":34,"code":0,"msg":"success"}

# 北森：{子域} 是租户，PortalId 从该租户页面 HTML 里抓（`grep -o 'PortalId":"[^"]*'`）
POST https://{子域}.zhiye.com/api/Jobad/GetJobAdPageList
  {"PageIndex":0,"PageSize":10,"Category":["2"],"PortalId":"3721f8ce-…"}
→ 200 application/json  31,323 B
  X-RateLimit-Limit-beisen.zhiye.com-second: 300 / 同 IP -second: 50 / -minute: 10000
  {"Code":200,"Message":"operation success","Count":33,"Data":[…]}
```

- **通道只有「校招 + 社招」，没有实习**（主理人复验，2026-11-30）：`…?mode=intern` → `403 {"message":"招聘模式 应该是其中一个 social, campus","code":3}`；`mode=internship` → 同样 403；`mode=social&limit=50` → `total=32`，标题含「实习」**0 条**。
  所以接这两个平台**不等于**可以不要实习僧——它们解决**校招的广度**，不解决**实习的广度**；实习仍是实习僧（跨公司）+ 美团（一家）。北森 `Category` 我只实测了 `"2"`（校招），实习通道**未验证**。
- **每租户要变什么**：Moka **1 个**（`orgId`）；北森 **3 个**（子域、`PortalId`、`DisplayFields`）。
- **字段名**：Moka `title`/`id`/`mjCode`/`hireMode`（`2`=校招）/`zhineng.name`（实测值「应届生招聘」）/`minSalary`/`maxSalary`（单位 K）/`department.name`/`openedAt`/`updatedAt`/`locations[]`/`description`（完整 JD）；北森 `JobAdName`/`JobAdId`/`JobId`/`Duty`/`Require`/`Status`/`ChangeDate`。**两家租户返回的键完全相同（77 个）⇒ 一份解析器通吃**。
- **两个坑（都实测复现）**：① 北森**不传 `DisplayFields` 也能 200、`Count` 正常、行数不少，但 `LocNames`/`Degree`/`Station`/`DetailAddress`/`CashText` 全空**（`LocNames` 空 10/10，两家租户一样）——要地点/学历就必须照抄站点自己发的那份 `DisplayFields`；② 北森 `PostDate`/`EndTime` 恒为 `0001-01-01` ⇒ **发布日期拿不到**，发现日只能等于 `firstSeenAt`（与 §5.1 同一条约束）。
- **限流**：两家都没碰到 403/429、无 `Retry-After`、无 WAF 指纹 ⇒ **不标 `fragile`**；余量算法见 §3。
- **边界（不照这句读就会误判覆盖范围）**：**一个平台覆盖 N 家公司 ≠ 一个源自动发现全市场**。真正的成本变化是「摸接口 + 写解析器」→「填一个 `orgId`」，覆盖范围取决于**你手上有多少个租户 ID**；租户发现目前靠人肉（见「未验证清单」第 13 条）。
- **陈旧岗**：两家校招池都不清理过期岗位（实测 Moka 尾页 4 条是 2024-08 的实习岗、`status` 仍 `open`；北森 10 行里 1 条是 2026 届）⇒ 过滤规则见 §6 第一条，**档 1.5 必须实现**。

**档 1.5 已落地（2026-12-01）**：`sources/moka.mjs` + `sources/beisen.mjs` + `sources/tenants.json` 已注册进 `SOURCES`。
实测一轮：Moka 9 租户（星环科技/科华集团/移远通信/途游游戏/作业帮/途虎养车/思谋科技/未岚大陆/邦盛科技）原始 452 条、剔除 14 条陈旧岗后 **438 条**；北森 2 租户 33+15=48 条、剔除 4 条后 44 条。
**扩容杠杆**：校招广度只能逐家接（BOSS/猎聘/51job robots 明禁），一家 Moka 公司 = `tenants.json` 一行 `orgId`，解析器不动；本轮 7 家新租户全部来自高校就业网 2027 届公告 grep，接口逐个实测 200 才写入。租户发现仍靠人肉，自动发现未实测。
「档 1.5 必须实现」的陈旧岗过滤已实现（`isStale`：`STALE_COHORT` / `STALE_AGE`，占位日期 0001-01-01 当无信号处理）。
届别实测有三种写法：`2026届` / `【26届】` / 裸 `26届`，三种都判 stale；`2027届` 与裸 `27届` 不误杀。
**链接按用户裁决降级为公司校招主页**（两家接口无岗位级 URL，北森详情页是 SPA 假绿），不猜 `#/job/<uuid>` / `/campus/position/<id>`。
`intervalHours = 1`（R7 门禁要求 ≥1，校招池按天变化，1 h 足够）。租户发现仍靠人肉，未变。

**档 1.6 已落地（2026-12-01）**：`sources/bilibili.mjs` 已注册进 `SOURCES`，自建招聘系统（非 Moka/北森 SaaS）。
- **拿全而非抽样**：csrf → 分页 POST，`pageSize=100` 实测被完整接受，校招 `workTypeList:["3"]` total=83（1 页）、实习 `["0"]` total=293（3 页），共 5 次请求拿全 376 条；剔除 22 条 `STALE_AGE`（`pushTime` 超 270 天）后 **354 条**（卡数与 kept 差 1 是 titleDeny）。
- **风控命门是 `lunar-id` 请求头**（`lunar-<时间戳ms>-<随机13位数>`，自造即可，全程复用），不是报错里的 `ajSessionId`——那是误导线索。csrf（`GET /api/auth/v1/csrf/token`）另需 `x-appkey: ops.ehr-api.auth` + `x-usertype: 2`；列表 POST（`POST /api/campus/position/positionList`）另需 `x-csrf: <token>` + `x-channel: campus`。5 个无身份头已加入 `net.mjs` 白名单（仍走同一 allowFetch + 串行队列）。**纯 Node 可跑，无需浏览器**。
- **字段**：`campusProjectId` / `hotRecruit` / `id` / `positionDescription` / `positionName` / `positionTypeName` / `postCodeName` / `pushTime` / `recruitType` / `workLocation`。`id` → 真实详情页 `https://jobs.bilibili.com/campus/positions/<id>`（实测 200、页面含岗位名），比 Moka/北森的「主页降级」强一档；`pushTime` 为本地时间无 Z，转 ISO 不加 Z；`salary` 留空（接口无字段）。
- **其余大厂实测**：快手 `campus.kuaishou.cn`、小红书 `job.xiaohongshu.com` 均自建 SPA；得物 `poizon.jobs.feishu.cn` 是飞书 ATS，SSR 311 KB 无岗位数据，猜路径全 404。**逐家逆向是唯一路径**，Moka/北森租户路线只覆盖用了这两家 SaaS 的公司。
- 14 条测试全吃 fixture/纯函数、零真请求；`feed/` 测试总数 95。

**档 1.7 已落地（2026-12-02）**：`sources/kuaishou.mjs` + `sources/xiaohongshu.mjs` 注册进 `SOURCES`（第 6、7 个源），大厂自建源从 1 家扩到 3 家。

**快手（commit 9dd99d4）**：
- 单接口 `POST /recruit/campus/e/api/v1/open/positions/simple`（body `{"pageNum":1,"pageSize":100}`）翻页拿全 **693 条**（7 页），剔 3 条陈旧岗 → **690 条/轮**（校招 465 / 实习 228，`positionNatureCode` fulltime/intern 区分，同一接口两通道都保留）。
- 链接按铁律给 **SPA 主页** `https://campus.kuaishou.cn/#/campus/jobs`：hash 详情候选（`#/campus/jobs?positionId=<真id>` / `#/position/<真id>`）与瞎编 ID 返回 32924 字节完全相同——假绿。`/campus/jobs` 非 hash 形态直接 404。
- 时间口径：`updateTime`（epoch ms）/ `releaseTime`（**字符串**，与预判不同）/ `ifRecruitWebsiteHot` 三者取**最近**的判 270 天陈旧——避免老首发+新更新被误杀；`postedAt` 用 updateTime → UTC ISO 带 Z。城市取 `workLocationDicts`（`{name,code}` 数组，`/` 连接）。headers 零特殊。
- 环境：esbuild.exe 路径执行限制导致 EPIPE，用 `ESBUILD_BINARY_PATH=<npm 缓存同版本副本>` 跑通（node_modules 未进 git）。

**小红书（commit 254025a）**：
- `POST https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition`（body `{"pageNum":1,"pageSize":100,"recruitType":"campus"}`），免登录无 WAF，pageSize=100 完整生效。campus 池 **533 条** 6 页、intern 池 291 条 3 页；实测 **intern 池 ⊆ campus 池**（union 去重后仍是 533），9 次请求拿满，kept=524（titleDeny 滤 9）。
- `recruitType` 是**通道枚举**不是岗位属性：campus/intern/social（899）/top_intern（接口不认，999 参数异常）。校招池混实习岗（详情里 `recruitType:"intern_recruit"`），是站点自己的组织方式。
- 链接是**真实 history 路由详情页**：`https://job.xiaohongshu.com/<campus|intern>/position/<id>`，路由表实打实有 `position/:id`，与北森假绿不同。`publishTime` 纯日期原样透传；`salary` 留空（无字段）。
- **静态分析方法论（复用价值高）**：主包 main.78840e4.js（2.2 MB）只有反爬接口——`/api/p/pj` 是 getHoneypot（响应被 eval），`/api/sec/v1/*` / `/api/redcaptcha` 都是防护类；岗位 API 全在懒加载 chunk。路径：runtime-main.358c129.js 挖出 webpack chunk map（51 个）→ 批量下载 → grep `websiterecruit` 命中 `q.ok.request(R({path:...}))` 封装形态 → 拿到三个岗位接口。headers 零特殊，net.mjs 白名单零扩展。

**feed 测试总数 126**（快手 +17 / 小红书 +14），边界门禁 35 文件全绿。

---

## 2. 形态选型

### 2.1 前置事实：这个 GET 只能由三个位置之一发出（CORS 实测）

按主理人给的命令复跑（本机走代理，`CONNECT 200` 后取源站真实头；代理是否改写 `ACAO` 本身未验证）：

| 源站 | HTTP | `Access-Control-Allow-Origin` |
| --- | --- | --- |
| `jobs.bytedance.com/campus/position` | 200（`Server: TLB`，源站真实响应） | **无** |
| `career.huawei.com/reccampportal/portal5/index.html` / `job.sdu.edu.cn/` | 200 | **无** |
| `www.shixiseng.com/interns?...`（唯一静态 HTML 源） | **403**（限流后状态） | **无** |
| `zhaopin.meituan.com/api/official/job/getJobList`（POST） | 200（带 `Origin: null` 也 200） | **无** |

比主理人的结论更糟一点：**连唯一一条静态 HTML 源也不回 `ACAO`**。所以「在 `dist/index.html` 里加一个 fetch 模块」不是多数源不成立，是**一个源都不成立**。
`file://` 页面的 `Origin` 是 `null`，`mode:'no-cors'` 只得到 opaque response，`.text()` 是空串。同源策略不是 try/catch 能绕的。
能发这个 GET 的只有：**① 带 `host_permissions` 的扩展；② 非浏览器的本地进程（Node sidecar / 桌面壳原生侧）；③ 代理服务器（边界已否）**。

### 2.2 四候选同标准打分（1 = 最差，3 = 最好；按 §1/§2.1 与仓库现状）

| 标准 | Tauri | Electron | **网页 + 本地 Node sidecar** | 纯扩展 |
| --- | --- | --- | --- | --- |
| 安装体积 | 2（壳 3–10 MB） | 1（80–150 MB） | **3（app 体积 0 变化）** | 3（~30 KB） |
| 预装什么 | 1（Rust 工具链、WebView2） | 3（无） | **0 增量（Node 22.22.2 已在 `engines` 里，用户每天在跑）** | 2（Chrome + 开发者模式） |
| 定时后台抓取 | 3 | 3 | **2（计划任务唤起一次 CLI）** | 1（无 host_permissions 抓不了） |
| 复用 1552 条测试 + 单文件产物 | 2（产物不再是单 html） | 2（同上） | **3（`app/` 一行不改）** | 1（不能 import `app/src/adapters`，逻辑复制一份） |
| **v6 数据能否直接跟过来** | 1（WebView2 独立 user data folder，必须导出→导入，且有 4 项偏好搬不走，见 §2.3） | 1（同上） | **3（同浏览器同 localStorage，零搬迁）** | 3（不换容器） |
| 新增发布产物 | 1（`.msi`/`.dmg`） | 1（`.exe`） | **3（无，`node feed/cli.mjs`）** | 2（`.zip` 或加载目录） |
| CI 要多加什么 | 1（Rust + 三平台矩阵） | 2（打包 job） | **2（两条 node 检查）** | 3（`check:versions` 已管） |
| 跨平台代价 | 1（三套构建） | 1（三套构建） | **2（计划任务/cron 两套写法）** | 3（天然） |
| 坏了能不能自己修 | 1（Rust + 打包） | 2 | **3（一个 `.mjs`，报错就是可读 JS 栈）** | 2（选择器腐烂要手改，无测试兜） |

### 2.3 唯一推荐：**单文件网页 + 本地 Node sidecar**（「谁发 GET」= **进程外 Node**）

决定性理由不是上面那张表，而是**代价不对称**：扩展路线唯一被记在用户头上的代价是「要装 Node」，而这个用户**已经装好并每天在跑**
（`engines: ">=22.22.2"`）；扩展的代价却是三项实打实的：`host_permissions` 安装时列域名、解析逻辑不能 import `app/src/adapters` 只能复制一份、
MV3 popup 生命周期会丢结果。其余三个候选都要把 UI 重新打包，直接后果是「双击一个 html 就能用」这条 `CONTRIBUTING.md` 第 7 条红线失效。

**两条路的分工，一句话**：`extension/` 管「**你正开着的那个登录态页面**」（人肉触发，已经能用）；`feed/` 管「**公开页自动盯**」（无人值守）。
两条都不是新东西，各有一半现成。

```
feed/ (Node，有网络) ──写──> feed-out/jobs-YYYY-MM-DD.csv ──导入──> app (零网络)   ／   feed/state/seen.json（首次发现日）
extension/（现状）→ 剪贴板 → app（用户正开着的登录态页面，人肉触发）
```

**往仓库加什么**（明确清单）：`feed/`（`cli.mjs` / `net.mjs` 唯一 fetch 点 / `io.mjs` 唯一 `node:` 内置模块点 / `sources/meituan.mjs` / `sources/shixiseng.mjs` / `normalize.mjs` / `emit.mjs` / `state.mjs` / `README.md`）；
`feed-out/`（产物，`.gitignore`，**不放 `app/`** 以免被 `check:bundle` 计入）；`app/package.json` 加 `feed:once`、`check:feed-boundary`、`check:feed-contract` 三条并进 `verify`；
**无新 CI job、无 release 附件、无新增 npm 依赖**（Node 内置 `fetch`）。

**已知代价**：① 要装 Node（对本用户 ≈ 0）；② 不是双击即用，要么手动跑一条命令，要么加一条计划任务；③ 无常驻，不存在「抓到就推送」。

**壳方案的存储搬迁必须写进代价**（主理人问 Q1，我核过仓库）：WebView2 / Electron 用自己的 user data folder，与现在这个浏览器 profile 是**两个分区**（外部事实，未本机装壳实测）。能搬的是 `storage.ts:757 exportJSON()` 的 12 类集合（settings/companies/applications/interviews/notes/experiences/questions/staging/events/pluginStorage/aiSuggestions/resumes+resumeVersions/aiReports/offerDecision），
**搬不走的**：`jobdesk.v1.ui`、`jobdesk.v1.listFilters`、`jobdesk.v1.silencePrefs`、`jobdesk.v1.migration`、`jobdesk.v1.lastExportAt`、
`jobdesk.v1.fsPending` / `jobdesk.v1.fsBaseline` / `jobdesk.fs`（目录句柄，跨容器必然失效须重绑）；`requestLog` 是**故意不导出**的（`storage.ts:751`：审计只留本机）。
所以壳的准确描述是「**换一台新浏览器**」而不是「打开就能用」——导出→装壳→导入→重绑目录，丢 4 项偏好与全部请求审计。sidecar 不触发这条。

### 2.4 网络闸门变成什么（答案：**不放宽**，另加三道反向门禁）

现有 `check-no-network.mjs` 扫 `app/src` + `extension`，11 条规则，allowlist 保持空，**一个字符不改**。

| 门禁 | 管什么 | 具体规则 |
| --- | --- | --- |
| `check:no-network`（不改） | `app/src` + `extension` | 11 条规则原样；allowlist 仍为空；`ai/gateway.ts` 单点豁免不变 |
| `check:feed-boundary` | `feed/` | ① `fetch(`/`XMLHttpRequest`/`new WebSocket` 只许出现在 `feed/net.mjs`；② **除 `net.mjs` 与 `io.mjs` 外，任何文件不得 import `node:` 内置模块**（`node:fs`/`node:path` 一律去 `io.mjs`，否则解析层与 IO 缠在一起，换传输层时才发现）；③ 不许出现 `localStorage`/`document`/`window.`；④ 不许 import 任何 `app/src/**` 运行时模块（`import type` 放行）；⑤ **按副作用不用按方法**：GET 一律允许；非 GET 必须是只读查询端点，且该 URL 必须命中源声明里的 `readOnlyEndpoints` 表（每条带 `reason`，如「分页搜索接口，服务端无写入」），命中不到即失败——**不写「只允许 GET」**，否则唯一验证通的美团 POST 接口当场违规 |
| `check:feed-contract` | `feed-out/*.csv` ↔ `csvImport.ts` | 用已导出的 `normalizeHeader` 断言每个表头都能映射到 `FIELD_ALIASES`，映射不到即失败 |

**不做的备选**：把 `feed/` 加进 `SCAN_ROOTS` 后往 allowlist 写条目——allowlist 从空变非空，「空即承诺」当场失效。
**副作用口径同步给 PRD §4**：那句「不得出现除 GET 以外的方法」建议改成上面的 `readOnlyEndpoints` 版本。

### 2.5 与 PRD 的两处分歧（已由主理人裁决，此处记录结论）

| 分歧 | 裁决 | 落地口径 |
| --- | --- | --- |
| T0 的 GET 由谁发 | **进程外 Node**（本文）。扩展路线唯一代价「装 Node」对本用户为零，而扩展的三项代价是真的 | `feed/` 发请求，`no-network-allowlist` 保持 0 条；扩展退回「你正开着的那个页面」 |
| 定时（T1） | **计划任务**，桌面壳**不取消、押后**；触发条件 = 「需要手机上也能看」 | 承诺从「≤1 小时常驻」降级为**按源分别给**：「机器开着时，美团 ≤2 h、实习僧 ≤6 h（一天 4 次，**实验值**，标 `fragile`）」，**不写统一值**——统一值对实习僧就是假的（见 §3 限流表）；关机时不跑不是缺陷 |

可逆性：档 1 的 `normalize.mjs`/`emit.mjs` 在两种裁法下完全相同，要换的只有「谁发 GET」那一层（`net.mjs` ↔ 扩展的 fetch 调用）。

### 2.6 扩展这条路的真实状态（主理人 Q2 / Q3）

逐个文件核过：`manifest.json` = `permissions: ["activeTab","scripting"]`，**没有 `host_permissions`**，**没有 `background`/`service_worker`**，没有 `content_scripts`，`minimum_chrome_version: 102`（证实 PRD 说法）。
`selectors.json` + `content.js` 内 `SELECTORS`（两份人工同步，version `2025-03-01`）覆盖 **3 个站点**（BOSS / 实习僧 / 牛客）+ `generic` 兜底；
而 `app/src/adapters/registry.ts` 有 **5 个**（多 `liepin`、`custom`）。能力边界：只做 `querySelectorAll` + `innerText` 拼文本 → `job-desk/capture@1` 信封写剪贴板，零 `fetch`、零 cookie、零翻页。
**它是一个「把 Ctrl+A/Ctrl+C 做干净」的加速器，不是抓取器。**

离「按站抓一个公开职位列表」**差 7 件事**：① `host_permissions` 加具体域名（README 里「不申请任何域名权限」那句必须改）；② 一个真实 `fetch` 点并让 `check:no-network` 放行（`extension/` 也在扫描根里，加 fetch 只能进 allowlist，与本文「保持 0 条」直接冲突）；③ service worker（popup 关掉就中断）；④ 结果落点（现在只有剪贴板，一次一份）；⑤ 解析器要重写一份（不能 import `app/src/adapters`）；⑥ 源表外置与版本化（现在两份手抄）；⑦ 每条 URL 附「为什么这是公开页」并由 CI 断言。

**Q2（往 `file://` 注入的摩擦）**：不可接受，而且没必要。要先在扩展详情里手动开「允许访问文件网址」（默认关），一旦开了，扩展就获得对**本机任意 `file://` 页面**的读权限，与「只读你看得见的公开页」这句话不匹配。三条替代路径里推荐第 ②：

三条替代路径：① 扩展写 `chrome.storage`、页面主动拉 —— **不成立**（页面是 `file://`，读不到 `chrome.storage`，仍要注入）；
② **扩展导出 JSON → 用户拖进工作台 —— 推荐**：两次点击、**零新增权限**（`Blob` + `<a download>` 不需要 `downloads` 权限），`lib/sync/capture.ts` 已认「拖入 .json」；
③ 保持剪贴板（现状）：零权限、一次 `Ctrl+V`，但一次只能带一份，保留为兜底。

---

## 3. 「第一时间」到底能做到什么

公司校招官网**没有推送**（§1 实测：全部 SPA + 私有 JSON，无 RSS/webhook），所以只剩轮询。下面是可验收定义，没有「实时」。

| 源 | 轮询间隔 | 可测定义（交付承诺，前提都是「机器开着」） | 验收方法 |
| --- | --- | --- | --- |
| 美团（公开 JSON） | **≤2 小时**（一天 12 轮 × 1 请求 = 12 个请求） | `refreshTime` 变化后 **≤ 2 h 15 min** 进 `feed-out/*.csv` | 取该源某岗位 `refreshTime` 与 `seen.json` 的 `firstSeenAt` 相减，连续 7 天取 P50/P95 |
| 实习僧（静态 HTML，标 **`fragile`**） | **≤6 小时**（一天 4 轮，每轮 1 请求）——**实验值** | 列表页出现新卡片后 **≤ 6 h 15 min** 进 CSV | 同上；源站无发布时间时以抓取时刻为基准 |
| Moka 平台（`api.mokahr.com`，按 `orgId` 逐租户） | **≤30 分钟/租户**（48 轮/天 × 1 请求 = 48 请求/天/租户） | 该租户某岗位 `openedAt`/`updatedAt` 变化后 **≤ 30 min 45 s** 进 CSV | 取 `updatedAt` 与 `seen.json` 的 `firstSeenAt` 相减，连续 7 天取 P50/P95 |
| 北森平台（`{子域}.zhiye.com`，按租户） | **≤30 分钟/租户**（同上，48 请求/天/租户） | 同上，发布时间基准用 `ChangeDate` | 同上 |
| 用户自己开的页面（扩展） | **0（即时）** | 点扩展 → 粘进工作台 → 出现「想投」，≤ 2 min（人工动作） | 手动计时 3 次取最大值 |
| 未接源的官网 | 不支持 | 不做承诺；UI 不展示「已覆盖」 | —— |

**承诺按源分别给，不写统一的「≤N 小时」**：美团 2 h（JSON 接口、无登录、无 WAF），实习僧 6 h（**实验值**）。两个方向都是错：并成「≤6 小时」等于替美团少承诺，并成「≤2 小时」等于对实习僧撒谎。

**Moka / 北森 为什么是 30 分钟——两家都算给你看**（数字都是响应头原文，不是估计）：
- Moka：`RateLimit-Limit: 100` + `RateLimit-Reset: 60` ⇒ **100 次/分钟**。30 分钟/租户 = 1 次/30 min，**同一分钟最多 1 次（余量 100 倍）**；全天 48 次对上「100 × 1440 = 144,000 次/天」= 用掉 **0.03%**。
- 北森：host `-second: 300`、同 IP `-second: 50`、同 IP `-minute: 10000` ⇒ **同一分钟 10,000 次**。30 分钟/租户 = 1 次/30 min，**余量 10,000 倍**；全天 48 次/租户。
- 两家的真实约束都不在对方，在「一个人一天看几次工作台」；实测都没碰到 403/429、无 `Retry-After`、无 WAF 指纹，**所以都不标 `fragile`**。
**实习僧为什么是 6 h 而不是更短的 4 h**：实测「同一 URL 约 6 次请求后 403」，而 4 h 间隔 = 6 次/天——**两个数相等**。不管对方的计数器按天重置还是滑动窗口，踩在临界值上就叫赌。原则：**承诺值必须低于观测到的临界值，不能贴着它**；6 h = 4 次/天，留 1.5 倍余量。而且 4 h 本来就是从「恢复窗口」这个**未验证**的数倒推的——用未验证的数当对外承诺，是数字型的假话。

限流边界（单人自用）：**全局 1 并发、单源间隔 ≥ 5 s、单源单次分页 ≤ 20 请求、失败重试 ≤ 1 次；
请求只读——GET 任意，非 GET 必须命中 `readOnlyEndpoints` 且服务端无写入**。
原先写的「单日单源 ≤ 4 轮」是我自己加的礼貌规则，**不是对方的阈值**，改为按上表间隔控制；
真正要守的是「不并发、不重试风暴、间隔 ≥5 s」。
实习僧的现实依据：实测**短时间内连续约 6 次请求**即转 403（同一 URL、带不带 `Origin` 都 403）。
6 h 间隔下每轮只 1 个请求（4 次/天，**低于**观测到的 6 次临界），与「短时间连发 6 次」不是同一形态，但**恢复窗口未验证**，所以它只能标 `fragile` + **实验值**、不能给和美团同样的承诺。
**`fragile` 怎么转正——这是一次性手工实验，不是等它自然发生的副产品**：在可控窗口内主动连发到 403，记下「第几次触发」与「等多久恢复」，隔天重复满 3 次；只有 `触发次数 ≥ 12` 且 `恢复 ≤ 24 h` 才摘掉 `fragile`，否则维持（这两个阈值是我的判断，可调；`consecutiveRequests`/`elapsedMs` 只在 403 之后才有值，所以必须主动造一次）。转正前另有两条硬禁止：**不许为了让自检变绿去关掉 `expect.minRows`/完整率检查**，也**不许因为某源连续 0 条就直接删源**——这个源真正的死法是「不报错、只是永远 0 条」，这两种做法都会把死掉的源伪装成健康的源。

明确做不到的：官网凌晨发公告 → 你早上 9 点打开，最多看到「2 小时内新增 N 条」，看不到「3 分钟前」。
唯一诚实含义：**机器开着时，美团每 2 小时、实习僧每 6 小时各跑一次，库会自己长出新行，你不用记得去刷官网。**

---

## 4. 合规红线表

| 做 | 不做 | 破了会怎样 |
| --- | --- | --- |
| 只抓不需要登录的公开列表页/公开 JSON | 不绕登录：不存 cookie、不代填账号、不复用你的浏览器会话 | 存了登录态就从「读公开信息」变成「以你的身份操作」，账号被处置时无法申诉 |
| 遇 401/403/验证码立即停该源并标 `blocked` | 不绕验证码、不绕风控、不换 IP、不搞 UA 轮换池 | 触发风控会连带影响你本人正在用的账号，申请季被封是实数损失 |
| 每源严格按 §3 表的间隔跑（美团 12 次/天、实习僧 4 次/天、Moka/北森 48 次/天/租户）、全局 1 并发 | 不批量爬招聘平台（BOSS/猎聘/拉勾/51job 实测 WAF 或 robots 明确禁止，直接不接） | 批量抓取是「数据中介」行为，与 `CONTRIBUTING.md` 第 1 条边界冲突，风险自负 |
| 抓前读 `robots.txt` 并写进源配置的 `robots` 字段，`Disallow` 命中即不接 | 不无视 robots：猎聘 `/*?*`、BOSS `/*?query=*` 这类显式禁止一律不请求 | 无视 robots 会让「个人学习用途」的抗辩失效 |
| 抓来的 JD 只进你自己的 localStorage | 不把 JD 全文对外分发、不作公开产品数据、不建公共镜像库 | 分发他人版权内容+数据库权利，从「个人使用」跳到「侵权」 |
| 如实说来源（默认 UA，不伪造指纹） | 不冒用身份：不伪装 `Baiduspider` 等蜘蛛、不伪造 Referer 骗内容 | 冒用蜘蛛是明确的恶意行为，封禁后申诉无门 |
| 保留出处与抓取时刻（`jdUrl` + `jdCapturedAt`） | 不隐藏来源、不改写岗位信息当自己的数据 | 面试被问「这岗位哪来的」时说不清 |
| 只对服务端无写入的端点发非 GET | 不向任何会改状态/提交简历的端点发请求（只在 `readOnlyEndpoints` 白名单内） | 误触发投递或改状态，等于替你投了你没投的岗 |
| 失败就安静失败（日志 + 空结果） | 不对同一 URL 重试风暴、不夜间高频轮询 | 重试风暴是「个人脚本被封 IP」最常见原因 |

---

## 5. 归一化记录契约（不升 `schemaVersion`）

**结论：档 1 完全不碰 schema（走 CSV）；档 2 加 2 个可选字段，仍不升版；v7 不需要。**

### 5.1 档 1 的落地形状：一行 CSV

输出 `feed-out/jobs-YYYY-MM-DD.csv`，7 列，全部命中 `csvImport.ts:31` 起的别名表：

| 列名 | 落点 | 说明 |
| --- | --- | --- |
| `公司` | `Company.name` / `companyId` | 归一键 = 去空格 + 小写（`csvImport` 现有规则） |
| `岗位` | `jobTitle` | 原样不改写 |
| `城市` | `city` | 多城市取第一个，其余丢（不新增字段） |
| `薪资` | `salaryText` | 源站没给就空 |
| `链接` | **`jdUrl`** | `JdPanel.tsx:130` 已渲染成 `target="_blank"` 真链接 |
| `来源` | `channel` | `官网` / `实习僧` / `牛客`（`Channel` 枚举，超出落 `other`） |
| `投递日期` | `appliedAt` | **必须是「该职位在本地首次被发现的日期」，持久化在 `seen.json`** |

`投递日期` 是全契约唯一容易静默出错的处：`csvImport.ts:454-463` 的去重键含日期，而 `:351` 在日期缺失时**回退到今天**——
日期写错 = 每天插一条新行，而**测试全绿、用户看不出，只看到库里越长越多**。
`seen.json` 存 `jobKey → firstSeenDate`，重跑只更新 `lastSeenAt`。
**变化比对只在 `feed/` 里做，app 侧不新增任何存储键、不缓存基线。** CSV 只输出「本次新出现」的行，app 导入后 `added=N` 即「新增 N 条」。理由：`seen.json` 已是唯一真相，app 侧再存一份基线会产生两份真相；而 app 侧新增一个键要同批改 `validateV2` 白名单与 normalizer，漏一个即静默清空且往返测试全绿（见 PRD §6·Q4 的同一教训）。
**硬要求（必须有一条测试钉住，用现有纯函数注入时间，不读 `Date.now()`）**：`previewCSV(text, todayIso)` + `buildDBFromCSV(base, preview, nowIso)` 都接受注入时间（`csvImport.ts:301/436`）；造一份固定源数据，`todayIso` 分别注入 D 与 D+1，断言：① `feed` 侧 `seen.json` 的 `firstSeenDate` 不变；② 第二次 `buildDBFromCSV` 返回 `added=0`、`skippedExisting=行数`；③ 库里 `applications.length` 与第一次相同。
副作用要跟用户讲清楚：这一列此刻是「发现日」不是「我已投递日」；对 `wishlist` 条目它就是沉默基准。`jdText`/`jdCapturedAt` 档 1 不写。

### 5.2 档 2 需新增什么（可选字段，不升版）

| 字段 | 类型 | 为什么可选项不够用 | 落点 |
| --- | --- | --- | --- |
| `sourceKey?: string` | `${sourceId}:${jobId}` | `jdUrl` 会变（改 URL 规则/加追踪参数），实习僧 `inn_xxx` 与牛客岗位 id 不可比；没有稳定键就无法判断「这条导过」 | `types.ts` + **`validateV1.ts:204-240` 的对象字面量** + `csvImport` 可选读 `来源ID` 列 |
| `firstSeenAt?: string`（ISO） | 时间 | `appliedAt` 是用户语义（投递日），不能塞「我发现它的时间」；档 2 的「新增 N 条」需要它 | 同上 3 处 |

**加字段必须改哪一处（QA 探针实测，别改错文件）**：`Application` 行是在 **`validateV1.ts:204-240`** 用**逐字段对象字面量**重建的，**没有 `...item` 展开**。
加字段必须在这个字面量里补 `sourceKey: asOptionalString(item.sourceKey)` / `firstSeenAt: asOptionalString(item.firstSeenAt)`。
`validateV2.ts:690` 只是调 `normalizeCoreArrays`（`:54` 从 `validateV1` 导入），`:797` 原样接 `core.data.applications`，**没有二次归一化——改 `validateV2` 无效**。
顶层未知键会被保留（`validateV2.ts:821-825`），但「顶层放过」不等于「行内字段安全」，这是两套逻辑。
**只改 `types.ts` 不改这处 = 下次刷新页面字段静默消失，而且所有往返测试仍然全绿。**

**防回归测试的形状要写死**：断言必须是 `expect(validateV2(raw).db.applications[0].sourceKey).toBe('boss:a1')`，**且往返二次仍在**；
**不要用整库 `deepEqual`**——两边都丢的时候 `deepEqual` 反而全绿，这正是这个坑能一直藏着的原因。两个可选字段各一条，共 2 条用例。

### 5.3 如果将来非要升 v7

触发条件只有两个：需要 `deadlineAt` 之外的新时间语义、或把「源记录」独立成表。`migrate.ts:80-88` 对高版本库**硬拒绝**，升版 = 单向门：在新工具箱存过一次后，旧单文件 html（v6）就打不开这份数据。
交代方式只能在升版弹窗里写死：「升级后这份数据只能用新版本打开；旧版本会拒绝并提示版本过新。升级前请先导出 JSON 备份。」——**这句文案必须进测试**，否则等于没写。

---

## 6. 失败模式与检测

**`new=N` 会虚高，原因不是新岗，是陈旧岗**——Moka / 北森 的校招池**不清理过期岗位**（实测：Moka `transwarp` 尾页 4 条是 2024-08 的实习岗、`status` 仍 `open`；北森 `beisen` 10 行里 1 条是 2026 届）。所以下表**第一条规则在档 1.5（接入 Moka/北森 那一轮）必须实现，不是可选项**：不实现，用户看到的「新增几十条」是假的。

| 失败模式 | 怎么被发现的（不接受「注意一下」） |
| --- | --- |
| **陈旧岗混入（校招池不清理）** | 两步，**先届别后时间**：① 标题能读出届别 N（`20\d{2}届` 或 `【\d{2}届】`）⇒ `N < 当前年份` 即丢，计 `STALE_COHORT`（依据：今天 2026-11，2026 届校招已结束，北森那 10 行里就掺了 1 条）；② 标题读不出届别 ⇒ 用最近更新时间兜底：北森 `ChangeDate`、Moka `openedAt`/`updatedAt` 超过 **270 天**即丢，计 `STALE_AGE`（依据：Moka 尾页那 4 条是 2024-08 的，距今 2 年多）。两类计数逐轮打印；`STALE_*` 占抓取行数 > 50% 说明这个源本身在喂旧数据 → `STATUS.md` 标 `ANOMALY` |
| **选择器/字段腐烂** | 每源声明 `expect: { minRows: 5 }`。行数 = 0 或 < `minRows`，或字段完整率 < 80%（缺 `name`/`链接`）→ 本次结果**整批丢弃**（不写半截），退出码非 0，日志 `SELECTOR_DECAY`；连续 2 轮 → `STATUS.md` 标 `degraded`（`STATUS.md` 给人看，同一事实另写 `health.json` 给机器读，见下） |
| **源死了但工作台看不出来** | 健康度的**机器可读快照**随每次产出一起写：`feed-out/health.json`，每源 `{lastOkAt, consecutiveFailures, status}`；app 导入时读它并展示（如「实习僧连续 3 次失败，可能改版了」）。**app 不自行累计失败次数**——它不发请求，能数到的只有「导入了几次」，而导入了 0 行也算导入成功，累计不出真实失败值；app 只是这份快照的显示器。快照缺失时显示「健康度未知」，**绝不显示「健康」** |
| **链接失效** | 档 1 只做形态校验（`new URL()` 可解析、host 在源白名单），不探活。档 3 对近 7 天导入行发**单次 HEAD**（每天 ≤ 20，1 并发），404/410 才写 `dead-links.csv`；`jdLinkDeadAt` **仍由用户点确认才置位**（`JdPanel.tsx:145` 已有该按钮） |
| **被限流或封禁** | 429/403/503 或返回体命中 WAF 特征（`aliyun_waf_aa`、`error_code":40003`）→ 该源 `blocked`，**24 h 内不再请求**（直接停，不做指数退避）。日志 `RATE_LIMITED status=<code> url=<host> consecutiveRequests=<本次已连续请求数> elapsedMs=<距首次请求>`——**`consecutiveRequests` 与 `elapsedMs` 必须记**，否则「实习僧到底多少次/多久恢复」这个恢复窗口永远测不出来，而这正好是把它从 `fragile` 转正的唯一数据来源。实习僧命中 403 后一律按 24 h 不重试执行，不做「等 10 分钟再试一次」 |
| **跨源重复** | 两个指纹：`exactKey = 源id:jobId`、`fuzzyKey = 归一同公司名\|归一岗位名\|城市`。同轮内 `fuzzyKey` 冲突 → 留 `priority` 高的源（官网 > 聚合站），另一条写 `duplicates.csv`。**不做跨天自动合并**（宁可多一条让用户删） |
| **抓到了但字段缺失** | `normalize.mjs` 里 `required`（`公司`/`岗位`/`链接`）与 `optional`（`城市`/`薪资`）。缺 required 丢行计数；缺 optional 留空计数。每轮打印 `rows=42 kept=40 dropped=2 missingCity=11`，任一项偏离上轮 > 50% → `STATUS.md` 标 `ANOMALY` |
| **后台任务静默死掉** | **心跳文件**：每次成功跑完写 `feed-out/heartbeat.json`（`{ranAt, sourceCount, rows}`）。app 零网络，所以只在**下次跑 CLI 时**检查：`now - ranAt > 36 h` 就打「上次成功是 X 小时前，中间可能漏了几轮」。第二道确认用 `schtasks /query /v` 的「上次运行结果」 |
| **抓回来的内容和真实岗位对不上** | 每条带 `fetchedAt` + 源站 `refreshTime`；`refreshTime` 早于抓取时刻 90 天 → 标 `stale`，`来源` 列写 `官网(疑似过期)`，不进「想投」。**不能用 `expiredTime`**：美团 20/20 条该字段为空，规则会永远不触发 |

---

## 7. 分档建议

### 档 1：现在就能落地，不引入新运行时
- **包含**：① 现有手工路径（`extension/` 抓列表页 → 剪贴板 → 粘贴，今天就能用）；② `feed/cli.mjs` 只接**美团 JSON + 实习僧 HTML**，输出 7 列 CSV，`seen.json` 保证幂等；③ 手动 `node feed/cli.mjs --once`，再在工作台「导入 CSV」。
- **不包含**：定时、通知、`jdText`、跨源去重、链接探活、新增 npm 依赖。
- **感知到的变化**：导入后「想投」里出现 15–40 条带**可点链接**的真实岗位（`JdPanel` 直接可跳转投递），城市/薪资已填。
- **已知代价**：每周要记得跑 2 次；只覆盖 2 个源；「投递日期」列是发现日，需在文案里解释。
- **验收**：同源数据连跑 2 次，第二次导入 `added=0`；`链接` 列全部通过 `safeHref`（`JdPanel.tsx:135` 不出现「链接格式不对」）。

### 档 2：`sourceKey`/`firstSeenAt` + 自动导入 + 源插拔
- **自动导入选 A：File System Access**（`showOpenFilePicker()` 取 handle 存 IndexedDB，下次一键「同步最新 CSV」）。它不是网络请求，`check:no-network` 保持为空；`fileLink/` 已经有 handle 存 IndexedDB 的现成做法可抄。
  **降级路径（必须有）**：浏览器不支持 FSA（Firefox 全系、Safari 部分）或用户拒绝授权时，退到**拖拽/`<input type=file>`**（`capture.ts` 那条通道已支持拖入文本，扩展的 JSON 文件也走它）；再退到「手动选文件」。三条路径共用同一个打开入口，UI 上不出现「不支持」的死胡同。
- **包含**：`types.ts` + **`validateV1.ts:204-240`** 两个可选字段；`feed/` 源插拔（加源 = 1 文件 + 1 行白名单）；`check:feed-boundary` / `check:feed-contract`；CSV 增 `来源ID`/`首次发现` 两列；计划任务每天 2 次；`STATUS.md` 每轮覆盖写。
- **不包含**：需浏览器的源；Playwright 兜底；任何推送。
- **感知到的变化**：不用手动跑命令；早上打开工作台点一次「同步」就有新行；重复导入不再产生重复行；源站改版时 `STATUS.md` 写 `SELECTOR_DECAY` 而不是静默给 0 条。
- **已知代价**：4 处代码同步改（`types`/**`validateV1`**/`csvImport` 可选列/`feed`）；关机或未登录时不跑，心跳只能事后发现；FSA 在非 Chromium 上退化为拖拽。

### 档 3：详情正文留档 + 失效探活 + 扩展结构化
- **包含**：进入 `jdUrl` 抓正文写 `jdText`（≤20,000 字符，`jd.ts` 已有常量）+ `jdCapturedAt`；`dead-links.csv` + 用户在 `JdPanel` 一键置 `jdLinkDeadAt`；`extension/` 从「纯文本信封」升级为「带字段信封」，选择器版本纳入 `check:versions`；每源配 `robots` 字段并在请求前校验。
- **不包含**：自动投递、自动登录、Cookie 复用、任何平台批量抓取。**永久不做**。
- **感知到的变化**：三个月后回看，JD 原文还在（链接死了也不影响复盘）；某天收到「这 6 条链接 404 了」的清单，自己决定标记失效。
- **已知代价**：正文是版权内容且只在本地一份，导出/分享会把它带出去（导出时须提示）；详情抓取让请求数翻倍（20 条 → 20 次），必须复用 §3 的限流预算。

---

## 未验证清单

1. **字节 / 腾讯接口**：字节 `POST /api/v1/search/job/posts` 405、GET 返回猎头平台 HTML，`8683.c0ec336f.js`（30 KB）grep `/api/` 命中 0（没继续下 20+ chunk）；腾讯 `V2Post_zh-cn.js` 仅 5.6 KB 文案、无 Referer 403，真实路径未找到。
2. **阿里 / 华为 / 网易 / 比亚迪**：只确认首页是 SPA 壳，未找到任何 JSON 端点。
3. **京东 `/api/wx/position/page` 必需参数/头**：GET 405、POST 400，未试 `appid`/签名头（`checkReqWhitelist` 暗示有白名单）。
4. **国聘 / `ncss.cn` / 清华匿名系统**：页面里检索不到职位节点，未判断是 JS 渲染还是我抓错路径。
5. **robots 缺失时的合规口径**（美团 302、腾讯 301、京东/阿里/清华 404）：我按「无规则 = 不禁止也不授权，只取公开列表」处理，是判断，不是法律意见。
6. **各源《用户协议》正文**：没逐个读；「协议态度」一列除明确拒绝的（拼多多 403、猎聘 `/*?*`、BOSS `*?query=*`）外均为「未验证」。
7. **实习僧 44 个卡片的字段稳定性**：只抓一次，没做 3 天连续抽样；「44」也可能是分页/懒加载上限。
8. **美团最小头集合、`pageNo` 上界、`jobType` 枚举含义**：返回值里 `1` 和 `3` 同时出现，我不确定哪个是校招；`refreshTime` 的 15/20 分布是**主理人复验**数据，我只复核了字段存在与 `expiredTime` 为空。
9. **Windows 计划任务「未登录时不运行」**：§6 心跳兜底依赖这一点，未在目标机器实测。
10. **是否需要 Playwright 兜底**：要接字节/腾讯/京东就得引入无头浏览器（+200 MB 起），与「一个学生自己能修」冲突，所以三档都没写它——这是我的判断。
11. **实习僧 403 的恢复窗口**：只观察到「短时间连续约 6 次后 403」，未测 1 h/6 h/24 h 后是否恢复。§6 已要求日志记 `consecutiveRequests`/`elapsedMs`，就是为了把这个数测出来。
12. **北森的实习通道与两家的 `robots.txt`**：`Category` 我只实测了 `"2"`（校招），`"1"`（社招）来自第三方记录；北森是否存在实习通道未验证。Moka / 北森 的 `robots.txt` 本轮**都没取**，源配置里的 `robots` 字段暂时只能留空（接源前必须补）。
13. **租户发现通道（决定覆盖天花板）**：`orgId` / `{子域}` 目前全靠人肉从高校就业网公告里扒——本轮 4 个租户（`transwarp`/`kehua`/`beisen`/`yafex`）都是这么来的。「抓公告页 → grep 投递链接」这条自动发现路**没实测**，所以「能覆盖多少家公司」这个数我给不出来，也不许拿第三方口径（如 jobo.world 声称的 10.6 万条）当依据。

> 已移出未验证：`Application` 行未知字段会被静默丢弃——QA 探针已实测（`validateV1.ts:204-240` 逐字段重建、无 `...item`），结论见 §5.2。
