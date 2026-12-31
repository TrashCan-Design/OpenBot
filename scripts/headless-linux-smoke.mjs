import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function freePorts() {
  const sockets = [createServer(), createServer()];
  try {
    for (const socket of sockets) {
      socket.listen(0, "127.0.0.1");
      await once(socket, "listening");
    }
    return sockets.map(socket => String(socket.address().port));
  } finally {
    await Promise.all(sockets.filter(socket => socket.listening).map(socket => new Promise(resolve => socket.close(resolve))));
  }
}

async function checkServer(root, home, version) {
  const [port, webhook] = await freePorts();
  const staticDir = join(root, "dist");
  const server = join(root, "dist-server");
  const probe = join(home, "probe.mjs");
  writeFileSync(probe, `
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
registerHooks({
  resolve(name, context, next) {
    if (name.includes("@duckdb/")) process.exit(77);
    return next(name, context);
  }
});
const { SPAWNED_PROXIES } = await import(pathToFileURL(process.argv[2]));
if (!Object.values(SPAWNED_PROXIES).every(path => existsSync(path))) throw new Error("Missing proxy");
await import(pathToFileURL(process.argv[3]));
`);
  const child = spawn(process.execPath, ["--no-global-search-paths", probe, join(server, "proxy-paths.js"), join(server, "index.js")], {
    cwd: home,
    env: {
      PATH: join(home, "bin"), HOME: home, USERPROFILE: home, OPENBOT_DATA_DIR: join(home, "data"),
      OMB_TEST_SEALED_PATH: "1", TMPDIR: home,
      OPENBOT_PORT: port, OPENBOT_WEBHOOK_PORT: webhook, OPENBOT_STATIC_DIR: staticDir,
      OPENBOT_SKILLS_DIR: join(root, "skills"), OPENBOT_LIGHTWEIGHT: "1", OMB_AI_CHECKS: "0",
    },
    stdio: "ignore",
  });
  const exited = once(child, "close");
  const get = path => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000), redirect: "error" });
  try {
    const deadline = Date.now() + 45_000;
    while (true) {
      if (child.exitCode !== null || child.signalCode) throw new Error(`Headless process exited during startup (${child.exitCode ?? child.signalCode})`);
      if (Date.now() > deadline) throw new Error("Headless startup timed out");
      const health = await get("/api/health").catch(() => null);
      if (health?.ok) break;
      await delay(150);
    }
    const info = await get("/.well-known/openmausbot/environment");
    if (!info.ok || (await info.json()).version !== version) throw new Error("Unexpected running version");
    const html = await get("/");
    const index = readFileSync(join(staticDir, "index.html"), "utf8");
    if (!html.ok || (await html.text()) !== index) throw new Error("Packaged UI was not served");
    const assets = [...index.matchAll(/(?:src|href)="(\/assets\/[\w./-]+)"/g)].map(match => match[1]);
    if (!assets.some(path => path.endsWith(".js"))) throw new Error("Missing UI entry script");
    for (const path of assets) {
      if (path.includes("..")) throw new Error("Invalid UI asset path");
      const response = await get(path);
      if (!response.ok || !readFileSync(join(staticDir, path)).equals(Buffer.from(await response.arrayBuffer()))) {
        throw new Error(`UI asset did not match: ${path}`);
      }
    }
    const search = await get("/api/search?q=linux-archive-smoke");
    if (!search.ok || !Array.isArray((await search.json()).hits)) throw new Error("Search worker unavailable");
    if (child.exitCode !== null) throw new Error("Headless process stopped");
  } finally {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

async function removeFixture(root) {
  const remove = () => rm(root, { recursive: true, force: true, maxRetries: 3 });
  try {
    await remove();
  } catch (error) {
    if (error.code !== "EACCES") throw error;
    execFileSync("chmod", ["-R", "u+rwX", "--", root]);
    await remove();
  }
}

export async function smokeArchive(archive, version) {
  const root = mkdtempSync(join(tmpdir(), "openbot-archive-"));
  try {
    for (let path = root; ; path = dirname(path)) {
      if (existsSync(join(path, "node_modules"))) throw new Error(`Dependencies visible from ${path}`);
      if (path === dirname(path)) break;
    }
    execFileSync("tar", ["-xzf", archive, "--no-same-owner", "-C", root]);
    const home = join(root, "isolated-home");
    mkdirSync(home, { mode: 0o700 });
    await checkServer(root, home, version);
  } finally {
    await removeFixture(root);
  }
}
