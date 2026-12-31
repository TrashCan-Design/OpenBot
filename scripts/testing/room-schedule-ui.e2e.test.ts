import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { agentBrowser, ensureUiBrowser, sessionEnv } from "./control-omb-ui.ts";
import { launchOwnHomeFixture } from "./own-home-fixture.ts";
import { mountPreview, type MountedPreview } from "./preview-fixture.ts";

it.skipIf(process.env.OMB_UI_E2E !== "1")("edits a room post at phone width without losing its precise send time", async () => {
  const tools = await ensureUiBrowser();
  const fixture = await launchOwnHomeFixture();
  const env = sessionEnv({ home: fixture.root, session: "omb-edit-" + process.pid, chrome: tools.chrome });
  const browser = (...args: string[]) => agentBrowser(tools.binary, env, args, 120_000);
  const evaluate = async (script: string) => (await browser("eval", script)).result;
  const wait = (script: string, timeout = 30_000) => expect.poll(() => evaluate(script), { timeout, interval: 300 }).toBe(true);
  const click = (label: string, scope = "document") => wait(`(() => {
    const name = ${JSON.stringify(label)};
    const button = [...${scope}?.querySelectorAll('button') ?? []].find(b =>
      !b.disabled && (b.textContent.trim() === name || b.title === name));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  const dialog = 'document.querySelector("dialog[open]")';
  const fits = () => evaluate(`(() => {
    const d = ${dialog};
    return innerWidth === 360 && d.scrollWidth === d.clientWidth &&
      d.getBoundingClientRect().left >= 0 && d.getBoundingClientRect().right <= innerWidth;
  })()`);
  let preview: MountedPreview | undefined;
  try {
    const main = await fixture.addServer("Main", { OPENBOT_MAX_CONCURRENT_TURNS: "1" });
    const { bot } = (await main.as("POST", "/api/bots", {
      name: "Pepper", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    })).body;
    const { group } = (await main.as("POST", "/api/groups", {
      name: "Edit room", memberIds: [bot.id], setup: { bulletin: "", defaultResponder: { kind: "everyone" } },
    })).body;
    const path = `/api/groups/${group.id}/tasks/${group.threadId}/schedules`;
    const at = Math.floor(Date.now() / 60_000) * 60_000 + 3_615_134;
    const id = randomUUID();
    const original = await main.as("POST", path, {
      action: "schedule", id, at, text: "@Pepper first", confirmed: true, memberIds: [bot.id], responderIds: [bot.id],
    });
    expect(original.status).toBe(200);
    preview = await mountPreview({ info: { url: main.base } }, {
      entry: "/scripts/testing/threads-preview.tsx", route: "/__threads.html", title: "Schedule check",
      logLevel: "error", proxyHeaders: { Authorization: "Bearer " + main.token },
    });
    await browser("set", "viewport", "1280", "850");
    await browser("open");
    await evaluate(`location.replace(${JSON.stringify(preview.previewUrl)}); true`);
    await wait(`(() => {
      const room = document.querySelector('[data-sidebar-group-row="${group.id}"]');
      if (!room) return false;
      room.click();
      return true;
    })()`, 90_000);
    await click("Schedule a room message");
    await wait('!!document.querySelector("dialog[open] li")');
    await browser("set", "viewport", "360", "720");
    await click("Edit", dialog);
    await wait('!!document.querySelector("dialog textarea")');
    const text = "@Pepper changed " + "q".repeat(96);
    await evaluate(`(() => {
      const field = document.querySelector("dialog textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    await click("Review changes", dialog);
    await wait('document.querySelector("dialog")?.innerText.includes("Confirm changes")');
    expect(await fits()).toBe(true);
    await click("Confirm changes", dialog);
    await wait('document.querySelector("dialog li")?.innerText.includes("changed")');
    expect(await fits()).toBe(true);
    const listed = await main.as("POST", path, { action: "list" });
    expect(listed.body.schedules).toMatchObject([{ id, at, text, status: "pending", revision: expect.any(String) }]);
    expect(listed.body.schedules[0].revision).not.toBe(original.body.schedules[0].revision);
  } finally {
    if (preview) await browser("close").catch(() => {});
    try { await preview?.close(); } finally { await fixture.close(); }
  }
}, 240_000);
