import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import WebSocket, { WebSocketServer } from "ws";
import { describe, expect, it } from "vitest";
import type { BrowserClient, BrowserSpawnSpec } from "../browser-runtime.ts";
import { browserRuntimeEnv } from "../browser-runtime-env.ts";
import { TurnResources, type TurnOwner } from "../turn-resources.ts";
import { createNativeDesktopAdmission } from "./native-browser-admission.ts";
import { createDualBrowserHost, type DualBrowserContext, type DualBrowserProvider } from "./dual-browser.ts";

const run = promisify(execFile);
const tlsRequested = process.env.OPENBOT_NATIVE_PROVIDER_TLS === "1";
const requested = process.env.OPENBOT_NATIVE_PROVIDER_SMOKE === "1" || tlsRequested;
const commands = async (command: string, args: string[], timeout = 10000) => (await run(command, args, { timeout, maxBuffer: 1024 * 1024 })).stdout;
function given(name: string): string { const value = process.env[name]?.trim(); if (!value) throw new Error(`Requested native provider smoke requires ${name}.`); return value; }
function resultText(result: unknown): string {
  const value = result as { isError?: unknown; content?: { type?: unknown; text?: unknown }[] };
  if (value?.isError === true) throw new Error(`Native fixture tool refused: ${JSON.stringify(value)}`);
  return (value?.content ?? []).filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}
async function privateCa(directory: string) {
  const ca = join(directory, "ca.pem"), caKey = join(directory, "ca-key.pem"), key = join(directory, "server-key.pem"), csr = join(directory, "server.csr"), cert = join(directory, "server.pem"), extensions = join(directory, "extensions");
  await commands("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", ca, "-days", "1", "-subj", "/CN=OpenBot Native Fixture CA"]);
  await commands("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr, "-subj", "/CN=example.com"]);
  await writeFile(extensions, "subjectAltName=DNS:example.com\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n", { mode: 0o600 });
  await commands("openssl", ["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-set_serial", "1", "-out", cert, "-days", "1", "-extfile", extensions]);
  for (const file of [ca, caKey, key, csr, cert]) await chmod(file, 0o600);
  return { ca, key: await readFile(key), cert: await readFile(cert) };
}

const importGuestCa = `import ctypes as c,pathlib,sys
class Trust(c.Structure):
 _fields_=[('sslFlags',c.c_uint),('emailFlags',c.c_uint),('objectSigningFlags',c.c_uint)]
nss=c.CDLL('libnss3.so'); smime=c.CDLL('libsmime3.so')
def api(name,result,*args):
 fn=getattr(nss,name); fn.restype=result; fn.argtypes=list(args); return fn
initialize=api('NSS_InitReadWrite',c.c_int,c.c_char_p)
shutdown=api('NSS_Shutdown',c.c_int)
get_slot=api('PK11_GetInternalKeySlot',c.c_void_p)
need_pin=api('PK11_NeedUserInit',c.c_int,c.c_void_p)
init_pin=api('PK11_InitPin',c.c_int,c.c_void_p,c.c_char_p,c.c_char_p)
decode=smime.CERT_DecodeCertFromPackage; decode.restype=c.c_void_p; decode.argtypes=[c.c_char_p,c.c_int]
import_cert=api('PK11_ImportCert',c.c_int,c.c_void_p,c.c_void_p,c.c_ulong,c.c_char_p,c.c_int)
get_db=api('CERT_GetDefaultCertDB',c.c_void_p)
decode_trust=api('CERT_DecodeTrustString',c.c_int,c.POINTER(Trust),c.c_char_p)
change_trust=api('CERT_ChangeCertTrust',c.c_int,c.c_void_p,c.c_void_p,c.POINTER(Trust))
free_cert=api('CERT_DestroyCertificate',None,c.c_void_p)
free_slot=api('PK11_FreeSlot',None,c.c_void_p)
ca=pathlib.Path(sys.argv[1]).read_bytes()
directory=pathlib.Path(sys.argv[2])
for private in [directory.parent.parent,directory.parent,directory]:
 private.mkdir(parents=True,exist_ok=True,mode=0o700); private.chmod(0o700)
assert initialize(('sql:'+str(directory)).encode())==0,'NSS database initialization failed'
slot=get_slot(); assert slot,'NSS internal slot missing'
cert=None
try:
 if need_pin(slot): assert init_pin(slot,None,b'')==0,'NSS PIN initialization failed'
 cert=decode(ca,len(ca)); assert cert,'NSS CA decoding failed'
 assert import_cert(slot,cert,0,b'OpenBot native fixture CA',0)==0,'NSS CA import failed'
 trust=Trust(); assert decode_trust(c.byref(trust),b'C,,')==0,'NSS CA trust decoding failed'
 assert change_trust(get_db(),cert,c.byref(trust))==0,'NSS CA trust assignment failed'
finally:
 if cert: free_cert(cert)
 free_slot(slot); assert shutdown()==0,'NSS shutdown failed'
print('private CA trusted by actual NSS')`;

async function probePrivateProxy(url: string): Promise<void> {
  const socket = new WebSocket(url);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Private proxy CDP probe timed out.")), 5000);
      socket.on("error", () => { clearTimeout(timeout); reject(new Error("Private proxy CDP handshake failed.")); });
      socket.once("open", () => socket.send(JSON.stringify({ id: 1, method: "Browser.getVersion" })));
      socket.on("message", bytes => {
        const message = JSON.parse(bytes.toString());
        if (message.id === 1) {
          if (!message.result?.product) { clearTimeout(timeout); reject(new Error("Private proxy did not return an actual browser version.")); return; }
          socket.send(JSON.stringify({ id: 2, method: "Target.getTargets" }));
        } else if (message.id === 2) {
          clearTimeout(timeout);
          if (!Array.isArray(message.result?.targetInfos)) reject(new Error("Private proxy target inventory was unavailable."));
          else resolve();
        }
      });
    });
  } finally { socket.terminate(); }
}

async function tracePrivateProxy(target: string, events: string[]): Promise<{ url: string; close(): Promise<void> }> {
  const server = createHttpServer((_req, res) => res.writeHead(403).end()), websocket = new WebSocketServer({ noServer: true }), sockets = new Set<WebSocket>();
  const path = `/${randomUUID()}`;
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== path) { socket.destroy(); return; }
    websocket.handleUpgrade(request, socket, head, client => {
      events.push(`controller connected; origin=${Boolean(request.headers.origin)}`);
      const remote = new WebSocket(target); sockets.add(client); sockets.add(remote);
      const pending: Buffer[] = []; let bytes = 0;
      const record = (data: Buffer, outgoing: boolean) => {
        const message = JSON.parse(data.toString());
        events.push(outgoing ? `send ${message.id ?? "event"} ${message.method ?? "unknown"}` : `receive ${message.id ?? "event"} ${message.error ? `error ${message.error.code}` : message.method ?? "result"}`);
        if (events.length > 100) events.shift();
      };
      client.on("message", data => {
        const payload = Buffer.from(data.toString()); record(payload, true);
        if (remote.readyState === WebSocket.OPEN) remote.send(payload.toString());
        else { bytes += payload.length; if (bytes > 1024 * 1024) { client.terminate(); remote.terminate(); } else pending.push(payload); }
      });
      remote.on("open", () => { for (const payload of pending) remote.send(payload.toString()); pending.length = 0; });
      remote.on("message", data => { const payload = Buffer.from(data.toString()); record(payload, false); if (client.readyState === WebSocket.OPEN) client.send(payload.toString()); });
      for (const connection of [client, remote]) {
        connection.on("error", () => { client.terminate(); remote.terminate(); });
        connection.on("close", () => { sockets.delete(connection); client.terminate(); remote.terminate(); });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Fixture trace endpoint missing.");
  return { url: `ws://127.0.0.1:${address.port}${path}`, async close() { for (const socket of sockets) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); websocket.close(); } };
}

async function journey(tls: boolean, lifecycle: "normal" | "cancel-after-ack" | "purge-after-revoke" | "purge-stopped-guest" | "dead-egress" | "desktop-admission" | "restart-dead-egress" | "shutdown-dead-egress" | "shared-profile" = "normal"): Promise<void> {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Requested native provider smoke requires Linux x64.");
  const obscuraBinary = given("OPENBOT_NATIVE_PROVIDER_OBSCURA_BIN"), controllerBinary = given("OPENBOT_NATIVE_PROVIDER_CONTROLLER_BIN"), expectedImage = given("OPENBOT_NATIVE_PROVIDER_IMAGE");
  const directory = await mkdtemp("/tmp/openbot-provider-integration-"); await chmod(directory, 0o700);
  const home = join(directory, "h"); await mkdir(home, { mode: 0o700 });
  const environment = { HOME: process.env.HOME, OMB_DATA_DIR: process.env.OMB_DATA_DIR, OPENBOT_AGENT_BROWSER_PATH: process.env.OPENBOT_AGENT_BROWSER_PATH, SSL_CERT_FILE: process.env.SSL_CERT_FILE, SSL_CERT_DIR: process.env.SSL_CERT_DIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, OPENBOT_RESOURCES_PATH: process.env.OPENBOT_RESOURCES_PATH };
  process.env.XDG_CONFIG_HOME = join(directory, "c"); process.env.XDG_CACHE_HOME = join(directory, "k"); process.env.XDG_RUNTIME_DIR = join(directory, "r");
  await Promise.all(["c", "k", "r"].map(name => mkdir(join(directory, name), { mode: 0o700 })));
  process.env.HOME = home; process.env.OMB_DATA_DIR = directory; process.env.OPENBOT_AGENT_BROWSER_PATH = controllerBinary; process.env.OPENBOT_RESOURCES_PATH = dirname(dirname(controllerBinary));
  const cdpEvents: string[] = [];
  let trace: Awaited<ReturnType<typeof tracePrivateProxy>> | undefined;
  let phase = "prerequisites", controllerDiagnostics = "", gateConnections = 0, gateRefusals = 0, fixtureRequests = 0;
  let controllerSpec: BrowserSpawnSpec | undefined;
  let guestId: string | undefined, provider: DualBrowserProvider | undefined, controller: BrowserClient | undefined;
  let active: DualBrowserContext | undefined, quteMarker: BrowserSpawnSpec | undefined;
  let dualHost: ReturnType<typeof createDualBrowserHost> | undefined;
  let holdLogin = false, pendingLogin: ServerResponse | undefined;
  let gate: Awaited<ReturnType<typeof import("../browser/egress/gate.ts").openGate>> | undefined;
  let fixture: ReturnType<typeof createHttpServer> | undefined;
  let authority = () => {}; const current = () => authority();
  let ownedProfileTarget: import("../container-computer.ts").LocalVmTarget | undefined;
  let sharedRuntime: import("../browser-runtime.ts").BrowserRuntime | undefined;
  let unusedChrome: import("../browser/engines.ts").ChromeEngine | undefined;
  const shared = lifecycle === "shared-profile";
  try {
    const [{ resolveObscuraBinary, obscuraRuntimeClient }, { resolveAgentBrowserReleaseAsset }, { BrowserClient: Controller, BrowserRuntime: Runtime }, { createNativeBrowserProvider, qutebrowserRuntimeSpec, qutebrowserGuestPrograms, withQutebrowserAdmission }, { perBotLocalVmTarget, containerRunArgs, IMAGE }, { openGate }, { loadEncryptedVault }, { prepareLocalBrowserProfile }] = await Promise.all([
      import("../browser/obscura.ts"), import("../browser-engine-release.ts"), import("../browser-runtime.ts"), import("./native-browser.ts"), import("../container-computer.ts"), import("../browser/egress/gate.ts"), import("../browser/auth-vault.ts"), import("../vps-browser-profile.ts"),
    ]);
    expect(resolveObscuraBinary([obscuraBinary]), "Actual Obscura and worker must match both approved ELF pins").toBe(obscuraBinary);
    const controllerPin = resolveAgentBrowserReleaseAsset("linux", "x64")!;
    const controllerBytes = await readFile(controllerBinary);
    expect(controllerBytes.byteLength).toBe(controllerPin.bytes);
    expect(createHash("sha256").update(controllerBytes).digest("hex")).toBe(controllerPin.sha256);
    expect(expectedImage, "Smoke image must be the production image tag").toBe(IMAGE);
    const image = JSON.parse(await commands("docker", ["image", "inspect", expectedImage]));
    expect(image).toHaveLength(1);
    const botId = `native-fixture-${randomUUID()}`;
    const { browserRecipientOwnerId, browserRecipientDataDir, prepareBrowserRecipientDataDir } = await import("../browser-profile-scope.ts");
    const sharedProfile = shared ? { profileId: `fixture-${randomBytes(4).toString("hex")}`, partitionId: `p${randomBytes(47).toString("hex")}z` } : undefined;
    let context: DualBrowserContext = { botId, session: sharedProfile?.partitionId ?? `n${randomBytes(4).toString("hex")}`, threadId: `thread-${randomUUID()}`, dataDir: directory, ...(sharedProfile ? { profile: sharedProfile } : {}) };
    const second: DualBrowserContext = { ...context, botId: `member-${randomUUID()}`, threadId: `thread-${randomUUID()}` };
    const members = new Set([context.botId, second.botId]), threads = new Set([context.threadId, second.threadId]);
    const target = shared ? perBotLocalVmTarget(browserRecipientOwnerId(context), browserRecipientDataDir(directory, context)) : perBotLocalVmTarget(botId, directory);
    if (!shared) {
    await mkdir(target.workspaceDir, { recursive: true, mode: 0o700 }); await prepareLocalBrowserProfile(target.quteProfile!.source);
    guestId = (await commands("docker", containerRunArgs("docker", randomBytes(18).toString("base64url"), target), 30000)).trim();
    expect(guestId).toMatch(/^[a-f0-9]{64}$/);
    const inspection = JSON.parse(await commands("docker", ["inspect", guestId]))[0];
    expect(Object.keys(inspection.HostConfig.PortBindings ?? {})).toEqual([]);
    expect(inspection.HostConfig.NetworkMode).toBe("bridge");
    expect(inspection.HostConfig.Privileged).toBe(false);
    expect(inspection.Mounts).toHaveLength(2);
    await expect.poll(async () => { try { await commands("docker", ["exec", "-u", "cua", guestId!, "env", "DISPLAY=:1", "XAUTHORITY=/home/cua/.Xauthority", "xset", "q"]); return true; } catch { return false; } }, { timeout: 15000, interval: 200 }).toBe(true);
    } else ownedProfileTarget = target;
    let secureCookieSentOverHttp = false, authenticatedReads = 0;
    const cookieName = tls ? "__Host-session" : "session", token = randomBytes(18).toString("base64url"), cookieValue = randomBytes(18).toString("base64url");
    const loginPage = '<html><title>Fixture login</title><body><form method="post" action="/session"><input name="username"><button>Log in</button></form></body></html>';
    const answer = (req: IncomingMessage, res: ServerResponse) => {
      fixtureRequests++;
      if (!tls && req.headers.cookie?.includes("__Host-session=")) secureCookieSentOverHttp = true;
      res.setHeader("content-type", "text/html; charset=utf-8"); res.setHeader("cache-control", "no-store");
      if (req.url === "/login") { if (holdLogin) { pendingLogin = res; return; } return res.end(loginPage); }
      if (req.url === "/session" && req.method === "POST") {
        res.setHeader("set-cookie", `${cookieName}=${cookieValue}; Path=/; HttpOnly; SameSite=Lax${tls ? "; Secure" : ""}`);
        return res.end(`<html><title>Fixture signed in</title><body>Signed in<script>localStorage.setItem("token",${JSON.stringify(token)})</script></body></html>`);
      }
      if (req.url === "/logout") {
        res.setHeader("set-cookie", `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${tls ? "; Secure" : ""}`);
        return res.end('<html><title>Fixture signed out</title><body>Signed out<script>localStorage.clear()</script></body></html>');
      }
      const authenticated = req.headers.cookie?.includes(`${cookieName}=${cookieValue}`) ?? false;
      if (authenticated) authenticatedReads++;
      res.end(`<html><title>Fixture readback</title><body><a href="/read">Read current account</a>cookie=${authenticated}<script>document.body.append(" storage="+localStorage.getItem("token"))</script></body></html>`);
    };
    if (tls) {
      const tlsGuestId = guestId; if (!tlsGuestId) throw new Error("TLS fixture requires its created guest.");
      const trust = await privateCa(directory); process.env.SSL_CERT_FILE = trust.ca; delete process.env.SSL_CERT_DIR; await chmod(trust.ca, 0o644);
      await commands("docker", ["cp", trust.ca, `${tlsGuestId}:/usr/local/share/ca-certificates/openbot-native-fixture.crt`]);
      await commands("docker", ["exec", "-u", "0", tlsGuestId, "update-ca-certificates"], 20000);
      expect((await commands("docker", ["exec", "-u", "cua", tlsGuestId, "/opt/venv/bin/python", "-I", "-c", importGuestCa, "/usr/local/share/ca-certificates/openbot-native-fixture.crt", `${target.quteProfile!.destination}/${createHash("sha256").update(context.session).digest("hex")}/.pki/nssdb`])).trim()).toBe("private CA trusted by actual NSS");
      fixture = createHttpsServer({ key: trust.key, cert: trust.cert }, answer);
    } else fixture = createHttpServer(answer);
    await new Promise<void>((resolve) => fixture!.listen(0, "127.0.0.1", resolve));
    const address = fixture.address(); if (!address || typeof address === "string") throw new Error("Native fixture endpoint missing.");
    const origin = `${tls ? "https" : "http"}://example.com:${address.port}`;
    let allowFixtureLoopback = false;
    const allowedFixture = (destination: { host: string; port: number }) => destination.port === address.port && (destination.host === "example.com" || allowFixtureLoopback && destination.host === "127.0.0.1");
    gate = await openGate({ refuseName: destination => { gateConnections++; return allowedFixture(destination) ? null : "fixture-denied"; }, onRefusal: () => { gateRefusals++; }, resolve: async () => [{ address: "127.0.0.1", family: 4 }], decide: async destination => allowedFixture(destination) ? null : "fixture-denied" });
    const key32 = randomBytes(32); let computer: "vm" | "off" = "vm";
    const resources = new TurnResources(), generations = new Map([[context.threadId, "generation-1"]]), computerResource = `computer:vm:${target.key}`;
    const bindings = new Map<string, { owner: TurnOwner; resource: string }>();
    const { ComputerControl } = await import("../computer-control.ts"); const humanControl = new ComputerControl(); let humanExportLease: string | undefined;
    const admission = createNativeDesktopAdmission({ resources, generations, audienceOf: threadId => (shared ? threads.has(threadId) : threadId === context.threadId) ? "team" : "member:fixture-foreign", resource: caller => { if (shared ? !members.has(caller.botId) || caller.profile?.partitionId !== sharedProfile!.partitionId : caller.botId !== context.botId) throw new Error("Fixture desktop identity changed."); return computerResource; }, humanHeld: () => shared && humanControl.snapshot(computerResource).held, humanControls: caller => shared && members.has(caller.botId) && Boolean(humanExportLease && humanControl.ownsLease(computerResource, humanExportLease)), busy: () => false,
      boundComputer: owner => { const binding = bindings.get(owner.threadId); return binding?.owner.generation === owner.generation ? binding.resource : undefined; },
      bind: async (owner, resource) => { if (!resources.claim(resource, owner)) throw new Error("Fixture desktop already belongs to another turn."); bindings.set(owner.threadId, { owner: { ...owner }, resource }); },
    });
    const createProvider = () => createNativeBrowserProvider({ ...admission, cfg: {}, botComputer: () => computer, localTarget: () => target, obscuraCandidates: [obscuraBinary], egressPort: async () => gate!.port, key32 });
    provider = createProvider();
    if (shared) {
      phase = "cold shared profile plan";
      const first = context, firstOwner = { threadId: first.threadId, generation: "generation-1" };
      const secondOwner = { threadId: second.threadId, generation: "generation-2" };
      const guardFor = (actor: DualBrowserContext) => () => {
        const holder = resources.holder(`browser:${actor.session}`);
        if (!members.has(actor.botId) || holder?.threadId !== actor.threadId || holder.generation !== generations.get(actor.threadId)) throw new Error("Fixture actor is no longer authorized.");
      };
      expect(resources.claim(`browser:${context.session}`, firstOwner)).toBe(true); authority = guardFor(first);
      const spec = await provider.resolve("qutebrowser", first); expect(spec.env.OPENBOT_NATIVE_GUEST).toBeUndefined();
      await expect(commands("docker", ["inspect", target.containerName])).rejects.toThrow();
      await expect(readFile(join(browserRecipientDataDir(directory, first), ".physical-browser.json"))).rejects.toMatchObject({ code: "ENOENT" });
      phase = "dedicated profile provisioning"; active = first;
      await provider.prepare("qutebrowser", first, spec, current);
      const nativeController = qutebrowserRuntimeSpec(spec)!;
      expect(spec.env.AGENT_BROWSER_SESSION).toHaveLength(96);
      expect(nativeController.env.AGENT_BROWSER_SESSION).toMatch(/^q[a-f0-9]{24}$/);
      expect(nativeController.env.AGENT_BROWSER_SESSION).not.toBe(spec.env.AGENT_BROWSER_SESSION);
      expect(nativeController.env.AGENT_BROWSER_SOCKET_DIR).toMatch(/^\/tmp\/openbot-qute-[A-Za-z0-9]+$/);
      guestId = JSON.parse(await commands("docker", ["inspect", target.containerName]))[0].Id;
      const detail = JSON.parse(await commands("docker", ["inspect", guestId!]))[0];
      expect(detail.Mounts.map((mount: { Source: string }) => mount.Source).sort()).toEqual([target.workspaceDir, target.quteProfile!.source].sort());
      expect(detail.Mounts.every((mount: { Source: string }) => mount.Source.startsWith(browserRecipientDataDir(directory, first) + "/"))).toBe(true);
      const ownerPath = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"), ".openbot-owner");
      const originalProcess = JSON.parse(await readFile(ownerPath, "utf8"));
      const { ChromeEngine, RuntimeRouter } = await import("../browser/engines.ts");
      sharedRuntime = new Runtime({ requestTimeoutMs: 30000 });
      unusedChrome = new ChromeEngine({ dataDir: directory, host: "server", egressPort: async () => gate!.port, idleMs: () => 300000, egressNotice: () => null });
      const router = new RuntimeRouter(sharedRuntime, unusedChrome); router.rebindProfile(context.session);
      const call = async (name: string, args: Record<string, unknown> = {}) => { phase = `shared ${name}`; return resultText(await router.agentRpc(context.session, spec, "tools/call", { name, arguments: args }, authority)); };
      phase = "blocked live guest CDP loopback through the native egress gate";
      const beforeCdp = gateRefusals;
      expect(await router.agentRpc(context.session, spec, "tools/call", { name: "agent_browser_open", arguments: { url: `http://127.0.0.1:${originalProcess.port}/json/version` } }, authority)).toMatchObject({ isError: true });
      expect(gateRefusals).toBeGreaterThan(beforeCdp); expect(fixtureRequests).toBe(0);
      phase = "blocked actual loopback through the native egress gate";
      const beforeLoopback = { connections: gateConnections, refusals: gateRefusals, requests: fixtureRequests };
      expect(await router.agentRpc(context.session, spec, "tools/call", { name: "agent_browser_open", arguments: { url: `http://127.0.0.1:${address.port}/blocked-loopback` } }, authority)).toMatchObject({ isError: true });
      expect(gateConnections).toBeGreaterThan(beforeLoopback.connections); expect(gateRefusals).toBeGreaterThan(beforeLoopback.refusals); expect(fixtureRequests).toBe(beforeLoopback.requests);
      phase = "explicitly allowed actual loopback through the native egress gate"; allowFixtureLoopback = true;
      await call("agent_browser_open", { url: `http://127.0.0.1:${address.port}/allowed-loopback` });
      expect(await call("agent_browser_get_text", { selector: "body" })).toContain("cookie=false"); expect(fixtureRequests).toBeGreaterThan(beforeLoopback.requests);
      await call("agent_browser_open", { url: `${origin}/login` });
      await call("agent_browser_eval", { script: "document.querySelector('form').submit(); 'submitted'" });
      await expect.poll(() => call("agent_browser_get_text", { selector: "body" }), { timeout: 10000, interval: 200 }).toContain("Signed in");
      await call("agent_browser_open", { url: `${origin}/read` });
      const snapshot = await call("agent_browser_snapshot"), oldRef = snapshot.match(/@p[a-f0-9]+_e\d+/)?.[0]; expect(oldRef).toBeTruthy();
      await call("agent_browser_eval", { script: "window.profileHeartbeat=setInterval(()=>fetch('/heartbeat?time='+Date.now()).catch(()=>{}),100); 'started'" });
      const previous = fixtureRequests; await expect.poll(() => fixtureRequests, { timeout: 2000 }).toBeGreaterThan(previous);
      phase = "creator deletion without profile deletion"; const firstGuard = authority;
      members.delete(first.botId); resources.release(firstOwner); generations.delete(first.threadId);
      await provider.purgeBot!(directory, first.botId, () => {});
      expect(JSON.parse(await commands("docker", ["inspect", guestId!]))[0].State.Running).toBe(true);
      expect(() => admission.guestEgressCurrent(first)).toThrow();
      await new Promise(resolve => setTimeout(resolve, 300)); const deniedRequests = fixtureRequests;
      await new Promise(resolve => setTimeout(resolve, 500)); expect(fixtureRequests).toBe(deniedRequests);
      phase = "captured human-held read-only export";
      const capturedLease = randomUUID(); humanExportLease = capturedLease; humanControl.acquireLease(computerResource, capturedLease, { armed: true });
      const humanCurrent = () => { if (!members.has(second.botId) || !humanControl.ownsLease(computerResource, capturedLease)) throw new Error("Fixture human export lease changed."); };
      await expect(provider.admit!(second, humanCurrent)).rejects.toThrow(/held|changing/);
      await provider.export(second, humanCurrent);
      expect((await loadEncryptedVault(browserRecipientDataDir(directory, second), "profile", key32, undefined, second.session))?.cookies.some(cookie => cookie.name === cookieName)).toBe(true);
      const humanRequests = fixtureRequests; await new Promise(resolve => setTimeout(resolve, 300)); expect(fixtureRequests).toBe(humanRequests);
      humanControl.releaseLease(computerResource, capturedLease); const replacementLease = randomUUID(); humanControl.acquireLease(computerResource, replacementLease, { armed: true });
      await expect(provider.export(second, humanCurrent)).rejects.toThrow("human export lease changed"); humanControl.releaseLease(computerResource, replacementLease); humanExportLease = undefined;
      phase = "second assigned actor admission"; generations.set(second.threadId, secondOwner.generation);
      expect(resources.claim(`browser:${second.session}`, secondOwner)).toBe(true); authority = guardFor(second);
      await provider.admit!(second, current); context = second; active = second; router.rebindProfile(second.session);
      expect(JSON.parse(await readFile(ownerPath, "utf8"))).toEqual(originalProcess);
      await expect(withQutebrowserAdmission(spec, firstGuard, async () => "must not dispatch")).rejects.toThrow("no longer authorized");
      await call("agent_browser_eval", { script: "clearInterval(window.profileHeartbeat); 'stopped'" });
      expect(await call("agent_browser_get_text", { selector: "body" })).toContain("cookie=true");
      expect(await router.agentRpc(context.session, spec, "tools/call", { name: "agent_browser_click", arguments: { selector: oldRef } }, authority)).toMatchObject({ isError: true });
      expect(await router.agentRpc(context.session, spec, "tools/call", { name: "agent_browser_click", arguments: { selector: "@e1" } }, authority)).toMatchObject({ isError: true });
      const newSnapshot = await call("agent_browser_snapshot"); expect(newSnapshot.match(/@p[a-f0-9]+_e\d+/)?.[0]).not.toBe(oldRef);
      phase = "shared recipient export and Obscura hydration";
      await provider.export(context, current); const authRoot = browserRecipientDataDir(directory, context);
      const exported = await loadEncryptedVault(authRoot, "profile", key32, undefined, context.session);
      expect(exported?.cookies.some(cookie => cookie.name === cookieName && cookie.value === cookieValue)).toBe(true);
      expect(exported?.localStorageByOrigin[origin]?.token).toBe(token);
      await sharedRuntime.closeAll(); sharedRuntime = undefined;
      phase = "same-recipient captured human retirement"; resources.release(secondOwner); bindings.delete(second.threadId);
      const viewer = { ...context, botId: `viewer-${randomUUID()}`, threadId: `viewer-${randomUUID()}` };
      members.add(viewer.botId); threads.add(viewer.threadId);
      const retirementLease = randomUUID(); humanExportLease = retirementLease; humanControl.acquireLease(computerResource, retirementLease, { armed: true });
      const retirementCurrent = () => { if (!members.has(viewer.botId) || !humanControl.ownsLease(computerResource, retirementLease)) throw new Error("Fixture retirement lease changed."); };
      await expect(provider.teardown(first, firstGuard)).rejects.toThrow("no longer authorized");
      await provider.teardown(viewer, retirementCurrent); active = undefined;
      await expect(readFile(join(nativeController.env.AGENT_BROWSER_SOCKET_DIR!))).rejects.toMatchObject({ code: "ENOENT" });
      members.delete(viewer.botId); threads.delete(viewer.threadId); humanControl.releaseLease(computerResource, retirementLease); humanExportLease = undefined;
      expect(resources.claim(`browser:${context.session}`, secondOwner)).toBe(true);
      phase = "shared Obscura preparation and hydration";
      const nativeSpec = await provider.resolve("obscura", context); active = context;
      await provider.prepare("obscura", context, nativeSpec, current); await provider.hydrate(context, `${origin}/read`, current);
      const native = obscuraRuntimeClient(nativeSpec)!;
      await native.rpc("tools/call", { name: "agent_browser_open", arguments: { url: `${origin}/read` } }, 15000, current);
      const hydrated = resultText(await native.rpc("tools/call", { name: "agent_browser_snapshot", arguments: {} }, 5000, current));
      expect(hydrated).toContain("cookie=true"); expect(hydrated).toContain(token);
      await provider.teardown(context, current); active = undefined;
      phase = "retained direct-launch Qutebrowser cleanup";
      const legacyLaunch = qutebrowserGuestPrograms.launch
        .replace("os.execv('/opt/openbot-browser/bin/python',['/opt/openbot-browser/bin/python','-I','-c',\"+repr(bootstrap)+\",*args])", "os.execv(args[0],args)")
        .replace("actual[1:5]==['-I','-c',bootstrap,'/usr/local/bin/qutebrowser']", "actual[1]=='/usr/local/bin/qutebrowser'");
      expect(legacyLaunch).toContain("os.execv(args[0],args)");
      expect(legacyLaunch).toContain("actual[1]=='/usr/local/bin/qutebrowser'");
      const legacy = JSON.parse(await commands("docker", ["exec", "-u", "cua", guestId!, "/opt/venv/bin/python", "-I", "-c", legacyLaunch, `${target.quteProfile!.destination}/${createHash("sha256").update(context.session).digest("hex")}`, randomUUID(), "9", createHash("sha256").update(browserRecipientOwnerId(context)).digest("hex"), context.session]));
      expect(legacy.args[1]).toBe("/usr/local/bin/qutebrowser");
      await commands("docker", ["exec", "-u", "cua", guestId!, "/opt/venv/bin/python", "-I", "-c", qutebrowserGuestPrograms.discover, String(legacy.port)], 10000);
      phase = "cold profile purge after all creators disappear"; members.delete(second.botId); resources.release(secondOwner); generations.delete(second.threadId);
      const siblingProfile = { profileId: "sibling", partitionId: `sibling-${randomUUID()}` };
      const sibling = await prepareBrowserRecipientDataDir(directory, { botId: "unrelated", profile: siblingProfile }, () => {}), marker = join(sibling, "retained");
      await writeFile(marker, "sibling-state", { mode: 0o600 });
      provider = createProvider(); await provider.purgeProfile!(directory, sharedProfile!, () => {});
      await expect(commands("docker", ["inspect", guestId!])).rejects.toThrow(); guestId = undefined;
      await expect(readFile(join(authRoot, ".physical-browser.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(marker, "utf8")).toBe("sibling-state");
      return;
    }
    if (lifecycle === "cancel-after-ack") {
      const marker = join(target.quteProfile!.source, "foreign-marker"); await writeFile(marker, "retained-foreign-state", { mode: 0o600 });
      const spec = await provider.resolve("qutebrowser", context); active = context;
      const owner = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"), ".openbot-owner");
      let acknowledged: { generation: string; pid: number; start: string } | undefined;
      const cancelled = () => {
        let saved: typeof acknowledged;
        try { saved = JSON.parse(readFileSync(owner, "utf8")); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
        if (saved?.generation === spec.args[0]) { acknowledged = saved; throw new Error("Fixture cancelled after owned launch acknowledgement."); }
      };
      await expect(provider.prepare("qutebrowser", context, spec, cancelled)).rejects.toThrow(/cancelled after owned launch acknowledgement/);
      expect(acknowledged?.pid).toBeGreaterThan(0);
      await provider.teardown(context, current); active = undefined;
      expect(await readFile(marker, "utf8")).toBe("retained-foreign-state");
      await expect(readFile(owner)).rejects.toMatchObject({ code: "ENOENT" });
      const stopped = await commands("docker", ["exec", guestId!, "/opt/venv/bin/python", "-I", "-c", "import pathlib,sys; p=pathlib.Path('/proc')/sys.argv[1]/'stat'; print('stopped' if not p.exists() or p.read_text().rsplit(')',1)[1].split()[0] in ['Z','X'] or p.read_text().rsplit(')',1)[1].split()[19]!=sys.argv[2] else 'running')", String(acknowledged!.pid), acknowledged!.start]);
      expect(stopped.trim()).toBe("stopped"); return;
    }
    if (lifecycle === "purge-after-revoke" || lifecycle === "purge-stopped-guest") {
      const marker = join(target.quteProfile!.source, "sibling-marker"); await writeFile(marker, "retained-sibling-state", { mode: 0o600 });
      const spec = await provider.resolve("qutebrowser", context); active = context;
      await provider.prepare("qutebrowser", context, spec, current); await provider.export(context, current);
      expect(await loadEncryptedVault(directory, botId, key32, undefined, context.session)).not.toBeNull();
      const profile = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"));
      const owner = JSON.parse(await readFile(join(profile, ".openbot-owner"), "utf8"));
      const beforeHelpers = (await commands("docker", ["ps", "-aq", "--filter", "label=com.openbot.native-cleanup"])).split("\n").filter(Boolean);
      if (lifecycle === "purge-stopped-guest") await commands("docker", ["stop", "-t", "2", guestId!], 10000);
      computer = "off"; phase = "revoked/stopped physical cleanup";
      const refusal = lifecycle === "purge-stopped-guest" ? /configuration changed|private channel failed/ : /configuration changed/;
      expect(() => qutebrowserRuntimeSpec(spec)).toThrow(refusal);
      await expect(provider.export(context, current)).rejects.toThrow(refusal);
      if (!provider.purge) throw new Error("Native provider does not support owned revocation cleanup.");
      await provider.purge(context, current); active = undefined;
      await expect(readFile(join(profile, ".openbot-owner"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await loadEncryptedVault(directory, botId, key32, undefined, context.session)).toBeNull();
      expect(await readFile(marker, "utf8")).toBe("retained-sibling-state");
      expect(JSON.parse(await commands("docker", ["inspect", guestId!]))[0].State.Running).toBe(lifecycle !== "purge-stopped-guest");
      expect((await commands("docker", ["ps", "-aq", "--filter", "label=com.openbot.native-cleanup"])).split("\n").filter(Boolean)).toEqual(beforeHelpers);
      if (lifecycle !== "purge-stopped-guest") {
        const stopped = await commands("docker", ["exec", guestId!, "/opt/venv/bin/python", "-I", "-c", "import pathlib,sys; p=pathlib.Path('/proc')/sys.argv[1]/'stat'; print('stopped' if not p.exists() or p.read_text().rsplit(')',1)[1].split()[0] in ['Z','X'] or p.read_text().rsplit(')',1)[1].split()[19]!=sys.argv[2] else 'running')", String(owner.pid), owner.start]);
        expect(stopped.trim()).toBe("stopped");
      }
      return;
    }
    async function qute() {
      const spec = dualHost ? await dualHost.prepare(context, { promptText: "show me the browser", watched: true, current, chrome: () => { throw new Error("Fixture native infrastructure must be ready before forced retirement acceptance."); } }) : await provider!.resolve("qutebrowser", context); active = context;
      if (!dualHost) await provider!.prepare("qutebrowser", context, spec, current);
      quteMarker = spec;
      const actual = qutebrowserRuntimeSpec(spec); expect(actual).toBeDefined();
      const transport = actual ? { ...actual, args: [...actual.args], env: { ...actual.env } } : undefined;
      controllerSpec = transport;
      phase = "private CDP proxy probe"; await probePrivateProxy(transport!.env.AGENT_BROWSER_CDP!);
      if (process.env.OPENBOT_NATIVE_PROVIDER_TRACE === "1") { trace = await tracePrivateProxy(transport!.env.AGENT_BROWSER_CDP!, cdpEvents); transport!.env.AGENT_BROWSER_CDP = trace.url; }
      controller = new Controller({ ...transport!, args: ["--debug", ...transport!.args] }, 30000, 60000, 4, () => {}, () => {});
      controller.child.stderr.on("data", bytes => { controllerDiagnostics = (controllerDiagnostics + bytes.toString()).replaceAll(transport!.env.AGENT_BROWSER_CDP!, "<private CDP endpoint>").slice(-4000); }); await controller.ready;
      return spec;
    }
    async function quteCall(name: string, args: Record<string, unknown>) { phase = name; if (!quteMarker) throw new Error("Fixture Qutebrowser generation missing."); return resultText(await withQutebrowserAdmission(quteMarker, current, guard => controller!.rpc("tools/call", { name, arguments: args }, 30000, guard))); }
    async function retire() {
      const { browserDaemonFile } = await import("../browser-engine.ts");
      const pidFile = controllerSpec ? browserDaemonFile(browserRuntimeEnv(controllerSpec.env), ".pid") : undefined;
      let daemon: { pid: string; start: string } | undefined;
      if (pidFile) {
        try { const pid = readFileSync(pidFile, "utf8").trim(); if (/^[1-9][0-9]*$/.test(pid)) daemon = { pid, start: readFileSync(`/proc/${pid}/stat`, "utf8").split(")").at(-1)!.trim().split(/\s+/)[19] }; } catch {}
      }
      await controller?.stop(); controller = undefined;
      if (active) { if (dualHost) await dualHost.closeSession(active.session, current); else await provider!.teardown(active, current); } active = undefined; quteMarker = undefined;
      if (daemon) await expect.poll(() => { try { const fields = readFileSync(`/proc/${daemon!.pid}/stat`, "utf8").split(")").at(-1)!.trim().split(/\s+/); return fields[19] !== daemon!.start || ["Z", "X"].includes(fields[0]); } catch { return true; } }, { timeout: 1500, interval: 50 }).toBe(true);
      if (pidFile) await expect.poll(() => { try { return readFileSync(pidFile, "utf8").trim() !== daemon?.pid; } catch { return true; } }, { timeout: 1500, interval: 50 }).toBe(true);
      controllerSpec = undefined; await trace?.close(); trace = undefined;
    }
    async function native() {
      const spec: BrowserSpawnSpec = await provider!.resolve("obscura", context); active = context;
      await provider!.prepare("obscura", context, spec, current);
      await provider!.hydrate(context, `${origin}/read`, current);
      const client = obscuraRuntimeClient(spec)!;
      await client.rpc("tools/call", { name: "agent_browser_open", arguments: { url: `${origin}/read` } }, 15000, current);
      return { spec, client, text: resultText(await client.rpc("tools/call", { name: "agent_browser_snapshot", arguments: {} }, 5000, current)) };
    }
    if (lifecycle === "desktop-admission") {
      const marker = await qute(), competitor = { threadId: "competing-desktop", generation: "competitor" }, endpoint = qutebrowserRuntimeSpec(quteMarker!)!.env.AGENT_BROWSER_CDP;
      expect(resources.holder(`browser:${context.session}`)).toBeUndefined(); expect(resources.holder(computerResource)).toBeUndefined();
      holdLogin = true;
      const opening = quteCall("agent_browser_open", { url: `${origin}/login` }).then(text => ({ text }), error => ({ error }));
      try {
        await expect.poll(() => Boolean(pendingLogin), { timeout: 10000, interval: 50 }).toBe(true);
        expect(resources.holder(computerResource)?.generation).toMatch(/^native-viewer-/);
        expect(resources.claim(computerResource, competitor)).toBe(false);
      } finally { holdLogin = false; pendingLogin?.end(loginPage); }
      const opened = await opening; if ("error" in opened) throw opened.error; expect(opened.text).toContain("Fixture login");
      expect(resources.claim(computerResource, competitor)).toBe(true); resources.release(competitor);
      for (const generation of ["generation-1", "generation-2"]) {
        const owner = { threadId: context.threadId, generation }; generations.set(context.threadId, generation);
        expect(resources.claim(`browser:${context.session}`, owner)).toBe(true);
        if (!provider.admit) throw new Error("Actual native provider must re-admit active generations.");
        await provider.admit(context, current);
        expect(resources.owns(computerResource, owner)).toBe(true); expect(bindings.get(owner.threadId)).toEqual({ owner, resource: computerResource });
        expect(resources.claim(computerResource, competitor)).toBe(false);
        expect(await quteCall("agent_browser_get_title", {})).toContain("Fixture login");
        expect(qutebrowserRuntimeSpec(marker)?.env.AGENT_BROWSER_CDP).toBe(endpoint);
        resources.release(owner);
      }
      await retire(); expect(resources.claim(computerResource, competitor)).toBe(true); resources.release(competitor); return;
    }
    if (lifecycle === "restart-dead-egress" || lifecycle === "shutdown-dead-egress") dualHost = createDualBrowserHost({ provider, authority: () => current, closeViewers: () => {}, retire: async (_session, _spec, check) => { check(); } });
    if (lifecycle === "dead-egress" || lifecycle === "restart-dead-egress" || lifecycle === "shutdown-dead-egress") {
      const spec = await qute(); await quteCall("agent_browser_get_url", {});
      const ownerFile = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"), ".openbot-owner"), captured = JSON.parse(await readFile(ownerFile, "utf8"));
      const { browserDaemonFile } = await import("../browser-engine.ts");
      const daemonFile = browserDaemonFile(browserRuntimeEnv(controllerSpec!.env), ".pid"), daemonPid = (await readFile(daemonFile, "utf8")).trim();
      expect(daemonPid).toMatch(/^[1-9][0-9]*$/); const daemonStart = (await readFile(`/proc/${daemonPid}/stat`, "utf8")).split(")").at(-1)!.trim().split(/\s+/)[19];
      const profile = `${target.quteProfile!.destination}/${createHash("sha256").update(context.session).digest("hex")}`;
      const killed = await commands("docker", ["exec", "-u", "cua", guestId!, "/opt/venv/bin/python", "-I", "-c", `import os,pathlib,json,sys,signal,urllib.parse
record=json.loads((pathlib.Path(sys.argv[1])/'.openbot-owner').read_text())
proxy=next(arg.split('=',1)[1] for arg in record['args'] if arg.startswith('proxy-server=')); port=urllib.parse.urlsplit(proxy).port
inodes=set()
for line in pathlib.Path('/proc/net/tcp').read_text().splitlines()[1:]:
 fields=line.split(); address,actual=fields[1].split(':')
 if address=='0100007F' and int(actual,16)==port and fields[3]=='0A': inodes.add('socket:['+fields[9]+']')
matched=[]
for process in pathlib.Path('/proc').iterdir():
 if not process.name.isdecimal() or int(process.name)==os.getpid(): continue
 try:
  args=(process/'cmdline').read_bytes().split(bytes([0]))
  if sys.argv[2].encode() not in args: continue
  if not any(os.readlink(fd) in inodes for fd in (process/'fd').iterdir()): continue
  start=(process/'stat').read_text().rsplit(')',1)[1].split()[19]; matched.append((process,start))
 except (FileNotFoundError,PermissionError,ProcessLookupError): continue
assert len(matched)==1,'Exact owned egress process not proven'
process,start=matched[0]
assert (process/'stat').read_text().rsplit(')',1)[1].split()[19]==start,'Owned egress process changed'
os.kill(int(process.name),signal.SIGTERM)
print('owned egress process stopped')`, profile, qutebrowserGuestPrograms.proxy]);
      expect(killed.trim()).toBe("owned egress process stopped");
      await expect.poll(() => { try { qutebrowserRuntimeSpec(spec); return false; } catch { return true; } }, { timeout: 2000, interval: 50 }).toBe(true);
      const { BrowserRuntime } = await import("../browser-runtime.ts"), runtime = new BrowserRuntime(), before = fixtureRequests;
      try { await expect(runtime.agentRpc(context.session, spec, "tools/call", { name: "agent_browser_open", arguments: { url: `${origin}/read` } }, current)).rejects.toThrow(/egress|proxy|closed|channel|physical/); }
      finally { await runtime.closeAll(); }
      expect(fixtureRequests).toBe(before);
      if (!dualHost) { await retire(); return; }
      phase = `forced dual host ${lifecycle}`;
      await expect(dualHost.exportSession(context.session)).rejects.toThrow(/egress|proxy|closed|channel|physical/);
      await expect(dualHost.closeSession(context.session, current)).rejects.toThrow(/egress|proxy|closed|channel|physical/);
      expect(JSON.parse(await readFile(ownerFile, "utf8"))).toEqual(captured);
      const retirementStarted = performance.now(), forced = lifecycle === "restart-dead-egress" ? dualHost.restartSession(context.session, current) : dualHost.closeAll();
      await expect(forced).rejects.toThrow(/egress|proxy|closed|channel|physical/);
      expect(performance.now() - retirementStarted).toBeLessThan(10_000);
      active = undefined; expect(dualHost.spec(context.session)).toBeUndefined(); expect(qutebrowserRuntimeSpec(spec)).toBeUndefined();
      await expect(readFile(ownerFile)).rejects.toMatchObject({ code: "ENOENT" });
      const stopped = await commands("docker", ["exec", guestId!, "/opt/venv/bin/python", "-I", "-c", "import pathlib,sys; p=pathlib.Path('/proc')/sys.argv[1]/'stat'; print('stopped' if not p.exists() or p.read_text().rsplit(')',1)[1].split()[0] in ['Z','X'] or p.read_text().rsplit(')',1)[1].split()[19]!=sys.argv[2] else 'running')", String(captured.pid), captured.start]);
      expect(stopped.trim()).toBe("stopped"); expect(provider.status?.().activeBackends).toEqual([]);
      await expect.poll(async () => JSON.parse(await commands("docker", ["exec", "-u", "cua", guestId!, "/opt/venv/bin/python", "-I", "-c", "import pathlib,sys,json; target=('TCP4:127.0.0.1:'+sys.argv[1]).encode(); found=[]\nfor p in pathlib.Path('/proc').iterdir():\n if not p.name.isdecimal(): continue\n try:\n  args=(p/'cmdline').read_bytes().split(bytes([0]));\n  if target in args and any(a.endswith(b'/socat') or a==b'socat' for a in args): found.append(p.name)\n except (FileNotFoundError,PermissionError,ProcessLookupError): pass\nprint(json.dumps(found))", String(captured.port)])), { timeout: 2000, interval: 100 }).toEqual([]);
      await expect.poll(async () => { try { const fields = (await readFile(`/proc/${daemonPid}/stat`, "utf8")).split(")").at(-1)!.trim().split(/\s+/); return fields[19] !== daemonStart || ["Z", "X"].includes(fields[0]); } catch { return true; } }, { timeout: 1500, interval: 50 }).toBe(true);
      await expect.poll(async () => { try { return (await readFile(daemonFile, "utf8")).trim() !== daemonPid; } catch { return true; } }, { timeout: 1500, interval: 50 }).toBe(true);
      await controller?.stop(); controller = undefined; controllerSpec = undefined; quteMarker = undefined; await trace?.close(); trace = undefined;
      await dualHost.closeAll();
      if (lifecycle === "restart-dead-egress") { const replacement = await qute(); expect(replacement.args[0]).not.toBe(spec.args[0]); expect(await quteCall("agent_browser_get_url", {})).toContain("about:blank"); await retire(); }
      return;
    }
    const quteSpec = await qute();
    await quteCall("agent_browser_open", { url: `${origin}/login` });
    await quteCall("agent_browser_eval", { script: "document.querySelector('form').submit(); 'submitted'" });
    await expect.poll(() => quteCall("agent_browser_get_text", { selector: "body" }), { timeout: 10000, interval: 250 }).toContain("Signed in");
    phase = "private Qutebrowser preview";
    const { nativePreviewFrame } = await import("../browser-live-native.ts");
    const preview = await nativePreviewFrame(quteSpec, context.session, current), frame = Buffer.from(preview.png, "base64");
    expect(frame.length).toBeGreaterThan(33);
    expect(frame.subarray(0, preview.format === "png" ? 8 : 2).toString("hex")).toBe(preview.format === "png" ? "89504e470d0a1a0a" : "ffd8");
    await provider.export(context, current);
    const saved = await loadEncryptedVault(directory, botId, key32, undefined, context.session);
    expect(saved?.localStorageByOrigin[origin]?.token).toBe(token);
    expect(saved?.cookies.some(cookie => cookie.name === cookieName && cookie.value === cookieValue && cookie.httpOnly && cookie.secure === tls && cookie.hostOnly)).toBe(true);
    await expect(provider.export({ ...context, threadId: "foreign-audience" }, current)).rejects.toThrow(/context changed/);
    await expect(provider.resolve("qutebrowser", { ...context, botId: "foreign-bot" })).rejects.toThrow(/private profile|prerequisites|mount/);
    await expect(provider.resolve("qutebrowser", { ...context, threadId: "foreign-audience" })).rejects.toThrow(/Private audiences require a dedicated desktop/);
    await retire(); expect(qutebrowserRuntimeSpec(quteSpec)).toBeUndefined();
    const hydrated = await native();
    expect(hydrated.text).toContain("cookie=true"); expect(hydrated.text).toContain(token); expect(hydrated.text).toMatch(/@n[0-9a-f]+_e\d+/);
    expect(authenticatedReads).toBeGreaterThan(0); expect(secureCookieSentOverHttp).toBe(false);
    await expect(provider.hydrate({ ...context, threadId: "foreign-audience" }, `${origin}/read`, current)).rejects.toThrow(/context changed/);
    await retire();
    for (const foreign of [{ ...context, botId: "foreign-bot", session: `f${randomBytes(4).toString("hex")}`, threadId: "foreign-thread" }, { ...context, session: `a${randomBytes(4).toString("hex")}`, threadId: "foreign-audience" }]) {
    const foreignSpec = await provider.resolve("obscura", foreign); active = foreign;
    await provider.prepare("obscura", foreign, foreignSpec, current);
    await expect(provider.hydrate(foreign, `${origin}/read`, current)).resolves.toEqual({ hydratedCookies: 0 });
    const foreignClient = obscuraRuntimeClient(foreignSpec)!;
    await foreignClient.rpc("tools/call", { name: "agent_browser_open", arguments: { url: `${origin}/read` } }, 15000, current);
    const isolated = resultText(await foreignClient.rpc("tools/call", { name: "agent_browser_snapshot", arguments: {} }, 5000, current));
    expect(isolated).toContain("cookie=false"); expect(isolated).not.toContain(token); await retire();
    }
    await qute();
    await quteCall("agent_browser_open", { url: `${origin}/logout` });
    await expect.poll(() => quteCall("agent_browser_get_text", { selector: "body" }), { timeout: 10000, interval: 250 }).toContain("Signed out");
    await provider.export(context, current);
    const loggedOut = await loadEncryptedVault(directory, botId, key32, undefined, context.session);
    expect(loggedOut?.localStorageByOrigin[origin]).toBeUndefined(); expect(loggedOut?.cookies.some(cookie => cookie.name === cookieName)).toBe(false);
    await retire();
    const afterRestart = await native();
    expect(afterRestart.text).toContain("cookie=false"); expect(afterRestart.text).not.toContain(token); await retire();
    phase = "restart-independent bot purge";
    const sibling = join(target.quteProfile!.source, "retained-sibling"); await writeFile(sibling, "sibling-state", { mode: 0o600 });
    const profile = join(target.quteProfile!.source, createHash("sha256").update(context.session).digest("hex"));
    expect(await readFile(join(profile, ".openbot-profile"), "utf8")).toContain(context.session);
    provider = createProvider();
    if (!provider.purgeBot) throw new Error("Native provider has no restart-independent bot purge.");
    await provider.purgeBot(directory, botId, current);
    await expect(readFile(join(profile, ".openbot-profile"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await loadEncryptedVault(directory, botId, key32, undefined, context.session)).toBeNull();
    expect(await readFile(sibling, "utf8")).toBe("sibling-state");
  } catch (error) {
    if (ownedProfileTarget) {
      const metadata = await commands("/usr/bin/python3", ["-I", "-c", "import os,sys,stat,json,subprocess; root=sys.argv[1]; print(json.dumps([{'path':os.path.basename(p),'uid':(s:=os.lstat(p)).st_uid,'mode':oct(stat.S_IMODE(s.st_mode)),'empty':not os.listdir(p),'acl':subprocess.check_output(['/usr/bin/getfacl','-cpn',p],text=True)} for p in [os.path.dirname(root),root] if os.path.isdir(p)]))", ownedProfileTarget.quteProfile!.source]); controllerDiagnostics += metadata.slice(-4000);
    }
    if (!guestId && ownedProfileTarget) {
      try {
        const detail = JSON.parse(await commands("docker", ["inspect", ownedProfileTarget.containerName]))[0];
        const { containerOwnershipLabelsMatch } = await import("../container-computer.ts");
        if (containerOwnershipLabelsMatch(detail.Config?.Labels, ownedProfileTarget) && detail.Mounts?.some((mount: { Source: string }) => mount.Source === ownedProfileTarget!.workspaceDir)) guestId = detail.Id;
      } catch {}
    }
    if (controllerSpec) {
      const { browserDaemonFile } = await import("../browser-engine.ts");
      try {
        const pid = readFileSync(browserDaemonFile(browserRuntimeEnv(controllerSpec.env), ".pid"), "utf8").trim();
        if (/^[1-9][0-9]*$/.test(pid)) {
          const values = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
          cdpEvents.push(`daemon CDP present=${values.some(value => value.startsWith("AGENT_BROWSER_CDP="))}; endpoint matches=${values.includes(`AGENT_BROWSER_CDP=${controllerSpec.env.AGENT_BROWSER_CDP}`)}; isolated HOME=${values.includes(`HOME=${home}`)}`);
        }
      } catch { cdpEvents.push("daemon environment unavailable"); }
    }
    if (guestId) {
      if (ownedProfileTarget && active) {
        const path = join(ownedProfileTarget.quteProfile!.source, createHash("sha256").update(active.session).digest("hex"), ".openbot-owner");
        try {
          const record = JSON.parse(await readFile(path, "utf8"));
          if (Number.isInteger(record.port) && record.port > 1023 && record.port < 65536) {
            const probe = await commands("docker", ["exec", "-u", "cua", guestId, "/opt/venv/bin/python", "-I", "-c", "import urllib.request,sys,json,os; print('proxy_configured='+str(bool(urllib.request.getproxies()))); request=urllib.request.build_opener(urllib.request.ProxyHandler({})); print(request.open('http://127.0.0.1:'+sys.argv[1]+'/json/version',timeout=2).read(2048).decode())", String(record.port)], 4000).catch(error => String(error.stderr ?? error.message));
            controllerDiagnostics += probe.slice(-2400);
          }
        } catch {}
      }
      const logs = await commands("docker", ["exec", "-u", "cua", guestId, "/opt/venv/bin/python", "-I", "-c", "import pathlib; print('\\n'.join(p.read_text()[-2400:] for p in pathlib.Path('/home/cua/.local/share/openbot-qute').rglob('browser.log')))"]).catch(() => "Qutebrowser diagnostics unavailable.");
      throw new Error(`Native provider fixture failed at ${phase}; gateConnections=${gateConnections}, gateRefusals=${gateRefusals}, fixtureRequests=${fixtureRequests}. Controller: ${controllerDiagnostics}. CDP methods: ${cdpEvents.join("; ")}. Qutebrowser diagnostics: ${logs.slice(-4800)}`, { cause: error });
    }
    throw error;
  } finally {
    holdLogin = false; pendingLogin?.end();
    await controller?.stop(); await sharedRuntime?.closeAll(); await unusedChrome?.close();
    if (controllerSpec) { const { closeBrowserSession } = await import("../browser-engine.ts"); await closeBrowserSession(controllerBinary, browserRuntimeEnv(controllerSpec.env), 5000); }
    await trace?.close();
    if (dualHost) await dualHost.closeAll().catch(() => {});
    if (provider && active) await provider.teardown(active, current).catch(() => {});
    await gate?.close();
    await new Promise<void>((resolve) => { if (fixture) fixture.close(() => resolve()); else resolve(); });
    if (ownedProfileTarget && !guestId) {
      try { const detail = JSON.parse(await commands("docker", ["inspect", ownedProfileTarget.containerName]))[0]; if (detail.Mounts?.some((mount: { Source: string }) => mount.Source === ownedProfileTarget!.workspaceDir)) guestId = detail.Id; } catch {}
    }
    if (guestId) await commands("docker", ["rm", "-f", guestId], 10000).catch(error => { if (!/No such (?:container|object)/i.test(String(error.stderr ?? error.message))) throw error; });
    for (const [name, value] of Object.entries(environment)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(!requested)("actual production native provider (set OPENBOT_NATIVE_PROVIDER_SMOKE=1 and explicit image/controller/Obscura paths)", () => {
  it("shares one dedicated profile guest across authorized actors, preserves its page, blocks stale authority and cold-purges it independently", () => journey(false, "shared-profile"), 180000);
  it("preserves authentication, logout and bot/audience isolation through real hardened Docker, Qutebrowser, Vault and Obscura", () => journey(false), 180000);
  it("retires the acknowledged owned Qutebrowser process after caller cancellation while preserving foreign profile entries", () => journey(false, "cancel-after-ack"), 180000);
  it("purges only the captured native profile and session Vault after desktop routing is revoked", () => journey(false, "purge-after-revoke"), 180000);
  it("purges only captured stopped-guest state with a bounded private helper and leaves no helper containers", () => journey(false, "purge-stopped-guest"), 180000);
  it("refuses dispatch after the exact owned guest egress process dies without replay or page traffic", () => journey(false, "dead-egress"), 180000);
  it("holds a real desktop lease across an actual pending controller RPC and rebinds the same browser for the next turn generation", () => journey(false, "desktop-admission"), 180000);
  it("reports failed export during forced host restart, retires the dead-egress browser and starts a fresh physical generation", () => journey(false, "restart-dead-egress"), 180000);
  it("reports failed export during forced host shutdown while still retiring the captured dead-egress browser", () => journey(false, "shutdown-dead-egress"), 180000);
  it.skipIf(!tlsRequested)("does the complete journey over verified synthetic TLS/private CA (set OPENBOT_NATIVE_PROVIDER_TLS=1)", () => journey(true), 180000);
});
