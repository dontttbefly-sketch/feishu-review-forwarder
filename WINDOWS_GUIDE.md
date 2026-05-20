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
C:\feishu-review-forwarder
```

不要只复制 `src`，要复制整个文件夹，包括：

```text
package.json
package-lock.json
.env.example
src
rules.example.json
message-template.json
windows-start-all.bat
windows-start-sync-rules.bat
windows-start-poll.bat
```

## 3. 安装依赖

在项目文件夹里打开 CMD：

```bat
cd /d C:\feishu-review-forwarder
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
```

不需要填写你自己的 `open_id`。客服接收人由多维表格里的人员字段决定。
如果要修改发送给客服的私聊话术，直接改 `message-template.json`。
`rules.json` 不需要手动准备，`sync-rules` 成功后会自动生成。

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

如果关闭窗口、电脑睡眠、断网，自动分发就会停止。

## 6. 建议

正式使用时，把公司电脑设置为：

```text
不自动睡眠
网络常连
开机后手动或自动启动这两个 bat
```
