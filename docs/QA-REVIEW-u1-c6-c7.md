# QA 独立复核：U1 面试备战包 / C6 产物体积三项红线 / C7① 迁移失败页

> 复核基准：**HEAD `45039da`**（`45039da7c1a68cfb7eb67e0a0010c4d47661ca53`）
> 复核人：qa-u1　复核方式：指定文件跑测试 + 变异测试 + 从源码抽取判定逻辑取证
>
> **工作区前提**：`app/src/App.tsx`(M)、`app/src/store/undo.ts`(A)、`app/src/store/performUndo.ts`(A)
> 是另一位工程师在飞的 Undo 重构，全程**未触碰**。本复核**没有**跑全量 `npm test`、**没有**跑
> `npm run typecheck`、**没有** `git stash/checkout/restore`。只按指定文件跑三个待复核模块的测试，
> 它们都不 import `App.tsx`。所有变异改完均已还原，`git diff` 为空（见文末）。

## 结论总表

| 模块 | 结论 | 依据（测试条数 + 变异） |
|---|---|---|
| **U1 面试备战包**（`lib/prepPack.ts` + `DetailDrawer.tsx` InterviewCard） | **通过** | 27 条测试全绿（prepPack 20 + DetailDrawer.prepPack 4 + MigrationFailPage 3 里的迁移部分单列）+ 另写 4 条临时断言（三档合计 12 条/单调/幂等/边界）全绿；**U1 变异 2 处**均精确命中 |
| **C6 产物体积三项红线**（`scripts/check-bundle.mjs`） | **通过** | 从源码抽 `countCjk`/`SUB_LIMITS` 实跑：三项「等于不红、超 1 字节红」方向正确，中文只认 U+4E00–9FFF；实测三项全绿（见下） |
| **C7① 迁移失败页**（`components/MigrationFailPage.tsx`） | **通过** | 3 条测试全绿；**C7① 变异 2 处**均精确命中；确认 too-new 段有独立判据、版本号取自共享常量、`<a>` 为纯静态链接、无任何 fetch |

**是否发现真问题：没有发现功能缺陷。** 三件事的产品承诺都成立。唯一需要如实登记的是测量口径的
限制（见「没覆盖到的」）——实测体积数字来自**既有 `dist/index.html` 产物**，不是 HEAD 源码现构建。

---

## U1 面试备战包

### 现有测试跑了什么（`src/lib/prepPack.test.ts` 20 条 + `src/components/DetailDrawer.prepPack.test.tsx` 4 条）

任务书说 prepPack.test.ts「19 条」，实测**是 20 条**（`it` 计数）。`npx vitest run` 三文件结果：
`prepPack.test.ts 20 ✓｜MigrationFailPage.test.tsx 3 ✓｜DetailDrawer.prepPack.test.tsx 4 ✓`，27/27 通过。

任务书点名的 6 条产品承诺，逐条对到测试/实测：

| # | 承诺 | 谁证明的 | 结论 |
|---|---|---|---|
| 1 | 料够就全给，不偷偷 slice | **我另写的临时断言**「三档各 4 条 = 12 条全部列出」`expect(pack).toHaveLength(12)` | ✓ 通过（12 条全给，kinds 恰为 rootCause4/company4/due4，题干 12 个两两不同） |
| 2 | 同时命中①②归①且只一次、source 是① | 现有 `★ 每种交错只出现一次，来源取优先级更高的那档`（算法题A：kind=`rootCause`，source=`上次挂在「算法」·写过忘了`） | ✓ 通过 |
| 3 | 优先级单调（①>②>③） | 现有 `★ 三档顺序不可交换` + `buildSampleDB` 里对 `ranks` 做 `toEqual([...].sort())`；**我另写**「12 条组合库 ranks 单调 + 首 4 条全① 末 4 条全③」 | ✓ 通过 |
| 4 | 点一次才写库；重复点不产生两条 | 现有 `已在清单里 → added:false` 单测 + DetailDrawer「点一次」组件测试；**我另写**「连续调 `withSuggestedPrepItem` 两次只产生 1 条、且入参数组不就地修改（纯函数）」 | ✓ 通过 |
| 5 | 无 `rootCause` 的题不进①档 | 现有 `挂过但没写 rootCause 的题不进第 1 档` | ✓ 通过（并被变异 U1-M1 反证，见下） |
| 6 | 不在「即将到来」窗口内 → 面板不渲染 | 现有 `isUpcomingInterview` 5 分支 + DetailDrawer「已经开始的/已有结果的面试：面板不出现」（`panel()).toBeNull()`）；**我另写边界**「`scheduledAt === now` 视为已到点→false（严格 `>`）」 | ✓ 通过 |

关于窗口定义（去 `DetailDrawer.tsx` 核对过）：`InterviewCard` 的派生式是
`isUpcomingInterview(interview, now) ? buildPrepPack(...) : []`（`DetailDrawer.tsx:886-889`），
面板渲染条件再叠加 `prepPack.length > 0`（`:1016`）。`isUpcomingInterview`（`prepPack.ts:86-91`）的窗口 =
`result === 'pending'` **且** `scheduledAt` 合法 **且** `scheduledAt > now`（严格大于）。
所以「非即将到来」→ 面板整块 `null`，不是空壳。

**我另写的 4 条临时断言全绿后已删除**（不在 `app/src` 留痕）；结果为
`__qa_u1verify.test.ts 4 ✓ passed`。四条分别是：三档 12 条全给、ranks 单调、连点幂等+纯函数、`===now` 边界。

### 变异 U1-M1：删掉①档的 `rootCause` 过滤

- **改了什么**：`app/src/lib/prepPack.ts:121` 把 `if (!question.rootCause) continue;` 注释掉。
- **红了哪条**：
  - `buildPrepPack（固定优先级） > 挂过但没写 rootCause 的题不进第 1 档（…不该冒充证据）`
  - 连带 `★ 三档顺序不可交换` 也红
- **断言原文 / 报错**：
  - `expect(pack.some((item) => item.text === '跨域方案')).toBe(false)` → `expected true to be false`
  - `expect(pack.map(item=>item.kind)).toEqual(['rootCause','rootCause','rootCause','company','company','due'])` → `expected [ …(6) ] to deeply equal [ …(5) ]`

### 变异 U1-M2：关掉跨档去重

- **改了什么**：`app/src/lib/prepPack.ts:185` 把 `if (taken.has(key)) return;` 注释掉（`taken.add` 保留）。
- **红了哪条（5 条同时红，含头号承诺）**：
  - `★ 跨档去重：「性能优化」…只出现一次且记在更硬的第 2 档` → `expect(hits).toHaveLength(1)`，`expected [ { key: 'company:性能优化', …(4) }, …(1) ] to have a length of 1 but got 2`
  - `★ 每种交错只出现一次，来源取优先级更高的那档（① > ② > ③）` → `expect(pack).toHaveLength(5)`，`expected [ …(7) ] to have a length of 5 but got 7`
  - `★ 三档顺序不可交换`（多出一条）
  - `已经在准备清单里的题不再建议（…）` → `expected true to be false`
  - `示例库 8 家公司…无重复` → `iv_alibaba_2 的建议里「Vite 为什么比 Webpack 快？…」重复了: expected true to be false`

> 结论：U1 的两处核心规则（①档定义、跨档去重）都被测试**真实钉住**，删/关任一都会红，不是「测试只是绿灯装饰」。

---

## C6 产物体积三项红线

### 判定逻辑与阈值：直接从源码抽取实跑（不是手抄）

写了一个一次性脚本：从 `app/scripts/check-bundle.mjs` 源码里正则抠出真实的
`function countCjk(text){…}` 与 `const SUB_LIMITS = {…}`，`eval` 后喂样本。跑完即删。结果：

- 抽到 `SUB_LIMITS = { css: 102400, js: 798720, cjk: 87040 }` —— 正是 **100 / 780 / 85 KB**。
- **边界方向**（判定式逐字为 `used > limit`）：
  - CSS：`used=102400/limit=102400 → 绿`，`used=102401 → 红`
  - JS ：`used=798720/limit=798720 → 绿`，`used=798721 → 红`
  - 中文：`used=87040/limit=87040 → 绿`，`used=87041 → 红`
  - 结论 **`[PASS]`**：三项都是「等于上限不红、超 1 字节红」，方向正确（不是 `>=` 误伤、也不是 `<` 永不触发）。
- **中文计数口径**（只认 U+4E00–U+9FFF）：
  - 样本 `"中文汉字测试样本，。！？、「」『』；：（）——……😀😁🎉ＡＢＣ１２３abcXYZ"`
  - `countCjk = 8`，纯汉字数 = 8 → **`[PASS]` 标点/全角/emoji 全部未计入**
  - 单验各噪声源：中文标点 `，。！？、「」『』；：（）——……`→0；全角 `ＡＢＣ１２３`→0；emoji `😀😁🎉`→0；拉丁 `abcXYZ`→0。全 ✓

### 实测三项数值（`npm run check:bundle`，读既有 `dist/index.html`）

`dist/index.html` 存在，大小 **842,492 B（823 KB）**，与脚本内注释「2026-11-19 产物 842,492 B」完全一致。

```
CSS    88.9 KB / 100 KB    89%   <style> ×3（全部样式，无外部 .css）
JS    732.7 KB / 780 KB    94%   <script> ×1（其中 React/ReactDOM ≈ 142 KB 是地板）
中文   79.5 KB /  85 KB    94%   27,146 字 × 3 B（在 JS 内 27,029 · 外壳 117 · CSS 0）
外壳    1.2 KB /   —     <html>/<head> 框架，不计入任何红线
```

三项**全部在红线内**（89% / 94% / 94%），总量 823 KB / 1.00 MB（占 **80%**）也未越线。
（基线 708 KB，本次 `+115 KB` → 触发「比基线胖了」的 WARN 提示，但**不失败**，属预期行为。）

### `:194` / 总量 FAIL 处的误导建议是否改正

- 任务书担心的「按需拆出去」误导：全仓检索 `按需拆出去`，**仅剩一处**且是**反例警示**——
  `check-bundle.mjs:332`：`「把低频功能按需拆出去」在本仓架构上不存在，照着那句去拆包，文件一个字节都不会小`。
- 可操作的处理方向已改为**「砍功能」或「压文案」**——`check-bundle.mjs:330`：
  `处理方向只有两条：**砍功能**，或者**压文案**。先看上面的分项，确认是 CSS / JS / 中文 哪一项胖了再动手。`
- 结论：**误导句已被改写**（现在是「不要按需拆包」的明确警告 + 正确的砍功能/压文案方向），✓。

> 注：脚本没有把判定抽成可导出的纯函数（判定是顶层 `if (comp.cssBytes > SUB_LIMITS.css)` 直接跑）；
> 因此我按任务书的第二方案——从源码抽取真实函数/阈值复现同样的比较式——完成取证。

---

## C7① 迁移失败页

### 「只在库比工具新时出现」的判据与证明

- 调用点：`App.tsx:3389` 在 `boot.migration?.failed` 时渲染 `MigrationFailPage`（**任何**迁移失败都进这页）；
  但**「版本太新」那一段**由页内独立判据控制：
  `MigrationFailPage.tsx:69` `{tooNewVersion ? (<p>…这份数据是 v{N} 写的…</p>) : null}`，
  `tooNewVersion = readTooNewVersion(reason)`（`:51`）。
- `readTooNewVersion`（`:29-33`）：`reason.startsWith(MSG_BACKUP_TOO_NEW_HEAD)` 不成立即返回 `null`，
  成立才从 `reason.slice(HEAD.length)` 里取前导数字版本号；取不到也返回 `null`（不猜）。
  所以**普通迁移失败不会显示这句**——正是任务书要的语义。
- 现有测试 `别的失败原因：不冒充「版本太新」，也不硬塞 release 链接` 断言
  `expect(text()).not.toContain('请用')` 与 `expect(host.querySelector('a')).toBeNull()`，已钉住。
  该断言被变异 C7-M1 反证为真会红（见下）。

### 版本号真的取自共享常量，不是硬编码

- 引用链（代码检索证明）：`MigrationFailPage.tsx` `import { MSG_BACKUP_TOO_NEW_HEAD, SCHEMA_VERSION_CURRENT } from '../lib/migrate'`，
  用 `MSG_BACKUP_TOO_NEW_HEAD.length` 做切片定位版本号；`migrate.ts:38` 定义
  `MSG_BACKUP_TOO_NEW_HEAD = '这份备份来自 v'`，`MSG_BACKUP_TOO_NEW_MID` 与 `SCHEMA_VERSION_CURRENT(=6)` 共享。
  `migrate.ts` 里 5 个迁移入口（`:84/:157/:217/:277/:321`）拼 reason 时用的是**同一批常量**。
- 测试侧 `tooNewReason()` 也从同一常量拼字符串（不手抄文案），所以 migrate 改措辞时测试会跟着走。
- **变异 C7-M2（把版本号硬编码成 `'6'`）** 证明「不是硬编码」：一硬编码，「v9」那条立刻红（见下）。

### 那个 `<a>` 是静态链接、无任何网络请求

- `MigrationFailPage.tsx:19` `const RELEASES_URL = 'https://github.com/Rrrayy/job-desk/releases';`
  `:75-77` `<a href={RELEASES_URL} target="_blank" rel="noreferrer">…</a>`，纯静态 `href`。
- 全文件检索 `fetch / XMLHttpRequest / axios / .send(` → **0 处命中**。
- 测试 `★ 去拿新版的地方是个静态超链接…` 断言 `href === RELEASES_URL`、`rel === 'noreferrer'`，
  并 `expect(host.querySelectorAll('img, iframe, link')).toHaveLength(0)` —— 页面自身不拉任何资源。

### 变异 C7-M1：让「版本太新」块恒显示（条件恒真）

- **改了什么**：`MigrationFailPage.tsx:29` `readTooNewVersion` 首行 `return '9';`（无视 reason）。
- **红了哪条**：`MigrationFailPage > 别的失败原因：不冒充「版本太新」，也不硬塞 release 链接`
- **断言原文 / 报错**：`expect(text()).not.toContain('请用')` → `expected '数据读取失败，已暂停加载缺少 settings / application…' not to contain '请用'`

### 变异 C7-M2：把版本号硬编码

- **改了什么**：`MigrationFailPage.tsx:51` `const tooNewVersion = readTooNewVersion(reason);` → `const tooNewVersion = '6';`
- **红了哪条**：`MigrationFailPage > ★ 库比工具新：一句话说清「这份数据是 v9 写的，请用 v9 或更高版本的工具打开」`
- **断言原文 / 报错**：`expect(text()).toContain('这份数据是 v9 写的，请用 v9 或更高版本的工具打开')`
  → 实际渲染成 v6，`expected '…' to contain '这份数据是 v9…'`

---

## 变异还原核对

四处变异（U1-M1、U1-M2、C7-M1、C7-M2）改完均已 `git` 还原：

```
git diff app/src/lib/prepPack.ts app/src/components/MigrationFailPage.tsx  → 空
```

复核结束时 `git status --short` 与开工时一致（除他人既有在飞文件外，本复核未新增/改动 `app/src` 任何文件）。
本次唯一新增文件即本报告 `docs/QA-REVIEW-u1-c6-c7.md`，未 commit。

## 没覆盖到的

如实登记本次**没有验**或**验得不够硬**的部分：

1. **没有跑全量回归 / 没有跑 `npm run typecheck` / 没有 `npm run build`**。
   原因：`App.tsx` 与 `store/undo.ts`、`store/performUndo.ts` 正在被别人重构，跑全量会误伤在飞工作。
   因此「U1/C6/C7 的改动没有破坏 App 之外其它模块」这一点**未证明**——需要在 Undo 重构落地后由
   一次全量 `npm run verify` 补上。
2. **C6 三项实测数字来自既有 `dist/index.html`（842,492 B，2026-11-19 构建），不是 HEAD 源码现构建的产物。**
   若 `45039da` 之后有一批只改源码未重建的提交，实测值可能略偏离当前源码的真实产物。数字本身与脚本内
   记录的基线完全一致，可信；但「HEAD 源码重新 build 后的三项」**未重测**（build 会被在飞的 `App.tsx` 卡住）。
3. **没有在真实浏览器里点一遍**（U1 面板是否视觉上真在准备清单上方、`<a>` 点击是否真的打开 release 页、
   体积红线下的首屏观感）。组件测试用的是裸 `react-dom + act`（jsdom），DOM 顺序断言覆盖了「面板在清单前」，
   但不等于真浏览器渲染观感。C7① 的「无网络请求」是靠静态检索 `fetch` 与测试断言「无 img/iframe/link」推的，
   **没有用浏览器 Network 面板实测**。
4. **C7① 只验了 `MigrationFailPage` 组件本身对 reason 的反应**，没有端到端跑「`loadDB()` 真的返回一个
   too-new 的 reason → App 真的渲染这一页」。reason 的拼接正确性由 `migrate.ts` 常量链 + 5 个入口共用同一常量
   来保证（代码检索），但不是 e2e 实测。
5. **示例库整库口径（`buildSampleDB`）相关断言依赖当前时间基准 `2026-06-15`**，若 `sample.ts` 未来改动，
   相关硬编码数字（示例库 5 题/2 due 等）需重算——这是测试自身注释已声明的既有约束，非本次引入。
6. **C6 的中文计数样本是代表性样本，不是穷举**：验证了中文标点、全角、emoji、拉丁、全角数字五类不被计入，
   但没有对全部 Unicode 边界逐一枚举（实现是单个 `>= 0x4e00 && <= 0x9fff` 区间判断，逻辑简单、风险低）。

---

## 追加：validateV2 未知字段是否静默丢弃

> 基准 HEAD `45039da`（`validateV1.ts`/`validateV2.ts`/`types.ts` 均为已提交状态）。
> 方法：读代码定位**重建点** + 临时探针 `validateV2.unknownfield.probe.test.ts` 实测（跑完即删，未 commit）。

### 判决：**成立**

架构师那条承重假设**成立**：`Application` 行的未知字段会被**静默丢弃**，而且是**第一次 `validate` 就丢**（不是「第一次在、第二次丢」）。根因是 Application 行由**逐字段拼装的对象字面量**重建，**全程没有任何 `...item` / `...app` 展开**——只加类型、不加归一化，字段在下次刷新页面（`loadDB → validateV2`）时消失且无任何报错。

另外两点补充确认（架构师没框死）：
- **顶层未知键确实被保留**（`db.feed` 之类会被抄回输出对象），但它和 Application 行的重建**是两套逻辑**——顶层放过逻辑**不保护**行内字段。别把「顶层键保留」当成「行内字段也保留」。
- 已知可选字段（对照 `city`）存活，未知字段（`sourceKey`/`firstSeenAt`/任意键）消失 → 是**按字段名白名单逐个挑**，不是整体拷贝。

### 关键证据（一）：Application 从读入到返回的完整链路

| 步 | 位置 | 行为 |
|---|---|---|
| 1 | `validateV2.ts:690` | `const core = normalizeCoreArrays(raw, …)` |
| 2 | `validateV1.ts:146` | `normalizeCoreArrays`——**v1 与 v2 共用同一实现**（v2 于 `validateV2.ts:54` import） |
| 3 | `validateV1.ts:190-267` | 逐条遍历 `rawApplications` |
| 4 | **`validateV1.ts:204-240`** | **`const app: Application = { id, companyId, jobTitle, … }`——逐字段字面量，无 `...item`（这是唯一的卡口）** |
| 5 | `validateV1.ts:242-265` | 仅 5 个嵌套可选字段做了显式处理：`sync`(242)、`userEditedAt`(255)、`resumeVersionId`(259)、`resumeBindLog`(261)、`offer`(264)；**不在名单里的字段根本不读** |
| 6 | `validateV2.ts:797` | `applications: core.data.applications`——原样接走，**v2 侧无第二次归一化** |
| 7 | `validateV2.ts:761` | 只读 `.id` 做引用完整性，不回写 |

→ 第 4 步那个对象字面量就是「静默丢弃」的**唯一**卡口；光改 `types.ts` 的类型不会进入这里。

### 关键证据（二）：探针原样输出（未转述）

探针构造了一条 application，塞入 `city`（已知可选，对照）、`sourceKey`、`firstSeenAt`、`totallyUnknownField`，并塞了顶层 `feed` 与外壳键 `exportedAt`。真实 `validateV2` 链路输出**原样**如下：

```
[PROBE] 输入 application 键 = ["city","companyId","createdAt","firstSeenAt","id","jobTitle","lastActivityAt","sourceKey","status","statusChangedAt","totallyUnknownField","updatedAt"]
[PROBE] 一次 validate 后 application 键 = ["appliedAt","channel","city","companyId","createdAt","daysPerWeek","deadlineAt","durationMonths","id","jdCapturedAt","jdLinkDeadAt","jdText","jdUrl","jobTitle","jobType","lastActivityAt","mutedUntil","nextActionAt","priority","rejectReason","rejectedAtRound","resumeVersion","salaryText","silenceOverride","status","statusChangedAt","tags","updatedAt"]
[PROBE] 一次后 sourceKey = undefined
[PROBE] 一次后 firstSeenAt = undefined
[PROBE] 一次后 totallyUnknownField = undefined
[PROBE] 一次后 city（已知可选，对照） = "北京"
[PROBE] application 是否被重建为新对象 = true
[PROBE] 顶层 feed 是否保留 = true 值 = {"version":1,"marker":"TOP_LEVEL_UNKNOWN"}
[PROBE] 顶层 exportedAt（外壳键）是否被丢 = true
[PROBE] applications 数组是否为新引用 = true
[PROBE] 二次 validate 后 application 键 = ["appliedAt","channel","city","companyId","createdAt","daysPerWeek","deadlineAt","durationMonths","id","jdCapturedAt","jdLinkDeadAt","jdText","jdUrl","jobTitle","jobType","lastActivityAt","mutedUntil","nextActionAt","priority","rejectReason","rejectedAtRound","resumeVersion","salaryText","silenceOverride","status","statusChangedAt","tags","updatedAt"]
[PROBE] 二次后 sourceKey = undefined
[PROBE] 二次后顶层 feed 仍在 = true
```

读法：
- `sourceKey`/`firstSeenAt`/`totallyUnknownField` **一次 validate 就消失**，二次仍在不了 → **一次就丢、永久丢**。
- `city`（已知可选）存活 → 对照证明「非全丢，是按白名单字段名逐个挑」。
- application 行 `!==` 原对象 → **重建**而非原地改。
- 顶层 `feed` 存活、外壳键 `exportedAt` 被丢 → 顶层走「未知键抄回、外壳键排除」，与行内重建**两套逻辑**。
- 往返两次结果一致。

### 对实现的影响：加 `sourceKey` / `firstSeenAt` 必须**同批**改这几处

1. **`app/src/types.ts`**（`Application` 接口 `:117-213`）加：`sourceKey?: string;` `firstSeenAt?: string;`
2. **`app/src/lib/validateV1.ts`（关键，`:204-240` 的对象字面量）** 里加两行读入（建议紧跟 `city`/`channel` 附近）：
   ```ts
   sourceKey: asOptionalString(item.sourceKey),
   firstSeenAt: asOptionalString(item.firstSeenAt),
   ```
   只改第 1 处（类型）不改这里 = **刷新即丢、且静默**。这是本坑的卡口。
   （若想严格「缺省不出现键」，沿用 `resumeVersionId` 的写法 `const v = asOptionalString(item.sourceKey); if (v) app.sourceKey = v;` 也行；但只要有值，两种写法都能存活。）
3. **生产侧**（真正写入这两个字段的地方，如新建 application 的 action/组件）需赋值，否则字段只是 undefined。那是功能实现，不是「静默丢」陷阱；陷阱在第 2 处。
4. **顶层**新键（如 `db.feed`）：`validateV2.ts:821-825` **已自动保留**，无需改。但 `Application.sourceKey` 是**行内**字段，**不受**顶层放过保护——两者别混。

### 必须配的防回归测试（「忘了改归一化」时会变红）

现有往返测试全绿**不代表安全**——它们只用已知字段，永远碰不到「新字段被丢」。必须新增**显式断言新字段存活**的测试（放进 `validateV2` 的测试文件或新建）：

```ts
// 造一条带 sourceKey/firstSeenAt 的 application → 跑真实 validateV2
const r1 = validateV2(raw);
expect(r1.ok).toBe(true);
const app = r1.db.applications[0];
expect(app.sourceKey).toBe('boss:a1');            // ← 忘了改 validateV1:204 这里立刻红
expect(app.firstSeenAt).toBe('2026-01-02T00:00:00.000Z');
// 再往返一次，确认不是「第一次在、第二次丢」
const r2 = validateV2(JSON.parse(JSON.stringify(r1.db)));
expect(r2.ok && r2.db.applications[0].sourceKey).toBe('boss:a1');
```

关键取舍：**不要**用「整库 deepEqual 往返」代替对具体新字段的断言——当输入和输出**都丢**该字段时，deepEqual 反而**全绿**（正是 v1.0.0 踩过的同型坑）。必须逐字段断言 `sourceKey`/`firstSeenAt` 有值。

### 硬约束遵守

- 只跑探针文件（`npx vitest run src/lib/validateV2.unknownfield.probe.test.ts`），**未**跑全量/test/typecheck/build。
- 探针验完已删除、未 commit。`git status` 确认 `validateV1.ts`/`validateV2.ts`/`types.ts` **零改动**；本报告仍是唯一新增文件。
