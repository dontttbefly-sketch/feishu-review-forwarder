import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSendRecord,
  ensureSendRecordsFile,
  formatSendRecords,
  formatSendRecordsReport,
  getSendRecordsFileStatus,
  readSendRecords,
  writeSendRecord,
} from "./send-records.js";

const variables = {
  service_name: "静静",
  message_id: "om_source",
  create_datetime: "2026-05-20 19:46:26",
  message_text: "【告警提醒】\n客服账号：静静",
};

const receiver = {
  name: "张三",
  receive_id_type: "open_id",
  receive_id: "ou_example",
};

test("builds a successful send record with receiver and sent message id", () => {
  const record = buildSendRecord({
    variables,
    receiver,
    deliveryStatus: "send_confirmed",
    response: { code: 0, data: { message_id: "om_sent" } },
    verifyResponse: { code: 0, data: { message: { message_id: "om_sent" } } },
    sentAt: "2026-05-21T10:00:00.000Z",
  });

  assert.equal(record.delivery_status, "send_confirmed");
  assert.equal(record.service_name, "静静");
  assert.equal(record.receiver_name, "张三");
  assert.equal(record.receive_id_type, "open_id");
  assert.equal(record.receive_id_masked, "ou_e...mple");
  assert.equal(record.source_message_id, "om_source");
  assert.equal(record.sent_message_id, "om_sent");
  assert.equal(record.error_message, "");
  assert.equal(record.verify_code, 0);
  assert.equal(record.verify_message, "message.get success");
});

test("builds a failed send record with error details", () => {
  const error = new Error("message.create failed: 999 no permission");
  error.code = 999;

  const record = buildSendRecord({
    variables,
    receiver,
    deliveryStatus: "send_api_failed",
    error,
    sentAt: "2026-05-21T10:01:00.000Z",
  });

  assert.equal(record.delivery_status, "send_api_failed");
  assert.equal(record.error_code, 999);
  assert.equal(record.error_message, "message.create failed: 999 no permission");
});

test("builds send verification failure and no-receiver records", () => {
  const verifyFailed = buildSendRecord({
    variables,
    receiver,
    deliveryStatus: "send_verify_failed",
    response: { code: 0, data: { message_id: "om_sent" } },
    verifyResponse: { code: 999, msg: "not found" },
    sentAt: "2026-05-21T10:02:00.000Z",
  });

  assert.equal(verifyFailed.delivery_status, "send_verify_failed");
  assert.equal(verifyFailed.sent_message_id, "om_sent");
  assert.equal(verifyFailed.verify_code, 999);
  assert.equal(verifyFailed.verify_message, "not found");

  const noReceiver = buildSendRecord({
    variables,
    deliveryStatus: "matched_no_receiver",
    sentAt: "2026-05-21T10:03:00.000Z",
  });

  assert.equal(noReceiver.delivery_status, "matched_no_receiver");
  assert.equal(noReceiver.receiver_name, "");
  assert.equal(noReceiver.sent_message_id, "");
});

test("appends, reads, limits, and formats send records", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-records-"));
  const file = path.join(dir, "send-records.jsonl");

  const firstStatus = writeSendRecord(file, buildSendRecord({ variables, receiver, deliveryStatus: "send_confirmed", sentAt: "2026-05-21T10:00:00.000Z" }));
  const secondStatus = writeSendRecord(file, buildSendRecord({ variables, receiver, deliveryStatus: "send_api_failed", error: new Error("boom"), sentAt: "2026-05-21T10:01:00.000Z" }));

  assert.equal(firstStatus.exists, true);
  assert.equal(secondStatus.exists, true);
  assert.ok(secondStatus.size > firstStatus.size);
  assert.match(secondStatus.absolute_path, /send-records\.jsonl$/);

  const records = readSendRecords(file, { limit: 1 });
  assert.equal(records.length, 1);
  assert.equal(records[0].delivery_status, "send_api_failed");

  const output = formatSendRecords(records);
  assert.match(output, /状态/);
  assert.match(output, /send_api_failed/);
  assert.match(output, /张三/);
  assert.doesNotMatch(output, /ou_example/);
  assert.match(output, /boom/);

  const report = formatSendRecordsReport(file, { limit: 1 });
  assert.match(report, /记录文件/);
  assert.match(report, /send-records\.jsonl/);
});

test("ensures send records file exists before any send happened", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "send-records-empty-"));
  const file = path.join(dir, "nested", "send-records.jsonl");

  ensureSendRecordsFile(file);

  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.readFileSync(file, "utf8"), "");

  const status = getSendRecordsFileStatus(file);
  assert.equal(status.exists, true);
  assert.equal(status.size, 0);
  assert.match(status.absolute_path, /send-records\.jsonl$/);
});
