import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { evaluate } from "./testing/github-expression.ts";
import { publishHeadless } from "./headless-linux-publish.mjs";
import { smokeArchive } from "./headless-linux-smoke.mjs";
import { CHECKSUMS, READY, REPOSITORY, RUNNER, SERVER, metadata, packServer, verifyRunner } from "./package-headless.mjs";

const source = { version: "0.1.161", commit: "a".repeat(40), repository: REPOSITORY };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const temporary: string[] = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "openbot-headless-test-"));
  temporary.push(dir);
  return dir;
}
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const workflow = (name: string) => parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
describe("headless build and upload boundaries", () => {
  const windows = workflow("package-win");
  const linux = workflow("headless-linux");

  it("builds both artifacts read-only from one SHA and publishes only after the existing release", () => {
    const caller = windows.jobs.headless;
    const publish = windows.jobs["publish-headless"];
    expect(caller.uses).toBe("./.github/workflows/headless-linux.yml");
    expect(caller.permissions).toEqual({ contents: "read" });
    expect(linux.on).toEqual({ workflow_call: null });
    expect(linux.permissions).toEqual(caller.permissions);
    expect(linux.jobs.build["runs-on"]).toBe("ubuntu-24.04");
    const steps = linux.jobs.build.steps;
    expect(steps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false });
    const all = JSON.stringify(steps);
    for (const required of ["pnpm install --frozen-lockfile", "pnpm build", "pnpm build:server",
      "cargo test --locked", "cargo build --locked --release", "node scripts/package-headless.mjs build"]) {
      expect(all).toContain(required);
    }
    expect(all).not.toMatch(/build:duckdb|GH_TOKEN|gh release/);
    expect(steps.at(-1).with).toMatchObject({ name: "headless-linux-x86_64", "if-no-files-found": "error" });
    expect(publish.needs).toEqual(["publish", "headless"]);
    expect(publish.if).toBe(windows.jobs.publish.if);
    expect(publish.permissions).toEqual({ contents: "write" });
    expect(publish.steps[0].with).toEqual(steps[0].with);
    expect(publish.steps[2].with.name).toBe(steps.at(-1).with.name);
    expect(publish.steps.at(-1).run).toContain("scripts/headless-linux-publish.mjs");
    expect(JSON.stringify(publish.steps)).not.toMatch(/pnpm|cargo|--clobber/);
  });

  it("cannot publish from a release branch, manual invocation, other branch, pull request or fork", () => {
    for (const event_name of ["push", "workflow_dispatch", "pull_request"]) {
      for (const branch of ["codex/windows-installer", "release/0.1.161", "main", "feature"]) {
        for (const repository of [REPOSITORY, "other/OpenBot"]) {
          const context = { github: { event_name, ref: `refs/heads/${branch}`, repository, sha: source.commit } };
          expect(evaluate(windows.jobs["publish-headless"].if, context))
            .toBe(event_name === "push" && branch === "codex/windows-installer" && repository === REPOSITORY);
          if (event_name === "workflow_dispatch") {
            expect(evaluate(windows.jobs.headless.if, { ...context, inputs: { ref: "another-tag" } })).toBe(false);
          }
          if (event_name === "push" && windows.on.push.branches.includes(branch)) {
            expect(evaluate(windows.jobs.headless.if, context)).toBe(repository === REPOSITORY);
          }
        }
      }
    }
  });
});

function serverTree() {
  const root = scratch();
  function put(name: string, data = "fixture") {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  for (const name of ["LICENSE", "skills/probe/SKILL.md", "dist/index.html", "dist/assets/probe.js",
    "dist-server/openbot.js", "dist-server/message-search.worker.js", "dist-server/workspace-backup.worker.js",
    "dist-server/drivers/agents-proxy.js", "dist-server/mcp-server.js", "dist-server/model-catalog/models-dev.snapshot.json",
    "dist-server/drivers/pi-mcp-extension.ts", "dist-server/enterprise/LICENSE", "dist-server/enterprise/server/index.js",
    "dist-server/nested/extra.js"]) put(name);
  put("dist-server/proxy-paths.js", "export const SPAWNED_PROXIES = {};");
  put("dist-server/index.js", "import 'openbot-missing-package-fixture';");
  put("dist-server/package.json", JSON.stringify({ type: "module", version: source.version }));
  const archive = join(root, SERVER);
  return { root, put, archive, build: () => packServer(root, archive, source.version) };
}

describe.skipIf(process.platform !== "linux")("headless Linux archive", () => {
  it("retains nested runtime entries and skills, omits unrelated sources and detects a missing dependency in isolation", async () => {
    const { archive, put, build } = serverTree();
    put("node_modules/outside/index.js");
    put("dist-duckdb/node_modules/@duckdb/node-api/index.js");
    put(".env");
    build();
    const listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" });
    for (const file of ["dist/index.html", "dist-server/nested/extra.js", "dist-server/enterprise/LICENSE", "skills/probe/SKILL.md"]) {
      expect(listing).toContain(file);
    }
    expect(listing).not.toMatch(/node_modules|duckdb|\.env/);
    const hash = digest(readFileSync(archive));
    build();
    expect(digest(readFileSync(archive))).toBe(hash);
    await expect(smokeArchive(archive, source.version)).rejects.toThrow("exited during startup");
  });

  it("removes private read-only directories even when the server fails during startup", async () => {
    const { archive, put, build } = serverTree();
    put("dist-server/index.js", `
      import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const cache = join(process.env.HOME, "cache");
      mkdirSync(cache);
      writeFileSync(join(cache, "file"), "fixture");
      chmodSync(cache, 0o500);
      process.exit(42);
    `);
    build();
    await expect(smokeArchive(archive, source.version)).rejects.toThrow("exited during startup (42)");
  });

  it.each(["dist-server/enterprise/LICENSE", "dist-server/workspace-backup.worker.js", "dist-server/drivers/agents-proxy.js", "dist/index.html"])(
    "requires %s", file => {
      const { root, build } = serverTree();
      rmSync(join(root, file));
      expect(build).toThrow();
    },
  );

  it.each(["skills/probe/.env", "dist/node_modules/entry.js", "dist-server/native.node", "dist-server/duckdb/index.js"])(
    "refuses %s inside the deployed tree", file => {
      const { put, build } = serverTree();
      put(file);
      expect(build).toThrow("Unsupported release entry");
    },
  );

  it("rejects mismatched versions, file links and an incompatible runner", () => {
    const { root, archive, build } = serverTree();
    expect(() => packServer(root, archive, "0.1.162")).toThrow("Stale");
    symlinkSync(join(root, "LICENSE"), join(root, "skills/linked"));
    expect(build).toThrow("Unsupported release entry");
    expect(() => verifyRunner(join(root, "LICENSE"), source.version)).toThrow("ELF");
  });
});

function release() {
  const directory = scratch();
  writeFileSync(join(directory, SERVER), "server");
  writeFileSync(join(directory, RUNNER), "runner");
  for (const [name, contents] of Object.entries(metadata(directory, source))) writeFileSync(join(directory, name), contents);
  const ref = { ref: `refs/tags/v${source.version}`, object: { type: "commit", sha: source.commit } };
  const assets = [{ name: "latest.yml", size: 4, digest: "existing", state: "uploaded" }];
  const github = { tag_name: `v${source.version}`, draft: false, prerelease: false, assets };
  const uploads: string[][] = [];
  function gh(args: string[]) {
    if (args[0] === "api") {
      if (args[1] === `repos/${REPOSITORY}/git/ref/tags/v${source.version}`) return JSON.stringify(ref);
      if (args[1] === `repos/${REPOSITORY}/releases/tags/v${source.version}`) return JSON.stringify(github);
      throw new Error("Unexpected API operation");
    }
    expect(args.slice(0, 3)).toEqual(["release", "upload", `v${source.version}`]);
    expect(args.slice(-2)).toEqual(["--repo", REPOSITORY]);
    expect(args).not.toContain("--clobber");
    const files = args.slice(3, -2);
    uploads.push(files.map(file => basename(file)));
    for (const file of files) {
      const bytes = readFileSync(file);
      assets.push({ name: basename(file), size: bytes.length, digest: `sha256:${digest(bytes)}`, state: "uploaded" });
    }
    return "";
  }
  const options = { directory, ...source, gh };
  return { directory, options, ref, github, uploads, publish: () => publishHeadless(options) };
}

describe("verified Linux publication", () => {
  it("verifies both payloads before the manifest, and a rerun writes nothing", () => {
    const f = release();
    f.publish();
    expect(f.uploads).toEqual([[SERVER, RUNNER, CHECKSUMS], [READY]]);
    const manifest = JSON.parse(readFileSync(join(f.directory, READY), "utf8"));
    expect(manifest).toMatchObject({ ...source, schema: 1, protocol: 1, arch: "x86_64", os: "linux", ready: true, nodeMajor: 24,
      runnerRequires: ["tailscale0", "/usr/bin/bwrap", "agy"] });
    const sums = [SERVER, RUNNER].map(name => {
      const bytes = readFileSync(join(f.directory, name));
      expect(manifest.assets[name]).toEqual({ size: bytes.length, sha256: digest(bytes) });
      return `${digest(bytes)}  ${name}\n`;
    });
    expect(readFileSync(join(f.directory, CHECKSUMS), "utf8")).toBe(sums.join(""));
    f.publish();
    expect(f.uploads).toHaveLength(2);
  });

  it.each([SERVER, RUNNER, CHECKSUMS, READY])("rejects missing or damaged %s before uploading", name => {
    const f = release();
    writeFileSync(join(f.directory, name), "stale");
    expect(f.publish).toThrow();
    rmSync(join(f.directory, name));
    expect(f.publish).toThrow();
    expect(f.uploads).toEqual([]);
  });

  it("rejects a moved tag, fork, draft, prerelease or wrong source before writing", () => {
    const f = release();
    for (const override of [{ commit: "b".repeat(40) }, { repository: "other/OpenBot" }, { version: "0.1.162" }]) {
      expect(() => publishHeadless({ ...f.options, ...override })).toThrow();
    }
    f.github.draft = true;
    expect(f.publish).toThrow();
    f.github.draft = false;
    f.github.prerelease = true;
    expect(f.publish).toThrow();
    f.github.prerelease = false;
    f.ref.object.sha = "c".repeat(40);
    expect(f.publish).toThrow();
    expect(f.uploads).toEqual([]);
  });

  it("resumes an interrupted upload without replacing the surviving file", () => {
    const f = release();
    f.publish();
    f.github.assets.splice(2);
    f.uploads.length = 0;
    f.publish();
    expect(f.uploads).toEqual([[RUNNER, CHECKSUMS], [READY]]);
  });

  it.each(["wrong digest", "missing runner", "moving tag"])("withholds readiness after a %s", fault => {
    const f = release();
    const gh = (args: string[]) => {
      const result = f.options.gh(args);
      if (args[0] === "release") {
        if (fault === "wrong digest") f.github.assets[1].digest = "wrong";
        if (fault === "missing runner") f.github.assets.splice(2, 1);
        if (fault === "moving tag") f.ref.object.sha = "b".repeat(40);
      }
      return result;
    };
    expect(() => publishHeadless({ ...f.options, gh })).toThrow();
    expect(f.uploads).toEqual([[SERVER, RUNNER, CHECKSUMS]]);
  });
});
