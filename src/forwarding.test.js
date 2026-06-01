import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { processCustomBotMessage } from "./forwarding.js";
import { readSendRecords } from "./send-records.js";

const alertText = [
  "【告警提醒】",
  "告警时间：2026-05-20 19:46:26",
  "客服账号：示例客服",
].join("\n");

function message(content = alertText) {
  return {
    message_id: "om_source",
    create_time: 1779277586000,
    body: {
      content: JSON.stringify({ text: content }),
    },
  };
}

function rules(receiver) {
  return {
    customer_service_map: {
      示例客服: receiver,
    },
  };
}

function receiver(overrides = {}) {
  return {
    name: "示例接收人",
    receive_id_type: "open_id",
    receive_id: "ou_example",
    ...overrides,
  };
}

function adminReceiver(overrides = {}) {
  return {
    name: "测试管理员",
    receive_id_type: "open_id",
    receive_id: "ou_admin_secret_open_id",
    ...overrides,
  };
}

function tmpRecordsFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "forwarding-")), "send-records.jsonl");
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

test("records send_confirmed when create and message.get both succeed", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();
  const client = {
    im: {
      v1: {
        message: {
          async create() {
            return { code: 0, data: { message_id: "om_sent" } };
          },
          async get(payload) {
            assert.equal(payload.path.message_id, "om_sent");
            return { code: 0, data: { message: { message_id: "om_sent" } } };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log,
  });

  assert.deepEqual(result.delivery_statuses, ["send_confirmed"]);
  const records = readSendRecords(sendRecordsFile);
  assert.equal(records[0].delivery_status, "send_confirmed");
  assert.equal(records[0].sent_message_id, "om_sent");
  assert.equal(log.entries.some((entry) => entry.value?.event === "message_send_confirmed"), true);
  assert.equal(log.entries.some((entry) => entry.value?.event === "send_record_written"), true);
});

test("records send_verify_failed when create succeeds but message.get fails", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();
  const client = {
    im: {
      v1: {
        message: {
          async create() {
            return { code: 0, data: { message_id: "om_sent" } };
          },
          async get() {
            return { code: 999, msg: "message not found" };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log,
  });

  assert.deepEqual(result.delivery_statuses, ["send_verify_failed"]);
  const records = readSendRecords(sendRecordsFile);
  assert.equal(records[0].delivery_status, "send_verify_failed");
  assert.equal(records[0].verify_code, 999);
  assert.equal(records[0].verify_message, "message not found");
});

test("records send_api_failed when message.create fails", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();
  const client = {
    im: {
      v1: {
        message: {
          async create() {
            return { code: 999, msg: "no permission" };
          },
          async get() {
            throw new Error("should not verify failed sends");
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log,
  });

  assert.deepEqual(result.delivery_statuses, ["send_api_failed"]);
  const records = readSendRecords(sendRecordsFile);
  assert.equal(records[0].delivery_status, "send_api_failed");
  assert.equal(records[0].error_code, 999);
  assert.match(records[0].error_message, /no permission/);
});

test("records matched_no_receiver when service has no routing rule", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();

  const result = await processCustomBotMessage({
    message: message(),
    rules: { customer_service_map: {} },
    client: {},
    sendRecordsFile,
    log,
  });

  assert.deepEqual(result.delivery_statuses, ["matched_no_receiver"]);
  const records = readSendRecords(sendRecordsFile);
  assert.equal(records[0].delivery_status, "matched_no_receiver");
  assert.equal(records[0].service_name, "示例客服");
  assert.equal(log.entries.some((entry) => entry.value?.event === "send_record_written"), true);
});

test("logs send_record_write_failed when record file cannot be written", async () => {
  const sendRecordsFile = fs.mkdtempSync(path.join(os.tmpdir(), "forwarding-record-dir-"));
  const log = logger();

  const result = await processCustomBotMessage({
    message: message(),
    rules: { customer_service_map: {} },
    client: {},
    sendRecordsFile,
    log,
  });

  assert.deepEqual(result.delivery_statuses, ["matched_no_receiver"]);
  const failure = log.entries.find((entry) => entry.value?.event === "send_record_write_failed");
  assert.equal(failure?.level, "error");
  assert.equal(failure.value.delivery_status, "matched_no_receiver");
  assert.match(failure.value.error_message, /EISDIR|illegal operation|operation not permitted/i);
});

test("sends admin success notification after send_confirmed", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();
  const createCalls = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            createCalls.push(payload);
            if (payload.data.receive_id === "ou_example") {
              return { code: 0, data: { message_id: "om_sent" } };
            }
            return { code: 0, data: { message_id: "om_admin" } };
          },
          async get() {
            return { code: 0, data: { message: { message_id: "om_sent" } } };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log,
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["send_confirmed"]);
  const adminCall = createCalls.find((call) => call.data.receive_id === "ou_admin_secret_open_id");
  assert.ok(adminCall);
  const adminText = JSON.parse(adminCall.data.content).text;
  assert.match(adminText, /发送完毕/);
  assert.match(adminText, /状态：已确认发送成功/);
  assert.match(adminText, /客服：示例客服/);
  assert.match(adminText, /接收人：示例接收人/);
});

test("sends admin failure notification after matched_no_receiver", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const createCalls = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            createCalls.push(payload);
            return { code: 0, data: { message_id: "om_admin" } };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: { customer_service_map: {} },
    client,
    sendRecordsFile,
    log: logger(),
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["matched_no_receiver"]);
  assert.equal(createCalls.length, 1);
  const adminText = JSON.parse(createCalls[0].data.content).text;
  assert.match(adminText, /发送异常/);
  assert.match(adminText, /状态：未发送/);
  assert.match(adminText, /接收人：未匹配/);
  assert.match(adminText, /rules\.json 没有匹配到接收人/);
});

test("sends admin failure notification after send_api_failed", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const createCalls = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            createCalls.push(payload);
            if (payload.data.receive_id === "ou_example") {
              return { code: 999, msg: "no permission" };
            }
            return { code: 0, data: { message_id: "om_admin" } };
          },
          async get() {
            throw new Error("should not verify failed sends");
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log: logger(),
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["send_api_failed"]);
  const adminCall = createCalls.find((call) => call.data.receive_id === "ou_admin_secret_open_id");
  const adminText = JSON.parse(adminCall.data.content).text;
  assert.match(adminText, /状态：飞书发送接口失败/);
  assert.match(adminText, /message\.create 失败/);
});

test("sends admin failure notification after send_verify_failed", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const createCalls = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            createCalls.push(payload);
            if (payload.data.receive_id === "ou_example") {
              return { code: 0, data: { message_id: "om_sent" } };
            }
            return { code: 0, data: { message_id: "om_admin" } };
          },
          async get() {
            return { code: 999, msg: "message not found" };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log: logger(),
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["send_verify_failed"]);
  const adminCall = createCalls.find((call) => call.data.receive_id === "ou_admin_secret_open_id");
  const adminText = JSON.parse(adminCall.data.content).text;
  assert.match(adminText, /状态：发送后核验失败/);
  assert.match(adminText, /message\.get 二次查询失败/);
});

test("sends record_write_failed admin notification without changing original status", async () => {
  const sendRecordsFile = fs.mkdtempSync(path.join(os.tmpdir(), "forwarding-record-dir-admin-"));
  const createCalls = [];
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            createCalls.push(payload);
            return { code: 0, data: { message_id: "om_admin" } };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: { customer_service_map: {} },
    client,
    sendRecordsFile,
    log: logger(),
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["matched_no_receiver"]);
  const adminTexts = createCalls.map((call) => JSON.parse(call.data.content).text);
  assert.equal(adminTexts.some((text) => /状态：本地记录写入失败/.test(text)), true);
});

test("admin notification failure is logged and does not change business result", async () => {
  const sendRecordsFile = tmpRecordsFile();
  const log = logger();
  const client = {
    im: {
      v1: {
        message: {
          async create(payload) {
            if (payload.data.receive_id === "ou_example") {
              return { code: 0, data: { message_id: "om_sent" } };
            }
            return { code: 999, msg: "admin no permission" };
          },
          async get() {
            return { code: 0, data: { message: { message_id: "om_sent" } } };
          },
        },
      },
    },
  };

  const result = await processCustomBotMessage({
    message: message(),
    rules: rules(receiver()),
    client,
    sendRecordsFile,
    log,
    adminNotifyEnabled: true,
    adminReceiver: adminReceiver(),
  });

  assert.deepEqual(result.delivery_statuses, ["send_confirmed"]);
  assert.equal(result.has_send_api_failed, false);
  const adminFailure = log.entries.find((entry) => entry.value?.event === "admin_notification_failed");
  assert.equal(adminFailure?.level, "error");
  assert.equal(adminFailure.value.error_code, 999);
  assert.doesNotMatch(JSON.stringify(log.entries), /ou_admin_secret_open_id/);
});
