# 每天自动跑

`jobdesk daily` 做三件事：扫一轮岗位 → 算今天该干什么 → 写一份 markdown 简报。

```bash
node bin/jobdesk.mjs daily
node bin/jobdesk.mjs daily --no-scan    # 只出简报，不抓
```

产出在 `data/digests/YYYY-MM-DD.md`。下面是一份示例简报（示例数字不代表当前数据；当前 `sources/registry.mjs` 注册 11 个源）：

```markdown
# 2026-12-03 求职简报

抓取 11 个源，2006 条，新增 23

## 漏斗
总 8 · 已投 5 · 进面 2 · Offer 1

## 今天要做
- [跟进] 渡鸦数据 · 分布式存储实习生（35 天没动）
- [沉默] 云栖数据 · 后端开发实习生（2 天）

## 新岗位 23 条
- 某某科技 · 编译器工具链校招（2028 届） · 北京 — https://…
```

**为什么写成文件而不是只在终端打印**：计划任务跑出来的终端输出没人看。落成文件之后，
你每天早上打开一个文件就够了，而且能往回翻——「上周这个时候我在干什么」是有用的信息。

---

## Windows（计划任务）

```powershell
$action  = New-ScheduledTaskAction -Execute 'node' `
  -Argument 'F:\path\to\v2\bin\jobdesk.mjs daily' `
  -WorkingDirectory 'F:\path\to\v2'

$trigger = New-ScheduledTaskTrigger -Daily -At 9:00

Register-ScheduledTask -TaskName 'jobdesk daily' -Action $action -Trigger $trigger
```

要带上环境变量的话（`JOBDESK_DATA`），在 action 里用 `cmd /c` 包一层：

```powershell
$action = New-ScheduledTaskAction -Execute 'cmd.exe' `
  -Argument '/c set JOBDESK_DATA=F:\path\to\data && node F:\path\to\v2\bin\jobdesk.mjs daily'
```

## macOS / Linux（cron）

```cron
0 9 * * * cd /path/to/v2 && JOBDESK_DATA=/path/to/data /usr/bin/node bin/jobdesk.mjs daily >> /tmp/jobdesk.log 2>&1
```

## 注意间隔

实习僧那个源实测「同一 URL 短时间约 6 次后 403」，所以**一天跑一次就够了**，别设成每小时。
其它源没有这个约束，但也没必要——岗位池按天变化。

## 出错时

`daily` 不会因为某一个源挂掉就整体失败：失败源会写进简报的第一行
（`3 个源失败：…`），其余照常。这样第二天你打开简报就知道是「今天没岗位」还是「抓取坏了」——
这两件事在终端里看起来一模一样，是这个设计的主要理由。