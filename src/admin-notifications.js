import { maskIdentifier } from "./send-records.js";

function emit(log, level, payload) {
  const sink = level === "error" ? log?.error : log?.log;
  if (!sink) return;

  if (Array.isArray(log?.entries)) {
    sink.call(log, payload);
    return;
  }

  sink.call(log, JSON.stringify(payload, null, 2));
}

function displayReceiverName(summary) {
  if (summary.deliveryStatus === "matched_no_receiver") return "未匹配";
  return summary.receiverName || "未匹配";
}

const failureMessages = {
  matched_no_receiver: {
    status: "未发送",
    problem: "已识别到客服，但 rules.json 没有匹配到接收人。",
    nextStep: "检查规则表是否有该客服、是否启用、接收人是否为人员字段，并重新运行 npm run sync-rules。",
  },
  send_api_failed: {
    status: "飞书发送接口失败",
    problem: "已匹配接收人，但调用飞书 message.create 失败。",
    nextStep: "查看 poll 窗口 error_code/error_message，重点检查应用权限、open_id、应用可用范围。",
  },
  send_verify_failed: {
    status: "发送后核验失败",
    problem: "飞书发送接口已返回消息 ID，但 message.get 二次查询失败。",
    nextStep: "查看 verify_code/verify_message，检查消息读取权限或飞书接口返回。",
  },
  record_write_failed: {
    status: "本地记录写入失败",
    problem: "发送链路已执行，但 .state/send-records.jsonl 写入失败。",
    nextStep: "检查文件路径、目录权限、文件是否被占用。",
  },
};

export function getAdminReceiverFromEnv(env = process.env) {
  const receiveId = String(env.ADMIN_NOTIFY_OPEN_ID || "").trim();
  if (!receiveId) return null;

  const name = String(env.ADMIN_NOTIFY_NAME || "管理员").trim() || "管理员";

  return {
    name,
    receive_id_type: "open_id",
    receive_id: receiveId,
  };
}

export function buildAdminNotificationText(summary) {
  const serviceName = summary.serviceName || "未识别";
  const receiverName = displayReceiverName(summary);

  if (summary.deliveryStatus === "send_confirmed") {
    return [
      "发送完毕",
      "",
      "状态：已确认发送成功",
      `客服：${serviceName}`,
      `接收人：${receiverName}`,
    ].join("\n");
  }

  const failure = failureMessages[summary.deliveryStatus] || {
    status: summary.deliveryStatus || "未知异常",
    problem: "发送链路返回了未分类状态。",
    nextStep: "查看 poll 窗口日志定位具体错误。",
  };

  return [
    "发送异常",
    "",
    `状态：${failure.status}`,
    `客服：${serviceName}`,
    `接收人：${receiverName}`,
    "",
    `问题定位：${failure.problem}`,
    `下一步：${failure.nextStep}`,
  ].join("\n");
}

function responseError(response) {
  const error = new Error(`admin message.create failed: ${response?.code} ${response?.msg || ""}`.trim());
  error.code = response?.code;
  error.response = response;
  return error;
}

function redactIdentifier(value, identifier) {
  const text = String(value || "");
  const rawIdentifier = String(identifier || "");
  if (!rawIdentifier) return text;
  return text.split(rawIdentifier).join(maskIdentifier(rawIdentifier));
}

export async function sendAdminNotification({
  client,
  adminReceiver,
  summary,
  log = console,
}) {
  if (!adminReceiver) {
    return { ok: false, skipped: true, reason: "missing_admin_receiver" };
  }

  try {
    const response = await client.im.v1.message.create({
      params: {
        receive_id_type: adminReceiver.receive_id_type,
      },
      data: {
        receive_id: adminReceiver.receive_id,
        msg_type: "text",
        content: JSON.stringify({ text: buildAdminNotificationText(summary) }),
      },
    });

    if (response.code !== 0) {
      throw responseError(response);
    }

    emit(log, "log", {
      event: "admin_notification_sent",
      delivery_status: summary.deliveryStatus,
      service_name: summary.serviceName || "",
      receiver_name: summary.receiverName || "",
      admin_name: adminReceiver.name || "",
      admin_receive_id_type: adminReceiver.receive_id_type,
      admin_receive_id_masked: maskIdentifier(adminReceiver.receive_id),
      sent_message_id: response.data?.message_id || response.data?.message?.message_id || "",
    });

    return { ok: true, response };
  } catch (error) {
    emit(log, "error", {
      event: "admin_notification_failed",
      delivery_status: summary.deliveryStatus,
      service_name: summary.serviceName || "",
      receiver_name: summary.receiverName || "",
      admin_name: adminReceiver.name || "",
      admin_receive_id_type: adminReceiver.receive_id_type,
      admin_receive_id_masked: maskIdentifier(adminReceiver.receive_id),
      error_code: error.code ?? error.response?.code ?? "",
      error_message: redactIdentifier(error.message || error.response?.msg || "", adminReceiver.receive_id),
    });

    return { ok: false, error };
  }
}
