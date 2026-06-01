import crypto from "node:crypto";
import {
  buildForwardText,
  contentToText,
  extractMessageVariables,
  extractServiceName,
} from "./message-routing.js";
import {
  buildSendRecord,
  getSentMessageId,
  getSendRecordsFileStatus,
  maskIdentifier,
  writeSendRecord,
} from "./send-records.js";
import { sendAdminNotification } from "./admin-notifications.js";

function emit(log, level, payload) {
  const sink = level === "error" ? log?.error : log?.log;
  if (!sink) return;

  if (Array.isArray(log?.entries)) {
    sink.call(log, payload);
    return;
  }

  sink.call(log, JSON.stringify(payload, null, 2));
}

export function buildUuid(messageId, receiveId) {
  return crypto
    .createHash("sha256")
    .update(`${messageId}:${receiveId}`)
    .digest("hex")
    .slice(0, 32);
}

export function getReceivers(rules, text) {
  const serviceName = extractServiceName(text);
  const receiver = rules.customer_service_map?.[serviceName];

  if (receiver) {
    return Array.isArray(receiver) ? receiver : [receiver];
  }

  return [];
}

async function sendText(client, receiveIdType, receiveId, text, uuidSeed) {
  const res = await client.im.v1.message.create({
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

  if (res.code !== 0) {
    const error = new Error(`message.create failed: ${res.code} ${res.msg}`);
    error.code = res.code;
    error.response = res;
    throw error;
  }

  return res;
}

async function verifySentMessage(client, sentMessageId) {
  if (!sentMessageId) {
    return {
      deliveryStatus: "send_api_accepted",
      verifyResponse: { code: "missing_sent_message_id", msg: "message.create success but no sent_message_id returned" },
    };
  }

  try {
    const verifyResponse = await client.im.v1.message.get({
      path: {
        message_id: sentMessageId,
      },
    });

    if (verifyResponse.code === 0) {
      return {
        deliveryStatus: "send_confirmed",
        verifyResponse,
      };
    }

    return {
      deliveryStatus: "send_verify_failed",
      verifyResponse,
    };
  } catch (verifyError) {
    return {
      deliveryStatus: "send_verify_failed",
      verifyError,
    };
  }
}

function recordSendAttempt(sendRecordsFile, record, log) {
  try {
    const fileStatus = writeSendRecord(sendRecordsFile, record);
    emit(log, "log", {
      event: "send_record_written",
      delivery_status: record.delivery_status,
      service_name: record.service_name,
      receiver_name: record.receiver_name,
      source_message_id: record.source_message_id,
      sent_message_id: record.sent_message_id,
      send_records_file: fileStatus.absolute_path,
      send_records_size: fileStatus.size,
      send_records_mtime: fileStatus.mtime,
    });
    return { ok: true, fileStatus };
  } catch (error) {
    const fileStatus = getSendRecordsFileStatus(sendRecordsFile);
    emit(log, "error", {
      event: "send_record_write_failed",
      delivery_status: record.delivery_status,
      service_name: record.service_name,
      receiver_name: record.receiver_name,
      source_message_id: record.source_message_id,
      sent_message_id: record.sent_message_id,
      send_records_file: fileStatus.absolute_path,
      send_records_exists: fileStatus.exists,
      send_records_size: fileStatus.size,
      error_message: error.message,
    });
    return { ok: false, error, fileStatus };
  }
}

function shouldNotifyDeliveryStatus(deliveryStatus) {
  return [
    "send_confirmed",
    "matched_no_receiver",
    "send_api_failed",
    "send_verify_failed",
  ].includes(deliveryStatus);
}

async function notifyAdmin({
  client,
  adminNotifyEnabled,
  adminReceiver,
  summary,
  log,
}) {
  if (!adminNotifyEnabled || !adminReceiver) return;
  if (!shouldNotifyDeliveryStatus(summary.deliveryStatus) && summary.deliveryStatus !== "record_write_failed") return;
  await sendAdminNotification({
    client,
    adminReceiver,
    summary,
    log,
  });
}

async function notifyRecordWriteFailure({
  client,
  adminNotifyEnabled,
  adminReceiver,
  record,
  log,
}) {
  await notifyAdmin({
    client,
    adminNotifyEnabled,
    adminReceiver,
    log,
    summary: {
      deliveryStatus: "record_write_failed",
      serviceName: record.service_name,
      receiverName: record.receiver_name,
    },
  });
}

async function sendToReceiverWithDiagnostics({
  client,
  receiver,
  variables,
  text,
  messageId,
  sendRecordsFile,
  log,
  adminNotifyEnabled,
  adminReceiver,
}) {
  try {
    const response = await sendText(client, receiver.receive_id_type, receiver.receive_id, text, messageId);
    const sentMessageId = getSentMessageId(response);

    emit(log, "log", {
      event: "message_forwarded",
      delivery_status: "send_api_accepted",
      service_name: variables.service_name,
      receiver_name: receiver.name || "",
      receive_id_type: receiver.receive_id_type,
      receive_id_masked: maskIdentifier(receiver.receive_id),
      source_message_id: messageId,
      sent_message_id: sentMessageId,
    });

    const verification = await verifySentMessage(client, sentMessageId);
    const record = buildSendRecord({
      variables,
      receiver,
      response,
      verifyResponse: verification.verifyResponse,
      verifyError: verification.verifyError,
      deliveryStatus: verification.deliveryStatus,
    });
    const writeResult = recordSendAttempt(sendRecordsFile, record, log);

    emit(log, verification.deliveryStatus === "send_confirmed" ? "log" : "error", {
      event: verification.deliveryStatus === "send_confirmed" ? "message_send_confirmed" : "message_send_verify_failed",
      delivery_status: verification.deliveryStatus,
      service_name: record.service_name,
      receiver_name: record.receiver_name,
      receive_id_type: record.receive_id_type,
      receive_id_masked: record.receive_id_masked,
      source_message_id: record.source_message_id,
      sent_message_id: record.sent_message_id,
      verify_code: record.verify_code,
      verify_message: record.verify_message,
    });

    await notifyAdmin({
      client,
      adminNotifyEnabled,
      adminReceiver,
      log,
      summary: {
        deliveryStatus: verification.deliveryStatus,
        serviceName: record.service_name,
        receiverName: record.receiver_name,
        verifyCode: record.verify_code,
        verifyMessage: record.verify_message,
      },
    });

    if (!writeResult.ok) {
      await notifyRecordWriteFailure({
        client,
        adminNotifyEnabled,
        adminReceiver,
        record,
        log,
      });
    }

    return verification.deliveryStatus;
  } catch (error) {
    const record = buildSendRecord({
      variables,
      receiver,
      error,
      response: error.response,
      deliveryStatus: "send_api_failed",
    });
    const writeResult = recordSendAttempt(sendRecordsFile, record, log);

    emit(log, "error", {
      event: "message_forward_failed",
      delivery_status: record.delivery_status,
      service_name: record.service_name,
      receiver_name: record.receiver_name,
      receive_id_type: record.receive_id_type,
      receive_id_masked: record.receive_id_masked,
      source_message_id: record.source_message_id,
      error_code: record.error_code,
      error_message: record.error_message,
    });

    await notifyAdmin({
      client,
      adminNotifyEnabled,
      adminReceiver,
      log,
      summary: {
        deliveryStatus: "send_api_failed",
        serviceName: record.service_name,
        receiverName: record.receiver_name,
        errorCode: record.error_code,
        errorMessage: record.error_message,
      },
    });

    if (!writeResult.ok) {
      await notifyRecordWriteFailure({
        client,
        adminNotifyEnabled,
        adminReceiver,
        record,
        log,
      });
    }

    return "send_api_failed";
  }
}

export async function processCustomBotMessage({
  message,
  rules,
  client,
  sendRecordsFile,
  log = console,
  adminNotifyEnabled = false,
  adminReceiver,
}) {
  const text = contentToText(message);
  const variables = extractMessageVariables(message, text);
  const receivers = getReceivers(rules, text);

  emit(log, "log", {
    event: "custom_bot_message_found",
    message_id: message.message_id,
    create_time: message.create_time,
    service_name: variables.service_name || "(not found)",
    receiver_count: receivers.length,
    next_action: receivers.length ? "send_to_receivers" : "record_matched_no_receiver",
    content_preview: text.slice(0, 160),
  });

  if (!receivers.length) {
    const record = buildSendRecord({
      variables,
      deliveryStatus: "matched_no_receiver",
    });
    const writeResult = recordSendAttempt(sendRecordsFile, record, log);

    await notifyAdmin({
      client,
      adminNotifyEnabled,
      adminReceiver,
      log,
      summary: {
        deliveryStatus: "matched_no_receiver",
        serviceName: record.service_name,
        receiverName: record.receiver_name,
      },
    });

    if (!writeResult.ok) {
      await notifyRecordWriteFailure({
        client,
        adminNotifyEnabled,
        adminReceiver,
        record,
        log,
      });
    }

    return {
      delivery_statuses: ["matched_no_receiver"],
      has_send_api_failed: false,
    };
  }

  const deliveryStatuses = [];
  for (const receiver of receivers) {
    const deliveryStatus = await sendToReceiverWithDiagnostics({
      client,
      receiver,
      variables,
      text: buildForwardText(variables),
      messageId: message.message_id,
      sendRecordsFile,
      log,
      adminNotifyEnabled,
      adminReceiver,
    });
    deliveryStatuses.push(deliveryStatus);
  }

  return {
    delivery_statuses: deliveryStatuses,
    has_send_api_failed: deliveryStatuses.includes("send_api_failed"),
  };
}
