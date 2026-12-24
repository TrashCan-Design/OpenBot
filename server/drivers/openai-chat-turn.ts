const ACTION = "(?:execute|send|type|press|launch|open|check|inspect|read|fetch|run|create|write|verify|pull|look|search|navigate|load)";
const LEAD = new RegExp(`^(?:let me(?! know\\b)|i['\\u2019]ll|i will|i(?:['\\u2019]m| am) going to)\\s+(?:now\\s+)?${ACTION}\\b`, "i");
const GERUND = /^(?:checking|opening|pulling|looking|searching|navigating|reading|fetching|loading|now (?:i'll|let me|opening|checking|pulling|reading))\b/i;
const AND_WILL = /^i(?:['\u2019]m| am)\b[^.!?\n]*\band (?:i )?will\s+(?:launch|open|check|pull|look|search|navigate|read|fetch|load|run|inspect)\b/i;
const TAIL = new RegExp(`^(?:let me|i['\\u2019]ll|i will|i(?:['\\u2019]m| am) going to)\\s+(?:now\\s+)?${ACTION}\\b`, "i");

function unfinished(reply: string): boolean {
  return !/[.!?]/.test(reply) || /(?:[:\u2014\u2013]|\.\.\.|\u2026)\s*$/.test(reply);
}

export function announcesAction(text: string): boolean {
  const reply = text.trim();
  if (!reply || reply.length > 4_000 || reply.includes("?")) return false;
  if (reply.length > 400) {
    const tail = reply.split(/\n\s*\n/).at(-1)!.trim();
    return tail.length <= 400 && TAIL.test(tail);
  }
  return LEAD.test(reply) || AND_WILL.test(reply) || (GERUND.test(reply) && unfinished(reply));
}

export class WorkingObservations {
  private screenshot?: { content: unknown };
  private previous?: { title: string; call: string; text: string; args: string };

  replaceScreenshot(message: { content: unknown }) {
    const earlier = this.screenshot;
    if (earlier && Array.isArray(earlier.content)) {
      earlier.content = earlier.content.flatMap(part => part.type === "text" ?
        [{ type: "text", text: part.text + " [earlier screenshot omitted]" }] : []);
    }
    this.screenshot = message;
  }

  imageCount() {
    const content = this.screenshot?.content;
    return Array.isArray(content) ? content.filter(part => part.type === "image_url").length : 0;
  }

  toolText(title: string, call: string, text: string, ok: boolean, args = "", hasImages = false) {
    const last = this.previous;
    this.previous = undefined;
    if (!ok || hasImages || text.length < 2_048 || !/^(?:mcp__)?(?:(?:computer|playwright|browser)[.:_]+)?(?:get_window_state|browser_snapshot|agent_browser_(?:snapshot|get_text))$/.test(title) ||
        /truncated|outcome (?:is )?unknown|unconfirmed|omitted|not performed/i.test(text)) return text;
    if (last && last.title === title && last.args === args && last.text === text) {
      this.previous = last;
      return "Observation unchanged. Same result as tool call " + JSON.stringify(last.call) + ".";
    }
    this.previous = { title, call, text, args };
    return text;
  }

  reset() { this.previous = undefined; this.screenshot = undefined; }
}

/** The call was refused or changed nothing. A timeout is not this: its outcome is unknown. */
export function unperformedToolResult(text: string): boolean {
  return /this accessibility action changed nothing|was not performed/i.test(text)
    && !/outcome is unknown|do not repeat/i.test(text);
}
