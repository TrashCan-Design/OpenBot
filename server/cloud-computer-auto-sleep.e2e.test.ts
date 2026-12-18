import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = process.cwd();
const IDLE_MS = 1_000;
let home = "", data = "", base = "", dockerLog = "", output = "";
let child: ChildProcess | undefined, relay: Server;
const calls: string[] = [];
const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
};

beforeAll(async () => {
  relay = createServer((req, res) => { calls.push(`${req.method} ${req.url}`); res.writeHead(500).end(); });
  await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
  home = mkdtempSync(join(tmpdir(), "omb-retired-cloud-")); data = join(home, "data"); dockerLog = join(home, "docker.log");
  mkdirSync(data, { recursive: true, mode: 0o700 }); mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "bin", "docker"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"\nexit 1\n`);
  chmodSync(join(home, "bin", "docker"), 0o755);
  writeFileSync(join(data, "config.json"), JSON.stringify({ box: { token: "saved-boat-secret" }, features: { smartSetupChoices: false }, instances: {
    claude: { driver: "claudeAgent", config: { cli: join(ROOT, "server/testing/fake-claude-cli.ts") } },
  } }));
  const port = await freePortBlock([0, 1]), relayBase = `http://127.0.0.1:${(relay.address() as { port: number }).port}`;
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [join(ROOT, "server/index.ts")], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    HOME: home, USERPROFILE: home, OPENBOT_DATA_DIR: data, OMB_DATA_DIR: data, TEMP: home, TMP: home, TMPDIR: home,
    OPENBOT_PORT: String(port), OMB_PORT: String(port), OPENBOT_WEBHOOK_PORT: String(port + 1), OMB_WEBHOOK_PORT: String(port + 1),
    BOX_TOKEN: "ambient-boat-secret", OMB_BOAT_API: relayBase, OMB_CLOUD_BOAT_URL: relayBase, OMB_CLOUD_BOAT_TOKEN: "included-boat-secret",
    OMB_CLOUD_COMPUTER_IDLE_MS: String(IDLE_MS), OMB_EXTRA_PATH: join(home, "bin"), FAKE_DOCKER_LOG: dockerLog,
  } });
  child.stdout!.on("data", bytes => { output += bytes; }); child.stderr!.on("data", bytes => { output += bytes; });
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(output.slice(-4000));
    try { if ((await fetch(base + "/api/health")).ok) break; } catch {}
    if (Date.now() > deadline) throw new Error(output.slice(-4000));
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}, 40_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (relay) await new Promise<void>(resolve => { relay.closeAllConnections(); relay.close(() => resolve()); });
  if (home) await removeTempDir(home);
});

describe("retired Boat provider", () => {
  it("returns Gone for inventories, lifecycle routes and credentials without contacting a provider", async () => {
    for (const [method, path] of [["GET", "/api/computers/boxes"], ["POST", "/api/computers/boxes/bx_23456789/sleep"], ["POST", "/api/computers/boxes/bx_23456789/delete"], ["GET", "/api/team-computers"], ["POST", "/api/team-computers"], ["GET", "/api/computers/frames"], ["GET", "/api/computers/usage"]]) {
      expect((await api(method, path!, method === "POST" ? { confirmName: "legacy" } : undefined)).status, path).toBe(410);
    }
    const refusal = await api("PATCH", "/api/config", { box: { token: "replacement-secret" } });
    expect(refusal).toEqual({ status: 410, body: { error: "Boat is unavailable in OpenBot" } });
    const status = await api("GET", "/api/config"); expect(status.body.box).toEqual({ configured: false });
    expect(JSON.stringify(status.body)).not.toMatch(/saved-boat-secret|ambient-boat-secret|included-boat-secret|replacement-secret/);
    const { bot } = (await api("POST", "/api/bots", { name: "Retired legacy cloud" })).body;
    try {
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud" })).status).toBe(200);
      expect((await api("GET", `/api/bots/${bot.id}/computer`)).status).toBe(410);
      for (const action of ["provision", "join", "sleep", "exec", "screenshot", "remove"]) expect((await api("POST", `/api/bots/${bot.id}/computer/${action}`, {})).status, action).toBe(410);
      expect((await api("GET", "/api/local-computer")).status).toBe(200);
    } finally { const removed = await api("DELETE", `/api/bots/${bot.id}`); expect(removed.status, JSON.stringify(removed.body) + output.slice(-2000)).toBe(200); }
    expect((await api("PATCH", "/api/config", { features: { smartSetupChoices: false } })).status).toBe(200);
    expect(readFileSync(join(data, "config.json"), "utf8")).not.toContain("saved-boat-secret");
    expect(calls).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("never touches a VPS: its activity starts no idle stop of any kind", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "fixture-vps" } })).status).toBe(200);
    const { bot } = (await api("POST", "/api/bots", { name: "Vee" })).body;
    const before = calls.length;
    try {
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", cloudBackend: "vps" })).status).toBe(200);
      await api("POST", `/api/bots/${bot.id}/computer/screenshot?threadId=${bot.threadId}`, {});
      const controlLeaseId = "retired-provider-vps-control-12345";
      const take = await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "take", controlLeaseId });
      expect(take.status, JSON.stringify(take.body)).toBe(200);
      const release = await api("POST", `/api/bots/${bot.id}/computer/control`, { action: "release", controlLeaseId });
      expect(release.status, JSON.stringify(release.body)).toBe(200);
      await new Promise(resolve => setTimeout(resolve, IDLE_MS * 3));
      expect(calls.slice(before)).toEqual([]);
      const docker = existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "";
      expect(docker.split("\n").filter(line => /\b(stop|rm|kill|pause)\b/.test(line))).toEqual([]);
    } finally { await api("DELETE", `/api/bots/${bot.id}`); await api("PUT", "/api/config", { vps: { sshAlias: "" } }); }
  }, 30_000);
});
