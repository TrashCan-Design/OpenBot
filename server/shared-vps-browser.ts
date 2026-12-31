import { explicitlySelectsFirefox } from "./browser-dual-routing.ts";
import { desktopBrowserProgram, desktopProfileKey, desktopWindow, FIREFOX_NOTICE, type DesktopBrowser, type DesktopWindow } from "./host/desktop-browser.ts";
import { defaultRunner, vpsDockerArgs, type VpsCommandRunner } from "./vps-computer.ts";

export const desktopBrowserTool = {
  name: "open_bot_browser",
  description: "On a free desktop first use prepare_only to claim control and check fresh desktop state. Then call without arguments to open or locate this bot's own persistent browser profile and return its exact window ID for get_window_state.",
  inputSchema: { type: "object", properties: { prepare_only: { type: "boolean", description: "Claim and observe only. Does not launch or change the browser." } }, additionalProperties: false },
};

export const verifyPageTool = {
  name: "verify_visible_page",
  description: "After get_window_state, verify this bot's foreground browser. Give a distinctive part of the displayed title. For a browser launch alone, about:blank can confirm the window. Website requests require the requested page.",
  inputSchema: { type: "object", properties: {
    title: { type: "string", minLength: 2, maxLength: 150 },
    window_id: { type: "integer", minimum: 1, description: "For a previously observed title, refresh missing text state and verify the assigned window in one call." },
  }, required: ["title"], additionalProperties: false },
};

// XFCE's active window is independent of the window Cua inspected. Check both the XID and the process start time against PID reuse.
const foregroundPage = String.raw`import os,sys,json,ctypes as c
os.environ.update(DISPLAY=':1',XAUTHORITY='/home/cua/.Xauthority')
gtk=c.CDLL('libgtk-3.so.0')
wnck=c.CDLL('libwnck-3.so.0')
gtk.gtk_init(None,None)
wnck.wnck_screen_get_default.restype=c.c_void_p
wnck.wnck_screen_get_active_window.restype=c.c_void_p
wnck.wnck_window_get_xid.restype=c.c_ulong
wnck.wnck_window_get_name.restype=c.c_char_p
screen=c.c_void_p(wnck.wnck_screen_get_default())
if not screen: sys.exit(1)
wnck.wnck_screen_force_update(screen)
active=c.c_void_p(wnck.wnck_screen_get_active_window(screen))
if len(sys.argv)==1:
 wnck.wnck_screen_get_window_manager_name.restype=c.c_char_p
 if not wnck.wnck_screen_get_window_manager_name(screen): sys.exit(1)
 kind=wnck.wnck_window_get_window_type(active) if active else 1
 print(json.dumps('desktop' if kind==1 else 'window' if kind==0 and wnck.wnck_window_get_pid(active)>0 else 'unknown'))
 sys.exit(0)
pid,start,xid=sys.argv[1:4]
if len(sys.argv)==5:
 wnck.wnck_window_get_transient.restype=c.c_void_p
 parent=wnck.wnck_window_get_transient(active) if active else None
 if (parent and wnck.wnck_window_get_xid(c.c_void_p(parent))==int(xid) and
     wnck.wnck_window_get_pid(active)==int(pid) and wnck.wnck_window_get_window_type(active)==3 and
     open('/proc/'+pid+'/stat').read().rsplit(')',1)[1].split()[19]==start):
  print(json.dumps(wnck.wnck_window_get_xid(active)))
 else: print('null')
 sys.exit(0)
title=''
if active and wnck.wnck_window_get_xid(active)==int(xid) and wnck.wnck_window_get_pid(active)==int(pid) and not wnck.wnck_window_is_minimized(active):
 if open('/proc/'+pid+'/stat').read().rsplit(')',1)[1].split()[19]==start:
  title=(wnck.wnck_window_get_name(active) or b'').decode('utf-8','replace')[:512]
print(json.dumps(title))`;

function foregroundResult(value: unknown, expected: string, matched?: (title: string) => void): "inactive" | "blank" | "loading" | "page" | "different" {
  if (typeof value !== "string" || !value.trim()) return "inactive";
  const title = value.toLowerCase().replace(/\s*[-–—|]\s*(?:(?:mozilla )?firefox|qutebrowser).*$/, "").trim();
  if (title.includes("about:blank") || /^(?:new tab|blank|about:newtab)\b/.test(title)) return "blank";
  if (/^(?:loading\b|\[\s*\d{1,3}%\s*\]|\d{1,3}%\s*[-–—|])/.test(title)) return "loading";
  const fragment = expected.toLowerCase().trim();
  if (fragment.length < 2 || /^(?:about:|problem loading|error|access denied|just a moment|qutebrowser|mozilla firefox|firefox)\b/i.test(title) || !title.includes(fragment)) return "different";
  matched?.(title);
  return "page";
}

export function createSharedBrowser(input: {
  alias: string; container: string; botId: string; session: string; prompt: string;
  notify(message: string): void | Promise<void>;
}, run: VpsCommandRunner = defaultRunner) {
  if (!/^[a-f0-9]{64}$/.test(input.container)) throw new Error("A managed browser requires an immutable desktop ID.");
  const key = desktopProfileKey(input.botId, input.session);
  let browser: DesktopBrowser = explicitlySelectsFirefox(input.prompt) ? "firefox" : "qutebrowser";
  let failures = 0;
  let opened: DesktopWindow | undefined;
  let fallback = false;
  const open = async (current: () => boolean) => {
    opened = undefined;
    const error = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    const deadline = Date.now() + 105_000;
    while (current() && Date.now() < deadline) {
      if (browser === "qutebrowser" && failures === 3) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([input.notify(FIREFOX_NOTICE), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Notification timed out")), Math.min(5_000, deadline - Date.now()));
        })]); }
        catch { return error("Firefox was not opened because the user notification failed."); }
        finally { clearTimeout(timer); }
        if (!current() || Date.now() >= deadline) break;
        browser = "firefox";
        fallback = true;
      }
      const args = ["exec", "-u", "cua", input.container, "/opt/venv/bin/python", "-I", "-c", desktopBrowserProgram, browser, key, "", "", "open"];
      const { stdout } = await run(vpsDockerArgs(input.alias, args), { timeoutMs: Math.max(1, Math.min(24_000, deadline - Date.now())) });
      const window = desktopWindow(stdout);
      if (window) {
        failures = 0;
        if (!current()) return error("Desktop control ended before the browser could open.");
        opened = window;
        return { content: [{ type: "text", text: `Use this bot's ${browser} window_id ${window.window} (PID ${window.pid}). Read get_window_state for this window before acting. Do not reuse earlier browser references.` }] };
      }
      if (browser === "firefox") return error("Firefox could not start in this bot's profile. No other browser was selected.");
      failures++;
    }
    return error("Desktop control ended before the browser could open.");
  };
  return Object.assign(open, {
    readTarget: () => opened && { pid: opened.pid, window_id: opened.window },
    info: () => opened && { browser, fallback, window: opened.window },
    targets: (args: Record<string, unknown>) => !!opened && String(args.window_id) === String(opened.window) &&
      (args.pid == null || String(args.pid) === String(opened.pid)),
    async fileDialog() {
      const window = opened;
      if (!window) return;
      const args = ["exec", "-u", "cua", input.container, "/opt/venv/bin/python", "-I", "-c", foregroundPage,
        String(window.pid), window.start, String(window.window), "dialog"];
      const { stdout } = await run(vpsDockerArgs(input.alias, args), { timeoutMs: 4_000 });
      const xid = JSON.parse(stdout);
      if (opened === window && Number.isSafeInteger(xid) && xid > 0 && xid !== window.window) return { window_id: xid, pid: window.pid };
    },
    async inspectDesktop() {
      const args = ["exec", "-u", "cua", input.container, "/opt/venv/bin/python", "-I", "-c", foregroundPage];
      const { stdout } = await run(vpsDockerArgs(input.alias, args), { timeoutMs: 4_000 });
      const state: unknown = JSON.parse(stdout);
      return state === "window" || state === "desktop" ? state : undefined;
    },
    async checkForeground(title: string, matched?: (title: string) => void) {
      const window = opened;
      if (!window) return "inactive";
      const args = ["exec", "-u", "cua", input.container, "/opt/venv/bin/python", "-I", "-c", foregroundPage,
        String(window.pid), window.start, String(window.window)];
      const { stdout } = await run(vpsDockerArgs(input.alias, args), { timeoutMs: 8_000 });
      return window === opened ? foregroundResult(JSON.parse(stdout), title, matched) : "inactive";
    },
  });
}
