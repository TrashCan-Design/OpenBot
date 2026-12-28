import { createServer, request, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { createProxyHandler } from "../src/proxy.ts";

const LIMIT_MS = 2_000;
const servers: Server[] = [];

async function listen(handle: RequestListener): Promise<number> {
  const server = createServer(handle);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function upload(port: number, pieces: number, stops = false): Promise<{ status: number; body: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = request({ host: "127.0.0.1", port, method: "POST", path: "/api/bots/b1/read", agent: false, headers: { authorization: "Bearer t", "content-type": "application/json" } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("close", () => (res.complete ? resolve({ status: res.statusCode ?? 0, body, ms: Date.now() - started }) : reject(new Error("the reply was cut off"))));
      res.on("error", () => {});
    });
    req.on("error", reject);
    void (async () => {
      for (let i = 0; i < pieces; i++) {
        req.write("piece");
        await pause(500);
      }
      if (!stops) req.end();
    })();
  });
}

const devices: Record<string, (harnessPort: number) => RequestListener> = {
  "a paired phone": (harnessPort) => createProxyHandler({
    harnessPort,
    headersTimeoutMs: LIMIT_MS,
    authenticate: () => ({ id: "phone-1", cloudDesktopAccess: false, browserControlAccess: false }),
    redeem: () => ({ error: "unused", code: "pairing_code_wrong" }),
    serverName: () => "Test",
  }),
};

describe.each(Object.entries(devices))("an upload from %s", (_name, handler) => {
  it("may take longer than the harness has to answer", async () => {
    let got = "";
    const port = await listen(handler(await listen((req, res) => {
      req.on("data", (chunk) => (got += chunk));
      req.on("end", () => res.end("{}"));
    })));
    const { status, ms } = await upload(port, 6);
    expect([status, got]).toEqual([200, "piece".repeat(6)]);
    expect(ms).toBeGreaterThan(LIMIT_MS);
  }, 20_000);

  it("is given up on when it stops arriving, and when the harness does not answer after it", async () => {
    const port = await listen(handler(await listen((req) => void req.resume())));
    for (const stops of [true, false]) {
      const { status, body } = await upload(port, 1, stops);
      expect([status, JSON.parse(body)]).toEqual([504, { error: "OpenBot did not respond" }]);
    }
  }, 20_000);

  it("does not cut off an answer that came before its end", async () => {
    const port = await listen(handler(await listen((req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "text/plain" }).write("early");
      setTimeout(() => res.end(" and late"), LIMIT_MS + 2_500);
    })));
    expect(await upload(port, 2)).toMatchObject({ status: 200, body: "early and late" });
  }, 20_000);
});

it("delivers large UTF-8 events in order, redacts them and forwards the following heartbeat", async () => {
  const text = "नमस्ते👋".repeat(5000);
  const port = await listen(devices["a paired phone"](await listen((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let id = 1; id <= 16; id++) {
      res.write(`id: ${id}\ndata: ${JSON.stringify({ kind: "bot", text, resumeCursors: { private: "hidden" } })}\n\n`);
    }
    res.end(": heartbeat\n\n");
  })));
  const response = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { authorization: "Bearer t" }, signal: AbortSignal.timeout(5000) });
  const body = await response.text();
  expect([...body.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]))).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
  expect(body.split(text)).toHaveLength(17);
  expect(body).not.toContain("hidden");
  expect(body).toContain(": heartbeat");
});
