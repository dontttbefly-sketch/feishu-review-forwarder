function toLines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseKeyValueLine(line) {
  const match = line.match(/^(.+?)[:：]\s*(.*)$/);
  if (!match) return null;

  return {
    key: match[1].trim(),
    value: match[2].trim(),
    line,
  };
}

function looksLikeServiceName(value) {
  return Boolean(value) && !/^https?:\/\//i.test(value) && !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value);
}

function extractServiceInfo(text) {
  const parsedLines = toLines(text)
    .map(parseKeyValueLine)
    .filter(Boolean);

  const explicitServiceLine = parsedLines.find(({ key, value }) => {
    return key.includes("客服") && looksLikeServiceName(value);
  });

  if (explicitServiceLine) {
    return {
      service_line: explicitServiceLine.line,
      store_name: "",
      service_name: explicitServiceLine.value,
    };
  }

  const fallbackLine = parsedLines.find(({ key, value }) => {
    if (!looksLikeServiceName(value)) return false;
    return !/^(告警时间|查看告警聊天详情|买家最新订单)$/.test(key);
  });

  if (fallbackLine) {
    return {
      service_line: fallbackLine.line,
      store_name: fallbackLine.key,
      service_name: fallbackLine.value,
    };
  }

  return {
    service_line: "",
    store_name: "",
    service_name: "",
  };
}

export function contentToText(message) {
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

export function formatTimestamp(value) {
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

export function extractMessageVariables(message, text) {
  const serviceInfo = extractServiceInfo(text);

  return {
    message_text: text,
    raw_text: text,
    message_id: message.message_id || "",
    create_time: String(message.create_time || ""),
    create_datetime: formatTimestamp(message.create_time),
    service_line: serviceInfo.service_line,
    store_name: serviceInfo.store_name,
    service_name: serviceInfo.service_name,
  };
}

export function buildForwardText(variables) {
  return variables.message_text;
}

export function extractServiceName(text) {
  return extractServiceInfo(text).service_name;
}
