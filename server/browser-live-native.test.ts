import { afterEach, describe, expect, it, vi } from "vitest";
import { nativePreviewFrame, nativeViewerCommandSpec, nativeViewerFrames, nativeViewerPng } from "./browser-live-native.ts";
const client = vi.hoisted(() => ({ rpc: vi.fn() }));
const registered = vi.hoisted(() => vi.fn());
const capture = vi.hoisted(() => vi.fn());
const admitted = vi.hoisted(() => vi.fn(async (_spec: unknown, current: () => void, run: (guard: () => void) => Promise<unknown>) => { current(); return run(current); }));
vi.mock("./browser/obscura.ts", () => ({ obscuraRuntimeClient: (spec: { command: string }) => spec.command === "native" ? client : undefined }));
vi.mock("./host/native-browser.ts", () => ({ qutebrowserRuntimeSpec: registered, withQutebrowserAdmission: admitted }));
vi.mock("./browser-relay.ts", () => ({ relayFrame: capture }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1cAAAAASUVORK5CYII=", "base64");
const spec = { command: "native", args: [], env: {} };

describe("registered native viewer", () => {
  it("captures native previews through the registered MCP client without executing its synthetic command", async () => {
    client.rpc.mockResolvedValueOnce({ content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] });
    const current = vi.fn();
    await expect(nativePreviewFrame({ ...spec, env: { AGENT_BROWSER_NAMESPACE: "obscura" } }, "s", current)).resolves.toEqual({ png: png.toString("base64"), format: "png" });
    expect(client.rpc).toHaveBeenCalledWith("tools/call", { name: "agent_browser_screenshot", arguments: {} }, 10000, current);
    expect(capture).not.toHaveBeenCalled();
  });

  it("refuses a preview that completes after its turn loses ownership", async () => {
    let active = true;
    client.rpc.mockImplementationOnce(async () => { active = false; return { content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] }; });
    await expect(nativePreviewFrame({ ...spec, env: { AGENT_BROWSER_NAMESPACE: "obscura" } }, "s", () => { if (!active) throw new Error("revoked"); })).rejects.toThrow(/revoked/);
  });

  it("rechecks the Qutebrowser registration inside relay discovery before capturing", async () => {
    const native = { command: "marker", args: ["generation"], env: { AGENT_BROWSER_NAMESPACE: "qutebrowser" } };
    const actual = { command: "/approved/agent-browser", args: [], env: {} };
    registered.mockReturnValueOnce(actual).mockReturnValueOnce(undefined);
    capture.mockImplementationOnce(async (_spec, _session, check) => { check(); return { png: png.toString("base64"), format: "jpeg" }; });
    await expect(nativePreviewFrame(native, "s", () => {})).rejects.toThrow(/registered/);
    expect(capture).toHaveBeenCalledWith(actual, "s", expect.any(Function));
  });

  it("accepts fresh transport copies for the same registered Qutebrowser generation", async () => {
    const native = { command: "marker", args: ["generation"], env: { AGENT_BROWSER_NAMESPACE: "qutebrowser" } };
    registered.mockImplementation(() => ({ command: "/approved/agent-browser", args: ["mcp"], env: { AGENT_BROWSER_SESSION: "q-physical" } }));
    const frame = { png: png.toString("base64"), format: "png" as const };
    capture.mockImplementationOnce(async (_spec, _session, check) => { check(); await Promise.resolve(); check(); return frame; });
    await expect(nativePreviewFrame(native, "s", () => {})).resolves.toEqual(frame);
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ env: { AGENT_BROWSER_SESSION: "q-physical" } }), "q-physical", expect.any(Function));
    expect(admitted).toHaveBeenCalledWith(native, expect.any(Function), expect.any(Function));
    expect(registered).toHaveBeenCalledTimes(4);
    registered.mockReset();
  });

  it("extracts dimensions from the native PNG and rejects invalid or oversized frames", () => {
    expect(nativeViewerPng(png.toString("base64"), 1)).toMatchObject({ type: "frame", seq: 1, format: "png", metadata: { deviceWidth: 1, deviceHeight: 1 } });
    const large = Buffer.from(png); large.writeUInt32BE(9000, 16);
    for (const value of [large.toString("base64"), Buffer.alloc(40).toString("base64"), "invalid"]) expect(() => nativeViewerPng(value, 1)).toThrow();
  });
  it("uses only the registered Qutebrowser transport and refuses expired registrations", () => {
    const native = { command: "marker", args: ["generation"], env: { AGENT_BROWSER_NAMESPACE: "qutebrowser" } };
    registered.mockReturnValueOnce({ command: "/approved/agent-browser", args: [], env: { AGENT_BROWSER_CDP: "http://127.0.0.1:1234/token" } });
    expect(nativeViewerCommandSpec(native).command).toBe("/approved/agent-browser");
    expect(() => nativeViewerCommandSpec(native)).toThrow(/registered/);
    expect(nativeViewerCommandSpec(spec)).toBe(spec);
  });
  it("fences a screenshot that finishes after viewer authority changes", async () => {
    let resolve!: (value: unknown) => void, current = true;
    client.rpc.mockImplementationOnce(async () => new Promise((done) => { resolve = done; }));
    const send = vi.fn(), fail = vi.fn();
    const frames = nativeViewerFrames(spec, () => { if (!current) throw new Error("stale"); }, send, fail)!;
    await vi.waitFor(() => expect(client.rpc).toHaveBeenCalledOnce());
    current = false; resolve({ content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] });
    await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce());
    expect(send).not.toHaveBeenCalled(); frames.close();
  });
  it("stops requesting frames while two remain unacknowledged and closes cleanly", async () => {
    vi.useFakeTimers(); client.rpc.mockResolvedValue({ content: [{ type: "image", mimeType: "image/png", data: png.toString("base64") }] });
    const frames = nativeViewerFrames(spec, () => {}, vi.fn(), vi.fn())!;
    await vi.advanceTimersByTimeAsync(2000);
    expect(client.rpc).toHaveBeenCalledTimes(2);
    frames.ack(2); await vi.advanceTimersByTimeAsync(500);
    expect(client.rpc).toHaveBeenCalledTimes(3);
    frames.close(); await vi.advanceTimersByTimeAsync(1000);
    expect(client.rpc).toHaveBeenCalledTimes(3);
  });
});
