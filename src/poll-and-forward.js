import "./load-env.js";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";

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
const messageTemplateFile = process.env.MESSAGE_TEMPLATE_FILE || "message-template.json";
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

function contentToText(message) {
  const raw = message.body?.content || "";

  try {
    const parsed = JSON.parse(raw);

    if (typeof parsed.text === "string") return parsed.text;

    const parts = [];
    if (parsed.title) parts.push(parsed.title);

    for (const line of parsed.content || []) {
      const lineText = [];
      for (const item of line || []) {
        if (item.tag === "text" && item.text) lineText.push(item.text);
        if (item.tag === "a") lineText.push([item.text, item.href].filter(Boolean).join(" "));
      }
      if (lineText.length) parts.push(lineText.join(""));
    }

    return parts.join("\n").trim();
  } catch {
    return raw;
  }
}

function toLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function extractServiceInfo(text) {
  for (const line of toLines(text)) {
    const match = line.match(/^(.+?)[:：](.+)$/);
    if (match) {
      return {
        service_line: line,
        store_name: match[1].trim(),
        service_name: match[2].trim(),
      };
    }
  }

  return {
    service_line: "",
    store_name: "",
    service_name: "",
  };
}

function formatTimestamp(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return String(value || "");

  const date = new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
  const pad = (number) => String(number).padStart(2, "0");

  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("-") + " " + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join(":");
}

function extractMessageVariables(message, text) {
  const lines = toLines(text);
  const serviceInfo = extractServiceInfo(text);
  const reviewTimeIndex = lines.findIndex((line) => /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(line));
  const ratingIndex = lines.findIndex((line, index) => {
    if (reviewTimeIndex !== -1 && index <= reviewTimeIndex) return false;
    return /^\d+(\.\d+)?$/.test(line);
  });
  const sourceLine = lines.find((line) => line.includes("消息来自") || /https?:\/\//.test(line)) || "";
  const sourceUrl = text.match(/https?:\/\/\S+/)?.[0] || "";

  return {
    message_text: text,
    raw_text: text,
    message_id: message.message_id || "",
    create_time: String(message.create_time || ""),
    create_datetime: formatTimestamp(message.create_time),
    review_type: lines[0] || "",
    service_line: serviceInfo.service_line,
    store_name: serviceInfo.store_name,
    service_name: serviceInfo.service_name,
    review_time: reviewTimeIndex === -1 ? "" : lines[reviewTimeIndex],
    rating: ratingIndex === -1 ? "" : lines[ratingIndex],
    review_reason: ratingIndex === -1 ? "" : lines[ratingIndex + 1] || "",
    source_text: sourceLine,
    source_url: sourceUrl,
  };
}

function loadMessageTemplate() {
  const fallback = {
    lines: [
      "收到差评消息",
      "",
      "{{message_text}}",
    ],
  };

  try {
    return JSON.parse(fs.readFileSync(messageTemplateFile, "utf8"));
  } catch (error) {
    console.error(`message template load failed: ${error.message}; using default template`);
    return fallback;
  }
}

function renderTemplate(template, variables) {
  const content = Array.isArray(template?.lines)
    ? template.lines.join("\n")
    : typeof template?.text === "string"
      ? template.text
      : "收到差评消息\n\n{{message_text}}";

  return content.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (!Object.hasOwn(variables, key)) return match;
    return variables[key] ?? "";
  });
}

function buildForwardText(template, variables) {
  return renderTemplate(template, variables);
}

function buildUuid(messageId, receiveId) {
  return crypto
    .createHash("sha256")
    .update(`${messageId}:${receiveId}`)
    .digest("hex")
    .slice(0, 32);
}

function extractServiceName(text) {
  return extractServiceInfo(text).service_name;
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
  const messageTemplate = loadMessageTemplate();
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
      await sendToReceiver(receiver, buildForwardText(messageTemplate, variables), message.message_id);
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
      message_template_file: messageTemplateFile,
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
