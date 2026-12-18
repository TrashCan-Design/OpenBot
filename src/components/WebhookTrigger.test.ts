// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@/state/store";
import type { WebhookTrigger } from "@/lib/webhooks";

const request = vi.hoisted(() => vi.fn(async () => ({ webhook: { id: "fixture-hook" } })));
vi.mock("@/state/store", async original => ({ ...await original<typeof import("@/state/store")>(), api: request }));
const { BotEditorStore, initialState } = await import("@/state/store");
const { WebhookEditor } = await import("./WebhookTrigger");
const bot = { id: "scout", name: "Scout", color: "green", computer: "cloud", cloudBackend: "vps", modelSelection: { instanceId: "fixture", model: "fixture" } } as Bot;
let root: Root | undefined;
afterEach(() => { root?.unmount(); root = undefined; document.body.innerHTML = ""; request.mockClear(); });
function mount(runOn: "maus" | "cloud") {
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const webhook = { id: "fixture-hook", name: "Fixture", prompt: "Run the fixture", botId: bot.id, runOn, enabled: true, schedule: undefined, eventTypes: [] } as unknown as WebhookTrigger;
  const value = { state: { ...initialState, config: { box: { configured: true } } as typeof initialState.config }, dispatch: vi.fn(), flushBotPatches: async () => null, refreshInstances: async () => {}, refreshModels: async () => {} };
  flushSync(() => root!.render(createElement(BotEditorStore, { value, children: createElement(WebhookEditor, { bots: [bot], webhook, onClose: vi.fn(), onCredential: vi.fn() }) })));
  return container;
}
function press(label: string) {
  const button = [...document.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
  expect(button).toBeDefined();
  flushSync(() => button!.click());
}

describe("webhook computer destination", () => {
  it("requires replacing a retired destination before saving", async () => {
    const container = mount("cloud");
    press("Save");
    expect(request).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Managed cloud computers are unavailable");
    expect(container.textContent).not.toContain("Boat");
    press("Bot’s current setup");
    press("Save");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const [path, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/webhooks/fixture-hook");
    expect(JSON.parse(String(init.body))).toMatchObject({ runOn: "maus", botId: "scout" });
  });

  it("keeps configured VPS work on the bot's existing setup", async () => {
    mount("maus");
    press("Save");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const [, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ runOn: "maus", botId: "scout" });
  });
});
