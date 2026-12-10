import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { extractCuaArchive, probeCuaBinary, requireCuaBinaryVersion } from "./cua-windows-version.mjs";

const run = promisify(execFile);
const fixture = source => (_candidate, _args, options) => run(process.execPath, ["-e", source], options);

describe("Windows CUA archive extraction", () => {
  it("isolates only PowerShell's inherited module path and keeps archive paths out of executable code", async () => {
    let invocation;
    const execute = async (...args) => { invocation = args; return { stdout: "", stderr: "" }; };
    const archive = "C:\\fixture '$env:PATH\\driver.zip";
    const destination = "C:\\fixture '$env:PATH\\unpacked";
    const environment = { Path: "fixture-path", PSModulePath: "pwsh7", pSmOdUlEpAtH: "other-pwsh7", CUA_FIXTURE: "retained" };
    await extractCuaArchive(archive, destination, execute, environment);
    expect(invocation).toEqual(["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $env:OMB_CUA_ARCHIVE -DestinationPath $env:OMB_CUA_EXTRACT"], {
      env: { Path: "fixture-path", CUA_FIXTURE: "retained", OMB_CUA_ARCHIVE: archive, OMB_CUA_EXTRACT: destination },
      timeout: 60_000, windowsHide: true,
    }]);
    expect(environment.PSModulePath).toBe("pwsh7");
  });

  it.skipIf(process.platform !== "win32")("extracts a real ZIP despite a poisoned inherited Archive module", async () => {
    const home = await mkdtemp(join(tmpdir(), "omb-cua-archive-"));
    try {
      const modules = join(home, "modules");
      const module = join(modules, "Microsoft.PowerShell.Archive");
      await mkdir(module, { recursive: true });
      await writeFile(join(module, "Microsoft.PowerShell.Archive.psm1"),
        'function Expand-Archive { throw "fixture poisoned Archive module loaded" }; Export-ModuleMember -Function Expand-Archive');
      const archive = join(home, "fixture '$env-PATH.zip");
      const destination = join(home, "unpacked '$env-PATH");
      await writeFile(archive, Buffer.from("UEsDBBQAAAAAAGJWil1GBUPGFwAAABcAAAAJAAAAcHJvYmUudHh0Q1VBIGV4dHJhY3Rpb24gZml4dHVyZQpQSwECFAMUAAAAAABiVopdRgVDxhcAAAAXAAAACQAAAAAAAAAAAAAAgAEAAAAAcHJvYmUudHh0UEsFBgAAAAABAAEANwAAAD4AAAAAAA==", "base64"));
      const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"));
      environment.PSModulePath = modules;
      const poisoned = (_command, args, options) => run("powershell.exe", args, {
        ...options, env: { ...options.env, PSModulePath: modules },
      });
      await expect(extractCuaArchive(archive, destination, poisoned, environment))
        .rejects.toThrow("fixture poisoned Archive module loaded");
      await extractCuaArchive(archive, destination, run, environment);
      expect(await readFile(join(destination, "probe.txt"), "utf8")).toBe("CUA extraction fixture\n");
      await expect(extractCuaArchive(join(home, "missing.zip"), join(home, "missing"), run, environment)).rejects.toThrow();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("Windows CUA version probe", () => {
  it("passes only the version argument with a hidden window and bounded execution", async () => {
    let invocation;
    const execute = async (...args) => {
      invocation = args;
      return { stdout: "cua-driver 0.41.3\r\n", stderr: "" };
    };
    await expect(requireCuaBinaryVersion("driver.exe", "0.41.3", "CUA", execute)).resolves.toBeUndefined();
    expect(invocation).toEqual(["driver.exe", ["--version"], { timeout: 5000, windowsHide: true }]);
  });

  it("reads an actual child process's version output", async () => {
    const probe = await probeCuaBinary("fixture", fixture('console.log("cua-driver 0.41.3")'));
    expect(probe.version).toBe("0.41.3");
    expect(JSON.parse(probe.diagnostic)).toMatchObject({ code: 0, signal: null, killed: false });
  });

  it.each(["0.41.2", "0.41.30", "0.41.3.1"])("rejects mismatched version %s", async version => {
    await expect(requireCuaBinaryVersion("fixture", "0.41.3", "Downloaded CUA Driver",
      fixture(`console.log("cua-driver ${version}")`))).rejects.toThrow("Downloaded CUA Driver must report cua-driver 0.41.3");
  });

  it("retains stdout and stderr when a real child exits unsuccessfully", async () => {
    const probe = await probeCuaBinary("fixture", fixture(
      'console.log("cua-driver 0.41.3"); console.error("startup failed"); process.exitCode = 7',
    ));
    expect(probe.version).toBeNull();
    expect(JSON.parse(probe.diagnostic)).toMatchObject({
      code: 7, signal: null, killed: false, stdout: "cua-driver 0.41.3\n", stderr: "startup failed\n",
    });
  });

  it("retains the actual spawn error code", async () => {
    const probe = await probeCuaBinary(`${process.execPath}.missing-cua-fixture`);
    expect(probe.version).toBeNull();
    expect(JSON.parse(probe.diagnostic)).toMatchObject({ code: "ENOENT", stdout: "", stderr: "" });
    expect(JSON.parse(probe.diagnostic).error).toContain("ENOENT");
  });

  it("records termination and the configured timeout when a child times out", async () => {
    const probe = await probeCuaBinary("fixture", (_candidate, _args, options) =>
      run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { ...options, timeout: 50 }));
    expect(probe.version).toBeNull();
    expect(JSON.parse(probe.diagnostic)).toMatchObject({ code: null, signal: "SIGTERM", killed: true, timeoutMs: 5000 });
  });

  it.each([
    { stdout: "", stderr: "cua-driver 0.41.3\n" },
    { stdout: "unexpected output\n", stderr: "warning\n" },
  ])("rejects unreadable version output and preserves both streams", async output => {
    const execute = async () => output;
    const probe = await probeCuaBinary("driver.exe", execute);
    expect(probe.version).toBeNull();
    expect(JSON.parse(probe.diagnostic)).toMatchObject({ code: 0, ...output });
    await expect(requireCuaBinaryVersion("driver.exe", "0.41.3", "CUA_DRIVER_PATH", execute))
      .rejects.toThrow(probe.diagnostic);
  });

  it("bounds diagnostics without accepting a failed process's version", async () => {
    const execute = async () => { throw Object.assign(new Error("failed"), {
      code: 3221225781, signal: null, stdout: `cua-driver 0.41.3\n${"x".repeat(5000)}`, stderr: "y".repeat(5000),
    }); };
    const probe = await probeCuaBinary("driver.exe", execute);
    const diagnostic = JSON.parse(probe.diagnostic);
    expect(probe.version).toBeNull();
    expect(diagnostic.code).toBe(3221225781);
    for (const output of [diagnostic.stdout, diagnostic.stderr]) {
      expect(output).toHaveLength(2061);
      expect(output).toMatch(/… \[truncated\]$/);
    }
    expect(probe.diagnostic.length).toBeLessThan(4300);
  });
});
