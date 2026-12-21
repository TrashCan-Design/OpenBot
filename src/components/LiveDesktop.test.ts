// @vitest-environment happy-dom
// The live desktop's own lifecycle, with the connection played by the test.
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Events = { connected(): void; disconnected(): void; stage(stage: string): void };
const fixture = vi.hoisted(() => ({
  attempts: [] as Array<{ target: string; events: Events; client: { focus: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } }>,
  refuse: false,
  stall: false,
  typed: [] as string[],
}));
vi.mock("@/lib/desktop-connection", () => ({
  DesktopUnreachable: class extends Error {},
  connectDesktop: async (_screen: HTMLElement, target: string, options: { events: Events }) => {
    if (fixture.refuse) throw new Error("https://private:secret@vps/?token=fixture-secret");
    if (fixture.stall) return new Promise(() => {});
    const client = { focus: vi.fn(), disconnect: vi.fn() };
    fixture.attempts.push({ target, events: options.events, client });
    return client;
  },
  typeOnDesktop: (_client: unknown, text: string) => fixture.typed.push(text),
}));
vi.mock("./DesktopCapabilities", () => ({
  useCaptionChrome: () => ({ padClass: undefined, dragProps: {}, noDragStyle: undefined }),
  useDesktopCapabilities: () => ({ ready: true, capabilities: { windowChrome: "native" } }),
}));

const { LiveDesktop } = await import("./LiveDesktop");
let root: Root;
let props: Parameters<typeof LiveDesktop>[0];
const draw = (patch: Partial<typeof props> = {}) => {
  props = { ...props, ...patch };
  flushSync(() => root.render(createElement(LiveDesktop, props)));
};
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const settle = () => advance(0);
const state = () => document.querySelector<HTMLElement>("[data-live-desktop]")?.dataset.state;
const button = (label: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label || candidate.getAttribute("aria-label") === label);

beforeEach(async () => {
  vi.useFakeTimers();
  fixture.attempts = [];
  fixture.stall = false;
  fixture.refuse = false;
  fixture.typed = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = {
    target: "local/shared", threadId: "thread", botId: "scout", controlLeaseId: "fixture-lease-0123456789", name: "Scout", poster: null, expanded: false,
    onExpandedChange: vi.fn(), onHandBack: vi.fn(), handingBack: false, onUnreachable: vi.fn(),
  };
  draw();
  await settle();
});
afterEach(() => {
  root.unmount();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("the live desktop", () => {
  it("takes the keyboard once the desktop answers", () => {
    expect(state()).toBe("connecting");
    flushSync(() => fixture.attempts[0]!.events.connected());
    expect(state()).toBe("connected");
    expect(fixture.attempts[0]!.client.focus).toHaveBeenCalled();
  });

  it("retries an initial failure and shows a redacted actionable diagnostic before unreachable", async () => {
    flushSync(() => fixture.attempts[0]!.events.disconnected());
    expect(props.onUnreachable).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Check the VPS connection and retry");
    await advance(1_000); await settle();
    flushSync(() => fixture.attempts[1]!.events.disconnected());
    expect(props.onUnreachable).not.toHaveBeenCalled();
    await advance(5_000);
    expect(props.onUnreachable).toHaveBeenCalledTimes(1);
    expect(props.onUnreachable).toHaveBeenCalledWith(expect.objectContaining({ key: "desktopViewer.connectionFailed" }));
  });

  it("bounds a stalled connection and retries once", async () => {
    fixture.stall = true;
    draw({ target: "vps/stalled" }); await settle();
    await advance(45_000); await settle();
    expect(state()).toBe("disconnected");
    expect(document.body.textContent).toContain("connection timeout");
    expect(props.onUnreachable).not.toHaveBeenCalled();
    await advance(1_000); await advance(45_000); await settle();
    expect(props.onUnreachable).not.toHaveBeenCalled();
    await advance(5_000);
    expect(props.onUnreachable).toHaveBeenCalledTimes(1);
  });

  it("does not expose raw rejection details", async () => {
    fixture.refuse = true;
    draw({ target: "vps/refused" }); await settle();
    expect(document.body.textContent).toContain("Private connection details were omitted");
    expect(document.body.textContent).not.toMatch(/fixture-secret|private:secret|https:/);
  });

  it.each([
    ["socket", "open the live viewer connection"],
    ["greeting", "VNC service didn’t answer"],
    ["negotiation", "VNC service answered"],
    ["authentication", "rejected the viewer’s sign-in"],
    ["frame", "first live image"],
  ])("reports the shared viewer failure at %s after retry", async (stage, message) => {
    draw({ shared: true, target: "vps/scout" });
    await settle();
    flushSync(() => fixture.attempts.at(-1)!.events.disconnected());
    await advance(1_000);
    await settle();
    const retry = fixture.attempts.at(-1)!;
    retry.events.stage(stage);
    flushSync(() => retry.events.disconnected());
    const { panelErrorText } = await import("@/lib/computer-messages");
    expect(panelErrorText(vi.mocked(props.onUnreachable).mock.calls[0]![0])).toContain(message);
  });

  it("ignores old callbacks and pending retries after changing conversation", async () => {
    const old = fixture.attempts[0]!;
    flushSync(() => old.events.disconnected());
    draw({ threadId: "replacement" }); await settle();
    flushSync(() => { old.events.connected(); old.events.disconnected(); });
    expect(state()).toBe("connecting");
    await advance(2_000); await settle();
    expect(fixture.attempts).toHaveLength(2);
    expect(props.onUnreachable).not.toHaveBeenCalled();
  });

  it("a drop mid-session reconnects once by itself, then offers Reconnect", async () => {
    const wait = async (ms: number) => { await advance(ms); await settle(); };
    flushSync(() => fixture.attempts[0]!.events.connected());
    flushSync(() => fixture.attempts[0]!.events.disconnected());
    expect(state()).toBe("disconnected");
    expect(props.onUnreachable).not.toHaveBeenCalled();
    await wait(1_200);
    expect(fixture.attempts).toHaveLength(2);
    expect(fixture.attempts[0]!.client.disconnect).toHaveBeenCalled();
    flushSync(() => fixture.attempts[1]!.events.disconnected());
    await wait(1_500);
    expect(fixture.attempts, "no endless reconnect loop").toHaveLength(2);
    flushSync(() => button("Reconnect")!.click());
    await settle();
    expect(fixture.attempts).toHaveLength(3);
  });

  it("closes its connection when it goes away", () => {
    const client = fixture.attempts[0]!.client;
    root.unmount();
    expect(client.disconnect).toHaveBeenCalled();
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  it("full screen keeps the same connection and offers Exit, typing and Hand back", async () => {
    flushSync(() => fixture.attempts[0]!.events.connected());
    draw({ expanded: true });
    await settle();
    expect(fixture.attempts, "growing the view must not reconnect").toHaveLength(1);
    const field = document.querySelector<HTMLInputElement>("input[aria-label='Text to type on the desktop']")!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(field, "hunter2");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    flushSync(() => field.form!.requestSubmit());
    expect(fixture.typed).toEqual(["hunter2"]);
    flushSync(() => button("Exit fullscreen")!.click());
    expect(props.onExpandedChange).toHaveBeenCalledWith(false);
    flushSync(() => button("Hand control back")!.click());
    expect(props.onHandBack).toHaveBeenCalledTimes(1);
  });
});

it("ends a shared takeover when the automatic reconnect fails after a live frame", async () => {
  const onReady = vi.fn();
  draw({ shared: true, target: "vps/scout", onReady });
  await settle();
  const first = fixture.attempts.at(-1)!;
  flushSync(() => first.events.connected());
  expect(onReady).toHaveBeenLastCalledWith(true);
  draw({ suspended: true });
  expect(onReady).toHaveBeenLastCalledWith(false);
  expect(first.client).toMatchObject({ viewOnly: true });
  draw({ suspended: false });
  expect(first.client).toMatchObject({ viewOnly: false });
  flushSync(() => first.events.disconnected());
  expect(state()).toBe("connecting");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await advance(1_200);
  await settle();
  const retry = fixture.attempts.at(-1)!;
  expect(retry).not.toBe(first);
  flushSync(() => retry.events.disconnected());
  expect(props.onUnreachable).toHaveBeenCalledOnce();
  expect(onReady).toHaveBeenLastCalledWith(false);
});
