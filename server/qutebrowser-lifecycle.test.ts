import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkpointQutebrowserProfile, stopQutebrowser, stopVerifiedQutebrowser } from "./qutebrowser-lifecycle.ts";

function fixture() {
  let at = 0;
  const alive = new Map([[20, "root"], [21, "child"]]);
  const events: string[] = [];
  const ops = {
    now: () => at, pause: async (ms: number) => { at += ms; },
    same: async (pid: number, start: string) => alive.get(pid) === start,
    signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => { events.push(`${signal}:${pid}`); },
    checkpoint: vi.fn(async () => { events.push("checkpoint"); }),
  };
  return { alive, events, ops };
}

describe("verified Qutebrowser shutdown", () => {
  it("gives TERM a bounded grace then checkpoints before killing matching descendants", async () => {
    const f = fixture();
    await stopVerifiedQutebrowser(new Map(f.alive), 20, 9_000, f.ops);
    expect(f.ops.now()).toBe(3_000);
    expect(f.events).toEqual(["SIGTERM:20", "checkpoint", "SIGKILL:21", "SIGKILL:20"]);
  });
  it("never signals a reused PID, including reuse during the checkpoint", async () => {
    const f = fixture();
    f.ops.checkpoint.mockImplementation(async () => { f.alive.set(20, "unrelated"); f.alive.delete(21); });
    await stopVerifiedQutebrowser(new Map(f.alive), 20, 0, f.ops);
    expect(f.events).toEqual(["SIGTERM:20"]);
  });
  it("reports checkpoint failure after cleaning up only the verified surviving tree", async () => {
    const f = fixture();
    f.ops.checkpoint.mockRejectedValue(new Error("database is busy"));
    await expect(stopVerifiedQutebrowser(new Map(f.alive), 20, 0, f.ops)).rejects.toThrow("database is busy");
    expect(f.events).toEqual(["SIGTERM:20", "SIGKILL:21", "SIGKILL:20"]);
  });
  it("surfaces a missing SQLite executable for an existing database and still cleans up the verified tree", async () => {
    const profile = await realpath(await mkdtemp(join(tmpdir(), "openbot-qute-checkpoint-")));
    const database = join(profile, "data/webengine/Cookies");
    const missingSqlite = Object.assign(new Error("spawn sqlite3 ENOENT"), { code: "ENOENT", syscall: "spawn sqlite3" });
    const checkpoint = vi.fn(async () => { throw missingSqlite; });
    try {
      await mkdir(join(profile, "data/webengine"), { recursive: true });
      await writeFile(database, "fixture database");
      const f = fixture();
      f.ops.checkpoint.mockImplementation(() => checkpointQutebrowserProfile(profile, checkpoint));
      await expect(stopVerifiedQutebrowser(new Map(f.alive), 20, 0, f.ops)).rejects.toBe(missingSqlite);
      expect(checkpoint).toHaveBeenCalledExactlyOnceWith(database);
      expect(f.events).toEqual(["SIGTERM:20", "SIGKILL:21", "SIGKILL:20"]);
    } finally { await rm(profile, { recursive: true, force: true }); }
  });
  it("skips absent cookie database paths without invoking SQLite", async () => {
    const profile = await mkdtemp(join(tmpdir(), "openbot-qute-empty-profile-"));
    const checkpoint = vi.fn(async () => {});
    try {
      await checkpointQutebrowserProfile(profile, checkpoint);
      expect(checkpoint).not.toHaveBeenCalled();
    } finally { await rm(profile, { recursive: true, force: true }); }
  });
  it("does not touch an identity that exited before shutdown starts", async () => {
    const f = fixture(); const tree = new Map(f.alive); f.alive.clear();
    await stopVerifiedQutebrowser(tree, 20, 100, f.ops);
    expect(f.events).toEqual([]);
    expect(f.ops.checkpoint).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform !== "linux")("rejects invalid or the server's own process before inspecting a profile", async () => {
    await expect(stopQutebrowser(process.pid, "/tmp/profile")).rejects.toThrow(/Invalid/);
    await expect(stopQutebrowser(1, "/tmp/profile")).rejects.toThrow(/Invalid/);
    await expect(stopQutebrowser(25, "relative-profile")).rejects.toThrow(/Invalid/);
  });
});
