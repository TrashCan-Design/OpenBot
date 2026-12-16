import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { workspacePreparationDockerfile } from "./container-workspace.ts";

const run = promisify(execFile);

it.skipIf(process.platform !== "linux")("preserves private browser roots while desktop apps remain durable across preparation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openbot-private-workspace-")), home = join(directory, "home"), workspace = join(directory, "workspace");
  try {
    const profile = join(home, ".local/share/openbot-qute/bot/context"), app = join(home, ".local/share/example");
    await mkdir(profile, { recursive: true }); await mkdir(app, { recursive: true });
    await writeFile(join(profile, "private"), "authentication"); await writeFile(join(app, "settings"), "desktop");
    const script = [...workspacePreparationDockerfile(workspace).matchAll(/^      '(.*)' \\$/gm)].map(match => match[1].replaceAll("\\\\", "\\")).join("\n");
    const file = join(directory, "prepare.sh"); await writeFile(file, script);
    await run("/bin/sh", [file], { env: { ...process.env, HOME: home } });
    await run("/bin/sh", [file], { env: { ...process.env, HOME: home } });
    expect((await lstat(join(home, ".local"))).isSymbolicLink()).toBe(false);
    expect((await lstat(join(home, ".local/share"))).isSymbolicLink()).toBe(false);
    expect(await readFile(join(profile, "private"), "utf8")).toBe("authentication");
    expect((await lstat(app)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(workspace, ".desktop-apps/local/share/example/settings"), "utf8")).toBe("desktop");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
