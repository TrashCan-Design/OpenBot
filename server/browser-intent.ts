import { explicitlySelectsChrome } from "./browser-dual-routing.ts";

export type BrowserIntent = "window" | "visible" | "mixed" | "background" | "account" | "context";

const prefix = /^(?:(?:ok(?:ay)?|please|now|then|also|first|(?:can|could|would|will) you|i (?:want|need) you to)[, ]+)+/i;
const address = /https?:\/\/|\b(?:[a-z\d-]+\.)+[a-z]{2,}\b/i;
const webObject = /\b(?:web\s*sites?|web\s*pages?|sites?|pages?|links?|tabs?|urls?|portal|homepage)\b/i;
const service = /\b(?:gmail|linkedin|youtube|amazon|google|wikipedia|reddit|facebook|instagram|github|outlook|twitter|university|inbox)\b/i;
const local = /\b(?:file|folder|directory|repository|repo|terminal|settings|editor|notepad|app|application|project|document|spreadsheet|ticket|issue|pull request|pr|menu|panel|dialog|calculator|window|door)\b|\.(?:pdf|md|txt|csv|docx?|jsx?|tsx?|py|png|jpe?g|xlsx?|json|log|html?)\b/i;
const research = /\b(?:find(?: out)?|search|research|compare|summari[sz]e|check|list|tell me|look up|extract|which|what|how much|read|prices?)\b/i;
const visible = /\b(?:visibly|on (?:my |the )?screen|in (?:my |the )?browser|on (?:my |the |the shared )?(?:vps|desktop)|in qutebrowser)\b/i;
const background = /\b(?:in (?:the )?background|background only|without (?:opening|showing)|no (?:visible )?browser|headless(?:ly)?)\b/i;
const backgroundTool = /\b(?:use|using|via|with|in) (?:the )?(?:playwright|obscura)\b/i;
const noBackground = /\b(?:no|without|avoid|do not use|don['’]?t use) (?:the )?(?:background|playwright|obscura)\b/i;
const browserWindow = /^(?:open(?: up)?|launch|start|bring up|show me) (?:(?:the|a|your) )?(?:(?:bot(?:['’]s)? |web )?browser|qutebrowser|firefox)(?: window)?(?: on (?:the )?(?:shared )?(?:vps(?: desktop)?|desktop))?(?: please)?[.!?]*$/i;
const desktopPrefix = /^use (?:the )?(?:shared )?(?:vps|desktop|qutebrowser|firefox|browser) to /i;
const account = /\b(?:my|our) (?:recent |latest |unread |last |new |amazon |gmail |outlook )*(?:e-?mails?|mail|gmail|messages?|inbox|orders?|calendar|appointments?|events?|account|contacts?)\b/i;

function openingSite(command: string, continuing: boolean) {
  const direct = /^(?:open(?: up)?|visit|load|navigate to|go to|browse to|pull up|launch|bring up|show me)\s+(.+)/i.exec(command);
  if (!direct) return false;
  const first = direct[1]!.split(/\s+(?:and|then|so|but)\s+|[,;]/i, 1)[0]!;
  if (/^source\b/i.test(first)) return false;
  if (/https?:\/\/|\b(?:website|webpage)\b/i.test(first)) return true;
  if (local.test(first)) return false;
  if (address.test(first) || webObject.test(first)) return true;
  if (continuing && /^(?:it|that|this|there)(?:\s+(?:please|again))?[.!?]*$/i.test(first)) return true;
  if (/^show me\b/i.test(command) && research.test(first)) return false;
  return service.test(first) || visible.test(command) || /^(?:visit|browse to|navigate to)\b/i.test(command);
}

export function browserIntent(text: string, continuing = false): BrowserIntent {
  const request = text.trim().slice(0, 4000).replace(/\s+/g, " ").replace(prefix, "");
  if (explicitlySelectsChrome(request) || /^(?:["“'`]|(?:explain|translate|rewrite|write|implement|debug|how (?:can|do|would) (?:i|you))\b)/i.test(request)) return "context";
  if (/^(?:why|when|what does)\b/i.test(request) && !/[?!]\s+\S/.test(request)) return "context";
  if (/^(?:do not|don['’]?t|never|avoid|without)\s+(?:open|show|visit|launch|browse)/i.test(request)) return "background";
  if (browserWindow.test(request.replace(desktopPrefix, ""))) return "window";
  const clauses = request.split(/\s+(?:and|then|while|but)\s+|[?!.,;]\s+/i).map(part => part.replace(prefix, ""));
  const desktopOnly = noBackground.test(request);
  const referencedSite = continuing || address.test(request) || webObject.test(request) || service.test(request);
  const required = clauses.some((clause, index) => {
    const command = clause.replace(desktopPrefix, "");
    const desktop = visible.test(clause) || desktopPrefix.test(clause);
    if (!desktop && !desktopOnly && (background.test(clause) || backgroundTool.test(clause))) return false;
    if (browserWindow.test(command) && /^(?:search|browse|look up|find|visit|navigate)\b/i.test(clauses[index + 1] ?? "")) return true;
    if (openingSite(command, continuing || (index > 0 && referencedSite))) return true;
    if (/^(?:open|visit)$/i.test(command) && referencedSite && research.test(clauses[index + 1] ?? "")) return true;
    if (continuing && /^(?:continue on (?:this|that) page|go back|open (?:the )?(?:first|next|second|last) (?:one|result)|click (?:on )?(?:it|that|the|this))\b/i.test(command)) return true;
    return desktop && /^(?:search|browse|check|look up|find|navigate)\b/i.test(command);
  });
  if (required) {
    const task = request.replace(/^(?:search for|find) and (?:then )?/i, "").replace(/https?:\/\/\S+/gi, "");
    return !desktopOnly && (research.test(task) || backgroundTool.test(task)) && !account.test(task) ? "mixed" : "visible";
  }
  if (background.test(request) || backgroundTool.test(request)) return "background";
  if (account.test(request)) return "account";
  if (continuing && /\b(?:alternatives?|cheaper|same|this|that|these|those|it|here|there|more|next|previous|instead)\b/i.test(request)) return "context";
  return research.test(request) || address.test(request) || webObject.test(request) || service.test(request) ? "background" : "context";
}

export function browserInstructions(intent: BrowserIntent, occupied: boolean, history: string): string {
  const required = intent === "visible" || intent === "mixed";
  const selected = intent === "window" ? "Browser window only. Open this bot's VPS browser, bring it to the front and verify the window with its current title. A blank tab is fine. Leave existing tabs unchanged and make no claim about a website." :
    required ? "Visible execution REQUIRED on the shared VPS. Background results alone cannot complete this request. On a retry, resume the pending site. Ask if the destination is unclear." :
    intent === "account" ? "Prefer a connected API for account data unless asked to open it. Use only this bot's authorized profile for browser access." :
    intent === "background" ? "Prefer fast, accurate background research. Respect explicit tool and visibility choices." :
    "Use the conversation to decide. Prefer the same visible tab for follow-ups to visible work. Use a connected API for account queries.";
  const researchPlan = intent === "mixed" ? " Navigate visibly to the page showing the answer and research independently via Playwright in parallel when available." : "";
  const busy = occupied && intent === "window" ? " Desktop unavailable. Ask before opening the browser later. Do not queue or take over." : occupied ? " Desktop unavailable. Do independent research where possible, then ask whether to open it later. Do not queue or take over." : "";
  return ' ' + selected + researchPlan + busy + history;
}

export const SHARED_BROWSER_RULES =
  " Opening or showing a site means visibly on the VPS. Check get_shared_desktop_status first. If free, call open_bot_browser with prepare_only=true without start_session. Inspect the fresh desktop state (text when reliable) before calling open_bot_browser with no arguments. If it explicitly says the call was not performed and asks for fresh state, call get_desktop_state and retry once. Inspect the returned window_id with get_window_state, including PID if supported, then bring it to the front. For site requests, navigate in that window using Cua, even if Playwright already found the answer. In Qutebrowser use :open (-t for a new tab) with the URL or search terms and press Return. Read fresh state after changes. Prefer current element_token by role and label. Check field values, destination and receipt. Use images only for visual details or coordinates. Get capture counts with get_shared_desktop_status(include_diagnostics=true) when asked. While loading, recheck state. For a known title, verify_visible_page with window_id also refreshes text. Use a distinctive part of the displayed title, never guess from the URL. Only report a site as open after page confirmation. Label background findings as such. Reuse safe tabs, preserve unsaved work, and leave tabs open until asked to close them. If busy, do independent research and ask before opening later. Use Qutebrowser by default. Firefox requires an explicit request or OpenBot’s three-failure notice. Only use Chrome on explicit request. For information only, choose the fastest reliable available API, search or Playwright. Playwright and Obscura are background tools and cannot prove a VPS action. Reuse discovered tools. Extract relevant fields and links instead of printing full snapshots. Check the current Playwright schema, pass the snapshot reference as target when required and wait for an effect only after a successful click. Never repeat an action with an uncertain outcome. For public read-only rendering failures try Obscura if available. Respect access restrictions and rate limits. Ask in bold for on-screen sign-in or CAPTCHA help. Never ask for secrets in chat. Attach screenshots only on explicit request.";
