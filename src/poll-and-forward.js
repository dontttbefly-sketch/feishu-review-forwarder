import "./load-env.js";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import {
  buildForwardText,
  contentToText,
  extractMessageVariables,
  extractServiceName,
} from "./message-routing.js";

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
const stateFile = path.join(".state", "poll-state.json");
const processExistingMessages = process.env.PROCESS_EXISTING_MESSAGES === "true";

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

function buildUuid(messageId, receiveId) {
  return crypto
    .createHash("sha256")
    .update(`${messageId}:${receiveId}`)
    .digest("hex")
    .slice(0, 32);
}

function getReceivers(rules, text) {
  const serviceName = extractServiceName(text);
  const receiver = rules.customer_service_map?.[serviceName];

  if (receiver) {
    return Array.isArray(receiver) ? receiver : [receiver];
  }

  return [];
}

async function sendText(receiveIdType, receiveId, text, uuidSeed) {
  await client.im.v1.message.create({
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
}

async function sendToReceiver(receiver, text, messageId) {
  await sendText(receiver.receive_id_type, receiver.receive_id, text, messageId);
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
    const text = contentToText(message);
    const variables = extractMessageVariables(message, text);
    const receivers = getReceivers(rules, text);

    console.log(
      JSON.stringify(
        {
          event: "custom_bot_message_found",
          message_id: message.message_id,
          create_time: message.create_time,
          service_name: variables.service_name || "(not found)",
          receiver_count: receivers.length,
          content_preview: text.slice(0, 160),
        },
        null,
        2,
      ),
    );

    for (const receiver of receivers) {
      await sendToReceiver(receiver, buildForwardText(variables), message.message_id);
    }

    processed.add(message.message_id);
  }

  state.processed_message_ids = Array.from(processed).slice(-500);
  saveJson(stateFile, state);
}

console.log("Starting Feishu polling forwarder...");
console.log(
  JSON.stringify(
    {
      domain,
      target_chat_id: targetChatId,
      source_app_id: sourceAppId,
      poll_interval_ms: pollIntervalMs,
      poll_page_size: pollPageSize,
      rules_file: rulesFile,
      process_existing_messages: processExistingMessages,
    },
    null,
    2,
  ),
);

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
