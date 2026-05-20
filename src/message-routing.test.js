import test from "node:test";
import assert from "node:assert/strict";
import {
  buildForwardText,
  extractMessageVariables,
  extractServiceName,
} from "./message-routing.js";

const alertText = [
  "【告警提醒】",
  "告警时间：2026-05-20 19:46:26",
  "买家最新订单：",
  "客服账号：静静",
  "查看告警聊天详情：https://example.com/alert-detail?shortCode=example",
].join("\n");

test("extracts customer service name from alert account field", () => {
  assert.equal(extractServiceName(alertText), "静静");
});

test("keeps supporting legacy store service line format", () => {
  assert.equal(extractServiceName("图拉斯旗舰店:图小静\n评分：5"), "图小静");
});

test("builds forwarded message as the original text only", () => {
  const variables = extractMessageVariables({ message_id: "om_xxx", create_time: 1779277586000 }, alertText);

  assert.equal(buildForwardText(variables), alertText);
});
