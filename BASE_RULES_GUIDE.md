# 用多维表格维护分发规则

以后你只改多维表格，程序会自动同步生成 `rules.json`。
正式流程不需要在 `.env` 里填写个人 `open_id`；接收人来自多维表格的人员字段。

## 表格字段

建议建一张多维表格，表名随意，字段固定为：

| 字段名 | 类型 | 示例 | 说明 |
|---|---|---|---|
| 客服名称 | 文本 | 静静 | 告警消息里 `客服账号：` 后面的名字，必须完全一致 |
| 接收人 | 人员 | 张三 | 选择飞书人员，不用手填 open_id |
| 是否启用 | 复选框/单选/文本 | 是 | 为空也视为启用 |
`接收人` 可以选一个人或多个人。

## `.env` 需要填

```bash
RULES_BASE_APP_TOKEN=多维表格 app_token
RULES_BASE_TABLE_ID=tbl_xxxxxxxxx
RULES_BASE_VIEW_ID=
RULES_SYNC_INTERVAL_MS=60000
```

`RULES_BASE_VIEW_ID` 可以先留空。如果你只想同步某个视图里的启用规则，再填视图 ID。
默认字段名就是 `客服名称`、`接收人`、`是否启用`，所以 `.env` 里通常不需要填写 `RULES_FIELD_SERVICE_NAME`、`RULES_FIELD_RECEIVER`、`RULES_FIELD_ENABLED`。Windows 上如果把这些中文字段名写进 `.env`，保存编码不对时可能会乱码。

## 怎么找 app_token 和 table_id

打开多维表格 URL，通常长这样：

```text
https://xxx.feishu.cn/base/appxxxxxxxxxx?table=tblxxxxxxxxxx&view=vewxxxxxxxxxx
```

对应：

```bash
RULES_BASE_APP_TOKEN=appxxxxxxxxxx
RULES_BASE_TABLE_ID=tblxxxxxxxxxx
RULES_BASE_VIEW_ID=vewxxxxxxxxxx
```

## 运行同步

只同步一次：

```bash
set -a
source .env
set +a
RULES_SYNC_INTERVAL_MS=0 npm run sync-rules
```

常驻自动同步：

```bash
set -a
source .env
set +a
npm run sync-rules
```

默认每 60 秒同步一次。

## 和转发器一起跑

需要两个进程：

```bash
npm run sync-rules
npm run poll
```

`sync-rules` 负责把多维表格同步成 `rules.json`，`poll` 负责读取群自定义机器人消息并按 `rules.json` 发送。
