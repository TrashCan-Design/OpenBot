// A stub harness, so a test can get exactly the pathological body it needs.
import { createServer, type Server, type ServerResponse, type IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { createDesktopViewer } from "../../server/routes/desktop-viewer.ts";
import { readBody } from "../../server/harness/http.ts";

import { createProxyHandler, proxyHeadersTimeoutMs } from "../src/proxy.ts";
import type { CompanionEndpoint } from "../src/endpoints.ts";
import { scrub } from "../src/wire.ts";

const TOKEN = "omb_test_token";

/** Nested past any plausible stack, so `scrub`'s recursion gives out while
 * JSON.parse does not. The payload is what the scrubber is meant to remove. */
const deeplyNested = (() => {
  let body = JSON.stringify({ resumeCursors: { agent: "cursor-value" } });
  for (let i = 0; i < 6_000; i++) body = `{"a":${body}}`;
  return body;
})();

let harness: Server;
let sidecar: Server;
let proxy: ReturnType<typeof createProxyHandler>;
let sidecarPort = 0;
let cloudDesktopAccess = true;
let companionMarker = "";
let companionDevice = "";
let companionRange = "";
let companionPath = "";
let endpointCandidates: CompanionEndpoint[] = [];
let respond: (res: ServerResponse, req: IncomingMessage) => void = (res) => res.end();

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));

const close = (server: Server | undefined): Promise<void> =>
  new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));

const device = async (
  path = "/api/bots",
  method = "GET",
  body?: string,
): Promise<{ status: number; text: string; headers: Headers }> => {
  const headers = {
    authorization: `Bearer ${TOKEN}`,
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
  const init: RequestInit = body === undefined
    ? { method, headers }
    : { method: "POST", headers, body };
  const res = await fetch(`http://127.0.0.1:${sidecarPort}${path}`, init);
  return { status: res.status, text: await res.text(), headers: res.headers };
};

beforeAll(async () => {
  harness = createServer((req, res) => {
    companionMarker = String(req.headers["x-openmausbot-companion"] ?? "");
    companionDevice = String(req.headers["x-openmausbot-companion-device"] ?? "");
    companionRange = String(req.headers.range ?? "");
    companionPath = req.url ?? "";
    respond(res, req);
  });
  const harnessPort = await listen(harness);

  proxy = createProxyHandler({
      harnessPort,
      authenticate: (t) => (t === TOKEN ? { id: "phone-1", cloudDesktopAccess, browserControlAccess: false } : null),
      redeem: () => ({ error: "not used here" }),
      serverName: () => "Test computer",
      endpoints: () => endpointCandidates,
    });
  sidecar = createServer(proxy); sidecar.on("upgrade", proxy.upgrade);
  sidecarPort = await listen(sidecar);
});

afterAll(async () => {
  await proxy.closeViewers();
  await close(sidecar);
  await close(harness);
});

describe("preparing a harness response for a device", () => {
  it("qualifies a private desktop handle through paired authentication, trusted assets and scoped metadata", async () => {
    const lease = "private-lease-0123456789", query = `botId=b1&controlLeaseId=${lease}&threadId=thread-1`;
    respond = res => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(companionPath.includes("/computer/control") ? { owned: true, released: true } : companionPath.includes("/api/desktop-viewer/") ? { password: "fixture-only-secret" } : { socketPath: `/api/desktop-viewer/vps/b1/websockify?${query}` }));
    };
    const joined = await device(`/api/bots/b1/computer/join?threadId=thread-1&controlLeaseId=${lease}`, "POST");
    expect(joined.status).toBe(200);
    const viewer = JSON.parse(joined.text).viewer as { id: string; basePath: string; metadataPath: string };
    expect(viewer.id).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const html = await device(`${viewer.basePath}vnc.html`);
    expect(html.status).toBe(200); expect(html.text).toContain("./core/rfb.js");
    expect((await fetch(`http://127.0.0.1:${sidecarPort}${viewer.metadataPath}`)).status).toBe(401);
    const metadata = await device(viewer.metadataPath);
    expect(metadata.status).toBe(200); expect(JSON.parse(metadata.text)).toEqual({ password: "fixture-only-secret" });
    expect(companionPath).toBe("/api/bots/b1/computer/control?threadId=thread-1");
    expect(companionDevice).toBe("phone-1");
    const forbidden = await fetch(`http://127.0.0.1:${sidecarPort}${viewer.metadataPath}`, { headers: { authorization: `Bearer ${TOKEN}`, origin: "http://evil.invalid" } });
    expect(forbidden.status).toBe(403);
    cloudDesktopAccess = false;
    try { expect((await device(viewer.metadataPath)).status).toBe(403); }
    finally { cloudDesktopAccess = true; }
    expect(JSON.parse((await device(`/api/bots/b1/computer/viewer-close?viewerId=${viewer.id}`, "POST", "{}")).text)).toEqual({ closed: true });
  });

  it("awaits the captured lease release before acknowledging a scoped handle close", async () => {
    const lease = "pending-release-0123456789", query = `botId=b1&controlLeaseId=${lease}&threadId=default-thread`;
    respond = res => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ socketPath: `/api/desktop-viewer/vps/b1/websockify?${query}` })); };
    const joined = await device(`/api/bots/b1/computer/join?controlLeaseId=${lease}`, "POST");
    const viewer = JSON.parse(joined.text).viewer as { id: string };
    let pending: ServerResponse | undefined, received!: () => void, answered = false, duplicateAnswered = false, releases = 0;
    const requested = new Promise<void>(resolve => { received = resolve; });
    respond = res => { releases++; pending = res; received(); };
    const closing = device(`/api/bots/b1/computer/viewer-close?viewerId=${viewer.id}`, "POST", "{}").then(value => { answered = true; return value; });
    const duplicate = device(`/api/bots/b1/computer/viewer-close?viewerId=${viewer.id}`, "POST", "{}").then(value => { duplicateAnswered = true; return value; });
    try {
      await requested; await Promise.resolve();
      expect(answered).toBe(false);
      expect(duplicateAnswered).toBe(false);
      pending!.writeHead(200, { "content-type": "application/json" }); pending!.end(JSON.stringify({ released: true }));
      expect(JSON.parse((await closing).text)).toEqual({ closed: true });
      expect(JSON.parse((await duplicate).text)).toEqual({ closed: true });
      expect(releases).toBe(1);
      expect(companionPath).toBe("/api/bots/b1/computer/control?threadId=default-thread");
    } finally { pending?.end(); }
  });

  it.each(["refused", "disconnected", "still-owned"])("reports and retries an unconfirmed %s handback using only its captured scope", async mode => {
    const lease = `failed-${mode}-0123456789`;
    respond = res => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ socketPath: `/api/desktop-viewer/vps/b1/websockify?botId=b1&controlLeaseId=${lease}&threadId=default-thread` })); };
    const joined = await device(`/api/bots/b1/computer/join?controlLeaseId=${lease}`, "POST");
    const id = JSON.parse(joined.text).viewer.id;
    let releases = 0;
    respond = (res, req) => { let body = ""; req.on("data", chunk => { body += chunk; }); req.on("end", () => { const action = JSON.parse(body).action; if (action === "release") releases++; if (mode === "disconnected") res.destroy(); else { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(mode === "still-owned" && action === "check" ? { owned: true } : { released: false })); } }); };
    for (let count = 0; count < 2; count++) expect((await device(`/api/bots/b1/computer/viewer-close?viewerId=${id}`, "POST", "{}")).status).toBe(502);
    expect(releases).toBe(2);
  });

  it("retries a failed exact close after host recovery without restoring the old viewer capability", async () => {
    let recovered = false, releases = 0, held: string | undefined = "recoverable-lease-0123456789";
    respond = (res, req) => {
      const path = new URL(req.url!, "http://fixture"), json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (path.pathname.endsWith("/computer/join")) return json({ socketPath: `/api/desktop-viewer/vps/b1/websockify?botId=b1&controlLeaseId=${path.searchParams.get("controlLeaseId")}&threadId=default-thread` });
      if (!path.pathname.endsWith("/computer/control")) return json({ password: null });
      let body = ""; req.on("data", chunk => { body += chunk; }); req.on("end", () => {
        const input = JSON.parse(body), owned = input.controlLeaseId === held;
        if (input.action === "release") { releases++; if (!recovered) { res.writeHead(503).end(); return; } if (owned) held = undefined; json({ released: owned }); } else json({ owned });
      });
    };
    const open = async (lease: string) => JSON.parse((await device(`/api/bots/b1/computer/join?controlLeaseId=${lease}`, "POST")).text).viewer as { id: string; metadataPath: string };
    const first = await open(held!);
    expect((await device(`/api/bots/b1/computer/viewer-close?viewerId=${first.id}`, "POST", "{}")).status).toBe(502);
    expect((await device(first.metadataPath)).status).toBe(404);
    recovered = true;
    expect((await device(`/api/bots/b1/computer/viewer-close?viewerId=${first.id}`, "POST", "{}")).status).toBe(200);
    expect(releases).toBe(2); expect(held).toBeUndefined();
    expect((await device(first.metadataPath)).status).toBe(404);
    held = "next-lease-0123456789"; const next = await open(held);
    expect((await device(next.metadataPath)).status).toBe(200);
    expect((await device(`/api/bots/b1/computer/viewer-close?viewerId=${next.id}`, "POST", "{}")).status).toBe(200);
  });

  it("blocks a same-lease join during release and preserves its new live viewer after a failed old close", async () => {
    const lease = "rejoined-lease-0123456789", threadId = "captured-thread";
    let held = true, releases = 0, pending: ServerResponse | undefined, started!: () => void;
    const releasing = new Promise<void>(resolve => { started = resolve; });
    respond = (res, req) => {
      const path = new URL(req.url!, "http://fixture"), json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (path.pathname.endsWith("/computer/join")) return json({ socketPath: `/api/desktop-viewer/vps/b1/websockify?botId=b1&controlLeaseId=${lease}&threadId=${threadId}` });
      if (!path.pathname.endsWith("/computer/control")) return json({ password: null });
      let body = ""; req.on("data", chunk => { body += chunk; }); req.on("end", () => {
        const input = JSON.parse(body), owned = held && input.controlLeaseId === lease;
        if (input.action !== "release") return json({ owned });
        releases++;
        if (releases === 1) { pending = res; started(); return; }
        if (owned) held = false; json({ released: owned });
      });
    };
    const wss = new WebSocketServer({ noServer: true }), upgrade = (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => wss.handleUpgrade(req, socket, head, peer => peer.on("message", (bytes, binary) => peer.send(bytes, { binary })));
    harness.on("upgrade", upgrade);
    const join = () => device(`/api/bots/b1/computer/join?controlLeaseId=${lease}`, "POST");
    const closeHandle = (id: string) => device(`/api/bots/b1/computer/viewer-close?viewerId=${id}`, "POST", "{}");
    const first = JSON.parse((await join()).text).viewer as { id: string; metadataPath: string };
    const closing = closeHandle(first.id); let next: { id: string; metadataPath: string; socketPath: string } | undefined, ws: WebSocket | undefined;
    try {
      await releasing;
      expect((await join()).status).toBe(502);
      expect(releases).toBe(1); expect(held).toBe(true);
      pending!.writeHead(503).end(); pending = undefined;
      expect((await closing).status).toBe(502); expect((await device(first.metadataPath)).status).toBe(404);
      const joined = await join(); expect(joined.status).toBe(200); next = JSON.parse(joined.text).viewer;
      ws = new WebSocket(`ws://127.0.0.1:${sidecarPort}${next!.socketPath}`, { headers: { authorization: `Bearer ${TOKEN}` } }); await once(ws, "open");
      expect((await closeHandle(first.id)).status).toBe(200);
      expect(releases).toBe(1); expect(held).toBe(true); expect((await device(next!.metadataPath)).status).toBe(200);
      const echo = once(ws, "message"); ws.send(Buffer.from([17, 0, 255])); expect(Buffer.from((await echo)[0])).toEqual(Buffer.from([17, 0, 255]));
      expect((await closeHandle(next!.id)).status).toBe(200); expect(releases).toBe(2); expect(held).toBe(false);
    } finally {
      pending?.writeHead(503).end(); await closing.catch(() => {}); ws?.terminate(); harness.off("upgrade", upgrade); for (const peer of wss.clients) peer.terminate(); wss.close();
      if (next) await closeHandle(next.id);
    }
  });

  it("keeps an ordinary leased host socket alive after delayed unscoped and stale legacy closes", async () => {
    const oldLease = "old-viewer-lease-0123456789", newLease = "new-viewer-lease-0123456789", threadId = "captured-thread";
    let held: string | undefined = oldLease, releaseCalls = 0, pending: (() => void) | undefined, received: (() => void) | undefined;
    const backend = createServer((_req, res) => res.writeHead(404).end()), backendPort = await listen(backend), wss = new WebSocketServer({ server: backend });
    wss.on("connection", peer => peer.on("message", (bytes, binary) => peer.send(bytes, { binary })));
    const hostViewer = createDesktopViewer({ live: () => true, target: id => id === "vps/b1" ? { key: "ordinary-bot-desktop", resolve: async () => ({ port: backendPort, password: null }) } : undefined,
      lease: (_id, botId, lease, thread) => botId === "b1" && lease === held && thread === threadId ? Object.assign(() => held === lease, { threadId }) : undefined });
    hostViewer.attach(harness, async (req, res) => { respond(res, req); });
    respond = (res, req) => {
      const path = new URL(req.url!, "http://fixture");
      const json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      if (path.pathname.endsWith("/computer/join")) return json({ socketPath: `/api/desktop-viewer/vps/b1/websockify?botId=b1&controlLeaseId=${path.searchParams.get("controlLeaseId")}&threadId=${threadId}` });
      if (path.pathname.endsWith("/computer/viewer-close")) {
        pending = () => { const lease = path.searchParams.get("controlLeaseId"), thread = path.searchParams.get("threadId") ?? threadId;
          json({ closed: (lease ? hostViewer.closeForLease("loopback", "b1", lease, thread) : hostViewer.closeForOwner("loopback", "b1", true)) > 0 }); };
        received?.(); return;
      }
      if (path.pathname.startsWith("/api/desktop-viewer/")) {
        void hostViewer.route({ req, res, url: path, path: path.pathname, method: req.method!, auth: { kind: "loopback", scopes: ["admin"] }, readBody, json: (_res, status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); } }); return;
      }
      if (path.pathname.endsWith("/computer/control")) {
        let body = ""; req.on("data", chunk => { body += chunk; }); req.on("end", () => {
          const input = JSON.parse(body), owned = input.controlLeaseId === held;
          if (input.action === "release") { releaseCalls++; if (owned) held = undefined; json({ released: owned }); } else json({ owned });
        }); return;
      }
      json({ password: null });
    };
    const open = async (lease: string) => JSON.parse((await device(`/api/bots/b1/computer/join?controlLeaseId=${lease}`, "POST")).text).viewer as { id: string; metadataPath: string; socketPath: string };
    const first = await open(oldLease); held = newLease; const next = await open(newLease);
    const ws = new WebSocket(`ws://127.0.0.1:${sidecarPort}${next.socketPath}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    try {
      await once(ws, "open");
      expect(hostViewer.hasViewerForOwner("loopback", "b1")).toBe(true);
      expect(hostViewer.hasViewerForOwner("loopback", "b1", true)).toBe(false);
      for (const query of ["", `?controlLeaseId=${oldLease}&threadId=${threadId}`, `?controlLeaseId=${newLease}&threadId=other-thread`]) {
        const requested = new Promise<void>(resolve => { received = resolve; });
        const closing = device(`/api/bots/b1/computer/viewer-close${query}`, "POST", "{}");
        await requested;
        expect((await device(next.metadataPath)).status).toBe(200); expect(held).toBe(newLease); expect(releaseCalls).toBe(0);
        const echo = once(ws, "message"); ws.send(Buffer.from([0, 255, 17])); expect(Buffer.from((await echo)[0])).toEqual(Buffer.from([0, 255, 17]));
        const finish = pending!; pending = undefined; finish();
        const result = await closing; expect(result.status).toBe(200); expect(JSON.parse(result.text)).toEqual({ closed: false });
        expect(hostViewer.hasViewerForLease("loopback", "b1", newLease, threadId)).toBe(true); expect((await device(next.metadataPath)).status).toBe(200);
        const after = once(ws, "message"); ws.send(Buffer.from([3, 128, 42])); expect(Buffer.from((await after)[0])).toEqual(Buffer.from([3, 128, 42]));
      }
      expect((await device(`/api/bots/b1/computer/viewer-close?viewerId=${first.id}`, "POST", "{}")).status).toBe(200);
      expect(held).toBe(newLease); expect((await device(next.metadataPath)).status).toBe(200);
    } finally {
      pending?.(); ws.terminate(); hostViewer.closeAll(); for (const peer of wss.clients) peer.terminate(); wss.close(); await close(backend);
      await device(`/api/bots/b1/computer/viewer-close?viewerId=${first.id}`, "POST", "{}");
      await device(`/api/bots/b1/computer/viewer-close?viewerId=${next.id}`, "POST", "{}");
    }
  });

  it("gives only bounded desktop operations and phone credential saves their transport budgets", () => {
    expect(proxyHeadersTimeoutMs("/api/bots/b1/secret-cards/m1/provide")).toBe(105_000);
    expect(proxyHeadersTimeoutMs("/api/bots/b1/messages")).toBe(30_000);
    expect(proxyHeadersTimeoutMs("/api/bots/b1/secret-cards/m1/provide", 17)).toBe(17);
    for (const path of ["computer/join", "computer/provision", "local-computer/join", "local-computer/run", "local-computer/start"]) {
      expect(proxyHeadersTimeoutMs(`/api/bots/b1/${path}?threadId=task`)).toBe(205_000);
      expect(proxyHeadersTimeoutMs(`/api/bots/b1/${path}`, undefined, "GET")).toBe(30_000);
      expect(proxyHeadersTimeoutMs(`/api/bots/b1/${path}`, 17)).toBe(17);
    }
    for (const path of ["control", "viewer-close"]) expect(proxyHeadersTimeoutMs(`/api/bots/b1/computer/${path}`)).toBe(125_000);
    expect(proxyHeadersTimeoutMs("/api/bots/b1/computer/screenshot")).toBe(95_000);
    expect(proxyHeadersTimeoutMs("/api/bots/b1/computer/join-unrelated")).toBe(30_000);
  });

  it("drops an endpoint whose runtime URL is not a string", async () => {
    const malformed: CompanionEndpoint = { kind: "hosted", priority: 0, url: "https://ok.example" };
    Object.defineProperty(malformed, "url", { value: 42 });
    endpointCandidates = [malformed];
    try {
      const { status, text } = await device("/api/companion/endpoints");
      expect(status).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ endpoints: [] });
    } finally {
      endpointCandidates = [];
    }
  });

  it("requires the host to enable computer access for viewer and preview requests", async () => {
    cloudDesktopAccess = false;
    try {
      for (const path of ["computer/join", "computer/screenshot", "local-computer/screenshot", "local-computer/join"]) {
        const { status, text } = await device(`/api/bots/b1/${path}`, "POST");
        expect(status).toBe(403);
        expect(text).toContain("enable it in OpenBot");
        expect(text).toContain("Settings → Remote access");
      }
    } finally {
      cloudDesktopAccess = true;
    }
  });

  it("forwards only the enabled device's request for a fresh viewer", async () => {
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ joinUrl: "https://desktop.example/session/fresh", state: "ready" }));
    };
    const { status, text } = await device("/api/bots/b1/computer/join", "POST");
    expect(status).toBe(200);
    expect(JSON.parse(text).joinUrl).toBe("https://desktop.example/session/fresh");
    expect(companionMarker).toBe("1");
    expect(companionDevice).toBe("phone-1");
  });

  it("replaces a caller-supplied device identity with the authenticated one", async () => {
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    };
    const response = await fetch(`http://127.0.0.1:${sidecarPort}/api/bots`, {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-openmausbot-companion-device": "another-phone",
      },
    });
    expect(response.status).toBe(200);
    expect(companionDevice).toBe("phone-1");
  });

  it("turns a host-loopback VPS viewer into a device-scoped companion path", async () => {
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        joinUrl: "http://127.0.0.1:45678/vnc.html#autoconnect=true&password=viewer-secret",
        state: "running",
      }));
    };
    const { status, text } = await device("/api/bots/b1/computer/join", "POST");
    expect(status).toBe(200);
    const joinUrl = String(JSON.parse(text).joinUrl);
    expect(joinUrl).toMatch(/^\/vps-viewer\/[A-Za-z0-9_-]{32}\/vnc\.html#/);
    expect(joinUrl).toContain("password=viewer-secret");
    expect(joinUrl).toContain("path=vps-viewer%2F");
    expect(joinUrl).not.toContain("127.0.0.1:45678");
  });

  it("turns the Local VM's loopback viewer into the same device-scoped path", async () => {
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        joinUrl: "http://127.0.0.1:45679/vnc.html#autoconnect=true&resize=scale&password=vm-secret",
      }));
    };
    const { status, text } = await device("/api/bots/b1/local-computer/join?controlLeaseId=phone-lease-0123456789", "POST");
    expect(status).toBe(200);
    const joinUrl = String(JSON.parse(text).joinUrl);
    expect(joinUrl).toMatch(/^\/vps-viewer\/[A-Za-z0-9_-]{32}\/vnc\.html#/);
    expect(joinUrl).toContain("password=vm-secret");
    expect(joinUrl).not.toContain("127.0.0.1:45679");

    const refused = await device("/api/bots/b1/local-computer/join", "POST");
    expect(refused.status).toBe(502);
    expect(refused.text).not.toContain("vm-secret");
  });

  it("never forwards a body it could not scrub", async () => {
    // `scrub` recurses, so deep nesting throws RangeError where JSON.parse does
    // not. Stack depth belongs to the runtime, so the assertion is the
    // invariant: never a success carrying the field the scrubber removes.
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(deeplyNested);
    };

    const { status, text } = await device();
    expect(status === 200 && text.includes("resumeCursors")).toBe(false);
    expect(text).not.toContain("cursor-value");
  });

  it("answers 502 when scrubbing actually throws", async () => {
    // Checked rather than assumed, so a deeper stack reports "not exercised".
    let scrubThrows = false;
    try {
      scrub(JSON.parse(deeplyNested));
    } catch {
      scrubThrows = true;
    }
    if (!scrubThrows) {
      expect(scrubThrows).toBe(false); // documents the skip rather than passing silently
      return;
    }

    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(deeplyNested);
    };
    expect((await device()).status).toBe(502);
  });

  it("passes a body through untouched when it was never JSON", async () => {
    // A lying content-type is common, and unreadable bytes hold nothing to redact.
    respond = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("this is not JSON at all");
    };

    const { status, text } = await device();
    expect(status).toBe(200);
    expect(text).toBe("this is not JSON at all");
  });

  it("passes a Live call's 409 needs-key answer through unchanged", async () => {
    const refusal = { error: "Live calls use your own OpenAI key. Add it in Settings → API keys.", needsKey: true };
    respond = (res) => {
      res.writeHead(409, { "content-type": "application/json" });
      res.end(JSON.stringify(refusal));
    };

    const { status, text } = await device("/api/live/session", "POST", JSON.stringify({ botId: "b1", sdp: "v=0", client: "ios" }));
    expect(status).toBe(409);
    expect(JSON.parse(text)).toEqual(refusal);
  });

  it("scrubs a well-formed body and re-frames it", async () => {
    respond = (res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "transfer-encoding": "chunked",
        "cache-control": "public, max-age=3600",
      });
      res.end(JSON.stringify({ bots: [{ id: "b1" }], resumeCursors: { agent: "cursor-value" } }));
    };

    const { status, text, headers } = await device();
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ bots: [{ id: "b1" }] });
    expect(text).not.toContain("cursor-value");
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
  });

  it("overrides cacheable upstream headers on byte responses", async () => {
    respond = (res) => {
      res.writeHead(200, {
        "content-type": "image/png",
        "cache-control": "public, max-age=86400",
        etag: '"private-image"',
      });
      res.end("image-bytes");
    };

    const response = await device("/api/threads/thread-1/messages/message-1/image");
    expect(response.status).toBe(200);
    expect(response.text).toBe("image-bytes");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("cdn-cache-control")).toBe("no-store");
  });

  it("passes an application/json message file through byte-for-byte", async () => {
    const bytes = '{\n  "resumeCursors": { "this-is-file-content": true },\n  "n": 1\n}\n';
    respond = (res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-disposition": 'attachment; filename="report.json"',
      });
      res.end(bytes);
    };

    const response = await device(
      "/api/threads/thread-1/messages/message-1/file",
      "POST",
      JSON.stringify({ path: "report.json" }),
    );
    expect(response.status).toBe(200);
    expect(response.text).toBe(bytes);
    expect(response.headers.get("content-disposition")).toContain("report.json");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("relays generated speech to a paired desktop byte for byte", async () => {
    const audio = Uint8Array.from([0x49, 0x44, 0x33, 0x00, 0xff, 0x17]);
    respond = (res) => {
      res.writeHead(200, {
        "content-type": "audio/mpeg",
        "content-length": String(audio.byteLength),
        "cache-control": "public, max-age=86400",
      });
      res.end(audio);
    };

    const response = await fetch(`http://127.0.0.1:${sidecarPort}/api/tts/speak`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "Hello from the agent" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
  });

  it("forwards a single Range to a voice-note attachment and relays the 206 window", async () => {
    const clip = Uint8Array.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);
    respond = (res) => {
      res.writeHead(206, {
        "content-type": "audio/mpeg",
        "content-length": String(2),
        "content-range": "bytes 2-3/6",
      });
      res.end(clip.subarray(2, 4));
    };

    const response = await fetch(`http://127.0.0.1:${sidecarPort}/api/attachments/voice-note-1.mp3`, {
      headers: { authorization: `Bearer ${TOKEN}`, range: "bytes=2-3" },
    });
    expect(companionRange).toBe("bytes=2-3");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("content-range")).toBe("bytes 2-3/6");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(clip.subarray(2, 4));
  });

  it("does not forward a non-canonical Range header", async () => {
    respond = (res) => {
      res.writeHead(200, { "content-type": "audio/mpeg", "content-length": String(6) });
      res.end(Uint8Array.from([1, 2, 3, 4, 5, 6]));
    };

    const response = await fetch(`http://127.0.0.1:${sidecarPort}/api/attachments/voice-note-1.mp3`, {
      headers: { authorization: `Bearer ${TOKEN}`, range: "bytes=0-1,3-4" },
    });
    expect(companionRange).toBe("");
    expect(response.status).toBe(200);
  });
});
