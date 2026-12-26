import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import http, { createServer } from "node:http";
import { createConnection } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DESKTOP_COMPANION_FIELD,
  desktopCompanionAccess,
  desktopCompanionApiTimeoutMs,
  desktopCompanionRendererArguments,
  desktopCompanionProxyTarget,
  normalizeTailscaleCompanionEndpoint,
  normalizeDesktopCompanionEndpoint,
  pairDesktopCompanion,
  proxyDesktopCompanionApi,
  proxyDesktopCompanionUpgrade,
  startDesktopCompanionRelay,
  withDesktopCompanionAccess,
  withoutDesktopCompanionAccess,
} from "./desktop-companion-client.mjs";
import { cleanupCompanionOriginEndpoint, createCompanionOriginEndpoint, createCompanionOriginGateway } from "./companion-origin-gateway.mjs";
import { createProxyHandler, proxyHeadersTimeoutMs } from "../companion/src/proxy.ts";

const token = `omb_${"a".repeat(43)}`;
// The one opaque label the control plane puts in front of a managed domain.
const LABEL = "c-0123456789abcdef0123456789abcdef";
const deviceId = "123e4567-e89b-12d3-a456-426614174000";
const access = {
  endpoint: "http://host.example-tailnet.ts.net:8810",
  token,
  deviceId,
  serverName: "Office computer",
};

const servers = [];
const sockets = [];
const tempDirs = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("desktop companion request deadlines", () => {
  it("gives only POST shared local computer startup exactly 120 seconds", () => {
    expect(desktopCompanionApiTimeoutMs("/api/local-computer/start", "POST")).toBe(120_000);
    expect(desktopCompanionApiTimeoutMs("/api/local-computer/start?threadId=t", "POST")).toBe(120_000);
    for (const method of ["GET", "PUT", "DELETE"]) {
      expect(desktopCompanionApiTimeoutMs("/api/local-computer/start", method)).toBe(30_000);
    }
    expect(desktopCompanionApiTimeoutMs("/api/local-computer/start/extra", "POST")).toBe(30_000);
    expect(desktopCompanionApiTimeoutMs("/api/local-computer/starting", "POST")).toBe(30_000);
  });

  it("allows an administrator's shared VPS replacement to pull and build before the desktop starts", () => {
    expect(desktopCompanionApiTimeoutMs("/api/bots/b1/computer/replace", "POST")).toBe(1_800_000);
    expect(desktopCompanionApiTimeoutMs("/api/bots/b1/computer/replace", "GET")).toBe(30_000);
    expect(desktopCompanionApiTimeoutMs("/api/bots/b1/computer/replace/extra", "POST")).toBe(30_000);
  });

  it.each([
    ["POST", "/api/bots/b1/computer/join", 205000],
    ["POST", "/api/bots/b1/computer/provision?threadId=t", 205000],
    ["POST", "/api/bots/b1/local-computer/join?threadId=t", 205000],
    ["POST", "/api/bots/b1/local-computer/run", 205000],
    ["POST", "/api/bots/b1/local-computer/start", 205000],
    ["POST", "/api/bots/b1/computer/control?threadId=t", 125000],
    ["POST", "/api/bots/b1/computer/viewer-close?viewerId=fixture", 125000],
    ["POST", "/api/bots/b1/computer/screenshot?threadId=t", 95000],
    ["GET", "/api/bots/b1/computer/join", 30000],
    ["GET", "/api/bots/b1/computer/control", 30000],
    ["GET", "/api/bots/b1/computer/viewer-close", 30000],
    ["GET", "/api/bots/b1/computer/screenshot", 30000],
    ["POST", "/api/bots/b1/computer/join/extra", 30000],
    ["POST", "/api/bots/b1/computer/provisioning", 30000],
    ["POST", "/api/bots/b1/local-computer/start/extra", 30000],
    ["POST", "/api/bots/b1/computer/control-extra", 30000],
    ["POST", "/api/bots/b1/computer/viewer-close/extra", 30000],
    ["POST", "/api/bots/b1/computer/screenshot/extra", 30000],
    ["POST", "/api/unknown", 30000],
  ])("agrees across Electron and Companion for %s %s", (method, url, expected) => {
    expect(desktopCompanionApiTimeoutMs(url, method)).toBe(expected);
    expect(proxyHeadersTimeoutMs(url, undefined, method)).toBe(expected);
  });

  it("waits for delayed desktop control through the real Electron relay, origin gateway, private socket and Companion proxy", async () => {
    const endpoint = createCompanionOriginEndpoint(), calls = [], ownedServers = [];
    let gateway, proxy, delayedResponse, failure;
    const listen = (server, address) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(address, () => { server.off("error", reject); resolve(server.address()); });
    });
    const close = server => new Promise((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve());
    });
    const body = { action: "renew", controlLeaseId: "fixture-owned-lease-0123456789" }, route = "/api/bots/b1/computer/control?threadId=t", mutationToken = "fixture-harness-control";
    try {
      const harness = createServer((request, response) => {
        const chunks = [];
        request.on("data", chunk => chunks.push(chunk));
        request.on("end", () => {
          calls.push({ path: request.url, method: request.method, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
          delayedResponse = setTimeout(() => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ held: true, owned: true }));
          }, 31000);
        });
      });
      ownedServers.push(harness);
      const harnessAddress = await listen(harness, { host: "127.0.0.1", port: 0 });
      proxy = createProxyHandler({ harnessPort: harnessAddress.port, mutationToken: () => mutationToken,
        authenticate: candidate => candidate === token ? { id: deviceId, cloudDesktopAccess: true, browserControlAccess: true } : null,
        redeem: () => ({ error: "Fixture pairing disabled" }), serverName: () => "Fixture computer" });
      const sidecar = createServer(proxy); ownedServers.push(sidecar); await listen(sidecar, endpoint.socketPath);
      gateway = createCompanionOriginGateway({ target: endpoint, originPort: 0 });
      const gatewayAddress = await gateway.start();
      const gatewayOrigin = `http://127.0.0.1:${gatewayAddress.port}`;
      const renderer = createServer((request, response) => proxyDesktopCompanionApi(request, response, { ...access, endpoint: gatewayOrigin }));
      ownedServers.push(renderer); const rendererAddress = await listen(renderer, { host: "127.0.0.1", port: 0 });
      const unauthenticated = await fetch(`${gatewayOrigin}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(unauthenticated.status).toBe(401); await unauthenticated.arrayBuffer(); expect(calls).toHaveLength(0);
      const started = performance.now();
      const response = await fetch(`http://127.0.0.1:${rendererAddress.port}${route}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(45000),
      });
      expect(response.status).toBe(200); expect(await response.json()).toEqual({ held: true, owned: true });
      expect(performance.now() - started).toBeGreaterThanOrEqual(31000);
      expect(calls).toHaveLength(1); expect(calls[0]).toMatchObject({ path: route, method: "POST", body });
      expect(calls[0].headers.authorization).toBeUndefined();
      expect(calls[0].headers["x-openmausbot-companion-auth"]).toBe(mutationToken);
      expect(calls[0].headers["x-openmausbot-companion-device"]).toBe(deviceId);
    } catch (error) { failure = error; }
    const cleaned = await Promise.allSettled([
      Promise.resolve().then(() => { clearTimeout(delayedResponse); return proxy?.closeViewers(); }),
      Promise.resolve().then(() => gateway?.close()),
      ...ownedServers.map(close),
    ]);
    cleanupCompanionOriginEndpoint(endpoint);
    if (failure) throw failure;
    expect(cleaned.every(result => result.status === "fulfilled")).toBe(true);
    if (endpoint.directory) expect(fs.existsSync(endpoint.directory)).toBe(false);
  }, 50000);
});

describe("desktop companion download headers", () => {
  it.each([true, false])("preserves folder detection and file bodies (folder=%s)", async (folder) => {
    let received;
    const body = folder ? JSON.stringify({ name: "fixture", entries: [{ name: "report.txt", bytes: 12 }], truncated: false }) : "fixture file";
    const remote = createServer((req, res) => {
      received = req.headers;
      req.resume();
      res.writeHead(200, {
        "content-type": folder ? "application/json" : "text/plain",
        "content-length": Buffer.byteLength(body),
        "content-disposition": 'attachment; filename="fixture.txt"',
        "cache-control": "private, no-store",
        ...(folder ? { "x-openmausbot-folder": "1" } : {}),
        "x-fixture-private": "not-forwarded",
      });
      res.end(body);
    });
    servers.push(remote);
    await new Promise(resolve => remote.listen(0, "127.0.0.1", resolve));
    const relay = createServer((req, res) => proxyDesktopCompanionApi(req, res, {
      ...access, endpoint: `http://127.0.0.1:${remote.address().port}`,
    }));
    servers.push(relay);
    await new Promise(resolve => relay.listen(0, "127.0.0.1", resolve));

    const response = await fetch(`http://127.0.0.1:${relay.address().port}/api/threads/t1/messages/m1/file`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer renderer-cannot-override", origin: "http://renderer.invalid" },
      body: JSON.stringify({ path: "/workspace/fixture", ...(folder ? { listFolder: true } : {}) }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-openmausbot-folder")).toBe(folder ? "1" : null);
    expect(response.headers.get("content-type")).toBe(folder ? "application/json" : "text/plain");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="fixture.txt"');
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-fixture-private")).toBeNull();
    expect(await response.text()).toBe(body);
    expect(received.authorization).toBe(`Bearer ${token}`);
    expect(received.origin).toBeUndefined();
  });
});

describe("desktop companion endpoint", () => {
  it("preserves the local-origin boundary while marking companion client mode", () => {
    expect(desktopCompanionRendererArguments("http://127.0.0.1:8799", null)).toEqual([
      "--openbot-local-origin=http://127.0.0.1:8799",
      "--omb-local-origin=http://127.0.0.1:8799",
    ]);
    expect(desktopCompanionRendererArguments("http://127.0.0.1:8798", access)).toEqual([
      "--openbot-local-origin=http://127.0.0.1:8798",
      "--omb-local-origin=http://127.0.0.1:8798",
      "--openbot-remote-client",
      "--openmausbot-remote-client",
    ]);
  });

  it("accepts managed HTTPS and cleartext only for Tailscale MagicDNS", () => {
    expect(normalizeDesktopCompanionEndpoint(`${LABEL}.openbot.com`)).toBe("");
    expect(normalizeTailscaleCompanionEndpoint("host.example-tailnet.ts.net")).toBe(
      "http://host.example-tailnet.ts.net:8810",
    );
    expect(normalizeTailscaleCompanionEndpoint("http://HOST.example-tailnet.ts.net:9910/")).toBe(
      "http://host.example-tailnet.ts.net:9910",
    );
    expect(normalizeDesktopCompanionEndpoint(`https://${LABEL}.openmausbot.com`)).toBe(
      `https://${LABEL}.openmausbot.com`,
    );
    expect(normalizeDesktopCompanionEndpoint(`${LABEL}.openmausbot.com`)).toBe(
      `https://${LABEL}.openmausbot.com`,
    );
    // The control plane's second Cloudflare account gives addresses here.
    expect(normalizeDesktopCompanionEndpoint(`https://${LABEL}.mausbot.si`)).toBe(
      `https://${LABEL}.mausbot.si`,
    );
    expect(normalizeDesktopCompanionEndpoint(` ${LABEL.toUpperCase()}.Mausbot.SI/ `)).toBe(
      `https://${LABEL}.mausbot.si`,
    );
    for (const endpoint of [
      "https://unrelated.example.com",
      `http://${LABEL}.openmausbot.com`,
      "http://10.0.0.4:8810",
      "http://host.local:8810",
      "https://10.0.0.4",
      "http://host.example-tailnet.ts.net/path",
      `https://${LABEL}.openmausbot.com/path`,
      "http://user@host.example-tailnet.ts.net",
      "http://host.example-tailnet.ts.net.evil.test",
      `https://${LABEL}.openmausbot.com.evil.test`,
      `http://${LABEL}.mausbot.si`,
      `https://${LABEL}.mausbot.si/path`,
      `https://${LABEL}.mausbot.si.evil.test`,
      "https://mausbot.si",
      "mausbot.si",
      "https://evilmausbot.si",
      `https://${LABEL}.evilmausbot.si`,
      "https://www.mausbot.si",
      "https://app.mausbot.si",
      "https://accounts.openmausbot.com",
      "https://c-opaque.openmausbot.com",
      "https://c-opaque.mausbot.si",
      `https://${LABEL.slice(0, -1)}.mausbot.si`,
      `https://${LABEL}0.mausbot.si`,
      `https://${LABEL.replace("c-", "d-")}.mausbot.si`,
      `https://${LABEL}.extra.mausbot.si`,
      `https://www.${LABEL}.mausbot.si`,
    ]) {
      expect(normalizeDesktopCompanionEndpoint(endpoint), endpoint).toBe("");
    }
  });

  it("validates, adds, and removes the encrypted credential document field", () => {
    const hostedAccess = { ...access, endpoint: `https://${LABEL}.openmausbot.com`, token: `openbot_${"a".repeat(43)}` };
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: hostedAccess })).toEqual(
      hostedAccess,
    );
    const legacyHostedAccess = { ...access, endpoint: `https://${LABEL}.openmausbot.com` };
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: legacyHostedAccess })).toEqual(
      legacyHostedAccess,
    );
    const secondDomain = { ...access, endpoint: `https://${LABEL}.mausbot.si` };
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: secondDomain })).toEqual(
      secondDomain,
    );
    expect(
      desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: { ...access, endpoint: "https://app.mausbot.si" } }),
    ).toBeNull();

    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: access })).toEqual(access);
    expect(desktopCompanionAccess({ [DESKTOP_COMPANION_FIELD]: { ...access, token: "bad" } })).toBeNull();
    expect(withDesktopCompanionAccess({ existing: true }, access)).toEqual({
      existing: true,
      [DESKTOP_COMPANION_FIELD]: access,
    });
    expect(withoutDesktopCompanionAccess({ existing: true, [DESKTOP_COMPANION_FIELD]: access })).toEqual({
      existing: true,
    });
  });
});

describe("desktop companion pairing", () => {
  it("sends the six-digit pairing request and accepts a valid device credential", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ token, device: { id: deviceId }, serverName: "Office computer" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(
      pairDesktopCompanion({
        endpoint: "host.example-tailnet.ts.net",
        code: "123456",
        deviceName: "Laptop",
        requestId: "request-00000001",
        fetchImpl,
      }),
    ).resolves.toEqual(access);
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://host.example-tailnet.ts.net:8810/api/pair");
    expect(options.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(options.body)).toEqual({
      code: "123456",
      deviceName: "Laptop",
      pairRequestId: "request-00000001",
    });
  });

  it("pairs through a managed HTTPS companion address", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ token, device: { id: deviceId }, serverName: "Office computer" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    const paired = await pairDesktopCompanion({
      endpoint: `https://${LABEL}.openmausbot.com`,
      code: "654321",
      deviceName: "Desktop client",
      requestId: "request-https-01",
      fetchImpl,
    });
    expect(paired).toEqual({ ...access, endpoint: `https://${LABEL}.openmausbot.com` });
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://${LABEL}.openmausbot.com/api/pair`,
      expect.objectContaining({ method: "POST" }),
    );

    const secondDomain = await pairDesktopCompanion({
      endpoint: `${LABEL}.mausbot.si`,
      code: "654321",
      deviceName: "Desktop client",
      requestId: "request-https-02",
      fetchImpl,
    });
    expect(secondDomain).toEqual({ ...access, endpoint: `https://${LABEL}.mausbot.si` });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      `https://${LABEL}.mausbot.si/api/pair`,
      expect.objectContaining({ method: "POST" }),
    );

    await expect(
      pairDesktopCompanion({
        endpoint: "https://app.mausbot.si",
        code: "654321",
        deviceName: "Desktop client",
        requestId: "request-https-03",
        fetchImpl,
      }),
    ).rejects.toThrow("OpenBot HTTPS companion address");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects bad codes and surfaces a sidecar error without returning secrets", async () => {
    await expect(
      pairDesktopCompanion({ endpoint: access.endpoint, code: "123", deviceName: "Laptop" }),
    ).rejects.toThrow("six-digit");
    await expect(
      pairDesktopCompanion({
        endpoint: access.endpoint,
        code: "123456",
        deviceName: "Laptop",
        fetchImpl: async () => new Response(JSON.stringify({ error: "Pairing window closed" }), { status: 403 }),
      }),
    ).rejects.toThrow("Pairing window closed");
  });
});

describe("desktop companion loopback relay", () => {
  it("pins absolute-form and network-path requests to the paired origin", () => {
    expect(desktopCompanionProxyTarget(access.endpoint, "http://evil.test/api/bots?x=1").href).toBe(
      `${access.endpoint}/api/bots?x=1`,
    );
    expect(desktopCompanionProxyTarget(access.endpoint, "//evil.test/api/events").href).toBe(
      `${access.endpoint}/api/events`,
    );
  });

  it("serves the UI only on loopback and never includes the bearer in the page", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omb-desktop-client-"));
    tempDirs.push(directory);
    fs.writeFileSync(path.join(directory, "index.html"), "<h1>Remote client</h1>");
    const relay = await startDesktopCompanionRelay({ access, staticDir: directory, ports: [0] });
    servers.push(relay.server);
    const address = relay.server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Remote client");
    expect(html).not.toContain(token);
    const relayOrigin = `http://127.0.0.1:${address.port}`;
    const sameOrigin = await fetch(`${relayOrigin}/`, { headers: { origin: relayOrigin } });
    expect(sameOrigin.status).toBe(200);
    const foreignLoopbackOrigin = await fetch(`${relayOrigin}/`, {
      headers: { origin: "http://127.0.0.1:65534" },
    });
    expect(foreignLoopbackOrigin.status).toBe(403);
  });

  it("closes an outbound event stream when its loopback client disconnects", async () => {
    let remoteClosed;
    const remoteClosedPromise = new Promise((resolve) => {
      remoteClosed = resolve;
    });
    const companion = createServer((req, res) => {
      req.once("close", remoteClosed);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: ready\n\n");
    });
    servers.push(companion);
    const companionPort = await new Promise((resolve) =>
      companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));

    const relay = createServer((req, res) => proxyDesktopCompanionApi(
      req,
      res,
      { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
    ));
    servers.push(relay);
    const relayPort = await new Promise((resolve) =>
      relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));
    const response = await fetch(`http://127.0.0.1:${relayPort}/api/events`);
    const reader = response.body.getReader();
    expect(await reader.read()).toMatchObject({ done: false });
    await reader.cancel();

    await expect(Promise.race([
      remoteClosedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("outbound SSE stayed open")), 2_000)),
    ])).resolves.toBeUndefined();
  });

  it("injects the paired bearer into a VPS viewer WebSocket without forwarding browser Origin", async () => {
    let received = null;
    const companion = createServer();
    companion.on("upgrade", (req, socket) => {
      sockets.push(socket);
      received = {
        authorization: req.headers.authorization,
        origin: req.headers.origin,
        path: req.url,
      };
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n"
          + "Upgrade: websocket\r\n"
          + "Connection: Upgrade\r\n"
          + "Sec-WebSocket-Accept: test\r\n\r\n"
          + "remote-viewer-ready",
      );
    });
    servers.push(companion);
    const companionPort = await new Promise((resolve) =>
      companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));

    const upgraded = new Set();
    const relay = createServer();
    relay.on("upgrade", (req, socket, head) =>
      proxyDesktopCompanionUpgrade(
        req,
        socket,
        head,
        { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
        upgraded,
      ));
    servers.push(relay);
    const relayPort = await new Promise((resolve) =>
      relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));

    const response = await new Promise((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: relayPort });
      sockets.push(socket);
      let text = "";
      socket.setEncoding("utf8");
      socket.once("connect", () => socket.write(
        "GET /vps-viewer/session-id/websockify HTTP/1.1\r\n"
          + `Host: 127.0.0.1:${relayPort}\r\n`
          + "Origin: http://127.0.0.1:8798\r\n"
          + "Connection: Upgrade\r\n"
          + "Upgrade: websocket\r\n"
          + "Sec-WebSocket-Key: dGVzdA==\r\n"
          + "Sec-WebSocket-Version: 13\r\n\r\n",
      ));
      socket.on("data", (chunk) => {
        text += chunk;
        if (text.includes("remote-viewer-ready")) resolve(text);
      });
      socket.once("error", reject);
      socket.setTimeout(2_000, () => reject(new Error("desktop relay WebSocket timed out")));
    });

    expect(response).toContain("101 Switching Protocols");
    expect(received).toEqual({
      authorization: `Bearer ${token}`,
      origin: undefined,
      path: "/vps-viewer/session-id/websockify",
    });
    for (const socket of upgraded) socket.destroy();
  });

  it("answers a request target that is not a URL with 400 and keeps serving", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omb-desktop-client-"));
    tempDirs.push(directory);
    fs.writeFileSync(path.join(directory, "index.html"), "<h1>Remote client</h1>");
    const relay = await startDesktopCompanionRelay({ access, staticDir: directory, ports: [0] });
    servers.push(relay.server);
    const { port } = relay.server.address();
    const status = await new Promise((resolve, reject) => {
      const sent = http.request({ hostname: "127.0.0.1", port, path: "//[" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      sent.on("error", reject);
      sent.end();
    });
    expect(status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  it("survives a reset on either end of a viewer WebSocket and closes the other end", async () => {
    for (const reset of ["browser", "companion"]) {
      let companionSocket;
      const companion = createServer();
      companion.on("upgrade", (_req, socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        companionSocket = socket;
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nready");
      });
      servers.push(companion);
      const companionPort = await new Promise((resolve) =>
        companion.listen(0, "127.0.0.1", () => resolve(companion.address().port)));
      const relay = createServer();
      relay.on("upgrade", (req, socket, head) => proxyDesktopCompanionUpgrade(
        req,
        socket,
        head,
        { ...access, endpoint: `http://127.0.0.1:${companionPort}` },
        new Set(),
      ));
      servers.push(relay);
      const relayPort = await new Promise((resolve) =>
        relay.listen(0, "127.0.0.1", () => resolve(relay.address().port)));

      const browser = createConnection({ host: "127.0.0.1", port: relayPort });
      sockets.push(browser);
      browser.on("error", () => {});
      await new Promise((resolve) => {
        let text = "";
        browser.setEncoding("utf8");
        browser.on("data", (chunk) => {
          text += chunk;
          if (text.includes("ready")) resolve();
        });
        browser.once("connect", () => browser.write(
          "GET /vps-viewer/session-id/websockify HTTP/1.1\r\n"
            + `Host: 127.0.0.1:${relayPort}\r\n`
            + "Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
        ));
      });
      const survivor = reset === "browser" ? companionSocket : browser;
      // The companion's server socket is half-open by default: its peer going away shows as `end`.
      const closed = new Promise((resolve) => {
        survivor.once("end", resolve);
        survivor.once("close", resolve);
      });
      (reset === "browser" ? browser : companionSocket).resetAndDestroy();
      await expect(Promise.race([
        closed,
        new Promise((_, fail) => setTimeout(() => fail(new Error(`${reset} reset left the other end open`)), 2_000)),
      ])).resolves.not.toBe("timeout");
    }
  });
});
