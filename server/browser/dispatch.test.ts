import { describe, expect, it, vi } from "vitest";
import type { CdpPage } from "./cdp/page.ts";
import { BROWSER_CONTROL_REFUSAL, ProfileControl } from "./control.ts";
import { executeTool, type ToolContext } from "./dispatch.ts";
import { TabRegistry } from "./tabs.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function dialogFixture() {
  const answerDialog = vi.fn(async (_answer: { accept: boolean; promptText?: string }) => ({ type: "prompt" }));
  const tabs = new TabRegistry();
  const tab = tabs.add({ targetId: "dialog-page", closed: false, invalidateRefs: vi.fn(), answerDialog } as unknown as CdpPage, "agent", null);
  const control = new ProfileControl(() => tabs.list());
  const unexpected = () => { throw new Error("unexpected non-dialog browser operation"); };
  const context: ToolContext = {
    tabs, control, active: () => tab, deadline: Date.now() + 15_000,
    get browser() { return unexpected(); },
    openTab: async () => unexpected(), closeTab: async () => unexpected(), closeBrowser: async () => unexpected(),
    pointer: () => undefined, paused: (_tab, work) => work(), health: () => null,
    secretOnPage: async () => false, saveScreenshot: unexpected, downloads: () => [],
  };
  const answer = () => executeTool(context, { name: "agent_browser_dialog", input: { accept: true, promptText: "fixture" } });
  return { tab, control, answerDialog, answer };
}

describe("dialog dispatch control", () => {
  it("answers under the tab's agent admission", async () => {
    const { control, answerDialog, answer } = dialogFixture();
    answerDialog.mockImplementationOnce(async () => {
      expect(control.agents).toBe(1);
      return { type: "prompt" };
    });
    expect(await answer()).toMatchObject({ content: [{ text: "Accepted the prompt dialog." }] });
    expect(answerDialog).toHaveBeenCalledExactlyOnceWith({ accept: true, promptText: "fixture" });
    expect(control.agents).toBe(0);
  });

  it("refuses closing browsers before sending a dialog answer", async () => {
    const { control, answerDialog, answer } = dialogFixture();
    control.closing = true;
    await expect(answer()).rejects.toThrow("browser is closing");
    expect(answerDialog).not.toHaveBeenCalled();
  });

  it("cancels a queued dialog answer when its tab closes", async () => {
    const { tab, answerDialog, answer } = dialogFixture(), pending = deferred(), entered = deferred();
    const blocker = tab.control.system(async () => { entered.resolve(); await pending.promise; });
    await entered.promise;
    const result = expect(answer()).rejects.toThrow("tab is closed");
    const closing = tab.control.close();
    pending.resolve();
    await Promise.all([blocker, closing, result]);
    expect(answerDialog).not.toHaveBeenCalled();
  });

  it("interrupts queued dialog answers when a person takes control", async () => {
    const { tab, control, answerDialog, answer } = dialogFixture(), pending = deferred();
    const blocker = tab.control.system(() => pending.promise);
    const result = expect(answer()).rejects.toThrow(BROWSER_CONTROL_REFUSAL);
    const taking = control.take("person");
    pending.resolve();
    await Promise.all([blocker, taking, result]);
    expect(answerDialog).not.toHaveBeenCalled();
    expect(control.ready).toBe(true);
  });

  it("drains an in-flight dialog answer before takeover and refuses its stale response", async () => {
    const { control, answerDialog, answer } = dialogFixture(), entered = deferred(), pending = deferred();
    answerDialog.mockImplementationOnce(async () => { entered.resolve(); await pending.promise; return { type: "prompt" }; });
    const result = expect(answer()).rejects.toThrow(BROWSER_CONTROL_REFUSAL);
    await entered.promise;
    const taking = control.take("person");
    expect(control.agents).toBe(1);
    expect(control.ready).toBe(false);
    pending.resolve();
    expect(await taking).toEqual({ waited: true, stale: false });
    await result;
    expect(control.agents).toBe(0);
    expect(answerDialog).toHaveBeenCalledTimes(1);
  });
});
