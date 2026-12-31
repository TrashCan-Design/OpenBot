import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export type ResearchBrowser = "playwright" | "obscura";
export type Rendering = "success" | "incompatible";

export function publicSite(url: unknown): string | undefined {
  if (typeof url !== "string" || url.length > 4096) return;
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return;
    const host = parsed.hostname.replace(/\.$/, "");
    if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host) && !/\.(?:local|internal|localhost|lan|home|onion)$/.test(host)) return host;
  } catch {}
}

export function navigationSite(input: string | undefined) {
  if (!input) return;
  try { return publicSite(JSON.parse(input)?.url); } catch { return; }
}

export function renderingResult(ok: boolean, output = ""): Rendering | undefined {
  const text = output.slice(0, 2000);
  if (/\b(?:401|403|407|429|captcha|cloudflare|forbidden|unauthori[sz]ed|denied|authenticat\w*|rate.limit\w*|too many requests|log[ -]?in|sign[ -]?in|robot[s]?\.txt|access blocked|verify you are human)\b/i.test(text)) return;
  if (ok) return "success";
  if (/\b(?:failed to render|render(?:er|ing) (?:error|failed|crash\w*)|unsupported browser|browser (?:is )?not supported|unsupported (?:feature|javascript)|page crashed|ERR_HTTP2_PROTOCOL_ERROR|ERR_CONTENT_DECODING_FAILED)\b/i.test(text)) return "incompatible";
}

function siteKey(scope: string, site: string) {
  return createHash("sha256").update(JSON.stringify([scope, site])).digest("hex");
}

export class BrowserCompatibility {
  private db?: DatabaseSync;
  private file: string;
  constructor(file: string) { this.file = file; }

  private database() {
    if (!this.db) {
      const db = new DatabaseSync(this.file);
      try {
        db.exec("CREATE TABLE IF NOT EXISTS sites (site TEXT, browser TEXT, result TEXT, PRIMARY KEY(site, browser))");
        this.db = db;
      } catch (error) { db.close(); throw error; }
    }
    return this.db;
  }

  remember(scope: string, site: string, browser: ResearchBrowser, result: Rendering) {
    try {
      this.database().prepare("INSERT INTO sites VALUES (?, ?, ?) ON CONFLICT(site, browser) DO UPDATE SET result=excluded.result WHERE result<>excluded.result")
        .run(siteKey(scope, site), browser, result);
    } catch { return; }
  }

  history(scope: string, text: string) {
    const hints = new Map<string, string>();
    if (!this.db && !existsSync(this.file)) return hints;
    const hosts = new Set<string>();
    for (const match of text.slice(0, 4000).matchAll(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi)) {
      const host = publicSite(match[0].includes("://") ? match[0] : "https://" + match[0]);
      if (host) hosts.add(host);
      if (hosts.size === 3) break;
    }
    try {
      for (const host of hosts) {
        const records = this.database().prepare("SELECT browser, result FROM sites WHERE site=?").all(siteKey(scope, host));
        const result = (name: string) => records.find(row => row.browser === name)?.result;
        if (result("playwright") === "incompatible" && result("obscura") !== "incompatible") {
          hints.set(host, ` Playwright had rendering issues on ${host}. ${result("obscura") === "success" ? "Obscura worked." : "Try Obscura for public reads if available."}`);
        } else if (result("obscura") === "incompatible") {
          hints.set(host, ` Obscura had rendering issues on ${host}. ${result("playwright") === "success" ? "Playwright worked." : "Use another authorized source."}`);
        }
      }
    } catch { return hints; }
    return hints;
  }

  reset() { if (this.db || existsSync(this.file)) this.database().exec("DELETE FROM sites"); }
  close() { this.db?.close(); this.db = undefined; }
}
