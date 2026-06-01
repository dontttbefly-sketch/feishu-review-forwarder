# Windows 运行说明

这套代码可以在 Windows 上运行，不需要单独维护一份 Windows 版代码。

## 1. 安装 Node.js

在公司 Windows 电脑安装 Node.js LTS：

```text
https://nodejs.org/
```

安装后打开 PowerShell 或 CMD，确认：

```bat
node -v
npm -v
```

## 2. 放置项目文件

把整个文件夹复制到 Windows 电脑，例如：

```text
C:\feishu-alert-forwarder
```

不要只复制 `src`，要复制整个文件夹，包括：

```text
package.json
package-lock.json
.env.example
src
rules.example.json
windows-start-all.bat
windows-start-sync-rules.bat
windows-start-poll.bat
```

## 3. 安装依赖

在项目文件夹里打开 CMD：

```bat
cd /d C:\feishu-alert-forwarder
npm install
```

## 4. 检查 `.env`

如果是从 GitHub 下载的公开版本，先复制：

```text
.env.example -> .env
```

然后在 `.env` 里填写真实配置。

确保 `.env` 已经填好：

```text
FEISHU_APP_ID
FEISHU_APP_SECRET
TARGET_CHAT_ID
SOURCE_APP_ID
RULES_BASE_APP_TOKEN
RULES_BASE_TABLE_ID
RULES_BASE_VIEW_ID
ADMIN_NOTIFY_ENABLED
```

不需要填写你自己的 `open_id`。客服接收人由多维表格里的人员字段决定。
现在发送给客服的是群里机器人消息原文，不需要单独维护私聊话术模板。
`rules.json` 不需要手动准备，`sync-rules` 成功后会自动生成。
管理员回执默认开启，管理员 open_id 固定在程序里；更换管理员需要修改程序里的固定管理员 open_id，然后重启 `Feishu message poll` 窗口。

## 5. 启动

日常只需要双击一个文件：

```text
windows-start-all.bat
```

它会自动打开两个工作窗口：

```text
Feishu rules sync
Feishu message poll
```

如果你想手动分别启动，也可以双击：

```text
windows-start-sync-rules.bat
windows-start-poll.bat
```

需要保持两个工作窗口打开：

- `sync-rules`：每 60 秒读取多维表格，并更新 `rules.json`
- `poll`：每 5 秒读取群自定义机器人消息，并按 `rules.json` 分发
- 管理员回执使用程序里固定的 open_id；后续规则热更新只影响客服分发，不会更新管理员

如果关闭窗口、电脑睡眠、断网，自动分发就会停止。

## 6. 查看发送记录

在项目文件夹里打开 CMD：

```bat
npm run send-log
```

查看最近 50 条：

```bat
npm run send-log -- --limit=50
```

记录来自：

```text
.state\send-records.jsonl
```

`success` 表示飞书接口返回发送成功；`failed` 表示发送失败，最后一列会显示错误原因。

管理员回执发送失败不会改变客服分发结果，只会在 `Feishu message poll` 窗口输出 `admin_notification_failed`。日志只显示脱敏后的管理员 ID。

## 7. 建议

正式使用时，把公司电脑设置为：

```text
不自动睡眠
网络常连
开机后手动或自动启动这两个 bat
```
