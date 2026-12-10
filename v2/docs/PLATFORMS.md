# 各招聘平台的抓取可行性（实测，2026-12-03）

> **现状注记（2026-12-10）**：本文标题与表格是 2026-12-03 的实测快照（当时 8 个源）。当前 `sources/registry.mjs` 注册 **11 个源**，新增国家大学生就业服务平台（ncss）、Greenhouse、Ashby。下表「能抓 / 抓不了」的结论对原有平台仍然成立：BOSS直聘、51job、猎聘、牛客仍不抓，需要时用 `jobdesk import` 导入。

结论先说：**公司官网类源全部可抓；平台类里只有智联招聘能不登录抓到，其余四家过不去。**

下面每条都附实测证据，不是推测。

## 能抓的

| 平台 | 方式 | 状态 |
| :--- | :--- | :--- |
| 美团招聘官网 | 公开 JSON 接口 | ✔ 4 条/轮 |
| 北森 SaaS（多租户） | 公开 JSON 接口 | ✔ 43 条/轮 |
| Moka SaaS（多租户） | 公开 JSON 接口 | ✔ 438 条/轮 |
| 快手招聘 | 公开 JSON 接口 | ✔ 686 条/轮 |
| 小红书招聘 | 公开 JSON 接口 | ✔ 531 条/轮 |
| B站招聘 | 公开 JSON（需 csrf + lunar-id） | ✔ 352 条/轮 |
| 实习僧 | HTML + PUA 字形解码 | ✔ 20 条/轮 |
| **智联招聘** | 搜索页内嵌 `__INITIAL_STATE__` | ✔ 38 条/轮（原始 97 条，剔除资历不符） |

## 抓不了的，以及为什么

### BOSS直聘

```
GET https://www.zhipin.com/wapi/zpgeek/search/joblist.json?query=后端&city=101020100&page=1
→ 200  {"code":37,"message":"您的环境存在异常.","zpData":{"seed":"..."}}
```

`code:37` 是它的风控。缺 `__zp_stoken__` 这类由页面 JS 计算出来的 Cookie，任何请求都被判为异常。
要过这一关只有两条路：跑一个真浏览器，或者手动带上你自己登录后的 Cookie。

前者等于把项目变成爬虫工程（要处理反爬升级、代理、验证码），后者意味着要保存你的账号凭证。

**两条都不做。** 用 `jobdesk import` 把手上的岗位贴进来。

### 前程无忧（51job）

```
GET https://we.51job.com/api/job/search-pc?...
→ 200  <textarea id="renderData">{"_waf_bd8ce2ce37":"..."}</textarea>
```

阿里云 WAF 的人机校验页。返回 200 但内容是挑战脚本，不是数据。
这个挑战需要执行 JS 才能拿到通行证，同 BOSS 的结论。

### 猎聘

```
GET https://www.liepin.com/zhaopin/?key=后端
→ 200  29,687 B  text/html
   标记：登录；页面里「后端」出现 0 次
```

纯前端渲染 + 登录墙。HTML 里没有职位数据，数据在登录后的 XHR 里。
逆向它的加密参数（`sign`、`dqs`、`time`）是一份持续维护的工作，一个人维护不动。

### 牛客

```
GET https://www.nowcoder.com/jobs/campus/center
→ 200  3,771 B  SPA 外壳
GET https://www.nowcoder.com/np-api/job/list
→ 404  {"status":404,"error":"Not Found","path":"/job/list"}
```

SPA，且 API 路径不在公开文档里，几个历史路径都 404。要接得先从 bundle 里逆出真实路径。
牛客的岗位量对这个项目的价值不如前几家，暂时不做。

## 那这四家怎么办

`jobdesk import` 就是为它们准备的。

```bash
# 1. 在平台上筛好岗位，全选表格区域复制（Excel / 飞书 / 浏览器表格都能复制成 TSV）
# 2. 存成 jobs.tsv
# 3. 导入
jobdesk import jobs.tsv
```

表头中英文都认，列顺序无所谓，最少需要「公司」和「岗位」两列：

```tsv
公司	岗位	城市	薪资	链接
某公司	后端开发实习生	上海	200-300/天	https://…
```

也吃 JSON（顶层数组或 `{ jobs: [...] }`）。

> 这不是「抓取」，但它把「复制粘贴十条岗位」从十分钟变成十秒，而且不碰任何账号。

## 如果你想自己加一个源

先跑一遍这个判断：

```bash
curl -s '<搜索页 URL>' | wc -c
```

- **几十 KB 且页面里能搜到岗位名** → 服务端渲染，可解析（智联就是这一类）
- **几 KB 的空壳** → SPA，去找它的 API，看要不要签名
- **返回里带 `waf` / `verify` / `captcha`** → 有风控，放弃

然后按 [CONTRIBUTING.md](../CONTRIBUTING.md) 第 2 节写一个模块。
**记得把实测证据写进文件头注释** —— 下一个人（可能就是你）会想知道为什么某个字段要那样处理。