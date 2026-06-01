import fs from "node:fs";
import path from "node:path";

export const defaultSendRecordsFile = path.join(".state", "send-records.jsonl");

export function maskIdentifier(value) {
  const text = String(value || "");
  if (!text) return "";
  if (text.length <= 8) return `${text.slice(0, 2)}...${text.slice(-2)}`;
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

export function getSendRecordsFileStatus(file) {
  const absolutePath = path.resolve(file);

  try {
    const stat = fs.statSync(file);
    return {
      path: file,
      absolute_path: absolutePath,
      exists: true,
      size: stat.size,
      mtime: stat.mtime.toISOString(),
    };
  } catch {
    return {
      path: file,
      absolute_path: absolutePath,
      exists: false,
      size: 0,
      mtime: "",
    };
  }
}

export function ensureSendRecordsFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, "");
  return getSendRecordsFileStatus(file);
}

export function getSentMessageId(response) {
  return response?.data?.message_id || response?.data?.message?.message_id || "";
}

function getErrorCode(error, response) {
  return error?.code ?? response?.code ?? "";
}

function getErrorMessage(error, response) {
  return error?.message || response?.msg || "";
}

function previewText(text) {
  return String(text || "").replace(/\s+/g, " ").slice(0, 160);
}

function normalizeDeliveryStatus({ deliveryStatus, delivery_status, status }) {
  return deliveryStatus || delivery_status || status || "";
}

function legacyStatus(deliveryStatus) {
  if (deliveryStatus === "matched_no_receiver") return "skipped";
  if (deliveryStatus === "send_api_failed" || deliveryStatus === "record_write_failed") return "failed";
  if (deliveryStatus === "send_verify_failed") return "verify_failed";
  return deliveryStatus ? "success" : "";
}

function getVerifyCode(verifyError, verifyResponse) {
  return verifyError?.code ?? verifyResponse?.code ?? "";
}

function getVerifyMessage(verifyError, verifyResponse) {
  if (verifyError?.message) return verifyError.message;
  if (verifyResponse?.code === 0) return "message.get success";
  return verifyResponse?.msg || "";
}

export function buildSendRecord({
  variables,
  receiver,
  deliveryStatus,
  delivery_status,
  status,
  response,
  error,
  verifyResponse,
  verifyError,
  sentAt = new Date().toISOString(),
}) {
  const finalDeliveryStatus = normalizeDeliveryStatus({ deliveryStatus, delivery_status, status });
  const receiveId = receiver?.receive_id || "";

  return {
    event: "send_record",
    sent_at: sentAt,
    status: legacyStatus(finalDeliveryStatus),
    delivery_status: finalDeliveryStatus,
    service_name: variables?.service_name || "",
    receiver_name: receiver?.name || "",
    receive_id_type: receiver?.receive_id_type || "",
    receive_id_masked: maskIdentifier(receiveId),
    source_message_id: variables?.message_id || "",
    source_create_time: variables?.create_datetime || variables?.create_time || "",
    sent_message_id: getSentMessageId(response),
    error_code: finalDeliveryStatus === "send_api_failed" ? getErrorCode(error, response) : "",
    error_message: finalDeliveryStatus === "send_api_failed" ? getErrorMessage(error, response) : "",
    verify_code: getVerifyCode(verifyError, verifyResponse),
    verify_message: getVerifyMessage(verifyError, verifyResponse),
    content_preview: previewText(variables?.message_text),
  };
}

export function writeSendRecord(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  return getSendRecordsFileStatus(file);
}

export function readSendRecords(file, { limit = 20 } = {}) {
  if (!fs.existsSync(file)) return [];

  const records = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  if (!Number.isFinite(limit) || limit <= 0) return records;
  return records.slice(-limit);
}

function cell(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "/");
}

export function formatSendRecords(records) {
  if (!records.length) return "暂无发送记录。";

  const lines = [
    "发送时间 | 状态 | 客服 | 接收人 | 接收ID | 源消息 | 发出消息 | 发送错误 | 核验",
    "--- | --- | --- | --- | --- | --- | --- | --- | ---",
  ];

  for (const record of records) {
    lines.push([
      record.sent_at,
      record.delivery_status || record.status,
      record.service_name,
      record.receiver_name,
      record.receive_id_masked || maskIdentifier(record.receive_id),
      record.source_message_id,
      record.sent_message_id,
      record.error_message,
      record.verify_message,
    ].map(cell).join(" | "));
  }

  return lines.join("\n");
}

function formatFileStatus(status) {
  return [
    `记录文件: ${status.absolute_path}`,
    `存在: ${status.exists ? "是" : "否"}`,
    `大小: ${status.size}`,
    `最后修改: ${status.mtime || "-"}`,
  ].join("\n");
}

export function formatSendRecordsReport(file, { limit = 20 } = {}) {
  const status = getSendRecordsFileStatus(file);
  const records = readSendRecords(file, { limit });

  return [
    formatFileStatus(status),
    "",
    formatSendRecords(records),
  ].join("\n");
}
