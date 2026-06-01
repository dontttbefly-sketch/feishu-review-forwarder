# 安全说明

这个项目可能在本地运行时生成或保存飞书密钥、群 ID、人员 open_id、消息处理状态等敏感信息。

请不要提交以下文件：

```text
.env
.state/
rules.json
node_modules/
```

公开仓库只保留：

```text
.env.example
rules.example.json
message-template.json
```

如果 `FEISHU_APP_SECRET` 已经泄露，请立即到飞书开放平台重置应用密钥。

如果 `rules.json` 已经泄露，里面可能包含人员 `open_id`，建议删除公开记录并重新生成规则文件。

`.state/send-records.jsonl` 会记录发送给哪个用户、是否成功、错误原因和消息摘要，可能包含人员 `open_id` 和业务信息，也不要公开发布。
