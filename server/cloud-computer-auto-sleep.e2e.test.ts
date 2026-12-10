import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_CLAUDE = join(ROOT, "server/testing/fake-claude-cli.ts");
const INCLUDED = `box_omb_${randomUUID()}`;
const IDLE_MS = 1_500;
// A logged, always-failing docker stands in for a VPS; the fixture is a POSIX shell script.
const FAKE_DOCKER = `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"\nexit 1\n`;

type Call = { method: string; path: string };

describe("VPS activity does not schedule cloud computer sleep", () => {
  let home = "";
  let data = "";
  let dockerLog = "";
  let base = "";
  let child: ChildProcess | null = null;
  let output = "";
  let relay: Server;
  const calls: Call[] = [];

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  const apiOk = async (method: string, path: string, body?: unknown) => {
    const result = await api(method, path, body);
    expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(400);
    return result.body;
  };
  async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() >= end) throw new Error(`Fixture wait expired: ${JSON.stringify(value)}\n${JSON.stringify(calls)}\n${output.slice(-4000)}`);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const newBot = async (name: string, patch: Record<string, unknown>) => {
    const { bot } = await apiOk("POST", "/api/bots", { name });
    await apiOk("PATCH", `/api/bots/${bot.id}`, { browser: false, ...patch });
    return bot as { id: string; name: string; threadId: string };
  };
  const model = (instanceId: string) => ({ modelSelection: { instanceId, model: "claude-sonnet-5" } });

  async function launch() {
    const port = await freePortBlock([0, 1]);
    base = `http://127.0.0.1:${port}`;
    output = "";
    const relayBase = `http://127.0.0.1:${(relay.address() as { port: number }).port}`;
    child = spawn(process.execPath, [join(ROOT, "server/index.ts")], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        HOME: home, USERPROFILE: home, OMB_DATA_DIR: data, TEMP: home, TMP: home, TMPDIR: home,
        OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1),
        OMB_BOAT_API: `${relayBase}/own-key-must-not-be-used`,
        OMB_CLOUD_BOAT_URL: `${relayBase}/relay/api/box/v1`,
        OMB_CLOUD_BOAT_TOKEN: INCLUDED,
        OMB_CLOUD_COMPUTER_IDLE_MS: String(IDLE_MS),
        ...(process.platform === "win32" ? {} : { OMB_EXTRA_PATH: join(home, "bin"), FAKE_DOCKER_LOG: dockerLog }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", chunk => { output += chunk; });
    child.stderr?.on("data", chunk => { output += chunk; });
    await until(async () => {
      if (child!.exitCode !== null) throw new Error(`the server exited:\n${output}`);
      try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; }
    }, Boolean, 30_000);
  }

  beforeAll(async () => {
    relay = createServer((req, res) => {
      calls.push({ method: req.method ?? "GET", path: req.url ?? "/" });
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unexpected cloud provider request" }));
    });
    await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));

    home = mkdtempSync(join(tmpdir(), "omb-cloud-sleep-"));
    data = join(home, "data");
    dockerLog = join(home, "docker.log");
    mkdirSync(data, { recursive: true });
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin", "docker"), FAKE_DOCKER);
    chmodSync(join(home, "bin", "docker"), 0o755);
    writeFileSync(join(data, "config.json"), JSON.stringify({ instances: {
      uses: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE }, environment: { FAKE_CLAUDE_USES_CLOUD_COMPUTER: "1" } },
    } }));
    await launch();
  }, 60_000);

  afterAll(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    if (relay) await new Promise<void>(resolve => { relay.closeAllConnections(); relay.close(() => resolve()); });
    if (home) await removeTempDir(home);
  });

  it.skipIf(process.platform === "win32")("never touches a VPS: its activity starts no idle stop of any kind", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps" } })).status).toBe(200);
    const vee = await newBot("Vee", { ...model("uses"), computer: "cloud", cloudBackend: "vps" });
    const before = calls.length;
    await api("POST", `/api/bots/${vee.id}/computer/screenshot?threadId=${vee.threadId}`, {});
    const controlLeaseId = randomUUID();
    expect(await apiOk("POST", `/api/bots/${vee.id}/computer/control`, { action: "take", controlLeaseId })).toMatchObject({ held: true, owned: true });
    expect(await apiOk("POST", `/api/bots/${vee.id}/computer/control`, { action: "release", controlLeaseId })).toMatchObject({ held: false, released: true });
    await pause(IDLE_MS * 3);
    expect(calls.slice(before)).toEqual([]);
    const docker = existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "";
    expect(docker.split("\n").filter(line => /\b(stop|rm|kill|pause)\b/.test(line))).toEqual([]);
  }, 60_000);
});
