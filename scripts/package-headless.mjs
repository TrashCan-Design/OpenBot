import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { smokeArchive } from "./headless-linux-smoke.mjs";

export const REPOSITORY = "TrashCan-Design/OpenBot";
export const SERVER = "openbot-server-linux.tar.gz";
export const RUNNER = "agy-server-linux-x86_64";
export const CHECKSUMS = "SHA256SUMS-headless.txt";
export const READY = "openbot-headless.json";
const PROTOCOL = 1;
const BUNDLE = ["LICENSE", "dist", "dist-server", "skills"];
const ENTRIES = [
  "dist/index.html", "dist-server/package.json", "dist-server/index.js", "dist-server/openbot.js",
  "dist-server/message-search.worker.js", "dist-server/workspace-backup.worker.js",
  "dist-server/proxy-paths.js", "dist-server/drivers/agents-proxy.js", "dist-server/mcp-server.js",
  "dist-server/model-catalog/models-dev.snapshot.json", "dist-server/drivers/pi-mcp-extension.ts",
];

function file(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Missing or empty release file: ${path}`);
  return readFileSync(path);
}

function inspect(path, name) {
  const stat = lstatSync(path);
  if (/^(?:node_modules|@duckdb|duckdb|\.env(?:\..*)?|\.git)$|\.(?:node|pem|key)$/i.test(name)
    || name.includes("\\") || /\p{Cc}/u.test(name) || !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))) {
    throw new Error(`Unsupported release entry: ${path}`);
  }
  if (stat.isDirectory()) for (const child of readdirSync(path)) inspect(join(path, child), child);
}

export function packServer(root, archive, version) {
  for (const name of BUNDLE) inspect(join(root, name), name);
  for (const name of ENTRIES) file(join(root, name));
  const meta = JSON.parse(file(join(root, "dist-server/package.json")));
  if (meta.version !== version || meta.type !== "module") throw new Error("Stale or incompatible server bundle");
  if (!readdirSync(join(root, "skills")).some(name => existsSync(join(root, "skills", name, "SKILL.md")))) {
    throw new Error("Missing bundled skills");
  }
  if (existsSync(join(root, "enterprise/server/index.ts")) || existsSync(join(root, "dist-server/enterprise"))) {
    file(join(root, "dist-server/enterprise/server/index.js"));
    file(join(root, "dist-server/enterprise/LICENSE"));
  }
  execFileSync("tar", [
    "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--mode=u+rwX,go+rX,go-w",
    "-czf", resolve(archive), "-C", root, ...BUNDLE,
  ]);
}

export function describeFile(path) {
  const bytes = file(path);
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function metadata(directory, { version, commit, repository }) {
  if (repository !== REPOSITORY || !/^[a-f0-9]{40}$/.test(commit ?? "") ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version ?? "")) {
    throw new Error("Invalid source repository, version or commit");
  }
  const assets = Object.fromEntries([SERVER, RUNNER].map(name => [name, describeFile(join(directory, name))]));
  const manifest = {
    schema: 1, ready: true, repository, version, tag: `v${version}`, commit, protocol: PROTOCOL,
    os: "linux", arch: "x86_64", buildImage: "ubuntu-24.04", nodeMajor: 24,
    runnerRequires: ["tailscale0", "/usr/bin/bwrap", "agy"], assets,
  };
  return {
    [CHECKSUMS]: Object.entries(assets).map(([name, asset]) => `${asset.sha256}  ${name}\n`).join(""),
    [READY]: JSON.stringify(manifest, null, 2) + "\n",
  };
}

export function verifyRunner(binary, version) {
  const header = file(binary);
  if (header.length < 64 || header.readUInt32BE(0) !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 ||
    header.readUInt16LE(18) !== 62) throw new Error("Expected a Linux x86-64 ELF executable");
  for (const [flag, expected] of [["--version", `agy-server ${version}`], ["--protocol-version", String(PROTOCOL)]]) {
    const actual = execFileSync(binary, [flag], { encoding: "utf8", timeout: 5000, maxBuffer: 1024, env: {} }).trim();
    if (actual !== expected) throw new Error(`Incompatible AGY service ${flag}: ${actual}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [operation, output] = process.argv.slice(2);
  if (operation !== "build" || !output) throw new Error("Usage: node scripts/package-headless.mjs build <new output directory>");
  if (process.platform !== "linux" || process.arch !== "x64" || !process.version.startsWith("v24.")) {
    throw new Error("Build on x86-64 Linux with Node 24");
  }
  const root = process.cwd();
  const version = JSON.parse(file(join(root, "package.json"))).version;
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw new Error("Checkout does not match the workflow commit");
  const directory = resolve(output);
  mkdirSync(directory);
  const binary = join(directory, RUNNER);
  copyFileSync(join(root, "tools/agy-server/target/release/agy-server"), binary);
  verifyRunner(binary, version);
  const archive = join(directory, SERVER);
  packServer(root, archive, version);
  await smokeArchive(archive, version);
  const files = metadata(directory, { version, commit, repository: process.env.GITHUB_REPOSITORY ?? REPOSITORY });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(directory, name), body);
}
