# Windows Server 自动部署说明

这份说明用于把飞书告警转发服务部署到 Windows Server。Mac 继续用于开发、测试和提交代码；Windows Server 通过任务计划程序主动拉取远程 `main` 分支，不需要开放公网 SSH。

## 1. 整体流程

```text
Mac / Codex
  -> npm test
  -> git push <remote> HEAD:main
  -> Windows Task Scheduler 每 1 分钟执行 deploy-from-gitee.ps1
  -> Windows Server 检查远程 main 最新 commit
  -> staging 目录执行 npm ci + npm test
  -> 验证通过后重启两个后台任务
```

默认运行目录：

```text
C:\Services\feishu-review-forwarder
```

这些内容只保存在 Windows Server 本地，不提交到仓库：

```text
.env
.state\
rules.json
logs\
```

## 2. Mac 端发布

生产分支使用 `main`。远程仓库可以是 GitHub 或 Gitee，Windows 只需要能通过 SSH 读取该仓库。

示例：

```bash
git remote add deploy <repo-ssh-url>
npm test
git add <changed-files>
git commit -m "your message"
git push deploy HEAD:main
```

如果 Windows 项目目录的 `origin` 指向该仓库，部署脚本默认读取 `origin/main`。

## 3. Windows 首次准备

安装：

- Git for Windows
- Node.js LTS

管理员 PowerShell 里准备工具路径：

```powershell
$Git = "C:\Program Files\Git\cmd\git.exe"
$Ssh = "C:\Program Files\Git\usr\bin\ssh.exe"
$Npm = "C:\Program Files\nodejs\npm.cmd"
$RepoUrl = "<repo-ssh-url>"
$env:GIT_SSH = $Ssh
```

确认 Windows 能访问远程仓库：

```powershell
& $Git ls-remote $RepoUrl refs/heads/main
```

克隆项目并初始化：

```powershell
New-Item -ItemType Directory -Force "C:\Services" | Out-Null
& $Git clone -b main $RepoUrl C:\Services\feishu-review-forwarder
cd C:\Services\feishu-review-forwarder
& $Npm ci
Copy-Item .env.example .env
notepad .env
& $Npm test
```

如果 PowerShell 里 `npm` 被执行策略拦截，始终使用完整路径：

```powershell
& "C:\Program Files\nodejs\npm.cmd" ci
& "C:\Program Files\nodejs\npm.cmd" test
```

## 4. 注册两个常驻任务

以管理员身份打开 PowerShell：

```powershell
$ProjectDir = "C:\Services\feishu-review-forwarder"
$Npm = "C:\Program Files\nodejs\npm.cmd"

New-Item -ItemType Directory -Force "$ProjectDir\logs" | Out-Null

$SyncCommand = "Set-Location '$ProjectDir'; New-Item -ItemType Directory -Force 'logs' | Out-Null; & '$Npm' run sync-rules *>> 'logs\sync-rules.log'"
$PollCommand = "Set-Location '$ProjectDir'; New-Item -ItemType Directory -Force 'logs' | Out-Null; & '$Npm' run poll *>> 'logs\poll.log'"

$SyncAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -Command `"$SyncCommand`""
$PollAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -Command `"$PollCommand`""
$StartupTrigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask -TaskName "FeishuRulesSyncTask" -Action $SyncAction -Trigger $StartupTrigger -Settings $Settings -User "SYSTEM" -RunLevel Highest -Force
Register-ScheduledTask -TaskName "FeishuMessagePollTask" -Action $PollAction -Trigger $StartupTrigger -Settings $Settings -User "SYSTEM" -RunLevel Highest -Force

Start-ScheduledTask -TaskName "FeishuRulesSyncTask"
Start-Sleep -Seconds 5
Start-ScheduledTask -TaskName "FeishuMessagePollTask"
```

这两个任务由 `SYSTEM` 运行，不需要保留终端窗口。服务器重启后会自动恢复。

## 5. 注册自动部署任务

如果没有 Windows 登录密码，可以让部署任务也用 `SYSTEM` 跑。关键是显式指定 SSH key，不依赖当前用户的默认 SSH 配置。

先创建 Git SSH wrapper。把 key 路径替换成服务器上实际能访问仓库的私钥：

```powershell
$GiteeSsh = "C:\Services\gitee-ssh.cmd"

@'
@echo off
"C:\Program Files\Git\usr\bin\ssh.exe" -i "C:\Users\Administrator\.ssh\id_ed25519_gitee_feishu" -o UserKnownHostsFile="C:\Services\gitee-known_hosts" -o StrictHostKeyChecking=accept-new %*
'@ | Set-Content -Path $GiteeSsh -Encoding ASCII
```

测试 wrapper：

```powershell
$Git = "C:\Program Files\Git\cmd\git.exe"
$env:GIT_SSH = "C:\Services\gitee-ssh.cmd"
$RepoUrl = "<repo-ssh-url>"
& $Git ls-remote $RepoUrl refs/heads/main
```

创建部署 wrapper：

```powershell
$Wrapper = "C:\Services\feishu-review-forwarder-deploy.cmd"

@'
@echo off
cd /d C:\Services\feishu-review-forwarder
C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Services\feishu-review-forwarder\scripts\windows\deploy-from-gitee.ps1" -SshPath "C:\Services\gitee-ssh.cmd"
exit /b %ERRORLEVEL%
'@ | Set-Content -Path $Wrapper -Encoding ASCII
```

注册每 1 分钟运行一次的部署任务：

```powershell
& "$env:WINDIR\System32\schtasks.exe" /Create `
  /TN "FeishuReviewForwarderDeploy" `
  /SC MINUTE `
  /MO 1 `
  /TR "C:\Services\feishu-review-forwarder-deploy.cmd" `
  /RU SYSTEM `
  /RL HIGHEST `
  /F
```

## 6. 验证部署

手动触发一次：

```powershell
Start-ScheduledTask -TaskName "FeishuReviewForwarderDeploy"
Start-Sleep -Seconds 20

Get-ScheduledTaskInfo -TaskName "FeishuReviewForwarderDeploy"
Get-Content C:\Services\feishu-review-forwarder\logs\deploy.log -Tail 120
```

正常日志：

```text
No remote changes detected.
```

有新版本且部署成功时会看到：

```text
Deployment completed: <commit>
```

查看三个任务：

```powershell
Get-ScheduledTask -TaskName "FeishuReviewForwarderDeploy"
Get-ScheduledTask -TaskName "FeishuRulesSyncTask"
Get-ScheduledTask -TaskName "FeishuMessagePollTask"
```

正常状态：

```text
FeishuReviewForwarderDeploy   Ready
FeishuRulesSyncTask           Running
FeishuMessagePollTask         Running
```

## 7. 部署脚本行为

- 远程 commit 没变化：写入 `No remote changes detected.`，不重启服务。
- 远程 commit 有变化：先更新 staging 目录并运行 `npm ci`、`npm test`。
- staging 验证通过：停止 `FeishuMessagePollTask` 和 `FeishuRulesSyncTask`，更新正式目录，再运行 `npm ci`、`npm test`。
- 正式目录验证通过：先启动 `FeishuRulesSyncTask`，等待 5 秒，再启动 `FeishuMessagePollTask`。
- 任一步失败：写入 `logs\deploy.log`，不切换到失败版本；如果正式目录更新失败，会尝试回滚到旧 commit。

## 8. 常用日志

```text
C:\Services\feishu-review-forwarder\logs\deploy.log
C:\Services\feishu-review-forwarder\logs\sync-rules.log
C:\Services\feishu-review-forwarder\logs\poll.log
```

查看发送记录：

```powershell
cd C:\Services\feishu-review-forwarder
& "C:\Program Files\nodejs\npm.cmd" run send-log
& "C:\Program Files\nodejs\npm.cmd" run send-log -- --limit=50
```

常见问题：

- `git ls-remote` 失败：检查 SSH key、仓库权限和 `C:\Services\gitee-ssh.cmd`。
- `deploy.log` 不生成：先确认 `FeishuReviewForwarderDeploy` 的 `LastTaskResult`，再给 wrapper 临时加日志。
- `npm test` 失败：新版本不会部署，当前服务继续运行。
- 服务器重启后服务没恢复：检查 `FeishuRulesSyncTask` 和 `FeishuMessagePollTask` 是否存在，触发器是否为 `AtStartup`。
