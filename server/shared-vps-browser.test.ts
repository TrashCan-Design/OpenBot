import { describe, expect, it, vi } from "vitest";
import { createSharedBrowser } from "./shared-vps-browser.ts";
import { desktopProfileKey } from "./host/desktop-browser.ts";

const desktop = { alias: "fixture", container: "c".repeat(64), botId: "alpha", session: "team", prompt: "Search the web", notify: async () => {} };
const ready = { stdout: JSON.stringify({ pid: 123, start: "7834", window: 456, profileDevice: 1, profileInode: 2 }), stderr: "" };
const failed = { stdout: '{"failed":true}', stderr: "" };

describe("shared VPS browser profiles", () => {
  it("waits for notice delivery and rechecks ownership before opening Firefox, once per turn", async () => {
    const events: string[] = [];
    let deliver!: () => void;
    const notify = vi.fn(async (message: string) => {
      expect(message).toContain("Switching to Firefox");
      await new Promise<void>(resolve => { deliver = resolve; });
      events.push("notified");
    });
    const open = createSharedBrowser({ ...desktop, notify }, async args => {
      expect(args.slice(0, 6)).toEqual(["-H", "ssh://fixture", "exec", "-u", "cua", desktop.container]);
      expect(args.at(-4)).toBe(desktopProfileKey("alpha", "team"));
      events.push(args.at(-5)!);
      return args.at(-5) === "firefox" ? ready : failed;
    });
    const pending = open(() => true);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(events).toEqual(Array(3).fill("qutebrowser"));
    deliver();
    expect((await pending).content[0]?.text).toContain("firefox window_id 456");
    await open(() => true);
    expect(events).toEqual(["qutebrowser", "qutebrowser", "qutebrowser", "notified", "firefox", "firefox"]);
  });

  it.each([
    ["", "Home", "inactive"],
    ["about:blank - qutebrowser", "about:blank", "blank"],
    ["New Tab — Mozilla Firefox", "New Tab", "blank"],
    ["Access Denied - qutebrowser", "Access Denied", "different"],
    ["[22%] Academic - Navrachana University - qutebrowser", "Academic", "loading"],
    ["22% - nuv.ac.in/academic/ - qutebrowser", "nuv.ac.in", "loading"],
    ["22% off books - qutebrowser", "books", "page"],
    ["Other site", "Academics", "different"],
    ["Academics - Navrachana University - qutebrowser", "Academics", "page"],
  ])("distinguishes the foreground window from page proof for %j", async (title, expected, result) => {
    const open = createSharedBrowser(desktop, async args => args.at(-1) === "open" ? ready : { stdout: JSON.stringify(title), stderr: "" });
    expect(await open.checkForeground(expected)).toBe("inactive");
    await open(() => true);
    expect(await open.checkForeground(expected)).toBe(result);
    expect(await open.checkForeground("qutebrowser")).not.toBe("page");
  });

  it("keeps a stable directory across turns and separates bots and audiences on one desktop", async () => {
    const run = vi.fn(async (_args: string[]) => ready);
    for (const [botId, session] of [["alpha", "team"], ["beta", "team"], ["alpha", "member"], ["alpha", "team"]] as const) {
      await createSharedBrowser({ ...desktop, botId, session }, run)(() => true);
    }
    const keys = run.mock.calls.map(([args]) => args.at(-4));
    expect(keys[0]).toBe(keys[3]);
    expect(new Set(keys).size).toBe(3);
    expect(keys.every(key => /^[a-f0-9]{64}$/.test(key!))).toBe(true);
  });

  it("resets consecutive failures on success and never automatically selects Chrome", async () => {
    const attempts = [failed, failed, ready, failed, failed, ready];
    const notify = vi.fn(), run = vi.fn(async (_args: string[]) => attempts.shift()!);
    const open = createSharedBrowser({ ...desktop, prompt: "Don't use Firefox", notify }, run);
    for (let i = 0; i < 2; i++) expect((await open(() => true)).content[0]?.text).toContain("qutebrowser");
    expect(notify).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([args]) => args.at(-5))).toEqual(Array(6).fill("qutebrowser"));
  });

  it("never retries an unacknowledged launch or accepts an unverified desktop", async () => {
    const notify = vi.fn(), run = vi.fn(async () => ({ stdout: "{}", stderr: "" }));
    await expect(createSharedBrowser({ ...desktop, notify }, run)(() => true)).rejects.toThrow("identity");
    expect(run).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect(() => createSharedBrowser({ ...desktop, container: "mutable" }, run)).toThrow("immutable");
  });

  it.each(["expired", "rejected"])("does not switch after %s delivery", async failure => {
    let live = true;
    const run = vi.fn(async () => failed);
    const notify = async () => { if (failure === "rejected") throw new Error("undelivered"); live = false; };
    expect(await createSharedBrowser({ ...desktop, notify }, run)(() => live)).toHaveProperty("isError", true);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("accepts a direct Firefox request without trying Qutebrowser or falling through to Chrome", async () => {
    const run = vi.fn(async (_args: string[]) => failed), notify = vi.fn();
    expect(await createSharedBrowser({ ...desktop, prompt: "Use Firefox", notify }, run)(() => true)).toHaveProperty("isError", true);
    expect(run.mock.calls.map(([args]) => args.at(-5))).toEqual(["firefox"]);
    expect(notify).not.toHaveBeenCalled();
  });
});
