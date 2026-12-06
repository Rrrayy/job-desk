# 简历模板库（Resume Gallery）设计

> 历史设计记录。3.2 的网页入口已改为简历工作台，本文用于理解仍保留兼容的方向模板接口。

> 版本：v3.2 设计稿（只读代码 + 只写文档，未改动任何源码，未 commit）
> 目标：把简历页的「方向模板清单」升级成**模板库**：搜索框 + 方向标签行 + A4 缩略图卡片网格，
> 每张卡是「方向 × 版式」的成品骨架，点「用这个模板」→ 基于用户画像生成一份可编辑简历。
>
> 设计依据：`core/resume-templates.mjs`（317 行，含第一版「6 份模板 94% 相同」的复盘）、
> `core/resume-layouts.mjs`（550 行，4 版式 + `renderLayout`）、`core/resume.mjs`、`core/resume-store.mjs`、
> `server.mjs`、`web/app.js`（3128 行）、`test/*`（`node --test`）。

---

## 0. 先给结论

| 问题 | 结论 |
|---|---|
| 模板模型 | **模板 = 方向（内容骨架）× 版式（壳）**。数据层永远有 12 × 4 = 48 个合法组合，可深链、可生成；**界面默认只摆 12 张卡**（每方向 1 张 + 默认版式），卡内 4 个版式 chip 即时换壳。48 张并列作为可选开关 `?view=matrix`（成本：一个常量 + 一段 CSS，不用改数据/API） |
| 12 个方向 | 4 个「后端族」（backend / cpp / java / go）+ 8 个独立方向（llm / agent / algorithm / frontend / test / infra / ops / security）。族关系只用于**UI 分组**与**兜底**，内容字段（target/terms/sections）**一律不继承**，否则必然重现 94% 相同 |
| 防重复的机制 | 不靠「多写几个关键词」，靠三条**可测**的结构差异：① 12 个方向的 `sections` 顺序两两不同；② `sectionTitles`（同一章节在不同方向里叫不同名字，如 llm 的「研究与项目」、security 的「安全实践」）；③ `summaryLine` 一句话定位句式 + `mustStack` 主栈锚点。测试用 `structuralSignature()` 钉死（见 §8.2） |
| 缩略图 | **服务端产出 HTML，前端 Shadow DOM 注入 + `transform: scale()`**，与真实导出 100% 同源。不预生成图片（要引无头浏览器/二进制资产，违反零依赖）。大图预览用 `iframe srcdoc`（复用现有 `.mine-frame` 模式） |
| 「用这个模板」 | 新增 `POST /api/resume/apply`（服务端生成 + 落库，复用 `addResume`）。**不让网页拼 markdown**（web 不许有业务逻辑），也不写 `templates.json`（那是方向草稿库，不是用户简历） |
| 依赖 | 0 个 npm 依赖，0 个构建步骤，**不新增任何外部包** |

---

## 1. 现状核查：6 个必须先知道的事实（设计据此调整）

设计前逐行读了代码，发现 6 处会直接影响这次改动的现状：

### 1.1 现有 6 个方向其实只有 3 种章节顺序

`core/resume-templates.mjs` 的 `sections`：

| 方向 | sections | 与谁相同 |
|---|---|---|
| backend | `education, projects, skills` | — |
| infra | `education, projects, skills` | **与 backend 完全相同** |
| llm | `projects, education, skills` | — |
| algorithm | `projects, education, skills` | **与 llm 完全相同** |
| frontend | `projects, skills, education` | — |
| test | `projects, skills, education` | **与 frontend 完全相同** |

也就是说：现在「方向决定结构」实际只有 3 种结构，剩下的差异全靠 `terms` 的取舍。
文件头写的「第一版 94% 相同」被测试用「markdown 两两不同」挡住了，但**顺序差异并没有被守住**——
再加 6 个方向而不扩结构词表，12 张缩略图会看起来是同一份简历换关键词。
**→ 设计：新增 3 个满分章节构造器（`intent` / `internships` / `awards`）+ `sectionTitles` 改名，把「顺序不同」升级成「顺序 + 标题 + 首屏内容都不同」，并加顺序唯一性测试。**

### 1.2 `matchesTerm` 对 `C++11` 这类写法会漏匹配

`matchesTerm()` 的英文规则是 `(^|[^a-z0-9])needle([^a-z0-9]|$)`。
`C++` 后面紧跟 `11`（`C++11/14/17/20` 是简历里的主流写法）时，尾部边界 `[^a-z0-9]` 不成立 → **判为不命中**。
新增 C++ 方向时这条会直接让「主栈」「相关项目」全部空掉。
同一类问题：`Go` 匹配不到 `Golang`（不是边界问题，是写法问题 → terms 必须显式列出所有写法）。
**→ 设计：`matchesTerm` 增加「符号结尾词」规则（见 §3.4）+ 三条词边界测试钉子（`C++11`、`JavaScript≠Java`、`Golang`）。**

### 1.3 简历页入口被 AI 状态绑死

`web/app.js:2744`：`if (current === 'resume' && (!aiStatus || !resumeTemplates))` —— 没配模型也要先拉 `/api/ai`。
模板库**不需要模型**（本地纯字符串生成），不应该被 `aiStatus.configured` 拦住。
**→ 设计：gallery 走自己的加载条件（`if (current === 'resume' && !gallery)`），`renderResume()` 不再以 `aiStatus` 为前置。**

### 1.4 `GET /api/resume/templates` 有写副作用

该 GET 每次都会 `writeTemplates(dataDir, merged)`。这是既有行为，不动；
但**新增的 gallery/thumb 端点必须是纯读**，不要再造一个「读一次写一次」的端点。
**→ 设计：`GET /api/resume/gallery`、`GET /api/resume/thumb` 不落盘；写入只发生在 `POST /api/resume/apply`。**

### 1.5 「我的简历」上限 5 份 vs 12 个模板

`core/resume-store.mjs:16` `MAX_RESUMES = 5`。用户从模板库套用 5 次就到顶（409）。
这不是 bug，但**体验上「模板库有 12 张卡、只能存 5 份」会立刻撞墙**。
**→ 设计：不擅自改上限；把 409 做成「可操作」的引导（提示删哪份 + 卡上标「已存过」）。是否提高上限/改成不限量另存 → 列为待确认（§12）。**

### 1.6 两处「顺手就会踩」的坑

- `build/probes/make-gallery.mjs:55` 有语法错误：`console.log(已生成 build/probes/layouts-gallery.html（ 种版式）);`（缺引号，`node --check` 直接报错）。这个文件在 `build/` 下且**被 git 跟踪**（`.gitignore` 只忽略 `data/ demo-data/ backups/`）。视觉验收探针要重写，旧的顺手删/修。
- `web/sw.js` 是 network-first 的 shell 缓存，**改 app.js/styles.css 不需要 bump VERSION**（只有离线兜底才用缓存）。别在这里做无意义改动。
- `core/direction.mjs`（**岗位**方向，20+ 个 key，含 `security/infra/llm/algorithm/frontend/test`）与 `RESUME_DIRECTIONS`（**简历**方向）是两套命名空间。允许同名，**禁止互相赋值/互相索引**。

---

## 2. 数据模型：方向 × 版式

### 2.1 两个正交轴

```
内容骨架（方向）           壳（版式）
  target  求职意向            clean   简洁单栏
  sections 章节顺序           modern  居中抬头
  sectionTitles 章节改名       sidebar 深色侧栏（ATS 慎用）
  terms/keywords 取舍          onepage 紧凑一页
  summaryLine 一句话定位
  mustStack 主栈锚点
```

真实产品的做法也是这样：内容由「投什么岗」决定，壳由「给谁看」决定。`renderLayout(model, layoutKey)` 的入参已经是纯 model，
所以「换版式不换内容」这条老 commit（`9236171 feat(resume): 五种版式，内容一份、换模板只换壳`）本来就是对的 —— 本次不改这个方向，只是把它**产品化**成卡片。

### 2.2 卡片是 12 张还是 48 张？（这是本设计最关键的一次取舍）

用户的原话是「每张卡是方向 + 版式的组合」。四种方案的取舍：

| 方案 | 卡片数 | 优点 | 致命缺点 |
|---|---|---|---|
| A. 方向 12 张，**卡内换版式**（推荐） | 12 | 扫一眼就能挑方向；版式即时对比；缩略图成本 1× | 多一次点击才能看版式差异 |
| B. 48 张并列 | 48 | 「一眼看到全部成品」，最贴字面 | **同一方向的 4 张卡内容 100% 相同**（同一份 markdown 换壳）→ 又回到「94% 相同」的那种观感；搜索/筛选被 4 倍稀释；48 个缩略图的渲染与请求成本 ×4 |
| C. 方向 12 张 + 每卡固定一个不同版式（12 版式搭配） | 12 | 视觉更多样 | 版式与方向被**错误耦合**（「C++ = 侧栏」没有理由），用户想换版式时会以为要换方向 |
| D. 方向 × 版式 分组折叠（每方向一行，4 个小缩略图） | 12 组 | 信息密度高 | 一行 4 个 A4 缩略图，单张只有 80px 宽，字全糊；不适配窄屏 |

**推荐 A，并把 B 做成一个开关。** 理由：

1. **数据层不折损**：模板 id 统一为 `direction`（单卡模式）或 `direction.layout`（矩阵模式），48 个组合全链路合法：能深链、能生成、能测试。
2. **界面层不碎片**：12 张卡的「方向」是第一决策维度（用户投什么岗），版式是第二维度（给机器看还是给人看）。把两个维度摆在同一层级 48 张，用户反而要做 48 次比较。
3. **成本可控**：切换开关只影响「网格里渲染几项 + 用哪个版式」，`core`/`server` 一行不改 —— 万一用户坚持 48 张，改一个常量（见 §6.5 `GALLERY_MODE`）。
4. **默认版式仍有差异**：每个方向有自己的 `defaultLayout`（如 algorithm → `onepage`、frontend → `modern`、infra → `clean`、security → `clean`），12 张卡本身就长得不一样，不是同一张脸乘 12。

> **这条需要用户拍板**（§12 R1）。两种模式共用同一套数据，改主意不需要返工。

### 2.3 目录结构

```
core/resume-templates.mjs   方向定义（12 个）+ 12 个章节构造器 + 词边界修复
core/resume-samples.mjs     示例画像（卡片缩略图用的「骨架内容」）
core/resume-gallery.mjs     gallery 组装 / thumb 组装 / apply 组装（纯函数）
core/resume-layouts.mjs     只加一个 renderLayoutParts()（拆出 css 与 body）
```

`RESUME_DIRECTIONS` 保持数组、保持导出名不变（`server.mjs`、`bin`、`test` 都在用它），**只做增量**：
现有 6 个 key（backend/infra/llm/algorithm/frontend/test）原样保留 → `data/resumes/templates.json` 里用户已有的手改内容不会失联。

---

## 3. 12 个方向的数据结构

### 3.1 字段设计

```js
{
  key: 'cpp',                          // ^[a-z][a-z0-9-]*$，全局唯一；等于模板 id 的头部
  family: 'backend',                   // 仅用于 UI 分组 + 兜底；不参与内容继承
  order: 20,                           // 标签行顺序（10 的倍数，方便插新方向）
  label: 'C++ 开发模板',                 // 卡片标题
  short: 'C++ · 后端开发',               // 卡片副标 / 标签行文本（截图里那种写法）
  probe: '筛的是语言基本功：内存、并发、网络、编译',  // 一句话「这份模板在筛什么」，防止盲选
  target: 'C++ 后端开发工程师',           // 写进简历「求职意向」，12 个必须互不相同
  focus: '事件循环、内存管理、零拷贝、编译期优化',
  keywords: 'C++ 后端 服务端 高并发 epoll 内存池 网络编程 ...',   // 伪 JD，参与项目相关度
  terms: ['C++', 'epoll', '内存池', '零拷贝', 'muduo', 'ASan', ...], // 打技术词，bullet 取舍得靠它
  mustStack: ['C++17/20', 'Linux', 'epoll', '多线程'],               // 主栈锚点（「主栈」那一行）
  sectionTitles: { projects: '项目经历', skills: '技术栈' },          // 章节改名（可见的结构差异）
  sections: ['intent', 'education', 'projects', 'skills'],           // 12 个顺序两两不同
  summaryLine: '{target}方向 · {projects} 个相关项目 · 主栈 {stack}', // 一句话定位句式
  searchTags: ['C++', '后端', 'Linux', 'C++11', 'C++17'],            // 搜索用（label/short/target 之外）
  defaultLayout: 'clean',
  sampleHint: '示例内容：样例同学',
}
```

**约束（由测试守住）**：
- `target` 12 个互不相同（已有同类测试，扩展数量即可）；
- `sections` 12 个序列互不相同；
- `terms.length ≥ 6`，且 12 个方向的 terms 集合两两的重合度 ≤ 50%（防止又变成同一份）；
- `summaryLine` 里必须出现 `{target}` 或 `{stack}` 占位符（保证每张卡的首屏内容不同）；
- `probe` 非空（每张卡能回答「它筛什么」）；
- **9 个方向的第一节都是 `intent`**（12 个顺序里只有 llm/frontend 以 projects 开头、algorithm 以 awards 开头），所以 `intent` 的**标题写法在 12 个方向里至少 4 种**（如「求职意向」「自我定位」「一句话介绍」「我能做什么」），否则 9 张卡的首屏标题一模一样。

### 3.2 C++ / Java / Go 与 backend 的关系（用户问得最直接的一点）

**结论：它们是「后端族的主语言侧重」，不是 12 个互不相干的岗位。** 但在产品上按 12 张卡并列展示，
因为真实招聘里「C++ 后端 / Java 后端 / Go 后端」是三套不同的 JD 关键词与面试侧重点：

```mermaid
graph LR
  B[backend<br/>通用后端] --> C[cpp<br/>C++ 后端]
  B --> J[java<br/>Java 后端]
  B --> G[go<br/>Go 后端]
  B -.->|共用族：只影响 UI 分组与兜底| B2[backend family]
```

为什么必须有差异、而且差异不能只是关键词：

| 方向 | 面试真正看的 | 内容落点（写进数据的） |
|---|---|---|
| backend（通用） | 服务设计：接口、缓存、一致性、消息队列 | `sections=[intent,projects,skills,education]`；terms 偏「接口/服务发现/异步回调/一致性哈希」 |
| cpp | 语言基本功：内存、并发、网络、编译 | `sections=[intent,education,projects,skills]`（校招先看课程/编译环境）；terms 偏 `epoll/内存池/零拷贝/ASan/CMake`；`sectionTitles.projects='项目经历（造轮子）'` |
| java | 工程体系：JVM、Spring、GC、并发包 | `sections=[intent,internships,projects,skills,education]`（实习放前面）；terms 偏 `JVM/GC/Spring/MyBatis/线程池参数` |
| go | 云原生：goroutine、channel、调度、K8s | `sections=[intent,projects,internships,skills]`；terms 偏 `goroutine/channel/context/K8s/etcd` |

**「95% 相同」的防线**：四个方向里，只有 `summaryLine` 的句式共享（都叫「一句话定位」），
`target / sections / sectionTitles / mustStack / terms / defaultLayout` 全部各自写。
如果只改 terms，测试 `termsJaccard(key1,key2) <= 0.5` 会直接失败。

### 3.3 12 个方向的章节顺序表（这是「结构差异」的核心）

章节词表（新增 3 个，全部**空数据即省略**，不需要用户改 profile 才能用）：

| section key | 标题（默认） | 数据来源 | 没数据时 |
|---|---|---|---|
| `intent` | 求职意向 | 由 `direction.summaryLine` + 画像派生（项目数、主栈、期望城市、毕业年） | 永远有（纯派生） |
| `education` | 教育背景 | `profile.contact.school/major/degree/graduation` | 整节省略 |
| `internships` | 实习经历 | `profile.internships[]`（**可选新字段**） | 整节省略 |
| `projects` | 项目经历 | `profile.projects[]`（现有） | 保留现有「没料就说没料」的提示 |
| `skills` | 技能 | `profile.skills[]`（现有） | 整节省略 |
| `awards` | 奖项 / 竞赛 | `profile.awards[]`（**可选新字段**） | 整节省略 |

| # | key | label / short | sections | 为什么是这个顺序 |
|---|---|---|---|---|
| 1 | `backend` | 后端 / 服务端 · `后端 · 服务端开发` | intent → projects → skills → education | 后端校招第一屏看「做过什么服务」，教育背景一页内能看到就够 |
| 2 | `cpp` | C++ 开发模板 · `C++ · 后端开发` | intent → education → projects → skills | C++ 校招先看学校/课程/编译环境，再看「造轮子」项目 |
| 3 | `java` | Java 开发模板 · `Java · 后端开发` | intent → internships → projects → skills → education | Java 岗最看重「在 Java 体系里实习过」，实习提到最前 |
| 4 | `go` | Go 开发模板 · `Go · 后端开发` | intent → projects → internships → skills | Go/云原生岗看项目与开源，实习做补充 |
| 5 | `llm` | 大模型开发模板 · `大模型 · 应用开发` | projects → intent → skills → education | RAG/Agent 作品就是硬通货，项目必须第一屏 |
| 6 | `agent` | AI Agent 模板 · `AI Agent · 工程` | intent → projects → awards → skills → education | Agent 岗常见「黑客松/开源」加分项，奖项单独一节 |
| 7 | `algorithm` | 算法模板 · `算法 · 机器学习` | awards → projects → intent → education → skills | 算法岗先看论文/竞赛，技能反而最后 |
| 8 | `frontend` | 前端模板 · `前端 · 全栈` | projects → skills → intent → education | 前端看作品集与工程化，技能紧跟作品 |
| 9 | `test` | 测试开发模板 · `测试 · 质量` | intent → skills → projects → education | 测试岗先亮工具链（pytest/JUnit/压测），再看用在哪些项目 |
| 10 | `infra` | 基础架构模板 · `基础架构 · 中间件` | intent → projects → education → skills | 底层造轮子项目最重，教育（OS/编译课程）紧随其后 |
| 11 | `ops`（运维/DevOps） | 运维开发模板 · `运维 · DevOps` | intent → skills → projects → internships | 运维先看 K8s/监控/SLO 技能面板，再看项目落地 |
| 12 | `security` | 安全模板 · `安全 · 攻防/合规` | intent → skills → awards → projects → education | 安全岗看技能与 CTF 战绩，项目排后 |

12 个序列**两两不同**（`sections.join('>')` 唯一），且每行都有 `sectionTitles` 改名：

| 方向 | 章节改名示例 |
|---|---|
| llm | `projects: '研究与项目'`，`skills: '模型与工具'` |
| agent | `projects: 'Agent 作品'`，`awards: '竞赛 / 开源'` |
| algorithm | `awards: '论文与竞赛'`，`projects: '科研项目'` |
| frontend | `projects: '作品集'`，`skills: '技术栈'` |
| test | `skills: '测试工具链'`，`projects: '被测试的系统'` |
| ops | `projects: '运维实践'`，`skills: '平台与工具'` |
| security | `projects: '安全实践'`，`awards: 'CTF / 证书'` |
| cpp / java / go | `projects: '项目经历'`，`skills: '技术栈（主栈 C++/Java/Go）'` |

`intent` 的标题也要分方向写（第一节 9 张卡都是它，标题一样就白搭）：

| 方向 | `sectionTitles.intent` |
|---|---|
| backend / cpp | 求职意向 |
| java / go | 求职定位 |
| llm / agent / algorithm | 自我定位 |
| frontend / test | 一句话介绍 |
| infra / ops / security | 我能做什么 |

> 缩略图能不能「一眼看出不同」全靠这张表：标题文字不同比 bullet 不同更快被眼睛捕捉到。

### 3.4 `matchesTerm` 的修复规则（新增）

```js
/**
 * 词边界：中文按子串；英文按词边界，但**符号结尾的词（C++ / C#）只要求前缀边界**，
 * 否则 C++11 / C++17 / C#12 全部漏匹配（这是加 C++ 方向必踩的坑）。
 */
function termPattern(word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symbolTail = /[^a-z0-9]$/i.test(word);   // C++ / C#
  return symbolTail
    ? new RegExp(`(^|[^a-z0-9])${escaped}`, 'i')                       // 不要求尾部边界
    : new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
}
```

配套：**语言名要写全所有写法**（`terms` 里同时写 `Go` 和 `Golang`、`Java` 与 `JDK`），因为
`JavaScript` 不该算 Java（词边界已挡住：`java` 后接 `s` 不成立），`Reactor` 不该算 React（已有测试钉住）。

---

## 4. 缩略图渲染方案

### 4.1 方案对比

| 方案 | 与真实导出的一致性 | 依赖 | 成本 | 结论 |
|---|---|---|---|---|
| **A. 服务端产 HTML + Shadow DOM + `transform: scale`** | **100%**（同一条 `renderLayout` 代码路径） | 0 | 12 个 shadow root / 首屏 <10ms | **采用** |
| B. 构建期预生成 PNG（无头 Edge 截图） | 100%（截图） | 本机浏览器 + 二进制资产入库 | 48 张 PNG ≈ 1.5MB，改一次版式要重跑，diff 不可读 | 否决（违反零依赖/零构建） |
| C. 手写「迷你版式」HTML（卡片专用 CSS） | ~0%（第二套实现） | 0 | 便宜 | 否决：迟早与真实排版不一致，等于把「预览」变成谎言 |
| D. 48 个 `<iframe srcdoc>` | 100% | 0 | 每帧一个 document（~1MB 内存/帧） | 只用于**单卡大图**，不用于网格 |
| E. 服务端拼一张 sprite 图 / SVG 缩略 | 低 | 0 | — | 否决（文字会糊；中文 SVG 字体依赖系统） |

**为什么 A 是最合适的**：仓库现有 `web/app.js:2229` 已经用 `iframe.srcdoc` 做「我的简历」预览 ——
说明「预览 = 真实渲染」这个思路本地可行；但 12/48 帧 iframe 太重，而 Shadow DOM 同样的 HTML 片段
能**完全隔离 CSS**（`renderLayout` 输出的 `body { ... }`、`@page` 不会污染主页面），不需要改写任何选择器。
`renderLayout` 输出的 CSS 是全局选择器（`body`/`.resume`/`.head`），**直接 innerHTML 到主文档一定出事**，这决定了必须隔离。

### 4.2 服务端要提供什么

`core/resume-layouts.mjs` 加一个纯函数（`renderLayout` 内部改为调用它，输出保持字节级不变）：

```js
export function renderLayoutParts(model, layoutKey = 'clean') {
  // 返回 { layout, css, body }   ← css 与 body 就是现在拼进 <style>/<body> 的那两段
}
export function renderLayout(model, layoutKey, { title }) { /* 拼成完整 HTML，行为不变 */ }
```

`GET /api/resume/thumb` 返回：

```json
{
  "direction": "cpp",
  "layout": "clean",
  "mode": "sample",
  "html": "<style>@page{size:A4;...}</style><div class=\"resume\">...</div>",
  "meta": { "chars": 612, "entries": 7, "estimatePages": 1, "headings": ["求职意向","教育背景","项目经历","技术栈"] }
}
```

`html` = `<style>` + body 片段，**可以直接塞进 shadow root**（`<style>` 在 shadow 内生效）。

### 4.3 前端 DOM 结构

```html
<article class="gcard" data-id="cpp">
  <button class="gcard-thumb" aria-label="预览 C++ 开发模板（简洁单栏）">
    <div class="thumb" aria-hidden="true">          <!-- 裁切框 + 白纸 -->
      <div class="thumb-stage" style="--s:0.2721">  <!-- 793.70 × 1122.52 px 的舞台 -->
        <div class="thumb-host"></div>              <!-- shadow root 挂这里 -->
      </div>
      <span class="thumb-badge">示例</span>
    </div>
  </button>
  <div class="gcard-body">
    <h3 class="gcard-title">C++ 开发模板</h3>
    <p class="gcard-short">C++ · 后端开发</p>
    <div class="gcard-layouts" role="group" aria-label="版式">
      <button class="chip on" aria-pressed="true">简洁单栏</button>
      <button class="chip">居中抬头</button>
      <button class="chip">深色侧栏<span class="chip-warn">投递慎用</span></button>
      <button class="chip">紧凑一页</button>
    </div>
    <p class="gcard-probe">筛的是语言基本功：内存、并发、网络、编译</p>
    <div class="gcard-acts">
      <button class="btn primary">用这个模板</button>
      <button class="mini">预览我的内容</button>
      <span class="pill">已存过</span>  <!-- 已存过/相关 3/12/画像里没料 -->
    </div>
  </div>
</article>
```

CSS 关键量（**A4 换算必须写死，不要依赖浏览器 zoom**）：

```css
/* 210mm × 297mm @96dpi = 793.70px × 1122.52px */
.thumb { width: var(--thumb-w); height: calc(var(--thumb-w) * 1.4142); overflow: hidden;
         position: relative; background: #fff; border: 1px solid var(--rule); contain: strict; }
.thumb-stage { width: 793.70px; height: 1122.52px; transform-origin: 0 0;
               transform: scale(calc(var(--thumb-w) / 793.7)); pointer-events: none; }
```
> `calc()` 不能做「长度 ÷ 长度」，所以 `--s` 由 JS 按常量算出（`0.2721` for `--thumb-w: 216px`）；
> 断点变化时只改 `--thumb-w` 与内联 `--s` 两个值，公式写在 `web/app.js` 的 `THUMB_W` 常量里。

### 4.4 性能：12 张 vs 48 张

| 场景 | shadow root 数 | DOM 节点（估） | CSS 文本 | 首屏耗时（估） |
|---|---|---|---|---|
| 12 张（单卡模式，默认） | 12 | ~1.8k | 4 份不同 CSS × ~4KB | < 10ms |
| 48 张（矩阵模式） | 48 | ~7k | 同上 | 30–60ms，分批注入后 < 20ms |

措施（**不必虚拟化**，48 张也不需要）：
1. **第一批只注入「可见的前 6 张」**，其余在 `requestAnimationFrame` 后分批（每批 6 张）。
2. `IntersectionObserver` 可用时按需注水；**不可用时（含测试环境）退化为全量注入** —— 不依赖它做正确性。
3. `.thumb { contain: strict; }` + `.gcard { content-visibility: auto; contain-intrinsic-size: 216px 306px; }` 跳过离屏排版。
4. 缩略图内容 `pointer-events: none` + `aria-hidden="true"`，不在里面挂事件，不参与 tab 序。
5. **不要**给卡片加 `transition: all`、不要渐变（`test/design-guard.test.mjs` 会直接失败）。
6. `attachShadow` 不存在时（旧 WebView / 测试 DOM shim）→ 退化为 `<iframe srcdoc>` + `loading="lazy"`，功能不丢。

### 4.5 大图预览

点缩略图/「预览」→ 单卡放大面板，用 `iframe.srcdoc`（复用 `.mine-frame` 的模式，新类名 `.gallery-frame`，
高度按 `--thumb-w` 放大到 `width: 100%; height: 78vh`）。理由：单帧成本可接受，且这是用户「认真看」的时刻，
用完整文档（含 `@page`）最接近导出效果。

---

## 5. 示例数据（骨架内容）

### 5.1 为什么必须用「示例画像」而不是用户画像

1. 用户画像只有后端项目时，12 张卡里 8 张是「画像里没有这个方向的项目」→ 缩略图全是警告，模板库毫无说服力；
2. 卡片是**预置骨架**（用户裁决第 2 条），展示的就应该是「一份填好的样子」；
3. 把真实姓名/手机号渲染进 12 张缩略图，用户截个图分享就泄露了。

**结论**：缩略图默认 `mode=sample`（示例画像）；卡上标「示例」水印；「预览我的内容」再按需 `mode=profile`。
两种模式共用同一条 `renderDirectionResume → parseResume → renderLayout` 路径，只有 profile 入参不同。

### 5.2 `core/resume-samples.mjs`

```js
export const SAMPLE_PROFILE = {
  name: '样例同学',
  headline: '示例骨架，套用后会换成你的内容',
  contact: {
    name: '样例同学', email: 'sample@example.com', phone: '13800138000',
    school: '示例大学', major: '计算机科学与技术', degree: '本科',
    graduation: '2028-06', city: '南京',
    links: ['github.com/sample'],
  },
  skills: ['C++17/20','Linux','epoll','多线程','Java','JVM','Spring Boot','Go','goroutine',
           'Kubernetes','Docker','Python','PyTorch','LLM','RAG','Agent','Prompt',
           'MySQL','Redis','Kafka','Vue','React','TypeScript','Pytest','Selenium','JMeter','Git'],
  // 10 个项目：保证 12 个方向每个都能"留得下" 1–2 个
  projects: [
    { name: '轻量 RPC 框架', stack: ['C++','Protobuf'],
      bullets: ['实现服务发现与一致性哈希，异步回调按 request_id 关联',
                '长度前缀协议处理 TCP 粘包，单连接支持并发请求',
                '基于 epoll 的事件循环，10k 连接下 P99 < 8ms'] },
    { name: '线程安全内存池', stack: ['C++'],
      bullets: ['CAS 无锁空闲链表 + 分级 size class，分配耗时下降 42%',
                'ASan 与多线程基准测试覆盖'] },
    { name: '订单交易服务', stack: ['Java','Spring Boot','MySQL'],
      bullets: ['JVM 调优把 Full GC 从 1.2s 降到 180ms',
                '用本地消息表 + 定时补偿解决分布式事务'] },
    { name: '云原生网关', stack: ['Go','Kubernetes'],
      bullets: ['goroutine + channel 实现限流与熔断',
                '按 context 超时串接下游，P99 稳定在 30ms'] },
    { name: '法律文书问答（RAG）', stack: ['Python','PyTorch','向量库'],
      bullets: ['chunk + embedding 召回，人工评测准确率 82%',
                '用 RAG 评测集做回归，幻觉率从 23% 降到 7%'] },
    { name: 'Agent 工具编排', stack: ['Python','LLM'],
      bullets: ['把检索、SQL、网页抓取封装成工具，按意图路由',
                '失败重试与人工接管兜底，任务完成率 91%'] },
    { name: '推荐排序模型', stack: ['PyTorch'],
      bullets: ['特征工程 + 双塔召回，AUC 提升 0.03',
                '离线/线上指标对齐，AB 实验显著'] },
    { name: '岗位信息看板', stack: ['Vue','TypeScript'],
      bullets: ['组件化 + 虚拟列表，万级数据滚动不掉帧',
                '首屏 1.2s 优化到 400ms'] },
    { name: '接口压测平台', stack: ['Pytest','JMeter'],
      bullets: ['用例参数化 + 全链路回归，回归时间从 3h 到 25min',
                '把缺陷按模块聚类，定位时间缩短一半'] },
    { name: 'K8s 发布与监控', stack: ['Kubernetes','Prometheus'],
      bullets: ['灰度发布 + 自动回滚，发布失败率下降 60%',
                '按 SLO 建告警，告警噪音减少 70%'] },
    { name: '代码审计与漏洞复现', stack: ['SAST','CTF'],
      bullets: ['用 SAST 扫出 12 处注入风险并给出修复',
                '复现 OWASP Top10 三类漏洞，产出加固清单'] },
  ],
  internships: [
    { org: '示例科技', role: '服务端开发实习生', period: '2025.07 – 2025.10',
      bullets: ['负责订单查询接口，QPS 从 800 提到 2400'] },
  ],
  awards: [
    { title: '省赛一等奖', org: 'ACM/ICPC 区域赛', year: '2025' },
    { title: '最佳工程奖', org: '校内黑客松', year: '2025' },
  ],
};

/** 某方向的示例 markdown（纯函数、确定性、无 Date/随机）。 */
export function sampleMarkdownForDirection(direction, opts) { ... }
```

**确定性要求**：不读时钟、不用随机、不读文件 → 两次调用字节相等（测试会断言），
这样缩略图不会每次刷新都「内容微变」，也让截图对比有意义。

### 5.3 缩略图必须落在「一页」内

`GET .../thumb` 返回 `meta.estimatePages`（沿用 `core/resume-layouts.mjs` 里 `recommendLayout` 的启发式：
`entries >= 6 || chars > 1400` → 估算 2 页），卡片上超页时给一行「1 页装不下，可选『紧凑一页』」。
示例画像的字数控制在 **500–900 字**（低于 1 页），12 个方向各自的项目/章节不同 → 缩略图肉眼可辨。

---

## 6. 交互与 API 契约

### 6.1 页面结构（替换现有「方向简历」区块）

```
简历页
├── ① 模板库（本次新增，替代旧 tpl-list）
│   ├── 工具行：搜索框（按名称/标签，120ms 防抖）+「全部 / 12 个方向」chip 行（带数量）
│   ├── 卡片网格（12 张，`.gallery-grid`，窄屏 1 列 → 宽屏 3 列）
│   └── 空态：搜不到时的「没有匹配的模板」+ 清空
├── ② 单卡详情（内联展开，不弹窗）：大图预览 / 版式切换 / 用这个模板 / 预览我的内容 / 编辑 / 重新生成
├── ③ 我的简历（保留）
├── ④ 导入 JD（保留）
└── ⑤ 对比诊断（保留）
```

### 6.2 搜索与筛选（纯前端，12 条数据不需要 API）

- 搜索匹配：`label / short / target / focus / searchTags[] / keywords`，小写子串；中文不切词，超长 query 截到 40 字。
- 标签行：12 个 chip + 「全部」。chip 上的数量 = **该方向当前的卡片数**：
  - 单卡模式恒为 1 → 数量没信息量，**改为显示该方向的版式数（4）**，鼠标悬停给「4 种版式」；
  - 矩阵模式 = 4。
  - 若用户更想看「我的画像里有多少这个词方向的东西」→ 那用 `readiness.hits/total`（已有同款 `相关 3/12` pill），放在卡片上而不是 chip 上。
- 筛选与搜索**叠加**；结果为空时给一句「12 个方向都没有匹配「xxx」」+ 清空按钮。
- 筛选状态放模块变量（`galleryQuery` / `galleryDirection` / `galleryView`），**不用 URL hash**（现有应用也没有路由状态，保持一致；深链需求见 §12 R5）。

### 6.3 「用这个模板」的流程

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant W as web/app.js
  participant S as server.mjs
  participant T as core/resume-templates.mjs
  participant L as core/resume-layouts.mjs
  participant R as core/resume-store.mjs

  U->>W: 点「用这个模板」（卡上已选 layout）
  W->>S: POST /api/resume/apply {direction:'cpp', layout:'clean'}
  S->>S: readProfileJson(dataDir)  // 没有画像 → 400
  S->>T: renderDirectionResume(profile, direction)
  T-->>S: {markdown, keptProjects, bullets, notice}
  S->>L: findLayout(layout)  // 老 key 自动映射，非法回落 clean
  S->>R: addResume(dataDir, {title, markdown, layout, source:'template', importedFrom:'template:cpp.clean'})
  alt 到 5 份上限
    R-->>S: throw ResumeLimitError {limit, oldest}
    S-->>W: 409 {error, limit, oldest}
    W->>U: 红字提示「最多 5 份」+ 定位到「我的简历」并高亮该删的那份
  else 成功
    R-->>S: resume
    S-->>W: 200 {resume, used, limit, warnings}
    W->>W: mineState = await loadMine(); mineEditing = {id,title,markdown,layout}
    W->>U: 展开编辑器并滚动到它（focus 标题输入框）
  end
```

**为什么不再让网页自己 POST `/api/resume/mine`**：
- 网页要么自己拼 markdown（违反「web 不许有业务逻辑」），要么先拉 `/api/resume/templates` 再抄一段（多一跳、且拿到的是可能过期的 `templates.json`）；
- `apply` 只有一个写入口，错误码集中，测试好写。

### 6.4 端点清单

| 方法 | 路径 | 说明 | 写盘 |
|---|---|---|---|
| GET | `/api/resume/gallery` | 模板库清单 + 元信息 +（默认）12 张缩略 HTML | 否 |
| GET | `/api/resume/thumb` | 单张缩略（换版式 / 预览我的内容 / 矩阵模式按需加载） | 否 |
| POST | `/api/resume/apply` | 套用模板 → 存进「我的简历」 | 是（`addResume`） |
| GET/POST | `/api/resume/templates` | **保留不动**（方向草稿：手改/重新生成/编辑态仍用） | 是（既有） |

#### `GET /api/resume/gallery[?thumbs=0][?layout=<key>][?view=matrix]`

```json
{
  "profileReady": true,
  "generatedAt": "2026-12-05T12:00:00.000Z",
  "view": "direction",
  "count": 12,
  "layouts": [{ "key": "clean", "label": "简洁单栏", "atsSafe": true, "columns": 1 }],
  "directions": [{
    "id": "cpp",
    "key": "cpp",
    "family": "backend",
    "groupLabel": "后端",
    "label": "C++ 开发模板",
    "short": "C++ · 后端开发",
    "probe": "筛的是语言基本功：内存、并发、网络、编译",
    "target": "C++ 后端开发工程师",
    "defaultLayout": "clean",
    "layout": "clean",
    "layouts": ["clean", "modern", "sidebar", "onepage"],
    "searchTags": ["C++", "后端", "Linux", "C++11"],
    "sections": ["intent", "education", "projects", "skills"],
    "readiness": { "hits": 4, "total": 12, "ready": true, "notice": "" },
    "stored": { "edited": false, "stale": false, "updatedAt": "2026-12-05T11:00:00.000Z" }
  }],
  "thumbs": {
    "cpp": { "html": "<style>…</style><div class=\"resume\">…</div>", "layout": "clean",
             "chars": 612, "entries": 7, "estimatePages": 1,
             "headings": ["求职意向", "教育背景", "项目经历", "技术栈"] }
  }
}
```

- `view=matrix` 时 `count=48`，`directions[]` 每项变成一张（去重后的）卡：`id` 为 `"cpp.clean"`，`thumbs` 的 key 同 `id`，
  且默认 **不带 html**（由前端逐张 `thumb` 按需拉，避免 48×9KB 一次性下发）。
- `thumbs=0` 强制不带 html（测试/低带宽用）。
- `readiness` 来自 `buildTemplate(profile, key).relevance`（现成逻辑，无新算法）；`profileReady=false` 时 `readiness=null`。
- `stored` 来自 `readTemplates(dataDir)`（**只读**），让卡片显示「你改过这份」。

#### `GET /api/resume/thumb?direction=cpp&layout=clean&mode=sample|profile`

| 状态 | 含义 |
|---|---|
| 200 | `{direction, layout, mode, html, meta:{chars,entries,estimatePages,headings}, fallback}` |
| 400 | `未知方向：xxx` / `mode=profile 但还没有画像`（此时不回退到 sample，避免用户以为看到的是自己的） |
| 404 | 不会用（layout 非法一律 `findLayout` 回落 + `fallback:true`，`warnings:['版式 xxx 不认识，已回落 clean']`） |

#### `POST /api/resume/apply`

```json
// 请求
{ "direction": "cpp", "layout": "clean", "title": "C++ 开发（示例）" }
// 200
{ "resume": { "id": "r_xxx", "title": "C++ 开发", "markdown": "# 样例同学…", "layout": "clean" },
  "used": 2, "limit": 5,
  "warnings": ["画像里没有「C++」相关的项目，生成的是空骨架 —— 补一个项目再套用"] }
// 400
{ "error": "没有这个简历方向：xxx" }            // 未知方向
{ "error": "还没有画像：终端里跑 jobdesk profile init，或先在简历页填一份" }  // 无画像
// 409
{ "error": "最多只能存 5 份简历……", "limit": 5, "oldest": { "id": "r_a", "title": "旧版", "updatedAt": "…" } }
```

- `title` 缺省 = `direction.label`（去掉「模板」二字，如「C++ 开发」）；
- `source: 'template'`，`importedFrom: 'template:<direction>.<layout>'`（`mine-row` 会显示「来自 …」，可追溯）；
- `warnings` 直接把 `renderDirectionResume` 的 `notice` 透出 —— 「没料就说没料」这条原则不能因为换成卡片就丢了。

### 6.5 `GALLERY_MODE`（矩阵开关）

```js
// web/app.js（或由 gallery API 的 view 参数驱动，二者等价；推荐 API 驱动，前端不写死）
const GALLERY_MODE = 'direction';   // 'direction' | 'matrix'
```
切换只影响：网格里渲染几项、卡片是不是带 `layoutOptions`、`thumbs` 的 key 规则。
**数据、API、测试都不变** —— 用户在 §12 R1 改主意时成本≈1 小时。

---

## 7. 文件清单与任务分解

### 7.1 文件清单（按实现顺序）

| # | 文件 | 新增/修改 | 说明 |
|---|---|---|---|
| 1 | `core/resume-templates.mjs` | 改 | 12 个方向 + `family/order/probe/short/mustStack/sectionTitles/summaryLine/searchTags/defaultLayout`；3 个新章节构造器（`intent`/`internships`/`awards`）+ `sectionTitles` 生效；`matchesTerm` 符号结尾修复；导出 `RESUME_DIRECTION_FAMILIES`、`resolveDirection`、`structuralSignature` |
| 2 | `core/resume-samples.mjs` | 新 | `SAMPLE_PROFILE` + `sampleMarkdownForDirection()`（确定性、无 IO） |
| 3 | `core/resume-layouts.mjs` | 改 | 新增 `renderLayoutParts()`；`renderLayout()` 改为调用它（输出不变） |
| 4 | `core/resume-gallery.mjs` | 新 | `buildGallery({directions, layouts, profile, stored, view, withThumbs})` / `buildThumb({direction, layout, mode, profile})` / `applyTemplate({profile, directionKey, layout})` —— 全纯函数 |
| 5 | `server.mjs` | 改 | 3 个端点（gallery/thumb/apply）；`apply` 复用 `addResume` 与 `ResumeLimitError` 分支；`/api/resume/templates` 一字不动 |
| 6 | `web/app.js` | 改 | `gallery` 状态与加载；`renderGallery()`（搜索/标签/网格/卡内版式/空态/错误态）；缩略图注水（shadow → iframe 降级）；`apply` 后的编辑态跳转；`renderResume()` 去掉 aiStatus 前置 |
| 7 | `web/styles.css` | 改 | `.gallery-search`（复用 `.search`）、`.gallery-chips`（复用 `.chip` + `.chip-count`）、`.gallery-grid`、`.gcard`、`.thumb`、`.thumb-stage`、`.gcard-layouts`、`.gallery-frame`；窄屏断点 |
| 8 | `test/dom-shim.mjs` | 改 | 最小 `attachShadow`（返回可 `appendChild` 的节点）+ `IntersectionObserver` stub + `requestIdleCallback` |
| 9 | `test/resume-templates.test.mjs` | 改 | 12 方向一致性 + 顺序唯一 + 结构签名 + 词边界（`C++11`/`JavaScript`/`Golang`/`Reactor`） |
| 10 | `test/resume-gallery.test.mjs` | 新 | 48 组合渲染、thumb 契约、确定性、profile/sample 降级、apply 纯函数 |
| 11 | `test/resume-gallery-api.test.mjs` | 新 | 3 端点状态码/字段、409、400、GET 不落盘 |
| 12 | `test/web-render.test.mjs` | 改 | gallery 冒烟：12 卡、搜索、chip、套用（POST 断言）、上限 409、无画像空态 |
| 13 | `test/design-guard.test.mjs` | 改 | 缩略图 a11y：`aria-hidden` + `pointer-events: none`；继续禁止渐变/`transition: all` |
| 14 | `build/probes/gen-gallery-page.mjs` | 新 | 生成 12×4 静态对照页（人眼验收用），替换坏掉的 `make-gallery.mjs` |
| 15 | `README.md` | 改 | 简历页说明：6 方向 → 12 方向 + 模板库；`docs/DESIGN-resume-gallery.md` 指向 |

**不改**：`core/resume-store.mjs`（上限 5 不动）、`core/resume.mjs`、`core/profile.mjs`、`web/index.html`、`web/sw.js`（shell 是 network-first，不需要 bump）。

### 7.2 任务分解（5 个任务，按依赖排序）

> 硬约束：≤5 个任务、每任务 ≥3 个文件、T01 必为基础设施（本项目已有基础设施，T01 改为「数据层地基」）。

| Task | 名称 | 文件 | 依赖 | 优先级 | 验收标准 |
|---|---|---|---|---|---|
| **T01** | 方向数据层：12 方向 + 示例骨架 | `core/resume-templates.mjs`、`core/resume-samples.mjs`、`test/resume-templates.test.mjs` | — | P0 | ① `RESUME_DIRECTIONS.length === 12`，key/target 唯一；② 12 个 `sections` 序列两两不同，每条带 `probe`/`summaryLine`/`sectionTitles`；③ `sampleMarkdownForDirection` 对 12 个方向都产出「2–4 个章节、500–900 字、含该方向 target」的 markdown，两两不同，且**第一节的显示标题至少有 4 种写法**（见 §3.3）；④ `C++11`/`C++17` 命中、`JavaScript` 不命中 Java、`Golang` 命中 Go、`Reactor` 不命中 React；⑤ 现有 6 个 key 的 `templates.json` 兼容（`findDirection('backend')` 仍返回对象，手改内容不被覆盖） |
| **T02** | 渲染层：gallery/thumb/apply 纯函数 | `core/resume-gallery.mjs`、`core/resume-layouts.mjs`、`test/resume-gallery.test.mjs` | T01 | P0 | ① `renderLayoutParts()` 与 `renderLayout()` 输出一致（把 `renderLayout` 的输出拆开再拼回，字节相等）；② 12 方向 × 4 版式 = 48 组合 `buildThumb` 全部 200/不抛，html 含 `@page` 与 `<style>`；③ 两次调用字节相等（确定性）；④ `mode=profile` 用夹具画像、无画像抛明确错误；⑤ `applyTemplate` 返回 markdown + warnings，不写盘 |
| **T03** | API 层：三个端点 + 校验 | `server.mjs`、`test/resume-gallery-api.test.mjs` | T02 | P0 | ① `GET /api/resume/gallery` 12 项、`thumbs` 12 个、`?view=matrix` 48 项且默认不带 html；② `GET /api/resume/thumb` 未知方向 400、layout 非法回落 + `fallback:true`、`mode=profile` 无画像 400；③ `POST /api/resume/apply` 生成并落库（`used` 递增、`source=template`、`importedFrom` 正确），第 6 次 409 且带 `oldest`；④ **两个 GET 端点零写盘**（对比调用前后目录 mtime/文件列表）；⑤ `/api/resume/templates` 行为一字不变（既有测试全绿） |
| **T04** | 网页：模板库界面 | `web/app.js`、`web/styles.css`、`test/dom-shim.mjs`、`test/web-render.test.mjs` | T03 | P0 | ① 12 张卡渲染，`aria-label` 齐、缩略图 `aria-hidden` + `pointer-events:none`；② 搜索 120ms 防抖，输入「C++」只剩 C++ 卡，输入乱码出空态 + 清空；③ 点 chip 只显示该方向；④ 卡内换版式触发一次 `GET /api/resume/thumb` 并替换阴影内容；⑤ 「用这个模板」发 `POST /api/resume/apply` 且成功后进入编辑态（`textarea` 出现、标题被 focus）；⑥ 409 时红字 + 定位「我的简历」；⑦ 无画像时卡可见但「用这个模板」禁用并有提示；⑧ `attachShadow` 不存在时走 iframe 分支（测试里删掉 attachShadow 跑同一套断言） |
| **T05** | 集成验收：回归 + 视觉探针 + 文档 | `build/probes/gen-gallery-page.mjs`、`test/design-guard.test.mjs`、`README.md` | T04 | P0/P1 | ① `npm test` 全绿（含既有 `resume-mine`/`web-render`/`design-guard`）；② `npm run audit:overflow`（resume 视图，7 个宽度）无新增溢出；③ `gen-gallery-page.mjs` 产出 48 张对照页，人眼确认 12 方向「标题+顺序+首屏」三者可辨；④ README 与设计文档一致；⑤ 无 npm 依赖新增（`package.json` 无变化） |

**禁止**：把 48 张卡的文案写成 48 份静态内容（必须由「方向 × 版式」组合生成）；把缩略图 CSS 手写第二套（必须走 `renderLayout`）。

---

## 8. 测试策略（对应「全面测试无 bug 再提交」）

### 8.1 分层测试矩阵

| 层 | 文件 | 关键断言 |
|---|---|---|
| 纯数据 | `test/resume-templates.test.mjs` | 12 项完整性、key/target/sections 唯一、`terms` 两两 Jaccard ≤ 0.5、`probe` 非空、词边界 4 个钉子、旧 6 key 兼容 |
| 纯数据 | `test/resume-gallery.test.mjs` | 48 组合渲染、html 结构（`<style>` + `@page` + 有 `<section>`）、`estimatePages`、确定性、sample/profile 双模式、无画像报错 |
| 纯数据 | `test/resume-layouts.test.mjs`（改） | `renderLayoutParts` + 拼回 === `renderLayout`（防重构走形） |
| HTTP | `test/resume-gallery-api.test.mjs` | 3 端点状态码/字段、409 detail、GET 零写盘、matrix/thumbs 参数 |
| 存储 | `test/resume-mine.test.mjs`（改） | 通过 `apply` 连存 6 次 → 第 6 次 409；`layout` 非法回落 |
| 网页 | `test/web-render.test.mjs`（改） | 12 卡、搜索、chip、换版式、套用 POST、409、空态、无 attachShadow 降级 |
| 静态纪律 | `test/design-guard.test.mjs`（改） | 无渐变 / 无 `transition: all` / 缩略图 `aria-hidden` + `pointer-events:none` |

### 8.2 「12 个方向真的不一样」怎么被机器守住

```js
// core/resume-templates.mjs 导出，测试直接用
export function structuralSignature(direction) {
  const titles = direction.sections.map((key) => direction.sectionTitles?.[key] ?? DEFAULT_TITLES[key]);
  return `${direction.target}|${titles.join('>')}|${direction.mustStack[0]}|${direction.defaultLayout}`;
}
```
- `new Set(12 个 signature).size === 12`；
- `new Set(12 个 sections.join('>')).size === 12`；
- 12 份 sample markdown 的「二级标题序列」两两不同（在 T01 就能跑）。

这三条任意一条挂掉，就说明「又写成 94% 相同」了 —— 这是本次最该守住的回归。

### 8.3 视觉/布局冒烟（真实浏览器）

1. `node build/probes/gen-gallery-page.mjs` → 生成 `build/probes/gallery-12x4.html`（48 张 A4 卡，与人眼无关的断言先在这上面跑）。
   可选 `--shot`：用 walk 已就绪的 Edge 无头截图（同 `scripts/audit-overflow.mjs` 的 `--headless=new` 起法，
   `msedge.exe` 路径那里已写死 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）。
2. `npm run audit:overflow`（需先 `npm start`；探针会在 375/480/768/900/1024/1440/1920 七个宽度下扫 `resume` 视图）——
   **卡片网格是最容易撑破容器的组件**（缩略图舞台是 793.7px 的固定宽，必须被 `.thumb{overflow:hidden}` 裁住）。
3. 手工验收 10 项：
   ① 12 张卡首屏可见；② 每张卡能看到「示例」水印；③ 搜索「C++」只剩 1 张；④ 点「全部」恢复 12；
   ⑤ 卡内切 `sidebar` 缩略图变深色侧栏 + 出现「投递慎用」；⑥ 大图预览可滚动看完整一页；
   ⑦ 「用这个模板」→ 编辑器打开、内容与「预览我的内容」一致；⑧ 连点 6 次到 409，提示能点回「我的简历」；
   ⑨ 未配模型时模板库照常可用；⑩ 未填画像时卡在、按钮禁用、提示怎么补画像。

### 8.4 提交前 gate（一条命令）

```
npm test                 # node --test，全部单测 + 网页冒烟
npm run audit:overflow   # 真实浏览器，7 宽度 × resume
node build/probes/gen-gallery-page.mjs   # 48 张对照页生成成功
```
外加：`git status` 确认没有 `data/` 改动被带进提交（`data/` 已 gitignore，但 `build/probes/` 未忽略）。

---

## 9. 类图

见 `docs/class-diagram-resume-gallery.mermaid`（同内容内联如下）：

```mermaid
classDiagram
  class ResumeDirection {
    +string key
    +string family
    +number order
    +string label
    +string short
    +string probe
    +string target
    +string focus
    +string keywords
    +string[] terms
    +string[] mustStack
    +string[] sections
    +object sectionTitles
    +string summaryLine
    +string[] searchTags
    +string defaultLayout
    +resolveDirection(key) ResumeDirection
    +structuralSignature() string
  }

  class DirectionFamily {
    +string key
    +string label
    +string defaultLayout
    +string[] fallbackSections
  }

  class SampleProfile {
    +string name
    +Contact contact
    +string[] skills
    +Project[] projects
    +Internship[] internships
    +Award[] awards
    +sampleMarkdownForDirection(direction) string
  }

  class ResumeTemplate {
    +string id
    +string direction
    +string name
    +string target
    +string markdown
    +number bullets
    +object relevance
    +string notice
    +boolean edited
    +boolean stale
    +buildTemplate(profile, directionKey) ResumeTemplate
    +buildAllTemplates(profile) ResumeTemplate[]
    +mergeTemplates(existing, generated) ResumeTemplate[]
  }

  class ResumeRender {
    +object parseResume(markdown) ResumeModel
    +object renderLayoutParts(model, layoutKey) RenderParts
    +string renderLayout(model, layoutKey, title) string
    +object recommendLayout(model) LayoutPick
    +Layout[] RESUME_LAYOUTS
    +Layout findLayout(key) Layout
  }

  class GalleryService {
    +object buildGallery(input) GalleryPayload
    +object buildThumb(input) ThumbPayload
    +object applyTemplate(input) ApplyPayload
  }

  class GalleryPayload {
    +boolean profileReady
    +string view
    +DirectionCard[] directions
    +Layout[] layouts
    +Map~string,Thumb~ thumbs
  }

  class DirectionCard {
    +string id
    +string key
    +string label
    +string short
    +string probe
    +string target
    +string layout
    +string[] layouts
    +object readiness
    +object stored
  }

  class ThumbPayload {
    +string direction
    +string layout
    +string mode
    +string html
    +object meta
    +boolean fallback
  }

  class ResumeStore {
    +number MAX_RESUMES
    +readMine(dataDir) Store
    +addResume(dataDir, input) Resume
    +updateResume(dataDir, id, patch) Resume
    +removeResume(dataDir, id) Resume
    +findResume(dataDir, id) Resume
  }

  class Server {
    +startServer(opts) ServerHandle
    +getGallery()
    +getThumb()
    +postApply()
    +templates()
  }

  ResumeDirection --> DirectionFamily : family 分组（不继承内容）
  ResumeDirection --> SampleProfile : 缩略图内容来源
  SampleProfile --> ResumeRender : renderDirectionResume → parseResume
  ResumeTemplate --> ResumeRender : markdown 由 renderDirectionResume 产出
  GalleryService --> ResumeDirection : 读 12 个方向
  GalleryService --> SampleProfile : mode=sample
  GalleryService --> ResumeTemplate : readiness / stored
  GalleryService --> ResumeRender : renderLayoutParts
  GalleryService --> GalleryPayload : 产出
  GalleryPayload --> DirectionCard
  GalleryPayload --> ThumbPayload
  Server --> GalleryService
  Server --> ResumeStore : apply 唯一写入口
  Server --> ResumeDirection : /api/resume/templates
```

## 10. 时序图

见 `docs/sequence-diagram-resume-gallery.mermaid`（同内容内联如下）：

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant W as web/app.js
  participant S as server.mjs
  participant G as core/resume-gallery.mjs
  participant T as core/resume-templates.mjs
  participant L as core/resume-layouts.mjs
  participant M as core/resume-store.mjs

  rect rgb(245, 243, 238)
  Note over U,M: ① 进入简历页，拉模板库
  U->>W: 点「简历」
  W->>S: GET /api/resume/gallery
  S->>S: readProfileJson / readTemplates（只读）
  S->>G: buildGallery({directions, layouts, profile, stored, view:'direction', withThumbs:true})
  loop 12 个方向
    G->>T: resolveDirection(key)
    G->>G: sampleMarkdownForDirection(direction)
    G->>L: parseResume → renderLayoutParts(model, defaultLayout)
    G->>T: buildTemplate(profile, key) → readiness
  end
  G-->>S: {directions[12], thumbs{12}, layouts[4], profileReady}
  S-->>W: 200 JSON
  W->>W: 渲染搜索框 + 12 chip + 网格
  W->>W: 分批注入 shadow root（前 6 立即，其余 rAF）
  W->>U: 12 张 A4 缩略卡（示例骨架）
  end

  rect rgb(248, 246, 243)
  Note over U,M: ② 搜索 / 筛选（纯前端，不打 API）
  U->>W: 输入「C++」
  W->>W: 120ms 防抖 → 匹配 label/short/target/searchTags
  W->>U: 只剩 C++ 卡（或空态 + 清空）
  U->>W: 点 chip「算法」
  W->>U: 只显示算法卡
  end

  rect rgb(245, 243, 238)
  Note over U,M: ③ 卡内换版式
  U->>W: 点 sidebar chip
  W->>S: GET /api/resume/thumb?direction=cpp&layout=sidebar
  S->>G: buildThumb({direction, layout, mode:'sample'})
  G->>T: renderDirectionResume(sampleProfile, direction)
  G->>L: parseResume → renderLayoutParts(model, 'sidebar')
  G-->>S: {html, meta{estimatePages, headings}}
  S-->>W: 200 JSON
  W->>W: 替换该卡 shadow root 内容（其他卡不动）
  W->>U: 缩略图换成深色侧栏 + 「投递慎用」提醒
  end

  rect rgb(248, 246, 243)
  Note over U,M: ④ 用这个模板
  U->>W: 点「用这个模板」
  W->>S: POST /api/resume/apply {direction:'cpp', layout:'sidebar'}
  S->>S: readProfileJson（缺 → 400）
  S->>G: applyTemplate({profile, directionKey, layout})
  G->>T: renderDirectionResume(profile, direction)
  T-->>G: {markdown, notice}
  G->>L: findLayout(layout)（非法回落 clean + warning）
  G-->>S: {markdown, title, layout, warnings}
  S->>M: addResume(dataDir, {title, markdown, layout, source:'template'})
  alt 已到 5 份
    M-->>S: ResumeLimitError{limit, oldest}
    S-->>W: 409 {error, limit, oldest}
    W->>U: 红字 + 定位「我的简历」并高亮该删的
  else 成功
    M-->>S: resume
    S-->>W: 200 {resume, used, limit, warnings}
    W->>W: mineState=loadMine(); mineEditing={id,title,markdown,layout}
    W->>U: 展开编辑器（focus 标题），warnings 以提示条显示
  end
  end

  rect rgb(245, 243, 238)
  Note over U,M: ⑤ 预览我的内容（可选）
  U->>W: 点「预览我的内容」
  W->>S: GET /api/resume/thumb?direction=cpp&layout=sidebar&mode=profile
  alt 没有画像
    S-->>W: 400 还没有画像（不回退 sample）
    W->>U: 提示先补画像
  else 有画像
    S-->>W: 200 {html, meta}
    W->>U: 大图面板（iframe srcdoc）
  end
  end
```

---

## 11. 共享约定（给实现工程师）

```
- JSON 响应：直接对象；错误一律 { error: '人话' } + 合适状态码（本仓库不用 {code,data,message} 信封）
- 时间：ISO 8601 UTC 字符串；展示层 slice(0,10) / replace('T',' ')（沿用现有写法）
- 模板 id：单卡模式 = direction.key；矩阵模式 = `${direction.key}.${layout.key}`；layout 一律先过 findLayout（老 key 自动映射）
- key 命名：^[a-z][a-z0-9-]*$；简历方向 key 与 core/direction.mjs（岗位方向）是两套命名空间，不互相索引
- 缩略图尺寸：A4 = 793.70 × 1122.52 px，卡宽 216px → scale 0.2721；常量写在 web/app.js 的 THUMB_W/A4_W，样式只读 var
- 颜色：只用 web/styles.css 既有 token（--paper/--ink/--rule/--seal），不新增强调色、不用渐变
- 字体：中文走 --sans / --serif；缩略图内部字体由 renderLayout 自带 CSS 决定，不继承主页面
- 文案：不用「中点」拼接元信息（design-guard 有 join(' · ') 断言）；卡片副标用全角空格或独立 span
- core/ 纯函数：不 import node:fs / http；IO 只在 server.mjs 与 bin/
- 写盘只有一处：POST /api/resume/apply → addResume；两个 GET 端点零写盘
- 零依赖：不新增 npm 包、不加构建步骤、不引入构建期截图工具
```

---

## 12. 风险与待确认（不自行拍板）

| # | 待确认 | 选项 | 我的建议 |
|---|---|---|---|
| **R1** | 卡片到底是 12 张还是 48 张 | A 12 张 + 卡内换版式（默认）/ B 48 张并列（`GALLERY_MODE='matrix'`） | A。理由见 §2.2；B 保留为开关，改主意成本 ≈1h。**需用户确认** |
| **R2** | 「后端 / C++ / Java / Go」四张卡并列是否会让用户困惑 | ① 并列 12 张（当前设计，卡副标写「C++ · 后端开发」）② chip 行按族分组（后端族 4 个连排、组间留白）③ 只留 backend，语言做成筛选 | ①②都做（并列 + 视觉分组），信息不丢；③ 会让「12 个方向」缩水 |
| **R3** | 「我的简历」上限 5 份 vs 12 个模板 | ① 保持 5 份（撞墙就引导删）② 提到 12 或不限量 ③ 模板套用不占配额 | ①先做（不改存储语义，最小风险）；②③涉及 `resume-store` 语义变更，需产品拍板 |
| **R4** | 画像里没有该方向素材时，卡还能不能套用 | ① 禁用「用这个模板」+ 提示补项目 ② 允许，但生成空骨架并给 notice | ②（允许但明说没料）——与现有「宁可短而诚实，也不给假简历」原则一致；禁用会让人觉得模板坏了。**需用户确认** |
| **R5** | 是否需要 URL 深链（`#/resume?direction=cpp&layout=modern`） | ① 不做（现有应用无路由状态）② 做 hash 状态 | ①；如果用户要「把某个模板发给同学」再加 |
| **R6** | `profile.internships` / `profile.awards` 两个新可选字段 | ① 只读，不写（用户没写就省略章节）② 同时改 `jobdesk profile init` 模板带注释示例 | ① 必做；② 建议做（P2），否则用户不知道能填 |
| **R7** | 搜索要不要拼音/别名（搜「后端」也要出 cpp/java/go） | ① 子串 + `searchTags` 里手写别名 ② 拼音库（**违反零依赖**） | ①：给 cpp/java/go 的 `searchTags` 加「后端/服务端」即可 |
| **R8** | 缩略图要不要支持「打印/导出成一张预览图」 | ① 不做 ② 用 canvas 截图（跨域/shadow 都麻烦） | ①；用户要分享就用「导出 PDF」 |
| **R9** | `sidebar` 版式 ATS 不安全，套用时是否拦截 | ① 允许 + 黄标「投递慎用」② 拦截 | ①（`RESUME_LAYOUTS[].atsSafe` 已有此语义，`mine-row` 也在用） |
| **R10** | 12 个方向里 `ops`/`security` 的画像素材通常为空 | ① 照常出卡（缩略图用示例）② 这两个方向延后 | ①；空素材在卡片上显示「画像里没料」，正好提示用户补项目 |
| **R11** | 要不要顺手删掉坏掉的 `build/probes/make-gallery.mjs` | ① 删（已被 `gen-gallery-page.mjs` 取代）② 修 | ①；但它被 git 跟踪，删除要单独 commit 说明 |
| **R12** | `GET /api/resume/templates` 的写副作用要不要一起修（改为只读 + 显式 `POST /refresh`） | ① 本次不动（避免扩大范围）② 一起修 | ①；但要在 README 记一笔「已知副作用」，别让下一个人以为 GET 是纯的 |
