import { validWirePath, windowsProblem } from "./cloud-sync-rules.mjs";

const RANGE_KEYS = new Set(["action", "computer_id", "folder_id", "path", "encoding", "start_line", "end_line"]);
const SEARCH_KEYS = new Set(["action", "computer_id", "folder_id", "path", "pattern", "max_matches"]);

export function textRequest(op) {
  return op.action === "search_text" || op.start_line !== undefined || op.end_line !== undefined || op.pattern !== undefined || op.max_matches !== undefined;
}

export function visibleTextPath(relative) {
  return validWirePath(relative) && relative.length <= 2048 && !windowsProblem(relative) &&
    relative.split("/").every(part => !part.startsWith(".") && !/~\d+(?:\.|$)/u.test(part));
}

export function validTextRequest(op) {
  if (!textRequest(op)) return true;
  if (!op.folder_id) return false;
  if (op.action === "search_text") {
    return Object.keys(op).every(key => SEARCH_KEYS.has(key)) &&
      (op.path === undefined || op.path === "" || op.path === "." || visibleTextPath(op.path)) &&
      typeof op.pattern === "string" && op.pattern.length > 0 && op.pattern.length <= 256 &&
      op.pattern.isWellFormed() && !/[\r\n\0]/u.test(op.pattern) &&
      (op.max_matches === undefined || (Number.isInteger(op.max_matches) && op.max_matches >= 1 && op.max_matches <= 150));
  }
  return op.action === "read_file" && Object.keys(op).every(key => RANGE_KEYS.has(key)) &&
    visibleTextPath(op.path) && (op.encoding === undefined || op.encoding === "utf8") &&
    (op.start_line === undefined || Number.isSafeInteger(op.start_line) && op.start_line >= 1) &&
    (op.end_line === undefined || Number.isSafeInteger(op.end_line) && op.end_line >= (op.start_line ?? 1));
}
