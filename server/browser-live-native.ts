import { obscuraRuntimeClient } from "./browser/obscura.ts";
import type { BrowserSpawnSpec } from "./browser-runtime.ts";
import { qutebrowserRuntimeSpec, withQutebrowserAdmission } from "./host/native-browser.ts";
import { relayFrame } from "./browser-relay.ts";

type Message = Record<string, unknown>;
export function nativeViewerCommandSpec(spec: BrowserSpawnSpec): BrowserSpawnSpec {
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser") return spec;
  const registered = qutebrowserRuntimeSpec(spec);
  if (!registered) throw new Error("The Qutebrowser viewer session is no longer registered.");
  return registered;
}

export async function nativePreviewFrame(spec: BrowserSpawnSpec, session: string, current: () => void): Promise<{ png: string; format: "png" | "jpeg" }> {
  current();
  if (spec.env.AGENT_BROWSER_NAMESPACE === "obscura") {
    const client = obscuraRuntimeClient(spec);
    if (!client) throw new Error("The native preview generation is unavailable.");
    const result = await client.rpc("tools/call", { name: "agent_browser_screenshot", arguments: {} }, 10_000, current) as { isError?: boolean; content?: { type?: string; mimeType?: string; data?: string }[] };
    current();
    if (obscuraRuntimeClient(spec) !== client) throw new Error("The native preview generation changed.");
    const image = result.content?.find((part) => part.type === "image" && part.mimeType === "image/png");
    if (result.isError || !image?.data) throw new Error("The native preview is unavailable.");
    nativeViewerPng(image.data, 1);
    return { png: image.data, format: "png" };
  }
  return withQutebrowserAdmission(spec, current, async (guard) => {
    const actual = nativeViewerCommandSpec(spec);
    const check = () => { guard(); if (spec.env.AGENT_BROWSER_NAMESPACE === "qutebrowser") nativeViewerCommandSpec(spec); };
    const frame = await relayFrame(actual, actual.env.AGENT_BROWSER_SESSION ?? session, check);
    check();
    return frame;
  });
}

export function nativeViewerFrames(spec: BrowserSpawnSpec, current: () => void, send: (message: Message) => void, fail: () => void): { ack(seq: number): void; close(): void } | undefined {
  const client = obscuraRuntimeClient(spec);
  if (!client) return;
  let closed = false, sequence = 0, pending = 0;
  let timer: NodeJS.Timeout | undefined;
  const check = () => { if (closed) throw new Error("Native viewer closed."); current(); };
  const poll = async () => {
    try {
      check();
      if (pending < 2) {
        const result = await client.rpc("tools/call", { name: "agent_browser_screenshot", arguments: {} }, 10_000, check) as { isError?: boolean; content?: { type?: string; data?: string; mimeType?: string }[] };
        check();
        const image = result.content?.find((part) => part.type === "image" && part.mimeType === "image/png");
        if (result.isError || !image?.data) throw new Error("Native viewer screenshot was unavailable.");
        const frame = nativeViewerPng(image.data, ++sequence);
        pending++; send(frame);
      }
    } catch {
      if (!closed) { closed = true; fail(); }
      return;
    }
    if (!closed) { timer = setTimeout(() => { void poll(); }, 500); timer.unref(); }
  };
  queueMicrotask(() => { void poll(); });
  return { ack(seq) { if (seq <= sequence) pending = Math.max(0, sequence - seq); }, close() { closed = true; clearTimeout(timer); } };
}

export function nativeViewerPng(data: string, seq: number): Message {
  if (data.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error("Invalid native viewer frame.");
  const bytes = Buffer.from(data, "base64");
  if (bytes.length < 33 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("Invalid native viewer PNG.");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) throw new Error("Native viewer frame is too large.");
  return { type: "frame", seq, data, format: "png", metadata: { deviceWidth: width, deviceHeight: height, offsetTop: 0, pageScaleFactor: 1, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1000 } };
}

export async function prepareNativeViewerSpec(prepare: (current: () => void) => Promise<BrowserSpawnSpec>, hooks: {
  current(): void;
  started(): void;
  waiting(): void;
  failed(): void;
  signal: AbortSignal;
  response: import("node:http").ServerResponse;
}): Promise<BrowserSpawnSpec | undefined> {
  hooks.current(); hooks.started(); hooks.waiting();
  const timer = setInterval(hooks.waiting, 10_000); timer.unref();
  const stop = () => clearInterval(timer);
  hooks.response.once("close", stop); hooks.response.once("error", stop); hooks.signal.addEventListener("abort", stop, { once: true });
  try { hooks.current(); const spec = await prepare(hooks.current); hooks.current(); return spec; }
  catch { hooks.failed(); return undefined; }
  finally { stop(); hooks.response.removeListener("close", stop); hooks.response.removeListener("error", stop); hooks.signal.removeEventListener("abort", stop); }
}
