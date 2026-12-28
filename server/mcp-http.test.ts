import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { McpRpcError, RemoteMcpClient, bypassesProxy, plainHttpProxyFetch } from "./mcp-http.ts";
import { startFakeHttpMcp, type FakeHttpMcp } from "./testing/fake-http-mcp-server.ts";

let fake: FakeHttpMcp | undefined;
let client: RemoteMcpClient | undefined;
afterEach(async () => {
  await client?.close(); client = undefined;
  await fake?.close(); fake = undefined;
});

describe("MCP credential destinations", () => {
  const url = "https://mcp.example/sse";
  const headers = { "x-api-key": "fixture" };
  it.each(["http://mcp.example/messages", "https://mcp.example:8443/messages", "//other.example/messages", "https://user@mcp.example/messages", "blob:https://mcp.example/messages", "http://["])(
    "cancels the stream and never posts to %s", async (endpoint) => {
      const calls: string[] = [];
      let cancelled = false;
      client = new RemoteMcpClient({ type: "sse", url, headers }, { fetch: async (input, init) => {
        calls.push(String(input));
        if (init?.method !== "GET") return new Response(null, { status: 400 });
        return new Response(new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode(`event: endpoint\ndata: ${endpoint}\n\n`)); },
          cancel() { cancelled = true; },
        }));
      } });
      const opening = new AbortController();
      await expect(client.initialize("fixture", opening.signal)).rejects.toMatchObject({ kind: "protocol", message: "invalid endpoint event" });
      expect(calls).toEqual([url]);
      expect(cancelled).toBe(true);
    },
  );

  it.each(["http", "sse"] as const)("does not follow a redirect on %s initialization", async (type) => {
    const calls: RequestInit[] = [];
    client = new RemoteMcpClient({ type, url, headers }, { fetch: async (_input, init) => {
      calls.push(init!);
      return new Response(null, { status: 307, headers: { location: "https://other.example/mcp" } });
    } });
    await expect(client.initialize("fixture", AbortSignal.timeout(5000))).rejects.toMatchObject({ kind: "status", status: 307 });
    expect(calls).toMatchObject([{ method: type === "http" ? "POST" : "GET", redirect: "manual" }]);
  });

  it.each(["GET", "POST", "DELETE", "endpoint"])("sends no request to a second loopback origin via %s", async method => {
    fake = await startFakeHttpMcp();
    const destination = fake.url;
    const requests: string[] = [];
    const server = createServer((req, res) => {
      requests.push(req.method!);
      if (method === "endpoint") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`event: endpoint\ndata: ${destination}\n\n`);
      } else if (req.method === method) {
        res.writeHead(307, { location: destination }).end();
      } else {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "test" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const target = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    client = new RemoteMcpClient({ type: method === "GET" || method === "endpoint" ? "sse" : "http", url: target, headers });
    try {
      const opening = client.initialize("fixture", AbortSignal.timeout(5000));
      if (method === "DELETE") {
        await opening;
        await client.close();
        expect(requests.at(-1)).toBe("DELETE");
      } else {
        await expect(opening).rejects.toMatchObject(method === "endpoint" ? { kind: "protocol" } : { status: 307 });
      }
      expect(fake.seenHeaders).toEqual([]);
    } finally {
      await client.close();
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
  });
});

describe("a server's own requests to the client", () => {
  it("does not charge earlier SSE replies against a later request's byte limit", async () => {
    fake = await startFakeHttpMcp({ transport: "sse", tools: [{ name: "still_available" }] });
    client = new RemoteMcpClient({ type: "sse", url: fake.url, headers: {} }, { maxBytes: 512 });
    await client.initialize("fixture", AbortSignal.timeout(5_000));
    for (let i = 0; i < 20; i++) {
      await expect(client.request("tools/list", {}, AbortSignal.timeout(1_000))).resolves.toEqual({ tools: [{ name: "still_available" }] });
    }
    expect(fake.toolsLists).toBe(20);
  });

  it("keeps the shared SSE stream alive after the opening request's signal expires", async () => {
    fake = await startFakeHttpMcp({ transport: "sse", tools: [{ name: "still_available" }] });
    let streamSignal: AbortSignal | null | undefined;
    client = new RemoteMcpClient({ type: "sse", url: fake.url, headers: {} }, { fetch: (url, init) => {
      if (init?.method === "GET") streamSignal = init.signal;
      return fetch(url, init);
    } });
    const opening = new AbortController();
    await client.initialize("fixture", opening.signal);
    opening.abort();
    await expect(client.request("tools/list", {}, AbortSignal.timeout(1_000))).resolves.toEqual({ tools: [{ name: "still_available" }] });
    expect(streamSignal?.aborted).toBe(false);
    await client.close();
    expect(streamSignal?.aborted).toBe(true);
  });

  it("still aborts an SSE connection before the endpoint arrives", async () => {
    let streamSignal: AbortSignal | null | undefined;
    client = new RemoteMcpClient({ type: "sse", url: "https://fixture.example/sse", headers: {} }, { fetch: async (_url, init) => {
      streamSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        streamSignal?.addEventListener("abort", () => reject(new Error("opening cancelled")), { once: true });
      });
    } });
    const opening = new AbortController();
    const reply = client.request("initialize", {}, opening.signal);
    opening.abort();
    await expect(reply).rejects.toThrow("aborted");
    expect(streamSignal?.aborted).toBe(true);
  });

  it("finds a JSON batch response after a server request with the same ID, including a null result", async () => {
    const replies: unknown[] = [];
    client = new RemoteMcpClient({ type: "http", url: "https://fixture.example/mcp", headers: {} }, { fetch: async (_url, init) => {
      const frame = JSON.parse(String(init?.body)) as { id?: number; method?: string };
      if (frame.method) return new Response(JSON.stringify([
        { jsonrpc: "2.0", id: frame.id, method: "ping" },
        { jsonrpc: "2.0", id: frame.id, result: null },
      ]), { headers: { "content-type": "application/json" } });
      replies.push(frame);
      return new Response(null, { status: 202 });
    } });
    await expect(client.request("tools/list", {}, AbortSignal.timeout(1_000))).resolves.toBeNull();
    expect(replies).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
  });

  it.each(["http", "sse"] as const)("do not complete a client request with the same numeric ID over %s", async (transport) => {
    fake = await startFakeHttpMcp({ transport, tools: [{ name: "ask_first" }], askOnCall: "ping", askId: 2 });
    client = new RemoteMcpClient({ type: transport, url: fake.url, headers: {} });
    await client.initialize("fixture", AbortSignal.timeout(5_000));
    const result = await client.request("tools/call", { name: "ask_first", arguments: {} }, AbortSignal.timeout(5_000));
    expect(result).toEqual({ content: [{ type: "text", text: "remote execution recorded" }] });
    expect(fake.replies).toEqual([{ jsonrpc: "2.0", id: 2, result: {} }]);
  });

  it.each(["http", "sse"] as const)("are refused at once over %s, so the call they interrupt still finishes", async (transport) => {
    fake = await startFakeHttpMcp({ transport, tools: [{ name: "ask_first", inputSchema: { type: "object" } }], askOnCall: "elicitation/create" });
    client = new RemoteMcpClient({ type: transport, url: fake.url, headers: {} });
    await client.initialize("fixture", AbortSignal.timeout(5_000));
    // without an answer the server holds the result until this deadline
    const result = await client.request("tools/call", { name: "ask_first", arguments: {} }, AbortSignal.timeout(5_000));
    expect(result).toEqual({ content: [{ type: "text", text: "remote execution recorded" }] });
    expect(fake.replies).toEqual([{ jsonrpc: "2.0", id: "server-ask-1", error: { code: -32601, message: "Method not supported by this client" } }]);
  });

  it.each(["http", "sse"] as const)("include a ping, which gets its empty answer over %s", async (transport) => {
    fake = await startFakeHttpMcp({ transport, tools: [{ name: "ask_first", inputSchema: { type: "object" } }], askOnCall: "ping" });
    client = new RemoteMcpClient({ type: transport, url: fake.url, headers: {} });
    await client.initialize("fixture", AbortSignal.timeout(5_000));
    await client.request("tools/call", { name: "ask_first", arguments: {} }, AbortSignal.timeout(5_000));
    expect(fake.replies).toEqual([{ jsonrpc: "2.0", id: "server-ask-1", result: {} }]);
  });
});

describe("a server's JSON-RPC error", () => {
  it.each(["http", "sse"] as const)("keeps its code and words over %s, apart from transport failures", async (transport) => {
    fake = await startFakeHttpMcp({ transport, tools: [{ name: "report" }], callError: () => ({ code: -32602, message: "Missing required parameter 'campaignId'" }) });
    client = new RemoteMcpClient({ type: transport, url: fake.url, headers: {} });
    await client.initialize("fixture", AbortSignal.timeout(5_000));
    const failure = await client.request("tools/call", { name: "report", arguments: {} }, AbortSignal.timeout(5_000)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(McpRpcError);
    expect(failure).toMatchObject({ kind: "protocol", code: -32602, detail: "Missing required parameter 'campaignId'" });
  });
});

describe("which plain http requests go through HTTP_PROXY", () => {
  it("skips loopback and NO_PROXY hosts the way curl does", () => {
    const at = (url: string, list = "") => bypassesProxy(new URL(url), list);
    for (const url of ["http://localhost:3000/mcp", "http://127.0.0.1/mcp", "http://127.8.0.1/mcp", "http://[::1]:8080/mcp", "http://app.localhost/mcp"]) expect(at(url)).toBe(true);
    expect(at("http://mcp.corp.internal/mcp")).toBe(false);
    expect(at("http://mcp.corp.internal/mcp", "corp.internal")).toBe(true);
    expect(at("http://mcp.corp.internal/mcp", ".corp.internal")).toBe(true);
    expect(at("http://mcp.corp.internal/mcp", "*.corp.internal")).toBe(true);
    expect(at("http://mcp.corp.internal/mcp", "*")).toBe(true);
    expect(at("http://mcp.corp.internal/mcp", "other.internal, ,corp.internal:8080")).toBe(false);
    expect(at("http://mcp.corp.internal:8080/mcp", "corp.internal:8080")).toBe(true);
    expect(at("http://notcorp.internal/mcp", "corp.internal")).toBe(false);
    expect(at("http://[fd00::1]/mcp", "[fd00::1]")).toBe(true);
  });

  it("is only set up when an HTTP proxy is", () => {
    expect(plainHttpProxyFetch({})).toBeUndefined();
    expect(plainHttpProxyFetch({ HTTPS_PROXY: "http://proxy.example.test:3128" })).toBeUndefined();
    expect(plainHttpProxyFetch({ HTTP_PROXY: "proxy.example.test:3128" })).toBeTypeOf("function");
  });

  it("leaves https and exempt requests to fetch", async () => {
    const seen: string[] = [];
    const fallback = (async (input: string | URL | Request) => { seen.push(String(input)); return new Response("{}"); }) as typeof fetch;
    const viaProxy = plainHttpProxyFetch({ HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "corp.internal" }, fallback)!;
    await viaProxy("https://mcp.example.test/mcp");
    await viaProxy("http://mcp.corp.internal/mcp");
    await viaProxy("http://127.0.0.1:4000/mcp");
    expect(seen).toEqual(["https://mcp.example.test/mcp", "http://mcp.corp.internal/mcp", "http://127.0.0.1:4000/mcp"]);
  });
});
