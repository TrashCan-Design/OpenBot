import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prepareCloudflared } from "./prepare-cloudflared.mjs";
import { stageBrowserTarget } from "./prepare-browser.mjs";
import { stageDuckdb, targetsFor } from "./prepare-duckdb.mjs";
import { validateWindowsBundle } from "./windows-release.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";

if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Run on Linux x64 with 32-bit and 64-bit Wine, unzip and an X display");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--pilot" || !args[1])) throw new Error("Usage: package-windows-cross.mjs [--pilot <Linux AGY binary>]");
const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", ELECTRON_BUILDER_COMPRESSION_LEVEL: "3" };
const run = (command, ...args) => execFileSync(command, args, { cwd: root, stdio: "inherit", env });

for (const task of ["build", "build:server", "build:companion", "build:updater"]) run("pnpm", task);
run(process.execPath, "scripts/prepare-android-tools.mjs", "--cross-windows");
await prepareCloudflared({ root, platform: "win32", arch: "x64" });
await stageBrowserTarget(root, "win32-x64");
await stageDuckdb({ root, targets: targetsFor("win32") });
run(process.execPath, "scripts/prepare-cua-win.mjs", "--cross-windows");
if (args.length) {
  const { packagePilot } = await import("./package-windows-pilot.mjs");
  await packagePilot(args[1]);
} else {
  run("pnpm", "exec", "electron-builder", "--win", "nsis", "--x64", "--publish", "never", "-c.npmRebuild=false");
  const bundle = validateWindowsBundle(join(root, "release"), version);
  console.log(bundle.sha256 + "  " + bundle.exe);
}
