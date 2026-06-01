import "./load-env.js";
import fs from "node:fs";
import path from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import {
  defaultSendRecordsFile,
  ensureSendRecordsFile,
  maskIdentifier,
} from "./send-records.js";
import { processCustomBotMessage } from "./forwarding.js";
import { getAdminReceiverFromEnv } from "./admin-notifications.js";

const requiredEnv = [
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "TARGET_CHAT_ID",
  "SOURCE_APP_ID",
];

for (const name of requiredEnv) {
  if (!process.env[name]) {
    console.error(`Missing required env: ${name}`);
    process.exit(1);
  }
}

const appId = process.env.FEISHU_APP_ID;
const appSecret = process.env.FEISHU_APP_SECRET;
const domain = normalizeDomain(process.env.FEISHU_DOMAIN || "https://open.feishu.cn");
const targetChatId = process.env.TARGET_CHAT_ID;
const sourceAppId = process.env.SOURCE_APP_ID;
const pollIntervalMs = Number(process.env.POLL_INTERVAL_MS || 5000);
const pollPageSize = Number(process.env.POLL_PAGE_SIZE || 20);
const rulesFile = process.env.RULES_FILE || "rules.json";
const sendRecordsFile = process.env.SEND_RECORDS_FILE || defaultSendRecordsFile;
const stateFile = path.join(".state", "poll-state.json");
const processExistingMessages = process.env.PROCESS_EXISTING_MESSAGES === "true";
const adminNotifyEnabled = String(process.env.ADMIN_NOTIFY_ENABLED || "true").toLowerCase() !== "false";

const client = new lark.Client({
  appId,
  appSecret,
  domain,
  loggerLevel: lark.LoggerLevel.fatal,
});

function normalizeDomain(value) {
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  return `https://${value}`;
}

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function logAdminNotificationStatus(adminReceiver) {
  if (!adminNotifyEnabled) {
    console.log(
      JSON.stringify(
        {
          event: "admin_notification_unavailable",
          admin_notify_enabled: false,
          admin_notify_source: "env_open_id",
          reason: "disabled",
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!adminReceiver) {
    console.log(
      JSON.stringify(
        {
          event: "admin_notification_unavailable",
          admin_notify_enabled: true,
          admin_notify_source: "env_open_id",
          reason: "admin_receiver_not_found",
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    JSON.stringify(
      {
        event: "admin_notification_ready",
        admin_notify_enabled: true,
        admin_notify_source: "env_open_id",
        admin_name: adminReceiver.name || "",
        admin_receive_id_type: adminReceiver.receive_id_type,
        admin_receive_id_masked: maskIdentifier(adminReceiver.receive_id),
      },
      null,
      2,
    ),
  );
}

async function listRecentMessages() {
  const res = await client.im.v1.message.list({
    params: {
      container_id_type: "chat",
      container_id: targetChatId,
      sort_type: "ByCreateTimeDesc",
      page_size: pollPageSize,
    },
  });

  if (res.code !== 0) {
    throw new Error(`message.list failed: ${res.code} ${res.msg}`);
  }

  return res.data?.items || [];
}

async function pollOnce() {
  const rules = loadJson(rulesFile, { customer_service_map: {} });
  const state = loadJson(stateFile, {
    processed_message_ids: [],
  });
  const processed = new Set(state.processed_message_ids || []);
  const messages = await listRecentMessages();
  const customBotCandidates = messages
    .filter((message) => message.sender?.id === sourceAppId)
    .filter((message) => !processed.has(message.message_id))
    .reverse();

  if (!fs.existsSync(stateFile) && !processExistingMessages) {
    for (const message of customBotCandidates) {
      processed.add(message.message_id);
    }

    state.processed_message_ids = Array.from(processed).slice(-500);
    saveJson(stateFile, state);
    console.log(
      JSON.stringify(
        {
          event: "baseline_initialized",
          skipped_existing_messages: customBotCandidates.length,
        },
        null,
        2,
      ),
    );
    return;
  }

  for (const message of customBotCandidates) {
    const result = await processCustomBotMessage({
      message,
      rules,
      client,
      sendRecordsFile,
      log: console,
      adminNotifyEnabled,
      adminReceiver,
    });

    if (result.has_send_api_failed) {
      throw new Error(`message forwarding failed for ${message.message_id}`);
    }

    processed.add(message.message_id);
  }

  state.processed_message_ids = Array.from(processed).slice(-500);
  saveJson(stateFile, state);
}

console.log("Starting Feishu polling forwarder...");
const sendRecordsStatus = ensureSendRecordsFile(sendRecordsFile);
const adminReceiver = adminNotifyEnabled
  ? getAdminReceiverFromEnv(process.env)
  : null;
console.log(
  JSON.stringify(
    {
      event: "send_records_ready",
      cwd: process.cwd(),
      send_records_file: sendRecordsFile,
      send_records_absolute_path: sendRecordsStatus.absolute_path,
      send_records_exists: sendRecordsStatus.exists,
      send_records_size: sendRecordsStatus.size,
      send_records_mtime: sendRecordsStatus.mtime,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify(
    {
      domain,
      target_chat_id: maskIdentifier(targetChatId),
      source_app_id: maskIdentifier(sourceAppId),
      poll_interval_ms: pollIntervalMs,
      poll_page_size: pollPageSize,
      rules_file: rulesFile,
      send_records_file: sendRecordsFile,
      process_existing_messages: processExistingMessages,
      admin_notify_enabled: adminNotifyEnabled,
      admin_notify_source: "env_open_id",
    },
    null,
    2,
  ),
);
logAdminNotificationStatus(adminReceiver);

await pollOnce();

const timer = setInterval(() => {
  pollOnce().catch((error) => {
    console.error("poll failed:", error.message);
  });
}, pollIntervalMs);

process.on("SIGINT", () => {
  clearInterval(timer);
  console.log("Closing Feishu polling forwarder...");
  process.exit(0);
});
