# 贡献指南

先谢过。这个项目的**边界比功能重要**，所以下面两节请先读完——有些「合理的功能建议」会被拒绝，不是因为不想要，而是因为越界了。

## 0. 三十秒版本

```bash
git clone https://github.com/Rrrayy/job-desk && cd job-desk/v2
node bin/jobdesk.mjs demo     # 灌一批演示数据（全是虚构的）
npm test                      # 702 项
node bin/jobdesk.mjs serve    # http://127.0.0.1:5178
```

Node ≥ 22.12。**运行时依赖是 0**，无需为运行安装任何包；前端构建工具（Vue、Vite、TypeScript 等）只在 `devDependencies`。

- 提 PR 前 `npm test` 必须全绿。
- 改动涉及前端构建、类型或全部发布检查时跑 `npm run verify`：秘密扫描 + 类型检查（`vue-tsc`）+ 全部自动测试（当前 702 项）+ MCP 审计 12/12，全部通过才算过。
- 有 bug 或想法？先开 Issue。
- **不要**在 PR 里顺手格式化整个文件、升级无关依赖、改别人写的文案。

## 1. 三条不可越的界

这不是风格偏好，是这个项目能站住的原因。

**① `core/` 不许 import 任何 IO。**

`core/` 里全是纯函数：状态机、派生视图、匹配、简历挑选、日报生成。它们不碰文件、不碰网络、不读时钟。所以这部分测试不需要 mock 框架。

想加「读一下配置文件」？那属于 `store/` 或 `bin/`。

**② `web/` 不许有业务逻辑，不许写库。**

浏览器那边只做两件事：`GET /api/state` 拿数据，`POST /api/events` 追加事件。所有规则（能不能迁移、投递日期怎么来）都在服务端。

想在前端「顺手算一下」？那会出现两套规则，早晚不一致。

**③ 所有写入都是一条事件。**

没有「直接改状态」这条路。`appendEvent` 是唯一的写入口，CLI、网页、MCP 三条路径都走它。

想加一个「批量导入」？那也应该展开成多条 `capture` 事件，而不是一个新的数据结构。

## 2. 加一个招聘源

这是最常见的贡献形式。

1. 在 `sources/` 写一个模块，导出 `id` / `label` / `fetchAll()` / `parseList()`；
2. `parseList()` 必须是**纯函数**，吃 `(json 或 html, 通道, now)`，吐 `{ leads, cards, stale }`；
3. 把真实响应的一个**脱敏样本**放进 `sources/fixtures/`，测试只吃 fixture，不发请求；
4. 在 `sources/registry.mjs` 的 `SOURCES` 里加一行。

`parseList()` 的三条硬要求，都有测试盯着：

- **结构不对就抛**，不要返回空数组。返回空会被上层误判成「今天没岗位」，而实际是你读错了字段名。
- **链接宁缺毋假**。拿不到真实详情页 URL，就给公司主页。判断标准：真 id 与瞎编 id 是否返回**字节相同**的页面。
- **陈旧岗要过滤**。标题里的届别早于明年的一律丢；`0001-01-01` 这类占位日期当「没有时间」，不当两千年前。

如果目标站点是北森 / Moka 这类 SaaS，**不用写代码**：改 `sources/tenants.json` 加一行就行。

## 3. 测试写在哪

测试都用 `node:test`，文件放在 `test/*.test.mjs`。常见的落点：

| 改了什么 | 测试加到 |
| :--- | :--- |
| 状态机 / fold / 不变量 / 核心逻辑 | `test/core.test.mjs` |
| HTTP 接口、静态资源服务、路由 | `test/http-server.test.mjs` |
| Windows 便携版 / 单文件 exe 一致性 | `test/exe-consistency.test.mjs` |
| 简历文档、版式与导出文本层 | `test/resume-document.test.mjs` |
| 前端构建产物与 Vue 静态资源 | `test/frontend-assets.test.mjs` |

其余模块按对应主题放在 `test/` 下的同名 `.test.mjs`。招聘源测试只吃 `sources/fixtures/` 里的脱敏样本，不发真实请求；改了前端再用 `npm run typecheck` 与 `npm run build` 单独验类型与构建产物。

写测试时问自己一句：**这个 bug 如果不修，会报错吗？** 不会报错的才最需要测试——比如「想投状态却有投递日期」「跨源重复没合并」「字形缺码位但没告警」。

## 4. 提交信息

```
<type>(<scope>): <一句话>

<为什么这么改。不是「改了什么」——diff 已经说了。>
```

`type`：`feat` / `fix` / `docs` / `test` / `chore`。`scope` 用目录名，如 `v2/sources`。

## 5. 不要做的事

- 加运行时依赖。`dependencies` 必须保持为空；Vue、Vite、TypeScript、`vue-tsc`、`vue-router`、`@vitejs/plugin-vue`、`@types/node` 这 7 项前端构建工具放在 `devDependencies`，不随最终用户安装。
- 自动投递。违反平台规则、账号风险不可控。
- 把 `data/` 下的任何文件提交上来。里面有真实简历。
- 在 `web/` 里用 `innerHTML`。岗位名来自外部页面，那是 XSS 入口。

## 6. 安全问题

**不要开公开 Issue**，走 [SECURITY.md](SECURITY.md)。