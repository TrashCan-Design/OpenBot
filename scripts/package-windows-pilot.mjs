import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractFile } from "@electron/asar";
import { parse } from "yaml";
import { bundledPilot, pilotManifest } from "../electron/setup-pilot.mjs";
import { scriptPayload } from "../electron/setup-bot-ssh.mjs";
import { smokeArchive } from "./headless-linux-smoke.mjs";
import { describeFile, packServer, RUNNER, SERVER, verifyRunner } from "./package-headless.mjs";

export async function packagePilot(runner, output) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const destination = resolve(output ?? join(root, "release", version + "-pilot"));
  const scratch = mkdtempSync(join(tmpdir(), "openbot-pilot-"));
  try {
    const binary = join(scratch, RUNNER);
    const archive = join(scratch, SERVER);
    copyFileSync(runner, binary);
    verifyRunner(binary, version);
    packServer(root, archive, version);
    await smokeArchive(archive, version);
    const manifest = pilotManifest(scratch, version);
    const digest = createHash("sha256").update(manifest).digest("hex");
    const config = parse(readFileSync(join(root, "electron-builder.yml"), "utf8"));
    const exe = `OpenBot-Pilot-${version}-setup.exe`;
    config.appId += ".pilot";
    config.productName = "OpenBot Pilot";
    config.extraMetadata = { name: "openbot-pilot", openbotPilot: digest };
    config.protocols = [];
    config.publish = null;
    config.npmRebuild = false;
    config.directories.output = join(scratch, "windows");
    config.nsis.shortcutName = config.productName;
    config.nsis.artifactName = exe;
    for (const name of [SERVER, RUNNER]) config.extraResources.push({ from: join(scratch, name), to: "linux-pilot/" + name });
    const path = join(scratch, "pilot.json");
    writeFileSync(path, JSON.stringify(config));
    execFileSync("pnpm", ["exec", "electron-builder", "--config", path, "--win", "nsis", "--x64", "--publish", "never"], {
      cwd: root, stdio: "inherit", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", ELECTRON_BUILDER_COMPRESSION_LEVEL: "3" },
    });
    const resources = join(config.directories.output, "win-unpacked", "resources");
    const asar = join(resources, "app.asar");
    const metadata = JSON.parse(extractFile(asar, "package.json").toString());
    if (bundledPilot(metadata, resources)?.pin.manifest !== digest) throw new Error("Test installer identity mismatch");
    scriptPayload(url => extractFile(asar, "deploy/always-on/" + url.pathname.split("/").at(-1)).toString());
    const installer = join(config.directories.output, exe);
    execFileSync("7z", ["t", installer], { stdio: "inherit" });
    mkdirSync(destination, { recursive: true });
    copyFileSync(installer, join(destination, exe));
    for (const name of [SERVER, RUNNER]) copyFileSync(join(scratch, name), join(destination, name));
    writeFileSync(join(destination, "pilot.json"), manifest);
    const checksums = [exe, SERVER, RUNNER, "pilot.json"].map(name => describeFile(join(destination, name)).sha256 + "  " + name);
    writeFileSync(join(destination, "SHA256SUMS.txt"), checksums.join("\n") + "\n");
    console.log(destination, checksums);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
