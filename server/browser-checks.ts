import { publicSite } from "./browser-compatibility.ts";

type Check = { id: string; host: string; visible: boolean; background: boolean };
const missing = "Browser diagnostic incomplete. Missing or unrun tests: ";
const unverified = "Browser diagnostic incomplete. Too few distinct foreground titles for the reported visible passes.";

export function pendingDiagnostic(reason?: string | null) {
  if (reason === unverified) return true;
  if (!reason?.startsWith(missing)) return false;
  return /^\d{2}(?:, \d{2}){0,39}\.$/.test(reason.slice(missing.length));
}

export function browserChecks(text: string, resumeReason?: string | readonly string[]) {
  if (text.length > 65_536 || !/\bPARTIAL\b/i.test(text) || !/\bBLOCKED\b/i.test(text) || !/\bPASS\b/i.test(text) || !/\bFAIL\b/i.test(text)) return;
  const intro = text.trim().slice(0, 800);
  if (!/^(?:please\s+)?(?:run|execute|perform|begin|start|open)\b/i.test(intro) ||
      !/\b(?:execute|run|perform|begin|start)\b[^.?!]{0,90}\b(?:tests?|diagnostic|checks?)\b/i.test(intro) ||
      /\b(?:theoretical|hypothetical|(?:do not|don['’]t|never) (?:run|execute|open)|background only|without opening)\b/i.test(intro)) return;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const checks: Check[] = [];
  for (const [i, line] of lines.entries()) {
    const compact = /^(\d{1,2})\s+(?:easy|medium|hard|mixed)\s*\|\s*([^|]+)\|\s*(\S+)$/i.exec(line);
    const heading = /^test\s+(\d{1,2})(?:\s*[-–—:]\s*(?:easy|medium|hard|mixed))?$/i.exec(line);
    if (!compact && !heading) continue;
    const id = (compact ?? heading)![1]!.padStart(2, "0");
    const host = compact ? publicSite("https://" + compact[3]) : publicSite(lines[i + 2]);
    const method = compact?.[2] ?? /^method:\s*(.+)$/i.exec(lines[i + 3] ?? "")?.[1];
    if (!host || !method || checks.length >= 40 || checks.some(check => check.id === id)) return;
    const visible = /\b(?:visible|qutebrowser|vps)\b/i.test(method);
    const background = /\b(?:background|playwright|obscura|api|http|search)\b/i.test(method);
    if (!visible && !background) return;
    checks.push({ id, host, visible, background });
  }
  if (checks.length < 2) return;
  if (!resumeReason) return new BrowserChecks(checks);
  if (typeof resumeReason === "string" && (!pendingDiagnostic(resumeReason) || !resumeReason.startsWith(missing))) return;
  const ids = typeof resumeReason === "string" ? resumeReason.slice(missing.length, -1).split(", ") : resumeReason;
  const pending = checks.filter(check => ids.includes(check.id));
  const restoreTab = checks.some(check => check.visible) && /\breturn to (?:the )?original [^.?!]{0,120}\btab\b/i.test(text);
  if (pending.length && pending.length === ids.length) return new BrowserChecks(pending, { restoreTab });
}

class BrowserChecks {
  readonly visible: boolean;
  readonly background: boolean;
  readonly prompt: string;
  readonly checks: readonly Check[];
  private results = new Map<string, string>();
  private titles = new Set<string>();

  constructor(checks: Check[], resume?: { restoreTab: boolean }) {
    this.checks = checks;
    this.visible = resume?.restoreTab || checks.some(check => check.visible);
    this.background = checks.some(check => check.background);
    const task = resume ? " Resume the original diagnostic under its original restrictions. Check prior results first. Never replay completed or uncertain actions. Remaining test IDs: " : " Track all browser tests ";
    this.prompt = task + checks.map(check => check.id).join(", ") +
      ". Follow each test's specified methods. Discover tools through the current catalog only. Respect restrictions on host access and shell commands. Continue independent tests after a failure. Before ending, check every ID and any final tab restoration. Report one numbered row per test with PASS, PARTIAL, FAIL or BLOCKED and evidence. An unattempted test is NOT RUN, never PARTIAL.";
  }

  observe(text: string) {
    for (const raw of text.split("\n")) {
      const line = raw.replace(/[*_#~`]/g, "").trim();
      const id = /^(?:[-+|]\s*)?(?:test\s+)?(\d{1,2})(?=[\s.:|)–—-])/i.exec(line)?.[1]?.padStart(2, "0");
      if (!id || !this.checks.some(check => check.id === id)) continue;
      const cells = line.replace(/^\|/, "").split("|").map(cell => cell.trim());
      if (cells.length > 1 && /^(?:UNKNOWN|\d{1,2}:\d{2}|\d{4}-\d\d-\d\d)/i.test(cells[1]!)) continue;
      const labels = cells.length > 1 ? cells.slice(1) : [line.replace(/^(?:[-+]\s*)?(?:test\s+)?\d{1,2}[.):\s–—-]+/i, "")];
      const status = labels.map(label => /^(PASS|PARTIAL|FAIL|BLOCKED)\b/i.exec(label)?.[1]).find(Boolean)
        ?? (cells.length === 1 ? /\s[-–—:]\s+(PASS|PARTIAL|FAIL|BLOCKED)\b/i.exec(line)?.[1] : undefined);
      const skipped = labels.some(label => /^(?:(?:partial|pass)\s*[-–—:]\s*)?(?:not run|not attempted|skipped|unattempted)\b/i.test(label));
      if (skipped && status?.toUpperCase() !== "BLOCKED") this.results.delete(id);
      else if (status) this.results.set(id, status.toUpperCase());
    }
  }

  verified(title: string) {
    if (this.titles.size < this.checks.length) this.titles.add(title);
  }

  progress() {
    return " Verified distinct titles: " + this.titles.size + ". Continue the remaining numbered tests before reporting.";
  }

  status(id: string) { return this.results.get(id); }

  hasTitleEvidence() {
    const passed = this.checks.filter(check => check.visible && this.results.get(check.id) === "PASS");
    return new Set(passed.map(check => check.host)).size <= this.titles.size;
  }

  pending() {
    const absent = this.checks.filter(check => !this.results.has(check.id));
    if (absent.length) return missing + absent.map(check => check.id).join(", ") + ".";
    if (!this.hasTitleEvidence()) return unverified;
  }
}
