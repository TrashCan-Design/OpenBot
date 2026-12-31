import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import { privateFixtureDirectory, privateFixtureFile } from "../testing/private-fixture.ts";
import * as acp from "./antigravity-acp.ts";
import * as releases from "./antigravity-release.ts";
import { resolveAntigravityRuntime } from "./antigravity-runtime.ts";

const scratch: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of scratch.splice(0)) await removeTempDir(directory);
});

function fixture() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "omb-agy-selection-")));
  scratch.push(directory);
  privateFixtureDirectory(directory);
  const cli = join(directory, process.platform === "win32" ? "agy.exe" : "agy");
  writeFileSync(cli, "synthetic CLI", { mode: 0o700 });
  privateFixtureFile(cli);
  if (process.platform !== "win32") chmodSync(cli, 0o700);
  const asset = {
    version: "1.4.3", sha256: "a".repeat(64), archiveBytes: 8,
    url: "https://dl.google.com/fixture.zip",
    executable: { name: process.platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par", bytes: 4 },
    harness: { name: process.platform === "win32" ? "localharness_external.exe" : "localharness_external", bytes: 4 },
  };
  vi.spyOn(releases, "resolveAntigravityReleaseAsset").mockReturnValue(asset);
  const managed = join(directory, "tools", "antigravity-acp", `${process.platform}-${process.arch}`, "versions", asset.sha256);
  mkdirSync(managed, { recursive: true });
  for (const root of [managed, directory]) {
    for (const file of [asset.executable, asset.harness]) {
      writeFileSync(join(root, file.name), "fake", { mode: 0o700 });
    }
  }
  writeFileSync(join(managed, ".install-complete.json"), JSON.stringify(asset));
  const inspect = vi.spyOn(acp, "inspectAntigravityRuntime").mockResolvedValue("1.5.26");
  return { directory, cli, managed: join(managed, asset.executable.name), asset, inspect };
}

describe("explicit Antigravity CLI selection", () => {
  it.each(["name", "absolute", "shim"])("prefers a trusted %s CLI over a cached release and a sibling harness", async selection => {
    const f = fixture();
    const selected = selection === "absolute" ? f.cli : selection === "shim" ? "agy.cmd" : "agy";
    expect(await resolveAntigravityRuntime(selected, { PATH: f.directory }, f.directory)).toMatchObject({
      executablePath: f.cli, harnessPath: f.cli, kind: "cli", version: "1.5.26",
      source: selection === "shim" || (selection === "name" && process.platform === "win32") ? "path" : "override",
    });
    expect(f.inspect).toHaveBeenCalledTimes(1);
  });

  it("keeps the verified managed fallback when the current CLI fails its ACP identity probe", async () => {
    const f = fixture();
    f.inspect.mockRejectedValue(Object.assign(new Error("wrong ACP identity"), { antigravityRuntimeRetired: true }));
    expect(await resolveAntigravityRuntime("agy", { PATH: f.directory }, f.directory)).toMatchObject({
      executablePath: f.managed, source: "managed", version: "1.4.3",
    });
    expect(f.inspect).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform === "win32")("does not probe a writable CLI even with its own harness sibling", async () => {
    const f = fixture();
    chmodSync(f.cli, 0o722);
    expect(await resolveAntigravityRuntime("agy", { PATH: f.directory }, f.directory)).toMatchObject({ executablePath: f.managed });
    expect(f.inspect).not.toHaveBeenCalled();
  });

  it("does not reuse a paired executable while its CLI probe has unconfirmed retirement", async () => {
    const f = fixture();
    f.inspect.mockRejectedValue(Object.assign(new Error("still retiring"), { antigravityRuntimeRetired: false }));
    expect(await resolveAntigravityRuntime(f.cli, { PATH: "" }, f.directory)).toMatchObject({ executablePath: f.managed });
    expect(await resolveAntigravityRuntime(f.cli, { PATH: "" }, f.directory)).toMatchObject({ executablePath: f.managed });
    expect(f.inspect).toHaveBeenCalledTimes(1);
  });

  it("keeps managed default resolution and explicit standalone selection", async () => {
    const f = fixture();
    expect(await resolveAntigravityRuntime(undefined, { PATH: f.directory }, f.directory)).toMatchObject({ executablePath: f.managed });
    expect(await resolveAntigravityRuntime(join(f.directory, f.asset.executable.name), { PATH: f.directory }, f.directory))
      .toMatchObject({ source: "override", executablePath: join(f.directory, f.asset.executable.name), harnessPath: join(dirname(f.cli), f.asset.harness.name) });
    expect(f.inspect).not.toHaveBeenCalled();
  });
});
