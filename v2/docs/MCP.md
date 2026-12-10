# MCP 接入（Claude Code / Codex / Cursor / Cline / Windsurf / 任何 MCP 客户端）

`jobdesk` 自带一个 MCP 服务端，走 **stdio**。stdio 是所有 MCP 客户端都支持的那一种传输方式，
所以不存在「只给某一家做」的问题——写一次，全家可用。

```bash
node <仓库路径>/v2/bin/jobdesk.mjs mcp
```

它不监听端口、不联网。客户端起一个子进程，用 stdin/stdout 说 JSON-RPC 2.0。
MCP 服务端实现在 `mcp/server.mjs`，由上面的 `bin/jobdesk.mjs mcp` 命令启动；v3.4.3 的 `npm run audit:mcp` 为 12/12 通过。

## 提供的工具

| 工具 | 干什么 |
|---|---|
| `jobdesk_scan` | 抓一轮各厂官网岗位，写进本地岗位池 |
| `jobdesk_jobs` | 看岗位池（可只看新增、可过滤） |
| `jobdesk_match` | 本地关键词匹配：覆盖几项、缺哪几项（不用模型） |
| `jobdesk_score` | 让模型判断值不值得投（需要先配模型） |
| `jobdesk_resume` | 按 JD 挑证据，出一版定向简历 |
| `jobdesk_apply` | 记为「已投」，投递日期自动产生 |
| `jobdesk_today` | 今天该干什么 |
| `jobdesk_add` | 手动记一条 |

## 一个前提：指定数据目录

MCP 客户端通常把子进程的 cwd 设成它自己的工作区，不一定是你仓库所在的位置。
**用 `JOBDESK_DATA` 把数据目录钉死**，否则它会去别处建一个空库。

```bash
JOBDESK_DATA=/abs/path/to/data node /abs/path/to/v2/bin/jobdesk.mjs mcp
```

---

## Claude Code

```bash
claude mcp add jobdesk \
  --env JOBDESK_DATA=/abs/path/to/data \
  -- node /abs/path/to/v2/bin/jobdesk.mjs mcp
```

`claude mcp list` 能看到就算成功。

## Codex CLI

`~/.codex/config.toml`：

```toml
[mcp_servers.jobdesk]
command = "node"
args = ["/abs/path/to/v2/bin/jobdesk.mjs", "mcp"]

[mcp_servers.jobdesk.env]
JOBDESK_DATA = "/abs/path/to/data"
```

## Cursor

`~/.cursor/mcp.json`（或项目内 `.cursor/mcp.json`）：

```json
{
  "mcpServers": {
    "jobdesk": {
      "command": "node",
      "args": ["/abs/path/to/v2/bin/jobdesk.mjs", "mcp"],
      "env": { "JOBDESK_DATA": "/abs/path/to/data" }
    }
  }
}
```

## Cline（VS Code 扩展）

`cline_mcp_settings.json`：

```json
{
  "mcpServers": {
    "jobdesk": {
      "command": "node",
      "args": ["/abs/path/to/v2/bin/jobdesk.mjs", "mcp"],
      "env": { "JOBDESK_DATA": "/abs/path/to/data" },
      "disabled": false,
      "autoApprove": ["jobdesk_today", "jobdesk_jobs", "jobdesk_match"]
    }
  }
}
```

`autoApprove` 里只放**只读**工具。`apply` / `add` 会写库，让它每次问你一声。

## Windsurf

`~/.codeium/windsurf/mcp_config.json`，结构同 Cursor（`mcpServers`）。

## 其它客户端

只要求两件事：

1. 能起子进程并读写它的 stdin/stdout；
2. 说 MCP 的 JSON-RPC。

配置里的三个字段就够：`command = node`、`args = [<bin>, "mcp"]`、`env.JOBDESK_DATA = <数据目录>`。

---

## 在对话里长什么样

接上之后，你可以直接说：

> 帮我抓一轮岗位，把新增里做 C++ 或后端方向的挑出来，算一下匹配度。

模型会自己排：`jobdesk_scan` → `jobdesk_jobs({onlyNew:true})` → 对每条调 `jobdesk_match`。

## 实现上的三条硬规矩（改的时候别踩）

1. **stdout 只许出现 JSON-RPC 消息。** 任何 `console.log` 都会把客户端打挂——日志一律走 stderr。
2. **`notifications/*` 不能回复。** 回了就是协议错误，有些客户端会直接断连。
3. **`tools/call` 返回内容块数组**（`[{type:"text",text:"…"}]`），不是裸字符串；参数错误用 `isError: true`，
   未知工具才用 JSON-RPC 错误码 `-32602`。
