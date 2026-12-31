import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { spawnCli, killCliTree } from "../server/procs.ts";
import { SHARED_LOCAL_VM_TARGET } from "../server/container-computer.ts";
import { OPENBOT_VPS_CONTAINER_PREFIX, VPS_CONTAINER_PREFIX, vpsContainerName } from "../server/vps-computer.ts";
import { syntheticViewerDockerScript, withViewerControlLease } from "./verify-desktop-viewer.ts";

afterEach(() => vi.useRealTimers());

it.each([
  ["shared", SHARED_LOCAL_VM_TARGET.containerName],
  ["VPS", vpsContainerName("viewer-fixture")],
  ["legacy VPS", vpsContainerName("viewer-fixture").replace(OPENBOT_VPS_CONTAINER_PREFIX, VPS_CONTAINER_PREFIX)],
])("inspects the production %s container name in a real synthetic Docker child", async (_kind, name) => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-synthetic-viewer-name-")), binary = join(directory, "docker");
  try {
    await writeFile(binary, syntheticViewerDockerScript(43210, join(directory, "channels.log")), { mode: 0o700 });
    const { stdout } = await promisify(execFile)(process.execPath, [binary, "inspect", name]);
    expect(JSON.parse(stdout)).toMatchObject([{ State: { Running: true } }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("runs independent private exec streams and closes only the ended connection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-synthetic-viewer-")), log = join(directory, "channels.log"), binary = join(directory, "docker");
  const server = createServer(socket => { socket.on("error", () => {}); socket.pipe(socket); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port, children: ReturnType<typeof spawnCli>[] = [];
  try {
    await writeFile(binary, syntheticViewerDockerScript(port, log), { mode: 0o700 });
    const channel = () => {
      const child = spawnCli(binary, ["-H", "ssh://fixture", "exec", "-i", "-u", "cua", "b".repeat(64), "/usr/bin/socat", "STDIO", "TCP4:127.0.0.1:6901"], { box: false, stdio: ["pipe", "pipe", "pipe"] });
      children.push(child); child.stderr.resume(); return child;
    };
    const a = channel(), b = channel();
    const first = once(a.stdout, "data"), second = once(b.stdout, "data");
    a.stdin.write("first"); b.stdin.write("second");
    expect(String((await first)[0])).toBe("first"); expect(String((await second)[0])).toBe("second");
    const exited = once(a, "exit"); a.stdin.end(); expect((await exited)[0]).toBe(0);
    const retained = once(b.stdout, "data"); b.stdin.write("still owned"); expect(String((await retained)[0])).toBe("still owned");
    const last = once(b, "exit"); b.stdin.end(); expect((await last)[0]).toBe(0);
    const entries = await readFile(log, "utf8"); expect(entries.split("open")).toHaveLength(3); expect(entries.split("close")).toHaveLength(3);
  } finally {
    await Promise.all(children.map(child => killCliTree(child, 500)));
    await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true });
  }
});

it.each(["take", "renew", "join"])("releases the exact captured lease after %s fails", async failure => {
  const calls: Array<{ action: string; lease: string }> = [];
  const request = async (action: "take" | "renew" | "release", lease: string) => {
    calls.push({ action, lease });
    if (action === failure) throw new Error(`fixture ${failure} failed`);
    return action === "release" ? { released: true, held: false } : { owned: true, held: true };
  };
  await expect(withViewerControlLease(request, async () => { throw new Error("fixture join failed"); })).rejects.toThrow(`fixture ${failure} failed`);
  expect(calls.at(-1)).toEqual({ action: "release", lease: calls[0].lease });
  expect(new Set(calls.map(call => call.lease)).size).toBe(1);
});

it("awaits in-flight renewal before release and reports a lease that expired during the viewer", async () => {
  vi.useFakeTimers();
  const calls: string[] = []; let renewals = 0, complete!: () => void;
  const request = async (action: "take" | "renew" | "release") => {
    calls.push(action);
    if (action === "renew" && ++renewals === 2) { await new Promise<void>(resolve => { complete = resolve; }); return { owned: false, held: false }; }
    return action === "release" ? { released: true } : { owned: true, held: true };
  };
  const pending = withViewerControlLease(request, async () => { await vi.advanceTimersByTimeAsync(20_000); });
  const failed = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  expect(calls).toEqual(["take", "renew", "renew"]); complete(); await failed;
  expect(calls).toEqual(["take", "renew", "renew", "release"]);
});
