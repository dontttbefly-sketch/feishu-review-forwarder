import "./load-env.js";
import {
  defaultSendRecordsFile,
  formatSendRecordsReport,
} from "./send-records.js";

function parseLimit(argv) {
  const explicit = argv.find((arg) => arg.startsWith("--limit="));
  if (explicit) return Number(explicit.split("=")[1]);

  const limitIndex = argv.indexOf("--limit");
  if (limitIndex !== -1) return Number(argv[limitIndex + 1]);

  return Number(process.env.SEND_RECORDS_LIMIT || 20);
}

const sendRecordsFile = process.env.SEND_RECORDS_FILE || defaultSendRecordsFile;
const limit = parseLimit(process.argv.slice(2));

console.log(formatSendRecordsReport(sendRecordsFile, { limit }));
