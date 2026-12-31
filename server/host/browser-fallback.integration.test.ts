import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { BrowserSpawnSpec } from "../browser-runtime.ts";
import type { DualBrowserContext } from "./dual-browser.ts";

const requested = process.env.OPENBOT_BROWSER_FALLBACK_SMOKE === "1";
const run = promisify(execFile);
const command = async (args: string[], timeout = 10000) => (await run("/usr/bin/docker", args, { timeout, maxBuffer: 1024 * 1024 })).stdout;
function required(name: string): string { const value = process.env[name]?.trim(); if (!value) throw new Error(`Requested browser fallback integration requires ${name}.`); return value; }
function text(result: unknown): string {
  const answer = result as { isError?: boolean; content?: { type?: string; text?: string }[] };
  if (answer.isError) throw new Error(`Actual browser call failed: ${JSON.stringify(answer)}`);
  return answer.content?.filter(part => part.type === "text").map(part => part.text ?? "").join("\n") ?? "";
}
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const resourcesGone = `import os,sys,json
proxy,records=sys.argv[1:]
for name in os.listdir('/proc'):
 if not name.isdecimal(): continue
 try:
  parts=open('/proc/'+name+'/cmdline','rb').read().split(bytes([0]))[:-1]
  if b'-c' in parts and parts[parts.index(b'-c')+1]==proxy.encode(): raise RuntimeError('private egress proxy survived retirement')
 except FileNotFoundError: pass
for saved in json.loads(records):
 try: fields=open('/proc/'+str(saved['pid'])+'/stat').read().rsplit(')',1)[1].split()
 except FileNotFoundError: continue
 if fields[0] not in ['Z','X'] and fields[19]==saved['start']: raise RuntimeError('acknowledged Qutebrowser process survived retirement')
print('owned processes retired')`;

async function fallbackJourney() {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Requested browser fallback integration requires Linux x64.");
  const controller = required("OPENBOT_NATIVE_PROVIDER_CONTROLLER_BIN"), resources = required("OPENBOT_BROWSER_FALLBACK_RESOURCES"), imageName = required("OPENBOT_NATIVE_PROVIDER_IMAGE"), fullChrome = required("OPENBOT_BROWSER_FALLBACK_CHROME_BIN"), fullChromeSha256 = required("OPENBOT_BROWSER_FALLBACK_CHROME_SHA256");
  const directory = await mkdtemp("/tmp/openbot-fallback-integration-"); await chmod(directory, 0o700);
  const saved = Object.fromEntries(["HOME", "OMB_DATA_DIR", "OPENBOT_AGENT_BROWSER_PATH", "OPENBOT_RESOURCES_PATH", "OMB_RESOURCES_PATH", "OPENBOT_BROWSER_ENGINE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"].map(name => [name, process.env[name]]));
  for (const name of ["home", "config", "cache", "run"]) await mkdir(join(directory, name), { mode: 0o700 });
  Object.assign(process.env, { HOME: join(directory, "home"), OMB_DATA_DIR: directory, OPENBOT_AGENT_BROWSER_PATH: controller, OPENBOT_RESOURCES_PATH: resources, OMB_RESOURCES_PATH: resources, XDG_CONFIG_HOME: join(directory, "config"), XDG_CACHE_HOME: join(directory, "cache"), XDG_RUNTIME_DIR: join(directory, "run") });
  delete process.env.OPENBOT_BROWSER_ENGINE;
  let guestId: string | undefined, stopObservation = false;
  let observation: Promise<void> | undefined, noticeResponse: ServerResponse | undefined;
  let host: ReturnType<typeof import("./dual-browser.ts").createDualBrowserHost> | undefined;
  let legacy: import("../browser-runtime.ts").BrowserRuntime | undefined;
  let chrome: import("../browser/engines.ts").ChromeEngine | undefined;
  let gate: Awaited<ReturnType<typeof import("../browser/egress/gate.ts").openGate>> | undefined;
  const noticeEntered = signal(), allowDelivery = signal(), delivered = signal();
  let notices = 0, plans = 0, admissions = 0, pageRequests = 0, mutations = 0;
  const released: number[] = [], records = new Map<string, { generation: string; pid: number; start: string }>();
  const server = createServer((request, response) => {
    if (request.url === "/events") { noticeResponse = response; response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }); response.flushHeaders(); return; }
    if (request.url === "/mutation" && request.method === "POST") { mutations++; response.end("confirmed"); return; }
    pageRequests++;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end('<!doctype html><html><head><title>Fallback fixture</title></head><body><button onclick="fetch(\'/mutation\',{method:\'POST\'}).then(r=>r.text()).then(t=>document.getElementById(\'result\').textContent=t)">Confirm once</button><p id="result">waiting</p></body></html>');
  });
  const sinkAbort = new AbortController();
  let sink: Promise<void> | undefined;
  let phase = "prerequisites", failure: unknown;
  const cleanupErrors: unknown[] = [];
  const cleanup = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { cleanupErrors.push(error); } };
  try {
    const [{ createNativeBrowserProvider, qutebrowserGuestPrograms, approvedNativeController }, { createDualBrowserHost }, { BrowserRuntime }, { ChromeEngine, RuntimeRouter, CHROME_ENGINE }, { perBotLocalVmTarget, containerRunArgs, IMAGE }, { browserBundlePaths, browserBundleSpec }, { openGate }, { prepareLocalBrowserProfile }] = await Promise.all([
      import("./native-browser.ts"), import("./dual-browser.ts"), import("../browser-runtime.ts"), import("../browser/engines.ts"), import("../container-computer.ts"), import("../browser-bundle-release.ts"), import("../browser/egress/gate.ts"), import("../vps-browser-profile.ts"),
    ]);
    expect(imageName).toBe(IMAGE); expect(approvedNativeController()).toBe(controller);
    expect(process.env.OMB_BROWSER_SANDBOX, "The acceptance fixture requires Chrome sandboxing.").not.toBe("0");
    const bundle = browserBundlePaths(join(resources, "browser-engine"), "linux-x64"), pin = browserBundleSpec("linux-x64");
    expect(controller).toBe(bundle.engine);
    expect(createHash("sha256").update(await readFile(bundle.chrome)).digest("hex")).toBe(pin.chrome.executableSha256);
    expect(fullChromeSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(createHash("sha256").update(await readFile(fullChrome)).digest("hex")).toBe(fullChromeSha256);
    expect(fullChrome).not.toMatch(/chrome-headless-shell/);
    expect(JSON.parse(await command(["image", "inspect", IMAGE]))).toHaveLength(1);
    const botId = `fallback-${randomUUID()}`, target = perBotLocalVmTarget(botId, directory);
    const context: DualBrowserContext = { botId, threadId: `fallback-${randomUUID()}`, session: `f${randomBytes(6).toString("hex")}`, dataDir: directory };
    await mkdir(target.workspaceDir, { recursive: true, mode: 0o700 }); await prepareLocalBrowserProfile(target.quteProfile!.source);
    guestId = (await command(containerRunArgs("docker", randomBytes(18).toString("base64url"), target), 30000)).trim();
    expect(guestId).toMatch(/^[a-f0-9]{64}$/);
    const inspect = JSON.parse(await command(["inspect", guestId]))[0]; expect(Object.keys(inspect.HostConfig.PortBindings ?? {})).toEqual([]); expect(inspect.Mounts).toHaveLength(2);
    await expect.poll(async () => { try { await command(["exec", "-u", "cua", guestId!, "env", "DISPLAY=:1", "xset", "q"]); return true; } catch { return false; } }, { timeout: 15000, interval: 200 }).toBe(true);
    // Qutebrowser 3.7.0 can keep running after config exceptions.
    await command(["exec", "-u", "0", guestId, "/opt/venv/bin/python", "-I", "-c", "from pathlib import Path; import sys; p=Path('/etc/qutebrowser/config.py'); p.write_text(p.read_text()+sys.argv[1])", "\nimport os,time; time.sleep(1); os.write(2,b'OpenBot isolated readiness fault\\n'); os._exit(70)\n"]);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Fallback fixture did not listen.");
    gate = await openGate({ refuseName: destination => destination.host === "example.com" && destination.port === address.port ? null : "fixture denied", resolve: async () => [{ address: "127.0.0.1", family: 4 }], decide: async destination => destination.host === "example.com" && destination.port === address.port ? null : "fixture denied" });
    sink = (async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/events`, { signal: sinkAbort.signal });
      if (!response.ok || !response.body) throw new Error("Synthetic user's SSE sink failed.");
      const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = "";
      try { for (;;) { const part = await reader.read(); if (part.done) break; pending += decoder.decode(part.value, { stream: true }); const boundary = pending.indexOf("\n\n"); if (boundary < 0) continue; const event = pending.slice(0, boundary); expect(event).toContain("event: browser-fallback"); const payload = JSON.parse(event.split("data: ")[1]!); expect(payload.threadId).toBe(context.threadId); expect(payload.message).toContain("three infrastructure attempts"); notices++; delivered.resolve(); return; } }
      finally { await reader.cancel(); }
    })();
    await expect.poll(() => Boolean(noticeResponse), { timeout: 5000 }).toBe(true);
    const owner = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"), ".openbot-owner");
    const cleaned = async () => {
      await expect(readFile(owner)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await command(["exec", guestId!, "/opt/venv/bin/python", "-I", "-c", resourcesGone, qutebrowserGuestPrograms.proxy, JSON.stringify([...records.values()])])).trim()).toBe("owned processes retired");
    };
    const current = () => { if (stopObservation) throw new Error("Fallback fixture retired."); };
    const provider = createNativeBrowserProvider({ cfg: {}, botComputer: () => "vm", localTarget: () => target, audienceOf: () => "team", obscuraCandidates: [], key32: randomBytes(32), egressPort: async () => gate!.port,
      guestCurrent: caller => { current(); expect(caller).toEqual(context); },
      guestAdmit: async (caller, check) => { check(); expect(caller).toEqual(context); expect(host!.state(context)?.quteFailures).toBe(admissions === 3 ? 0 : admissions); if (admissions) await cleaned(); admissions++; const number = admissions; return () => { released.push(number); }; },
    });
    legacy = new BrowserRuntime({ closeBrowser: async (session, _spec, guard) => { await host!.retireSession(session, guard); return true; } });
    chrome = new ChromeEngine({ dataDir: directory, host: "container", env: { ...process.env, OMB_CHROME_PATH: fullChrome }, egressPort: async () => gate!.port, egressNotice: () => null, idleMs: () => 60000 });
    const runtime = new RuntimeRouter(legacy, chrome);
    host = createDualBrowserHost({ provider, authority: () => current, closeViewers: () => {}, retire: (session, spec, guard) => legacy!.retireForEngineSwitch(session, spec, guard),
      notify: async (threadId, message) => { expect(threadId).toBe(context.threadId); await cleaned(); expect(admissions).toBe(3); expect(records.size).toBe(3); expect(released).toEqual([1, 2, 3]); noticeEntered.resolve(); await allowDelivery.promise; noticeResponse!.write(`event: browser-fallback\ndata: ${JSON.stringify({ threadId, message })}\n\n`); await delivered.promise; },
    });
    observation = (async () => { while (!stopObservation) { try { const record = JSON.parse(await readFile(owner, "utf8")); if (typeof record.generation === "string" && typeof record.pid === "number" && typeof record.start === "string") records.set(record.generation, record); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; } await new Promise(resolve => setTimeout(resolve, 10)); } })();
    const chromePlan = () => { expect(notices).toBe(1); expect(host!.state(context)).toMatchObject({ backend: "chrome", quteFailures: 0, pinned: true }); expect(admissions).toBe(4); plans++; return chrome!.spec(context.session, `bot:${botId}`); };
    phase = "three actual readiness failures";
    const preparing = host.prepare(context, { promptText: "show me the browser", watched: true, current, chrome: chromePlan });
    await Promise.race([noticeEntered.promise, preparing.then(spec => { throw new Error(`Browser preparation returned ${spec.env.AGENT_BROWSER_NAMESPACE ?? spec.command} before user-visible notice delivery.`); })]);
    expect(host.state(context)).toMatchObject({ backend: "qutebrowser", quteFailures: 3, pinned: true }); expect(plans).toBe(0); expect(pageRequests).toBe(0); expect(mutations).toBe(0); expect(chrome.service.profiles()).toHaveLength(0);
    const log = await readFile(join(dirname(owner), "browser.log"), "utf8"); expect(log).toContain("OpenBot isolated readiness fault");
    allowDelivery.resolve();
    await expect(preparing).resolves.toMatchObject({ env: { AGENT_BROWSER_NAMESPACE: "firefox" } });
    await sink;
    expect(plans).toBe(0);
    const spec: BrowserSpawnSpec = await host.prepare(context, { promptText: "use Chrome", watched: true, current, chrome: chromePlan });
    expect(spec.command).toBe(CHROME_ENGINE); expect(notices).toBe(1); await cleaned();
    phase = "approved Chrome and fresh references";
    const chromeVersion = (await run(fullChrome, ["--version"], { timeout: 10000 })).stdout;
    expect(chromeVersion).toContain(pin.chrome.version);
    const call = async (name: string, args: Record<string, unknown> = {}) => text(await runtime.agentRpc(context.session, spec, "tools/call", { name, arguments: args }, current));
    await call("agent_browser_open", { url: `http://example.com:${address.port}/page` });
    const snapshot = await call("agent_browser_snapshot");
    const reference = /button "Confirm once"[^\n]*\[ref=(e\d+)\]/.exec(snapshot)?.[1]; expect(reference, snapshot).toBeTruthy(); expect(mutations).toBe(0);
    await call("agent_browser_click", { ref: reference });
    await expect.poll(() => call("agent_browser_get_text", { selector: "#result" }), { timeout: 10000, interval: 100 }).toContain("confirmed"); expect(mutations).toBe(1);
    for (let index = 0; index < 2; index++) expect((await host.prepare(context, { promptText: "", watched: false, current, chrome: chromePlan })).command).toBe(CHROME_ENGINE);
    expect(admissions).toBe(4); expect(records.size).toBe(3); expect(notices).toBe(1); expect(plans).toBe(3); expect(mutations).toBe(1);
  } catch (error) { failure = new Error(`Actual three-failure fallback failed at ${phase}; attempts=${admissions}, acknowledged=${records.size}, notices=${notices}, Chrome plans=${plans}, mutations=${mutations}`, { cause: error }); }
  finally {
    allowDelivery.resolve(); delivered.resolve(); sinkAbort.abort(); noticeResponse?.end();
    await cleanup(async () => sink?.catch(error => { if ((error as Error).name !== "AbortError") throw error; }));
    await cleanup(async () => host?.closeAll()); await cleanup(async () => legacy?.closeAll()); await cleanup(async () => chrome?.close()); await cleanup(async () => gate?.close());
    stopObservation = true; await cleanup(async () => observation);
    server.closeAllConnections(); await cleanup(() => new Promise<void>(resolve => server.close(() => resolve())));
    if (guestId) await cleanup(() => command(["rm", "-f", guestId!], 15000));
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await cleanup(() => rm(directory, { recursive: true, force: true }));
  }
  if (failure || cleanupErrors.length) throw new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], "Actual fallback acceptance or owned cleanup failed.");
}

describe.skipIf(!requested)("actual three-attempt Qutebrowser fallback (set OPENBOT_BROWSER_FALLBACK_SMOKE=1 and explicit resources/controller/image/full-Chrome path+SHA256)", () => {
  it("retires three acknowledged failed native processes, waits for an explicit Chrome request after the notice, and uses fresh Chrome references without replay", fallbackJourney, 180000);
});
