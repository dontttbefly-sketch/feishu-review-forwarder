# 飞书告警消息自动分发项目后端实现教程

> 读者定位：这是一份给“小白但想真正掌握项目后端实现”的教程。
>
> 你不需要先懂 Node.js、飞书开放平台、多维表格 API、webhook、`open_id`，也可以按这份文档从业务问题一路理解到代码实现、运行方式、测试验证和安全发布。
>
> 本文只使用脱敏示例。真实 `.env`、真实 `rules.json`、真实 `.state/`、真实 webhook、真实人员信息都不能写进公开文档。

## 0. 先用一句话理解这个项目

这个项目做的事情是：

```text
外部系统把告警发到飞书群自定义机器人
  -> 飞书群里出现一条告警消息
  -> 本项目每 5 秒读取群消息
  -> 从消息里找出客服账号
  -> 根据多维表格同步出来的 rules.json 查接收人
  -> 用飞书自建应用机器人把原文私聊发给对应客服
  -> 把发送成功或失败写进 .state/send-records.jsonl
```

如果把它比成一个人，它就是一个“值班转发员”：

- 它不会生产告警。
- 它不会修改外部系统。
- 它也不是外部系统直接调用的 webhook 服务。
- 它只负责定时看群、识别客服、查规则、转发私聊、记录结果。

## 1. 业务问题：我们到底在解决什么

原始业务诉求是：

```text
差评、告警、异常订单等消息进入飞书群后，
希望按“客服账号”自动分发给对应客服，
减少人工盯群和人工转发。
```

一条告警消息可能长这样：

```text
【告警提醒】
告警时间：2026-05-20 19:46:26
买家最新订单：
客服账号：示例客服
查看告警聊天详情：https://example.com/alert-detail?shortCode=example
```

程序需要识别：

```text
客服账号：示例客服
```

然后查规则：

```text
示例客服 -> 示例接收人
```

最后给对应接收人发私聊，私聊内容就是群里那段原始告警文本。

## 2. 关键技术限制：为什么不直接接收 webhook

很多人第一反应会是：

```text
外部系统 -> 我们自己的 webhook 接口 -> 程序处理 -> 飞书私聊
```

这个方案当然更直接，但当前项目遇到的限制是：

```text
外部系统只能把消息发送到飞书群自定义机器人的 webhook 地址。
```

飞书群自定义机器人的 webhook 地址通常类似：

```text
https://open.feishu.cn/open-apis/bot/v2/hook/xxxxxxxx
```

它的作用是“把消息发进飞书群”，不是“把请求转发给我们的代码”。

所以这个项目采用了一个绕路但可运行的方案：

```text
外部系统继续发到飞书群机器人
  -> 群里出现消息
  -> 我们用自建应用机器人读取群消息
  -> 再按规则私聊转发
```

这个选择的优缺点如下：

| 方案 | 优点 | 缺点 | 当前是否采用 |
|---|---|---|---|
| 自己写 webhook 服务 | 链路最直接，实时性最好 | 需要外部系统能调用我们的服务地址，还需要公网、内网穿透或服务器 | 暂不采用 |
| 飞书事件长连接 | 理论上实时，不用频繁拉取 | 对群自定义机器人 webhook 消息不一定稳定，调试复杂 | 暂不采用 |
| 轮询读取群消息 | 能读到群自定义机器人发出的消息，实现简单，本地 Windows 可跑 | 有轮询延迟，需要电脑或服务器常驻 | 当前采用 |

## 3. 最终架构总览

项目有两条长期运行的后端链路。

第一条是规则同步链路：

```text
飞书多维表格
  -> sync-rules 进程读取规则
  -> 生成 rules.json
```

第二条是消息转发链路：

```text
目标飞书群
  -> poll 进程读取群消息
  -> 识别客服账号
  -> 读取 rules.json
  -> 发送私聊
  -> 写发送记录
```

用 Mermaid 图表示：

```mermaid
flowchart LR
    A["外部系统"] --> B["飞书群自定义机器人 webhook"]
    B --> C["目标飞书群消息"]
    C --> D["poll-and-forward.js 轮询群消息"]
    D --> E["message-routing.js 解析客服账号"]
    E --> F["读取 rules.json"]
    F --> G["im.v1.message.create 私聊客服"]
    G --> H["send-records.js 写发送记录"]
    I["飞书多维表格"] --> J["sync-rules-from-base.js 同步规则"]
    J --> F
```

## 4. 小白术语表

这一节先把后面会反复出现的词讲清楚。

| 术语 | 小白解释 | 在本项目里的作用 |
|---|---|---|
| webhook | 一个系统主动给另一个地址发消息的方式 | 外部系统把告警发到飞书群自定义机器人 webhook |
| 飞书群自定义机器人 | 加在某个飞书群里的机器人 | 负责把外部告警消息发进群 |
| 飞书自建应用 | 飞书开放平台里创建的应用 | 负责读群消息、读多维表格、发私聊 |
| App ID | 自建应用或机器人的身份编号 | `.env` 里的 `FEISHU_APP_ID`、`SOURCE_APP_ID` |
| App Secret | 自建应用密钥 | `.env` 里的 `FEISHU_APP_SECRET`，绝对不能公开 |
| `chat_id` | 飞书群的 ID | `.env` 里的 `TARGET_CHAT_ID`，告诉程序读哪个群 |
| `open_id` | 飞书用户在开放平台里的用户 ID | 程序用它给具体人员发私聊 |
| `app_token` | 飞书多维表格的应用 token | `.env` 里的 `RULES_BASE_APP_TOKEN` |
| `table_id` | 多维表格里某张表的 ID | `.env` 里的 `RULES_BASE_TABLE_ID` |
| 轮询 | 每隔一段时间主动查一次 | `poll` 默认每 5 秒读取一次群消息 |
| 幂等 | 同一件事重复做也不会产生重复结果 | 发送消息时用 `uuid` 降低重复发送风险 |
| JSON | 常见数据格式 | `.env` 之外，程序里很多接口返回都是 JSON |
| JSONL | 一行一个 JSON | `.state/send-records.jsonl` 用来追加发送记录 |
| 状态文件 | 程序自己保存的运行状态 | `.state/poll-state.json` 记录已处理消息，防止重复转发 |

## 5. 项目文件地图

先看整个项目里主要文件各自负责什么。

| 文件或目录 | 类型 | 作用 | 是否建议手动改 |
|---|---|---|---|
| `package.json` | Node.js 项目配置 | 定义依赖和可运行命令 | 一般不改 |
| `package-lock.json` | 依赖锁定文件 | 固定依赖版本，保证安装稳定 | 不手动改 |
| `.env.example` | 配置模板 | 给 `.env` 提供填写参考，不含真实密钥 | 可以维护 |
| `.env` | 真实配置 | 保存 App Secret、群 ID、表格 ID 等 | 只在本地填写，不能公开 |
| `rules.example.json` | 示例规则 | 展示 `rules.json` 的结构 | 可以维护 |
| `rules.json` | 运行时规则缓存 | 由多维表格同步生成，可能含人员 `open_id` | 不手动改，不公开 |
| `.state/` | 运行状态目录 | 保存已处理消息和发送记录 | 不手动改，不公开 |
| `src/load-env.js` | 配置加载模块 | 把 `.env` 内容加载进 `process.env` | 一般不改 |
| `src/sync-rules-from-base.js` | 规则同步模块 | 从多维表格生成 `rules.json` | 规则同步逻辑变更时改 |
| `src/message-routing.js` | 消息解析模块 | 从飞书消息里提取文本和客服账号 | 改识别规则或发送内容时改 |
| `src/poll-and-forward.js` | 主转发模块 | 读取群消息、查规则、发私聊、写记录 | 核心业务变化时改 |
| `src/send-records.js` | 发送记录模块 | 生成、写入、读取、格式化发送记录 | 改记录字段时改 |
| `src/show-send-records.js` | 发送记录查看命令 | 支持 `npm run send-log` | 一般不改 |
| `src/*.test.js` | 自动化测试 | 验证解析、发送记录、Windows 脚本预期 | 改逻辑时同步改 |
| `windows-start-all.bat` | Windows 启动脚本 | 一键打开规则同步和消息轮询两个窗口 | 部署体验优化时改 |
| `windows-start-sync-rules.bat` | Windows 启动脚本 | 只启动规则同步 | 一般不改 |
| `windows-start-poll.bat` | Windows 启动脚本 | 只启动消息转发 | 一般不改 |
| `README.md` | 操作指南 | 给使用者看怎么运行和维护 | 可以维护 |
| `BASE_RULES_GUIDE.md` | 规则表指南 | 讲多维表格字段怎么维护 | 可以维护 |
| `WINDOWS_GUIDE.md` | Windows 指南 | 讲 Windows 部署和启动 | 可以维护 |
| `SECURITY.md` | 安全说明 | 讲哪些文件不能公开 | 可以维护 |
| `message-template.json` | 历史保留文件 | 当前已不读取，只为兼容旧部署包 | 一般不改 |

## 6. 为什么选 Node.js

这个项目用 Node.js，主要原因是：

| 原因 | 解释 |
|---|---|
| 飞书官方 SDK 支持好 | 项目使用 `@larksuiteoapi/node-sdk`，可以直接调用飞书接口 |
| 本地 Windows 运行简单 | 安装 Node.js 后，`npm install` 和 `npm run xxx` 就能跑 |
| 适合 I/O 型任务 | 本项目主要是“定时请求飞书接口、读写小文件”，不是大量 CPU 计算 |
| 代码量小 | 不需要搭建复杂后端框架 |

这里没有选数据库、队列、Web 框架，是因为当前需求很轻：

- 规则量不大，用 `rules.json` 缓存足够。
- 发送记录只需要追加查看，用 JSONL 足够。
- 程序不对外提供 HTTP 接口，所以不需要 Express、Koa 这类 Web 框架。

## 7. `package.json`：项目命令入口

当前 `package.json` 里最关键的是：

```json
{
  "type": "module",
  "scripts": {
    "start": "npm run poll",
    "poll": "node src/poll-and-forward.js",
    "sync-rules": "node src/sync-rules-from-base.js",
    "send-log": "node src/show-send-records.js",
    "test": "node --test"
  },
  "dependencies": {
    "@larksuiteoapi/node-sdk": "^1.24.0"
  }
}
```

逐个解释：

| 字段 | 作用 |
|---|---|
| `"type": "module"` | 让 Node.js 使用 `import ... from ...` 这种 ES Module 写法 |
| `npm run poll` | 启动消息轮询和转发主程序 |
| `npm run sync-rules` | 启动多维表格规则同步程序 |
| `npm run send-log` | 查看最近发送记录 |
| `npm test` | 执行 Node.js 内置测试 |
| `@larksuiteoapi/node-sdk` | 飞书官方 Node SDK，用来调用多维表格和消息接口 |

为什么有两个长期进程？

```text
sync-rules 只负责维护规则
poll 只负责读取消息和转发
```

这样设计的好处是职责清楚：

- 规则同步失败时，不会直接改消息解析代码。
- 消息转发失败时，也不会影响多维表格读取逻辑。
- 两个窗口的日志更容易排查。

## 8. `.env.example`：配置模板

`.env.example` 是给人看的模板，真实运行时需要复制成 `.env` 再填写真实值。

示例结构如下：

```env
FEISHU_APP_ID=cli_xxxxxxxxxxxxx
FEISHU_APP_SECRET=xxxxxxxxxxxxxxxx

TARGET_CHAT_ID=oc_xxxxxxxxxxxxx
FEISHU_DOMAIN=open.feishu.cn

SOURCE_APP_ID=cli_xxxxxxxxxxxxx
POLL_INTERVAL_MS=5000
POLL_PAGE_SIZE=20
RULES_FILE=rules.json
SEND_RECORDS_FILE=.state/send-records.jsonl
PROCESS_EXISTING_MESSAGES=false

RULES_BASE_APP_TOKEN=appxxxxxxxxxx
RULES_BASE_TABLE_ID=tblxxxxxxxxxx
RULES_BASE_VIEW_ID=
RULES_SYNC_INTERVAL_MS=60000
```

重要理解：

| 配置 | 谁用它 | 作用 |
|---|---|---|
| `FEISHU_APP_ID` | 两个进程都用 | 自建应用身份 |
| `FEISHU_APP_SECRET` | 两个进程都用 | 自建应用密钥 |
| `TARGET_CHAT_ID` | `poll` 用 | 读取哪个目标群 |
| `SOURCE_APP_ID` | `poll` 用 | 只处理哪个群自定义机器人发出的消息 |
| `RULES_BASE_APP_TOKEN` | `sync-rules` 用 | 读取哪个多维表格 |
| `RULES_BASE_TABLE_ID` | `sync-rules` 用 | 读取多维表格里的哪张表 |
| `RULES_FILE` | 两个进程都用 | 规则缓存文件路径 |
| `SEND_RECORDS_FILE` | `poll` 和 `send-log` 用 | 发送记录文件路径 |

安全重点：

```text
.env 不能上传 GitHub
.env 不能截图发群
.env 不能写进公开教程
```

## 9. `src/load-env.js`：配置是怎么进入程序的

Node.js 本身不会自动读取 `.env` 文件。

所以项目写了一个非常小的配置加载器：

```js
const envPath = path.resolve(process.cwd(), ".env");
```

意思是：

```text
在当前运行目录下找 .env
```

如果 `.env` 存在，就读取文件：

```js
const content = fs.readFileSync(envPath, "utf8").replace(/^\uFEFF/, "");
```

这里的 `replace(/^\uFEFF/, "")` 是为了去掉 UTF-8 BOM。

小白理解：

```text
有些编辑器保存文件时，会在文件开头塞一个看不见的字符。
如果不去掉，第一行配置名可能读错。
```

然后逐行解析：

```js
const index = line.indexOf("=");
const key = line.slice(0, index).trim();
const value = line.slice(index + 1).trim();
```

也就是把：

```env
POLL_INTERVAL_MS=5000
```

拆成：

```text
key   = POLL_INTERVAL_MS
value = 5000
```

最后写进：

```js
process.env[key] = value;
```

`process.env` 可以理解成“程序运行时的配置箱子”。

为什么不用第三方 `dotenv`？

| 方案 | 优点 | 缺点 |
|---|---|---|
| 自己写小加载器 | 代码很短，没有新增依赖，行为可控 | 功能简单，不支持复杂 `.env` 语法 |
| 使用 `dotenv` | 功能成熟，生态常见 | 多一个依赖，对当前需求略重 |

当前 `.env` 格式很简单，所以自己写足够。

## 10. 规则同步流：多维表格如何变成 `rules.json`

规则同步流由这个命令启动：

```bash
npm run sync-rules
```

它实际运行：

```bash
node src/sync-rules-from-base.js
```

### 10.1 规则同步整体流程

```mermaid
flowchart TD
    A["启动 sync-rules"] --> B["load-env.js 读取 .env"]
    B --> C["检查必填配置"]
    C --> D["创建飞书 SDK Client"]
    D --> E["读取多维表格记录"]
    E --> F["过滤未启用记录"]
    F --> G["提取客服名称"]
    G --> H["提取接收人 open_id"]
    H --> I["生成 customer_service_map"]
    I --> J["写入 rules.json"]
    J --> K["等待下一次同步"]
```

### 10.2 为什么需要 `requiredEnv`

代码里有：

```js
const requiredEnv = [
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "RULES_BASE_APP_TOKEN",
  "RULES_BASE_TABLE_ID",
];
```

意思是：

```text
规则同步必须知道：
1. 用哪个飞书自建应用调用接口
2. 这个应用的密钥是什么
3. 读取哪个多维表格
4. 读取哪张表
```

如果缺少任何一个，程序会直接退出：

```js
console.error(`Missing required env: ${name}`);
process.exit(1);
```

这样做是为了“早失败”。

小白理解：

```text
与其让程序跑到一半才报一堆看不懂的飞书接口错误，
不如一启动就明确告诉你少填了哪个配置。
```

### 10.3 为什么用飞书 SDK Client

代码里创建了：

```js
const client = new lark.Client({
  appId: process.env.FEISHU_APP_ID,
  appSecret: process.env.FEISHU_APP_SECRET,
  domain: normalizeDomain(process.env.FEISHU_DOMAIN || "https://open.feishu.cn"),
});
```

`client` 可以理解成“带着自建应用身份的飞书接口调用器”。

后面读取多维表格、发送消息，都是通过类似这种方式：

```js
client.bitable.v1.appTableRecord.list(...)
client.im.v1.message.create(...)
```

为什么不自己拼 HTTP 请求？

| 方式 | 优点 | 缺点 |
|---|---|---|
| 用飞书 SDK | 少写鉴权、请求格式、响应解析代码 | 需要安装 SDK |
| 自己写 HTTP | 更底层、更自由 | 容易写错鉴权、路径、参数、分页 |

本项目优先真实可运行，所以选 SDK。

### 10.4 为什么要 `normalizeDomain`

配置里可能写：

```env
FEISHU_DOMAIN=open.feishu.cn
```

也可能写：

```env
FEISHU_DOMAIN=https://open.feishu.cn
```

代码用：

```js
function normalizeDomain(value) {
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  return `https://${value}`;
}
```

作用是统一变成带 `https://` 的完整地址。

这让使用者少踩一个坑。

### 10.5 多维表格字段约定

默认字段名是：

| 字段名 | 类型 | 作用 |
|---|---|---|
| `客服名称` | 文本 | 告警消息里 `客服账号：` 后面的值 |
| `接收人` | 人员 | 要收到私聊的飞书人员，可以一个或多个 |
| `是否启用` | 复选框、单选或文本 | 控制这一行是否同步 |

代码里允许通过 `.env` 改字段名：

```js
const fieldNames = {
  serviceName: process.env.RULES_FIELD_SERVICE_NAME || "客服名称",
  receiver: process.env.RULES_FIELD_RECEIVER || "接收人",
  enabled: process.env.RULES_FIELD_ENABLED || "是否启用",
};
```

但一般不建议在 Windows `.env` 里写中文字段名。

原因是：

```text
Windows 上如果 .env 编码保存不对，中文字段名可能乱码。
默认字段名正好就是中文，所以能不写就不写。
```

### 10.6 `isEnabled`：为什么空值默认启用

代码里：

```js
if (value === undefined || value === null || value === "") return true;
```

这表示：

```text
是否启用字段为空，也认为启用。
```

这样设计是为了降低维护成本。

日常新增一行时，只填：

```text
客服名称
接收人
```

就可以生效。

如果要停用，再明确把启用字段改成非启用值。

当前认为启用的值包括：

```text
是
启用
true
TRUE
1
```

### 10.7 `toText`：为什么要把各种值转成文本

多维表格字段返回值不一定都是普通字符串。

可能是：

- 文本
- 数字
- 布尔值
- 数组
- 带 `text` 或 `name` 的对象

所以代码写了 `toText()`：

```js
function toText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  ...
}
```

它的作用是：

```text
无论多维表格返回什么类型，都尽量转成可匹配的客服名称文本。
```

### 10.8 `toReceivers`：人员字段如何变成接收人

多维表格的“人员”字段会返回人员数组。

代码只保留有 `id` 的人员：

```js
return value
  .filter((person) => person?.id)
  .map((person) => ({
    name: person.name || person.en_name || person.id,
    receive_id_type: "open_id",
    receive_id: person.id,
  }));
```

生成的结构大概是：

```json
{
  "name": "示例接收人",
  "receive_id_type": "open_id",
  "receive_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

为什么不让人手填 `open_id`？

| 手动填 `open_id` | 多维表格人员字段 |
|---|---|
| 容易填错 | 直接选择人员 |
| 新增人员麻烦 | 使用者不需要知道 `open_id` |
| 不适合非技术同事维护 | 更适合日常运营维护 |

### 10.9 `listAllRecords`：为什么要分页

飞书接口一次不会无限返回所有记录。

代码用：

```js
page_size: 500,
page_token: pageToken,
```

并且循环：

```js
do {
  ...
  pageToken = res.data?.page_token || "";
} while (pageToken);
```

小白理解：

```text
如果表格有很多行，飞书会分批返回。
程序每次拿一页，直到没有下一页。
```

### 10.10 `rules.json` 最终长什么样

生成文件结构是：

```json
{
  "customer_service_map": {
    "示例客服": {
      "name": "示例接收人",
      "receive_id_type": "open_id",
      "receive_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
    }
  }
}
```

如果一个客服对应多个人，会变成数组：

```json
{
  "customer_service_map": {
    "示例客服": [
      {
        "name": "示例接收人 A",
        "receive_id_type": "open_id",
        "receive_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      },
      {
        "name": "示例接收人 B",
        "receive_id_type": "open_id",
        "receive_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
      }
    ]
  }
}
```

`rules.json` 是自动生成文件。

日常不要手动改，因为下一次同步会覆盖它。

## 11. 消息解析模块：`src/message-routing.js`

这个文件的责任是：

```text
把飞书消息变成可处理的文本
从文本里找客服账号
决定最终要发送给客服的文字
```

它不负责：

- 调飞书接口
- 读多维表格
- 写发送记录
- 读取群消息

这样拆分的好处是：

```text
消息解析规则可以单独测试，
不用真的连接飞书。
```

### 11.1 `contentToText`：为什么要把消息体转成文本

飞书消息体不一定直接是一段纯文本。

有些消息内容可能是：

```json
{
  "text": "客服账号：示例客服"
}
```

也可能是富文本结构：

```json
{
  "title": "告警提醒",
  "content": [
    [
      { "tag": "text", "text": "客服账号：示例客服" }
    ],
    [
      { "tag": "a", "text": "查看详情", "href": "https://example.com" }
    ]
  ]
}
```

所以 `contentToText(message)` 会：

1. 读取 `message.body.content`。
2. 尝试 `JSON.parse`。
3. 如果有 `text` 字段，直接返回。
4. 如果是富文本，就把标题、文本、链接拼成普通文本。
5. 如果解析失败，就把原始内容返回。

这样后续解析客服账号时，只需要面对普通字符串。

### 11.2 `parseKeyValueLine`：为什么按冒号解析

告警内容通常是这种格式：

```text
字段名：字段值
```

例如：

```text
客服账号：示例客服
```

代码用正则：

```js
/^(.+?)[:：]\s*(.*)$/
```

意思是：

| 部分 | 含义 |
|---|---|
| `^` | 从一行开头开始 |
| `(.+?)` | 尽量少地匹配字段名 |
| `[:：]` | 匹配英文冒号或中文冒号 |
| `\s*` | 冒号后可以有空格 |
| `(.*)` | 后面都是字段值 |
| `$` | 到一行结尾 |

所以这两种都能识别：

```text
客服账号：示例客服
客服账号: 示例客服
```

### 11.3 `looksLikeServiceName`：为什么要排除链接和时间

不是所有冒号后面的值都适合作为客服名称。

比如：

```text
查看告警聊天详情：https://example.com/alert-detail
告警时间：2026-05-20 19:46:26
```

这些都不是客服。

所以代码会排除：

- 以 `http://` 或 `https://` 开头的值。
- 标准时间戳格式。

这样可以减少误识别。

### 11.4 `extractServiceInfo`：客服名识别优先级

识别分两层。

第一优先级：

```text
字段名里包含“客服”的行
```

例如：

```text
客服账号：示例客服
```

这是当前主格式。

第二优先级：

```text
找一行看起来像“店铺名：客服名”的历史格式
```

例如：

```text
示例店铺：示例客服
```

同时排除这些字段：

```text
告警时间
查看告警聊天详情
买家最新订单
```

为什么要保留历史格式？

```text
因为生产环境里的告警格式可能经历过变化。
新格式上线后，旧格式消息或旧测试用例仍可能存在。
保留兼容可以降低突然无法转发的风险。
```

### 11.5 `buildForwardText`：为什么当前原话转发

当前代码：

```js
export function buildForwardText(variables) {
  return variables.message_text;
}
```

这表示：

```text
最终发给客服的内容，就是群里机器人消息原文。
```

为什么不套模板？

| 原话转发 | 套模板 |
|---|---|
| 不丢告警字段 | 格式更统一 |
| 不丢详情链接 | 需要维护模板 |
| 外部系统改字段时更稳 | 模板没覆盖的字段可能丢 |
| 当前代码更简单 | 后续需求复杂时再改 |

项目里还保留 `message-template.json`，但当前程序不读取它。

## 12. 消息转发主流程：`src/poll-and-forward.js`

这是整个项目最核心的运行文件。

启动命令：

```bash
npm run poll
```

实际运行：

```bash
node src/poll-and-forward.js
```

### 12.1 转发流总图

```mermaid
flowchart TD
    A["启动 poll"] --> B["读取 .env"]
    B --> C["检查必填配置"]
    C --> D["创建飞书 SDK Client"]
    D --> E["读取 rules.json"]
    E --> F["读取 .state/poll-state.json"]
    F --> G["调用 im.v1.message.list 读取群消息"]
    G --> H["只保留 sourceAppId 发出的消息"]
    H --> I["过滤已处理 message_id"]
    I --> J["转成文本并解析客服账号"]
    J --> K["从 rules.json 查接收人"]
    K --> L["调用 im.v1.message.create 私聊发送"]
    L --> M["写 .state/send-records.jsonl"]
    M --> N["更新 .state/poll-state.json"]
```

### 12.2 必填配置

`poll` 需要这些必填项：

```js
const requiredEnv = [
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "TARGET_CHAT_ID",
  "SOURCE_APP_ID",
];
```

它们分别回答：

| 配置 | 回答的问题 |
|---|---|
| `FEISHU_APP_ID` | 用哪个自建应用调用飞书接口 |
| `FEISHU_APP_SECRET` | 自建应用密钥是什么 |
| `TARGET_CHAT_ID` | 读取哪个群 |
| `SOURCE_APP_ID` | 只处理哪个群自定义机器人发出的消息 |

如果缺少，程序会直接报：

```text
Missing required env: TARGET_CHAT_ID
```

### 12.3 `listRecentMessages`：如何读取群消息

代码调用：

```js
client.im.v1.message.list({
  params: {
    container_id_type: "chat",
    container_id: targetChatId,
    sort_type: "ByCreateTimeDesc",
    page_size: pollPageSize,
  },
});
```

小白解释：

| 参数 | 含义 |
|---|---|
| `container_id_type: "chat"` | 我要读的是群聊容器 |
| `container_id: targetChatId` | 具体读哪个群 |
| `sort_type: "ByCreateTimeDesc"` | 按创建时间倒序，最新消息在前 |
| `page_size: pollPageSize` | 每次最多读多少条，默认 20 |

为什么默认读最近 20 条？

```text
每 5 秒跑一次，通常新消息不会太多。
读最近 20 条可以覆盖短时间内的多条告警，又不会拉太多无关数据。
```

### 12.4 为什么只处理 `SOURCE_APP_ID`

群里可能有很多消息：

- 普通人聊天。
- 其他机器人消息。
- 目标群自定义机器人发的告警。

程序只处理：

```js
message.sender?.id === sourceAppId
```

这样做是为了避免误转发普通聊天。

`SOURCE_APP_ID` 不是自建应用的 App ID，而是“群自定义机器人”的 app_id。

这两个一定不要混：

| 配置 | 属于谁 | 用途 |
|---|---|---|
| `FEISHU_APP_ID` | 自建应用机器人 | 调飞书接口 |
| `SOURCE_APP_ID` | 群自定义机器人 | 判断消息来源 |

### 12.5 `.state/poll-state.json`：如何避免重复转发

程序会记录已经处理过的消息 ID：

```js
const stateFile = path.join(".state", "poll-state.json");
```

处理完消息后：

```js
processed.add(message.message_id);
state.processed_message_ids = Array.from(processed).slice(-500);
saveJson(stateFile, state);
```

意思是：

```text
记住最近 500 条已经处理过的 message_id。
下次看到同一个 message_id，就跳过。
```

为什么只保留 500 条？

```text
状态文件不能无限变大。
轮询只看最近消息，保存最近 500 条足够覆盖日常重复检查。
```

### 12.6 首次启动为什么默认不处理历史消息

配置：

```env
PROCESS_EXISTING_MESSAGES=false
```

对应逻辑：

```js
if (!fs.existsSync(stateFile) && !processExistingMessages) {
  ...
  console.log({ event: "baseline_initialized" });
  return;
}
```

意思是：

```text
如果这是第一次启动，而且配置不允许处理历史消息，
程序只建立基线，把当前看到的旧消息标记为已处理，不转发。
```

为什么这样做？

```text
防止第一次上线时，把群里历史告警全部重新发给客服。
```

这是一条很重要的生产安全设计。

### 12.7 `getReceivers`：如何从规则里查接收人

程序先解析客服名：

```js
const serviceName = extractServiceName(text);
```

然后查：

```js
const receiver = rules.customer_service_map?.[serviceName];
```

如果查到一个人：

```json
{
  "name": "示例接收人",
  "receive_id_type": "open_id",
  "receive_id": "ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

就转成数组：

```js
return Array.isArray(receiver) ? receiver : [receiver];
```

为什么要统一成数组？

```text
后面发送逻辑只需要写一种循环：
for (const receiver of receivers) { ... }
无论一个人还是多个人，都能处理。
```

### 12.8 `sendText`：如何私聊发送

发送使用飞书消息接口：

```js
client.im.v1.message.create({
  params: {
    receive_id_type: receiveIdType,
  },
  data: {
    receive_id: receiveId,
    msg_type: "text",
    content: JSON.stringify({ text }),
    uuid: buildUuid(uuidSeed, receiveId),
  },
});
```

字段解释：

| 字段 | 含义 |
|---|---|
| `receive_id_type` | 接收人 ID 类型，这里是 `open_id` |
| `receive_id` | 具体接收人的 `open_id` |
| `msg_type: "text"` | 发送纯文本消息 |
| `content` | 飞书要求消息内容是 JSON 字符串 |
| `uuid` | 幂等标识，降低重复发送风险 |

### 12.9 `buildUuid`：为什么要做幂等

代码：

```js
crypto
  .createHash("sha256")
  .update(`${messageId}:${receiveId}`)
  .digest("hex")
  .slice(0, 32);
```

它用：

```text
源消息 ID + 接收人 ID
```

生成一个稳定的 32 位字符串。

同一条群消息发给同一个人时，`uuid` 一样。

这样可以降低因为重试、网络波动导致重复发送的风险。

### 12.10 为什么发送失败也要写记录

发送逻辑包在：

```js
try {
  ...
} catch (error) {
  ...
}
```

成功时写：

```text
message_forwarded
```

失败时写：

```text
message_forward_failed
```

无论成功失败，都会调用 `buildSendRecord` 生成记录。

这样做的价值是：

```text
以后排查时，不只能看到“没收到”，还能看到程序当时到底有没有尝试发、飞书返回了什么错误。
```

## 13. 发送记录模块：`src/send-records.js`

这个文件负责本地发送记录。

默认文件：

```text
.state/send-records.jsonl
```

### 13.1 为什么用 JSONL

JSONL 是：

```text
一行一个 JSON
```

例如：

```jsonl
{"event":"send_record","status":"success","service_name":"示例客服"}
{"event":"send_record","status":"failed","service_name":"示例客服"}
```

为什么适合发送记录？

| 原因 | 解释 |
|---|---|
| 方便追加 | 每次发送只追加一行，不用重写整个文件 |
| 不怕文件变大太快 | 追加成本低 |
| 方便排查 | 一行就是一次发送尝试 |
| 比数据库轻 | 当前需求只是本地查看，不需要复杂查询 |

### 13.2 `buildSendRecord`：记录里有哪些字段

发送记录字段包括：

| 字段 | 含义 |
|---|---|
| `event` | 固定为 `send_record` |
| `sent_at` | 记录写入时间 |
| `status` | `success` 或 `failed` |
| `service_name` | 解析出来的客服账号 |
| `receiver_name` | 多维表格人员字段里的接收人名称 |
| `receive_id_type` | 接收 ID 类型，当前是 `open_id` |
| `receive_id` | 实际发送目标 ID，敏感 |
| `source_message_id` | 群里原始消息 ID |
| `source_create_time` | 原始消息时间 |
| `sent_message_id` | 飞书返回的私聊消息 ID |
| `error_code` | 失败时的错误码 |
| `error_message` | 失败时的错误信息 |
| `content_preview` | 消息摘要，最多 160 字 |

注意：

```text
.state/send-records.jsonl 可能包含 open_id 和业务摘要，不能公开。
```

### 13.3 `writeSendRecord`：为什么只追加不覆盖

代码：

```js
fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
```

意思是：

```text
每次发送结束，就在文件末尾追加一行记录。
```

这比每次读出整个文件再写回更简单，也更不容易破坏旧记录。

### 13.4 `readSendRecords`：为什么默认只看最近 20 条

查看记录时默认：

```js
limit = 20
```

日常排查通常只关心最近几条。

如果想看更多，可以：

```bash
npm run send-log -- --limit=50
```

### 13.5 `formatSendRecords`：为什么输出 Markdown 表格

`formatSendRecords` 输出类似：

```text
发送时间 | 状态 | 客服 | 接收人 | receive_id | 源消息 | 发出消息 | 错误
--- | --- | --- | --- | --- | --- | --- | ---
...
```

这样在终端里也能看，在 Markdown 里也能贴。

## 14. 查看发送记录：`src/show-send-records.js`

启动命令：

```bash
npm run send-log
```

实际运行：

```bash
node src/show-send-records.js
```

它做三件事：

1. 读取 `.env`，确认有没有自定义 `SEND_RECORDS_FILE`。
2. 解析命令行里的 `--limit`。
3. 读取发送记录并打印表格。

支持两种写法：

```bash
npm run send-log -- --limit=50
```

或者：

```bash
npm run send-log -- --limit 50
```

如果没有记录，会输出：

```text
暂无发送记录。
```

## 15. Windows 启动脚本

正式使用时，Windows 上推荐双击：

```text
windows-start-all.bat
```

### 15.1 为什么要两个窗口

这个脚本会打开两个工作窗口：

| 窗口 | 实际命令 | 作用 |
|---|---|---|
| `Feishu rules sync` | `npm run sync-rules` | 每 60 秒同步多维表格规则 |
| `Feishu message poll` | `npm run poll` | 每 5 秒读取群消息并转发 |

为什么不能只开一个？

| 只开什么 | 会发生什么 |
|---|---|
| 只开 `sync-rules` | 规则会更新，但不会转发消息 |
| 只开 `poll` | 消息会转发，但多维表格新规则不会同步 |
| 两个都开 | 规则和转发都能持续工作 |

### 15.2 当前脚本做了什么

`windows-start-all.bat` 当前逻辑是：

```bat
cd /d "%~dp0"
start "Feishu rules sync" cmd /k "cd /d %~dp0 && call windows-start-sync-rules.bat"
start "Feishu message poll" cmd /k "cd /d %~dp0 && call windows-start-poll.bat"
```

小白解释：

- `cd /d "%~dp0"`：进入 bat 文件所在目录。
- `start "窗口名" cmd /k "命令"`：打开一个新 CMD 窗口并保持窗口不关闭。
- `windows-start-sync-rules.bat`：启动规则同步。
- `windows-start-poll.bat`：启动消息转发。

### 15.3 当前脚本的局限

当前 `.bat` 脚本比较轻量。

它没有在脚本里主动检查：

- 是否安装 Node.js。
- 是否安装 npm。
- 是否存在 `.env`。
- 是否已经执行 `npm install`。

测试文件里已经写了这类预期，但当前脚本还没实现。

这也是 `npm test` 当前失败的原因之一。

## 16. 运行时会生成哪些文件

项目运行后会生成或更新：

| 文件 | 谁生成 | 作用 | 是否公开 |
|---|---|---|---|
| `rules.json` | `sync-rules` | 客服账号到接收人的映射 | 不公开 |
| `.state/poll-state.json` | `poll` | 已处理消息 ID，防止重复转发 | 不公开 |
| `.state/send-records.jsonl` | `poll` | 每次发送成功或失败记录 | 不公开 |
| `node_modules/` | `npm install` | 第三方依赖 | 不公开 |

这些都在 `.gitignore` 里被忽略。

如果公开到 GitHub，应该只公开：

```text
.env.example
rules.example.json
message-template.json
源码和文档
```

## 17. 测试文件讲解

项目使用 Node.js 内置测试框架：

```bash
npm test
```

实际执行：

```bash
node --test
```

### 17.1 `src/message-routing.test.js`

这个文件测试消息解析。

覆盖三件事：

| 测试 | 证明什么 |
|---|---|
| 从 `客服账号：示例客服` 提取客服名 | 主格式可用 |
| 兼容历史 `店铺名:客服名` 格式 | 老消息格式仍可识别 |
| `buildForwardText` 返回原文 | 当前确实是原话转发 |

这类测试非常重要，因为客服名解析错了，就会直接导致找不到接收人。

### 17.2 `src/send-records.test.js`

这个文件测试发送记录。

它想覆盖：

| 测试 | 目的 |
|---|---|
| 成功记录 | 确认能记录接收人和飞书返回的消息 ID |
| 失败记录 | 确认能记录错误码和错误信息 |
| 追加、读取、限制数量、格式化 | 确认 JSONL 记录能被查看 |
| 空文件初始化 | 确认没有发送记录时也能创建文件 |

但当前它引用了：

```js
ensureSendRecordsFile
```

而当前 `src/send-records.js` 没有导出这个函数。

所以当前全量测试会失败。

### 17.3 `src/windows-scripts.test.js`

这个文件测试 Windows 脚本预期。

它希望：

- `windows-start-all.bat` 调 worker 脚本时对路径加引号。
- worker 脚本检查 `node`、`npm`、`.env`、`node_modules` 是否存在。
- 缺少前置条件时窗口保持打开。

但当前 `.bat` 文件还没有实现这些检查。

所以当前全量测试也会失败。

### 17.4 当前测试状态要如实理解

当前 `npm test` 不是全绿。

这不代表核心业务文档不能写，也不代表所有代码都不能运行。

它代表：

```text
代码、测试、脚本之间有一部分预期没有对齐。
```

后续应该二选一：

1. 补代码和脚本，让它们满足测试。
2. 如果测试预期已经过时，就更新测试。

不要在没有修复前对外说“全量测试通过”。

## 18. 按需查阅：我想改某件事，应该看哪里

### 18.1 想新增客服

看：

```text
飞书多维表格
BASE_RULES_GUIDE.md
```

操作：

1. 新增一行。
2. 填 `客服名称`。
3. 在 `接收人` 里选择人员。
4. `是否启用` 留空或填启用值。
5. 等待默认最多 60 秒。

不要手动改 `rules.json`。

### 18.2 想修改客服接收人

看：

```text
飞书多维表格
```

直接修改那一行的 `接收人` 字段。

`sync-rules` 下一轮会覆盖 `rules.json`。

### 18.3 想改客服账号识别规则

看：

```text
src/message-routing.js
src/message-routing.test.js
```

重点函数：

| 函数 | 作用 |
|---|---|
| `contentToText` | 把飞书消息体转成文本 |
| `parseKeyValueLine` | 按冒号拆字段名和值 |
| `extractServiceInfo` | 找客服账号 |
| `extractServiceName` | 对外返回客服名 |

改完后至少跑：

```bash
node --test src/message-routing.test.js
```

### 18.4 想改发送给客服的内容

看：

```text
src/message-routing.js
```

重点函数：

```js
buildForwardText(variables)
```

当前是：

```text
返回原文
```

如果以后要加固定前缀、补充说明、改格式，应该从这里改，并同步测试。

### 18.5 想查看发送是否成功

看：

```text
.state/send-records.jsonl
```

推荐用命令：

```bash
npm run send-log
```

看最近 50 条：

```bash
npm run send-log -- --limit=50
```

重点看：

| 列 | 怎么理解 |
|---|---|
| 状态 | `success` 是发送接口成功，`failed` 是发送接口失败 |
| 客服 | 解析出来的客服账号 |
| 接收人 | 多维表格里的人 |
| 错误 | 失败时的原因 |

### 18.6 想提升稳定性

当前方案跑在 Windows 电脑上，需要：

```text
电脑不睡眠
网络稳定
两个窗口保持打开
```

更稳定的下一步是部署到服务器。

服务器上的本质命令还是：

```bash
npm install
npm run sync-rules
npm run poll
```

区别是服务器可以 24 小时在线，并且可以配合进程守护工具自动重启。

## 19. 常见报错和排查

### 19.1 `Missing required env: TARGET_CHAT_ID`

含义：

```text
程序不知道要读取哪个飞书群。
```

检查：

```env
TARGET_CHAT_ID=oc_xxxxxxxxxxxxx
```

### 19.2 `Missing required env: RULES_BASE_APP_TOKEN`

含义：

```text
规则同步程序不知道要读取哪个多维表格。
```

检查：

```env
RULES_BASE_APP_TOKEN=appxxxxxxxxxx
RULES_BASE_TABLE_ID=tblxxxxxxxxxx
```

### 19.3 `WrongViewId`

含义：

```text
RULES_BASE_VIEW_ID 填错了。
```

处理建议：

```env
RULES_BASE_VIEW_ID=
```

先留空，读取整张表。

### 19.4 群里有消息但没有私聊

按顺序排查：

1. `Feishu message poll` 窗口是否还开着。
2. `.env` 里的 `TARGET_CHAT_ID` 是否是目标群。
3. `.env` 里的 `SOURCE_APP_ID` 是否是群自定义机器人的 app_id。
4. 告警文本里是否真的有 `客服账号：xxx`。
5. 多维表格里的 `客服名称` 是否和消息里的名字完全一致。
6. `rules.json` 是否已经同步出这个客服。
7. 自建应用机器人是否有给该人员发私聊的权限。
8. `npm run send-log` 是否有失败记录。

### 19.5 修改多维表格后没生效

可能原因：

| 原因 | 怎么看 |
|---|---|
| `sync-rules` 窗口没开 | 看有没有 `Feishu rules sync` 窗口 |
| 还没到同步时间 | 默认最多等 60 秒 |
| 字段名不匹配 | 检查字段是否叫 `客服名称`、`接收人`、`是否启用` |
| 接收人为空 | 同步日志可能有 missing receiver warning |
| 是否启用被关闭 | 检查该行启用字段 |

### 19.6 重复发送

先检查：

```text
.state/poll-state.json
```

是否被删除或重置过。

默认 `PROCESS_EXISTING_MESSAGES=false` 可以降低首次启动转发历史消息的风险。

如果手动删除 `.state/`，程序会重新建立状态。

### 19.7 修改 `message-template.json` 没效果

这是正常的。

当前程序不读取 `message-template.json`。

要改发送内容，请改：

```text
src/message-routing.js
```

里的：

```text
buildForwardText
```

## 20. 安全和脱敏

这个项目很容易泄露敏感信息，所以这一节非常重要。

### 20.1 绝对不要公开的文件

| 文件 | 为什么不能公开 |
|---|---|
| `.env` | 包含 App Secret、群 ID、多维表格 ID |
| `rules.json` | 包含人员 `open_id` |
| `.state/` | 包含消息 ID、发送记录、人员 ID、业务摘要 |
| `node_modules/` | 依赖目录，不需要公开 |
| 压缩包里的真实部署包 | 可能夹带真实配置或运行状态 |

### 20.2 公开教程里只能写占位符

可以写：

```env
FEISHU_APP_ID=cli_xxxxxxxxxxxxx
FEISHU_APP_SECRET=<APP_SECRET>
TARGET_CHAT_ID=oc_xxxxxxxxxxxxx
RULES_BASE_APP_TOKEN=appxxxxxxxxxx
RULES_BASE_TABLE_ID=tblxxxxxxxxxx
```

不能写：

```text
真实 App Secret
真实 webhook
真实 open_id
真实 chat_id
真实 app_token
真实 table_id
真实客户名
真实员工名
真实内部项目名
```

### 20.3 如果已经泄露怎么办

| 泄露内容 | 处理方式 |
|---|---|
| `FEISHU_APP_SECRET` | 到飞书开放平台重置应用密钥 |
| webhook 地址 | 重新生成或更换群机器人 webhook |
| `rules.json` | 删除公开记录，重新生成规则文件 |
| `.state/send-records.jsonl` | 删除公开记录，检查是否暴露人员和业务信息 |

## 21. 当前真实验证状态

本教程重写时，按计划记录当前真实状态。

### 21.1 文档中涉及的关键命令

| 命令 | 当前存在 |
|---|---|
| `npm run poll` | 是 |
| `npm run sync-rules` | 是 |
| `npm run send-log` | 是 |
| `npm test` | 是 |

### 21.2 文档中涉及的关键文件

| 文件 | 当前存在 |
|---|---|
| `src/poll-and-forward.js` | 是 |
| `src/sync-rules-from-base.js` | 是 |
| `src/message-routing.js` | 是 |
| `src/send-records.js` | 是 |
| `src/show-send-records.js` | 是 |
| `windows-start-all.bat` | 是 |
| `.state/send-records.jsonl` | 运行后生成或更新 |
| `rules.json` | 规则同步后生成或更新 |

### 21.3 全量测试当前不是全绿

当前 `npm test` 的已知失败点：

1. `src/send-records.test.js` 引用了 `ensureSendRecordsFile`，但当前 `src/send-records.js` 没有导出这个函数。
2. `src/windows-scripts.test.js` 期望 Windows 脚本包含更完整的路径引用和前置检查，但当前 `.bat` 文件尚未实现这些逻辑。

这两个问题应该作为后续技术债处理。

建议修复路径：

| 问题 | 可选处理 |
|---|---|
| `ensureSendRecordsFile` 缺失 | 补回函数并导出，或删除/更新对应测试 |
| Windows 脚本测试失败 | 增强 `.bat` 脚本，或确认测试预期过时后调整测试 |

## 22. 从零运行一遍应该怎么做

### 22.1 Windows 首次部署

1. 安装 Node.js LTS。
2. 把整个项目复制到 Windows，例如：

```text
C:\feishu-alert-forwarder
```

3. 在项目目录安装依赖：

```bat
cd /d C:\feishu-alert-forwarder
npm install
```

4. 复制配置模板：

```text
.env.example -> .env
```

5. 填写真实配置。
6. 双击：

```text
windows-start-all.bat
```

### 22.2 macOS 或服务器运行

进入项目目录：

```bash
npm install
```

开两个终端。

终端 1：

```bash
npm run sync-rules
```

终端 2：

```bash
npm run poll
```

查看发送记录：

```bash
npm run send-log
```

## 23. 你真正需要记住的核心链路

如果只记一张图，就记这个：

```mermaid
flowchart TD
    A["多维表格维护客服规则"] --> B["sync-rules 生成 rules.json"]
    C["外部系统发告警到群机器人"] --> D["目标群出现机器人消息"]
    D --> E["poll 每 5 秒读取群消息"]
    E --> F["message-routing 解析客服账号"]
    F --> G["查 rules.json 找接收人"]
    G --> H["自建应用机器人私聊发送"]
    H --> I["send-records 写发送记录"]
```

这个项目的核心不是“写很多代码”，而是把几个系统之间的边界理清：

| 系统 | 负责什么 |
|---|---|
| 外部系统 | 产生告警 |
| 飞书群自定义机器人 | 把告警放进群 |
| 飞书自建应用机器人 | 读群、读表、发私聊 |
| 多维表格 | 让业务人员维护分发规则 |
| 本地 Node.js 程序 | 把这些步骤串起来 |

## 24. 后续升级方向

| 方向 | 价值 | 代价 |
|---|---|---|
| 修复当前测试失败 | 让代码和测试重新对齐，便于后续迭代 | 需要改测试或补实现 |
| 增强 Windows 脚本前置检查 | 小白部署时更不容易一闪而过 | 需要改 `.bat` 并测试 |
| 部署到服务器 | 不依赖本地电脑开机 | 需要服务器、进程守护、日志管理 |
| 增加失败重试 | 飞书接口偶发失败时更稳 | 需要设计重试次数和重复发送控制 |
| 增加管理员告警 | 转发失败时主动通知管理员 | 需要额外通知渠道 |
| 接入事件回调 | 后续可追踪客服是否回复或确认 | 需要新的事件接收服务和权限配置 |

## 25. 最后一遍小白总结

这个项目可以这样理解：

```text
规则从多维表格来。
消息从飞书群里来。
客服名从消息文本里解析出来。
接收人从 rules.json 里查出来。
私聊由自建应用机器人发出去。
发送结果写进 .state/send-records.jsonl。
```

日常你主要维护：

| 你想做什么 | 去哪里 |
|---|---|
| 新增或修改客服对应关系 | 飞书多维表格 |
| 启动自动分发 | `windows-start-all.bat` |
| 查看发送结果 | `npm run send-log` |
| 改客服识别规则 | `src/message-routing.js` |
| 改发送内容 | `buildForwardText` |
| 排查安全发布 | `SECURITY.md` 和本文安全章节 |

真正危险的地方不是代码本身，而是敏感信息泄露。

所以每次公开发布、上传 GitHub、写公众号或发截图前，都要先检查：

```text
.env 没有公开
rules.json 没有公开
.state/ 没有公开
真实 webhook 没有出现
真实 open_id/chat_id/app_token/table_id 没有出现
真实人员和客户信息没有出现
```
