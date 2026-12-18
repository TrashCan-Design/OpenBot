import { explicitlySelectsFirefox } from "./browser-dual-routing.ts";
import { desktopBrowserProgram, desktopProfileKey, desktopWindow, FIREFOX_NOTICE, type DesktopBrowser } from "./host/desktop-browser.ts";
import { defaultRunner, vpsDockerArgs, type VpsCommandRunner } from "./vps-computer.ts";

export const desktopBrowserTool = {
  name: "open_bot_browser",
  description: "Open or locate this bot's own persistent browser profile. Returns its exact window ID for get_window_state and foreground Cua input. Call before browsing, even if a browser is visible.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export function createSharedBrowser(input: {
  alias: string; container: string; botId: string; session: string; prompt: string;
  notify(message: string): void | Promise<void>;
}, run: VpsCommandRunner = defaultRunner) {
  if (!/^[a-f0-9]{64}$/.test(input.container)) throw new Error("A managed browser requires an immutable desktop ID.");
  const key = desktopProfileKey(input.botId, input.session);
  let browser: DesktopBrowser = explicitlySelectsFirefox(input.prompt) ? "firefox" : "qutebrowser";
  let failures = 0;
  return async (current: () => boolean) => {
    const error = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    while (current()) {
      if (browser === "qutebrowser" && failures === 3) {
        try { await input.notify(FIREFOX_NOTICE); }
        catch { return error("Firefox was not opened because the user notification failed."); }
        if (!current()) break;
        browser = "firefox";
      }
      const args = ["exec", "-u", "cua", input.container, "/opt/venv/bin/python", "-I", "-c", desktopBrowserProgram, browser, key, "", "", "open"];
      const { stdout } = await run(vpsDockerArgs(input.alias, args), { timeoutMs: 24_000 });
      const window = desktopWindow(stdout);
      if (window) {
        failures = 0;
        return { content: [{ type: "text", text: `Use this bot's ${browser} window_id ${window.window} (PID ${window.pid}). Read get_window_state for this window before acting. Do not reuse earlier browser references.` }] };
      }
      if (browser === "firefox") return error("Firefox could not start in this bot's profile. No other browser was selected.");
      failures++;
    }
    return error("Desktop control ended before the browser could open.");
  };
}
