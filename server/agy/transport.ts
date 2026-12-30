import { createHash, randomBytes } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, realpath, rm, statfs } from "node:fs/promises";
import http from "node:http";
import { isIP } from "node:net";
import os, { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { check, type AgyRef, type Part } from "./wire.ts";

function endpoint() {
  const match = /^http:\/\/(100\.\d+\.\d+\.\d+|\[fd7a:115c:a1e0:[0-9a-f:]+\]):([1-9]\d{0,4})\/?$/i.exec(process.env.OPENBOT_AGY_URL ?? "");
  check(match && Number(match[2]) <= 65535);
  const host = match[1].replace(/^\[|\]$/g, "");
  const block = Number(host.split(".")[1]);
  check(isIP(host) === 6 || (isIP(host) === 4 && block >= 64 && block <= 127));
  return { host, port: Number(match[2]) };
}
function source(remote: string) {
  const local = os.networkInterfaces().tailscale0?.find(({ address, internal }) => {
    if (internal || address === remote || isIP(address) !== isIP(remote)) return false;
    if (isIP(address) === 6) return /^fd7a:115c:a1e0:/i.test(address);
    const [prefix, block] = address.split(".").map(Number);
    return prefix === 100 && block >= 64 && block <= 127;
  });
  check(local);
  return local.address;
}
async function bearer() {
  const path = process.env.OPENBOT_AGY_TOKEN_FILE;
  check(process.platform === "linux" && path && isAbsolute(path) && await realpath(path) === path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    check(st.isFile() && st.nlink === 1 && (st.mode & 0o077) === 0 && st.uid === process.geteuid?.() && st.size <= 130);
    const raw = Buffer.alloc(131);
    const { bytesRead } = await file.read(raw);
    const token = raw.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
    check(/^[A-Za-z0-9_-]{32,128}$/.test(token));
    return "Bearer " + token;
  } finally { await file.close(); }
}

interface Form {
  boundary: string;
  parts: AsyncIterable<Uint8Array>;
}
type Body = string | Form;
export async function privateFiles<T>(parts: readonly Part[], fn: (dir: string) => Promise<T>) {
  if (!parts.length) return fn("");
  const dir = await mkdtemp(join(tmpdir(), "openbot-agy-"));
  try {
    const stat = await statfs(dir);
    check(stat.bavail * stat.bsize > 32 * 1024 * 1024 + parts.reduce((n, p) => n + p.size, 0));
    return await fn(dir);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function stage(dir: string, part: Part, data: AsyncIterable<Uint8Array>, guard: () => void, signal?: AbortSignal) {
  const hash = createHash("sha256");
  let total = 0;
  async function* verified() {
    for await (const chunk of data) {
      guard();
      check(chunk instanceof Uint8Array && (total += chunk.length) <= part.size);
      hash.update(chunk);
      yield chunk;
    }
    check(total === part.size && hash.digest("hex") === part.sha256);
  }
  await pipeline(verified(), createWriteStream(join(dir, part.id), { flags: "wx", mode: 0o600 }), { signal });
}
export function form(ref: AgyRef, manifest: string, dir: string, guard: () => void): Body {
  if (!ref.inputs.length) return manifest;
  const boundary = "openbot-" + randomBytes(24).toString("hex");
  function field(id: string) {
    return Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + id + '"\r\n\r\n');
  }
  async function* stream() {
    yield field("manifest");
    yield Buffer.from(manifest + "\r\n");
    for (const input of ref.inputs) {
      guard();
      yield field(input.id);
      for await (const chunk of createReadStream(join(dir, input.id))) {
        guard();
        yield chunk;
      }
      yield Buffer.from("\r\n");
    }
    yield Buffer.from("--" + boundary + "--\r\n");
  }
  return { boundary, parts: stream() };
}

export class AgyJobNotFound extends Error {}

export class AgyTransport {
  private readonly remote = endpoint();
  private async request(path: string, body?: Body, guard?: () => void, signal?: AbortSignal, timeout = 12_000) {
    const authorization = await bearer();
    const localAddress = source(this.remote.host);
    const content = body === undefined ? {} : { "Content-Type": typeof body === "string"
      ? "application/json" : "multipart/form-data; boundary=" + body.boundary };
    const deadline = AbortSignal.timeout(timeout);
    guard?.();
    signal?.throwIfAborted();
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request({
        ...this.remote, localAddress, path, agent: false, method: body === undefined ? "GET" : "POST",
        signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
        headers: { ...content, Authorization: authorization },
      }, resolve);
      req.once("error", reject);
      if (typeof body === "object") pipeline(Readable.from(body.parts), req).catch(reject);
      else req.end(body);
    });
    if (response.statusCode !== 200 && response.statusCode !== 202) {
      response.destroy();
      if (response.statusCode === 404 && body === undefined && !path.includes("?")) throw new AgyJobNotFound();
      throw new Error("AGY request rejected");
    }
    return response;
  }

  async json(path: string, body?: Body, guard?: () => void, signal?: AbortSignal): Promise<unknown> {
    const res = await this.request(path, body, guard, signal, typeof body === "object" ? 300_000 : 12_000);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      check((size += chunk.length) <= 2 * 1024 * 1024);
      chunks.push(chunk);
    }
    check(res.complete && res.headers["content-type"]?.split(";")[0] === "application/json");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  }

  async download(ref: AgyRef, dir: string, part: Part, guard: () => void) {
    const res = await this.request("/jobs/" + ref.id + "?part=" + part.id, undefined, guard, undefined, 300_000);
    try {
      check(res.headers["content-type"] === "application/octet-stream" && res.headers["content-length"] === String(part.size));
      await stage(dir, part, res, guard);
      check(res.complete);
    } finally { res.destroy(); }
  }
}
