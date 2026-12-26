// A fake `docker` on OMB_EXTRA_PATH stands in for the VPS (the server runs in its own process): argv in, canned inspect JSON out, every call logged.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BASE_IMAGE_DIGEST,
  BASE_IMAGE_LABEL,
  CUA_DRIVER_VERSION,
  DRIVER_LABEL,
  IMAGE_LAYER_LABEL,
  IMAGE_LAYER_VERSION,
  MANAGED_LABEL,
} from "./container-computer.ts";
import { VPS_CONTAINER_LABEL, VPS_IMAGE, VPS_MANAGED_LABEL, VPS_VIEWER_LABEL, vpsContainerName } from "./vps-computer.ts";
import { sharedVpsOwnerId } from "./shared-vps.ts";
import { ChatMcpClient } from "./drivers/chat-mcp-tools.ts";
import { CONTROL_BUSY, CONTROL_REFUSAL_PLAIN, controlRefusal, createControlClient } from "./control-client.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import type { RoutineSchedule } from "../shared/routines.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const IMAGE_ID = `sha256:${"a".repeat(64)}`;
const CONTAINER_ID = "b".repeat(64);
/** Shortened, but past the 2 s after which the bridges' old control client told the model a person had taken control. */
const CALL_WAIT_MS = 3_000;

// the fake docker is a POSIX shell script, like every process fixture here
const posixOnly = describe.skipIf(process.platform === "win32");

function imageInspectJson(): string {
  return JSON.stringify([
    {
      Id: IMAGE_ID,
      Config: {
        Labels: {
          [MANAGED_LABEL]: "1",
          [DRIVER_LABEL]: CUA_DRIVER_VERSION,
          [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
          [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
        },
      },
    },
  ]);
}

/** The fake docker substitutes __NAME__ from the inspect argv: the container name derives from a runtime bot id. */
function containerInspectTemplate(): string {
  return JSON.stringify([
    {
      Id: CONTAINER_ID,
      Name: "/__NAME__",
      Image: IMAGE_ID,
      Config: {
        Image: VPS_IMAGE,
        Env: ["VNC_PW=test-viewer-secret"],
        Labels: {
          [VPS_MANAGED_LABEL]: "1",
          [VPS_CONTAINER_LABEL]: "__NAME__",
          [MANAGED_LABEL]: "1",
          [DRIVER_LABEL]: CUA_DRIVER_VERSION,
          [BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST,
          [IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION,
          [VPS_VIEWER_LABEL]: "1",
        },
      },
      State: { Running: true },
      NetworkSettings: { Networks: { bridge: { IPAddress: "172.17.0.5" } } },
      Mounts: [],
      HostConfig: {
        Binds: [],
        VolumesFrom: [],
        NetworkMode: "bridge",
        PortBindings: {},
        PublishAllPorts: false,
        Memory: 4 * 1024 * 1024 * 1024,
        MemorySwap: 4 * 1024 * 1024 * 1024,
        NanoCpus: 2_000_000_000,
        PidsLimit: 512,
        CapDrop: ["ALL"],
        CapAdd: ["CAP_SETUID", "CAP_SETGID"],
        Privileged: false,
        PidMode: "",
        IpcMode: "private",
        UTSMode: "",
        ShmSize: 512 * 1024 * 1024,
        Devices: [],
        DeviceRequests: [],
        SecurityOpt: [],
        UsernsMode: "",
        CgroupnsMode: "private",
        OomKillDisable: false,
        AutoRemove: false,
        RestartPolicy: { Name: "unless-stopped", MaximumRetryCount: 0 },
      },
    },
  ]);
}

const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
server=$(printf '%s' "$2" | sed 's|ssh://||')
if [ -f "$FAKE_DOCKER_DIR/unreachable.$server" ]; then echo "ssh: Could not resolve hostname $server: nodename nor servname provided, or not known" >&2; exit 255; fi
if [ -f "$FAKE_DOCKER_DIR/hold" ]; then
  : > "$FAKE_DOCKER_DIR/started"
  while [ -f "$FAKE_DOCKER_DIR/hold" ]; do sleep 0.05; done
fi
if [ -f "$FAKE_DOCKER_DIR/fail-inspect-once" ] && { [ "$3" = "image" ] || [ "$3" = "inspect" ]; }; then
  rm "$FAKE_DOCKER_DIR/fail-inspect-once"
  echo "ssh: connection reset by peer" >&2
  exit 1
fi
case "$*" in
  *" exec -u cua "*" -I -c "*"wnck_screen_get_active_window"*)
    if [ -f "$FAKE_DOCKER_DIR/text-browser" ]; then
      case "$*" in *" 325 123 284") echo '"Academics - Navrachana University - qutebrowser"' ;; *) echo '"desktop"' ;; esac
    elif [ -f "$FAKE_DOCKER_DIR/blank-browser" ]; then echo '"about:blank - qutebrowser"'
    else echo '"Academics - Navrachana University — Mozilla Firefox"'; fi ;;
  *" exec -u cua "*" -I -c "*" qutebrowser "*)
    if [ -f "$FAKE_DOCKER_DIR/blank-browser" ] || [ -f "$FAKE_DOCKER_DIR/text-browser" ]; then echo '{"pid":325,"start":"123","window":284,"profileDevice":1,"profileInode":2}'
    else echo '{"failed":true}'; fi ;;
  *" exec -u cua "*" -I -c "*" firefox "*) echo '{"pid":325,"start":"123","window":284,"profileDevice":1,"profileInode":2}' ;;
  *" run "*) rm -f "$FAKE_DOCKER_DIR/container-missing" ;;
  *" stop "*) sed 's/"Running":true/"Running":false/' "$FAKE_DOCKER_DIR/container.json.tpl" > "$FAKE_DOCKER_DIR/container.next"; mv "$FAKE_DOCKER_DIR/container.next" "$FAKE_DOCKER_DIR/container.json.tpl" ;;
  *" start "*) sed 's/"Running":false/"Running":true/' "$FAKE_DOCKER_DIR/container.json.tpl" > "$FAKE_DOCKER_DIR/container.next"; mv "$FAKE_DOCKER_DIR/container.next" "$FAKE_DOCKER_DIR/container.json.tpl" ;;
  *" container ls "*)
    alias=$(printf '%s' "$2" | sed 's|ssh://||')
    if [ -f "$FAKE_DOCKER_DIR/inventory-empty" ]; then :;
    elif [ -f "$FAKE_DOCKER_DIR/container.name.$alias" ]; then echo "${CONTAINER_ID}";
    elif ls "$FAKE_DOCKER_DIR"/container.name.* >/dev/null 2>&1; then :;
    else echo "${CONTAINER_ID}"; fi ;;
  *" container inspect "*)
    alias=$(printf '%s' "$2" | sed 's|ssh://||')
    if [ -f "$FAKE_DOCKER_DIR/container.name.$alias" ]; then name=$(cat "$FAKE_DOCKER_DIR/container.name.$alias"); else name=$(cat "$FAKE_DOCKER_DIR/container.name"); fi
    sed "s|__NAME__|$name|g" "$FAKE_DOCKER_DIR/container.json.tpl" ;;
  *" image inspect "*)
    cat "$FAKE_DOCKER_DIR/image.json" ;;
  *" exec "*" mcp "*) exec "/usr/bin/env" node "$FAKE_DOCKER_DIR/cua-mcp.mjs" ;;
  *" exec "*" -I -S -c "*"desktop-ready"*) echo "desktop-ready" ;;
  *" exec "*"--version"*) echo "cua-driver ${CUA_DRIVER_VERSION}" ;;
  *" exec "*"--screenshot-out-file"*)
    : > "$FAKE_DOCKER_DIR/capture-started"
    while [ -f "$FAKE_DOCKER_DIR/hold-capture" ]; do sleep 0.05; done
    if [ -f "$FAKE_DOCKER_DIR/fail-capture" ]; then echo "fixture capture failed" >&2; exit 1; fi
    echo "{}" ;;
  *" exec "*"health_report"*) echo '{"schema_version":"1","overall":"ok","checks":[]}' ;;
  *" exec "*"get_desktop_state"*) echo "{}" ;;
  *" exec "*"base64"*) cat "$FAKE_DOCKER_DIR/screenshot.b64" ;;
  *" exec "*"status"*) echo "running" ;;
  *" exec "*"rm -f"*) : ;;
  *" rm -f "*) : ;;
  *" inspect "*)
    if [ -f "$FAKE_DOCKER_DIR/container-missing" ]; then echo "No such container" >&2; exit 1; fi
    for arg in "$@"; do name="$arg"; done
    alias=$(printf '%s' "$2" | sed 's|ssh://||')
    if [ -f "$FAKE_DOCKER_DIR/container.name.$alias" ]; then printf '%s' "$name" > "$FAKE_DOCKER_DIR/container.name.$alias"; else printf '%s' "$name" > "$FAKE_DOCKER_DIR/container.name"; fi
    if [ "$4" = "${VPS_IMAGE}" ] && [ -n "$5" ]; then
      sed 's/]$//g' "$FAKE_DOCKER_DIR/image.json"
      sed "s|^\\[|,|;s|__NAME__|$name|g" "$FAKE_DOCKER_DIR/container.json.tpl"
    else sed "s|__NAME__|$name|g" "$FAKE_DOCKER_DIR/container.json.tpl"; fi ;;
  *) echo "unexpected docker invocation: $*" >&2; exit 64 ;;
esac
`;

posixOnly("VPS turn routing e2e (fake ACP fleet + fake docker over SSH)", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  let gateFile: string;
  let acpDump: string;
  // A second engine with its own gate: a teammate that stays mid-turn while the VPS bot answers it.
  let askerGate: string;
  let askerDump: string;
  let dockerLog: string;

  type ApiBody = Record<string, string | boolean | null | RoutineSchedule | { instanceId: string; model: string } | { sshAlias: string } | { engine: "dual" | "agent-browser" }>;

  const api = async (method: string, path: string, body?: ApiBody): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };

  const botById = async (id: string) =>
    (await api("GET", "/api/bots")).body.bots.find((b: any) => b.id === id);

  const until = async (probe: () => Promise<boolean>, what: string, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await probe()) return;
      if (Date.now() > deadline) throw new Error(`${what} never happened. stderr: ${stderr.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  beforeAll(async () => {
    chmodSync(FAKE_CLI, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-vps-routing-"));
    mkdirSync(join(home, ".openmausbot"), { recursive: true, mode: 0o700 });
    const fakeBin = join(home, "fakebin");
    mkdirSync(fakeBin, { recursive: true });
    gateFile = join(home, "turn.gate");
    acpDump = join(home, "acp.dump.json");
    askerGate = join(home, "asker.gate");
    askerDump = join(home, "asker.dump.json");
    dockerLog = join(fakeBin, "docker.log");

    writeFileSync(join(fakeBin, "docker"), FAKE_DOCKER, { mode: 0o755 });
    chmodSync(join(fakeBin, "docker"), 0o755);
    // Only the viewer's local listening socket is simulated; no SSH network or real VPS is contacted.
    writeFileSync(join(fakeBin, "ssh"), `#!${process.execPath}
import { createServer } from 'node:net';
const args = process.argv.slice(2);
const forward = args[args.indexOf('-L') + 1];
const port = Number(forward.split(':')[1]);
createServer(socket => socket.end()).listen(port, '127.0.0.1');
`, { mode: 0o755 });
    writeFileSync(join(fakeBin, "cua-mcp.mjs"), `
import { createInterface } from "node:readline";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.id === undefined) continue;
  let result = {};
  if (frame.method === "initialize") result = { protocolVersion: "2024-11-05", capabilities: { tools: {} } };
  if (frame.method === "tools/list") result = { tools: ["get_desktop_state", "click", "get_window_state"].map(name => ({ name, inputSchema: { type: "object", properties: name === "get_window_state" ? { window_id: { type: "integer" }, pid: { type: "integer" }, include_screenshot: { type: "boolean" } } : {}, additionalProperties: false } })) };
  if (frame.method === "tools/call") {
    appendFileSync(process.env.FAKE_DOCKER_LOG, "cua-tool:" + frame.params.name + "\\n");
    if (frame.params.name === "click" && existsSync(process.env.FAKE_DOCKER_DIR + "/lose-click")) process.exit(1);
    result = frame.params.name === "get_desktop_state" ? { content: [{ type: "image", mimeType: "image/png", data: readFileSync(process.env.FAKE_DOCKER_DIR + "/screenshot.b64", "utf8").trim() }] } : { content: [] };
    if (frame.params.name === "get_window_state") {
      const { window_id, include_screenshot } = frame.params.arguments;
      const title = existsSync(process.env.FAKE_DOCKER_DIR + "/blank-browser") ? "about:blank" : "Academics - Navrachana University";
      result = { content: [{ type: "text", text: title }], structuredContent: { window_id, pid: 325, window_title: title } };
      if (include_screenshot !== false) result.content.push({ type: "image", mimeType: "image/png", data: readFileSync(process.env.FAKE_DOCKER_DIR + "/screenshot.b64", "utf8").trim() });
    }
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\\n");
}
`);
    writeFileSync(join(fakeBin, "image.json"), imageInspectJson());
    writeFileSync(join(fakeBin, "container.json.tpl"), containerInspectTemplate());
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(600),
      Buffer.from("IEND", "ascii"),
    ]);
    writeFileSync(join(fakeBin, "screenshot.b64"), png.toString("base64"));
    writeFileSync(dockerLog, "");

    writeFileSync(
      join(home, ".openmausbot", "config.json"),
      JSON.stringify({
        instances: {
          vps: {
            driver: "grokAgent",
            environment: { FAKE_ACP_MODE: "echo-gated", FAKE_ACP_GATE_FILE: gateFile, FAKE_ACP_DUMP: acpDump },
            config: { cli: FAKE_CLI, fullAuto: true },
          },
          asker: {
            driver: "grokAgent",
            environment: { FAKE_ACP_MODE: "echo-gated", FAKE_ACP_GATE_FILE: askerGate, FAKE_ACP_DUMP: askerDump },
            config: { cli: FAKE_CLI, fullAuto: true },
          },
        },
      }),
    );

    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      OMB_PORT: String(PORT),
      OMB_EXTRA_PATH: fakeBin,
      FAKE_DOCKER_DIR: fakeBin,
      FAKE_DOCKER_LOG: dockerLog,
      OMB_COMPUTER_CALL_WAIT_MS: String(CALL_WAIT_MS),
    };
    if (process.env.PATH) env.PATH = process.env.PATH;
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (c) => (stderr += c));

    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
      }
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }, 40_000);

  afterAll(async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  });

  it("recovers a transient VPS inspection failure through the real status route without provisioning", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", cloudBackend: "vps" });
    const marker = join(dirname(dockerLog), "fail-inspect-once");
    const offset = readFileSync(dockerLog, "utf8").length;
    writeFileSync(marker, "fail once");
    try {
      const result = await api("GET", `/api/bots/${bot.id}/computer`);
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ backend: "vps", ready: true, container: "running" });
      const calls = readFileSync(dockerLog, "utf8").slice(offset);
      expect(calls.split("\n").filter(line => line.includes(` inspect ${VPS_IMAGE}`))).toHaveLength(2);
      expect(existsSync(marker)).toBe(false);
      expect(calls).not.toMatch(/ssh:\/\/production-vps (run|start|stop|rm|pull|build) /);
    } finally { rmSync(marker, { force: true }); }
  });

  it("shares one installation-owned desktop, serializes human control, and survives bot deletion", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const alpha = (await api("POST", "/api/bots")).body.bot;
    const beta = (await api("POST", "/api/bots")).body.bot;
    for (const bot of [alpha, beta]) {
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared",
      })).status).toBe(200);
    }
    const first = await api("GET", `/api/bots/${alpha.id}/computer`);
    const second = await api("GET", `/api/bots/${beta.id}/computer`);
    expect(first.body.container_name).toBe(vpsContainerName(sharedVpsOwnerId("production-vps")));
    expect(second.body.container_name).toBe(first.body.container_name);
    expect(first.body.sharedDesktop.mode).toBe("shared");
    const recovery = `/api/bots/${alpha.id}/computer/recover`;
    expect((await api("POST", recovery, {})).status).toBe(400);
    expect((await api("POST", recovery, { confirmStop: true })).status).toBe(409);
    const unreachable = join(dirname(dockerLog), "unreachable.production-vps");
    writeFileSync(unreachable, "offline");
    try {
      const failed = await api("POST", `/api/bots/${beta.id}/computer/provision`, {});
      expect(failed.status).toBe(409);
      expect(failed.body.error).toMatch(/Docker over SSH/i);
    } finally { rmSync(unreachable, { force: true }); }
    expect((await api("POST", `/api/bots/${beta.id}/computer/provision`, {})).body.ready).toBe(true);
    const lease = "a".repeat(24);
    const takeover = await api("POST", `/api/bots/${alpha.id}/computer/control`, { action: "take", controlLeaseId: lease });
    expect(takeover.body).toMatchObject({ held: true, owned: true });
    const renewal = await api("POST", `/api/bots/${alpha.id}/computer/control`, { action: "renew", controlLeaseId: lease });
    expect(renewal.body).toMatchObject({ held: true, owned: true });
    expect((await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.controller).toBe("person");
    expect((await api("POST", `/api/bots/${beta.id}/computer/join`, {})).status).toBe(409);
    const joined = await api("POST", `/api/bots/${beta.id}/computer/join?controlLeaseId=${lease}`, {});
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body.socketPath).toContain(`botId=${beta.id}&threadId=${beta.threadId}&controlLeaseId=${lease}`);
    const observed = await api("POST", `/api/bots/${beta.id}/computer/screenshot`, {});
    expect(observed.status).toBe(200);
    expect(observed.body.inputPermitted).toBe(false);
    expect(observed.body.controller).toBe("person");
    expect(typeof observed.body.png).toBe("string");
    expect((await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.controller).toBe("person");
    const secondLease = "b".repeat(24);
    const queuedPerson = api("POST", `/api/bots/${beta.id}/computer/control`, { action: "take", controlLeaseId: secondLease });
    await until(async () => (await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.waitingQueue.some((entry: { id: string }) => entry.id === "person"), "the second person joining the queue");
    expect((await api("POST", `/api/bots/${beta.id}/computer/remove`, {})).status).toBe(409);
    expect((await api("POST", `/api/bots/${alpha.id}/computer/control`, { action: "release", controlLeaseId: lease })).body.released).toBe(true);
    expect((await queuedPerson).body).toMatchObject({ held: true, owned: true });
    expect((await api("GET", `/api/desktop-viewer/vps/${beta.id}`)).status).toBe(409);
    const replace = "c".repeat(24), path = `/api/bots/${beta.id}/computer/control`;
    expect((await api("POST", path, { action: "take", controlLeaseId: replace, reclaim: true })).body.owned).toBe(true);
    expect((await api("POST", path, { action: "release", controlLeaseId: secondLease })).body.released).toBe(false);
    expect((await api("POST", path, { action: "check", controlLeaseId: replace })).body.owned).toBe(true);
    expect((await api("POST", path, { action: "release", controlLeaseId: replace })).body.released).toBe(true);
    expect((await api("GET", `/api/desktop-viewer/vps/${beta.id}`)).status).toBe(403);
    const offset = readFileSync(dockerLog, "utf8").length;
    expect((await api("DELETE", `/api/bots/${alpha.id}`)).status).toBe(200);
    expect(readFileSync(dockerLog, "utf8").slice(offset)).not.toMatch(/ rm -f /);
    expect((await api("GET", `/api/bots/${beta.id}/computer`)).body.container_name).toBe(second.body.container_name);
  }, 30_000);

  it("requires a verified foreground page for a mixed request, leaves research alone and never queues behind a person", async () => {
    await api("PATCH", "/api/config", { vps: { sshAlias: "production-vps" } });
    const bot = (await api("POST", "/api/bots")).body.bot;
    const base = `/api/bots/${bot.id}`;
    await api("PATCH", base, { browser: true, computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared", modelSelection: { instanceId: "vps", model: "fake-model" } });
    const dump = `${acpDump}.mcp.json`;
    const mixed = "Open Navrachana website and find out which courses they offer";
    const control = (action: string) => api("POST", `${base}/computer/control`, { action, controlLeaseId: "occupied-person-lease-1234" });
    const turn = async (text: string, mode: "none" | "verified" | "busy" | "guest" | "blank" | "text") => {
      for (const file of [gateFile, dump]) rmSync(file, { force: true });
      const threadId = (await api("POST", `${base}/tasks`, { title: mode })).body.task.threadId;
      let connection: ChatMcpClient | undefined;
      try {
        await api("POST", `${base}/messages`, { threadId, text });
        await until(async () => existsSync(dump), "the browsing turn");
        const computer = JSON.parse(readFileSync(dump, "utf8")).find((mount: { name: string }) => mount.name === "computer");
        const env = Object.fromEntries(computer.env.map(({ name, value }: { name: string; value: string }) => [name, value]));
        expect(env.OMB_VPS_RECONNECT).toBe("1");
        const client = new ChatMcpClient({ command: computer.command, args: computer.args, env: { ...env, HOME: home, USERPROFILE: home } }, true);
        connection = client;
        const signal = AbortSignal.timeout(15_000);
        const call = (name: string, args = {}) => client.call("tools/call", { name, arguments: args }, signal, 10_000);
        const names = (await client.tools(signal)).map(tool => (tool as { name: string }).name);
        expect(names).toContain("get_desktop_state");
        for (const tool of ["open_bot_browser", "verify_visible_page"]) expect(names.includes(tool)).toBe(mode !== "guest");
        if (mode === "guest") {
          expect(await call("get_shared_desktop_status")).toMatchObject({ content: [{ text: expect.stringContaining("temporary profile") }] });
          expect(await call("open_bot_browser")).toMatchObject({ isError: true });
          expect((await api("GET", `${base}/computer`)).body.sharedDesktop.controller).toBeNull();
        }
        if (mode === "busy") {
          expect(await call("open_bot_browser")).toMatchObject({ isError: true });
          expect((await api("GET", `${base}/computer`)).body.sharedDesktop.waitingQueue).toEqual([]);
          await control("release");
          expect(await call("open_bot_browser")).toMatchObject({ isError: true });
        }
        if (mode === "blank") {
          expect(await call("open_bot_browser")).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("fresh get_desktop_state") }] });
          await call("get_desktop_state");
          expect(await call("open_bot_browser")).toMatchObject({ content: [{ text: expect.stringContaining("qutebrowser window_id 284") }] });
          const verify = () => call("verify_visible_page", { title: "about:blank" });
          expect(await verify()).toHaveProperty("isError", true);
          await call("get_window_state", { window_id: 284 });
          if (text === mixed) {
            expect(await verify()).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("blank tab") }] });
          } else {
            expect(await verify()).toMatchObject({ content: [{ text: expect.stringContaining("No website was verified") }] });
          }
        }
        if (mode === "text") {
          expect(await call("open_bot_browser", { prepare_only: true })).toMatchObject({ content: [{ text: expect.stringContaining("No screenshot taken") }] });
          expect(await call("open_bot_browser")).toMatchObject({ content: [{ text: expect.stringContaining("qutebrowser window_id 284") }] });
          expect(await call("get_window_state", { window_id: 284, pid: 325 })).toMatchObject({ content: [{ type: "text", text: expect.stringContaining("Academics") }] });
          expect(await call("verify_visible_page", { title: "Academics" })).toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
          const status = await call("get_shared_desktop_status", { include_diagnostics: true }) as { content: { text: string }[] };
          expect(JSON.parse(status.content[0]!.text.split("Shared desktop observations: ")[1]!)).toMatchObject({
            preparations: 1, desktopReads: 0, windowReads: 1, captured: 0, requested: 0, imagesReturned: 0, foregroundConfirmed: 1,
          });
        }
        if (mode === "verified") {
          expect(await call("get_shared_desktop_status")).toMatchObject({ content: [{ text: expect.stringContaining("open_bot_browser") }] });
          expect(await call("open_bot_browser", { prepare_only: true })).toMatchObject({ content: expect.arrayContaining([expect.objectContaining({ type: "image" })]) });
          expect(await call("open_bot_browser")).toMatchObject({ content: [{ text: expect.stringContaining("firefox window_id 284") }] });
          const verify = () => call("verify_visible_page", { title: "Academics" });
          await call("get_window_state", { window_id: 283 });
          expect(await verify()).toHaveProperty("isError", true);
          await call("get_window_state", { window_id: 284 });
          expect(await call("verify_visible_page", { title: "Wrong page" })).toHaveProperty("isError", true);
          expect(await verify()).toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
          await call("click");
          expect(await verify()).toHaveProperty("isError", true);
          await call("get_window_state", { window_id: 284 });
          expect(await verify()).toMatchObject({ content: [{ text: expect.stringContaining("Confirmed") }] });
        }
        writeFileSync(gateFile, "open");
        await until(async () => !(await botById(bot.id)).tasks.find((task: any) => task.threadId === threadId)?.busy, "the browser reply");
        const rows = (await api("GET", `/api/threads/${threadId}/messages?limit=100`)).body.messages;
        const replies = rows.filter((row: any) => row.role === "bot" && row.kind === "text").map((row: any) => row.text);
        const expected = text.startsWith(mixed) ? "Visible execution REQUIRED" : text === "Open bot browser" ? "Browser window only" : "Prefer fast, accurate background research";
        expect(replies.find((reply: string) => reply.startsWith("echo:"))).toContain(expected);
        return replies.filter((reply: string) => reply.startsWith("**")).join(" ");
      } finally {
        await connection?.close();
        writeFileSync(gateFile, "open");
        await api("POST", `${base}/interrupt`, { threadId });
      }
    };
    expect(await turn(mixed, "none")).toContain("**OpenBot could not confirm");
    expect(await turn("What courses does Navrachana offer?", "none")).not.toContain("**OpenBot could not confirm");
    expect((await api("PATCH", base, { browser: false })).status).toBe(200);
    const blank = join(dirname(dockerLog), "blank-browser");
    writeFileSync(blank, "");
    try {
      expect(await turn("Open bot browser", "blank")).not.toContain("**OpenBot could not confirm");
      expect(await turn(mixed, "blank")).toContain("**OpenBot could not confirm");
    } finally { rmSync(blank, { force: true }); }
    const textBrowser = join(dirname(dockerLog), "text-browser");
    writeFileSync(textBrowser, "");
    try { expect(await turn(mixed, "text")).not.toContain("**OpenBot could not confirm"); }
    finally { rmSync(textBrowser, { force: true }); }
    expect(await turn(mixed, "verified")).not.toContain("**OpenBot could not confirm");
    expect(await turn(mixed + "\nExecute all tests. Report PASS, PARTIAL, FAIL or BLOCKED.\n01 EASY | VISIBLE | example.org\n02 HARD | BACKGROUND | example.net", "verified")).toContain("Missing or unrun tests: 01, 02");
    expect((await control("take")).body).toMatchObject({ owned: true });
    try { expect(await turn(mixed, "busy")).toContain("**The VPS desktop was unavailable"); }
    finally { await control("release"); }
    expect((await api("PATCH", base, { browserProfile: "guest" })).status).toBe(200);
    expect(await turn(mixed, "guest")).toContain("**OpenBot could not confirm");
  }, 60_000);

  it("recovers a shared desktop after a lost action reply and restores human and bot input", async () => {
    await api("PATCH", "/api/config", { vps: { sshAlias: "production-vps" } });
    const bot = (await api("POST", "/api/bots")).body.bot;
    const base = `/api/bots/${bot.id}`;
    expect((await api("PATCH", base, { computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared", modelSelection: { instanceId: "vps", model: "fake-model" } })).status).toBe(200);
    const marker = join(dirname(dockerLog), "lose-click"), dump = `${acpDump}.mcp.json`;
    const offset = readFileSync(dockerLog, "utf8").length;
    const control = (action: string) => api("POST", `${base}/computer/control`, { action, controlLeaseId: "recovery-person-lease-1234" });
    const cloudChoice = async () => {
      const mounts = JSON.parse(readFileSync(dump, "utf8"));
      const agents = mounts.find((mount: { name: string }) => mount.name === "agents");
      const token = agents.env.find((entry: { name: string }) => entry.name === "OMB_COMMS_TOKEN").value;
      const response = await fetch(`${BASE}/api/internal/computer/select`, { headers: { authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      const choices = await response.json() as { options: Array<{ surface: string }> };
      return choices.options.find(option => option.surface === "cloud");
    };
    let threadId: string;
    const start = async () => {
      for (const file of [gateFile, dump]) rmSync(file, { force: true });
      threadId = (await api("POST", `${base}/tasks`, { title: "Shared input" })).body.task.threadId;
      await api("POST", `${base}/messages`, { threadId, text: "Use the shared desktop" });
      await until(async () => existsSync(dump), "shared desktop mount");
      const computer = JSON.parse(readFileSync(dump, "utf8")).find((mount: { name: string }) => mount.name === "computer");
      const value = (key: string) => computer.env.find((item: { name: string }) => item.name === key).value as string;
      const url = value("OMB_CONTROL_URL").replace("/computer-control", "/shared-vps/mcp");
      return async (name: string) => {
        const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${value("OMB_CONTROL_TOKEN")}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) });
        return await response.json() as { result?: unknown; error?: string };
      };
    };
    const stop = async () => {
      writeFileSync(gateFile, "open");
      await api("POST", `${base}/interrupt`, { threadId });
      await until(async () => !(await botById(bot.id))?.busy, "shared turn to finish");
    };
    try {
      const rpc = await start();
      expect((await rpc("click")).result).toHaveProperty("isError", true);
      expect((await rpc("get_desktop_state")).result).toHaveProperty("content");
      writeFileSync(marker, "1");
      expect((await rpc("click")).error).toContain("not be replayed");
      expect((await rpc("get_shared_desktop_status")).result).toMatchObject({ content: [{ text: expect.stringContaining("desktop action not confirmed") }] });
      await stop();
      rmSync(marker);
      const diagnose = await start();
      const blocked = await cloudChoice();
      expect(blocked).toMatchObject({
        available: false, ready: false, canStart: false, canCreate: false,
        reason: expect.stringContaining("desktop action not confirmed"),
        sharedDesktop: { controller: null, waiting: 0, needsRecovery: true, recovering: true },
      });
      expect(JSON.stringify(blocked)).not.toContain("production-vps");
      expect((await diagnose("get_shared_desktop_status")).result).toMatchObject({ content: [{ text: expect.stringContaining("Waiting: 0") }] });
      expect((await api("GET", `${base}/computer`)).body.sharedDesktop.activeBot).toBeNull();
      await stop();
      expect((await control("take")).status).toBe(409);
      expect((await api("GET", `${base}/computer`)).body.sharedDesktop.needsRecovery).toBe(true);
      const recovered = await api("POST", `${base}/computer/recover`, { confirmStop: true });
      expect(recovered.status, JSON.stringify(recovered.body)).toBe(200);
      expect((await control("take")).body).toMatchObject({ owned: true });
      expect((await control("release")).body.released).toBe(true);
      const next = await start();
      expect(await cloudChoice()).toMatchObject({ available: true, ready: true, sharedDesktop: { needsRecovery: false, recovering: false } });
      expect((await next("click")).result).toHaveProperty("isError", true);
      expect((await next("get_desktop_state")).result).toHaveProperty("content");
      expect((await next("click")).result).toEqual({ content: [] });
      const log = readFileSync(dockerLog, "utf8").slice(offset);
      expect(log.match(/cua-tool:click/g)).toHaveLength(2);
      expect(log).not.toContain(" rm -f ");
    } finally {
      rmSync(marker, { force: true });
      await stop();
    }
  }, 45_000);

  it("queues distinct shared bots, cancels a person waiting, and hands the desktop to the next bot", async () => {
    expect((await api("PATCH", "/api/config", { browserEngine: { engine: "dual" }, vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const alpha = (await api("POST", "/api/bots")).body.bot;
    const beta = (await api("POST", "/api/bots")).body.bot;
    for (const [bot, engine] of [[alpha, "vps"], [beta, "asker"]] as const) {
      expect((await api("PATCH", `/api/bots/${bot.id}`, { name: engine, browser: true, computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "shared", modelSelection: { instanceId: engine, model: "fake-model" } })).status).toBe(200);
    }
    for (const path of [gateFile, askerGate, `${acpDump}.mcp.json`, `${askerDump}.mcp.json`]) rmSync(path, { force: true });
    const first = (await api("POST", `/api/bots/${alpha.id}/tasks`, { title: "Shared first" })).body.task;
    const second = (await api("POST", `/api/bots/${beta.id}/tasks`, { title: "Shared second" })).body.task;
    const control = (dump: string) => {
      const mounts = JSON.parse(readFileSync(`${dump}.mcp.json`, "utf8"));
      expect(mounts.some((mount: { name: string }) => mount.name === "browser")).toBe(false);
      const computer = mounts.find((mount: any) => mount.name === "computer");
      const value = (name: string) => computer.env.find((entry: any) => entry.name === name)?.value ?? "";
      expect(value("OMB_VPS_RECONNECT")).toBe("1");
      return createControlClient({ url: value("OMB_CONTROL_URL"), token: value("OMB_CONTROL_TOKEN") });
    };
    try {
      await api("POST", `/api/bots/${alpha.id}/messages`, { threadId: first.threadId, text: "Use Qutebrowser to search Wikipedia on the shared desktop" });
      await until(async () => existsSync(`${acpDump}.mcp.json`), "the first shared bot mount");
      const firstControl = control(acpDump);
      expect(await firstControl.state(true)).toMatchObject({ held: false });
      const mounted = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
      const computer = mounted.find((mount: { name: string; env?: Array<{ name: string; value: string }> }) => mount.name === "computer");
      const gateUrl = computer.env.find((entry: { name: string }) => entry.name === "OMB_CONTROL_URL").value as string;
      const gateToken = computer.env.find((entry: { name: string }) => entry.name === "OMB_CONTROL_TOKEN").value as string;
      const gate = (query: string) => fetch(`${gateUrl}&${query}`, { headers: { authorization: `Bearer ${gateToken}` } }).then((response) => response.json());
      const rpc = async (name: string) => {
        const response = await fetch(gateUrl.replace("/computer-control", "/shared-vps/mcp"), { method: "POST", headers: { authorization: `Bearer ${gateToken}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) });
        expect(response.status).toBe(200); return (await response.json() as { result: unknown }).result;
      };
      expect(await rpc("click")).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("fresh get_desktop_state") }] });
      expect(await gate("phase=seen")).toMatchObject({ held: true, blockedReason: expect.stringContaining("not accepted") });
      expect(await rpc("click")).toHaveProperty("isError", true);
      expect(await rpc("get_desktop_state")).toHaveProperty("content");
      expect(await rpc("click")).toEqual({ content: [] });
      expect(await rpc("open_bot_browser")).toMatchObject({ content: [{ text: expect.stringContaining("firefox window_id 284") }] });
      const messages = (await api("GET", `/api/threads/${first.threadId}/messages?limit=100`)).body.messages;
      expect(messages.filter((message: { text?: string }) => message.text?.includes("Switching to Firefox"))).toHaveLength(1);
      expect(await gate("phase=end")).toMatchObject({ held: true, blockedReason: expect.stringContaining("not accepted") });
      await api("POST", `/api/bots/${beta.id}/messages`, { threadId: second.threadId, text: "Work, then use the shared desktop" });
      await until(async () => existsSync(`${askerDump}.mcp.json`), "the second shared bot mount");
      const secondControl = control(askerDump);
      expect(await secondControl.state(true)).toMatchObject({ held: true, blockedReason: CONTROL_BUSY });
      const queued = (await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop;
      expect(queued.activeBot.id).toBe(alpha.id);
      expect(queued.waitingQueue.map((entry: any) => entry.id)).toContain(beta.id);
      const controlPath = `/api/bots/${alpha.id}/computer/control`;
      const controlLeaseId = "immediate-person-lease-1234";
      const start = performance.now();
      const granted = await api("POST", controlPath, { action: "take", controlLeaseId });
      const elapsed = performance.now() - start;
      expect(granted.body).toMatchObject({ held: true, owned: true });
      expect(elapsed).toBeLessThan(1000);
      const scope = new URLSearchParams({ botId: alpha.id, threadId: first.threadId, controlLeaseId });
      const joined = await api("POST", `/api/bots/${alpha.id}/computer/join?${scope}`, {});
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      expect(joined.body.socketPath).toContain(`vps/${alpha.id}/websockify?`);
      const metadata = await api("GET", `/api/desktop-viewer/vps/${alpha.id}?${scope}`);
      expect(metadata.status).toBe(200);
      expect(metadata.body.password).toBe("test-viewer-secret");
      expect(metadata.body.shared).toBe(true);
      console.info(`Shared takeover with two active bot turns granted in ${elapsed.toFixed(1)} ms, viewer metadata ready in ${(performance.now() - start).toFixed(1)} ms`);
      expect((await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.controller).toBe("person");
      const cancel = new AbortController();
      const person = fetch(`${BASE}/api/bots/${alpha.id}/computer/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "take", controlLeaseId: "queued-person-lease-1234" }), signal: cancel.signal }).catch(() => null);
      await until(async () => (await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.waitingQueue.some((entry: any) => entry.id === "person"), "the person's queued control request");
      cancel.abort(); await person;
      await until(async () => !(await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.waitingQueue.some((entry: any) => entry.id === "person"), "cancelled person leaving the queue");
      expect((await api("POST", controlPath, { action: "release", controlLeaseId })).body.released).toBe(true);
      expect((await api("GET", `/api/bots/${alpha.id}/computer`)).body.sharedDesktop.activeBot.id).toBe(alpha.id);
      expect(await rpc("click")).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("fresh get_desktop_state") }] });
      await rpc("get_desktop_state");
      expect(await rpc("click")).toEqual({ content: [] });
      await api("POST", `/api/bots/${alpha.id}/interrupt`, { threadId: first.threadId });
      await until(async () => (await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.activeBot?.id === beta.id, "the next shared bot acquiring the desktop");
      const resumed = await secondControl.state(true);
      expect(resumed, JSON.stringify(resumed)).toMatchObject({ held: false });
      expect((await api("GET", `/api/bots/${beta.id}/computer`)).body.sharedDesktop.activeBot.id).toBe(beta.id);
      expect(await firstControl.state(true)).toMatchObject({ held: true });
    } finally {
      writeFileSync(gateFile, "open"); writeFileSync(askerGate, "open");
      await api("POST", `/api/bots/${alpha.id}/interrupt`, { threadId: first.threadId });
      await api("POST", `/api/bots/${beta.id}/interrupt`, { threadId: second.threadId });
      await until(async () => !(await botById(alpha.id))?.busy && !(await botById(beta.id))?.busy, "both shared desktop turns to stop");
      expect((await api("PATCH", "/api/config", { browserEngine: { engine: "agent-browser" } })).status).toBe(200);
    }
  }, 60_000);

  it.each([
    {
      settings: "customized resources and operator restart",
      computer: "cloud" as const,
      hostConfig: {
        Memory: 8 * 1024 * 1024 * 1024, MemorySwap: 16 * 1024 * 1024 * 1024,
        NanoCpus: 3_000_000_000, PidsLimit: 1024, ShmSize: 1024 * 1024 * 1024,
        OomKillDisable: true, RestartPolicy: { Name: "on-failure", MaximumRetryCount: 3 },
      },
    },
    {
      settings: "unlimited resources and legacy restart no",
      computer: null,
      hostConfig: {
        Memory: 0, MemorySwap: -1, NanoCpus: 0, PidsLimit: 0, ShmSize: 64 * 1024 * 1024,
        OomKillDisable: false, RestartPolicy: { Name: "no", MaximumRetryCount: 0 },
      },
    },
  ])("reuses the existing VPS with $settings through status and turn routing", async ({ computer, hostConfig }) => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots")).body.bot;
    const template = join(dirname(dockerLog), "container.json.tpl");
    const original = readFileSync(template, "utf8");
    const container = JSON.parse(original);
    Object.assign(container[0].HostConfig, hostConfig);
    const configured = JSON.stringify(container);
    writeFileSync(template, configured);
    writeFileSync(gateFile, "open");
    rmSync(`${acpDump}.mcp.json`, { force: true });
    const offset = readFileSync(dockerLog, "utf8").length;
    try {
      expect((await api("PATCH", `/api/bots/${bot.id}`, {
        computer, cloudBackend: "vps", modelSelection: { instanceId: "vps", model: "fake-model" },
      })).status).toBe(200);
      const status = await api("GET", `/api/bots/${bot.id}/computer`);
      expect(status.status).toBe(200);
      expect(status.body).toMatchObject({ backend: "vps", ready: true, security: "hardened", container: "running" });
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Use the existing VPS desktop" })).status).toBe(202);
      await until(async () => {
        const saved = await botById(bot.id);
        return !saved.busy && saved.messages.some((message: any) => message.text?.startsWith("echo: "));
      }, "the turn on the customized VPS");
      const mounted = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
      expect(mounted.find((tool: any) => tool.name === "computer")?.args).toContain(CONTAINER_ID);
      const calls = readFileSync(dockerLog, "utf8").slice(offset);
      expect(calls).not.toMatch(/ssh:\/\/production-vps (run|start|stop|rm|pull|build|update) /);
      expect(readFileSync(template, "utf8")).toBe(configured);
    } finally {
      await api("POST", `/api/bots/${bot.id}/interrupt`, {});
      writeFileSync(template, original);
    }
  }, 30_000);

  it("shares a canceled preview with retries and opens control without racing destructive actions", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud", cloudBackend: "vps", vpsDesktopMode: "per-bot" });
    const fixtureDir = dirname(dockerLog);
    const hold = join(fixtureDir, "hold-capture");
    const started = join(fixtureDir, "capture-started");
    const failed = join(fixtureDir, "fail-capture");
    const captures = () => readFileSync(dockerLog, "utf8").split("\n").filter(line => line.includes("--screenshot-out-file")).length;
    const path = `/api/bots/${bot.id}/computer`;
    let retries: Array<Promise<{ status: number; body: any }>> = [];
    try {
      writeFileSync(hold, "hold");
      rmSync(started, { force: true });
      const before = captures();
      const cancel = new AbortController();
      const first = fetch(`${BASE}${path}/screenshot`, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: cancel.signal,
      });
      await until(async () => existsSync(started), "the pending preview");
      cancel.abort();
      await expect(first).rejects.toThrow();
      retries = [api("POST", `${path}/screenshot`, {}), api("POST", `${path}/screenshot`, {})];

      for (const action of ["provision", "sleep", "remove"]) {
        const blocked = await api("POST", `${path}/${action}`, {});
        expect(blocked.status, action).toBe(409);
        expect(blocked.body.error).toMatch(/preview.*refreshing/);
      }
      expect((await api("DELETE", `/api/bots/${bot.id}`)).status).toBe(409);
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } })).status).toBe(409);

      expect((await api("POST", `${path}/control`, { action: "take" })).status).toBe(200);
      const joined = await api("POST", `${path}/join`, {});
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      expect(joined.body.joinUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/vnc\.html#/);
      expect(captures() - before).toBe(1);
      rmSync(hold, { force: true });
      for (const result of await Promise.all(retries)) {
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({ format: "png", png: expect.any(String) });
      }
      expect(captures() - before).toBe(1);

      writeFileSync(failed, "fail");
      const failure = await api("POST", `${path}/screenshot`, {});
      expect(failure.status).toBe(500);
      expect(failure.body.error).toMatch(/fixture capture failed/);
      rmSync(failed, { force: true });
      expect((await api("POST", `${path}/screenshot`, {})).status).toBe(200);
    } finally {
      rmSync(hold, { force: true });
      rmSync(failed, { force: true });
      await Promise.allSettled(retries);
      await api("POST", `${path}/viewer-close`, {});
      await api("POST", `${path}/control`, { action: "release" });
    }
  }, 30_000);

  it.each(["cloud", null] as const)("starts a %s turn after a slow preview without reporting preparation failure", async computer => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const bot = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${bot.id}`, {
      computer, cloudBackend: "vps", vpsDesktopMode: "per-bot", modelSelection: { instanceId: "vps", model: "fake-model" },
    });
    const fixtureDir = dirname(dockerLog);
    const hold = join(fixtureDir, "hold-capture");
    const started = join(fixtureDir, "capture-started");
    writeFileSync(gateFile, "open");
    rmSync(`${acpDump}.mcp.json`, { force: true });
    rmSync(started, { force: true });
    writeFileSync(hold, "hold");
    const preview = api("POST", `/api/bots/${bot.id}/computer/screenshot`, {});
    try {
      await until(async () => existsSync(started), "the slow preview");
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Check the VPS after its screen refresh" })).status).toBe(202);
      await until(async () => (await botById(bot.id))?.busy === true, "turn setup waiting on the preview");
      // Deliberately past the old 5 s acquisition deadline: a normal screen refresh must not end the turn.
      await new Promise(resolve => setTimeout(resolve, 6_000));
      const waiting = await botById(bot.id);
      expect(waiting.busy, JSON.stringify(waiting.messages)).toBe(true);
      expect(JSON.stringify(waiting.messages)).not.toContain("the VPS is being prepared");
      rmSync(hold, { force: true });
      expect((await preview).status).toBe(200);
      await until(async () => {
        const saved = await botById(bot.id);
        return !saved.busy && saved.messages.some((message: any) => message.text?.startsWith("echo: "));
      }, "the recovered VPS turn");
      const mounted = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
      expect(mounted.find((tool: any) => tool.name === "computer")?.args).toContain(CONTAINER_ID);
    } finally {
      rmSync(hold, { force: true });
      await preview;
      await api("POST", `/api/bots/${bot.id}/interrupt`, {});
    }
  }, 30_000);

  it.each(["stopped", "missing", "stopped-during-turn"])(
    "lets Auto discover a %s VPS and start or create it through its chat tool",
    async state => {
      await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } });
      const bot = (await api("POST", "/api/bots")).body.bot;
      const template = join(dirname(dockerLog), "container.json.tpl");
      const missing = join(dirname(dockerLog), "container-missing");
      const original = readFileSync(template, "utf8");
      try {
        if (state === "stopped") writeFileSync(template, original.replace('"Running":true', '"Running":false'));
        else if (state === "missing") writeFileSync(missing, "missing");
        writeFileSync(join(dirname(dockerLog), "container.name"), vpsContainerName(bot.id));
        rmSync(gateFile, { force: true }); rmSync(`${acpDump}.mcp.json`, { force: true });
        await api("PATCH", `/api/bots/${bot.id}`, { browser: false, cloudBackend: "vps", computer: null,
          modelSelection: { instanceId: "vps", model: "fake-model" } });
        expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Open Chrome on the available remote VM" })).status).toBe(202);
        await until(async () => existsSync(`${acpDump}.mcp.json`), "the discovery turn");
        const first = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
        if (state === "stopped-during-turn") {
          expect(first.find((tool: { name: string }) => tool.name === "computer")).toBeTruthy();
          writeFileSync(template, original.replace('"Running":true', '"Running":false'));
        } else expect(first.find((tool: { name: string }) => tool.name === "computer")).toBeUndefined();
        const agents = first.find((tool: { name: string }) => tool.name === "agents");
        const token = agents.env.find((entry: { name: string }) => entry.name === "OMB_COMMS_TOKEN").value;
        const availability = await (await fetch(`${BASE}/api/internal/computer/select`, { headers: { authorization: `Bearer ${token}` } })).json() as any;
        expect(availability.options.find((option: any) => option.surface === "cloud")).toMatchObject({ available: true, ready: false,
          canStart: state !== "missing", canCreate: state === "missing" });
        const selected = await fetch(`${BASE}/api/internal/computer/select`, { method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ surface: "auto" }) });
        expect(await selected.json()).toMatchObject({ status: "pending", surface: "cloud" });
        rmSync(`${acpDump}.mcp.json`, { force: true });
        const before = readFileSync(dockerLog, "utf8").length;
        writeFileSync(gateFile, "open");
        await until(async () => existsSync(`${acpDump}.mcp.json`) && !(await botById(bot.id))?.busy, "the switched VPS turn");
        const next = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
        expect(next.find((tool: { name: string }) => tool.name === "computer")?.args).toContain("production-vps");
        const commands = readFileSync(dockerLog, "utf8").slice(before);
        expect(commands).toContain(state === "missing" ? " run " : " start ");
        expect(commands).not.toMatch(/ssh:\/\/production-vps (?:pull|build) /);
        if (state !== "missing") expect(commands).not.toContain(" run ");
        const saved = await botById(bot.id);
        expect(saved.messages.filter((message: { role: string; kind: string }) => message.role === "user" && message.kind === "text")).toHaveLength(1);
      } finally {
        writeFileSync(gateFile, "open");
        await api("POST", `/api/bots/${bot.id}/interrupt`, {});
        rmSync(missing, { force: true });
        writeFileSync(template, original);
      }
    },
    45_000,
  );

  it(
    "mounts the VPS computer on the turn, tells the model, reuses without provisioning, and clears the claim",
    async () => {
      writeFileSync(dockerLog, "");
      rmSync(gateFile, { force: true });
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);

      const bot = (await api("POST", "/api/bots")).body.bot;
      writeFileSync(join(dirname(dockerLog), "container.name"), vpsContainerName(bot.id));
      await api("PATCH", `/api/bots/${bot.id}`, {
        name: "Remote hand",
        modelSelection: { instanceId: "vps", model: "fake-model" },
      });
      expect((await api("PATCH", `/api/bots/${bot.id}`, { cloudBackend: "vps", vpsDesktopMode: "per-bot" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud" })).status).toBe(200);

      const fixtureDir = dirname(dockerLog);
      writeFileSync(join(fixtureDir, "hold"), "hold");
      rmSync(join(fixtureDir, "started"), { force: true });
      const provisioning = api("POST", `/api/bots/${bot.id}/computer/provision`, {});
      await until(async () => {
        try {
          readFileSync(join(fixtureDir, "started"));
          return true;
        } catch {
          return false;
        }
      }, "the held VPS lifecycle call");
      const lifecycleRace = await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } });
      expect(lifecycleRace.status).toBe(409);
      expect(lifecycleRace.body.error).toMatch(/cloud computer actions|VPS computer actions/i);
      rmSync(join(fixtureDir, "hold"), { force: true });
      expect((await provisioning).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: null })).status).toBe(200);

      const sent = await api("POST", `/api/bots/${bot.id}/messages`, { text: "check the remote desktop" });
      expect(sent.status).toBe(202);
      await until(async () => (await botById(bot.id))?.busy === true, "the gated turn");

      const aliasChange = await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } });
      expect(aliasChange.status).toBe(409);
      expect(aliasChange.body.error).toMatch(/active VPS turn/);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { cloudBackend: "box" })).status).toBe(400);

      writeFileSync(gateFile, "open");
      let snapshot: any;
      await until(async () => {
        snapshot = await botById(bot.id);
        return (
          snapshot?.busy === false &&
          snapshot.messages.some((m: any) => m.kind === "text" && m.text?.startsWith("echo: "))
        );
      }, "the echoed turn");

      const echo = snapshot.messages.find((m: any) => m.kind === "text" && m.text?.startsWith("echo: ")).text;
      expect(echo).toContain("self-hosted remote Linux computer");
      expect(echo).toContain("This is the user's own VPS");
      expect(echo).toContain("configured directly on their host without any third-party cloud-sandbox API key");
      expect(echo).not.toMatch(/\bBoat\b/);
      expect(echo).toContain("wiped whenever its container is recreated");

      // SAFETY: the fake ACP CLI wrote this dump from session/new's mcpServers; fake-acp-cli.ts pins the shape.
      const mcpServers = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8")) as Array<{
        name: string;
        command: string;
        args?: string[];
      }>;
      const computer = mcpServers.find((s) => s.name === "computer");
      expect(computer, "no computer MCP server reached the agent").toBeTruthy();
      const bridgeArgs = computer?.args ?? [];
      expect(bridgeArgs.some((a) => a.includes("vps-container-mcp"))).toBe(true);
      expect(bridgeArgs.includes("production-vps")).toBe(true);
      expect(bridgeArgs.includes(CONTAINER_ID)).toBe(true);

      // The Local VM boot probe also hits the fake docker, without -H.
      const invocations = readFileSync(dockerLog, "utf8")
        .split("\n")
        .filter((line) => line.startsWith("-H ssh://"));
      expect(invocations.length).toBeGreaterThan(0);
      for (const line of invocations) {
        const command = line.split(" ")[2];
        expect(["image", "inspect", "exec", "version"], line).toContain(command);
      }

      const status = await api("GET", `/api/bots/${bot.id}/computer`);
      expect(status.status).toBe(200);
      expect(status.body).toMatchObject({ backend: "vps", ready: true, container: "running" });

      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud" })).status).toBe(200);
      const explicitThread = (await api("POST", `/api/bots/${bot.id}/tasks`, {})).body.task.threadId;
      rmSync(`${acpDump}.mcp.json`, { force: true });
      const cloudTurn = await api("POST", `/api/bots/${bot.id}/messages`, { threadId: explicitThread, text: "Open Chrome on the VPS and inspect the page" });
      expect(cloudTurn.status, JSON.stringify(cloudTurn.body)).toBe(202);
      await until(async () => existsSync(`${acpDump}.mcp.json`) && (await botById(bot.id))?.busy === false, "the explicit VPS turn");
      const explicitTools = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
      expect(explicitTools.find((tool: { name: string }) => tool.name === "computer")?.args).toContain("production-vps");
      const threadPreview = await api("GET", `/api/bots/${bot.id}/computer?threadId=${explicitThread}`);
      expect(threadPreview.body).toMatchObject({ surface: "cloud", backend: "vps", ready: true });

      const created = await api("POST", "/api/routines", {
        botId: bot.id, name: "VPS scheduled check", prompt: "Check the existing VPS.", enabled: false,
        schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.routine.runOn).toBe("maus");
      rmSync(`${acpDump}.mcp.json`, { force: true });
      const started = await api("POST", `/api/routines/${created.body.routine.id}/run`);
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      let completed: any;
      await until(async () => {
        completed = (await api("GET", "/api/routines")).body.runs.find((run: any) => run.id === started.body.run.id);
        return completed?.status === "completed";
      }, "the routine on the existing VPS");
      const routineTools = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8"));
      expect(routineTools.find((tool: { name: string }) => tool.name === "computer")?.args).toContain("production-vps");
      const routineMessages = (await api("GET", `/api/threads/${completed.threadId}/messages?limit=100`)).body.messages;
      expect(routineMessages.some((message: any) => message.text?.includes("This is the user's own VPS"))).toBe(true);

      const released = await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } });
      expect(released.status, JSON.stringify(released.body)).toBe(409);
      expect(released.body.error).toMatch(/remove.*VPS computers/i);

      writeFileSync(join(fixtureDir, "inventory-empty"), "empty");
      writeFileSync(join(fixtureDir, "hold"), "hold");
      rmSync(join(fixtureDir, "started"), { force: true });
      const changing = api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } });
      await until(async () => {
        try {
          readFileSync(join(fixtureDir, "started"));
          return true;
        } catch {
          return false;
        }
      }, "the held VPS alias validation");
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "do not cross hosts" })).status).toBe(409);
      expect((await api("POST", `/api/bots/${bot.id}/computer/provision`, {})).status).toBe(409);
      expect((await api("DELETE", `/api/bots/${bot.id}`)).status).toBe(409);
      rmSync(join(fixtureDir, "hold"), { force: true });
      expect((await changing).status).toBe(200);
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    },
    60_000,
  );

  it(
    "runs two turns of one bot on the VPS at once; the desktop is claimed by the first computer call and waited for by name",
    async () => {
      writeFileSync(dockerLog, "");
      rmSync(gateFile, { force: true });
      rmSync(`${acpDump}.mcp.json`, { force: true });
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
      const bot = (await api("POST", "/api/bots")).body.bot;
      writeFileSync(join(dirname(dockerLog), "container.name"), vpsContainerName(bot.id));
      await api("PATCH", `/api/bots/${bot.id}`, { name: "TCPR operator", modelSelection: { instanceId: "vps", model: "fake-model" } });
      expect((await api("PATCH", `/api/bots/${bot.id}`, { cloudBackend: "vps" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { computer: "cloud" })).status).toBe(200);
      const mountedComputer = () => {
        const servers = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8")) as Array<{ name: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
        const computer = servers.find((server) => server.name === "computer");
        expect(computer, "no computer MCP server reached the agent").toBeTruthy();
        const env = (name: string) => computer!.env?.find((entry) => entry.name === name)?.value ?? "";
        return { args: computer!.args ?? [], url: env("OMB_CONTROL_URL"), token: env("OMB_CONTROL_TOKEN") };
      };
      // A computer call's check, exactly as the mounted bridge makes it: the real control client, with its own timeout.
      const gate = (mount: { url: string; token: string }) => createControlClient({ url: mount.url, token: mount.token }).state(true);
      const activities = async (threadId: string) =>
        ((await api("GET", `/api/threads/${threadId}/messages`)).body.messages as any[])
          .filter((m) => m.kind === "activity").map((m) => String(m.tool?.name ?? ""));
      const taskBusy = async (threadId: string) => Boolean((await botById(bot.id))?.tasks?.find((t: any) => t.threadId === threadId)?.busy);

      const refill = (await api("POST", `/api/bots/${bot.id}/tasks`, { title: "TCPR 3 hour capacity refill" })).body.task;
      const check = (await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Queue check" })).body.task;
      try {
        expect((await api("POST", `/api/bots/${bot.id}/messages`, { threadId: refill.threadId, text: "Refill capacity on the VPS" })).status).toBe(202);
        await until(async () => existsSync(`${acpDump}.mcp.json`) && await taskBusy(refill.threadId), "the long VPS turn");
        const refillMount = mountedComputer();
        expect(refillMount.args).toContain("production-vps");
        rmSync(`${acpDump}.mcp.json`, { force: true });

        expect((await api("POST", `/api/bots/${bot.id}/messages`, { threadId: check.threadId, text: "Check the queue on the VPS" })).status).toBe(202);
        await until(async () => existsSync(`${acpDump}.mcp.json`) && await taskBusy(check.threadId), "the second VPS turn, while the first still runs");
        const checkMount = mountedComputer();
        expect(checkMount.args).toContain("production-vps");
        expect(checkMount.token).not.toBe(refillMount.token);
        expect(await taskBusy(refill.threadId)).toBe(true);
        expect((await activities(check.threadId)).join("|")).not.toContain("Waiting for its turn");
        expect((await activities(refill.threadId)).join("|")).not.toContain("Waiting for its turn");
        expect((await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } })).status).toBe(409);

        expect(await gate(checkMount)).toEqual({ held: false, helpOpen: false });
        const started = Date.now();
        const contended = await gate(refillMount);
        expect(contended).toEqual({ held: true, helpOpen: false, blockedReason: CONTROL_BUSY });
        expect(controlRefusal(contended)).not.toBe(CONTROL_REFUSAL_PLAIN);
        expect(Date.now() - started).toBeGreaterThanOrEqual(CALL_WAIT_MS - 200);
        // The chip may add a queue position and an estimate; the holder it names is what is under test.
        const waitChip = /^Waiting for its turn on this computer(?: — \d+(?:st|nd|rd|th) in queue)? — TCPR operator is running Queue check\. Starts automatically when that finishes(?:; recent waits here have taken [^.]+)?\.$/;
        await until(async () => (await activities(refill.threadId)).some((name) => waitChip.test(name)), "the wait chip naming the holder");

        writeFileSync(gateFile, "open");
        await until(async () => (await botById(bot.id))?.busy === false, "both turns settling");
        const settled = await activities(refill.threadId);
        expect(settled.some((name) =>
          name.startsWith("Computer free — continuing after ") || name.startsWith("Stopped waiting for the computer after "))).toBe(true);
        expect(settled.join("|")).not.toMatch(/still busy|error/i);
        expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
      } finally {
        writeFileSync(gateFile, "open");
        await api("POST", `/api/bots/${bot.id}/interrupt`, { threadId: refill.threadId });
        await api("POST", `/api/bots/${bot.id}/interrupt`, { threadId: check.threadId });
      }
    },
    60_000,
  );

  it("runs a teammate turn whose Auto VPS is unavailable, telling the model why instead of failing it", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const asker = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${asker.id}`, { name: "Asker", browser: false, modelSelection: { instanceId: "asker", model: "fake-model" } });
    const teammate = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${teammate.id}`, { name: "VPS teammate", browser: false, cloudBackend: "vps", computer: null,
      modelSelection: { instanceId: "vps", model: "fake-model" } });
    writeFileSync(join(dirname(dockerLog), "container.name"), vpsContainerName(teammate.id));
    const template = join(dirname(dockerLog), "container.json.tpl");
    const original = readFileSync(template, "utf8");
    writeFileSync(template, original.replace('"Running":true', '"Running":false'));
    writeFileSync(gateFile, "open");
    rmSync(askerGate, { force: true });
    rmSync(`${askerDump}.mcp.json`, { force: true });
    try {
      expect((await api("POST", `/api/bots/${asker.id}/messages`, { text: "Ask your teammate for the queue summary" })).status).toBe(202);
      await until(async () => existsSync(`${askerDump}.mcp.json`), "the asker's turn");
      const agents = (JSON.parse(readFileSync(`${askerDump}.mcp.json`, "utf8")) as Array<{ name: string; env?: Array<{ name: string; value: string }> }>)
        .find((server) => server.name === "agents");
      const token = agents?.env?.find((entry) => entry.name === "OMB_COMMS_TOKEN")?.value ?? "";
      const sent = await fetch(`${BASE}/api/internal/coordinate-bots`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ botIds: [teammate.id], message: "Summarise the queue numbers from this morning." }),
      });
      const queued = await sent.json() as { receipts?: Array<{ threadId?: string }> };
      expect(sent.status, JSON.stringify(queued)).toBe(200);
      const workThread = queued.receipts?.[0]?.threadId ?? "";
      const replies = async () => ((await api("GET", `/api/threads/${workThread}/messages?limit=100`)).body.messages as any[]) ?? [];
      await until(async () => (await replies()).some((message) =>
        message.text?.startsWith("echo: ") || String(message.tool?.name ?? "").startsWith("error:")), "the teammate's turn");
      const thread = await replies();
      expect(thread.filter((message) => String(message.tool?.name ?? "").startsWith("error:"))).toEqual([]);
      const echo = thread.find((message) => message.text?.startsWith("echo: ")).text as string;
      expect(echo).toContain("This bot's VPS computer is unavailable this turn (The OpenBot VPS container is stopped)");
      expect(echo).toContain("Open Computer and enable Start VPS automatically");
    } finally {
      writeFileSync(template, original);
      writeFileSync(askerGate, "open");
      await api("POST", `/api/bots/${asker.id}/interrupt`, {});
    }
  }, 45_000);

  it(
    "keeps each bot on its own SSH alias: per-bot routing, a merged inventory, and the move guards",
    async () => {
      writeFileSync(dockerLog, "");
      rmSync(join(dirname(dockerLog), "inventory-empty"), { force: true });
      writeFileSync(gateFile, "open");
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
      const alpha = (await api("POST", "/api/bots")).body.bot;
      const beta = (await api("POST", "/api/bots")).body.bot;
      const free = (await api("POST", "/api/bots")).body.bot;
      const alphaName = vpsContainerName(alpha.id);
      const betaName = vpsContainerName(beta.id);
      writeFileSync(join(dirname(dockerLog), "container.name.alpha-vps"), alphaName);
      writeFileSync(join(dirname(dockerLog), "container.name.production-vps"), betaName);

      expect((await api("PATCH", `/api/bots/${alpha.id}`, { cloudBackend: "vps", vpsDesktopMode: "per-bot" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsAlias: "alpha-vps" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { computer: "cloud" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${beta.id}`, { cloudBackend: "vps", vpsDesktopMode: "per-bot" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${beta.id}`, { computer: "cloud" })).status).toBe(200);
      expect((await botById(alpha.id)).vpsAlias).toBe("alpha-vps");
      expect((await botById(beta.id)).vpsAlias).toBeUndefined();

      // Each bot's status inspects the server it was pointed at.
      const alphaStatus = await api("GET", `/api/bots/${alpha.id}/computer`);
      expect(alphaStatus.status, JSON.stringify(alphaStatus.body)).toBe(200);
      expect(alphaStatus.body).toMatchObject({ backend: "vps", ready: true });
      const betaStatus = await api("GET", `/api/bots/${beta.id}/computer`);
      expect(betaStatus.status, JSON.stringify(betaStatus.body)).toBe(200);
      expect(betaStatus.body).toMatchObject({ backend: "vps", ready: true });
      const log = readFileSync(dockerLog, "utf8");
      expect(log).toMatch(/-H ssh:\/\/alpha-vps (?:container )?inspect /);
      expect(log).toMatch(/-H ssh:\/\/production-vps (?:container )?inspect /);

      // The preview and the panel's own actions go to the bot's server and never touch the default.
      const hosts = () => [...readFileSync(dockerLog, "utf8").matchAll(/-H ssh:\/\/([\w.-]+)/g)].map((match) => match[1]);
      writeFileSync(dockerLog, "");
      expect((await api("POST", `/api/bots/${alpha.id}/computer/screenshot`, {})).status).toBe(200);
      expect((await api("POST", `/api/bots/${alpha.id}/computer/provision`, {})).status).toBe(200);
      expect(hosts().length).toBeGreaterThan(0);
      expect(new Set(hosts())).toEqual(new Set(["alpha-vps"]));

      // The Settings inventory spans both servers and tags every computer with its alias.
      const inventory = await api("GET", "/api/computers/vps");
      expect(inventory.status, JSON.stringify(inventory.body)).toBe(200);
      expect(inventory.body.vpsAliases).toEqual(["production-vps", "alpha-vps"]);
      const alphaRow = (inventory.body.instances as any[]).find((row) => row.ownerBotId === alpha.id);
      const betaRow = (inventory.body.instances as any[]).find((row) => row.ownerBotId === beta.id);
      expect(alphaRow).toMatchObject({ vpsAlias: "alpha-vps", name: alphaName, state: "running" });
      expect(betaRow).toMatchObject({ vpsAlias: "production-vps", name: betaName, state: "running" });

      // The default server stays attached while a computer still lives on it.
      expect((await api("PUT", "/api/config", { vps: { sshAlias: "other-vps" } })).status).toBe(409);

      // A live computer blocks its owner's move, even to clear the override.
      const blocked = await api("PATCH", `/api/bots/${alpha.id}`, { vpsAlias: "gamma-vps" });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/remove this bot's VPS computer/i);
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsAlias: null })).status).toBe(409);
      expect((await botById(alpha.id)).vpsAlias).toBe("alpha-vps");

      // A bot with no computer of its own chooses a server freely, then falls back to the default.
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsDesktopMode: "shared" })).status).toBe(200);
      writeFileSync(dockerLog, "");
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsAlias: "gamma-vps" })).status).toBe(409);
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsAlias: null })).status).toBe(409);
      expect(new Set(hosts())).toEqual(new Set(["alpha-vps"]));
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { vpsDesktopMode: "per-bot" })).status).toBe(200);

      expect((await api("PATCH", `/api/bots/${free.id}`, { vpsAlias: "gamma-vps" })).status).toBe(200);
      expect((await botById(free.id)).vpsAlias).toBe("gamma-vps");
      expect((await api("PATCH", `/api/bots/${free.id}`, { vpsAlias: null })).status).toBe(200);
      expect((await botById(free.id)).vpsAlias).toBeUndefined();
      expect((await api("PATCH", `/api/bots/${free.id}`, { vpsAlias: "bad alias!" })).status).toBe(400);

      // A real turn mounts the computer bridge against the bot's own server.
      expect((await api("PATCH", `/api/bots/${alpha.id}`, { browser: false, modelSelection: { instanceId: "vps", model: "fake-model" } })).status).toBe(200);
      rmSync(`${acpDump}.mcp.json`, { force: true });
      try {
        expect((await api("POST", `/api/bots/${alpha.id}/messages`, { text: "Check the desk on my own server" })).status).toBe(202);
        await until(async () => existsSync(`${acpDump}.mcp.json`), "the alpha turn's computer mount");
        const servers = JSON.parse(readFileSync(`${acpDump}.mcp.json`, "utf8")) as Array<{ name: string; args?: string[] }>;
        const computer = servers.find((server) => server.name === "computer");
        expect(computer, "no computer MCP server reached the agent").toBeTruthy();
        expect(computer!.args).toContain("alpha-vps");
        expect(computer!.args).not.toContain("production-vps");
      } finally {
        await api("POST", `/api/bots/${alpha.id}/interrupt`, {});
      }

      // Deleting the bot checks and removes its computer on its own server only.
      await until(async () => (await botById(alpha.id))?.busy === false, "the alpha turn to settle");
      writeFileSync(dockerLog, "");
      const deleted = await api("DELETE", `/api/bots/${alpha.id}`);
      expect(deleted.status, JSON.stringify(deleted.body)).toBeLessThan(300);
      const deletion = readFileSync(dockerLog, "utf8");
      expect(deletion).toMatch(/-H ssh:\/\/alpha-vps rm -f /);
      expect(deletion).not.toContain("ssh://production-vps");
    },
    60_000,
  );

  it("never keeps a bot on a server that is gone: it moves off, switches computer and is deleted", async () => {
    expect((await api("PUT", "/api/config", { vps: { sshAlias: "production-vps" } })).status).toBe(200);
    const leaving = (await api("POST", "/api/bots")).body.bot;
    const switching = (await api("POST", "/api/bots")).body.bot;
    for (const bot of [leaving, switching]) {
      expect((await api("PATCH", `/api/bots/${bot.id}`, { cloudBackend: "vps", vpsDesktopMode: "per-bot" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}`, { vpsAlias: "gone-vps" })).status).toBe(200);
    }
    // The provider cancelled the server, or the alias left ~/.ssh/config: nothing answers for gone-vps any more.
    const gone = join(dirname(dockerLog), "unreachable.gone-vps");
    writeFileSync(gone, "");
    try {
      const moved = await api("PATCH", `/api/bots/${leaving.id}`, { vpsAlias: null });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body.bot.vpsAlias).toBeUndefined();
      expect(moved.body.notice).toContain("gone-vps could not be reached");
      expect(moved.body.notice).toContain(`docker -H ssh://gone-vps rm -f ${vpsContainerName(leaving.id)}`);

      expect((await api("PATCH", `/api/bots/${switching.id}`, { cloudBackend: "box" })).status).toBe(400);
      const deleted = await api("DELETE", `/api/bots/${switching.id}`);
      expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
      expect(deleted.body.notice).toContain("gone-vps could not be reached");
      expect(deleted.body.notice).toContain(vpsContainerName(switching.id));
      expect(await botById(switching.id)).toBeUndefined();
    } finally {
      rmSync(gone, { force: true });
      await api("DELETE", `/api/bots/${leaving.id}`);
    }
  }, 30_000);
});
