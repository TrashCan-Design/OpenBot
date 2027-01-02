import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { evaluate } from "./testing/github-expression.ts";
const workflow = parse(readFileSync(new URL("../.github/workflows/package-win.yml", import.meta.url), "utf8"));
describe("OpenBot Windows build and updater release", () => {
  it("builds installer and release branches on Windows with a read-only build token", () => {
    expect(workflow.on.push.branches).toEqual(["codex/windows-installer", "release/0.1.143", "release/0.1.144", "release/0.1.145", "release/0.1.146", "release/0.1.147", "release/0.1.148", "release/0.1.148.1", "release/0.1.149", "release/0.1.150", "release/0.1.151", "release/0.1.152", "release/0.1.153", "release/0.1.154", "release/0.1.155", "release/0.1.156", "release/0.1.157", "release/0.1.158", "release/0.1.159", "release/0.1.160", "release/0.1.161", "release/0.1.162", "release/0.1.163"]);
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.ref.required).toBe(false);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.package["runs-on"]).toBe("windows-latest");
    expect(workflow.jobs.package.env.NODE_OPTIONS).toBe("--max-old-space-size=6144");
    expect(workflow.jobs.package.steps.some((step: { run?: string }) => step.run === "pnpm package:win")).toBe(true);
    expect(JSON.stringify(workflow.jobs.package)).not.toContain("gh release");
    expect(JSON.stringify(workflow.jobs.android)).not.toContain("gh release");
    expect(workflow.jobs.package.steps[0].with).toEqual({ ref: "${{ inputs.ref || github.sha }}", "persist-credentials": false });
  });
  it("builds the package version on both Windows and Android release pushes", () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const branch = `release/${version}`;
    const android = parse(readFileSync(new URL("../.github/workflows/android-test.yml", import.meta.url), "utf8"));
    expect(workflow.on.push.branches).toContain(branch);
    expect(android.on.push.branches).toContain(branch);
    expect(evaluate(android.jobs.android.if, { github: { ref: `refs/heads/${branch}` } })).toBe(true);
    expect(evaluate(android.jobs.android.if, { github: { ref: "refs/heads/main" } })).toBe(false);
  });
  it("publishes only a successful installer-branch push and serializes stable releases", () => {
    expect(workflow.concurrency).toEqual({ group: "openbot-windows-release", "cancel-in-progress": false });
    expect(workflow.jobs.android["runs-on"]).toBe("ubuntu-latest");
    const publish = workflow.jobs.publish;
    expect(publish.needs).toEqual(["package", "android"]);
    expect(publish.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/codex/windows-installer' && github.repository == 'TrashCan-Design/OpenBot'");
    for (const event of ["push", "workflow_dispatch", "pull_request"]) {
      for (const branch of [...workflow.on.push.branches, "main"]) {
        for (const repository of ["TrashCan-Design/OpenBot", "other/OpenBot"]) {
          expect(evaluate(publish.if, { github: { event_name: event, ref: `refs/heads/${branch}`, repository } }))
            .toBe(event === "push" && branch === "codex/windows-installer" && repository === "TrashCan-Design/OpenBot");
        }
      }
    }
    expect(publish.permissions).toEqual({ contents: "write" });
    expect(publish.steps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false });
    const downloads = publish.steps
      .filter((s: { uses?: string }) => s.uses?.startsWith("actions/download-artifact@"))
      .map((s: { with: unknown }) => s.with);
    expect(downloads).toEqual([
      { name: "windows-installer", path: "release" },
      { name: "android-apk", path: "release-android" },
    ]);
    expect(publish.steps.some((s: { run?: string }) => s.run === "node scripts/windows-release.mjs publish release")).toBe(true);
    expect(publish.steps.at(-1).run).toContain('gh release upload "v$VERSION" release-android/*.apk release-android/SHA256SUMS-android.txt --repo "${{ github.repository }}" --clobber');
    const main = parse(readFileSync(new URL("../.github/workflows/openbot-windows-release.yml", import.meta.url), "utf8"));
    expect(main.concurrency).toEqual(workflow.concurrency);
    expect(main.jobs.package.if).toContain("refs/heads/main");
    expect(main.jobs.package.steps.at(-1).run).toContain("node scripts/windows-release.mjs publish release");
    expect(workflow.jobs.package.steps.find((s: { name?: string }) => s.name === "Verify updater metadata matches the installer")?.run).toBe("node scripts/windows-release.mjs validate release");
  });
  it("keeps the resource, browser, server and fork updater checks", () => {
    const steps = workflow.jobs.package.steps as Array<{ name?: string; run?: string }>;
    expect(steps.some(step => step.run?.includes("smoke-browser-bundle.mjs"))).toBe(true);
    expect(steps.some(step => step.run?.includes("smoke-packaged-server.mjs"))).toBe(true);
    expect(steps.some(step => step.name === "start the packaged server")).toBe(true);
    expect(steps.find(step => step.name === "Verify Windows shared desktop and credential safety")?.run).toContain("server/phone-secret.test.ts");
    const verify = steps.find(step => step.name === "verify the packaged tree")!.run!;
    expect(verify).toContain("repo: OpenBot"); expect(verify).toContain("owner: TrashCan-Design");
    expect(verify).toContain("publisherName");
  });
  it("uploads the exe, updater metadata, checksum and exact source commit together", () => {
    const artifact = workflow.jobs.package.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/upload-artifact@"));
    for (const path of ["release/*.exe", "release/*.exe.blockmap", "release/latest.yml", "release/SHA256SUMS.txt", "release/SOURCE_COMMIT.txt"]) expect(artifact.with.path).toContain(path);
    const record = workflow.jobs.package.steps.find((step: { name?: string }) => step.name === "Record installer checksums and source");
    expect(record.run).toContain("cd release\nsha256sum *.exe");
  });
  it("builds and uploads Android APK artifacts", () => {
    expect(workflow.jobs.android["runs-on"]).toBe("ubuntu-latest");
    expect(workflow.jobs.android.steps[0].with).toEqual({ ref: "${{ inputs.ref || github.sha }}", "persist-credentials": false });
    const javaStep = workflow.jobs.android.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/setup-java@"));
    expect(javaStep?.with).toEqual({ distribution: "temurin", "java-version": "17" });
    expect(workflow.jobs.android.steps.some((step: { run?: string }) => step.run?.includes(":app:assemblePreview"))).toBe(true);
    expect(workflow.jobs.android.steps.some((step: { run?: string }) => step.run?.includes(":app:assembleRelease"))).toBe(true);
    const prepareStep = workflow.jobs.android.steps.find((step: { name?: string }) => step.name === "Prepare Android release artifacts");
    expect(prepareStep?.run).toContain("sha256sum *.apk > SHA256SUMS-android.txt");
    expect(prepareStep?.run).toContain("git rev-parse HEAD > SOURCE_COMMIT.txt");
    const sdkStep = workflow.jobs.android.steps.find((step: { name?: string }) => step.name === "Set up Android SDK");
    expect(sdkStep?.shell).toBe("bash");
    expect(sdkStep?.run).toContain("env --default-signal=PIPE yes");
    const artifact = workflow.jobs.android.steps.find((step: { uses?: string; with?: { name?: string } }) => step.uses?.startsWith("actions/upload-artifact@") && step.with?.name === "android-apk");
    expect(artifact.with.name).toBe("android-apk");
    for (const path of ["release-android/*.apk", "release-android/SHA256SUMS-android.txt", "release-android/SOURCE_COMMIT.txt"]) {
      expect(artifact.with.path).toContain(path);
    }
  });
  it.skipIf(process.platform !== "linux").each([
    [0, 0, 0, false],
    [17, 0, 17, false],
    [0, 19, 19, false],
    [0, 0, 0, true],
    [17, 0, 17, true],
    [0, 19, 19, true],
  ])("checks SDK license %s and package %s exits as %s with ignored SIGPIPE %s", (licenseStatus, installStatus, expectedStatus, ignoredSigpipe) => {
    const directory = mkdtempSync(join(tmpdir(), "openbot-sdk-workflow-"));
    try {
      const sdk = join(directory, "Android SDK");
      const bin = join(sdk, "cmdline-tools", "latest", "bin");
      mkdirSync(bin, { recursive: true });
      const log = join(directory, "sdk.log");
      writeFileSync(join(bin, "sdkmanager"), [
        "#!/bin/bash",
        'printf "%s\\n" "$@" >> "$MOCK_SDK_LOG"',
        'case "$*" in *--licenses*) head -n 1 >/dev/null; exit "$MOCK_LICENSE_STATUS";; esac',
        'exit "$MOCK_INSTALL_STATUS"',
        "",
      ].join("\n"), { mode: 0o755 });
      const step = workflow.jobs.android.steps.find((step: { name?: string }) => step.name === "Set up Android SDK");
      const args = ignoredSigpipe
        ? ["-c", 'trap "" PIPE; exec bash -c "$1"', "sdk-workflow", step.run]
        : ["-c", step.run];
      const result = spawnSync("bash", args, {
        env: { ...process.env, ANDROID_HOME: sdk, MOCK_SDK_LOG: log, MOCK_LICENSE_STATUS: String(licenseStatus), MOCK_INSTALL_STATUS: String(installStatus) },
        encoding: "utf8", timeout: 5_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(expectedStatus);
      const calls = readFileSync(log, "utf8");
      expect(calls).toContain(`--sdk_root=${sdk}`);
      if (licenseStatus === 0) {
        for (const dependency of ["platform-tools", "platforms;android-37.0", "build-tools;37.0.0"]) expect(calls).toContain(dependency);
      } else {
        expect(calls).not.toContain("--install");
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("requires Android unit tests before assembling release artifacts", () => {
    const steps = workflow.jobs.android.steps as Array<{ name?: string; run?: string }>;
    const unit = steps.find(step => step.name === "Run unit tests")!;
    expect(unit.run).toContain("./gradlew :core:test :app:testDebugUnitTest --no-daemon --max-workers=2");
    expect(unit.run).not.toMatch(/\|\|\s*true|continue-on-error/);
    expect(steps.indexOf(unit)).toBeLessThan(steps.findIndex(step => step.name === "Assemble APKs"));
  });
});
