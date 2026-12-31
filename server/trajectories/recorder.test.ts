import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RuntimeEvent } from "../contracts.ts";
import { callTool } from "../drivers/agents-call.ts";
import { createTrajectoryToolRoute } from "../routes/trajectories.ts";
import { EventBus } from "../harness/bus.ts";
import { createComputerJournalRoutes } from "../routes/computer-journal.ts";
import type { RouteContext } from "../routes/table.ts";
import { COMPUTER_JOURNAL_PATH, createJournalTap } from "../saved-steps/journal-tap.ts";
import { bindTrajectorySink, browserObservation, captureBrowser } from "./capture.ts";
import { TrajectoryRecorder } from "./recorder.ts";
import { TrajectoryStorage, emptyStats } from "./storage.ts";

const day = "2026-12-30";
const identity = { threadId: "chat", turnId: "turn" };
const event = { provider: "codex", providerInstanceId: "primary", ...identity, eventId: "id", createdAt: day + "T23:59:55.000Z" } as const;
const png = Buffer.from("89504e470d0a1a0a01020304050607", "hex");
const digest = createHash("sha256").update(png).digest("hex");
const image = { type: "image", mimeType: "image/png", data: png.toString("base64") };
let dir: string, root: string, enabled: boolean, recorder: TrajectoryRecorder;
const file = () => join(root, day, "chat.jsonl");
const records = () => readFileSync(file(), "utf8").trim().split("\n").map(line => JSON.parse(line));
const start = () => recorder.observe({ ...event, type: "turn.started" });
const finish = () => recorder.observe({ ...event, type: "turn.completed", ok: true });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trajectory-"));
  root = join(dir, "trajectories");
  enabled = true;
  recorder = new TrajectoryRecorder({ dataDir: dir, enabled: () => enabled });
  bindTrajectorySink(recorder);
});
afterEach(async () => {
  bindTrajectorySink(undefined);
  await recorder.storage.flush();
  rmSync(dir, { recursive: true, force: true });
});

it("does no recording when off or when enabled partway through a turn", async () => {
  enabled = false;
  recorder.prepare("chat", "bot", "Private goal");
  start();
  recorder.capture({ ...identity, tool: "screenshot", frame: png, surface: "cua" });
  enabled = true;
  finish();
  expect(await recorder.storage.status()).toEqual(emptyStats());
  expect(existsSync(root)).toBe(false);
});

it("correlates real bus events, a non-host CUA journal, native escalation, CDP and MCP with permissions", async () => {
  const bus = new EventBus(async () => {});
  bus.subscribe(e => recorder.observe(e));
  const emit = (body: Record<string, unknown>) => bus.publish({ ...event, ...body } as RuntimeEvent);
  recorder.prepare("chat", "bot", "Check password=hunter2");
  emit({ type: "turn.started" });
  for (const delta of ["Read ", "desktop"]) emit({ type: "content.delta", streamKind: "reasoning_text", delta });
  emit({ type: "item.started", itemType: "tool", title: "get_desktop_state", itemId: "a", input: "clipped" });
  emit({ type: "request.opened", requestType: "permission", tool: "get_desktop_state", requestId: "req", itemId: "a" });
  emit({ type: "request.resolved", behavior: "allow", requestId: "req", source: "user" });
  const record = vi.fn();
  const tap = createJournalTap({ trajectory: true, post: async body => {
    const route = createComputerJournalRoutes({ capability: { kind: "computer", botId: "bot", generation: "one", threadId: "chat", localVmTarget: {} },
      enabled: () => true, readBody: async () => body, record });
    const json = vi.fn();
    await route({ path: COMPUTER_JOURNAL_PATH, method: "POST", json } as unknown as RouteContext);
    expect(json).toHaveBeenCalledWith(undefined, 200, { ok: true });
  } });
  tap.request(JSON.stringify({ id: 1, method: "tools/call", params: { name: "get_desktop_state", arguments: { display: 2 } } }));
  const element = { element_index: 12, role: "button", label: "Open", bounding_box: [0, 0, 14, 18] };
  await tap.response(JSON.stringify({ id: 1, result: { content: [image], structuredContent: { response: { data: { window_title: "Files", elements: [element] } } } } }));
  expect(record).not.toHaveBeenCalled();
  emit({ type: "item.completed", itemType: "tool", itemId: "a", ok: true, output: "preview" });
  const ctx = { threadId: "chat", turnId: () => "turn" };
  const params = { name: "agent_browser_click", arguments: { ref: "e12" } };
  await expect(captureBrowser(ctx, "obscura", "tools/call", params, async () => {
    throw Object.assign(new Error("Switch browsers"), { name: "NativeBrowserEscalationError" });
  })).rejects.toThrow("Switch browsers");
  await captureBrowser(ctx, "qutebrowser", "tools/call", params, async () => {
    Object.assign(browserObservation()!, { title: "Example", url: "https://example.org/", frame: png });
    return { content: [{ type: "text", text: "ref=e12" }] };
  });
  recorder.capture({ ...identity, surface: "mcp", tool: "lookup", arguments: { api_key: "unmasked" },
    output: { authorization: "Bearer abcde", nested: [{ name: "password", value: "hidden" }] }, durationMs: 90 });
  emit({ type: "request.opened", requestType: "permission", requestId: "r", tool: "bash", commandLine: "echo hello" });
  emit({ type: "request.resolved", requestId: "r", behavior: "deny", source: "user" });
  for (const delta of ["All ", "done"]) emit({ type: "content.delta", streamKind: "assistant_text", delta });
  emit({ type: "turn.completed", ok: true, stopReason: "end_turn", usage: { input: 7, output: 3, reasoning: 1 } });
  await bus.flush();
  const stats = await recorder.storage.status();
  const frame = join(root, "frames", digest.slice(0, 2), digest + ".png");
  expect(readFileSync(frame)).toEqual(png);
  expect(stats).toEqual({ turns: 1, steps: 5, jsonlBytes: statSync(file()).size, frameBytes: png.length, frameCount: 1,
    totalBytes: statSync(file()).size + png.length });
  if (process.platform !== "win32") {
    for (const path of [root, join(root, day), join(root, "frames", digest.slice(0, 2))]) expect(statSync(path).mode & 0o777).toBe(0o700);
    for (const path of [file(), frame, join(root, "stats.json")]) expect(statSync(path).mode & 0o777).toBe(0o600);
  }
  const [turn] = records();
  expect(turn).toMatchObject({ schema: "openbot.trajectory.v1", bot_id: "bot", provider: "codex", engine_id: "primary",
    ok: true, stop_reason: "end_turn", final_reply: "All done", usage: { input: 7, output: 3, reasoning: 1 },
    steps: [
      { index: 0, thinking: "Read desktop", surface: "cua", approval: "user_allow", arguments: { display: 2 },
        observation_after: { window_title: "Files", snapshot: { elements: [element] }, frame_sha256: digest, frame_mime: "image/png" } },
      { surface: "obscura", escalated: true, ok: false, error: "Switch browsers" },
      { surface: "qutebrowser", arguments: { ref: "e12" }, observation_after: { snapshot: "ref=e12", frame_sha256: digest } },
      { surface: "mcp", approval: "auto", latency_ms: 90 },
      { surface: "shell", approval: "user_deny", ok: false },
    ] });
  const line = readFileSync(file(), "utf8");
  for (const value of [image.data, "hunter2", "unmasked", "Bearer abcde", "hidden"]) expect(line).not.toContain(value);
  expect(JSON.parse(readFileSync(join(root, "stats.json"), "utf8"))).toEqual(stats);
  rmSync(join(root, "stats.json"));
  expect(await recorder.storage.status()).toEqual(stats);
  expect(existsSync(join(root, "stats.json"))).toBe(true);
  expect(await new TrajectoryStorage(dir).status()).toEqual(stats);
  writeFileSync(join(root, "stats.json"), "null");
  expect(await new TrajectoryStorage(dir).status()).toEqual(stats);
});

it("spills long turns without pruning steps or earlier episodes and finalizes concurrent turns separately", async () => {
  start();
  recorder.observe({ ...event, type: "turn.started", turnId: "other" });
  for (let i = 0; i < 180; i++) recorder.capture({ ...identity, surface: "mcp", tool: "read", arguments: { i }, output: "✓" });
  recorder.capture({ ...identity, turnId: "other", surface: "shell", tool: "bash", output: "other output" });
  finish();
  recorder.observe({ ...event, type: "session.exited", turnId: undefined });
  for (let i = 0; i < 20; i++) { start(); finish(); }
  const stats = await recorder.storage.status();
  expect(stats).toMatchObject({ turns: 22, steps: 181, totalBytes: statSync(file()).size });
  expect(readdirSync(root).some(f => f.endsWith(".part"))).toBe(false);
  expect(records()[0].steps.map((s: any) => s.arguments.i)).toEqual(Array.from({ length: 180 }, (_, i) => i));
  expect(records()[1]).toMatchObject({ ok: false, turn_id: "other", steps: [{ observation_after: { snapshot: "other output" } }] });
});

it("correlates the agents bridge with native IDs and keeps full command output outside bus previews", async () => {
  start();
  const command = "echo hello", output = "x".repeat(9000) + "end of output";
  recorder.observe({ ...event, type: "item.started", itemType: "tool", itemId: "vm", title: "mcp__agents__vm_exec" });
  const result = await callTool("vm_exec", { command }, { botId: "bot", threadId: "chat", depth: 0, externalRuntime: false,
    sharedComputers: false, trajectory: true, client: {
      api: async () => ({}),
      apiResponse: async (path, options) => {
        if (path === "/api/internal/vm-exec") return { ok: true, status: 200, body: { stdout: output } };
        const route = createTrajectoryToolRoute(recorder, "chat", async () => JSON.parse(options!.body!));
        await route({ method: "POST", path, json: vi.fn() } as unknown as RouteContext);
        return { ok: true, status: 200, body: {} };
      },
    } });
  recorder.output("chat", "turn", "vm", "clipped");
  recorder.observe({ ...event, type: "item.completed", itemType: "tool", itemId: "vm", output: "preview", ok: true });
  recorder.observe({ ...event, type: "item.started", itemType: "tool", itemId: "native", title: command, summary: command });
  recorder.native("chat", "turn", "native", { command, cwd: "/work" });
  recorder.chunk("chat", "turn", "native", "Hello");
  recorder.chunk("chat", "turn", "native", " world");
  recorder.observe({ ...event, type: "item.completed", itemType: "tool", itemId: "native", ok: true });
  finish();
  await recorder.storage.flush();
  expect(result.text).toContain("end of output");
  expect(records()[0].steps).toMatchObject([
    { tool: "vm_exec", surface: "shell", arguments: { command }, observation_after: { snapshot: result.text } },
    { tool: "shell", surface: "shell", arguments: { command, cwd: "/work" }, observation_after: { snapshot: "Hello world" } },
  ]);
});

it("masks sensitive inputs, credential-shaped text and private images before staging or committing", async () => {
  start();
  recorder.capture({ ...identity, surface: "cua", tool: "type_text", arguments: { text: "masked-typing" } });
  recorder.capture({ ...identity, surface: "qutebrowser", tool: "fill_login", sensitive: true, frame: png, arguments: { input: "masked-login" } });
  recorder.capture({ ...identity, surface: "mcp", tool: "vault_read", arguments: { value: "masked-vault" }, output: "masked-response" });
  recorder.capture({ ...identity, surface: "shell", tool: "shell", arguments: { command: "cli --password masked-password" },
    output: "Authorization: Bearer masked-bearer" });
  recorder.capture({ ...identity, surface: "obscura", tool: "agent_browser_open", url: "https://user:masked-url@example.org/" });
  for (let i = 0; i < 68; i++) recorder.capture({ ...identity, surface: "mcp", tool: "ping" });
  await recorder.storage.flush();
  const part = readdirSync(root).find(f => f.endsWith(".part"))!;
  expect(readFileSync(join(root, part), "utf8")).not.toContain("masked-");
  finish();
  expect(await recorder.storage.status()).toMatchObject({ turns: 1, steps: 73, frameCount: 0 });
  expect(readFileSync(file(), "utf8")).not.toContain("masked-");
});

it("keeps a denied request separate from an anonymous retry and its tool result", async () => {
  start();
  recorder.observe({ ...event, type: "request.opened", requestType: "permission", tool: "bash", summary: "run", requestId: "deny" });
  recorder.observe({ ...event, type: "request.resolved", requestId: "deny", source: "user", behavior: "deny" });
  recorder.observe({ ...event, type: "content.delta", streamKind: "reasoning_text", delta: "Retry safely" });
  recorder.observe({ ...event, type: "item.started", itemType: "tool", title: "bash" });
  recorder.capture({ ...identity, surface: "shell", tool: "bash", arguments: { command: "echo hello" }, output: "hello" });
  recorder.observe({ ...event, type: "item.completed", itemType: "tool", ok: true, output: "preview" });
  finish();
  expect(await recorder.storage.status()).toMatchObject({ steps: 2 });
  expect(records()[0].steps).toMatchObject([
    { approval: "user_deny", ok: false, error: "Permission denied" },
    { approval: "auto", ok: true, thinking: "Retry safely", observation_after: { snapshot: "hello" } },
  ]);
});

it("does not record credentials echoed in private tool errors, environment variables or URLs", async () => {
  recorder.prepare("chat", "bot", "Fetch https://site.test/?access_token=hidden-query&format=json");
  start();
  recorder.capture({ ...identity, surface: "shell", tool: "bash", arguments: { command: "MY_DB_PASSWORD=hidden-env run" } });
  recorder.capture({ ...identity, surface: "cua", tool: "type_text", arguments: { text: "hidden-entry", selector: "#password" },
    frame: png, ok: false, error: "Could not type hidden-entry", title: "hidden-title" });
  recorder.capture({ ...identity, surface: "mcp", tool: "vault_read", ok: false, error: "hidden-vault" });
  finish();
  expect(await recorder.storage.status()).toMatchObject({ steps: 3, frameCount: 0 });
  expect(readFileSync(file(), "utf8")).not.toContain("hidden-");
  expect(records()[0].goal).toContain("&format=json");
});

it("recovers from an interrupted append without losing complete episodes or joining two records", async () => {
  start();
  finish();
  await recorder.storage.flush();
  const intact = readFileSync(file(), "utf8");
  const fragment = '{"schema":"openbot.trajectory.v1","steps":[' + " ".repeat(70000);
  appendFileSync(file(), fragment);
  recorder = new TrajectoryRecorder({ dataDir: dir, enabled: () => true });
  start();
  finish();
  expect(await recorder.storage.status()).toMatchObject({ turns: 2, jsonlBytes: Buffer.byteLength(intact) * 2 });
  expect(records()).toHaveLength(2);
  const backup = readdirSync(root).find(name => name.endsWith(".partial"))!;
  expect(readFileSync(join(root, backup), "utf8")).toBe(fragment);
  appendFileSync(file(), intact.trimEnd());
  start();
  finish();
  expect(await recorder.storage.status()).toMatchObject({ turns: 4, jsonlBytes: Buffer.byteLength(intact) * 4 });
  expect(records()).toHaveLength(4);
});

it("rebuilds a stale counter after interruption between episode and stats commits", async () => {
  start();
  finish();
  await recorder.storage.flush();
  writeFileSync(join(root, "stats.pending"), "");
  appendFileSync(file(), readFileSync(file()));
  expect(await new TrajectoryStorage(dir).status()).toMatchObject({ turns: 2, jsonlBytes: statSync(file()).size });
  expect(existsSync(join(root, "stats.pending"))).toBe(false);
  expect(JSON.parse(readFileSync(join(root, "stats.json"), "utf8")).turns).toBe(2);
});

it("recovers an interrupted final line before the first export after a restart", async () => {
  start();
  finish();
  await recorder.storage.flush();
  const intact = readFileSync(file(), "utf8");
  writeFileSync(join(root, "stats.pending"), "");
  appendFileSync(file(), '{"steps":[');
  const snapshot = await new TrajectoryStorage(dir).snapshot();
  try {
    expect(snapshot.stats).toMatchObject({ turns: 1, jsonlBytes: Buffer.byteLength(intact) });
    expect(readFileSync(file(), "utf8")).toBe(intact);
    const backup = readdirSync(root).find(name => name.endsWith(".partial"))!;
    expect(readFileSync(join(root, backup), "utf8")).toBe('{"steps":[');
  } finally { snapshot.close(); }
});

it("keeps a complete final record missing only its newline on restart", async () => {
  start();
  finish();
  await recorder.storage.flush();
  const intact = readFileSync(file(), "utf8");
  writeFileSync(file(), intact.trimEnd());
  writeFileSync(join(root, "stats.pending"), "");
  expect(await new TrajectoryStorage(dir).status()).toMatchObject({ turns: 1, jsonlBytes: Buffer.byteLength(intact) });
  expect(readFileSync(file(), "utf8")).toBe(intact);
  expect(readdirSync(root).some(name => name.endsWith(".partial"))).toBe(false);
});

it("rolls back a partial append if the staged stream fails after writing the header", async () => {
  start();
  finish();
  const storage = recorder.storage;
  storage.stage("spill", "[]");
  await storage.flush();
  const intact = readFileSync(file());
  const probe = await open(file(), "r");
  await probe.close();
  const stream = vi.spyOn(Object.getPrototypeOf(probe), "createReadStream").mockImplementationOnce(() => {
    throw new Error("Staged read failed");
  });
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    storage.append(day, "chat", '{"steps":', { id: "spill", bytes: 2 }, "}\n", 0);
    await expect(storage.status()).rejects.toThrow("could not be saved");
    expect(stream).toHaveBeenCalledOnce();
    expect(readFileSync(file())).toEqual(intact);
  } finally {
    stream.mockRestore();
    report.mockRestore();
  }
  expect(await storage.status()).toMatchObject({ turns: 1, jsonlBytes: intact.length });
});

it("rejects a truncated spill without counting missing steps or corrupting adjacent turns", async () => {
  start();
  finish();
  start();
  for (let i = 0; i < 72; i++) recorder.capture({ ...identity, surface: "mcp", tool: "read", arguments: { i } });
  await recorder.storage.flush();
  const part = readdirSync(root).find(name => name.endsWith(".part"))!;
  writeFileSync(join(root, part), '{"index":0},');
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    finish();
    await expect(recorder.storage.status()).rejects.toThrow("could not be saved");
    expect(records()).toHaveLength(1);
    start();
    finish();
    expect(await recorder.storage.status()).toMatchObject({ turns: 2, steps: 0 });
    expect(records()).toHaveLength(2);
  } finally { report.mockRestore(); }
});
