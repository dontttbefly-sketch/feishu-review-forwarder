import "./load-env.js";
import fs from "node:fs";
import * as lark from "@larksuiteoapi/node-sdk";

const requiredEnv = [
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "RULES_BASE_APP_TOKEN",
  "RULES_BASE_TABLE_ID",
];

for (const name of requiredEnv) {
  if (!process.env[name]) {
    console.error(`Missing required env: ${name}`);
    process.exit(1);
  }
}

const client = new lark.Client({
  appId: process.env.FEISHU_APP_ID,
  appSecret: process.env.FEISHU_APP_SECRET,
  domain: normalizeDomain(process.env.FEISHU_DOMAIN || "https://open.feishu.cn"),
});

const appToken = process.env.RULES_BASE_APP_TOKEN;
const tableId = process.env.RULES_BASE_TABLE_ID;
const viewId = process.env.RULES_BASE_VIEW_ID || "";
const rulesFile = process.env.RULES_FILE || "rules.json";
const syncIntervalMs = Number(process.env.RULES_SYNC_INTERVAL_MS || 60000);

const fieldNames = {
  serviceName: process.env.RULES_FIELD_SERVICE_NAME || "客服名称",
  receiver: process.env.RULES_FIELD_RECEIVER || "接收人",
  enabled: process.env.RULES_FIELD_ENABLED || "是否启用",
};

function normalizeDomain(value) {
  if (value.startsWith("http://") || value.startsWith("https://")) return value;
  return `https://${value}`;
}

function maskIdentifier(value) {
  const text = String(value || "");
  if (!text) return "";
  if (text.length <= 8) return `${text.slice(0, 2)}...${text.slice(-2)}`;
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

function isEnabled(value) {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return ["是", "启用", "true", "TRUE", "1"].includes(value);
  if (Array.isArray(value)) return value.some((item) => isEnabled(item?.text || item?.name || item));
  if (typeof value === "object") return isEnabled(value.text || value.name);
  return Boolean(value);
}

function toText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    return value
      .map((item) => toText(item?.text || item?.name || item))
      .filter(Boolean)
      .join(",")
      .trim();
  }
  return String(value.text || value.name || "").trim();
}

function toReceivers(value) {
  if (!Array.isArray(value)) return [];

  return value
    .filter((person) => person?.id)
    .map((person) => ({
      name: person.name || person.en_name || person.id,
      receive_id_type: "open_id",
      receive_id: person.id,
    }));
}

async function listAllRecords() {
  const records = [];
  let pageToken = "";

  do {
    const res = await client.bitable.v1.appTableRecord.list({
      path: {
        app_token: appToken,
        table_id: tableId,
      },
      params: {
        view_id: viewId || undefined,
        user_id_type: "open_id",
        page_size: 500,
        page_token: pageToken,
      },
    });

    if (res.code !== 0) {
      throw new Error(`appTableRecord.list failed: ${res.code} ${res.msg}`);
    }

    records.push(...(res.data?.items || []));
    pageToken = res.data?.page_token || "";
  } while (pageToken);

  return records;
}

async function syncOnce() {
  const records = await listAllRecords();
  const customerServiceMap = {};
  const warnings = [];

  for (const record of records) {
    const fields = record.fields || {};
    if (!isEnabled(fields[fieldNames.enabled])) continue;

    const serviceName = toText(fields[fieldNames.serviceName]);
    const receivers = toReceivers(fields[fieldNames.receiver]);

    if (!receivers.length) {
      warnings.push(`record ${record.record_id}: missing receiver`);
      continue;
    }

    if (!serviceName) {
      warnings.push(`record ${record.record_id}: missing service name`);
      continue;
    }

    customerServiceMap[serviceName] = receivers.length === 1 ? receivers[0] : receivers;
  }

  const nextRules = {
    customer_service_map: customerServiceMap,
  };

  fs.writeFileSync(rulesFile, `${JSON.stringify(nextRules, null, 2)}\n`);

  console.log(
    JSON.stringify(
      {
        event: "rules_synced_from_base",
        records: records.length,
        customer_service_count: Object.keys(customerServiceMap).length,
        warning_count: warnings.length,
      },
      null,
      2,
    ),
  );

  for (const warning of warnings.slice(0, 10)) {
    console.warn(`warning: ${warning}`);
  }
}

console.log("Starting Base -> rules.json sync...");
console.log(
  JSON.stringify(
    {
      app_token: maskIdentifier(appToken),
      table_id: maskIdentifier(tableId),
      view_id: viewId ? maskIdentifier(viewId) : "(not set)",
      rules_file: rulesFile,
      sync_interval_ms: syncIntervalMs,
      field_names: fieldNames,
    },
    null,
    2,
  ),
);

await syncOnce();

if (syncIntervalMs > 0) {
  const timer = setInterval(() => {
    syncOnce().catch((error) => {
      console.error("rules sync failed:", error.message);
    });
  }, syncIntervalMs);

  process.on("SIGINT", () => {
    clearInterval(timer);
    console.log("Closing Base rules sync...");
    process.exit(0);
  });
}
