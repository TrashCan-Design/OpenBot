import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import WebSocket, { type RawData } from "ws";

import { ObscuraHydrationCdp, type QutebrowserCdpClient } from "./browser/auth-vault.ts";

/** The caller has authenticated the guest, profile, executable and private channel before transferring ownership. */
export interface PrivateBrowserCdpEndpoint {
  readonly backend: "qutebrowser" | "obscura";
  readonly namespace: "qutebrowser" | "obscura";
  readonly connectionId: string;
  readonly guestLoopbackPort: number;
  readonly devtoolsPath: string;
  readonly assertCurrent: () => void;
}

/** No endpoint discovery or process spawning occurs here. A supplied stream is owned even if opening fails. */
export interface PrivateBrowserCdpOptions {
  readonly stream: Duplex;
  readonly endpoint: PrivateBrowserCdpEndpoint;
  readonly signal?: AbortSignal;
  readonly handshakeTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly cleanupTimeoutMs?: number;
  readonly maxPending?: number;
  readonly maxMessageBytes?: number;
  /** Cleans only the originally owned exec/SSH process; must never select a resource by an ambient name or reused PID. */
  readonly closeOwned?: () => void | Promise<void>;
}

export interface PrivateBrowserCdpConnection<T> {
  readonly client: T;
  readonly connectionId: string;
  readonly assertCurrent: () => void;
  /** False means the owned cleanup did not complete successfully inside its deadline. The byte channel is destroyed regardless. */
  close(): Promise<boolean>;
}

export class PrivateBrowserCdpError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "PrivateBrowserCdpError"; this.code = code; }
}

/** A definite browser command refusal; unlike an uncertain transport failure, it does not invalidate the connection. */
export class PrivateBrowserCdpCommandError extends Error {
  readonly code: number;
  constructor(code: number) { super("The private browser refused the CDP command."); this.name = "PrivateBrowserCdpCommandError"; this.code = code; }
}

type Params = Record<string, unknown>;
interface Pending {
  resolve: (value: Params) => void;
  reject: (error: Error) => void;
  sessionId?: string;
  timer: ReturnType<typeof setTimeout>;
}
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_BUFFERED_BYTES = 2 * MAX_REQUEST_BYTES;
const methodPattern = /^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;
const opaquePattern = /^[A-Za-z0-9_.-]{1,256}$/;
const record = (value: unknown): value is Params => value !== null && typeof value === "object" && !Array.isArray(value);
function bound(value: number | undefined, fallback: number, max: number): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > max) throw new PrivateBrowserCdpError("EINVAL", "Invalid private browser transport limit.");
  return selected;
}
function syncCurrent(current: () => void): void {
  const result: unknown = current();
  if (result !== undefined) {
    void Promise.resolve(result).catch(() => {});
    throw new PrivateBrowserCdpError("ESTALE", "Private browser authorization must validate synchronously.");
  }
}

class PrivateCdpConnection {
  readonly ready: Promise<void>;
  readonly connectionId: string;
  readonly client: QutebrowserCdpClient;
  readonly #stream: Duplex;
  #socket?: WebSocket;
  readonly #current: () => void;
  readonly #signal?: AbortSignal;
  readonly #cleanup?: () => void | Promise<void>;
  readonly #cleanupTimeoutMs: number;
  readonly #timeoutMs: number;
  readonly #maxPending: number;
  readonly #maxMessageBytes: number;
  readonly #pending = new Map<number, Pending>();
  readonly #abort = () => this.#fail("ECANCELED", "The private browser connection was canceled.");
  #failure: PrivateBrowserCdpError | null = null;
  #closed: Promise<boolean> | null = null;
  #nextId = 0;
  #rejectReady!: (error: Error) => void;
  #handshakeTimer?: ReturnType<typeof setTimeout>;

  constructor(options: PrivateBrowserCdpOptions, backend: PrivateBrowserCdpEndpoint["backend"]) {
    const endpoint = options.endpoint;
    const { namespace, connectionId, guestLoopbackPort, devtoolsPath } = endpoint;
    this.#stream = options.stream;
    this.#current = endpoint.assertCurrent.bind(endpoint);
    this.#cleanup = options.closeOwned?.bind(options);
    this.#signal = options.signal;
    this.#cleanupTimeoutMs = bound(options.cleanupTimeoutMs, 2000, 10_000);
    this.#timeoutMs = bound(options.requestTimeoutMs, 15_000, 120_000);
    this.#maxPending = bound(options.maxPending, 64, 1024);
    this.#maxMessageBytes = bound(options.maxMessageBytes, MAX_BYTES, MAX_BYTES);
    const handshakeTimeout = bound(options.handshakeTimeoutMs, 5000, 30_000);
    if (endpoint.backend !== backend || namespace !== backend || !opaquePattern.test(connectionId) ||
      !Number.isSafeInteger(guestLoopbackPort) || guestLoopbackPort < 1 || guestLoopbackPort > 65535 ||
      !/^\/devtools\/(?:page|browser)\/[A-Za-z0-9_.-]{1,256}$/.test(devtoolsPath) ||
      /\/(?:\.|\.\.)$/.test(devtoolsPath) ||
      (backend === "obscura" && !devtoolsPath.startsWith("/devtools/page/"))) {
      throw new PrivateBrowserCdpError("EINVAL", "Invalid private browser endpoint identity.");
    }
    this.connectionId = connectionId;
    try { syncCurrent(this.#current); }
    catch { throw new PrivateBrowserCdpError("ESTALE", "Private browser authorization is no longer current."); }
    if (this.#signal?.aborted || this.#stream.destroyed || !this.#stream.readable || !this.#stream.writable) {
      throw new PrivateBrowserCdpError("ECANCELED", "The private browser byte channel is unavailable.");
    }
    this.ready = new Promise<void>((resolve, reject) => {
      this.#rejectReady = reject;
      this.#handshakeTimer = setTimeout(() => this.#fail("ETIMEDOUT", "The private browser upgrade exceeded its absolute deadline."), handshakeTimeout);
      this.#socket = new WebSocket(`ws://127.0.0.1:${guestLoopbackPort}${devtoolsPath}`, {
        // Node 24 HTTP accepts a Duplex here; @types/ws 8 declares the narrower net.Socket return.
        createConnection: () => this.#stream as Socket,
        handshakeTimeout, followRedirects: false, perMessageDeflate: false, maxPayload: this.#maxMessageBytes,
      });
      this.#socket.once("open", () => {
        clearTimeout(this.#handshakeTimer);
        try { this.assertCurrent(); resolve(); }
        catch { this.#fail("ESTALE", "Private browser authorization is no longer current."); }
      });
      this.#socket.on("message", (data, binary) => this.#receive(data, binary));
      this.#socket.on("error", () => this.#fail("ECONNRESET", "The private browser WebSocket failed."));
      this.#socket.on("close", () => this.#fail("ECONNRESET", "The private browser WebSocket closed."));
      this.#stream.once("error", this.#streamFailure);
      this.#stream.once("end", this.#streamFailure);
      this.#stream.once("close", this.#streamFailure);
      this.#signal?.addEventListener("abort", this.#abort, { once: true });
      if (this.#signal?.aborted) this.#abort();
    });
    this.client = Object.freeze({ send: this.send.bind(this) });
  }

  readonly #streamFailure = () => this.#fail("ECONNRESET", "The original private browser byte channel closed.");

  assertCurrent = (): void => {
    if (this.#failure) throw this.#failure;
    try { syncCurrent(this.#current); }
    catch {
      this.#fail("ESTALE", "Private browser authorization is no longer current.");
      throw this.#failure;
    }
  };

  async send(method: string, params: Params = {}, sessionId?: string): Promise<Params> {
    this.assertCurrent();
    if (!methodPattern.test(method) || !record(params) || (sessionId !== undefined && !opaquePattern.test(sessionId))) {
      throw new PrivateBrowserCdpError("EINVAL", "Invalid private browser CDP command.");
    }
    if (this.#pending.size >= this.#maxPending) throw new PrivateBrowserCdpError("EBUSY", "The private browser request limit was reached.");
    if (this.#nextId >= Number.MAX_SAFE_INTEGER) {
      this.#fail("EPROTO", "The private browser request identity limit was reached.");
      throw this.#failure;
    }
    const id = ++this.#nextId;
    let text: string;
    try { text = JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }); }
    catch { throw new PrivateBrowserCdpError("EINVAL", "The private browser command cannot be serialized."); }
    if (Buffer.byteLength(text) > Math.min(MAX_REQUEST_BYTES, this.#maxMessageBytes)) throw new PrivateBrowserCdpError("E2BIG", "The private browser command exceeds its byte limit.");
    this.assertCurrent();
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount + Buffer.byteLength(text) > MAX_BUFFERED_BYTES) {
      this.#fail("EPIPE", "The private browser byte channel cannot accept the command.");
      throw this.#failure;
    }
    if (this.#pending.size >= this.#maxPending) throw new PrivateBrowserCdpError("EBUSY", "The private browser request limit was reached.");
    return new Promise<Params>((resolve, reject) => {
      const timer = setTimeout(() => this.#fail("ETIMEDOUT", "A private browser command exceeded its absolute deadline."), this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, sessionId });
      try { socket.send(text, (error) => { if (error) this.#fail("EPIPE", "Writing the private browser command failed."); }); }
      catch { this.#fail("EPIPE", "Writing the private browser command failed."); }
    });
  }

  #receive(data: RawData, binary: boolean): void {
    if (this.#failure) return;
    try {
      this.assertCurrent();
      if (binary) throw new Error("binary");
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.length > this.#maxMessageBytes) throw new Error("size");
      const message: unknown = JSON.parse(bytes.toString("utf8"));
      if (!record(message)) throw new Error("object");
      if (message.id === undefined) {
        if (typeof message.method !== "string" || !methodPattern.test(message.method) ||
          (message.params !== undefined && !record(message.params)) || message.result !== undefined || message.error !== undefined ||
          (message.sessionId !== undefined && (typeof message.sessionId !== "string" || !opaquePattern.test(message.sessionId)))) throw new Error("event");
        return;
      }
      if (!Number.isSafeInteger(message.id) || typeof message.id !== "number" || message.method !== undefined || message.params !== undefined) throw new Error("id");
      const pending = this.#pending.get(message.id);
      if (!pending || message.sessionId !== pending.sessionId || Object.hasOwn(message, "result") === Object.hasOwn(message, "error")) throw new Error("response");
      if (Object.hasOwn(message, "result") ? !record(message.result) : !record(message.error) || !Number.isSafeInteger(message.error.code) || typeof message.error.message !== "string") throw new Error("result");
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (record(message.error)) pending.reject(new PrivateBrowserCdpCommandError(message.error.code as number));
      else pending.resolve(message.result as Params);
    } catch { this.#fail("EPROTO", "The private browser sent an invalid CDP message."); }
  }

  #fail(code: string, message: string): void {
    if (this.#failure) return;
    this.#failure = new PrivateBrowserCdpError(code, message);
    clearTimeout(this.#handshakeTimer);
    this.#rejectReady?.(this.#failure);
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(this.#failure); }
    this.#pending.clear();
    this.#signal?.removeEventListener("abort", this.#abort);
    this.#socket?.terminate();
    this.#stream.destroy();
    void this.#cleanupOwned();
  }

  #cleanupOwned(): Promise<boolean> {
    if (this.#closed) return this.#closed;
    this.#closed = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), this.#cleanupTimeoutMs);
      Promise.resolve().then(() => this.#cleanup?.()).then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(false); });
    });
    return this.#closed;
  }

  close = (): Promise<boolean> => {
    this.#fail("ECLOSED", "The private browser connection was closed by its owner.");
    return this.#cleanupOwned();
  };
}

async function open<T>(options: PrivateBrowserCdpOptions, backend: PrivateBrowserCdpEndpoint["backend"], capability: (client: QutebrowserCdpClient) => T): Promise<PrivateBrowserCdpConnection<T>> {
  const stream = options.stream;
  const closeOwned = options.closeOwned?.bind(options);
  const cleanupTimeoutMs = options.cleanupTimeoutMs;
  let connection: PrivateCdpConnection | undefined;
  try {
    const endpoint = options.endpoint;
    const captured = Object.freeze({
      stream, closeOwned, cleanupTimeoutMs, signal: options.signal,
      handshakeTimeoutMs: options.handshakeTimeoutMs, requestTimeoutMs: options.requestTimeoutMs,
      maxPending: options.maxPending, maxMessageBytes: options.maxMessageBytes,
      endpoint: Object.freeze({
        backend: endpoint.backend, namespace: endpoint.namespace, connectionId: endpoint.connectionId,
        guestLoopbackPort: endpoint.guestLoopbackPort, devtoolsPath: endpoint.devtoolsPath,
        assertCurrent: endpoint.assertCurrent.bind(endpoint),
      }),
    });
    connection = new PrivateCdpConnection(captured, backend);
    await connection.ready;
    return Object.freeze({ client: capability(connection.client), connectionId: connection.connectionId, assertCurrent: connection.assertCurrent, close: connection.close });
  } catch (error) {
    if (connection) await connection.close();
    else {
      stream.destroy();
      const timeoutMs = Number.isSafeInteger(cleanupTimeoutMs) && cleanupTimeoutMs! > 0 && cleanupTimeoutMs! <= 10_000 ? cleanupTimeoutMs! : 2000;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        Promise.resolve().then(() => closeOwned?.()).then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); });
      });
    }
    throw error;
  }
}

/** Host-only raw export authority on one verified private Qutebrowser connection. Never give this client to model tools. */
export function openQutebrowserExportTransport(options: PrivateBrowserCdpOptions): Promise<PrivateBrowserCdpConnection<QutebrowserCdpClient>> {
  return open(options, "qutebrowser", (client) => client);
}

/** Exposes only the existing restricted hydration capability; no raw Obscura CDP or model execution transport is returned. */
export function openObscuraHydrationTransport(options: PrivateBrowserCdpOptions): Promise<PrivateBrowserCdpConnection<ObscuraHydrationCdp>> {
  return open(options, "obscura", (client) => new ObscuraHydrationCdp(client));
}
