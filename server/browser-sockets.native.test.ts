import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { agentBrowserIntegration, browserDaemonFile, browserProfileDirectory, browserRestoreKey, browserSessionId, closeBrowserSession, prepareBrowserSessionState, runningBrowserSessionNames } from "./browser-engine.ts";
import { browserRuntimeEnv } from "./browser-runtime.ts";
import { browserSocketDirectory, shortBrowserSocketDirectory } from "./browser-sockets.ts";
import { memberAudience } from "./audience.ts";
import { audienceBrowserSuffix } from "./browser/audience.ts";

const binary = process.env.OMB_BROWSER_SOCKET_NATIVE_BINARY;
const chrome = process.env.OMB_BROWSER_SOCKET_NATIVE_CHROME;
const execute = promisify(execFile);

it.runIf(process.platform === "linux" && Boolean(binary && chrome))("keeps a deep-home member's native browser sign-in across close and restart, with private peers and legacy cleanup", async () => {
  const root = mkdtempSync("/tmp/omb-browser-native-");
  const home = join(root, "team"), dataDir = join(home, "data");
  mkdirSync(home, { mode: 0o700 });
  const sessionFor = (member: string) => browserSessionId("", "p".repeat(40) + audienceBrowserSuffix(memberAudience(member)));
  const session = sessionFor("ada");
  const source = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, XDG_RUNTIME_DIR: undefined, AGENT_BROWSER_EXECUTABLE_PATH: chrome };
  const key = randomBytes(32).toString("hex");
  const environments: NodeJS.ProcessEnv[] = [];
  const integration = async (name: string) => {
    const spec = agentBrowserIntegration({ binaryPath: binary!, session: name, encryptionKey: key, env: source, dataDir });
    const env = browserRuntimeEnv(spec.env);
    delete env.AGENT_BROWSER_PROXY;
    delete env.AGENT_BROWSER_PROXY_BYPASS;
    env.AGENT_BROWSER_ARGS = "--no-sandbox\n--disable-dev-shm-usage";
    environments.push(env);
    await prepareBrowserSessionState(binary!, name, { env });
    return env;
  };
  const run = async (env: NodeJS.ProcessEnv, args: string[]) => {
    const result = await execute(binary!, [...args, "--json", "--no-webmcp"], { env, timeout: 30_000, maxBuffer: 1_048_576 });
    const parsed = JSON.parse(result.stdout);
    expect(parsed.success, result.stdout + result.stderr).toBe(true);
    return parsed.data;
  };
  const site = createServer((request, response) => {
    if (request.url === "/sign-in") response.setHeader("set-cookie", "omb_member=ada; Path=/; Max-Age=3600");
    response.setHeader("content-type", "text/html");
    response.end("<title>Private browser socket fixture</title><p>Fixture</p>");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  try {
    const member = await integration(session);
    expect(member.AGENT_BROWSER_SESSION).toBe(session);
    expect(member.AGENT_BROWSER_RESTORE).toBe(browserRestoreKey(session));
    expect(member.AGENT_BROWSER_PROFILE).toBe(browserProfileDirectory(session, dataDir));
    expect(Buffer.byteLength(join(browserSocketDirectory(member), `${session}.sock`))).toBeLessThanOrEqual(103);
    await run(member, ["open", `${url}/sign-in`]);
    expect((await run(member, ["eval", "document.cookie"])).result).toContain("omb_member=ada");
    expect(await closeBrowserSession(binary!, member)).toBe(true);
    await run(member, ["open", `${url}/read`]);
    expect((await run(member, ["eval", "document.cookie"])).result).toContain("omb_member=ada");

    const peer = await integration(sessionFor("bea"));
    await run(peer, ["open", `${url}/read`]);
    expect((await run(peer, ["eval", "document.cookie"])).result).not.toContain("omb_member=ada");

    const legacy = await integration("bot-legacy");
    expect(legacy.AGENT_BROWSER_SOCKET_DIR).toBeUndefined();
    await run(legacy, ["open", `${url}/read`]);
    expect(await runningBrowserSessionNames(binary!, member)).toEqual(expect.arrayContaining([session, peer.AGENT_BROWSER_SESSION, "bot-legacy"]));
    expect(browserDaemonFile(legacy, ".pid")).toContain(join(home, ".agent-browser"));
    expect(await closeBrowserSession(binary!, { ...member, AGENT_BROWSER_SESSION: "bot-legacy" })).toBe(true);
    expect(await runningBrowserSessionNames(binary!, member)).not.toContain("bot-legacy");
  } finally {
    let closed = true;
    for (const env of environments) closed = await closeBrowserSession(binary!, env) && closed;
    site.closeAllConnections();
    await new Promise<void>((resolve) => site.close(() => resolve()));
    if (closed) {
      rmSync(shortBrowserSocketDirectory(source), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
    expect(closed, "the fixture's native browsers closed").toBe(true);
  }
}, 120_000);
