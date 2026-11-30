# IMPL-feed-v1：`feed/` 档 1 实现规格

> 读者：写代码的工程师。拿这份文档就能落地，不需要回读 `ARCH-v2-FEED.md`，也不需要在本文档里没写的地方自己拿主意。
> 上游：`docs/ARCH-v2-FEED.md`（形态裁决）、`docs/PRD-v2.0-FEED.md`（产品裁决）。
> 本文**只写实现契约**，不改任何 app 代码、不升 `schemaVersion`、不新增 npm 依赖。
>
> **事实标注约定**（本文的底线）：
> - **实测** = 我这一轮在终端里跑过，命令写在附录 A，可复现。
> - **读码** = 我读了仓库源码并给出文件:行号，不是跑出来的。
> - **未验证** = 没跑通 / 没测，不许当结论用。
> - 本文出现的每个数字都能在附录 A 找到出处；找不到出处的数字一个都没有。

---

## 0. 三个风险的结论（先给答案，证据在 §0.1–§0.3）

| 风险 | 结论 | 一句话 |
| --- | --- | --- |
| R1 美团详情页 URL 形态 | **① 找到可用形态** | 模板 `https://zhaopin.meituan.com/web/position/detail?jobUnionId=<id>`，**已在真浏览器里渲染出对应岗位名**（实测，见 §0.1） |
| R2 实习僧正则解析 | **可解析，但有一个 ARCH 没发现的坑** | 列表页文本有 **411 处字体混淆（PUA 码位）**，不查字形表则岗位名/薪资是乱码；字形表 98 条已完整解出并验证 20/20（实测，见 §0.2） |
| R3 `check:feed-contract` 怎么读别名表 | **选 A**，但落地位置是 `app/scripts/feed-contract.test.mjs`，不是 `src/*.test.ts` | `src/*.test.ts` 会让 `tsc --noEmit` 报 TS7016（实测），`scripts/**/*.test.mjs` 两者都干净（实测，见 §0.3） |

**顺带纠三条 ARCH 里的错**（都是「看起来核过但其实没核」的类型，写在这里免得工程师照着错的下手）：

| # | ARCH 原文 | 实测事实 | 影响 |
| --- | --- | --- | --- |
| 1 | 实习僧列表页「SSR 出 **44 个** `.intern-wrap`」 | 真实卡片 **20 张**（`data-intern-id` 20 个）；「44」是 `intern-wrap` 这个**子串**在整页出现 44 次，其中 24 次在 CSS 里 | `expect.minRows` 若按 44 写，永远触发「整批丢弃」 |
| 2 | 美团接口 body `{"pageNo":1,"pageSize":10,"keyword":"后端","cityList":[]}` | 这个 body 里 **`keyword`（单数）与顶层 `pageNo/pageSize` 三个字段都不被读取** ⇒ 返回全站最新 20 条（`totalCount=3302`）。正确形状是 `{"page":{"pageNo":1,"pageSize":20},"keywords":"后端",…}`（从站点自己的请求体里抓的），同一关键词 `totalCount=60`。**搜索本身是生效的**：`keywords:"zzzqqqxxx"` 返回 **0 条**（实测，见下面的附表） | 照 ARCH 的 body 写，拿到的不是「后端的岗」，是**全站最新 20 条**（含产品经理、社招） |
| 3 | 实习僧「静态 HTML，正则切分即可」 | 岗位名/薪资/部分中文字是 **PUA 码位**（`&#xe2f6` = `端`），要靠页面里 `@font-face{font-family:myFont; src:url(/interns/iconfonts/file?rand=…)}` 那份 wOFF 的 `post` 表才能还原 | 不处理 = 库里岗位名变成 `后\uE2F6开发`（渲染成豆腐块「后□开发」），薪资变成 `\uEF77\uE007\uE007` 这种不可读码位 |

> **一条自我更正**：本文第一版写「美团 `keyword` 被服务端静默忽略 ⇒ 搜索无效」，**这个结论是错的**。
> 真正被忽略的是**单数** `keyword`（以及顶层 `pageNo/pageSize`）；复数 `keywords` 的生效应答有对照实验为证。
> 完整对照与 `jobType` 枚举见下面的附表。这条更正把档 1 的重心从「只能靠实习僧」变成「美团单独就能出实习岗」。

---

**附表：美团的过滤到底生不生效——对照实验（复跑命令见附录 A-1 / A-1b）**

同一个接口、同一个 `page` 形状，只换 `keywords` 的值。
**注意两次采样的 `pageSize` 不同**（下表是 `pageSize=10` 的那次；`pageSize=20` 的复测见附录 A-1，行数翻倍、比例一致）：

| `keywords` | 返回行数 | `jobType` 分布 | 首条标题 |
| --- | --- | --- | --- |
| `"zzzqqqxxx"`（无意义词） | **0** | — | — |
| `"实习"` | 10 | `{2: 10}` | `前端技术组-日常实习-北京+上海` |
| `"后端"` | 10 | `{1: 2, 2: 1, 3: 7}` | `AI后端开发工程师` |

这一张表钉死三件事：

1. **过滤是生效的**（无意义词返回 0 条）。曾有过「`"后端"` 20 条里一条实习/校招都没有」的观察，原因是用了**单数 `keyword`** —— 那个字段被忽略，返回的是全站最新 20 条，跟关键词无关。**字段名必须是复数 `keywords`**，body 形状 `{"page":{"pageNo":1,"pageSize":10},"keywords":"…"}`。
2. **`jobType` 枚举（完整版，两轮实测合并）**：`2` = **实习**；`1` = **校招·技术/AI 类**；`3` = **社招 + 校招管培**（这两者同码，字段分不开）。依据：`"实习"` 10/10 是 `2`；`"后端"` 10 条 `{1:2, 2:1, 3:7}` 全是社招；`"校招"` 10 条 `{1:9, 3:1}`（9 条 `jobType=1` 标题全带「…校招」）、`"秋招"`/`"应届"` 各 3 条**全是 `3`**（标题是「2027秋招-…」「27应届-…」，是管培岗）。这是**结构化字段**，比拿正则去猜标题可靠得多，所以 §4.3 把它放在标题过滤**之前**。

   > **档 1 只用 `jobTypeAllow: [2]`，这一条不受上述歧义影响**：`2` 至今没有见过一例非实习。
   > 但**别指望「秋招一开就把枚举切到校招」**——`keywords:"校招"` 的 `data.page.totalCount` 只有 **27**（`秋招`/`应届` 各 3），管培那批还与社招共用 `jobType=3`。**美团当不了校招情报源**，校招要靠新源（见 ARCH 的重开候选表）。
3. 搜 `"后端"` 时 10 条里只有 **1 条**是实习，所以**不要用单条窄词当唯一搜索词**（等于拿搜索词做过滤，一换词结果集整个变）。`keywords` 声明成**数组**，默认 `['后端实习','后端']`（每条 1 个请求）；`jobType === 2` 保证「拿到的一定是实习」、`titleAllow` 保证「拿到的一定跟后端相关」。两套取舍（不漏 / 不烦）的实测口径见 §4.3 末。

---

### 0.1 R1：美团详情页 URL（结论 ①，含反例）

美团 JSON **确实没有 URL 字段**（实测：`list[0]` 的 25 个键里没有任何 `url/link/href`，见附录 A-2）。
但我拿到了四条互相独立的证据，指向同一个模板：

```js
// feed/sources/meituan.mjs
export function detailUrl(jobUnionId) {
  return `https://zhaopin.meituan.com/web/position/detail?jobUnionId=${encodeURIComponent(jobUnionId)}`;
}
```

**证据链（四条，任一条单独都不够）**

1. **路由存在**（实测，读 bundle）：站点入口 chunk 里路由表是
   `…{component:We,path:"/position/detail",…}`，且同一处 `m.createElement(y.Kd,{basename:"web"}…`。
   `basename:"web"` + `path:"/position/detail"` ⇒ 浏览器 URL 是 `/web/position/detail`。
2. **参数名对得上**（实测，读详情 chunk）：详情页从 query 取值
   `W=(0,z.Ru)(g.search),H=W.jobUnionId,Z=W.jobShareType,q=void 0===Z?"1":Z`，
   随后 `(0,L.xH)({jobUnionId:H,jobShareType:$})` 拉详情。⇒ 参数名是 `jobUnionId`，`jobShareType` 缺省即 `"1"`。
3. **站内自己的链接就是这个形状**（实测，bundle 里的运营 banner 配置）：
   `linkUrl:"/position/detail?jobUnionId=3524979618&highlightType=campus"`。
4. **真浏览器渲染验证**（实测，headless Edge + 仓库里的 `app/scripts/lib/cdp.mjs`）：
   打开 `https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043`，
   `document.title` = `职位详情 | 美团招聘`，`innerText` 第一行内容就是 **`AI全栈工程师`** + `应届-校园招聘` + `工作地点：北京市、上海市、成都市、深圳市` + 完整岗位职责。
   与同一 id 在列表接口里的 `name` 完全一致。

**两条反例（这两条才是这段话的价值）**

| 反例 URL | 结果（实测） | 说明 |
| --- | --- | --- |
| `/web/position?jobUnionId=4697320043` | 渲染的是**列表页**（innerText 2361 字，第一条筛选器「所在城市」） | 浏览器不报错、**HTTP 也是 200**。只靠「curl 拿 200 且不含错误」判定形态，会把这个错 URL 判成对的 |
| `/web/position/detail?jobUnionId=999999999` | 渲染出**空详情页**（innerText 199 字，只有页头页脚，没有任何岗位字段） | 说明「id 有效 → 有内容 / id 无效 → 没内容」，这是一条可自动化的降级信号（档 2 的链接探活可以用它，档 1 不做） |

**同一 id 的第二条交叉验证**（实测）：`POST https://zhaopin.meituan.com/api/official/job/getJobDetail`，
body `{"jobUnionId":"4697280304","jobShareType":"1"}` → `status:1`、`data.name == "AI后端开发工程师"`，与列表接口中该 id 的 `name` 相同。两个 id 各测一次，2/2 一致。

**所以**：`链接` 列对美团写详情页真链接，**不是降级**。`来源` 列不需要 `degraded` 标记。
三分里的 **②（退回列表页）与 ③（连列表页都不稳）都不适用** —— 因为 ① 成立，且成立方式不是「HTTP 200 看着像」，而是「真浏览器里渲染出了这个岗位名」。
工程师验收方式（不需要浏览器也能做）：用一个已知 `jobUnionId` 断言 `detailUrl()` 的输出字符串与上式逐字节相等 —— 这条进单测。

> 未验证：详情页对**社招/已下线**岗位是否也渲染出内容（只测了 2 个应届岗）。不影响档 1：档 1 不做链接探活。

---

### 0.2 R2：实习僧的提取规则（含量化脆弱点）

**先说四个实测数字**（附录 A-4/A-5）：

| 项 | 实测值 | 备注 |
| --- | --- | --- |
| 列表页体积 | 591,108 B | `GET https://www.shixiseng.com/interns?keyword=后端&city=全国`，200 |
| 真实卡片数 | **20** | `data-intern-id="…"` 出现 20 次，唯一 20 个；`class="…intern-wrap…"` 也是 20 次 |
| 总条数 | **105** | 页面内 `__NUXT__` 快照里的 `total:105, pageNumber:20` ⇒ 首屏 20 条，后面还有分页 |
| PUA 实体数 | **411** | 形如 `&#xe2f6`，**全部没有分号**（`&#x…;` 带分号的出现 0 次、十进制实体 0 次）；其中 45 处是双重转义 `&amp;#x…`（在属性里） |

**为什么必须处理 PUA**：页面把「数字、大写字母、约 30 个高频汉字」换成了 PUA 码位，靠
`<style>@font-face{font-family:myFont;src:url(/interns/iconfonts/file?rand=0.89…)}</style>` 这份字体渲染。
不查表的话：`后&#xe2f6开发` 就是岗位名原文，`&#xef77&#xe007&#xe007` 就是薪资原文。

**字形表怎么来的**（实测，可复现，附录 A-5）：那份 wOFF 是普通字体，`post` 表（2.0）**没有丢掉字形名**，
名字就是 `uniXXXX`：

```
PUA 码位 ──cmap(format 4)──> glyphId ──post(2.0)──> "uni7A0B" ──> U+7A0B = 程
```

实测产出 **98 条**（`&#xe007`→`0`、`&#xef77`→`1`、`&#xf3a3`→`8`、`&#xe2f6`→`端`、`&#xf277`→`工`、`&#xf728`→`师`…），
**98/98 全部落在 PUA 区间、全部解析出 `uniXXXX` 名**，整表见附录 C。
**字体内容稳定**（实测）：用两个不同 `rand` 值各拉一次，10,396 B **逐字节相同**，98 条映射零差异。
⇒ 这张表可以**签入仓库当常量**，不需要每次跑都拉字体。

**提取规则（下面每一条都在真实页面上跑过）**

```js
// feed/sources/shixiseng.mjs —— 每一步都对应一次实测
export function parseList(html) {
  // 1) 切卡片：按 data-intern-id 切，天然一卡一段（比配对 <div> 稳）
  const starts = [...html.matchAll(/data-intern-id="([^"]+)"/g)].map((m) => ({ id: m[1], i: m.index }));
  const cards = starts.map((cur, n) => {
    const end = n + 1 < starts.length ? starts[n + 1].i : Math.min(html.length, cur.i + 6000);
    return html.slice(cur.i, end);
  });

  return cards.map((block) => {
    const jobHref = /href="(https:\/\/www\.shixiseng\.com\/intern\/inn_[0-9a-z]+)/.exec(block);
    const jobTitleRaw = /class="title ellipsis font"[^>]*>([^<]*)</.exec(block);
    const salaryRaw = /class="day font"[^>]*>([^<]*)</.exec(block);
    const cityRaw = /class="city ellipsis"[^>]*>([^<]*)</.exec(block);
    // ★ 公司名锚点：`class="title ellipsis"` 后面【紧跟一个双引号】。
    //   岗位名那一段是 `class="title ellipsis font"`，因为 "ellipsis" 后面是空格，天然不命中。
    const companyRaw = /class="title ellipsis"[^>]*>([^<]*)</.exec(block);
    return {
      jobId: jobHref ? /inn_[0-9a-z]+/.exec(jobHref[1])[0] : '',
      url: jobHref ? jobHref[1] : '',
      titleLiteral: jobTitleRaw ? jobTitleRaw[1] : '',
      salaryLiteral: salaryRaw ? salaryRaw[1] : '',
      cityLiteral: cityRaw ? cityRaw[1] : '',
      companyLiteral: companyRaw ? companyRaw[1] : '',
    };
  });
}
```

**解码（实体 → PUA 字形表 → 真字符）**

```js
// feed/sources/shixiseng-glyphs.json 的结构就是附录 C 那张表：{"e2f6":"端", ...}
const ENTITY = /&#x([0-9a-fA-F]{4});?/g;   // ★ 分号可选：实测 411 处全部没有分号

export function decodeGlyphs(literal, table) {
  let out = '';
  let last = 0;
  let missing = 0;
  for (const m of literal.matchAll(ENTITY)) {
    out += literal.slice(last, m.index);
    const hex = m[1].toLowerCase();
    const cp = parseInt(hex, 16);
    if (cp >= 0xe000 && cp <= 0xf8ff) {
      if (table[hex]) out += table[hex];
      else { out += '\uFFFD'; missing += 1; }     // ★ 查不到 → 替换符，绝不留原码位冒充原文
    } else {
      out += String.fromCodePoint(cp);
    }
    last = m.index + m[0].length;
  }
  out += literal.slice(last);
  return { text: out, missing };
}
```

**三条真实样本（本轮实测，解码后）**

| # | 岗位名 | 公司 | 城市 | 薪资 | 链接 | 卡片原始文本（未解码） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 后端开发 | 花姐伴你 | 广州 | 100-180/天 | `https://www.shixiseng.com/intern/inn_zui4rxqyfui4` | `后&#xe2f6开发` / `&#xef77&#xe007&#xe007-&#xef77&#xf3a3&#xe007/天` |
| 2 | 快手后端实习生（后端/AI方向） | 快手 | 北京 | 300-400/天 | `https://www.shixiseng.com/intern/inn_aokcxveazqyl` | `快手后&#xe2f6实习&#xf897（后&#xe2f6/&#xf218&#xe97d方向）` |
| 3 | 后端运维实习生 | 得物App | 上海 | 200/天 | `https://www.shixiseng.com/intern/inn_l6evswsno52c` | `后&#xe2f6运维实习&#xf897` / `&#xead5&#xe007&#xe007/天` |

20/20 张卡片解码后**没有出现一个 `\uFFFD`**（实测，附录 A-5）。
链接可用性：对样本 1 的规范化链接（去掉 `?pcm=pc_SearchList` 追踪参数）单发一次 GET →
**200，558,678 B，`<title>后端开发实习招聘-花姐伴你实习生招聘-实习僧</title>`**（实测，附录 A-8）。
⇒ 详情链接是真的，不是降级。

**脆弱点清单（每一条写清「靠什么」和「失配会怎样」）**

| 规则 | 依赖什么 | 一旦失配 | 兜底后得到什么 |
| --- | --- | --- | --- |
| 切卡片 | `data-intern-id="…"` 属性 | 改属性名 → 卡片数 0 | **0 条** → `minRows` 触发整批丢弃 + `SELECTOR_DECAY`，不会产出半截乱码 |
| 岗位名 | class 顺序 `title ellipsis font` | 加/换 class → 该字段空串 | 缺 `岗位`（required）→ 丢该行并计数 |
| 公司名 | `class="title ellipsis"` + 紧跟 `"` | 改成 `title ellipsis company` → 空串 | 缺 `公司`（required）→ 丢行 |
| 城市 | `class="city ellipsis"` | 改名 → 空串 | 缺 `城市`（optional）→ 留空并计数 |
| 薪资 | `class="day font"` | 改名 → 空串 | 缺 `薪资`（optional）→ 留空并计数 |
| 链接 | `href="https://www.shixiseng.com/intern/inn_…` 的**绝对** URL | 改成相对路径 `/intern/inn_xxx` | 该行 `链接` 空 → 缺 required → 丢行（**不会**拼出一个猜的 URL） |
| 字形表 | 那 98 个 PUA 码位 | 出现表外码位（站点换字表） | 该行出现 `\uFFFD` → 视为 `GLYPH_MISS`：**丢该行并计数**；`GLYPH_MISS / 卡片数 > 20%` → 整批丢弃 + `SELECTOR_DECAY` |
| 实体分号 | 实测全部无分号，但正则 `;?` 兼容两种 | 改成真字符输出（不转义） | 解密函数对**非 PUA** 原样返回 ⇒ 仍然可用（这是有意的：解码只动 PUA） |
| 首屏 20 条 | 站点分页 | 首屏返回 10 条 | `minRows=5` 仍然通过（见 §4），只是当天新岗更少 |
| 限流 | 同一 URL 短时间约 6 次后 403（ARCH 实测，本轮**未复验**） | 403 | 该源 `blocked`，24 h 不重试（§2、§6） |

> **本次为了不踩限流**：列表页只拉了 **1 次**（第 2 次预算留着但没用），另加 2 次字形文件（不同 `rand`）+ 1 次详情页 = 同一 host 4 次，全部 200。

**这个源的退出条件（写死，不是「以后再看」）**

字形表是档 1 里**唯一依赖会腐坏的外部资产**的地方 —— 站点换字体、换 iconfont 版本，98 条映射就可能整体失效。
修它要人眼比对 wOFF 的 `post` 表，不是自动能过的活，所以必须写死什么时候**放弃**，否则会变成每周一次的救火：

- 连续 **2 周**内 `GLYPH_DECAY` 触发 **> 3 次**，或
- `node feed/tools/refresh-glyphs.mjs` 连续 **2 次**跑不出可用新表（`post` 表读不到 / 解码后仍 `\uFFFD`），

满足任一 ⇒ **直接从 `SOURCES` 移除该源**并在 `feed/README.md` 记一行移除日期与原因，**不继续修**。
理由：美团 + 学校就业网已经能覆盖「不漏」的主体；一个需要每周手工维护字形表的源，维护成本会超过它带来的增量岗位。
宁要 3 个能长跑的源，不要 4 个里有一个天天坏的源。


---

### 0.3 R3：`check:feed-contract` 选 A，但落点是 `app/scripts/feed-contract.test.mjs`

**为什么不是 B（node 脚本 + 正则抽别名表）**：B 要同时重实现 `normalizeHeader` 的语义（全角转半角、去标点、小写），
于是这道门禁校验的是「脚本里的 normalizeHeader 副本」，不是 `csvImport.ts` 的真实现 —— 别名表改了副本不会红，这正是假绿的典型。

**为什么不是 A 的 `app/src/lib/feedContract.test.ts`（原计划）**：实测会红在类型检查上：

```
$ cd app && npx tsc --noEmit
src/lib/__probe_feedContract.test.ts(3,29): error TS7016: Could not find a declaration file for module '../../../feed/emit.mjs'
```

`tsconfig.json` 的 `include` 是 `["src", "scripts/print-harness", …]`，`src` 下任何文件都会被类型检查；
而 `feed/*.mjs` 在 `app/` 之外、没有 `.d.mts`，`tsc` 只能报 TS7016。可以补 `feed/emit.d.mts`，但那是给测试造一个会漂移的手写类型副本。

**落地形态（实测通过）**：放 `app/scripts/feed-contract.test.mjs`。

```
$ cd app && npx vitest run scripts/__probe_feedContract.test.mjs
 ✓ scripts/__probe_feedContract.test.mjs (1 test) 4ms
$ cd app && npx tsc --noEmit
（无输出，退出 0）
$ cd app && npx eslint scripts/__probe_feedContract.test.mjs
（无输出，退出 0）
```

三个理由，都是实测/读码得出的：

1. `app/vitest.config.ts` 的 `include` 已经含 `scripts/**/*.test.mjs`（v0.9.1 为 `check-no-network.test.mjs` 加的），**不用改配置**。
2. `tsconfig.json` 的 `include` **不含** `scripts`（只有 `scripts/print-harness`）⇒ `.mjs` 测试不被类型检查，不需要 `.d.mts`。
3. vitest 能把 `.ts` 与 `.mjs` 一起解析：`import { FIELD_ALIASES, normalizeHeader } from '../src/lib/csvImport'`（TS）+ `import { CSV_HEADERS } from '../../feed/emit.mjs'`（纯 ESM）**同文件共存**，实测通过。

**在 `npm run verify` 里怎么跑**：`npm test` → `node scripts/run-tests.mjs` → `vitest run --no-file-parallelism`，
`include` 命中 `scripts/**/*.test.mjs`，**自动跑**。不额外往 `verify` 里加一条（避免同一份断言跑两遍、报告里出现两次）。
另外给一个单跑入口（不重复计入 verify）：

```json
"check:feed-contract": "node scripts/run-tests.mjs scripts/feed-contract.test.mjs"
```

> 实测：`node scripts/run-tests.mjs src/lib/csvImport.test.ts` 只跑了那一个文件（28 tests）⇒ 参数透传可用。

---

## 1. 目录与文件清单

```
feed/                                  ← 新增（不参与 app 构建，对 823 KB 产物体积增量 = 0）
├── cli.mjs                            CLI 入口（唯一 process.exit 的地方）
├── net.mjs                            ★ 唯一网络出口（唯一允许出现 fetch 与 node:http(s) 的文件）
├── io.mjs                             ★ 唯一 node: 内置模块出口（fs / path / os / zlib / url）
├── state.mjs                          seen.json / health.json / heartbeat.json 的读写与迁移
├── normalize.mjs                      归一化 + 批量护栏（纯函数，零 IO、零网络）
├── emit.mjs                           CSV 序列化与追加写（表头常量住这里）
├── sources/
│   ├── index.mjs                      源注册表（SOURCES 数组 + 按 id 查找）
│   ├── meituan.mjs                    美团（POST JSON）
│   ├── meituan.test.mjs                  └ 测试（node --test）
│   ├── shixiseng.mjs                  实习僧（GET HTML + 字形解码）
│   ├── shixiseng.test.mjs                └ 测试（node --test）
│   ├── shixiseng-glyphs.json          ★ 98 条 PUA→字符 常量表（附录 C）
│   └── __fixtures__/
│       ├── meituan-list.json          2 条卡片的最小 JSON 片段（不是整份响应）
│       └── shixiseng-page.html        2 张卡片的最小 HTML 片段（不是整页 591 KB）
├── normalize.test.mjs                 纯函数测试（node --test）
├── state.test.mjs                     同上
├── emit.test.mjs                      同上
├── net.test.mjs                       同上（只测 allowFetch，不发请求）
├── tools/
│   └── refresh-glyphs.mjs             （P1）字形表重生成工具，手工跑，不进 verify
└── README.md                          怎么跑、怎么排错、怎么加一个源

feed-out/                              ← 运行时产物目录（.gitignore），不在 app/ 下
├── jobs-YYYY-MM-DD.csv
├── health.json
├── heartbeat.json
└── STATUS.md

app/scripts/
├── check-feed-boundary.mjs            ← 新增门禁（扫 feed/）
├── check-feed-boundary.test.mjs       ← 新增：门禁自测（vitest 自动收）
└── feed-contract.test.mjs             ← 新增门禁（表头 ↔ FIELD_ALIASES）
```

### 1.1 实现顺序（硬要求：美团完整跑通，再动实习僧）

| 阶段 | 范围 | 完成的判据 |
| --- | --- | --- |
| **第一步** | `io / net / state / normalize / emit / cli` + `sources/meituan.mjs` + 两个门禁 | `node feed/cli.mjs --source meituan --dry-run` 打出真实条数；真跑一次落 CSV，`app` 里导入成功 |
| **第二步** | `sources/shixiseng.mjs` + 字形表 + `tools/refresh-glyphs.mjs` | 同上，且解码后无 `\uFFFD` |
| **第三步** | `feed/README.md`、`health.json` 的 `degraded` 路径、`STATUS.md` | 手工把某源标 `blocked` 后日志与 STATUS 都对 |

**为什么必须先美团跑通再动实习僧**：美团是纯 JSON（无 HTML 解析、无字体、无限流悬崖），它是这套骨架的**对照组** ——
骨头（`net` 的并发/间隔/白名单、`state` 的 `seen` 幂等、`emit` 的追加写、`cli` 的退出码）全部错在它身上会立刻暴露。
反过来先做实习僧，一个「CSV 少了两行」的 bug 有三种可能原因（限流 → 解析 → 字形），排错成本翻三倍。
**第二步不许在第一步没落 CSV 之前开始**——这不是排期建议，是排错顺序要求。
同理，**不要「两个源一起写完再联调」**：实习僧引入的失败模式（`GLYPH_DECAY` / `SELECTOR_DECAY` / 403 限流）
与美团完全不重叠，一起联调时「今天 0 行」到底是谁的错会分不清；分开上，`STATUS.md` 里每个源那一行的状态才有意义。
两个门禁与第一步同批交付（它们不依赖第二个源存在），先有它们，第二个解析器才不会把「网络只在 `net.mjs`」这条悄悄破掉。

**每个文件的导出与被谁调用**

| 文件 | 导出 | 被谁调用 |
| --- | --- | --- |
| `cli.mjs` | 无导出（可执行文件）；`main(argv)` 内部函数 | 人 / 计划任务 |
| `net.mjs` | `FeedError`、`allowFetch(url, method)`、`requestJson(url, opts)`、`requestText(url, opts)` | `sources/*.mjs`、`tools/refresh-glyphs.mjs` |
| `io.mjs` | `readJson(file, fallback)`、`writeJsonAtomic(file, value)`、`appendText(file, text)`、`ensureDir(dir)`、`exists(file)`、`readText(file)`、`todayLocal()`、`nowIso()`、`repoRoot()`、`resolveOut(dir)`、`inflate(buffer)` | `cli.mjs`、`state.mjs`、`emit.mjs`、`tools/refresh-glyphs.mjs` |
| `state.mjs` | `loadSeen(file)`、`saveSeen(file, seen)`、`recordSeen(seen, jobs, today)`、`loadHealth(file)`、`saveHealth(file, health)`、`markSource(health, id, patch)` | `cli.mjs` |
| `normalize.mjs` | `jobKey(sourceId, jobId)`、`guardBatch(parsed, expect)`、`applyFilters(rows, filters)`、`toRecord(raw, source)` | `cli.mjs`、`sources/*.mjs` |
| `emit.mjs` | `CSV_HEADERS`、`csvHeaderLine()`、`toCsvRow(record)`、`appendCsv(dir, dateIso, records)` | `cli.mjs`；`CSV_HEADERS` 还被 `app/scripts/feed-contract.test.mjs` import |
| `sources/index.mjs` | `SOURCES`、`getSource(id)`、`allEndpoints()` | `cli.mjs`、`net.mjs`（白名单）、`check-feed-boundary.mjs` |
| `sources/meituan.mjs` | `id/label/channel/intervalHours/expect/endpoints/readOnlyEndpoints`、**`keywords`（数组）**、**`filters`（jobTypeAllow/titleDeny/titleAllow）**、`fetchJobs(ctx)`、`detailUrl(id)`、`parseList(json)` | `cli.mjs`、`sources/index.mjs` |
| `sources/shixiseng.mjs` | 同上 + `parseList(html)`、`decodeGlyphs(literal, table)`、`listUrl(keyword)`、`filters`（`jobTypeAllow: null`） | 同上 |

**依赖方向（禁止反向）**：`cli → sources → {net, normalize}`；`cli → {state, emit, io}`；`state → io`；`emit → io`；`tools → {net, io}`。
**`net.mjs` 不 import `io.mjs`**（它只需要 `fetch`/`AbortSignal`，`sleep` 自己写 3 行），这样「换传输层只改一个文件」才成立（ARCH §2.5）。
`normalize.mjs` 是**零 import** 的纯函数模块（字形表由 source 当参数传进来，不在它里面 import JSON）。

---

## 2. 网络层契约（`net.mjs`）

### 2.1 导出签名

```js
export class FeedError extends Error {
  /** @param {{ code: string, message: string, sourceId?: string, url?: string, status?: number,
   *            retries?: number, consecutiveRequests?: number, elapsedMs?: number, cause?: unknown }} init */
  constructor(init) { /* this.code / .sourceId / .url / .status / .retries / .consecutiveRequests / .elapsedMs */ }
}

/** 白名单判定：不通过直接 throw FeedError{code:'NOT_ALLOWED'} */
export function allowFetch(url, method = 'GET', sourceId) → { url, method, endpoint }

/** @param {{ method?: string, body?: unknown, headers?: Record<string,string>, sourceId: string,
 *            timeoutMs?: number, retries?: number }} opts */
export async function requestJson(url, opts) → { status, json, elapsedMs }
export async function requestText(url, opts) → { status, text, elapsedMs }
```

**错误码是封闭集合**（每个码都有唯一处置，见 §6）：

| `code` | 触发 | `details` 必带字段 |
| --- | --- | --- |
| `NOT_ALLOWED` | `allowFetch` 不通过 | `url` `method` `reason` |
| `NETWORK` | `fetch` 抛错（DNS/TLS/连接被重置） | `url` `cause.message` |
| `TIMEOUT` | 超过 `timeoutMs`（默认 15000） | `url` `timeoutMs` |
| `HTTP_STATUS` | 2xx 以外且不属于下面的封禁类 | `url` `status` |
| `BLOCKED` | `401/403/429/503`，或响应体命中 WAF 特征 `aliyun_waf_aa` / `error_code":40003` | `url` `status` `consecutiveRequests` `elapsedMs` |
| `BAD_BODY` | 该源 `parseList` 抛错 / 返回非预期结构 | `url` `status` `snippetHead`(前 200 字符) |
| `BUDGET` | 单源单轮请求数超过 20（§2.4） | `sourceId` `count` |

`FeedError` 的**字段名固定**为：`code`、`message`、`sourceId`、`url`、`status`、`retries`、`consecutiveRequests`、`elapsedMs`。
`cli.mjs` 只消费这几个字段拼日志，不许 `Object.keys(error)` 猜。

### 2.2 全局 1 并发（模块级 promise 链）

```js
// feed/net.mjs —— 模块级，进程内唯一
let chain = Promise.resolve();

function enqueue(task) {
  const run = chain.then(task);
  chain = run.then(() => undefined, () => undefined);   // ★ 吞掉结果只保留顺序
  return run;                                            // 调用方拿到的仍是带错误的 promise
}
```

- 语义：**同一进程内任何时刻最多 1 个请求在飞**，与源数无关；跨源也串行。
- 为什么不用 `Promise.all` + 信号量：档 1 只有 2 个源，串行总耗时上限 ≈ 2×(1 次请求 + 5 s)，简单到不需要并发原语。
- 测试钩子：`export function __queueDepth()` 返回当前排队数（`net.test.mjs` 用）。

### 2.3 单源（按 host）最小间隔 ≥ 5 s

```js
const lastAt = new Map();          // host → epoch ms
const MIN_GAP_MS = 5000;

// 在 enqueue 内、真正发请求前：
const gap = Date.now() - (lastAt.get(host) ?? 0);
if (gap < MIN_GAP_MS) await sleep(MIN_GAP_MS - gap);
lastAt.set(host, Date.now());
```

- 按 **host** 记，不按源 id：两个源若同 host（未来加学校就业网），也受同一条约束。
- 跨进程不生效（两个 `--source=` 并行跑会各算各的），所以 `README.md` 里写死：**一次只跑一个进程**。

### 2.4 超时与重试

- 超时：`AbortSignal.timeout(timeoutMs)`，默认 **15000 ms**（美团接口实测 0.45 s、实习僧页面实测 1.15 s / 详情页 2.38 s，15 s 是 6 倍余量）。
- 重试：**≤ 1 次**，且只对 `NETWORK`/`TIMEOUT` 重试；`422/4xx/5xx` 中除 `408` 外**一律不重试**。
  理由（读码 + ARCH §4）：重试风暴是「个人脚本被封」最常见原因；`BLOCKED` 重试会直接升级成封号。
- 单次运行的总请求预算：**每源 ≤ 20 个请求**（硬校验，超出抛 `FeedError{code:'BUDGET'}`）。档 1 每源只发 1 个请求，留着这条是为了将来加分页时不至于失控。

### 2.5 `allowFetch(url)` 的判定（三条，按顺序）

1. `new URL(url)` 能解析，且 `protocol` ∈ `{http:, https:}` —— 否则 `NOT_ALLOWED`（这也是安全上的第一道闸：`file:`/`data:`/`javascript:` 一律拒绝）。
2. URL 必须命中**某个源声明**的端点（`sources/index.mjs#allEndpoints()` 的并集）：
   - GET：`url.startsWith(endpoint.urlPrefix)`（实习僧要带 query，故用前缀）；
   - 非 GET：`url === endpoint.url && method === endpoint.method`（**精确相等**，避免 `/api/.../getJobList` 命中 `/api/.../getJobListEvil`）。
3. 非 GET 必须命中该源 `readOnlyEndpoints` 里的一条，且该条 **`readOnly === true`** 且 **`reason` 非空字符串**（去空白后长度 ≥ 10）。

**源声明长这样**（`sources/meituan.mjs`，实测 body 形状来自站点自己的请求，见附录 A-3）：

```js
export const endpoints = [];                       // 没有 GET
export const readOnlyEndpoints = [
  {
    method: 'POST',
    url: 'https://zhaopin.meituan.com/api/official/job/getJobList',
    readOnly: true,
    reason: '分页搜索接口；服务端无写入——同一 body 连发两次返回同一批数据（实测 totalCount 与首条 jobUnionId 相同）',
  },
];

// 搜索词（每条 = 1 个请求）；字段名必须是复数 keywords，body 形状 {page:{pageNo,pageSize}, keywords}
// ⚠ 不要把 jobType 塞进请求体：{... , jobType:["2"]} 会返回空 list（实测，附录 A-1b）
// expectIntern 声明「这批是否理应全是实习」：只对它为 true 的批次做 JOBTYPE_DRIFT 断言
export const keywords = [
  { q: '后端实习', expectIntern: true },
  { q: '后端', expectIntern: false },
];
```

`sources/shixiseng.mjs`：

```js
export const endpoints = [
  { urlPrefix: 'https://www.shixiseng.com/interns', reason: '未登录可见的公开列表页（清空 cookie 打开内容相同）' },
];
export const readOnlyEndpoints = [];               // 该源不发非 GET
```

**请求头**只允许 `Accept`、`Accept-Language`、`User-Agent`、`Content-Type`、`Referer`、`Origin`。
**禁止** `Cookie`、`Authorization`、`X-…token`（`net.mjs` 里做硬校验：出现即抛 `NOT_ALLOWED`）。这条与 PRD §4 的机器断言一一对应。

> 注：`net.mjs` 不 import `io.mjs`。`sleep` 自己实现（3 行），`nowIso` 由调用方传入或直接用 `new Date().toISOString()`。
> 这样 `net.mjs` 的依赖面是「只有 Node 内建 fetch/AbortSignal」，将来换成扩展 fetch 时只改这一个文件（ARCH §2.5 的可逆性）。

---

## 3. 状态与幂等（`state.mjs`）

### 3.1 `seen.json` 的精确 schema

> 路径：`<repo>/feed-out/state/seen.json`（`--out` 改的是 `feed-out` 那一层，`state/` 跟着走）。

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-11-30T12:20:06.084Z",
  "jobs": {
    "meituan:4697320043": {
      "sourceId": "meituan",
      "jobId": "4697320043",
      "firstSeenDate": "2026-11-30",
      "firstSeenAt": "2026-11-30T12:20:06.084Z",
      "lastSeenAt": "2026-11-30T12:20:06.084Z",
      "lastTitle": "AI全栈工程师"
    },
    "shixiseng:inn_zui4rxqyfui4": {
      "sourceId": "shixiseng",
      "jobId": "inn_zui4rxqyfui4",
      "firstSeenDate": "2026-11-30",
      "firstSeenAt": "2026-11-30T12:20:06.084Z",
      "lastSeenAt": "2026-11-30T12:20:06.084Z",
      "lastTitle": "后端开发"
    }
  }
}
```

字段规则：

| 字段 | 类型 | 规则 |
| --- | --- | --- |
| `firstSeenDate` | `YYYY-MM-DD`（**本地日期**） | **只在第一次见到该 jobKey 时写，此后永不覆盖**（这是幂等的唯一基石） |
| `firstSeenAt` | ISO 8601（UTC，带 `Z`） | 同上，只写一次 |
| `lastSeenAt` | ISO 8601 | **每次重跑都更新**（哪怕内容没变） |
| `lastTitle` | string | 每次更新（用于人工核对与跨源模糊比对的将来用途） |
| 其他任何字段 | — | **不写**（`seen.json` 只记「见过没见过、第一次是哪天」，不做第二份数据库） |

**本地日期为什么不能用 `toISOString().slice(0,10)`**：本机 `getTimezoneOffset()` = **-480**（UTC+8，实测）。
本地 00:00–07:59 跑的时候，UTC 还是前一天 ⇒ 文件名与 `投递日期` 会差一天，而 `firstSeenDate` 一旦写错就**永久错**（不覆盖）。
所以 `io.todayLocal()` 必须按本地分量拼：

```js
export function todayLocal(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
```

测试注入：`todayLocal(new Date('2026-11-30T00:30:00+08:00'))` 必须返回 `2026-11-30` 而不是 `2026-11-29` —— 这条进单测（用固定时间，不读 `Date.now()`）。

### 3.2 `jobKey` 的构造

```js
export function jobKey(sourceId, jobId) {
  if (!sourceId || !jobId) throw new Error('jobKey 需要 sourceId 与 jobId');
  return `${sourceId}:${jobId}`;
}
```

- `sourceId`：`meituan` / `shixiseng`（源注册表里的 `id`，小写，永不变）。
- `jobId`：源内稳定 id。美团 = `jobUnionId`（数字字符串，页面里是 string 类型，实测 `"4697320043"`）；实习僧 = `inn_` + 12 位小写字母数字（实测 `inn_zui4rxqyfui4`，正则 `/^inn_[0-9a-z]{8,20}$/`）。
- **绝不**用 URL 或岗位名当 key（ARCH §5.2 的理由：URL 会加追踪参数、岗位名会改字）。
- 单测断言：`jobKey('meituan','4697320043') === 'meituan:4697320043'`；`jobKey('shixiseng','inn_zui4rxqyfui4') === 'shixiseng:inn_zui4rxqyfui4'`；空 id 抛错。

### 3.3 重跑时到底发生了什么（按时序写死）

```
for each 源:
  1. 抓取 → parseList → rows（raw）
  2. guardBatch(rows, source.expect)             // §4：不合格整批丢弃，直接跳到 8
  3. toRecord() 逐行归一化（required 缺 → 丢行计数）
  4. 标题过滤（source.filters）→ matched / filtered
  5. 用【本次 seen 快照】判定 new = jobKey ∉ seen.jobs
  6. appendCsv(dir, today, newRecords)           // ★ 先写 CSV
  7. recordSeen(seen, matched, today) → 保存    // ★ 后写 seen（进度记录后置）
  8. markSource(health, ...) → 保存
```

**第 6 步必须在第 7 步之前**，这是有意的：

- 先 CSV 后 seen：万一在第 7 步崩了，下次会**重复输出**同一批行 → 导库时被 app 的去重键吃掉（`added=0`），**可见、可撤回**。
- 反过来（先 seen 后 CSV）崩了 ⇒ 这批岗位**永远不会再输出**，用户永远看不到，且没有任何报错。这是档 1 唯一不可接受的失败方向。

**CSV 是「追加」不是「重写」**：同一天第二次跑，只把本次新增的行**追加**到今天那个文件末尾（第一次创建时写表头）。
否则 10:00 那次的新行会把 08:00 那次的 20 行抹掉，而那 20 行已经在 seen 里、永远不会再出现。

### 3.4 写入方式（`io.mjs`）

- `writeJsonAtomic(file, value)`：写 `file + '.tmp'` → `renameSync` 覆盖。理由：`seen.json` 半截损坏 = 幂等基座塌了（PRD §6·Q4 的「失败出口」）。
- 读坏文件：`readJson` 解析失败**不抛**，返回 `fallback`，并把原文件改名 `seen.json.corrupt-<ts>`（保留证据），日志一行 `STATE_CORRUPT`。后果评估：最坏情况是「同一批岗位重复导入、库里多几条」，与 PRD §6·Q4 的失败出口一致。

---

## 4. 归一化契约（`normalize.mjs`）

### 4.1 统一记录（内部形状，**不是 CSV 形状**）

| 字段 | 类型 | required | 缺了怎么办 | 来源（美团 / 实习僧） |
| --- | --- | --- | --- | --- |
| `company` | string | **是** | **丢该行**，`dropped += 1`，原因 `MISSING_COMPANY` | 美团：**没有公司字段**，写常量 `美团`（见下）；实习僧：公司名（`title ellipsis` 段解码后） |
| `jobTitle` | string | **是** | 丢该行，`MISSING_TITLE` | `name` / 岗位名 |
| `city` | string | 否 | 留空，`missingCity += 1` | `cityList[0].name`（多城市取第一个，其余丢） / 城市 |
| `salary` | string | 否 | 留空，`missingSalary += 1` | **没有该字段**，留空 / 薪资原文（`100-180/天`） |
| `url` | string | **是** | 丢该行，`MISSING_URL` | `detailUrl(jobUnionId)` / 详情绝对链接（去 `?pcm=`） |
| `channel` | `'官网' \| '实习僧'` | **是** | 丢该行（不可能发生，声明式） | 源声明 |
| `sourceId` | string | 是 | 丢该行 | 源声明 |
| `jobId` | string | 是 | 丢该行 | `jobUnionId` / `inn_…` |
| `postedAt` | string\|null | 否 | null | `refreshTime`(epoch ms → ISO) / null |
| `fetchedAt` | ISO | 是 | 由 `net` 返回的 `elapsedMs`+开始时刻算 | 抓取时刻 |

**`missingCity` / `missingSalary` 的分母是 `cards`，不是 `kept`**：它们在 `toRecord` 里逐行累加，
而 `toRecord` 跑在 §4.3 过滤**之前**。所以美团的 `missingSalary` **恒等于 `cards`**（该源根本没有薪资字段，见上表）——
这是**预期行为，不是解析坏了**。反过来若哪天它小于 `cards`，说明美团开始返回薪资了，那时才该加字段映射。
同理 `missingCity` 也不该被当成「入库质量」指标：入库质量看 `kept` 行有多少缺城市，要算就在 `emit` 侧另算。
（示例 `lastResult` 里的 `cards=20 … missingSalary=20` 就是这么来的，不是笔误。）

**美团的 `公司` 为什么写常量**：「岗位在公司官网上」这件事本身就是事实，不是猜测；`Company.name` 落 `美团`，`channel` 落 `官网`。
副作用要写进 `feed/README.md`：**CSV 里所有美团行会归到同一个「公司」下**，用户在公司档案里看到「美团 20 条投递」。这是可接受的（本来就是同一家），但要说明。

**`岗位` 不许改写**（ARCH §5.1）：不加后缀、不去括号、不 trim 中间的空白，只 `trim()` 首尾。

### 4.2 批量护栏 `guardBatch(parsed, expect)` —— 判定顺序写死

```js
export function guardBatch(parsed, expect) {
  // parsed = { cards: number, rows: RawRecord[], glyphMisses: number, sourceId }
  // expect = { minRows: number, minCompleteness: 0.8 }

  // ① 卡片数护栏（先看「抓到的整页」有没有塌）
  if (parsed.cards === 0)  return { ok: false, reason: 'SELECTOR_DECAY', detail: 'cards=0' };
  if (parsed.cards < expect.minRows)
    return { ok: false, reason: 'SELECTOR_DECAY', detail: `cards=${parsed.cards} < minRows=${expect.minRows}` };

  // ② 字形护栏（只有实习僧会用到）
  if (parsed.cards > 0 && parsed.glyphMisses / parsed.cards > 0.2)
    return { ok: false, reason: 'GLYPH_DECAY', detail: `glyphMisses=${parsed.glyphMisses}/${parsed.cards}` };

  // ③ 字段完整率护栏（required 三件套都非空的行 / 卡片数）
  const complete = parsed.rows.filter(r => r.company && r.jobTitle && r.url).length;
  const rate = parsed.cards === 0 ? 0 : complete / parsed.cards;
  if (rate < expect.minCompleteness)
    return { ok: false, reason: 'FIELD_DECAY', detail: `completeness=${rate.toFixed(2)} < ${expect.minCompleteness}` };

  return { ok: true, rows: parsed.rows };
}
```

**顺序为什么是这个顺序**：`minRows` 与完整率都在**未过滤的原始行**上算，标题过滤（§4.3）在护栏**之后**跑。
否则「过滤把我们不想投的岗筛掉」会被误读成「源站改版了」，或者反过来——过滤太狠时把整批判成 decay。

`minRows` 取值（有依据，不是拍脑袋）：

| 源 | `expect.minRows` | 依据 |
| --- | --- | --- |
| 美团 | **10** | 实测 `keywords=后端` 返回 20 条/页；给 50% 余量（校招季/岗位下线会变少） |
| 实习僧 | **5** | 实测 20 条/页；实测 `total:105` ⇒ 首页不会空；给 75% 余量（该源标 `fragile`） |

`minCompleteness` 一律 **0.8**（ARCH §6 定的），实现里当常量导出 `MIN_COMPLETENESS = 0.8`，别散落在代码里。

### 4.3 两步过滤：① `jobType === 2`（结构化）② 标题 deny 词（启发式）

**必须先跑 ①，再跑 ②**，且两步都在 `guardBatch` **之后**（§4.2 已说明：护栏算的是未过滤的原始行）。

#### ① `jobType === 2`（美团，硬过滤）

实测枚举（完整版）：**`2` = 实习，`1` = 校招·技术/AI 类，`3` = 社招 + 校招管培**（§0 附表；
`"实习"` 10/10 是 `2`、`"后端"` 7/10 是 `3`、`"校招"` 9/10 是 `1`、`"秋招"`/`"应届"` 全 3 条是 `3`）。
档 1 取 `jobTypeAllow: [2]`，对上述歧义免疫：`2` 至今零例非实习。

```js
// sources/meituan.mjs 声明
export const filters = {
  jobTypeAllow: [2],          // 只留实习；1=校招·技术、3=社招+校招管培（别拿 3 当社招）
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|经理|主管|VP)/,
};
```

- `jobType` 不在 `jobTypeAllow` 里 ⇒ 丢该行，`filteredSocial += 1`，日志打 `filteredSocial=N`，**不写进 CSV**。
- **`jobType2` 是「通过 ① 的行数」**（名字沿用美团字段值，不是「过滤掉 2」）：`jobType2 = cards - filteredSocial`。它是 ① 与 ②③ 之间的中间量，必须打出来，否则 `kept` 变小的时候分不清是「口径不对」还是「不想投」。
- **这不是可选项**：搜 `"后端"` 的实测样本里 10 条只有 1 条 `jobType=2`，其余 9 条是社招。只靠标题正则（下一条）能滤掉 5 条，剩下 4 条是不含 deny 词的中级社招岗 —— 对一个 2028 届学生是纯噪声，而且**从标题上看不出来**（例：`AI后端开发工程师` 无 deny 词，但 `jobType=3`）。
- **监控作用**：只对**声明了 `expectIntern: true`** 的关键词批次断言（那种批次实测 20/20 都是 `jobType=2`）。若该批出现 `jobType ≠ 2` 的行，先打一行 `JOBTYPE_DRIFT`（说明接口语义或搜索行为变了），**再**按 `jobTypeAllow` 滤掉。断言用于发现变化，过滤用于保住正确性，两件事都要。
  `expectIntern: false` 的批次（如 `后端`，实测 17/20 就是社招）**设计上就该混**，只静默过滤，`--verbose` 时打一行 `social=N/M` 统计 —— 对每个关键词都断言 `jobType` 等于「每轮都喊狼来了」，喊到第三次就没人看了。
- **实习僧没有这个字段**（实习僧整站只有实习），声明 `jobTypeAllow: null` ⇒ 跳过这一步，不是「过滤 0 条」。

#### ② 标题 deny 词（两个源都声明）

**为什么美团必需**：实测 `keywords=后端` 的 20 条里，除了后端岗还有 `AI产品解决方案`、`大数据开发实习生`、`前端开发实习生`，
以及社招高级岗（`无人车资深后端研发工程师`、`点评技术—高级后端开发工程师`）。后者对一个 2028 届学生是纯噪声。

```js
// 每个源自己声明，normalize 只管执行；与 ① 的 jobTypeAllow 是同一个对象的两项
// expectIntern 是「声明的期望」：true = 这批理应全是实习（实测 20/20），false = 设计上就混社招
export const keywords = [
  { q: '后端实习', expectIntern: true },   // 每条 = 1 个请求
  { q: '后端',     expectIntern: false },
];
export const filters = {
  jobTypeAllow: [2],                          // 实习僧写 null
  titleDeny: /(资深|高级|专家|总监|架构师|负责人|经理|主管|VP)/,
  // 默认「设」白名单（取「不烦」那一支）；要「不漏」就把它设成 null，见本节末的实测对照
  titleAllow: /(后端|服务端|Java|Go|Python|全栈|Agent|大模型|数据开发|数据科学|数仓|大数据|基础架构|中间件|运维研发|研发工程师)/,
};
```

`titleAllow` 的三条纪律（缺一条就会变成「静默漏抓」）：

1. **它可以设成 `null`**（实习僧就设 `null`），但设了就必须打两个数：`kept=` / `filtered=`；
2. **`kept === 0` 且 `jobType2 ≥ 5` ⇒ `STATUS.md` 写一行 `FILTER_SUSPECT`**（`judgeAlerts()` 判定）：判据是「**有实习岗进来，但一条都没留下**」，不是「丢得多」。`filtered` 大是**设计选择**（默认这支白名单本来就故意狠），把它做成告警等于每轮都响、真出事那次反而没人看；`kept ≥ 1` 一律不报，`jobType2 < 5` 是样本下限；
3. 它只做「包含」判断，**不改写岗位名**（§4.1 的「不许改写」照旧）。

> `applyFilters(rows, filters)` 的签名不变，但**内部顺序固定为**：① `jobTypeAllow`（为 `null` 则跳过）→ ② `titleDeny` → ③ `titleAllow`（为 `null` 则跳过）。
> 两个计数器分开（`filteredSocial` / `filtered`），因为它们的含义完全不同：前者是「口径不对」，后者是「我们不想投」，日志里混成一个数就没法排错。
> **`filtered` 的定义写死**：`filtered = denied + allowMiss`，即 ② ③ 两步一共丢掉的行数（② 命中 deny 词，③ 未命中 `titleAllow` 或 `titleAllow` 设了但该行是空标题）。
> `--verbose` 时额外拆开打 `denied=N allowMiss=M`，默认那行只打合计 —— 因为「丢了多少」是天天要看的，「为什么丢」只在排错时要。

- 命中 `titleDeny` 的行**丢弃并计数** `denied += 1`（同时进 `filtered`），日志打印 `filtered=N`，**不写进 CSV**。
- **算术自洽**：`cards = jobType2 + filteredSocial`，`jobType2 = kept + filtered + dropped`。
  这条不是装饰 —— 工程师照这个式子写断言，`kept=2` 而 `filtered=0` 这种「少了 1 行但没人计数」的 bug 会当场红。
- 过滤发生在 `guardBatch` 之后 ⇒ 不影响 `minRows` 判定。
- **实测这条正则的收益**：拿本轮抓到的真实标题跑一遍 —— 美团 **`denied`=5/20**（注意：这 5 条全部落在 `jobType≠2` 的行上，
  所以两步过滤跑完后 `denied=0`；即 ① 已经把这些高级岗带走了，② 是**兜住 ① 漏掉的那一天**），命中的正好是
  `无人车资深后端研发工程师`(×2)、`高级后端开发工程师（AI Agent 方向）`、`接入网关-高级后端开发工程师`、
  `点评技术—高级后端开发工程师（公信力方向）`（全是社招高级岗）；实习僧 **`denied`=0/20**（`数字后端实习生`、`后端运维实习生` 都不含 deny 词）。
- 实习僧也声明同一条 `filters`（同一条正则，实测 0 命中）—— 声明它的理由不是「现在有用」，而是**两个源用同一套过滤语义**，
  以后加学校就业网时不用再想「这个源要不要滤」。
- 顺带记录一个实测现象：美团这 20 条里 `无人车资深后端研发工程师` 出现 **2 次**（`jobUnionId` 不同、城市/部门不同）。
  去重键是 `sourceId:jobUnionId` ⇒ 两条都会进库，标题相同、链接不同。这是**正确**行为（真的是两个岗），不要按标题去重。

**（实测）不设 `titleAllow` 会带进什么**：按附表第 3 条的方案（`keywords:"实习"` 宽搜 + `jobType===2`），
首页 20 条**全是** `jobType=2`（正确性没问题），但标题是这些：

```
前端技术组-日常实习-北京+上海 / 【无人车北斗实习】世界模型实习生 / 【实习】大模型评测实习生 /
AI 产品创意传播/增长实习生 / 【实习】数仓开发 / 实习-商业分析 / 【实习】境外酒店直连产品实习生 /
【实习】质量工程基建-项目实习生 / 餐饮代运营助理（实习） / 招聘实习生 ×3 / 产品实习生 / 品牌营销实习生 …
```

对一个后端/AI Agent 方向的人，这 20 条里能投的是 **2 条**（`【实习】大模型评测实习生`、`【实习】数仓开发`）。
两套实测口径并列如下（都是 `pageSize=20` 首页，判定 = `jobType===2` 且标题命中
`/(后端|服务端|Java|Go|Python|全栈|Agent|大模型|数据开发|数据科学|数仓|大数据|基础架构|中间件|运维研发|研发工程师)/`）：

| 方案 | 首页 20 条里 | 能投 |
| --- | --- | --- |
| `keywords:["实习"]` + `jobType===2` | 20 条全是实习 | **2** |
| `keywords:["后端"]` + `jobType===2` | 3 条实习（其余 17 条是社招，被 jobType 滤掉） | **2**（`后端开发工程师（实习）`、`大数据开发实习生`） |
| `keywords:["后端实习"]` + `jobType===2` | 20 条全是实习 | **3**（`后端开发工程师（实习）`、`运维研发实习生`、`数据科学实习生`） |

所以 `titleAllow` 的取舍是**明确的二选一，别含糊**：

- **要「不漏」** ⇒ 不设 `titleAllow`，`keywords:[{q:'实习', expectIntern:true}]`，接受每轮 ~18 条无关行（用户自己删）。
- **要「不烦」** ⇒ 设 `titleAllow`（默认取这一支），`keywords:[{q:'后端实习',expectIntern:true},{q:'后端',expectIntern:false}]`，每轮 ~3-5 条高相关行。
  代价是白名单写窄会误杀，所以必须带一条护栏：**`kept === 0` 且 `jobType2 ≥ 5` 时在 `STATUS.md` 写 `FILTER_SUSPECT`**
  （「有实习岗进来但一条没留下」——白名单或搜索词可能写错了），并把 `kept`/`filtered` 两个数打进日志。

`keywords` 是**数组**（每条 = 1 个请求，每项 `{ q, expectIntern }`）：默认两条（2 请求/轮），
想省请求就留一条，想要覆盖就加词 —— 这条口子留成配置，不要写成常量。

---

## 5. CSV 契约（`emit.mjs`）

### 5.1 表头（原样，7 列，顺序固定）

```js
export const CSV_HEADERS = ['公司', '岗位', '城市', '薪资', '链接', '来源', '投递日期'];
export function csvHeaderLine() { return CSV_HEADERS.join(','); }
```

七个表头的映射（**实测**：在 vitest 里用真的 `mapHeaders` 跑过，7/7 命中）：

| 表头 | 命中字段 | 别名表行号（读码） |
| --- | --- | --- |
| `公司` | `company` | `csvImport.ts:32` |
| `岗位` | `jobTitle` | `:33` |
| `城市` | `city` | `:38` |
| `薪资` | `salary` | `:39` |
| `链接` | `link` | `:40` |
| `来源` | `channel` | `:35` |
| `投递日期` | `appliedAt` | `:36` |

**不要**加 `状态` 列（缺列 ⇒ `status` 默认 `wishlist`，读码 `csvImport.ts:381`）；
**不要**加 `备注` 列（会写一条 `memo` 时间线，档 1 不需要）。

### 5.2 `投递日期` = **首次发现日**，写错会长草

事实（读码，逐条给行号）：

- 去重键 = `公司归一 | 岗位.trim() | appliedAt`（`csvImport.ts:463`；既有集合在 `:451-456`）。
- 日期缺失/认不出 ⇒ `normalizeDate(raw, todayIso)` 回退 `todayIso`（`:351`，函数体 `:181-192`）。

⇒ 如果 `投递日期` 写成「今天」，同一岗位**每天导一次就多一行**，而测试全绿、界面正常（PRD §4.2 已经把这个坑写成产品口径）。
所以：

```js
// emit.mjs —— appliedAt 只来自 seen，不来自「现在」
record.appliedAt = seen.jobs[key].firstSeenDate;   // 已是 YYYY-MM-DD
```

- 新建 jobKey 的那一行，`firstSeenDate` = **本次运行的本地日期**（`todayLocal()`），与文件名同源。
- 已在 seen 里的 jobKey **不会再出现在 CSV 里**（CSV 只输出新增行），所以不存在「第二次导入把日期改掉」的路径。
- 单测（在 feed 侧）：固定源数据跑两次（`today` 注入 D 与 D+1），断言第二次 `newRecords.length === 0`、`seen.jobs[key].firstSeenDate === D`。

### 5.3 序列化与编码

| 规则 | 值 | 理由 |
| --- | --- | --- |
| 编码 | UTF-8 **带 BOM**（`\uFEFF`） | Excel 双击打开不乱码；`parseCSV` 会 `replace(/^\uFEFF/,'')`（读码 `csvImport.ts:204`） |
| 换行 | `\n` | 与 `parseCSV` 的 CRLF 兼容无关（它两种都认），选 `\n` 免得多一个 `\r` 混进字段 |
| 引号 | 仅当字段含 `,` `"` `\n` 时用 `"` 包裹，内部 `"` → `""` | 与 `parseCSV`（`csvImport.ts:203-252`）的解析规则一致 |
| 空值 | 输出空串（不带引号） | `previewCSV` 里 `(line[index] ?? '').trim()` 得到空串 |
| 数值 | 全部当字符串 | `priority` 等数值列我们根本不输出 |

### 5.4 输出路径与文件名

```
<repo>/feed-out/jobs-2026-11-30.csv        ← 本地日期，一天一个文件，只追加
<repo>/feed-out/health.json
<repo>/feed-out/heartbeat.json
<repo>/feed-out/STATUS.md
<repo>/feed-out/state/seen.json
```

- 默认根目录：`<repo>/feed-out`（`cli.mjs` 里用 `io.repoRoot()` = `feed/` 的上一级）。
- `--out=<dir>` 覆盖，接受相对/绝对路径；目录不存在就 `mkdir -p`。
- `.gitignore` 增一行：`feed-out/`（产物全在里面；`state/` 是它的子目录，一并被忽略）。**不要**把 `feed-out/` 放进 `app/`（`check:bundle` 会把它算进体积，ARCH §2.3 已说明）。
- 文件名用**本地日期**，与 `投递日期` 同源（§3.1 的 UTC 坑同样适用）。

---

## 6. 健康度与日志（三份文件，三个读者）

| 文件 | 读者 | 谁写 | 频率 |
| --- | --- | --- | --- |
| `feed-out/health.json` | **机器**（将来的 app 侧展示 / 你的脚本） | `cli.mjs` | 每次运行，全量覆盖 |
| `feed-out/STATUS.md` | **人**（你自己，出问题第一眼看这个） | `cli.mjs` | 每次运行，全量覆盖 |
| `feed-out/heartbeat.json` | **下一次运行的 CLI 自己** | `cli.mjs` | 每次成功运行，全量覆盖 |

### 6.1 `health.json`

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-11-30T12:20:06.084Z",
  "sources": {
    "meituan": {
      "sourceId": "meituan",
      "label": "美团招聘官网",
      "status": "ok",
      "lastAttemptAt": "2026-11-30T12:20:06.084Z",
      "lastOkAt": "2026-11-30T12:20:06.084Z",
      "consecutiveFailures": 0,
      "lastError": null,
      "lastResult": { "cards": 20, "jobType2": 3, "filteredSocial": 17, "kept": 2, "dropped": 0, "filtered": 1, "denied": 0, "allowMiss": 1, "missingCity": 0, "missingSalary": 20, "new": 2 }
    },
    "shixiseng": {
      "sourceId": "shixiseng",
      "label": "实习僧",
      "status": "degraded",
      "lastAttemptAt": "2026-11-30T12:20:06.084Z",
      "lastOkAt": "2026-11-29T06:10:00.000Z",
      "consecutiveFailures": 2,
      "lastError": { "code": "SELECTOR_DECAY", "detail": "cards=0", "at": "2026-11-30T12:20:06.084Z" },
      "lastResult": null
    }
  }
}
```

`status` 是**封闭枚举**，判定规则写死（不许出现第四种）：

| 值 | 判定（按顺序，先命中先定） |
| --- | --- |
| `blocked` | 本次 `lastError.code === 'BLOCKED'`，或（今天是上次 `BLOCKED` 的 24 h 内且未成功过） |
| `degraded` | `consecutiveFailures >= 2`（ARCH §6：连续 2 轮 ⇒ `STATUS.md` 标 degraded） |
| `failed` | 本次失败但 `consecutiveFailures === 1` |
| `ok` | 本次成功（`guardBatch.ok === true` 且无异常） |
| `unknown` | 从来没有记录（文件缺失/首次运行前） |

`consecutiveFailures` 只在成功时清零；**只由 CLI 累计**（PRD F2 的裁决：app 不累计，app 只是显示器）。

### 6.2 `STATUS.md` 写什么（给人看，≤ 20 行）

```markdown
# feed 运行状态

- 本次运行：2026-11-30 20:20（本地）
- 输出：feed-out/jobs-2026-11-30.csv（新增 2 行）
- 上次成功：2026-11-30 20:20（0 小时前）

| 源 | 状态 | 上次成功 | 连续失败 | 本次 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 美团招聘官网 | ok | 11-30 20:20 | 0 | cards=20 jobType2=3 kept=2 filteredSocial=17 filtered=1 new=2 | 链接：详情页（已验证） |
| 实习僧 | degraded | 11-29 06:10 | 2 | SELECTOR_DECAY cards=0 | 连续 2 轮为空，可能改版；按 §0.2 的退出条件计时（2 周内 >3 次就移除，别硬修） |
```

`STATUS.md` 里**必须出现「上一次成功距今几小时」**：这是 ARCH §6 心跳兜底的落点（`now - heartbeat.ranAt > 36 h` 时在这一行写
`⚠ 上次成功是 X 小时前，中间可能漏了几轮`）。

### 6.3 `heartbeat.json`

```json
{ "ranAt": "2026-11-30T12:20:06.084Z", "sourceCount": 2, "okCount": 1, "rows": 6, "outFile": "jobs-2026-11-30.csv", "cliVersion": "1" }
```

- 只在**整体成功**（至少一个源 ok）时写；全源失败时**不写**（否则心跳会骗人）。
- 谁读：下一次 `cli.mjs` 启动时读，`now - ranAt > 36 h` → 在 `STATUS.md` 与 stdout 各打一条 `⚠`。
  第二道确认（人工）：`schtasks /query /v /tn "job-desk-feed" | findstr "Last Result"`。

---

## 7. CLI 参数与退出码（`cli.mjs`）

```
node feed/cli.mjs [--once] [--source=<id>] [--dry-run] [--out=<dir>] [--force] [--verbose]
```

| 参数 | 语义（写死，不留解释空间） |
| --- | --- |
| `--once` | 跑一轮「到期」的源（默认行为，可不写）。到期 = `health.sources[id].lastOkAt` 缺失，或距现在 `>= intervalHours`。**这是护栏，不是定时器**：它保证你把计划任务设成每 2 h 时，实习僧不会被每 2 h 打一次 |
| `--source=<id>` | 只跑这一个源，**忽略到期判断**（人工触发就该跑）。id 不认识 ⇒ 退出码 2，打印可用 id 列表 |
| `--force` | 忽略到期判断，跑所有源 |
| `--dry-run` | 不发任何写操作：不写 CSV / seen / health / STATUS / heartbeat，只打印「会做什么」：每个源的 due/skip 判定、解析出的行数、会新增几行、前 3 行 CSV 预览 |
| `--out=<dir>` | 产物根目录，默认 `<repo>/feed-out` |
| `--verbose` | 打印每个源的 URL、状态码、耗时、`consecutiveRequests`/`elapsedMs` |

**退出码**：

| 码 | 含义 | 副作用 |
| --- | --- | --- |
| `0` | 所有被点到名的源都 ok（含「因未到期而跳过」） | 正常落盘 |
| `1` | **至少一个源失败**，但**已成功源的结果必须已经落盘** | CSV/seen/health 已写；失败源在 health 里 `failed/degraded/blocked` |
| `2` | 用法错误（未知参数/未知 `--source`/`--out` 不可写） | 什么都不写 |

**「已成功的源要保留」的实现要点**：每个源独立 `try/catch`，抓完就**立即落盘**（CSV 追加 + 立刻 `saveSeen` 一次），
只有 `health` 在所有源跑完后统一写一次（它是汇总视图）。**不许**「全部抓完再统一写」——那样一个源抛错会把另一个源已经拿到的成果一起丢掉。

**stdout 输出形状**（一行一源，便于 `| tee` 和肉眼扫）：

```
[meituan]   due  ok    cards=20 jobType2=3 kept=2 filteredSocial=17 filtered=1 new=2  (0.6s)
[shixiseng] skip      未到期：上次成功 5.2 h 前（intervalHours=6）
[shixiseng] due  FAIL  SELECTOR_DECAY cards=0
→ 写 feed-out/jobs-2026-11-30.csv（新增 2 行）
```

**计划任务配方**（写进 `feed/README.md`，档 1 不自动安装）：

```
schtasks /create /tn "job-desk-feed" /tr "node \"F:\...\job-desk\feed\cli.mjs\" --once" /sc hourly /mo 2 /f
```

每 2 h 唤起 + 每源自己的 `intervalHours` 到期判断 ⇒ 美团 12 次/天、实习僧 4 次/天，与 ARCH §3 的承诺一致。

---

## 8. 门禁规格

### 8.1 `check:feed-boundary`（`app/scripts/check-feed-boundary.mjs`）

扫描根：`<repo>/feed`（相对路径，与 `check-no-network.mjs` 的 `SCAN_ROOTS` 同风格）。扫 `.mjs` / `.js` / `.json`。

**导出纯函数** `scanFeedSource(relPath, source)` → `Array<{ rule, line, snippet, why }>`（与 `check-no-network.mjs` 的 `scanSource` 同构，便于写自测）。

| # | 规则 | 扫什么 | 命中什么即失败 |
| --- | --- | --- | --- |
| R1 | 网络 API 单点 | `feed/**`（含 `sources/`） | `\bfetch\s*\(`、`\bXMLHttpRequest\b`、`new\s+WebSocket`、`\bnew\s+EventSource\b`、`node:https?`、`require\(['"]https?` —— **只允许出现在 `feed/net.mjs`** |
| R2 | `node:` 单点 | `feed/**` | `from 'node:` / `import('node:` —— 只允许 `feed/net.mjs`、`feed/io.mjs`；`feed/**/*.test.mjs` 额外允许 `node:test`、`node:assert/strict` 两条 |
| R3 | 不许出现浏览器全局 | `feed/**` | `\bdocument\.`、`\bwindow\.`、`\blocalStorage\b`、`\bindexedDB\b`、`\bnavigator\.` |
| R4 | 不许 import app 运行时 | `feed/**` | 任何 `from '<相对路径里出现 app/src/'` 的 `import`；**`import type …` 放行** |
| R5 | 不带身份 | `feed/**` | **凭据头的字面量**：`/['"](?:Cookie\|Authorization\|Proxy-Authorization\|X-Api-Key)['"]\s*:/`、`credentials\s*:\s*['"]include`、`document\.cookie`。★ **只匹配「像请求头的写法」，不匹配这个词本身** —— 否则 `shixiseng.mjs` 里那句正当的 `reason: '未登录可见的公开列表页（清空 cookie 打开内容相同）'` 会把自己的门禁打红 |
| R6 | 非 GET 必须命中只读声明 | `feed/sources/*.mjs` + `feed/net.mjs` | 出现 `method: 'POST'`（或 PUT/PATCH/DELETE）的文件，必须**同时**声明 `readOnlyEndpoints` 且该数组里有 `method` 相同、`readOnly === true`、`reason` 长度 ≥ 10 的条目；`net.mjs` 必须出现 `allowFetch(` 调用（证明运行时也校验，不只靠静态） |
| R7 | 源声明完整性 | `feed/sources/*.mjs`（**动态 import** 后校验） | 每个模块必须导出 `id`(string)、`label`(string)、`channel`(string)、`intervalHours`(number ≥ 1)、`expect.minRows`(number ≥ 1)、`endpoints`(array)、`readOnlyEndpoints`(array)、`fetchJobs`(function)；缺一个即失败 |

**为什么 R7 用动态 import**：结构与「注册表能不能跑起来」是同一件事，静态扫只能看字符串。`import()` 失败本身就是最有价值的一条报错（语法错、循环依赖、`glyphs.json` 坏了都会在这里红）。

**每条规则的「故意违反 → 红」例子（这 7 条都要能跑，写进自测）**

| 规则 | 故意写进去的代码 | 期望输出 |
| --- | --- | --- |
| R1 | 在 `feed/normalize.mjs` 加 `const r = await fetch('https://x')` | `normalize.mjs:N [R1] network API outside net.mjs`，退出 1 |
| R2 | 在 `feed/normalize.mjs` 加 `import { readFileSync } from 'node:fs'` | `[R2] node: import outside net.mjs/io.mjs` |
| R3 | 在 `feed/emit.mjs` 加 `localStorage.setItem('a','b')` | `[R3] browser global` |
| R4 | 在 `feed/normalize.mjs` 加 `import { safeHref } from '../../app/src/lib/util'` | `[R4] imports app runtime module` |
| R5 | 在 `feed/net.mjs` 的 headers 里加 `Authorization: 'Bearer x'`（或 `'Cookie': c`） | `[R5] credential header`；**反例必须也有一条**：在注释里写「不读 cookie」**不允许**报红 |
| R6 | 把美团的 `readOnlyEndpoints` 清空但留下 `method:'POST'` | `[R6] POST without readOnlyEndpoints entry` |
| R7 | 删掉 `shixiseng.mjs` 的 `expect` 导出 | `[R7] source shixiseng missing expect`（来自动态 import 校验） |

`check-feed-boundary.test.mjs`（vitest 自动收）对 `scanFeedSource` 喂**字符串**：R1–R6 各 1 条 + R5 的反例 1 条（注释里写 `cookie` 不许红），R7 用临时目录造两个假源做正例/反例。共 9 条。

**接入 `verify`**：`"check:feed-boundary": "node scripts/check-feed-boundary.mjs"`，并加进 `verify` 串联里
（放在 `check:no-network` 之后，理由：这两条是同一个承诺的两面——「页面不发请求」+「发请求的只在一个文件里」）。

### 8.2 `check:feed-contract`（`app/scripts/feed-contract.test.mjs`，vitest）

```js
import { describe, expect, it } from 'vitest';
import { FIELD_ALIASES, mapHeaders, normalizeHeader } from '../src/lib/csvImport';
import { CSV_HEADERS, csvHeaderLine, toCsvRow } from '../../feed/emit.mjs';

const sampleRecord = {
  company: '美团', jobTitle: 'AI全栈工程师', city: '北京市', salary: '',
  url: 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043',
  channel: '官网', appliedAt: '2026-11-30',
};

describe('feed CSV ↔ csvImport 契约', () => {
  it('7 个表头全部能映射到 FIELD_ALIASES（不认的列 = 0）', () => {
    const mapped = mapHeaders(CSV_HEADERS);
    expect(mapped.map((c) => c.field)).toEqual(['company','jobTitle','city','salary','link','channel','appliedAt']);
    expect(mapped.filter((c) => c.field === null)).toHaveLength(0);
  });

  it('别名表没有被改名（防止「表头还在、别名没了」的静默退化）', () => {
    for (const h of CSV_HEADERS) {
      const hit = Object.values(FIELD_ALIASES).flat().some((a) => normalizeHeader(a) === normalizeHeader(h));
      expect(hit, `${h} 不在别名表里`).toBe(true);
    }
  });

  it('反证：认不出来的表头一定是 null（证明上面两条不是永真）', () => {
    expect(mapHeaders(['备注一下'])[0].field).toBeNull();
  });

  it('csvHeaderLine() 与 CSV_HEADERS 一致、且 toCsvRow 列数相同', () => {
    expect(csvHeaderLine().split(',')).toEqual([...CSV_HEADERS]);
    expect(toCsvRow(sampleRecord).split(',').length).toBe(7);   // sampleRecord 无逗号/引号
  });
});
```

- **在 `verify` 里的形态**：`npm test`（vitest）自动跑（`include` 已含 `scripts/**/*.test.mjs`，读码 `app/vitest.config.ts`）。
- 单跑：`npm run check:feed-contract`。
- **故意违反 → 红**：把 `emit.mjs` 的 `岗位` 改成 `职位名称X` ⇒ 第 1 条 `expected null → ...` 红；
  把 `csvImport.ts` 的 `jobTitle` 别名里的 `岗位` 删掉 ⇒ 第 2 条红。

---

## 9. 测试清单（哪些是纯函数、几 条、断言什么）

**两套 runner，分工写死**：
- `feed/**/*.test.mjs` → **`node --test`**（零依赖，跑的就是 `.mjs` 本体）。入口：`"test:feed": "node --test \"../feed/**/*.test.mjs\""`（在 `app/package.json` 里，cwd 是 `app/`）。
- `app/scripts/*.test.mjs` → **vitest**（要 import TS 的两条门禁测试）。

> 实测：`node --test "feed/**/*.test.mjs"`（含引号）通过；`node --test feed/`（目录参数）在本机 Node 22.22.2 上**失败**（`Cannot find module '...\feed'`），所以命令必须用**带引号的 glob**。从 `app/` 跑 `"../feed/**/*.test.mjs"` 也实测通过。

| 文件 | runner | 条数 | 断言（逐条要点） |
| --- | --- | --- | --- |
| `feed/normalize.test.mjs` | node --test | **12** | ① `jobKey` 两源各 1 条 + 空 id 抛错 = 3；② required 缺失：缺 company / 缺 title / 缺 url 各丢行且 `dropped` 计数 = 3；③ optional 缺失：缺 city / 缺 salary 各留空且 `missingX` 计数 = 2；④ `guardBatch`：`cards=0` → `SELECTOR_DECAY`；`cards=4 < minRows=5` → `SELECTOR_DECAY`；完整率 3/5=0.6 → `FIELD_DECAY`；完整率 4/5=0.8 → ok = 4 |
| `feed/state.test.mjs` | node --test | **6** | ① 新 job 写入 `firstSeenDate=注入的 today`；② 同 job 次日重跑：`firstSeenDate` **不变**、`lastSeenAt` 变 = 2 条；③ `todayLocal(new Date('2026-11-30T00:30:00+08:00')) === '2026-11-30'`（UTC 坑）；④ 坏 JSON → 返回 fallback + 原文件被改名 `.corrupt-*`；⑤ `writeJsonAtomic` 后文件可 `JSON.parse` |
| `feed/emit.test.mjs` | node --test | **8** | ① `CSV_HEADERS.length === 7`；② `csvHeaderLine()` 精确等于 `公司,岗位,城市,薪资,链接,来源,投递日期`；③ 含逗号的字段被 `"` 包裹；④ 含 `"` 的字段内部 `"` → `""`；⑤ 首行带 BOM；⑥ 第一次 `appendCsv` 写表头 + N 行；⑦ 第二次 `appendCsv` **只追加**、表头不再写（读回文件行数 = 1 + N + M）；⑧ `appliedAt` 取的是 record 里的值，函数内**不读** `Date.now()`（用固定 record 断言输出字符串） |
| `feed/net.test.mjs` | node --test | **7** | `allowFetch` 白名单（**不发真请求**）：① 允许美团 POST getJobList；② 拒绝 `http://evil`；③ 拒绝 `file:`；④ 拒绝未声明的 GET 前缀；⑤ 拒绝「POST 到只声明了 GET 前缀的 URL」；⑥ 拒绝 `method:'POST'` 但 `readOnlyEndpoints` 为空（构造假 source）；⑦ 请求头里带 `Authorization` 时抛 `NOT_ALLOWED` |
| `feed/sources/shixiseng.test.mjs` | node --test | **6** | 用**签入的 fixture**（`feed/sources/__fixtures__/shixiseng-page.html`，从本轮实测页面截 2 张卡片，**不是全页 591 KB**）：① 解析出 2 张卡；② 岗位名 = `后端开发`；③ 薪资 = `100-180/天`；④ 城市 = `广州`；⑤ 链接 = `https://www.shixiseng.com/intern/inn_zui4rxqyfui4`；⑥ 表外码位 → `\uFFFD` + `missing=1` |
| `feed/sources/meituan.test.mjs` | node --test | **5** | 用 fixture（`__fixtures__/meituan-list.json`，2 条）：① 解析 2 条；② `detailUrl('4697320043') === 'https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043'`；③ 多城市取第一个；④ `refreshTime`(ms) → ISO 正确；⑤ `salary` 为空且 `missingSalary` 计数 |
| `feed/cli.test.mjs` | node --test | **5** | 告警判据（纯函数，不跑 CLI）：① 真实数 `jobType2=22 kept=4 filtered=18` ⇒ `filterSuspect===false`（防回归关键条）；② `jobType2=22 kept=0` ⇒ `true`；③ `jobType2=2 kept=0` ⇒ `false`（样本下限）；④ `kept=1` ⇒ `false`；⑤ `judgeJobTypeDrift`：`expectIntern:true` 批次混入 1 条 `jobType=3` ⇒ `drift===true`，`expectIntern:false` 批次 17/20 社招 ⇒ `drift===false`（反向再断言同一批数据标成 true 时必须报） |
| `app/scripts/feed-contract.test.mjs` | vitest | **4** | 见 §8.2 |
| `app/scripts/check-feed-boundary.test.mjs` | vitest | **9** | R1–R6 各 1 条（喂字符串，断言 `rule` 与 `line`）+ R5 **反例** 1 条（注释里写 `cookie` 不许报红）+ R7 正例/反例各 1 条 |

**fixture 纪律**：两个 fixture 都是**最小片段**（2 条），不是整页。理由：591 KB 的 HTML 进仓库等于把别人的页面存一份（PRD 附录 Q3「不存原始 HTML」的同一条原则）；而且整页 fixture 会让「改版」这件事在测试里永远绿。

**必测清单对照**（主理人点名的 5 项都覆盖了）：`jobKey` 构造（normalize ①）、`normalize` required/optional 分支（normalize ②③）、`firstSeenDate` 不被覆盖（state ②）、CSV 表头（emit ①② + contract ①）、`allowFetch` 白名单（net ①–⑥）、`expect.minRows` 触发丢弃（normalize ④）。

---

## 10. 明确不做（档 1 边界）

| 不做 | 为什么 | 什么时候重开 |
| --- | --- | --- |
| **定时 / 计划任务安装** | 档 1 是「你手动跑一条命令」。`--once` 的到期判断只是护栏，不是调度器 | 档 2（`schtasks` 配方写在 README，用户自己装） |
| **通知（桌面/邮件/手机）** | 需要常驻进程或服务器 ⇒ T1/T2 | T1 有触发条件后 |
| **JD 正文落库（`jdText`/`jdCapturedAt`）** | 每条正文 = 一次请求（20 条 = 20 次），是档 3 的限流预算问题 | 档 3 |
| **链接探活（HEAD / dead-links.csv）** | 同上；且档 1 的 `链接` 全部实测可打开（美团 2/2、实习僧 1/1） | 档 3 |
| **跨源去重（`fuzzyKey` / `duplicates.csv`）** | 两个源的岗位集合目前几乎不重叠；宁可多一条让用户删（ARCH §6） | 档 2（有 `sourceKey` 之后） |
| **任何新 npm 依赖** | `feed/` 只用 Node 内建（`fetch`/`zlib`/`fs`/`path`/`url`）。加依赖 = 把「一个 .mjs 自己修」变成「装依赖 + 锁版本」 | 永不（除非 Node 内建做不到） |
| **app 侧任何改动**（新存储键、新 schema、新 UI） | PRD §6·Q4 的裁决：比对与缓存都不进 app | 档 2 的 `sourceKey`/`firstSeenAt` |
| **实习僧翻页** | 实测 20 条/页、`total:105`；翻页 = 请求数 ×N，直接踩「约 6 次/URL 后 403」那条线（ARCH 实测，本轮**未复验**）。首屏 20 条足够 | 档 2，且要先测出恢复窗口 |
| **美团翻页 / 多条关键词** | 实测排序**不是**纯 `refreshTime` 倒序（A-1），所以「页 1 = 最新 20 条」不成立，只取页 1 一定会有漏。翻页或多关键词都能补覆盖，但每多一页/多一个词 = +1 请求/轮，先按 1 请求/轮跑两周看漏得厉不厉害 | 档 2（`keywords` 已是数组，加词只改配置） |
| **`--serve` / HTTP 接口** | 一旦开端口就不再是「本地文件 + 一次性 CLI」 | 永不 |
| **cookie / 登录态 / 验证码** | PRD §8 边界①，永久禁止 | 永不 |
| **存原始 HTML** | 等于在自己机器上建招聘站镜像（PRD Q3） | 永不 |

---

## 附录 A · 本轮实测命令与输出（可复现）

> 环境：Windows 10 / Node 22.22.2 / Git Bash；UA = `Chrome/124.0.0.0`；单请求、无并发。日期 2026-11-30。

**A-1 美团列表：单数 `keyword` 被忽略、复数 `keywords` 生效（含 0 条对照）**

```
curl -s -X POST https://zhaopin.meituan.com/api/official/job/getJobList \
 -H 'Content-Type: application/json' -H 'Referer: https://zhaopin.meituan.com/web/position' \
 --data '{"pageNo":1,"pageSize":10,"keyword":"后端","cityList":[]}'
→ 200, 55,621 B; data.page = {"pageNo":1,"pageSize":20,"totalPage":166,"totalCount":3302}
```

同 body 把关键词换成 `zzzzqqq` → `totalCount` 仍 3302、首三条仍 `AI全栈工程师 / AI后端开发工程师 / 智能商业分析师（BA/DS）`
⇒ 这个**单数 `keyword` + 顶层 `pageNo/pageSize`** 的 body 里，三个字段一个都没被读。

**对照实验**（把形状换成站点自己的 `{page:{…}, keywords}`，只换 `keywords`）：

```
keywords:"zzzqqqxxx" → 200; totalCount=0;  list=[]
keywords:"后端"      → 200; totalCount=60; 首页 20 条 jobType={1:4, 2:3, 3:13}
keywords:"实习"      → 200; totalCount=334; 首页 20 条 jobType={2:20}
keywords:"后端实习"  → 200; totalCount=343; 首页 20 条 jobType={2:20}
```

**无意义关键词返回 0 条 ⇒ 搜索是生效的。** 这一条是判据。
（本文第一版用单数 `keyword` 测 nonsense 得到 3302，据此写成「服务端不按关键词过滤」，**结论错误**；
是主理人用 `keywords:"zzzqqqxxx"` 的对照推翻的，我复跑确认了 0 条。）

**排序不是纯 `refreshTime` 倒序**（实测）：`keywords:"实习"` 的 20 条 `refreshTime` 并非递减；
`keywords:"后端"` 在 `pageSize=10` 与 `pageSize=20` 两次请求里首页首条也不同。
⇒ **不能假设「第 1 页 = 最新 20 条」**，所以「只取页 1」会有漏，提高覆盖只能靠多条关键词或翻页（默认都不做，见 §10）。

**A-1b `jobType` 只在本地过滤，不能塞进请求体** — 一个会让人白调一小时的坑

```
{"page":{"pageNo":1,"pageSize":20},"keywords":"后端","jobType":["2"]}
→ 200，但响应里没有 data.page、data.list = []（服务端不接受这个过滤，返回空）
```

⇒ 请求体里 `jobType` 必须是 `[]`（站点自己发的就是 `[]`），实习过滤在 `filters.jobTypeAllow` 里做（§4.3）。

**A-2 美团 `list[0]` 的键（25 个，无 URL 字段）**

```
jobUnionId,name,projectId,projectName,jobType,jobSpecialCode,jobSource,jobStatus,jobFamily,
jobFamilyGroup,cityList,workYear,department,desc,departmentIntro,jobDuty,jobRequirement,
precedence,highLight,otherInfo,firstPostTime,refreshTime,tag,expiredTime,socialRecommendJob
```

**A-3 站点自己的请求体（headless Edge + `Network.requestWillBeSent` 抓的）**

```
{"page":{"pageNo":1,"pageSize":10},"jobShareType":"1","keywords":"后端","cityList":[],
 "department":[],"jfJgList":[],"jobType":[],"typeCode":[],"specialCode":[],
 "u_query_id":"…","r_query_id":"…"}
```

带这个形状复跑：`{"page":{"pageNo":1,"pageSize":20},"keywords":"后端"}` → `totalCount=60`，20 条全是后端岗。

**A-4 实习僧列表页**

```
curl -s 'https://www.shixiseng.com/interns?keyword=%E5%90%8E%E7%AB%AF&city=%E5%85%A8%E5%9B%BD'
→ 200, 591,108 B, 1.15 s
```

统计：`data-intern-id` 20、`class="…intern-wrap…"` 20、`intern-wrap` 子串 44（24 处在 CSS 里）。

**A-5 字体与 PUA**

```
页面内：<style>@font-face { font-family: myFont; src: url(/interns/iconfonts/file?rand=0.8929916224467376); }</style>
GET https://www.shixiseng.com/interns/iconfonts/file?rand=0.8929916224467376 → 200, 10,396 B, wOFF
GET 同一端点 rand=0.5199824780485045                          → 200, 10,396 B  ★ 与上一次逐字节相同
```

wOFF 解包（`zlib.inflateSync` 解 11 张表）：`cmap` 99 条、其中 PUA 98 条；`post` 版本 `0x00020000`，字形名形如 `uni30` / `uni7A0B`。
⇒ 98/98 解出，落在 PUA 区间 98/98，两次下载映射零差异。

**A-6 详情页 URL（headless Edge 渲染）**

```
open https://zhaopin.meituan.com/web/position/detail?jobUnionId=4697320043
→ title: "职位详情 | 美团招聘"
→ innerText 前 5 行：首页 / … / AI全栈工程师 / 应届-校园招聘 / 工作地点：北京市、上海市、成都市、深圳市
```

反例：`/web/position?jobUnionId=4697320043` → 列表页（2361 字）；`detail?jobUnionId=999999999` → 空详情页（199 字）。

**A-7 交叉验证 getJobDetail**

```
POST /api/official/job/getJobDetail {"jobUnionId":"4697320043","jobShareType":"1"} → status 1, name "AI全栈工程师"
POST 同端点                          {"jobUnionId":"4697280304",…}          → status 1, name "AI后端开发工程师"
```

**A-8 实习僧详情页**

```
GET https://www.shixiseng.com/intern/inn_zui4rxqyfui4 → 200, 558,678 B
<title>后端开发实习招聘-花姐伴你实习生招聘-实习僧</title>
```

**A-9 工程侧四连测**

```
cd app && npx vitest run scripts/__probe_feedContract.test.mjs   → 1 passed（TS + feed/*.mjs 同文件 import 成功）
cd app && npx tsc --noEmit                                        → 0（该文件存在时）
cd app && npx eslint scripts/__probe_feedContract.test.mjs        → 0
cd app && node --test "../feed/**/*.test.mjs"                     → pass 1 fail 0
```

`src/lib/*.test.ts` 版本（作废方案）：`tsc --noEmit` 报
`error TS7016: Could not find a declaration file for module '../../../feed/emit.mjs'`。
`node --test feed/`（目录参数）：`Error: Cannot find module '...\feed'`。

**A-10 §8.2 那四条断言逐条跑过**（`app/scripts/__probe2.test.mjs`，4 tests passed）：

```
FIELDS: ["company","jobTitle","city","salary","link","channel","appliedAt"]   ← toEqual 断言成立
别名表含全部 7 个写法 → 通过
反证 mapHeaders(['备注一下'])[0].field === null → 通过
csvHeaderLine().split(',') 与 CSV_HEADERS 相等 → 通过
```

> 探针文件（`feed/emit.mjs`、`app/scripts/__probe_feedContract.test.mjs`、`app/scripts/__probe2.test.mjs`）
> 跑完已删除；`git status` 只剩 `?? docs/IMPL-feed-v1.md`。

---

## 附录 B · 两个源的字段映射速查

| CSV 列 | 美团（`sources/meituan.mjs`） | 实习僧（`sources/shixiseng.mjs`） |
| --- | --- | --- |
| `公司` | 常量 `美团` | `class="title ellipsis"` 段，字形解码后（实测 `花姐伴你`、`得物App`、`鹏博士电信传媒集团股份有限公司（北京）`） |
| `岗位` | `name`（实测 `AI全栈工程师`） | `class="title ellipsis font"` 段，字形解码后 |
| `城市` | `cityList[0].name`（多城市取第一个） | `class="city ellipsis"`（实测 `广州`/`全国`） |
| `薪资` | 留空（接口无该字段） | `class="day font"` 解码后（实测 `100-180/天`、`200/天`） |
| `链接` | `detailUrl(jobUnionId)`（§0.1，已验证） | `href` 去掉 `?pcm=…`（已验证 200） |
| `来源` | `官网` | `实习僧` |
| `投递日期` | `seen.firstSeenDate` | 同 |
| jobId | `jobUnionId`（string） | `inn_` + 12 位（`/inn_[0-9a-z]{8,20}/`） |
| 排序 | 服务端按 `refreshTime` 倒序（实测：20 条 `refreshTime` 严格递减） | 页面默认排序 |
| 每轮请求数 | 1 | 1 |

---

## 附录 C · 实习僧字形表（`feed/sources/shixiseng-glyphs.json` 全文）

98 条，PUA 码位（小写 hex）→ 真字符。**必须整表签入**，不要跑一次拉一次（字体随机参数只是 cache-buster，实测内容相同）。

```json
{
  "e007": "0", "e030": "g", "e05b": "N", "e06b": "y", "e18f": "程", "e1a3": "X", "e1e2": "P", "e24d": "e",
  "e2d4": "财", "e2d5": "q", "e2f6": "端", "e327": "t", "e3ac": "r", "e40d": "设", "e422": "件", "e46b": "Q",
  "e4ef": "a", "e525": "T", "e533": "K", "e550": "h", "e58f": "招", "e640": "Y", "e6e5": "V", "e6f7": "Z",
  "e703": "d", "e73e": "前", "e76a": "i", "e781": "u", "e7d9": "j", "e7df": "银", "e7e4": "互", "e83d": "U",
  "e86f": "行", "e89b": "p", "e8c6": "三", "e8d0": "H", "e91c": "软", "e91d": "J", "e940": "w", "e965": "市",
  "e97d": "I", "e9d9": "天", "ea35": "z", "ea6e": "联", "ea98": "k", "eaca": "s", "ead4": "广", "ead5": "2",
  "eb0e": "一", "eb4a": "5", "eb5b": "计", "eb97": "9", "ebc6": "v", "ebdd": "个", "ebe5": "月", "ebea": "四",
  "ec74": "聘", "ec88": "人", "ede5": "o", "edfc": "B", "ee0f": "c", "ee37": "会", "eec7": "场", "eef4": "O",
  "ef28": "周", "ef62": "3", "ef77": "1", "efa1": "S", "efb9": "b", "efcf": "W", "efdc": "E", "f079": "7",
  "f0c6": "R", "f0ff": "告", "f13b": "L", "f165": "f", "f188": "l", "f1fa": "年", "f218": "A", "f277": "工",
  "f2f1": "F", "f308": "网", "f396": "6", "f3a3": "8", "f3a8": "二", "f3d3": "m", "f482": "M", "f4b1": "n",
  "f4c1": "4", "f5cf": "C", "f653": "五", "f677": "x", "f728": "师", "f756": "D", "f7c2": "作", "f7c5": "G",
  "f84f": "政", "f897": "生"
}
```

**重生成算法**（`feed/tools/refresh-glyphs.mjs`，P1，手工跑，不进 `verify`）：

```
1) GET 列表页（经 net.mjs，走 allowFetch）→ 正则取 @font-face 里的 url(/interns/iconfonts/file?rand=…)
2) GET 该 url → ArrayBuffer → io.inflate 解 wOFF：读 44 字节头 + numTables×20 字节表目录，
   compLength < origLength 的表用 zlib.inflateSync 解压
3) cmap：解析 format 4 子表（endCode/startCode/idDelta/idRangeOffset），得 codepoint → glyphId
4) post：version 0x00020000 → numberOfGlyphs + glyphNameIndex[] + Pascal 字符串表，
   取 glyphNameIndex[gid] - 258 的字符串，形如 "uni7A0B"
5) 输出 { PUA小写hex: String.fromCodePoint(parseInt(hex,16)) }
```

漂移检测（运行时，不是工具）：解码时遇到表外 PUA 码位 → `\uFFFD` + `glyphMisses += 1`；`glyphMisses / cards > 0.2` ⇒ 整批丢弃 + `GLYPH_DECAY`（§4.2 ②）。
**看到 `GLYPH_DECAY` 的正确处置**：跑 `node feed/tools/refresh-glyphs.mjs`，diff 新表，人工确认后替换 JSON —— **不是**把阈值调高。

---

## 附录 D · 与 ARCH 的三处口径差异（需要主理人知情）

| 项 | ARCH 写的 | 本文改成 | 依据 |
| --- | --- | --- | --- |
| 过期岗位的 `来源` 标记 | 「`来源` 列写 `官网(疑似过期)`」 | **档 1 不写后缀**，只写 `官网`/`实习僧`；stale 只进日志与 health 计数 | 读码：`normalizeChannel`（`csvImport.ts:127-130`）对 `官网(疑似过期)` 返回 `null` ⇒ `channel` 掉到 `other`，而且**每行多一条** `渠道「…」认不出来` 的 rowIssue。要标 stale 就得先在 app 侧加别名，那是档 2 的事 |
| 实习僧卡片数 | 44 | 20（`minRows` 相应从「按 44 想」改 5） | 实测（A-4） |
| 美团搜索参数 | `keyword` 顶层字段 | `{page:{pageNo,pageSize}, keywords}` | 实测（A-1/A-3） |
