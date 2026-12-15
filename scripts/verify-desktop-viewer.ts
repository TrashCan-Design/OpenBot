// Full server + built viewer + synthetic Docker/RFB, in disposable homes.
// Build first, then run with explicit OMB_AGENT_BROWSER_PATH and
// AGENT_BROWSER_EXECUTABLE_PATH if reusing installed browser binaries.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchVerificationServer, runControlOmb, type VerificationServer } from "./control-omb.ts";
import { agentBrowser, ensureUiBrowser, sessionEnv } from "./testing/control-omb-ui.ts";
import { fixtureApi } from "./testing/preview-fixture.ts";
import { fakeVnc } from "./testing/fake-vnc.ts";
import { BASE_IMAGE_DIGEST, CUA_DRIVER_VERSION, IMAGE, IMAGE_LAYER_VERSION } from "../server/container-computer.ts";
import { perBotLocalVmTarget, SHARED_LOCAL_VM_TARGET } from "../server/container-computer.ts";
import { OPENBOT_VPS_CONTAINER_PREFIX, VPS_CONTAINER_PREFIX } from "../server/vps-computer.ts";
import { CUA_SOCKET, cuaExecArgs, dockerWorkspaceMountIsSafe, OPENBOT_BASE_IMAGE_LABEL, OPENBOT_DRIVER_LABEL, OPENBOT_IMAGE_LAYER_LABEL, OPENBOT_MANAGED_LABEL, OPENBOT_TARGET_LABEL, OPENBOT_WORKSPACE_LABEL, type LocalVmTarget } from "../server/container-computer.ts";
import { browserRecipientDataDir, browserRecipientOwnerId } from "../server/browser-profile-scope.ts";
import { browserBundleSpec } from "../server/browser-bundle-release.ts";
import { createServer, request, type Server } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import { waitForExit } from "../server/testing/cleanup.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
export async function withViewerControlLease(request: (action: "take" | "renew" | "release", lease: string) => Promise<{ held?: boolean; owned?: boolean; released?: boolean }>, run: (lease: string) => Promise<void>): Promise<void> {
  const lease = randomBytes(18).toString("hex");
  let timer: ReturnType<typeof setInterval> | undefined, pending: Promise<void> | undefined, renewalFailure: unknown;
  const renew = async () => { const snapshot = await request("renew", lease); assert.equal(snapshot.owned, true); assert.equal(snapshot.held, true); };
  try {
    const taken = await request("take", lease); assert.equal(taken.held, true); assert.equal(taken.owned, true);
    await renew();
    timer = setInterval(() => {
      if (pending) return;
      pending = renew().catch(error => { renewalFailure = error; }).finally(() => { pending = undefined; });
    }, 20_000);
    timer.unref?.();
    await run(lease);
    await pending;
    if (renewalFailure) throw renewalFailure;
  } finally {
    clearInterval(timer);
    await pending;
    const released = await request("release", lease);
    assert.ok(released.released === true || released.owned === false || released.held === false);
  }
}

export function syntheticViewerDockerScript(desktopPort: number, tunnelLog: string): string {
  return `#!${process.execPath}
let args = process.argv.slice(2);
if (args[0] === "-H") args = args.slice(2);
const labels = ${JSON.stringify({ "com.openmausbot.local-vm": "1", "com.openmausbot.cua-driver": CUA_DRIVER_VERSION, "com.openmausbot.cua-base": BASE_IMAGE_DIGEST, "com.openmausbot.image-layer": IMAGE_LAYER_VERSION, "com.openmausbot.workspace": "1" })};
let result;
const imageId = 'sha256:' + 'a'.repeat(64);
if (args[0] === 'exec' && args.slice(-3).join(' ') === '/usr/bin/socat STDIO TCP4:127.0.0.1:6901') {
  const fs = require('node:fs');
  const peer = require('node:net').connect(${desktopPort}, '127.0.0.1');
  peer.once('connect', () => fs.appendFileSync(${JSON.stringify(tunnelLog)}, 'open '));
  peer.once('error', () => process.exit(1));
  peer.once('close', () => { fs.appendFileSync(${JSON.stringify(tunnelLog)}, 'close '); process.exit(0); });
  process.stdin.pipe(peer).pipe(process.stdout);
  process.once('SIGTERM', () => peer.destroy());
} else if (args[0] === 'inspect' && ${JSON.stringify([OPENBOT_VPS_CONTAINER_PREFIX, VPS_CONTAINER_PREFIX])}.some(prefix => args[1]?.startsWith(prefix + '-'))) result = [{
  Id:'b'.repeat(64), Image:imageId, State:{Running:true}, Mounts:[],
  Config:{Image:${JSON.stringify(IMAGE)}, Env:['VNC_PW=fixture-password'], Labels:{...labels,
    'com.openmausbot.vps':'1', 'com.openmausbot.container':args[1], 'com.openmausbot.vps-viewer':'1'}},
  HostConfig:{Privileged:false,NetworkMode:'bridge',PortBindings:{},Memory:4294967296,MemorySwap:4294967296,NanoCpus:2000000000,
    PidsLimit:4096,CapDrop:['ALL'],CapAdd:['CAP_SETUID','CAP_SETGID'],IpcMode:'private',ShmSize:536870912,
    CgroupnsMode:'private',SecurityOpt:[],RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0}},
  NetworkSettings:{Networks:{bridge:{IPAddress:'172.17.0.5'}}}
}];
else if (args[0] === 'exec') result = args.includes('--version') ? 'cua-driver ${CUA_DRIVER_VERSION}'
  : args.includes('health_report') ? {schema_version:'1',overall:'ok',checks:[]} : {};
else if (args[0] === 'info') result = 'fixture';
else if (args[0] === 'image' && args[1] === 'inspect') result = [{Id:imageId,Config:{Labels:labels}}];
else if (args[0] === 'inspect' && args[1] === ${JSON.stringify(SHARED_LOCAL_VM_TARGET.containerName)}) result = [{
  Config:{Image:${JSON.stringify(IMAGE)},Labels:labels,Env:['VNC_PW=fixture-password']},
  State:{Running:true},Image:imageId,
  HostConfig:{PortBindings:{'6901/tcp':[{HostIp:'127.0.0.1',HostPort:'${desktopPort}'}]}},
  NetworkSettings:{Ports:{'6901/tcp':[{HostIp:'127.0.0.1',HostPort:'${desktopPort}'}]}}
}];
else if (args[0] === 'ps') result = '';
else process.exit(1);
if (result !== undefined) process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result));
`;
}


async function verifySyntheticDesktopViewer(): Promise<void> {
const scratch = mkdtempSync(join(tmpdir(), "omb-viewer-fixture-"));
const bin = join(scratch, "bin");
mkdirSync(bin);
mkdirSync(join(scratch, "tmp"));
const desktop = await fakeVnc();
let fixture: VerificationServer | undefined;
let browser: { binary: string; env: NodeJS.ProcessEnv } | undefined;
try {
  // This executable answers only read-only inspection. No command can reach
  // the machine's real Docker installation, even during fixture startup.
  writeFileSync(join(bin, "docker"), syntheticViewerDockerScript(desktop.port, join(scratch, "tunnels.log")), { mode: 0o700 });
  writeFileSync(join(bin, "ssh"), `#!${process.execPath}
process.exit(1);
`, { mode: 0o700 });
  fixture = await launchVerificationServer(process.env, undefined, {
    binDir: bin, host: "ssh://127.0.0.1:1", sshKey: join(scratch, "unused-key"), staticDir: join(root, "dist"),
  });
  console.log(JSON.stringify(fixture.info));
  const api = fixtureApi(fixture.info.url);
  const pairing = await api("POST", "/api/auth/pairing", { scopes: ["admin", "client"] });
  const { binary, chrome } = await ensureUiBrowser(process.env);
  const env = sessionEnv({ home: scratch, session: `viewer-${process.pid}`, chrome });
  browser = { binary, env };
  const command = (...args: string[]) => agentBrowser(binary, env, args);
  const evaluate = async <T = unknown>(js: string) => (await command("eval", js)).result as T;
  await command("open", `${fixture.info.url}/desktop-viewer#target=local%2Fshared`);
  // Pair through the actual HTTP endpoint in this disposable browser. The
  // resulting cookie forces both status and upgrades through session auth.
  assert.equal(await evaluate(`(async () => (await fetch('/api/auth/pair', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(pairing.code)},cookie:true,label:'Viewer fixture'})})).status)()`), 200);
  await command("wait", "--fn", "document.getElementById('retry') !== null");
  let nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  assert.equal(await evaluate("document.querySelector('canvas').width"), 16);
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  assert.equal(await evaluate("document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0]"), 255);
  const status = await evaluate<{ viewer_url: string }>("fetch('/api/local-computer').then(r=>r.json())");
  assert.equal(status.viewer_url, "/desktop-viewer#target=local%2Fshared");
  assert.equal(status.viewer_url.includes("password"), false);
  const matchingBackgrounds = "getComputedStyle(document.querySelector('#screen > div')).backgroundColor === getComputedStyle(document.querySelector('main')).backgroundColor";
  assert.equal(await evaluate(matchingBackgrounds), true);
  const evidenceDirEnv = process.env.OPENBOT_UI_EVIDENCE_DIR ?? process.env.OMB_UI_EVIDENCE_DIR;
  const evidenceDir = evidenceDirEnv ? resolve(root, evidenceDirEnv) : dirname(fixture.info.logPath);
  mkdirSync(evidenceDir, { recursive: true });
  const desktopScreenshot = join(evidenceDir, `viewer-${process.pid}-desktop.png`);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  await command("screenshot", desktopScreenshot);
  await command("click", "#keyboard");
  await command("fill", "#text", "Hello\n世界");
  await command("click", "#send");
  await desktop.untilKey(0x0100754c);
  assert.ok(desktop.keys.includes(72));
  assert.ok(desktop.keys.includes(0xff0d));
  assert.ok(desktop.keys.includes(0x01004e16));
  await command("click", "#ctrl-alt-del");
  await desktop.untilKey(0xffff);
  assert.ok(desktop.keys.includes(0xffff));
  await command("click", "#clipboard");
  desktop.sendClipboard("From the desktop");
  await command("wait", "--fn", "document.getElementById('clipboard-text').value === 'From the desktop'");
  assert.equal(await evaluate("document.getElementById('send') === null"), true);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  assert.equal(await evaluate("(() => { const title = document.querySelector('section h1').getBoundingClientRect(), close = document.querySelector('section button').getBoundingClientRect(); return close.height <= 32 && Math.abs((title.top + title.bottom - close.top - close.bottom) / 2) < 1; })()"), true);
  const clipboardScreenshot = join(evidenceDir, `viewer-${process.pid}-clipboard.png`);
  await command("screenshot", clipboardScreenshot);
  let nextClipboard = desktop.nextClipboard();
  await command("fill", "#clipboard-text", "To the desktop");
  assert.deepEqual(await nextClipboard, ["To the desktop"]);
  nextClipboard = desktop.nextClipboard();
  await evaluate("document.getElementById('clipboard-text').select()");
  await command("press", "Backspace");
  assert.deepEqual(await nextClipboard, [""]);
  // Editing this field syncs automatically; device clipboard permissions are never requested.
  await command("click", "#clipboard");
  assert.equal(await evaluate("document.getElementById('fit') === null"), true);
  const normalFit = "(() => { const r = document.getElementById('screen').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return r.width / m.width > .94 && r.width / m.width < .96 && r.height / m.height > .94 && r.height / m.height < .96; })()";
  assert.equal(await evaluate(normalFit), true);
  assert.equal(await evaluate("document.getElementById('keyboard').title"), "Keyboard");
  assert.equal(await evaluate("document.getElementById('viewer-notice').title"), "noVNC licenses and source");
  assert.equal(await evaluate("document.getElementById('viewer-notice').target"), "_blank");
  assert.ok((await api("GET", "/api/local-computer")).viewer_url);
  const notice = await fetch(await evaluate<string>("document.getElementById('viewer-notice').href"));
  assert.equal(notice.status, 200);
  assert.equal(notice.headers.get("content-type"), "text/plain; charset=utf-8");
  const noticeText = await notice.text();
  assert.equal(noticeText, readFileSync(join(root, "public/novnc-NOTICE.txt"), "utf8"));
  const novncVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).dependencies["@novnc/novnc"];
  assert.ok(noticeText.includes(`https://github.com/novnc/noVNC/tree/v${novncVersion}`));
  assert.ok(noticeText.includes(readFileSync(join(root, "node_modules/@novnc/novnc/vendor/pako/LICENSE"), "utf8")));
  const desNotice = readFileSync(join(root, "node_modules/@novnc/novnc/core/crypto/des.js"), "utf8").split("*/", 1)[0] + "*/";
  assert.ok(noticeText.includes(desNotice));
  const dockedWidth = await evaluate<number>("document.querySelector('main').getBoundingClientRect().width");
  await command("click", "#hide-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
  assert.ok(await evaluate<number>("document.querySelector('main').getBoundingClientRect().width") > dockedWidth);
  assert.equal(await evaluate("document.querySelector('aside').inert"), true);
  await command("wait", "--fn", "document.activeElement?.id === 'show-controls'");
  assert.equal(await evaluate("(() => { const link = document.getElementById('viewer-notice'), r = link.getBoundingClientRect(); return !link.closest('[inert]') && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === link; })()"), true);
  const balancedMargins = "(() => { const r = document.querySelector('main').getBoundingClientRect(); return r.left > 0 && Math.abs(r.left - (innerWidth - r.right)) < 1; })()";
  assert.equal(await evaluate(balancedMargins), true);
  await command("click", "#show-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
  await command("wait", "--fn", "document.activeElement?.id === 'hide-controls'");
  if (await evaluate("document.fullscreenEnabled")) {
    await command("click", "#fullscreen");
    await command("wait", "--fn", "Boolean(document.fullscreenElement)");
    const fullscreenFit = "(() => { const r = document.getElementById('screen').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return r.top === 0 && r.bottom === innerHeight && r.left === m.left && r.right === innerWidth; })()";
    await command("wait", "--fn", fullscreenFit);
    await command("screenshot", join(evidenceDir, `viewer-${process.pid}-fullscreen.png`));
    await command("click", "#hide-controls");
    await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
    assert.equal(await evaluate(fullscreenFit), true);
    assert.equal(await evaluate("document.getElementById('screen').getBoundingClientRect().left"), 0);
    await command("click", "#show-controls");
    await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
    await command("click", "#fullscreen");
    await command("wait", "--fn", "!document.fullscreenElement");
    await command("wait", "--fn", normalFit);
  }
  await command("set", "viewport", "390", "844");
  await command("click", "#hide-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 0");
  assert.equal(await evaluate(balancedMargins), true);
  await command("click", "#show-controls");
  await command("wait", "--fn", "document.querySelector('aside').getBoundingClientRect().width === 72");
  await command("click", "#keyboard");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  const phoneScreenshot = join(evidenceDir, `viewer-${process.pid}-phone.png`);
  await command("wait", "--fn", "document.getAnimations().every(a => a.playState !== 'running')");
  await command("screenshot", phoneScreenshot);
  assert.equal(await evaluate("(() => { const r = document.querySelector('section').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()"), true);
  await evaluate("document.documentElement.dataset.skin = 'daylight'");
  await command("wait", "--fn", "getComputedStyle(document.getElementById('retry')).color === 'rgb(85, 85, 85)'");
  assert.equal(await evaluate(matchingBackgrounds), true);
  const lightScreenshot = join(evidenceDir, `viewer-${process.pid}-light.png`);
  await command("screenshot", lightScreenshot);
  // Match the shared skin rules for both enabled and disabled accent buttons.
  await evaluate("document.documentElement.dataset.skin = 'foundry'");
  await command("wait", "--fn", "getComputedStyle(document.getElementById('send')).color === 'rgb(176, 166, 150)'");
  await command("fill", "#text", "Foundry preview");
  await command("wait", "--fn", "getComputedStyle(document.getElementById('send')).color === 'rgb(28, 21, 12)'");
  const foundryScreenshot = join(evidenceDir, `viewer-${process.pid}-foundry.png`);
  await command("screenshot", foundryScreenshot);
  // A short landscape viewport must keep both the dock and panel scrollable.
  await command("set", "viewport", "844", "390");
  assert.equal(await evaluate("document.documentElement.scrollHeight <= innerHeight && document.querySelector('section').getBoundingClientRect().height <= innerHeight"), true);
  assert.equal(await evaluate("(async () => { document.getElementById('keyboard').click(); await new Promise(requestAnimationFrame); const p = document.querySelector('section'); return !p || p.inert; })()"), true);
  await command("wait", "--fn", "!document.querySelector('section')");
  // Reuse the app's reduced-motion path and verify that a closed panel leaves
  // no focusable controls behind, including during its normal animated exit.
  await evaluate("document.documentElement.dataset.reducedMotion = 'true'");
  await command("click", "#keyboard");
  await command("click", "#keyboard");
  await command("wait", "--fn", "!document.querySelector('section')");
  nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  // Leaving while the credentials request is in flight must abort it. A
  // persisted-page restore must then establish a fresh connection.
  await evaluate(`(() => {
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      if (input !== '/api/desktop-viewer/local/shared') return fetch(input, init);
      window.fetch = fetch;
      window.viewerSignal = init.signal;
      const response = await fetch(input, init);
      await new Promise(resolve => { window.releaseViewerRequest = resolve; });
      return response;
    };
  })()`);
  await command("click", "#retry");
  await command("wait", "--fn", "typeof window.releaseViewerRequest === 'function'");
  assert.equal(await evaluate("(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})); return window.viewerSignal.aborted; })()"), true);
  await evaluate("window.releaseViewerRequest()");
  nextConnection = desktop.nextConnection();
  await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))");
  await nextConnection;
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  await runControlOmb(["new-bot", "--name", "VPS fixture", "--url", fixture.info.url]);
  const { bots } = await api("GET", "/api/bots?messages=0");
  const vpsBot = bots.find((bot: { name: string }) => bot.name === "VPS fixture");
  await api("PATCH", "/api/config", { vps: { sshAlias: "viewer-fixture" } });
  await api("PATCH", `/api/bots/${vpsBot.id}`, { computer: "cloud", cloudBackend: "vps" });
  const vpsControlPath = `/api/bots/${vpsBot.id}/computer/control?threadId=${encodeURIComponent(vpsBot.threadId)}`;
  await withViewerControlLease(async (action, lease) => action === "release"
    ? api("POST", vpsControlPath, { action, controlLeaseId: lease })
    : evaluate(`fetch(${JSON.stringify(vpsControlPath)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:${JSON.stringify(action)},controlLeaseId:${JSON.stringify(lease)}})}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})`), async vpsLease => {
  // Two tabs opening at once share one join instead of the second being refused.
  const [joined] = await evaluate<{joinUrl:string}[]>(`Promise.all([0, 1].map(() => fetch('/api/bots/${vpsBot.id}/computer/join?threadId=${encodeURIComponent(vpsBot.threadId)}&controlLeaseId=${vpsLease}',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>{if(!r.ok)throw new Error(await r.text());return r.json()})))`);
  const viewer = new URL(joined.joinUrl, fixture.info.url);
  assert.equal(viewer.pathname, "/desktop-viewer");
  const target = new URLSearchParams(viewer.hash.slice(1));
  assert.equal(target.get("target"), `vps/${vpsBot.id}`);
  assert.equal(target.get("threadId"), vpsBot.threadId);
  assert.equal(target.get("botId"), vpsBot.id);
  assert.equal(target.get("controlLeaseId"), vpsLease);
  assert.equal(target.has("password"), false);
  await command("click", "#clipboard");
  desktop.sendClipboard("Only on the previous desktop");
  await command("wait", "--fn", "document.getElementById('clipboard-text').value === 'Only on the previous desktop'");
  nextConnection = desktop.nextConnection();
  await Promise.all([nextConnection, command("open", `${fixture.info.url}${joined.joinUrl}`)]);
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  assert.equal(await evaluate("document.querySelector('section') === null || document.querySelector('section').inert"), true);
  await command("click", "#clipboard");
  assert.equal(await evaluate("document.getElementById('clipboard-text').value"), "");
  await command("click", "#clipboard");
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  await command("wait", "--fn", "document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0] === 255");
  nextConnection = desktop.nextConnection();
  await command("click", "#retry");
  await nextConnection;
  await command("wait", "--fn", "document.getElementById('status').textContent === 'Desktop connected'");
  const transportLog = readFileSync(join(scratch, "tunnels.log"), "utf8");
  assert.equal(transportLog.split("open").length - 1, 2);
  assert.ok(transportLog.includes("close "));
  const beforeLogout = desktop.connections();
  assert.equal(await evaluate("fetch('/api/auth/session').then(r=>r.json()).then(s=>s.kind)"), "session");
  assert.equal(await evaluate("fetch('/api/auth/logout',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)"), 200);
  await command("wait", "--fn", "document.getElementById('status').textContent.includes('disconnected')");
  assert.ok(beforeLogout >= 2);

  });
  console.log(JSON.stringify({ ok: true, checks: ["built noVNC renders RFB pixels", "paired status uses app URL", "keyboard, Unicode and Ctrl-Alt-Del", "clipboard sync without Send, including clearing", "matching desktop backgrounds in both themes", "Foundry accent text", "95% fit, full-height fullscreen and fit restoration", "balanced collapsed margins and compact panel header", "native tooltips and reduced-motion panels", "phone and landscape viewports", "reconnect", "page exit aborts pending connection and restore reconnects", "VPS lease take/renew/join/release, synthetic private exec streams and reconnect", "logout closes socket"], logPath: fixture.info.logPath, screenshots: [desktopScreenshot, clipboardScreenshot, phoneScreenshot, lightScreenshot, foundryScreenshot] }));
} catch (error) {
  if (browser) console.error(await agentBrowser(browser.binary, browser.env, ["eval", "document.body.innerText"]).catch(() => "Browser unavailable"));
  throw error;
} finally {
  if (browser) await agentBrowser(browser.binary, browser.env, ["close"], 10_000).catch(() => {});
  await fixture?.close();
  await desktop.close();
  rmSync(scratch, { recursive: true, force: true });
}
}

type FixtureDocker = (...args: string[]) => Promise<string>;
export const NATIVE_VIEWER_ACCEPTANCE_MS = 180_000;
type NativeViewerFixtureState = { started: boolean; viewerId: string; backend: string; frames: number; waiting: boolean; failure: string; ended: boolean };

export function nativeViewerFixtureProgress(state: NativeViewerFixtureState, elapsedMs: number) {
  return { elapsedMs: Math.max(0, Math.floor(elapsedMs)), started: state.started === true, ready: Boolean(state.viewerId), backend: ["qutebrowser", "obscura", "chrome"].includes(state.backend) ? state.backend : "unknown", frameCount: Number.isSafeInteger(state.frames) && state.frames >= 0 ? state.frames : 0, waiting: state.waiting === true, failure: Boolean(state.failure), ended: state.ended === true };
}

export async function nativeFixtureDiagnostics(options: { target: LocalVmTarget; dataDir: string; imageId: string; guestId?: string; docker: FixtureDocker }) {
  const guest = await inspectFixtureGuest(options.docker, options.target.containerName);
  if (guest === undefined) return { guestPresent: false };
  const id = nativeFixtureGuestId(guest, options.target, options.dataDir, options.imageId, options.guestId);
  const detail = guest as { Created?: string; State?: { Status?: string; StartedAt?: string; FinishedAt?: string; Health?: { Status?: string } } };
  const timestamp = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? value : undefined;
  const result = { guestPresent: true, guestId: id, capturedAt: new Date().toISOString(), createdAt: timestamp(detail.Created), startedAt: timestamp(detail.State?.StartedAt), finishedAt: timestamp(detail.State?.FinishedAt), state: ["created", "running", "paused", "restarting", "removing", "exited", "dead"].includes(detail.State?.Status ?? "") ? detail.State!.Status : "unknown", health: ["starting", "healthy", "unhealthy"].includes(detail.State?.Health?.Status ?? "") ? detail.State!.Health!.Status : "unknown", cua: { reported: false, overall: "unknown", checks: 0 }, processes: [] as Array<{ pid: number; classification: string; state: string; startTicks: string }>, otherProcessCount: 0, processProbeFailed: false };
  if (result.state !== "running") return result;
  try {
    const health = JSON.parse(await options.docker(...cuaExecArgs(["call", "health_report", "{}", "--socket", CUA_SOCKET], { container: id }))) as { overall?: string; checks?: unknown[] };
    result.cua = { reported: true, overall: ["ok", "warning", "error", "degraded", "failed"].includes(health.overall ?? "") ? health.overall! : "unknown", checks: Array.isArray(health.checks) ? health.checks.length : 0 };
  } catch {}
  try {
    const raw = JSON.parse(await options.docker("exec", id, "/opt/venv/bin/python", "-I", "-c", `import os,json
rows=[]; other=0
for name in os.listdir('/proc'):
 if not name.isdecimal() or int(name)==os.getpid(): continue
 try:
  fields=open('/proc/'+name+'/stat').read().rsplit(')',1)[1].split()
  argv=open('/proc/'+name+'/cmdline','rb').read(65536).split(bytes([0]))
  executable=os.path.basename(argv[0].decode(errors='replace'))
  kind='qutebrowser' if b'/usr/local/bin/qutebrowser' in argv else 'qt-webengine' if executable=='QtWebEngineProcess' else executable if executable in ['cua-driver','socat','Xvnc','Xtigervnc','supervisord','openbox'] else 'other'
  if kind=='other': other+=1
  elif len(rows)<128: rows.append({'pid':int(name),'classification':kind,'state':fields[0],'startTicks':fields[19]})
 except (FileNotFoundError,ProcessLookupError,PermissionError): pass
print(json.dumps({'processes':rows,'otherProcessCount':other}))`)) as { processes?: Array<{ pid?: unknown; classification?: unknown; state?: unknown; startTicks?: unknown }>; otherProcessCount?: unknown };
    result.processes = (raw.processes ?? []).slice(0, 128).map(row => ({ pid: Number.isSafeInteger(row.pid) ? row.pid as number : 0, classification: ["qutebrowser", "qt-webengine", "cua-driver", "socat", "Xvnc", "Xtigervnc", "supervisord", "openbox"].includes(String(row.classification)) ? String(row.classification) : "other", state: typeof row.state === "string" && /^[RSDZTWXIP]$/.test(row.state) ? row.state : "unknown", startTicks: typeof row.startTicks === "string" && /^\d{1,20}$/.test(row.startTicks) ? row.startTicks : "unknown" }));
    result.otherProcessCount = Number.isSafeInteger(raw.otherProcessCount) ? raw.otherProcessCount as number : 0;
  } catch { result.processProbeFailed = true; }
  return result;
}

async function inspectFixtureGuest(docker: FixtureDocker, reference: string): Promise<unknown | undefined> {
  try {
    const rows: unknown = JSON.parse(await docker("inspect", reference));
    assert.ok(Array.isArray(rows) && rows.length === 1, "Expected exactly one inspected fixture guest.");
    return rows[0];
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: unknown };
    if (failure.code === 1 && typeof failure.stderr === "string" && [`error: no such object: ${reference}`, `error: no such container: ${reference}`].includes(failure.stderr.trim().toLowerCase())) return undefined;
    throw error;
  }
}

export function nativeFixtureGuestId(value: unknown, target: LocalVmTarget, dataDir: string, imageId: string, capturedId?: string): string {
  const guest = value as { Id?: string; Name?: string; Image?: string; Config?: { Image?: string; Labels?: Record<string, string> }; Mounts?: Parameters<typeof dockerWorkspaceMountIsSafe>[0] };
  assert.ok(target.quteProfile && [target.workspaceDir, target.quteProfile.source].every(directory => {
    const path = relative(resolve(dataDir), resolve(directory));
    return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  }), "Fixture guest mounts must belong to its disposable data directory.");
  assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
  assert.match(guest?.Id ?? "", /^[a-f0-9]{64}$/);
  if (capturedId) assert.equal(guest.Id, capturedId, "Fixture guest identity changed.");
  assert.equal(guest.Name, `/${target.containerName}`);
  assert.equal(guest.Image, imageId);
  assert.equal(guest.Config?.Image, IMAGE);
  const labels = guest.Config?.Labels;
  for (const [key, expected] of Object.entries({ [OPENBOT_MANAGED_LABEL]: "1", [OPENBOT_WORKSPACE_LABEL]: "1", [OPENBOT_TARGET_LABEL]: target.label, [OPENBOT_DRIVER_LABEL]: CUA_DRIVER_VERSION, [OPENBOT_BASE_IMAGE_LABEL]: BASE_IMAGE_DIGEST, [OPENBOT_IMAGE_LAYER_LABEL]: IMAGE_LAYER_VERSION })) assert.equal(labels?.[key], expected, `Fixture guest label ${key} does not match.`);
  assert.ok(dockerWorkspaceMountIsSafe(guest.Mounts, "linux", target.workspaceDir, "docker", target.quteProfile), "Fixture guest mounts do not match its owned profile.");
  return guest.Id!;
}

export async function cleanupNativeViewerFixture(options: { harness?: VerificationServer; target?: LocalVmTarget; imageId?: string; guestId?: string; docker: FixtureDocker; directory: string }): Promise<void> {
  const { harness, target, imageId, docker, directory } = options;
  let cleanupGuestId = options.guestId;
  try {
    if (harness) {
      await waitForExit(harness.child, { signal: "SIGTERM" });
      assert.ok(harness.child.exitCode !== null || harness.child.signalCode !== null, "Fixture server exit could not be confirmed.");
    }
    if (target) {
      assert.ok(harness && imageId, "Fixture guest cleanup is missing its captured owner or image.");
      const guest = await inspectFixtureGuest(docker, target.containerName);
      if (guest !== undefined) {
        const id = nativeFixtureGuestId(guest, target, harness.info.dataDir, imageId, options.guestId);
        cleanupGuestId = id;
        await docker("rm", "-f", id);
        assert.equal(await inspectFixtureGuest(docker, id), undefined, "Fixture guest removal could not be confirmed.");
        console.log(JSON.stringify({ nativeViewerGuestRemoved: true, guestId: id }));
      } else if (options.guestId) {
        assert.equal(await inspectFixtureGuest(docker, options.guestId), undefined, "Captured fixture guest still exists.");
      }
    }
    await harness?.close();
    rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    console.error(JSON.stringify({ nativeViewerCleanupFailed: true, container: target?.containerName, guestId: cleanupGuestId, retainedDataDir: harness?.info.dataDir, retainedFixtureHome: directory, serverLogPath: harness?.info.logPath, reason: String(error) }));
    throw error;
  }
}

async function verifyNativeProfileDesktop(): Promise<void> {
  if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Native viewer qualification requires Linux x64.");
  const required = (name: string, legacy: string) => { const value = process.env[name] ?? process.env[legacy]; if (!value?.startsWith("/")) throw new Error(`Set ${name} to an explicit absolute path.`); return value; };
  const binaryPath = required("OPENBOT_VERIFY_BROWSER_BINARY", "OMB_VERIFY_BROWSER_BINARY"), executablePath = required("OPENBOT_VERIFY_BROWSER_CHROME", "OMB_VERIFY_BROWSER_CHROME"), obscuraBinaryPath = required("OPENBOT_VERIFY_OBSCURA_BIN", "OMB_VERIFY_OBSCURA_BIN"), resourcesPath = required("OPENBOT_VERIFY_NATIVE_RESOURCES", "OMB_VERIFY_NATIVE_RESOURCES"), runtimeBinaryPath = required("OPENBOT_VERIFY_DOCKER_BIN", "OMB_VERIFY_DOCKER_BIN");
  const { createProxyHandler } = await import(pathToFileURL(join(root, "dist-companion/proxy.js")).href) as typeof import("../companion/src/proxy.ts");
  const bundle = browserBundleSpec("linux-x64"), hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  assert.equal(hash(binaryPath), bundle.engine.sha256); assert.equal(hash(executablePath), bundle.chrome.executableSha256);
  assert.equal(hash(obscuraBinaryPath), bundle.obscura!.executableSha256); assert.equal(hash(join(dirname(obscuraBinaryPath), "obscura-worker")), bundle.obscura!.workerSha256);
  const directory = mkdtempSync(join(tmpdir(), "openbot-real-viewer-")); mkdirSync(join(directory, "tmp"));
  const run = promisify(execFile), docker = async (...args: string[]) => (await run(runtimeBinaryPath, args, { env: { HOME: directory, PATH: "/usr/bin:/bin" }, timeout: 15000, maxBuffer: 1024 * 1024 })).stdout.trim();
  const diagnosticDocker = async (...args: string[]) => (await run(runtimeBinaryPath, args, { env: { HOME: directory, PATH: "/usr/bin:/bin" }, timeout: 5000, maxBuffer: 32 * 1024 })).stdout.trim();
  let harness: VerificationServer | undefined, guestId: string | undefined, imageId: string | undefined, target: LocalVmTarget | undefined, ui: { binary: string; env: NodeJS.ProcessEnv } | undefined;
  let proxy: ReturnType<typeof createProxyHandler> | undefined, renewal: ReturnType<typeof setInterval> | undefined;
  const servers: Server[] = [], sockets = new Set<Duplex>(), streams: AbortController[] = [];
  const viewStates: Array<{ state: NativeViewerFixtureState; startedAt: number }> = [];
  let phase = "prerequisites", pageReads = 0; const submitted: string[] = [];
  const listen = async (server: Server) => { servers.push(server); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); return (server.address() as { port: number }).port; };
  const wait = async (predicate: () => boolean | Promise<boolean>, ms = 15000) => { const deadline = Date.now() + ms; while (!await predicate()) { if (Date.now() >= deadline) throw new Error("Native viewer assertion did not settle within its deadline."); await new Promise(resolve => setTimeout(resolve, 100)); } };
  try {
    imageId = await docker("image", "inspect", "--format", "{{.Id}}", IMAGE); assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
    const nonce = randomBytes(12).toString("hex"), expectedText = `${nonce} 世界`;
    const page = createServer((req, res) => {
      if (req.url === "/submit" && req.method === "POST") { let value = ""; req.on("data", chunk => { value += chunk; }); req.on("end", () => { submitted.push(new URLSearchParams(value).get("name") ?? ""); res.end("ok"); }); return; }
      if (req.url !== "/") { res.writeHead(404).end(); return; }
      pageReads++; res.setHeader("content-type", "text/html"); res.end('<!doctype html><html><body style="background:rgb(19,165,103);height:100vh;margin:0"><form><input id="name" name="name" autofocus style="position:fixed;left:100px;top:100px;width:300px;height:60px;background:#fc0;font-size:28px"><button>Submit</button></form><script>document.querySelector("form").onsubmit=async e=>{e.preventDefault();await fetch("/submit",{method:"POST",body:new URLSearchParams(new FormData(e.target))});document.body.style.background="rgb(50,80,220)"}</script></body></html>');
    });
    const pagePort = await listen(page);
    harness = await launchVerificationServer(process.env, undefined, undefined, { binaryPath, executablePath, native: { obscuraBinaryPath, resourcesPath, runtimeBinaryPath } });
    console.log(JSON.stringify({ nativeViewerFixture: true, ...harness.info }));
    const api = fixtureApi(harness.info.url), profile = `native-viewer-${nonce}`;
    await runControlOmb(["new-bot", "--name", `Viewer A ${nonce}`, "--url", harness.info.url]); await runControlOmb(["new-bot", "--name", `Viewer B ${nonce}`, "--url", harness.info.url]);
    const inventory = (await api("GET", "/api/bots?messages=0")).bots as Array<{ id: string; name: string; threadId: string; busy?: boolean }>;
    const a = inventory.find(bot => bot.name === `Viewer A ${nonce}`)!, b = inventory.find(bot => bot.name === `Viewer B ${nonce}`)!; assert.ok(a && b);
    const identity = { profileId: profile, partitionId: profile }, scope = { botId: a.id, profile: identity };
    target = perBotLocalVmTarget(browserRecipientOwnerId(scope), browserRecipientDataDir(harness.info.dataDir, scope));
    await api("PATCH", "/api/config", { features: { browser: true }, browserEngine: { engine: "dual", egress: { allow: [`127.0.0.1:${pagePort}`] } }, browserProfiles: [{ id: profile, name: "Isolated shared native viewer" }], localVm: { mode: "per-bot" } });
    for (const bot of [a, b]) await api("PATCH", `/api/bots/${bot.id}`, { browser: true, browserProfile: profile, computer: "vm" });
    const view = async (bot: typeof a) => {
      const abort = new AbortController(); streams.push(abort);
      const state: NativeViewerFixtureState = { started: false, viewerId: "", backend: "", frames: 0, waiting: false, failure: "", ended: false }, startedAt = Date.now(); viewStates.push({ state, startedAt });
      const progress = () => console.log(JSON.stringify({ nativeViewerProgress: nativeViewerFixtureProgress(state, Date.now() - startedAt), acceptanceWindowMs: NATIVE_VIEWER_ACCEPTANCE_MS }));
      const timer = setInterval(progress, 10_000), timeout = setTimeout(() => { state.failure = "Native viewer acceptance window expired."; abort.abort(); }, NATIVE_VIEWER_ACCEPTANCE_MS);
      progress();
      try {
      const response = await fetch(`${harness!.info.url}/api/bots/${bot.id}/browser/live?threadId=${bot.threadId}`, { signal: abort.signal }); assert.equal(response.status, 200); state.started = true;
      const decoder = new TextDecoder(); let pending = "";
      void (async () => {
        for await (const bytes of response.body!) {
          pending += decoder.decode(bytes, { stream: true }); if (pending.length > 5 * 1024 * 1024) throw new Error("Oversized SSE fixture event.");
          for (let boundary = pending.indexOf("\n\n"); boundary >= 0; boundary = pending.indexOf("\n\n")) {
            const event = pending.slice(0, boundary); pending = pending.slice(boundary + 2);
            const type = /^event: (.+)$/m.exec(event)?.[1], data = /^data: (.+)$/m.exec(event)?.[1]; if (!data) continue;
            const value = JSON.parse(data);
            if (type === "waiting") state.waiting = true;
            if (type === "ready") { state.viewerId = typeof value.viewerId === "string" ? value.viewerId : ""; state.backend = ["qutebrowser", "obscura", "chrome"].includes(value.backend) ? value.backend : "unknown"; state.waiting = false; }
            if (type === "error") state.failure = "Native viewer SSE reported a failure.";
            if (type === "frame") { state.frames++; assert.ok(Buffer.from(value.data, "base64").length > 100); if (state.viewerId) void api("POST", `/api/bots/${bot.id}/browser/action?threadId=${bot.threadId}`, { type: "ack", viewerId: state.viewerId, seq: value.seq }).catch(() => {}); }
          }
        }
        state.ended = true; if (!abort.signal.aborted) state.failure = "Native viewer SSE ended unexpectedly.";
      })().catch(() => { state.ended = true; if (!abort.signal.aborted) state.failure = "Native viewer SSE parsing or transport failed."; });
      await wait(() => { if (state.failure) throw new Error(state.failure); return Boolean(state.viewerId && state.frames); }, Math.max(1, NATIVE_VIEWER_ACCEPTANCE_MS - (Date.now() - startedAt)));
      assert.equal(state.backend, "qutebrowser");
      return { state, close: () => abort.abort(), action: (body: unknown) => api("POST", `/api/bots/${bot.id}/browser/action?threadId=${bot.threadId}`, { ...body as object, viewerId: state.viewerId }) };
      } finally { clearInterval(timer); clearTimeout(timeout); progress(); }
    };
    phase = "native v1 startup"; const first = await view(a); guestId = nativeFixtureGuestId(await inspectFixtureGuest(docker, target.containerName), target, harness.info.dataDir, imageId);
    phase = "allowed host loopback navigation"; await first.action({ type: "take" }); await first.action({ type: "navigate", url: `http://127.0.0.1:${pagePort}/` }); await wait(() => pageReads === 1); await first.action({ type: "release" });
    phase = "shared actor handoff"; const second = await view(b); assert.equal(await docker("inspect", "--format", "{{.Id}}", target.containerName), guestId); assert.equal(pageReads, 1);
    first.close(); second.close();
    const creator = await view(a); creator.close();
    await api("DELETE", `/api/bots/${a.id}`);
    assert.equal(await docker("inspect", "--format", "{{.Id}}", target.containerName), guestId); assert.equal(pageReads, 1);
    const token = randomBytes(32).toString("base64url"), device = { id: `fixture-${nonce}`, cloudDesktopAccess: true, browserControlAccess: true };
    proxy = createProxyHandler({ harnessPort: Number(new URL(harness.info.url).port), authenticate: value => value === token ? device : null, redeem: () => ({ error: "Fixture device is already paired" }), serverName: () => "Isolated native viewer" });
    const companion = createServer(proxy); companion.on("upgrade", proxy.upgrade); const companionPort = await listen(companion);
    const paired = async (method: string, path: string, body?: unknown) => { const response = await fetch(`http://127.0.0.1:${companionPort}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const value = await response.json(); if (!response.ok) throw new Error(`Companion ${method} ${path.split("?")[0]} failed ${response.status}: ${JSON.stringify(value)}`); return value; };
    phase = "surviving member direct desktop take"; const lease = randomBytes(24).toString("base64url"), control = `/api/bots/${b.id}/computer/control?threadId=${b.threadId}`;
    assert.equal((await paired("POST", control, { action: "take", controlLeaseId: lease })).owned, true);
    let renewFailed = false; renewal = setInterval(() => { void paired("POST", control, { action: "renew", controlLeaseId: lease }).then(value => { if (!value.owned) renewFailed = true; }, () => { renewFailed = true; }); }, 20000);
    const joined = await paired("POST", `/api/bots/${b.id}/local-computer/join?threadId=${b.threadId}&controlLeaseId=${lease}`, {}), handle = joined.viewer as { id: string; basePath: string; metadataPath: string; socketPath: string };
    assert.match(handle.id, /^[A-Za-z0-9_-]{32}$/); assert.equal((await fetch(`http://127.0.0.1:${companionPort}${handle.metadataPath}`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${companionPort}${handle.metadataPath}`, { headers: { authorization: `Bearer ${token}`, origin: "http://untrusted.invalid" } })).status, 403);
    const capability = randomBytes(24).toString("base64url"), prefix = `/qualified-viewer/${capability}/`; let adapterPort = 0;
    const route = (url: string | undefined) => { const path = url?.startsWith(prefix) ? url.slice(prefix.length) : ""; return /^(?:vnc\.html|metadata|websockify|LICENSE\.txt|(?:core|vendor)\/(?:[\w-]+\/)*[\w.-]+\.js)$/.test(path) && !path.split("/").includes("..") ? `${handle.basePath}${path}` : null; };
    const adapter = createServer((req, res) => {
      const path = route(req.url); if (!path || req.method !== "GET" || req.headers.host !== `127.0.0.1:${adapterPort}`) { res.writeHead(404).end(); return; }
      const upstream = request({ host: "127.0.0.1", port: companionPort, path, headers: { authorization: `Bearer ${token}` } }, response => { res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res); }); upstream.on("error", () => res.destroy()); res.once("close", () => upstream.destroy()); upstream.end();
    });
    adapter.on("upgrade", (req, socket, head) => {
      const path = route(req.url); sockets.add(socket); socket.once("close", () => sockets.delete(socket)); socket.on("error", () => {});
      if (path !== handle.socketPath || req.headers.host !== `127.0.0.1:${adapterPort}` || req.headers.origin !== `http://127.0.0.1:${adapterPort}`) { socket.destroy(); return; }
      const upstream = request({ host: "127.0.0.1", port: companionPort, path, headers: { authorization: `Bearer ${token}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": String(req.headers["sec-websocket-key"]), "sec-websocket-version": "13" } });
      upstream.on("error", () => socket.destroy()); upstream.once("response", response => { response.resume(); socket.destroy(); });
      upstream.once("upgrade", (response, remote, remoteHead) => { sockets.add(remote); remote.once("close", () => { sockets.delete(remote); socket.destroy(); }); remote.on("error", () => socket.destroy()); socket.once("close", () => remote.destroy()); socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${response.headers["sec-websocket-accept"]}\r\n\r\n`); if (head.length) remote.write(head); if (remoteHead.length) socket.write(remoteHead); socket.pipe(remote).pipe(socket); }); upstream.end();
    }); adapterPort = await listen(adapter);
    const env = sessionEnv({ home: directory, session: `native-viewer-${process.pid}`, chrome: executablePath }); ui = { binary: binaryPath, env };
    const command = (...args: string[]) => agentBrowser(binaryPath, env, args), evaluate = async <T = unknown>(script: string) => (await command("eval", script)).result as T;
    phase = "trusted Companion noVNC render"; await command("open", `http://127.0.0.1:${adapterPort}${prefix}vnc.html`); await command("wait", "--fn", "document.getElementById('status').textContent === 'Connected'");
    const colors = `(red,green,blue)=>{const c=document.querySelector('#screen canvas');if(!c||!c.width)return 0;const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<p.length;i+=4)if(Math.abs(p[i]-red)<15&&Math.abs(p[i+1]-green)<15&&Math.abs(p[i+2]-blue)<15)n++;return n}`;
    await command("wait", "--fn", `(${colors})(19,165,103)>2000`);
    const point = await evaluate<{ x: number; y: number }>(`(()=>{const c=document.querySelector('#screen canvas'),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data,r=c.getBoundingClientRect();for(let y=0;y<c.height;y++){let start=-1;for(let x=0;x<c.width;x++){const i=(y*c.width+x)*4,match=p[i]>240&&p[i+1]>190&&p[i+1]<220&&p[i+2]<20;if(match&&start<0)start=x;if(!match&&start>=0){if(x-start>100)return{x:r.left+(start+x)/2*r.width/c.width,y:r.top+y*r.height/c.height};start=-1}}}throw Error('Native input not visible')})()`);
    phase = "native RFB pointer and Unicode input"; await command("mouse", "move", String(Math.round(point.x)), String(Math.round(point.y))); await command("mouse", "down", "left"); await command("mouse", "up", "left");
    await command("fill", "#text", `${expectedText}\n`); await command("click", "#send"); await wait(() => submitted.length === 1); assert.deepEqual(submitted, [expectedText]);
    await command("wait", "--fn", `(${colors})(50,80,220)>2000`);
    await command("click", "#retry"); await command("wait", "--fn", "document.getElementById('status').textContent === 'Connected'"); await command("wait", "--fn", `(${colors})(50,80,220)>2000`);
    assert.equal(pageReads, 1); assert.deepEqual(submitted, [expectedText]); assert.equal(renewFailed, false);
    const screenshot = harness.info.logPath.replace(/\.log$/, "-native-companion.png"); await command("screenshot", screenshot);
    phase = "captured handle release and profile stop/delete"; await paired("POST", `/api/bots/${b.id}/computer/viewer-close?viewerId=${handle.id}`, {});
    await command("wait", "--fn", "document.getElementById('status').textContent === 'Disconnected'"); clearInterval(renewal); renewal = undefined;
    assert.equal((await paired("POST", control, { action: "check", controlLeaseId: lease, observe: true })).owned, false);
    await api("POST", `/api/bots/${b.id}/local-computer/stop`, {});
    await api("PATCH", "/api/config", { browserProfiles: [] });
    console.log(JSON.stringify({ ok: true, logPath: harness.info.logPath, screenshot, checks: ["actual hardened profile guest and shared live Qutebrowser across two assigned bots", "native v1 ready and actual frames", "surviving member takes desktop directly after creator deletion without an intervening browser viewer", "production Companion authenticated private handle", "trusted packaged noVNC renders actual guest pixels", "real RFB pointer/Unicode keyboard submits once", "reconnect preserves page and does not replay submission", "exact handle close releases captured lease"], limits: ["UI renderer is pinned Chrome Headless Shell", "same-host Docker qualification, not independent remote VPS or Android device proof"] }));
  } catch (error) {
    console.error(JSON.stringify({ nativeViewerPhase: phase, pageReads, submissions: submitted.length, guestId, serverLogPath: harness?.info.logPath, views: viewStates.map(({ state, startedAt }) => nativeViewerFixtureProgress(state, Date.now() - startedAt)) }));
    if (harness && target && imageId) {
      try { console.error(JSON.stringify({ nativeViewerGuestDiagnostics: await nativeFixtureDiagnostics({ target, dataDir: harness.info.dataDir, imageId, guestId, docker: diagnosticDocker }) })); }
      catch { console.error(JSON.stringify({ nativeViewerGuestDiagnosticsUnavailable: true, container: target.containerName })); }
    }
    throw error;
  } finally {
    clearInterval(renewal); streams.forEach(stream => stream.abort());
    if (ui) await agentBrowser(ui.binary, ui.env, ["close"], 10000).catch(() => {});
    try {
      await proxy?.closeViewers();
    } finally {
      for (const socket of sockets) socket.destroy();
      try {
        await Promise.all(servers.map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
      } finally {
        await cleanupNativeViewerFixture({ harness, target, imageId, guestId, docker, directory });
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--native-profile")) await verifyNativeProfileDesktop();
  else await verifySyntheticDesktopViewer();
}
