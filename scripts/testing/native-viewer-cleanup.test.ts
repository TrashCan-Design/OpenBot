import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupNativeViewerFixture, nativeFixtureDiagnostics, nativeFixtureGuestId, nativeViewerFixtureProgress } from "../verify-desktop-viewer.ts";
import type { VerificationServer } from "../control-omb.ts";
import { BASE_IMAGE_DIGEST, CUA_DRIVER_VERSION, IMAGE, IMAGE_LAYER_VERSION, OPENBOT_BASE_IMAGE_LABEL, OPENBOT_DRIVER_LABEL, OPENBOT_IMAGE_LAYER_LABEL, OPENBOT_MANAGED_LABEL, OPENBOT_TARGET_LABEL, OPENBOT_WORKSPACE_LABEL, perBotLocalVmTarget, VM_WORKSPACE_GUEST } from "../../server/container-computer.ts";
import { waitForExit } from "../../server/testing/cleanup.ts";

const imageId = `sha256:${"a".repeat(64)}`, guestId = "b".repeat(64);
const roots: string[] = [], children: ChildProcess[] = [];

afterEach(async () => {
  await Promise.all(children.splice(0).map(child => waitForExit(child, { signal: "SIGTERM" })));
  roots.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }));
  vi.restoreAllMocks();
});

function ownedGuest(dataDir: string) {
  const target = perBotLocalVmTarget("isolated-profile-owner", join(dataDir, "browser-profiles", "profile"), "linux");
  const guest = {
    Id: guestId, Name: `/${target.containerName}`, Image: imageId,
    Config: { Image: IMAGE, Labels: { [OPENBOT_MANAGED_LABEL]: "1", [OPENBOT_WORKSPACE_LABEL]: "1", [OPENBOT_TARGET_LABEL]: target.label, [OPENBOT_DRIVER_LABEL]: CUA_DRIVER_VERSION, [OPENBOT_BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [OPENBOT_IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION } },
    Mounts: [{ Type: "bind", Source: target.workspaceDir, Destination: VM_WORKSPACE_GUEST, RW: true }, { Type: "bind", Source: target.quteProfile!.source, Destination: target.quteProfile!.destination, RW: true }],
  };
  return { target, guest };
}

async function fixture() {
  const scratch = mkdtempSync(join(tmpdir(), "native-viewer-cleanup-test-")); roots.push(scratch);
  const directory = join(scratch, "home"), dataDir = join(scratch, "data"), marker = join(scratch, "stopped");
  mkdirSync(directory); mkdirSync(dataDir); writeFileSync(join(dataDir, "mounted-data"), "retain until guest removed");
  const child = spawn(process.execPath, ["-e", "const fs=require('node:fs');process.on('SIGTERM',()=>{fs.writeFileSync(process.argv[1],'stopped');process.exit(0)});process.stdout.write('ready');setInterval(()=>{},1000)", marker], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child); await once(child.stdout!, "data");
  const close = vi.fn(async () => {
    expect(readFileSync(marker, "utf8")).toBe("stopped");
    rmSync(dataDir, { recursive: true, force: true });
  });
  const harness: VerificationServer = { info: { url: "http://127.0.0.1:1", pid: child.pid!, dataDir, logPath: join(scratch, "server.log") }, child, close, fixtureDumpPath: join(dataDir, "dump.json") };
  return { ...ownedGuest(dataDir), harness, directory, dataDir, marker, close };
}

function missing(reference: string): never {
  throw Object.assign(new Error("Docker inspect reported missing"), { code: 1, stderr: `Error: No such object: ${reference}\n` });
}

describe("native viewer cleanup ownership", () => {
  it("accepts only the captured profile guest's complete identity", () => {
    const { target, guest } = ownedGuest("/tmp/isolated-data");
    expect(nativeFixtureGuestId(guest, target, "/tmp/isolated-data", imageId, guestId)).toBe(guestId);
    expect(() => nativeFixtureGuestId(guest, target, "/tmp/other-data", imageId)).toThrow(/disposable data/);
    expect(() => nativeFixtureGuestId(guest, target, "/tmp/isolated-data", imageId, "c".repeat(64))).toThrow(/identity changed/);
  });

  it.each(["workspace", "profile"])("rejects a %s mount at or outside the disposable data root", field => {
    const dataDir = resolve("/tmp/isolated-data");
    const outside = [dataDir, join(dataDir, ".."), join(dataDir, "..", "other-data", "workspace"), join(`${dataDir}-sibling`, "workspace"), join(dataDir, "workspace", "..", "..", "outside")];
    for (const path of outside) {
      const { target, guest } = ownedGuest(dataDir);
      if (field === "workspace") target.workspaceDir = path;
      else target.quteProfile!.source = path;
      expect(() => nativeFixtureGuestId(guest, target, dataDir, imageId)).toThrow(/disposable data/);
    }
  });

  it.skipIf(process.platform !== "win32")("rejects a mount on another Windows drive", () => {
    const dataDir = resolve("/tmp/isolated-data"), drive = parse(dataDir).root[0].toUpperCase() === "C" ? "D" : "C";
    for (const field of ["workspace", "profile"]) {
      const { target, guest } = ownedGuest(dataDir), path = `${drive}:\\outside\\workspace`;
      if (field === "workspace") target.workspaceDir = path;
      else target.quteProfile!.source = path;
      expect(() => nativeFixtureGuestId(guest, target, dataDir, imageId)).toThrow(/disposable data/);
    }
  });

  it("accepts a contained mount whose directory starts with two dots", () => {
    const dataDir = resolve("/tmp/isolated-data"), { target, guest } = ownedGuest(dataDir);
    target.workspaceDir = join(dataDir, "..contained", "workspace");
    guest.Mounts[0].Source = target.workspaceDir;
    expect(nativeFixtureGuestId(guest, target, dataDir, imageId)).toBe(guestId);
  });

  it.each(["id", "name", "image", "image tag", "owner label", "managed label", "workspace label", "driver label", "base label", "layer label", "workspace source", "profile source", "mount destination", "extra mount"])("rejects a mismatched %s", field => {
    const { target, guest } = ownedGuest("/tmp/isolated-data");
    if (field === "id") guest.Id = "b";
    if (field === "name") guest.Name = "/other-guest";
    if (field === "image") guest.Image = `sha256:${"c".repeat(64)}`;
    if (field === "image tag") guest.Config.Image = "other-image";
    const label = { "owner label": OPENBOT_TARGET_LABEL, "managed label": OPENBOT_MANAGED_LABEL, "workspace label": OPENBOT_WORKSPACE_LABEL, "driver label": OPENBOT_DRIVER_LABEL, "base label": OPENBOT_BASE_IMAGE_LABEL, "layer label": OPENBOT_IMAGE_LAYER_LABEL }[field];
    if (label) guest.Config.Labels[label] = "other";
    if (field === "workspace source") guest.Mounts[0].Source = "/tmp/other-data";
    if (field === "profile source") guest.Mounts[1].Source = "/tmp/other-profile";
    if (field === "mount destination") guest.Mounts[0].Destination = "/other";
    if (field === "extra mount") guest.Mounts.push({ ...guest.Mounts[0] });
    expect(() => nativeFixtureGuestId(guest, target, "/tmp/isolated-data", imageId)).toThrow();
  });
});

describe("native viewer fixture diagnostic redaction", () => {
  it("reports progress without viewer capabilities, frame data or raw errors", () => {
    const secret = "https://secret.invalid/capability?password=private-cookie";
    const progress = nativeViewerFixtureProgress({ started: true, viewerId: secret, backend: secret, frames: 3, waiting: true, failure: secret, ended: false }, 17_012.5);
    expect(progress).toEqual({ elapsedMs: 17_012, started: true, ready: true, backend: "unknown", frameCount: 3, waiting: true, failure: true, ended: false });
    expect(JSON.stringify(progress)).not.toContain(secret);
    expect(nativeViewerFixtureProgress({ started: true, viewerId: "private", backend: "qutebrowser", frames: 1, waiting: false, failure: "", ended: false }, 18_000)).toMatchObject({ ready: true, backend: "qutebrowser", frameCount: 1, waiting: false, failure: false });
  });

  it("reads diagnostics only from the verified exact guest and whitelists process and health fields", async () => {
    const { target, guest } = ownedGuest("/tmp/isolated-data"), secret = "https://secret.invalid/capability?password=private-cookie";
    const inspected = { ...guest, Created: "2026-12-07T12:00:00Z", State: { Status: "running", StartedAt: "2026-12-07T12:00:01Z", FinishedAt: secret, Health: { Status: "healthy", Log: [{ Output: secret }] } } };
    const calls: string[][] = [];
    const docker = async (...args: string[]) => {
      calls.push(args);
      if (args[0] === "inspect") return JSON.stringify([inspected]);
      expect(args).toContain(guestId); expect(args).not.toContain(target.containerName);
      if (args.includes("health_report")) return JSON.stringify({ overall: "ok", checks: [{ detail: secret }], secret });
      return JSON.stringify({ processes: [{ pid: 42, classification: "qutebrowser", state: "S", startTicks: "123456", argv: secret }, { pid: 43, classification: secret, state: secret, startTicks: secret }], otherProcessCount: 8, secret });
    };
    const result = await nativeFixtureDiagnostics({ target, dataDir: "/tmp/isolated-data", imageId, docker });
    expect(calls).toHaveLength(3); expect(calls[0]).toEqual(["inspect", target.containerName]);
    expect(calls.slice(1).every(args => args[0] === "exec")).toBe(true);
    expect(result).toMatchObject({ guestPresent: true, guestId, createdAt: "2026-12-07T12:00:00Z", state: "running", health: "healthy", cua: { reported: true, overall: "ok", checks: 1 }, processes: [{ pid: 42, classification: "qutebrowser", state: "S", startTicks: "123456" }, { pid: 43, classification: "other", state: "unknown", startTicks: "unknown" }], otherProcessCount: 8 });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("never executes diagnostic probes after a guest ownership mismatch", async () => {
    const { target, guest } = ownedGuest("/tmp/isolated-data"); guest.Config.Labels[OPENBOT_TARGET_LABEL] = "another-owner";
    const docker = vi.fn(async () => JSON.stringify([guest]));
    await expect(nativeFixtureDiagnostics({ target, dataDir: "/tmp/isolated-data", imageId, docker })).rejects.toThrow();
    expect(docker).toHaveBeenCalledExactlyOnceWith("inspect", target.containerName);
  });
});

describe.skipIf(process.platform === "win32")("native viewer cleanup with a real disposable child and Docker command protocol fixtures", () => {
  it("recovers a guest after startup failed before its ID was captured and removes it before mounted data", async () => {
    const f = await fixture(), calls: string[][] = []; let removed = false;
    const docker = async (...args: string[]) => {
      expect(readFileSync(f.marker, "utf8")).toBe("stopped");
      expect(existsSync(join(f.dataDir, "mounted-data"))).toBe(true);
      calls.push(args);
      if (args[0] === "rm") { expect(args).toEqual(["rm", "-f", guestId]); removed = true; return guestId; }
      if (removed) return missing(args[1]);
      return JSON.stringify([f.guest]);
    };
    await cleanupNativeViewerFixture({ ...f, imageId, docker });
    expect(calls).toEqual([["inspect", f.target.containerName], ["rm", "-f", guestId], ["inspect", guestId]]);
    expect(f.close).toHaveBeenCalledOnce(); expect(existsSync(f.dataDir)).toBe(false); expect(existsSync(f.directory)).toBe(false);
  });

  it.each(["inspect failure", "wrong owner", "remove failure", "still present"])("stops the exact child and retains data after %s", async failure => {
    const f = await fixture(); vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: string[][] = [];
    if (failure === "wrong owner") f.guest.Config.Labels[OPENBOT_TARGET_LABEL] = "other-owner";
    const docker = async (...args: string[]) => {
      calls.push(args);
      if (failure === "inspect failure") throw new Error("daemon unavailable");
      if (args[0] === "rm" && failure === "remove failure") throw new Error("remove failed");
      return args[0] === "rm" ? guestId : JSON.stringify([f.guest]);
    };
    await expect(cleanupNativeViewerFixture({ ...f, imageId, docker })).rejects.toThrow();
    expect(readFileSync(f.marker, "utf8")).toBe("stopped"); expect(f.close).not.toHaveBeenCalled();
    expect(existsSync(join(f.dataDir, "mounted-data"))).toBe(true); expect(existsSync(f.directory)).toBe(true);
    if (failure === "inspect failure" || failure === "wrong owner") expect(calls.some(args => args[0] === "rm")).toBe(false);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(f.dataDir));
  });

  it.each(["Error: No such object", "error: no such object", "Error: No such container"])("removes disposable data on an exact %s diagnostic", async diagnostic => {
    const f = await fixture(), docker = vi.fn(async (...args: string[]) => { throw Object.assign(new Error("Missing guest"), { code: 1, stderr: `${diagnostic}: ${args[1]}\n` }); });
    await cleanupNativeViewerFixture({ ...f, imageId, docker });
    expect(docker).toHaveBeenCalledExactlyOnceWith("inspect", f.target.containerName);
    expect(f.close).toHaveBeenCalledOnce(); expect(existsSync(f.dataDir)).toBe(false);
  });

  it("retains data when the missing-object diagnostic names another container", async () => {
    const f = await fixture(); vi.spyOn(console, "error").mockImplementation(() => {});
    const docker = async () => missing("another-container");
    await expect(cleanupNativeViewerFixture({ ...f, imageId, docker })).rejects.toThrow(/Docker inspect reported missing/);
    expect(f.close).not.toHaveBeenCalled(); expect(existsSync(f.dataDir)).toBe(true);
  });

  it("checks a captured ID even when its container name disappeared", async () => {
    const f = await fixture(); vi.spyOn(console, "error").mockImplementation(() => {});
    const docker = vi.fn(async (...args: string[]) => args[1] === f.target.containerName ? missing(args[1]) : JSON.stringify([f.guest]));
    await expect(cleanupNativeViewerFixture({ ...f, imageId, guestId, docker })).rejects.toThrow(/still exists/);
    expect(docker.mock.calls).toEqual([["inspect", f.target.containerName], ["inspect", guestId]]);
    expect(f.close).not.toHaveBeenCalled(); expect(existsSync(f.dataDir)).toBe(true);
  });
});
