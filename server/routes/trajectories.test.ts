import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { extract } from "tar";
import { expect, it } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { trajectoryArchive } from "../trajectories/export.ts";
import { TrajectoryRecorder } from "../trajectories/recorder.ts";
import { createTrajectoryRoutes } from "./trajectories.ts";

it("guards status and export, then streams an extractable archive of completed episodes and unique frames", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trajectory-http-"));
  const recorder = new TrajectoryRecorder({ dataDir: dir, enabled: () => true });
  const handler = createTrajectoryRoutes(recorder, req => req.headers.authorization !== "expired");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const role = req.headers.authorization;
    const auth = (role === "guest" ? { kind: "session", via: "cookie", scopes: ["client"] }
      : role === "service" ? { kind: "loopback", trust: "service", scopes: ["admin"] }
      : role ? { kind: "loopback", scopes: ["admin"] } : null) as RequestAuth;
    await handler({ req, res, url, path: url.pathname, method: req.method!, auth, json, readBody });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/api/trajectories/";
    for (const endpoint of ["status", "export"]) {
      expect((await fetch(url + endpoint)).status).toBe(401);
      for (const authorization of ["guest", "service", "expired"]) {
        expect((await fetch(url + endpoint, { headers: { authorization } })).status).toBe(403);
      }
    }
    const base = { provider: "claude", eventId: "1", threadId: "t", turnId: "u", createdAt: "2026-11-07T00:00:00Z" } as const;
    const frame = Buffer.from("RIFF....WEBPtest");
    const hash = createHash("sha256").update(frame).digest("hex");
    recorder.observe({ ...base, type: "turn.started" });
    recorder.capture({ ...base, surface: "cua", tool: "get_window_state", frame });
    recorder.observe({ ...base, type: "turn.completed", ok: true });
    const headers = { authorization: "owner" };
    expect((await fetch(url + "export", { method: "HEAD", headers })).status).toBe(200);
    const stats = await (await fetch(url + "status", { headers })).json();
    expect(stats).toMatchObject({ enabled: true, turns: 1, steps: 1, frameCount: 1 });
    writeFileSync(join(dir, "trajectories", "private.part"), "excluded");
    const response = await fetch(url + "export", { headers });
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="openbot-trajectories-\d{4}-\d\d-\d\d.tar.gz"$/);
    expect(response.headers.get("content-length")).toBe(null);
    const file = join(dir, "test.tar.gz"), cwd = join(dir, "out");
    mkdirSync(cwd);
    await pipeline(response.body!, createWriteStream(file));
    await extract({ file, cwd, strict: true });
    expect(JSON.parse(readFileSync(join(cwd, "manifest.json"), "utf8"))).toMatchObject({ schema: "openbot.trajectory.v1", turns: 1 });
    expect(readFileSync(join(cwd, "frames", hash.slice(0, 2), hash + ".webp"))).toEqual(frame);
    const record = JSON.parse(readFileSync(join(cwd, "trajectories", "2026-11-07", "t.jsonl"), "utf8"));
    expect(record.steps[0].observation_after).toMatchObject({ frame_sha256: hash, frame_mime: "image/webp" });
    expect(readdirSync(cwd, { recursive: true })).not.toContain("private.part");
    rmSync(join(dir, "trajectories"), { recursive: true });
    writeFileSync(join(dir, "trajectories"), "storage unavailable");
    for (const method of ["HEAD", "GET"]) {
      const failed = await fetch(url + "export", { method, headers });
      expect(failed.status).toBe(500);
      expect(failed.headers.has("content-disposition")).toBe(false);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps streaming archive entries consistent with the manifest while recording continues", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trajectory-snapshot-"));
  const { storage } = new TrajectoryRecorder({ dataDir: dir, enabled: () => true });
  const line = JSON.stringify({ schema: "openbot.trajectory.v1", steps: [] }) + "\n";
  const append = (thread: string) => storage.append("2026-12-31", thread, line, undefined, "", 0);
  try {
    append("original");
    const snapshot = await storage.snapshot();
    const archive = trajectoryArchive(storage, snapshot, new Date());
    const chunks = [(await archive.next()).value!];
    append("original");
    append("second");
    storage.frame(Buffer.from("RIFF....WEBPtest"), "webp");
    await storage.flush();
    try { for await (const chunk of archive) chunks.push(chunk); } finally { snapshot.close(); }
    const file = join(dir, "snapshot.tar"), cwd = join(dir, "out");
    mkdirSync(cwd);
    writeFileSync(file, Buffer.concat(chunks));
    await extract({ file, cwd, strict: true });
    expect(JSON.parse(readFileSync(join(cwd, "manifest.json"), "utf8"))).toMatchObject({ turns: 1, frameCount: 0 });
    expect(readFileSync(join(cwd, "trajectories", "2026-12-31", "original.jsonl"), "utf8")).toBe(line);
    expect(readdirSync(join(cwd, "trajectories", "2026-12-31"))).toEqual(["original.jsonl"]);
    expect(readdirSync(cwd)).not.toContain("frames");
    expect(await storage.status()).toMatchObject({ turns: 3, frameCount: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
