import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { runLivenessProbe } from "./mcp-bridge.ts";
import { killCliTree, spawnCli } from "./procs.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const IDLE = "setInterval(() => {}, 1000)";

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform !== "linux") return true;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return !["Z", "X"].includes(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0]!);
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

function tasklistRow(pid: number): string | undefined {
  const command = join(process.env.SystemRoot || "C:\\Windows", "System32", "tasklist.exe");
  const output = execFileSync(command, ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 5_000 });
  return output.split(/\r?\n/).find(line => line.split('","')[1] === String(pid));
}

async function processTree(dir: string, exitOnInput = true): Promise<string> {
  const script = join(dir, "driver.cjs");
  await writeFile(script, `
    const { spawn } = require('node:child_process');
    const { writeFileSync } = require('node:fs');
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(IDLE)}], { stdio: ['ignore', 'inherit', 'inherit'] });
    writeFileSync(${JSON.stringify(join(dir, "pids"))}, JSON.stringify([process.pid, child.pid]));
    process.stdin.resume();
    ${exitOnInput ? "process.stdin.on('end', () => process.exit(0)); process.stdin.on('data', () => process.exit(0));" : ""}
    ${IDLE};
  `);
  return script;
}

async function reportedPids(dir: string): Promise<number[]> {
  let pids: number[] = [];
  await expect.poll(async () => {
    try { pids = JSON.parse(await readFile(join(dir, "pids"), "utf8")); return pids.length; }
    catch { return 0; }
  }, { timeout: hostTimeout(10_000) }).toBe(2);
  return pids;
}

it.for([
  ["gate", "eof"], ["bridge", "eof"],
  ["gate", "signal"], ["bridge", "signal"],
  ["gate", "upstream-exit"], ["bridge", "upstream-exit"],
] as const)("%s retires only its owned process tree on %s", { timeout: hostTimeout(25_000) }, async ([transport, trigger], context) => {
  if (process.platform === "win32" && trigger !== "eof") context.skip();
  const dir = await mkdtemp(join(tmpdir(), "openbot-mcp-cleanup-"));
  const script = await processTree(dir);
  const runner = join(dir, "bridge.mjs");
  await writeFile(runner, `import { runMcpBridge } from ${JSON.stringify(pathToFileURL(join(process.cwd(), "server/mcp-bridge.ts")).href)};
    runMcpBridge({ command: process.execPath, args: [${JSON.stringify(script)}], label: 'fixture' });`);
  const wrapper = spawnCli(process.execPath, ["--experimental-strip-types", "--no-warnings", transport === "gate" ? join(process.cwd(), "server/mcp-gate.ts") : runner], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, OMB_GATE_NAME: "fixture", OMB_GATE_UPSTREAM: JSON.stringify({ command: process.execPath, args: [script] }) },
  });
  const unrelated = spawnCli(process.execPath, ["-e", IDLE], { stdio: ["pipe", "pipe", "pipe"] });
  const closed = once(wrapper, "close");
  let pids: number[] = [];
  let diagnostics = "";
  wrapper.stdout.resume();
  wrapper.stderr.on("data", (chunk) => { diagnostics += String(chunk); });
  try {
    pids = await reportedPids(dir);
    expect(pids.every(running)).toBe(true);
    if (process.platform === "win32") {
      for (const pid of pids) expect(tasklistRow(pid)).toMatch(/^"node\.exe",/i);
    }
    if (trigger === "eof") wrapper.stdin.end();
    else if (trigger === "signal") wrapper.kill("SIGTERM");
    else wrapper.stdin.write("exit\n");
    await expect.poll(() => pids.some(running), { timeout: hostTimeout(12_000) }).toBe(false);
    const [code] = await closed;
    expect(code, diagnostics).toBe(0);
    if (process.platform === "win32") {
      for (const pid of pids) expect(tasklistRow(pid)).toBeUndefined();
      expect(tasklistRow(unrelated.pid!)).toMatch(/^"node\.exe",/i);
    }
    expect(running(unrelated.pid!)).toBe(true);
  } finally {
    await Promise.all([killCliTree(wrapper, 0), killCliTree(unrelated, 0)]);
    for (const pid of pids) if (running(pid)) process.kill(pid, "SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

it("a timed-out liveness probe stops its owned SSH-like child before resolving", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openbot-probe-cleanup-"));
  const script = await processTree(dir, false);
  let pids: number[] = [];
  const result = runLivenessProbe({ command: process.execPath, args: [script] }, hostTimeout(3_000));
  try {
    pids = await reportedPids(dir);
    await expect(result).resolves.toBe(false);
    expect(pids.some(running)).toBe(false);
  } finally {
    await result;
    for (const pid of pids) if (running(pid)) process.kill(pid, "SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
}, hostTimeout(15_000));
