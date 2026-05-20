# 飞书差评消息自动分发项目技术教程

这份文档是给“第一次接触这个项目的人”看的。你不需要先懂 Node.js、飞书开放平台、多维表格 API，也可以按这份教程理解这个项目为什么这么做、每个文件负责什么、日常应该怎么维护。

## 1. 这个项目解决什么问题

你的外部系统只能把消息发送到飞书群自定义机器人的 webhook 地址，例如：

```text
https://open.feishu.cn/open-apis/bot/v2/hook/xxxx
```

这个 webhook 地址有一个限制：它只能把消息发进飞书群，不能直接让你的程序接收 webhook 内容。

所以本项目采用了一个绕开的方案：

1. 外部系统继续把差评消息发到飞书群自定义机器人。
2. 飞书群里出现一条自定义机器人消息。
3. 本项目用自建应用机器人定时读取这个群的最新消息。
4. 程序识别出哪条消息是自定义机器人发的。
5. 程序从消息内容里解析客服名称。
6. 程序从 `rules.json` 找到这个客服对应的飞书人员。
7. 程序用自建应用机器人把消息私聊发给对应客服。

简单说：

```text
外部系统 -> 飞书群自定义机器人 -> 飞书群消息 -> 本项目轮询读取 -> 按客服名转发给对应客服
```

## 2. 两种机器人不要混淆

这个项目里有两个不同概念，名字都像“机器人”，但作用完全不一样。

| 名称 | 来自哪里 | 作用 |
|---|---|---|
| 群自定义机器人 | 飞书群里添加的自定义机器人 | 接收外部系统 webhook，把差评消息发到群里 |
| 自建应用机器人 | 飞书开放平台自建应用 | 读取群消息、读取多维表格、私聊发送给客服 |

群自定义机器人只负责“收外部系统消息并发到群里”。

自建应用机器人负责“自动读取、判断、转发”。

这也是为什么 `.env` 里既有：

```text
SOURCE_APP_ID
```

也有：

```text
FEISHU_APP_ID
FEISHU_APP_SECRET
```

`SOURCE_APP_ID` 是群自定义机器人的 app_id，用来判断“这条群消息是不是外部系统那条消息”。

`FEISHU_APP_ID` 和 `FEISHU_APP_SECRET` 是自建应用的身份，用来调用飞书接口。

## 3. 项目整体架构

整个项目有两个长期运行的进程。

### 3.1 规则同步进程

对应命令：

```bash
npm run sync-rules
```

对应文件：

```text
src/sync-rules-from-base.js
```

它负责：

1. 定时读取飞书多维表格。
2. 找到每一行里的客服名称和接收人。
3. 把这些关系生成到 `rules.json`。

它不负责发送消息。

### 3.2 消息轮询转发进程

对应命令：

```bash
npm run poll
```

对应文件：

```text
src/poll-and-forward.js
```

它负责：

1. 定时读取目标飞书群最新消息。
2. 只筛选群自定义机器人发出的消息。
3. 从消息内容里解析客服名称。
4. 从 `rules.json` 找到接收人。
5. 根据 `message-template.json` 生成私聊话术。
6. 把消息发给对应客服。

它不负责修改多维表格。

## 4. 为什么要有两个窗口

Windows 上双击：

```text
windows-start-all.bat
```

会打开两个窗口：

```text
Feishu rules sync
Feishu message poll
```

这是正常的。

原因是这两个任务需要同时长期运行：

| 窗口 | 做什么 | 频率 |
|---|---|---|
| Feishu rules sync | 同步多维表格规则到 `rules.json` | 默认 60 秒一次 |
| Feishu message poll | 读取群消息并转发 | 默认 5 秒一次 |

如果只开 `sync-rules`，规则会更新，但不会转发消息。

如果只开 `poll`，消息会转发，但多维表格新修改的规则不会同步。

所以正式使用时两个窗口都要开着。

## 5. 数据流完整过程

假设群里出现这样一条差评消息：

```text
差评
图拉斯旗舰店:图小静
2026-05-19 22:48:11
5
消费者自主评价
消息来自千牛自动化平台。 https://ability.taobao.com/
```

程序会做这些事情：

### 第一步：识别客服名

程序找到这一行：

```text
图拉斯旗舰店:图小静
```

冒号前面是：

```text
图拉斯旗舰店
```

冒号后面是：

```text
图小静
```

所以客服名称就是：

```text
图小静
```

中文冒号也支持：

```text
图拉斯旗舰店：图小静
```

### 第二步：查规则

程序读取 `rules.json`，里面大概长这样：

```json
{
  "customer_service_map": {
    "图小静": {
      "name": "张三",
      "receive_id_type": "open_id",
      "receive_id": "ou_xxxxx"
    }
  }
}
```

程序发现 `图小静` 对应的人是 `张三`。

### 第三步：套用话术模板

程序读取 `message-template.json`，比如：

```json
{
  "lines": [
    "有新的差评需要处理",
    "",
    "客服：{{service_name}}",
    "店铺：{{store_name}}",
    "评分：{{rating}}",
    "请尽快跟进。"
  ]
}
```

替换变量后，发出去的内容就是：

```text
有新的差评需要处理

客服：图小静
店铺：图拉斯旗舰店
评分：5
请尽快跟进。
```

## 6. 多维表格怎么设计

多维表格是你以后维护客服分发规则的地方。

建议字段固定为：

| 字段名 | 类型 | 说明 |
|---|---|---|
| 客服名称 | 文本 | 必须和消息里冒号后的客服名完全一致 |
| 接收人 | 人员 | 选择飞书人员，不用手填 open_id |
| 是否启用 | 复选框、单选或文本 | 为空默认启用 |

示例：

| 客服名称 | 接收人 | 是否启用 |
|---|---|---|
| 图小静 | 张三 | 是 |
| 图小鹏 | 李四 | 是 |

如果一个客服名需要发给多个人，可以在 `接收人` 字段里选择多个人。

## 7. 为什么不用手动收集 open_id

早期测试时可能需要手动填写 `open_id`。

正式方案不需要。

原因是多维表格的“人员”字段本身就能返回人员的 `open_id`。你只需要在表格里选择人，程序会自动把人员字段转换成：

```json
{
  "name": "张三",
  "receive_id_type": "open_id",
  "receive_id": "ou_xxxxx"
}
```

所以你每个月新增客服时，只需要：

1. 打开多维表格。
2. 新增一行。
3. 填客服名称。
4. 在接收人里选择这个飞书人员。
5. 保存。

默认 60 秒内就会同步到 `rules.json`。

## 8. 环境变量 `.env` 怎么理解

`.env` 是项目配置文件。

它告诉程序：

1. 用哪个飞书自建应用调用接口。
2. 读取哪个群。
3. 识别哪个群自定义机器人。
4. 读取哪个多维表格。
5. 多久同步一次、多久轮询一次。

一个典型配置长这样：

```text
FEISHU_APP_ID=cli_xxxxxxxxxxxxx
FEISHU_APP_SECRET=xxxxxxxxxxxxxxxx
FEISHU_DOMAIN=open.feishu.cn

TARGET_CHAT_ID=oc_xxxxxxxxxxxxx
SOURCE_APP_ID=cli_xxxxxxxxxxxxx
POLL_INTERVAL_MS=5000
POLL_PAGE_SIZE=20
RULES_FILE=rules.json
MESSAGE_TEMPLATE_FILE=message-template.json
PROCESS_EXISTING_MESSAGES=false

RULES_BASE_APP_TOKEN=appxxxxxxxxxxxxx
RULES_BASE_TABLE_ID=tblxxxxxxxxxxxxx
RULES_BASE_VIEW_ID=
RULES_SYNC_INTERVAL_MS=60000
```

### 8.1 必填项

| 变量 | 必填原因 |
|---|---|
| `FEISHU_APP_ID` | 自建应用身份 |
| `FEISHU_APP_SECRET` | 自建应用密钥 |
| `TARGET_CHAT_ID` | 要读取哪个群 |
| `SOURCE_APP_ID` | 要识别哪个群自定义机器人 |
| `RULES_BASE_APP_TOKEN` | 要读取哪个多维表格 |
| `RULES_BASE_TABLE_ID` | 要读取多维表格里的哪张表 |

### 8.2 通常不用改的项

| 变量 | 默认值 | 说明 |
|---|---|---|
| `FEISHU_DOMAIN` | `open.feishu.cn` | 国内飞书使用这个 |
| `POLL_INTERVAL_MS` | `5000` | 每 5 秒读取一次群消息 |
| `RULES_SYNC_INTERVAL_MS` | `60000` | 每 60 秒同步一次规则 |
| `RULES_FILE` | `rules.json` | 规则缓存文件 |
| `MESSAGE_TEMPLATE_FILE` | `message-template.json` | 话术模板文件 |

### 8.3 `RULES_BASE_VIEW_ID` 可以先留空

如果你不确定视图 ID，建议：

```text
RULES_BASE_VIEW_ID=
```

留空表示读取整张表。

如果这里填错，就可能看到：

```text
1254005 WrongViewId
```

## 9. 每个文件负责什么

| 文件 | 作用 |
|---|---|
| `README.md` | 日常操作速查 |
| `PROJECT_TECH_TUTORIAL.md` | 当前这份技术教程 |
| `BASE_RULES_GUIDE.md` | 多维表格规则维护说明 |
| `WINDOWS_GUIDE.md` | Windows 部署说明 |
| `.env` | 真实配置，包含密钥，不要发给别人 |
| `.env.example` | 配置模板，可以参考 |
| `rules.json` | 自动生成的客服分发规则，可能包含人员 open_id，不提交公开仓库 |
| `rules.example.json` | 公开仓库里的规则示例 |
| `message-template.json` | 发送给客服的私聊话术模板 |
| `SECURITY.md` | 敏感信息发布说明 |
| `package.json` | Node.js 项目配置和命令 |
| `package-lock.json` | 依赖版本锁定文件 |
| `src/load-env.js` | 读取 `.env` |
| `src/sync-rules-from-base.js` | 从多维表格同步规则 |
| `src/poll-and-forward.js` | 读取群消息并转发 |
| `windows-start-all.bat` | Windows 一键启动两个窗口 |
| `windows-start-sync-rules.bat` | 只启动规则同步 |
| `windows-start-poll.bat` | 只启动消息转发 |
| `.state/poll-state.json` | 记录已处理消息，防止重复发送 |
| `node_modules/` | 依赖目录，由 `npm install` 生成 |

## 10. `rules.json` 是什么

`rules.json` 是程序自动生成的文件。

它来自多维表格。

你不应该日常手动修改它，因为 `sync-rules` 每 60 秒会重新生成一次，手动修改会被覆盖。

它也不应该上传到公开 GitHub，因为里面会包含人员 `open_id`。公开仓库只保留 `rules.example.json`。

它大概长这样：

```json
{
  "customer_service_map": {
    "图小静": {
      "name": "张三",
      "receive_id_type": "open_id",
      "receive_id": "ou_xxxxx"
    },
    "图小鹏": {
      "name": "李四",
      "receive_id_type": "open_id",
      "receive_id": "ou_yyyyy"
    }
  }
}
```

程序转发时就是查这个映射：

```text
客服名称 -> 飞书接收人
```

## 11. `message-template.json` 怎么改

这个文件用来控制“最终发给客服的私聊话术”。

你主要改 `lines`：

```json
{
  "lines": [
    "有新的差评需要处理",
    "",
    "客服：{{service_name}}",
    "店铺：{{store_name}}",
    "评价时间：{{review_time}}",
    "评分：{{rating}}",
    "请尽快跟进。"
  ]
}
```

每个字符串就是一行。

空行写：

```json
""
```

常用变量：

| 变量 | 含义 |
|---|---|
| `{{service_name}}` | 客服名 |
| `{{store_name}}` | 店铺名或冒号前内容 |
| `{{service_line}}` | 店铺和客服整行 |
| `{{review_type}}` | 第一行评价类型 |
| `{{review_time}}` | 评价时间 |
| `{{rating}}` | 评分 |
| `{{review_reason}}` | 评价原因 |
| `{{source_text}}` | 来源整行 |
| `{{source_url}}` | 来源链接 |
| `{{message_text}}` | 完整原始消息 |
| `{{message_id}}` | 飞书消息 ID |
| `{{create_datetime}}` | 飞书消息创建时间 |

JSON 格式必须正确：

```json
{
  "lines": [
    "第一行",
    "第二行",
    "最后一行没有逗号"
  ]
}
```

常见错误：

```json
{
  "lines": [
    "第一行"
    "第二行"
  ]
}
```

上面是错的，因为 `"第一行"` 后面少了逗号。

## 12. Windows 第一次部署

### 12.1 安装 Node.js

打开：

```text
https://nodejs.org/
```

下载 LTS 版本并安装。

安装后打开 CMD，输入：

```bat
node -v
npm -v
```

能显示版本号就说明安装成功。

### 12.2 复制项目

把整个项目文件夹复制到 Windows，例如：

```text
C:\Users\LH\Desktop\webhook-webhook-webhook
```

不要只复制 `src`。

至少需要这些文件：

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

### 12.3 安装依赖

进入项目目录：

```bat
cd /d C:\Users\LH\Desktop\webhook-webhook-webhook
```

安装依赖：

```bat
npm install
```

安装完成后会出现 `node_modules` 文件夹。

## 13. 日常怎么运行

最简单方式：

```text
双击 windows-start-all.bat
```

然后会出现两个窗口。

看到类似下面内容，表示规则同步成功：

```json
{
  "event": "rules_synced_from_base",
  "records": 2,
  "customer_service_count": 2,
  "warning_count": 0
}
```

看到类似下面内容，表示轮询进程已经启动：

```json
{
  "target_chat_id": "oc_xxxxx",
  "source_app_id": "cli_xxxxx",
  "poll_interval_ms": 5000,
  "rules_file": "rules.json",
  "message_template_file": "message-template.json"
}
```

## 14. 日常维护流程

### 14.1 新增客服

1. 打开多维表格。
2. 新增一行。
3. 填 `客服名称`。
4. 在 `接收人` 里选择飞书人员。
5. `是否启用` 填是或保持为空。
6. 等待最多 60 秒。

### 14.2 修改客服接收人

1. 打开多维表格。
2. 找到对应客服名称那一行。
3. 修改 `接收人`。
4. 等待最多 60 秒。

### 14.3 暂停某个客服规则

把 `是否启用` 改成否，或者改成你代码不认为启用的值。

当前代码认为以下值是启用：

```text
是
启用
true
TRUE
1
```

为空也视为启用。

### 14.4 修改发送话术

改：

```text
message-template.json
```

保存后不需要重启，下一条新消息会使用新模板。

## 15. 常见问题

### 15.1 `Missing required env`

例如：

```text
Missing required env: TARGET_CHAT_ID
```

意思是 `.env` 缺少这个配置。

解决：

```text
TARGET_CHAT_ID=oc_xxxxx
```

### 15.2 `WrongViewId`

例如：

```text
1254005 WrongViewId
```

意思是：

```text
RULES_BASE_VIEW_ID
```

填错了。

解决：

```text
RULES_BASE_VIEW_ID=
```

先留空，让程序读取整张表。

### 15.3 `Forbidden` 或 `403`

意思是自建应用没有权限读取多维表格。

检查：

1. 自建应用是否开了多维表格读取权限。
2. 权限是否已经发布或生效。
3. 多维表格是否把自建应用添加为协作者。
4. app_token 和 table_id 是否填对。

### 15.4 群里有消息但没有私聊转发

按顺序检查：

1. `Feishu message poll` 窗口是否还开着。
2. `TARGET_CHAT_ID` 是否是那个目标群。
3. `SOURCE_APP_ID` 是否是群自定义机器人的 app_id。
4. 消息里的客服名是否和多维表格完全一致。
5. `rules.json` 里是否已经有这个客服名。
6. 自建应用机器人是否有给这个人发消息的权限。

### 15.5 重复发送怎么办

程序用这个文件记录处理过的消息：

```text
.state/poll-state.json
```

正常不要删它。

如果删了，程序会重新建立基线。

默认：

```text
PROCESS_EXISTING_MESSAGES=false
```

表示首次启动不处理历史消息，只处理之后出现的新消息。

### 15.6 修改模板后没变化

检查：

1. 改的是不是运行目录里的 `message-template.json`。
2. JSON 有没有格式错误。
3. 是否是在新消息上测试，旧消息不会重新发送。
4. `Feishu message poll` 窗口是否还开着。

## 16. 技术上每一步调用了什么飞书能力

本项目主要用三个能力：

| 能力 | 用途 |
|---|---|
| `im.v1.message.list` | 读取群最新消息 |
| `im.v1.message.create` | 给客服发送私聊消息 |
| `bitable.v1.appTableRecord.list` | 读取多维表格记录 |

也就是说，它不是一个真正的 webhook 接收服务。

它的核心是：

```text
定时读取飞书已有数据 -> 分析 -> 再发送
```

## 17. 为什么不用长连接事件

测试时发现，普通用户在群里发的消息可以通过事件收到，但群自定义机器人发出来的 webhook 消息不一定会被自建应用的消息事件稳定推送到。

而消息列表接口可以读取到群自定义机器人发出的消息。

所以最终采用：

```text
轮询读取群消息
```

而不是：

```text
长连接监听消息事件
```

这个方案更适合当前限制。

## 18. 安全注意事项

`.env` 里有密钥：

```text
FEISHU_APP_SECRET
```

不要截图、不要发群里、不要上传到公开仓库。

如果密钥泄露，应该去飞书开放平台重置应用密钥。

`rules.json` 里有人员 open_id，也不要公开发送。

## 19. 推荐的稳定运行方式

公司 Windows 电脑建议：

1. 设置不自动睡眠。
2. 保持网络稳定。
3. 开机后启动 `windows-start-all.bat`。
4. 保持两个窗口不要关闭。
5. 定期确认 `rules_synced_from_base` 仍然在输出。

如果后续要更稳定，可以部署到云服务器。

云服务器运行方式和 Windows 本质一样：

```bash
npm install
npm run sync-rules
npm run poll
```

只是服务器可以 24 小时在线。

## 20. 小白理解版总结

你可以把这个项目想成一个“值班转发员”：

1. 群自定义机器人把外部系统消息丢到群里。
2. 这个项目每 5 秒看一眼群里有没有新消息。
3. 看到新差评后，从消息里找客服名字。
4. 再去自己的小本本 `rules.json` 里查这个客服该通知谁。
5. 话术怎么说，看 `message-template.json`。
6. 最后用自建应用机器人私聊发给对应客服。

日常你主要维护两个地方：

| 你想做什么 | 改哪里 |
|---|---|
| 新增或修改客服对应关系 | 飞书多维表格 |
| 修改私聊发送话术 | `message-template.json` |

其他代码文件平时不用动。
