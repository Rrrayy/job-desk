<div align="center">

# Job Desk · 求职台账

**把散落的岗位、简历和投递记录，放进一个本地工作台。**

[![Version](https://img.shields.io/badge/version-3.4.1-235346)](CHANGELOG.md)
[![CI](https://github.com/Rrrayy/job-desk/actions/workflows/v2.yml/badge.svg)](https://github.com/Rrrayy/job-desk/actions/workflows/v2.yml)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933)](https://nodejs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[下载 Windows 便携版](https://github.com/Rrrayy/job-desk/releases/latest) · [快速开始](#快速开始) · [工作流](#从发现岗位到记录投递) · [English](README.en.md)

</div>

![简历工作台，左侧编辑项目，右侧实时预览 A4](docs/screenshots/resume.png)

## Job Desk 适合谁

为实习、校招和社招求职者提供一套本地流程。你可以从多个招聘源发现岗位，按城市、方向、届别和 JD 正文筛选，准备简历，再用看板、日历和待办跟进投递。网页和命令行共用同一份本地数据。

| 模块 | 可以做什么 |
| --- | --- |
| **岗位池** | 扫描 11 个招聘源，查看来源、原岗位链接与已收录的 JD。支持去重、岗位下线状态、城市、届别和方向筛选。 |
| **简历工作台** | 新建、套用 12 个岗位模板或导入文件。搜索在用草稿，归档旧版本，在回收站恢复已删除简历。支持实时 A4 预览和 PDF、Word、HTML、Markdown 导出。 |
| **岗位匹配** | 用已保存的简历对照 JD，查看优势、缺口、风险与改写建议。核对建议后可生成独立的定向副本。 |
| **投递台账** | 用看板跟进状态，日历安排面试和待办。给投递绑定简历快照，日后可重新下载当时的版本。 |
| **日常复盘** | 查看沉默岗位、跟进事项和漏斗。支持本地一键备份、CLI 导出及 MCP 调用。 |

## 快速开始

需要 Node.js 22 或更新版本。源码运行无需安装 npm 依赖。

```bash
git clone https://github.com/Rrrayy/job-desk.git
cd job-desk/v2
npm start
```

打开 [http://127.0.0.1:5178](http://127.0.0.1:5178)，在首页导入已有简历、用模板创建，或先浏览岗位。需要复用个人信息、技能和项目时，在简历编辑器点「从我的求职档案填充」，即可填写档案并选择要带入的内容。

**先看演示数据**。在另一个终端运行以下命令后，打开 [http://127.0.0.1:5180](http://127.0.0.1:5180)。演示目录与默认正式目录分开。

```powershell
# 在 v2 目录运行，使用独立数据目录。
$env:JOBDESK_DATA = Join-Path $PWD 'demo-data'
node bin/jobdesk.mjs demo
node bin/jobdesk.mjs serve --port 5180
```

**Windows 便携版**。从 [GitHub Releases](https://github.com/Rrrayy/job-desk/releases/latest) 下载 ZIP，解压后双击 `求职工作台.cmd`。更新旧版时先在设置里导出数据包，再退出旧版服务并在新版导入。源码也可在 `v2` 运行 `npm run build:portable` 自行打包。

**Ubuntu 24.04 x86_64**。在 Ubuntu 上用官方 Node.js 22+ 发行包执行 `cd v2 && npm run build:ubuntu`。使用 `sudo apt install ./release/ubuntu/jobdesk_*_amd64.deb` 安装生成的包（目录里有多个版本时，指定要安装的文件名）。程序自带 Node.js，安装后从应用菜单打开 Job Desk，或在终端运行 `jobdesk`。PDF 导出可用本机 Google Chrome，中文字体由软件包推荐安装。

Ubuntu 版默认数据目录为 `${XDG_DATA_HOME:-$HOME/.local/share}/jobdesk`。升级前退出旧版服务，安装新包后数据仍在原目录。跨系统迁移可在设置中导出和导入数据包。卸载软件包会保留个人数据。

## 从发现岗位到记录投递

1. **找岗位**。在岗位池点「重新抓取」，按方向、届别、城市筛选。「最近一次抓取」可查看各来源抓到多少条、哪些来源失败。缺少职位描述时，可打开招聘原页后复制保存；「有 JD 正文」会包含手工补充的岗位。
2. **准备材料**。点岗位详情里的「为此岗位准备简历」，复制一份基础简历或用模板创建定向稿。已收录的 JD 会自动带入，可选用 AI 诊断。以后仍能从该岗位继续编辑或导出对应草稿。
3. **核对文件**。在编辑页展开「导出检查」，点击「检查 PDF 文字」，核对可提取的文字和阅读顺序后导出 PDF。
4. **留存版本**。实际投递完成后，在岗位详情选择「选简历并记录投递」，确认实际使用的版本。以后从岗位详情、看板或日历打开投递记录，可以重新下载快照。
5. **跟进**。用今天页看待办和沉默岗位，在日历记录面试时间，完成后回到看板更新状态。

<table>
<tr><th>岗位池</th><th>投递看板</th></tr>
<tr><td><img src="docs/screenshots/jobs.png" alt="岗位池和筛选条件"></td><td><img src="docs/screenshots/board.png" alt="投递看板和状态泳道"></td></tr>
</table>

[查看投递简历快照演示](docs/screenshots/application.png) · [查看今天页演示](docs/screenshots/today.png)

> 演示使用虚构岗位和简历。模板只使用示例资料，点「从我的求职档案填充」后，可以逐项核对、选中自己的资料。

## 3.4 有哪些变化

- 岗位详情可找回定向稿、导出 PDF 和查看实际投递快照。旧收藏可沿用原记录，重复提交不会增加同版本快照。
- 新用户可直接导入简历或选模板。求职档案可以网页填写，按勾选内容填入简历。
- 岗位池保留最近一轮各招聘源的结果，缺正文时支持手工补充。
- 简历列表支持搜索、归档和回收站。20 份上限只计在用稿。
- 示例稿需要在编辑器确认转为正式稿，才可下载或绑定投递。

## 3.3 有哪些变化

- 模板库新增 12 个技术岗位方向，支持分类、别名搜索和完整 A4 范例预览。
- 在模板卡片或预览中选择「使用示例创建」，即可编辑虚构的个人资料与经历。选择「从空白开始」可按岗位栏目填写自己的内容。
- 在「我的简历」卡片或编辑器顶部可以删除草稿，已保存的投递快照仍可查看。
- 从岗位详情进入简历匹配时，可查看推荐模板。

## 3.2 有哪些变化

- 岗位详情按需读取已收录的 JD，简历匹配直接接收同一份正文。
- PDF 打印异步执行，保存与查询可以继续。新增正式 PDF 文字检查。
- 简历导入先核对原文和字段再保存。旧 Markdown 的多段引用与常用行内格式可进入成品。
- 网页支持保存和下载投递简历快照。后续修改工作稿不会改动投递历史。
- 窄屏可在表单和 A4 之间直接切换。

[完整变更记录](CHANGELOG.md)

## 可选 AI 与招聘源

编辑简历、管理投递和查看已收录的 JD 可以直接本地使用。需要 AI 诊断时，在「设置」填入自己的模型地址、模型名称和 API Key。可用支持 OpenAI 兼容协议的服务，也可接本地 Ollama。执行 AI 诊断时，对应 JD、简历或求职画像会发给你配置的模型。截图识别需要支持图片的模型。

当前内置美团、北森、Moka、快手、小红书、B 站、实习僧、智联招聘、国家大学生就业服务平台、Greenhouse 和 Ashby。覆盖范围、正文完整率和来源可用性会随招聘站点变化。PDF 导出和检查需要本机 Edge 或 Chrome。扫描件导入需要可读取的文字层，表格与多栏文件导入后请核对。

## 数据与隐私

- 服务默认监听本机 `127.0.0.1`。正式资料保存在 `v2/data/`，可用 `JOBDESK_DATA` 指定其他目录。
- 投递用事件追加记录，岗位与 JD 分开存储。冻结的投递简历随台账备份，请把数据包当作含个人信息的文件保管。
- 换电脑前，在设置中导出数据包。默认不包含模型密钥。更新便携版前建议留一份备份。
- 3.2 能读取旧档案。旧版可以读取原有投递事件，但不会显示 3.2 新增的快照。

## 结构、开发与验证

```text
v2/
  bin/       命令行，扫描与桌面启动
  core/      投递模型、简历排版、匹配与导出
  store/     事件流、岗位池、来源健康记录
  sources/   招聘源采集与转换
  web/       浏览器工作台
  mcp/       MCP 工具接入
  test/      模块、真实 HTTP 和流程测试
```

```bash
cd v2
npm run verify
```

验证包括隐私扫描、全量测试和 MCP 冒烟。PDF 端到端测试需要 Edge 或 Chrome 与中文字体。MCP 实时扫描检查依赖招聘源与网络。

[开发与 CLI 手册](v2/README.md) · [贡献指南](CONTRIBUTING.md) · [问题反馈](https://github.com/Rrrayy/job-desk/issues) · [安全报告](SECURITY.md) · [第三方声明](THIRD-PARTY.md) · [MIT License](LICENSE)
