import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAdminNotificationText,
  getAdminReceiverFromEnv,
  sendAdminNotification,
} from "./admin-notifications.js";
import { maskIdentifier } from "./send-records.js";

const fullOpenId = "ou_admin_secret_open_id";

function adminReceiver(overrides = {}) {
  return {
    name: "测试管理员",
    receive_id_type: "open_id",
    receive_id: fullOpenId,
    ...overrides,
  };
}

function logger() {
  const entries = [];
  return {
    entries,
    log(value) {
      entries.push({ level: "log", value });
    },
    error(value) {
      entries.push({ level: "error", value });
    },
  };
}

test("returns admin receiver from environment", () => {
  const receiver = getAdminReceiverFromEnv({
    ADMIN_NOTIFY_NAME: "测试管理员",
    ADMIN_NOTIFY_OPEN_ID: fullOpenId,
  });

  assert.equal(receiver.name, "测试管理员");
  assert.equal(receiver.receive_id_type, "open_id");
  assert.equal(receiver.receive_id, fullOpenId);
});

test("returns a copy of the environment admin receiver", () => {
  const env = {
    ADMIN_NOTIFY_NAME: "测试管理员",
    ADMIN_NOTIFY_OPEN_ID: fullOpenId,
  };
  const first = getAdminReceiverFromEnv(env);
  first.name = "被修改";

  const second = getAdminReceiverFromEnv(env);
  assert.equal(second.name, "测试管理员");
});

test("returns null when admin open_id is missing", () => {
  assert.equal(getAdminReceiverFromEnv({ ADMIN_NOTIFY_NAME: "测试管理员" }), null);
});

test("builds short Chinese success notification text", () => {
  const text = buildAdminNotificationText({
    deliveryStatus: "send_confirmed",
    serviceName: "贝贝",
    receiverName: "王雅萱",
  });

  assert.match(text, /发送完毕/);
  assert.match(text, /状态：已确认发送成功/);
  assert.match(text, /客服：贝贝/);
  assert.match(text, /接收人：王雅萱/);
});

test("builds targeted failure notification text for each failure status", () => {
  const cases = [
    ["matched_no_receiver", "问题定位：已识别到客服，但 rules.json 没有匹配到接收人。", "下一步：检查规则表是否有该客服、是否启用、接收人是否为人员字段，并重新运行 npm run sync-rules。"],
    ["send_api_failed", "问题定位：已匹配接收人，但调用飞书 message.create 失败。", "下一步：查看 poll 窗口 error_code/error_message，重点检查应用权限、open_id、应用可用范围。"],
    ["send_verify_failed", "问题定位：飞书发送接口已返回消息 ID，但 message.get 二次查询失败。", "下一步：查看 verify_code/verify_message，检查消息读取权限或飞书接口返回。"],
    ["record_write_failed", "问题定位：发送链路已执行，但 .state/send-records.jsonl 写入失败。", "下一步：检查文件路径、目录权限、文件是否被占用。"],
  ];

  for (const [deliveryStatus, problem, nextStep] of cases) {
    const text = buildAdminNotificationText({
      deliveryStatus,
      serviceName: "贝贝",
      receiverName: deliveryStatus === "matched_no_receiver" ? "" : "王雅萱",
    });

    assert.match(text, /发送异常/);
    assert.match(text, new RegExp(problem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(text, new RegExp(nextStep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("admin notification text and logs do not expose the full open_id", async () => {
  const log = logger();
  const sent = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            sent.push(payload);
            return { code: 0, data: { message_id: "om_admin" } };
          },
        },
      },
    },
  };

  const summary = {
    deliveryStatus: "send_confirmed",
    serviceName: "贝贝",
    receiverName: "王雅萱",
  };

  const text = buildAdminNotificationText(summary);
  await sendAdminNotification({
    client,
    adminReceiver: adminReceiver(),
    summary,
    log,
  });

  assert.equal(sent.length, 1);
  assert.doesNotMatch(text, new RegExp(fullOpenId));
  assert.doesNotMatch(JSON.stringify(log.entries), new RegExp(fullOpenId));
  assert.match(JSON.stringify(log.entries), /ou_a\.\.\.n_id/);
});

test("admin notification failure log redacts full open_id from error messages", async () => {
  const log = logger();
  const client = {
    im: {
      v1: {
        message: {
          async create() {
            return { code: 999, msg: `bad receiver ${fullOpenId}` };
          },
        },
      },
    },
  };

  await sendAdminNotification({
    client,
    adminReceiver: adminReceiver(),
    summary: {
      deliveryStatus: "send_confirmed",
      serviceName: "贝贝",
      receiverName: "王雅萱",
    },
    log,
  });

  assert.doesNotMatch(JSON.stringify(log.entries), new RegExp(fullOpenId));
  assert.match(JSON.stringify(log.entries), /ou_a\.\.\.n_id/);
});
