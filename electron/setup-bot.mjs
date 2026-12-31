import { createHash, createPublicKey, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { bundledPilot } from "./setup-pilot.mjs";
import { workerIdentity } from "./execution-worker.mjs";
import { SCRIPT_DIGEST, setupTransport } from "./setup-bot-ssh.mjs";

const roles = ["main", "second"];
const stable = /^[A-Za-z0-9_-]{4,128}$/;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const prerequisites = new Set(["tailscale", "ss", "systemctl", "runuser", "useradd", "findmnt", "mkswap",
  "node", "node24", "codex", "codex-code-mode-host", "ssh", "docker", "python-csv", "python-sqlite",
  "agy", "bwrap", "bwrap-system"]);
let busy = false;

function check(ok) {
  if (!ok) throw new Error("Check the installation identity and receipts.");
}

function validPin(pin) {
  return pin && typeof pin.version === "string" && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(pin.version)
    && /^[a-f0-9]{40}$/.test(pin.commit) && digest.test(pin.manifest) && Object.keys(pin).length === 3;
}

export function setupJournal(dir, storage) {
  check(storage.isEncryptionAvailable());
  const file = join(dir, "server-setup.bin");
  return {
    read() {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      check(stat.isFile() && stat.nlink === 1 && stat.size <= 32_768);
      return JSON.parse(storage.decryptString(readFileSync(file)));
    },
    write(record, first) {
      const data = storage.encryptString(JSON.stringify(record));
      const options = { mode: 0o600, flag: "wx", flush: true };
      if (first) return writeFileSync(file, data, options);
      const temp = file + "." + randomUUID();
      writeFileSync(temp, data, options);
      try { renameSync(temp, file); }
      catch (error) { unlinkSync(temp); throw error; }
    },
  };
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validProbe(probe, role) {
  if (!probe || probe.role !== role || !digest.test(probe.host) || !Array.isArray(probe.missing) ||
      probe.missing.length > 16 || new Set(probe.missing).size !== probe.missing.length ||
      probe.missing.some(name => !prerequisites.has(name))) return false;
  if (probe.tailnet) return ["absent", "login"].includes(probe.tailnet) && probe.self_id === undefined &&
    probe.own_ip === undefined && probe.missing.includes("tailscale") === (probe.tailnet === "absent");
  if (typeof probe.self_id !== "string" || !stable.test(probe.self_id) || !isIPv4(probe.own_ip)) return false;
  const [a, b] = probe.own_ip.split(".").map(Number);
  return a === 100 && b >= 64 && b < 128;
}

function targetOf(role, probes, deviceId, worker) {
  const own = probes[role], peer = probes[role === "main" ? "second" : "main"];
  const dns = own.dns;
  check(typeof dns === "string" && dns.length <= 253);
  if (role === "main") check(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(dns));
  return {
    role, host: own.host, self_id: own.self_id, own_ip: own.own_ip, peer_id: peer.self_id, peer_ip: peer.own_ip, dns,
    ...(role === "main" ? { primary: deviceId, worker } : { primary: null }),
  };
}

const packages = new Map([["node", "nodejs"], ["ssh", "openssh-client"], ["docker", "docker-ce-cli"],
  ["tailscale", "tailscale"], ["bwrap", "bubblewrap"], ["codex", "codex"], ["codex-code-mode-host", "codex-code-mode-host"], ["agy", "agy"]]);

async function prepareHosts({ probes, profiles, saved, send, progress, approvePackage, login, deviceId, worker }) {
  check(probes.main.host !== probes.second.host);
  for (const field of ["self_id", "own_ip"]) {
    if (!probes.main.tailnet && !probes.second.tailnet) check(probes.main[field] !== probes.second[field]);
  }
  for (const role of roles) {
    const { missing, tailnet } = probes[role];
    if (missing.length) {
      progress(`${role === "main" ? "Main" : "Second"} needs trusted prerequisites: ${missing.join(", ")}`);
      check(!saved && approvePackage && missing.every(name => packages.has(name)));
    }
    check(!tailnet || !saved);
  }
  async function install(role, name, target) {
    const probe = probes[role];
    progress(`Check ${packages.get(name)} on ${profiles[role].alias}`);
    const result = await send(role, "plan-package", { name, probe, target });
    const { plan } = result;
    check(isDeepStrictEqual(result.probe, probe) && plan?.name === name && plan.package === packages.get(name));
    if (["codex", "codex-code-mode-host", "agy"].includes(name)) check(digest.test(plan.sha256) && !plan.version);
    else check(/^[0-9][A-Za-z0-9.+:~_-]{0,127}$/.test(plan.version) && !plan.sha256);
    check(await approvePackage({ ...plan, role, alias: profiles[role].alias, host: probe.host }));
    const installed = await send(role, "install-package", { name, probe, target, plan, approved: true });
    check(isDeepStrictEqual(installed.plan, plan));
    const next = await send(role, "probe");
    check(validProbe(next, role) && next.host === probe.host && !next.missing.includes(name) &&
      (probe.tailnet || (next.self_id === probe.self_id && next.own_ip === probe.own_ip && next.dns === probe.dns)));
    probes[role] = next;
  }
  for (const role of roles) {
    const original = probes[role];
    if (original.tailnet === "absent") await install(role, "tailscale");
    if (probes[role].tailnet === "login") {
      check(await login(role, "tailscale"));
      probes[role] = await send(role, "probe");
    }
    check(validProbe(probes[role], role) && probes[role].host === original.host &&
      !probes[role].tailnet && probes[role].self_id !== deviceId);
  }
  for (const field of ["self_id", "own_ip"]) check(probes.main[field] !== probes.second[field]);
  for (const role of roles) {
    const pending = new Set(probes[role].missing);
    for (const name of pending) {
      if (probes[role].missing.includes(name)) await install(role, name, targetOf(role, probes, deviceId, worker));
      if (role === "main" && name === "codex" && probes.main.missing.includes("codex-code-mode-host")) {
        pending.add("codex-code-mode-host");
      }
    }
    check(!probes[role].missing.length);
  }
}

async function rollbackPair({ saved, targets, send, journal, approveRollback, profiles }) {
  const source = saved.pin;
  const states = {};
  let pin;
  for (const role of roles) {
    const target = targets[role];
    const state = await send(role, "inspect", { pin: source, target });
    check(isDeepStrictEqual(state?.inventory?.target, target) && isDeepStrictEqual(state.missing, []) &&
      (role !== "main" || state.environmentId === saved.environmentId));
    const peer = targets[role === "main" ? "second" : "main"].host;
    const completed = state.active !== source.version;
    const destination = completed ? state.change?.destination : state.previous;
    check(validPin(destination) && (!pin || isDeepStrictEqual(pin, destination)));
    pin = destination;
    const [major, minor, patch] = source.version.split(".");
    const [a, b, c] = pin.version.split(".");
    check(a === major && b === minor && Number(c) < Number(patch) && pin.commit !== source.commit);
    const change = completed ? state.change : state.pending;
    if (completed || change) {
      check(change?.action === "rollback" && change.peer === peer &&
        isDeepStrictEqual(change.source, source) && isDeepStrictEqual(change.destination, pin));
    }
    if (completed) check(state.active === pin.version && state.phase === "ready" && !state.pending && change.health === "verified");
    else check(state.pending ? state.phase === "switching" : state.phase === "ready");
    states[role] = { completed, pending: state.pending };
  }
  check(!(states.main.completed || states.main.pending) || states.second.completed);
  const review = async (role, action, extra = {}) => {
    const target = targets[role];
    const result = await send(role, action, { pin, target, source, ...extra,
      ...(role === "main" ? { environmentId: saved.environmentId } : {}) });
    check(isDeepStrictEqual(result.target, target) && isDeepStrictEqual(result.pin, pin) &&
      result.status === (action === "review-rollback" ? "switch-ready" : "service-verified") &&
      Number.isSafeInteger(result.verifiedAt));
    return result;
  };
  const pending = roles.map(role => states[role].pending).filter(Boolean);
  const confirmRestart = pending.some(item => item.attempted && item.service === "inactive");
  const recovery = await approveRollback({ profiles, source, pin, confirmRestart });
  check(["retain", "backup-verified"].includes(recovery) && pending.every(item => item.recovery === recovery));
  const apply = (role, proof) => review(role, "apply-rollback", { approved: true, proof, recovery, confirmRestart });
  if (!states.second.completed) {
    const mainReady = await review("main", "review-rollback");
    if (states.second.pending?.service !== "active") await review("second", "review-rollback");
    await apply("second", mainReady);
  }
  const proof = await review("second", "verify");
  if (!states.main.completed) await apply("main", proof);
  const main = await review("main", "verify");
  check(main.environmentId === saved.environmentId);
  await review("second", "verify");
  journal.write({ ...saved, script: SCRIPT_DIGEST, pin }, false);
  return { status: "rollback-verified", version: pin.version };
}

export async function provisionPair({ profiles, transport, worker, journal, progress, showCode, approvePackage, approveLogin, approveRollback }) {
  const { main, second } = profiles;
  check(main.alias.toLowerCase() !== second.alias.toLowerCase() && main.hostname !== second.hostname);
  progress("Check the laptop and both saved host keys");
  const deviceId = await transport.primary();
  check(typeof deviceId === "string" && stable.test(deviceId) && /^[a-zA-Z0-9_-]{59}$/.test(worker));
  const hosts = { main: await transport.pin(main), second: await transport.pin(second) };
  check(hosts.main.key !== hosts.second.key);
  const assignment = hash([hosts.main, hosts.second, deviceId, worker]);
  const saved = journal.read();
  if (transport.pilotPin) {
    check(validPin(transport.pilotPin) && (!saved || isDeepStrictEqual(saved.pin, transport.pilotPin)));
  }
  if (saved !== null) {
    check(saved?.schema === 1 && saved.assignment === assignment && validPin(saved.pin) &&
      (saved.complete === true ? uuid.test(saved.environmentId) : saved.complete === false &&
        saved.script === SCRIPT_DIGEST && /^[A-Za-z0-9_-]{43}$/.test(saved.secret)));
  }
  const send = (role, action, body = {}, secret = "") => {
    progress(`${action} · ${role}`);
    return transport.send(hosts[role], { action, role, ...body }, secret);
  };
  const probes = {};
  for (const role of roles) {
    probes[role] = await send(role, "probe");
    check(validProbe(probes[role], role) && probes[role].self_id !== deviceId);
  }
  const login = async (role, commit) => {
    const host = probes[role].host;
    const provider = commit === "tailscale" ? "Tailscale" : role === "main" ? "Codex" : "AGY";
    if (!await approveLogin?.({ provider, role, alias: profiles[role].alias, host })) return false;
    progress(`Sign in to ${provider} on ${profiles[role].alias}`);
    await transport.login(hosts[role], role, host, commit);
    return true;
  };
  await prepareHosts({ probes, profiles, saved, send, progress, approvePackage, login, deviceId, worker });
  if (approveRollback) {
    const targets = Object.fromEntries(roles.map(role => [role, targetOf(role, probes, deviceId, worker)]));
    check(saved?.complete && saved.binding === hash(targets));
    return rollbackPair({ saved, targets, send, journal, approveRollback, profiles });
  }
  let pin = saved?.pin ?? transport.pilotPin ?? await send("main", "resolve");
  check(validPin(pin));
  const targets = {};
  const changes = [];
  for (const role of roles) {
    targets[role] = targetOf(role, probes, deviceId, worker);
    let inspected = await send(role, "inspect", { pin, target: targets[role] });
    check(isDeepStrictEqual(inspected?.inventory?.target, targets[role]));
    check(isDeepStrictEqual(inspected.missing, []) ||
      isDeepStrictEqual(inspected.missing, ["systemd-zram-generator"]));
    if (inspected.missing.length) {
      check(!saved && inspected.active === null &&
        isDeepStrictEqual(inspected.missing, ["systemd-zram-generator"]) &&
        await approvePackage?.({ role, alias: profiles[role].alias, host: targets[role].host,
          package: "systemd-zram-generator" }));
      const installed = await send(role, "install-zram", { pin, target: targets[role], approved: true });
      check(installed.status === "prerequisite-ready" && installed.role === role &&
        installed.package === "systemd-zram-generator" && isDeepStrictEqual(installed.pin, pin) &&
        isDeepStrictEqual(installed.target, targets[role]));
      inspected = await send(role, "inspect", { pin, target: targets[role] });
      check(isDeepStrictEqual(inspected.missing, []));
    }
    const { inventory, active, phase, change } = inspected;
    check(isDeepStrictEqual(inventory.target, targets[role]));
    if (saved?.complete && active !== pin.version) {
      check(phase === "ready" && change?.health === "verified" && ["upgrade", "rollback"].includes(change.action) &&
        change.peer === probes[role === "main" ? "second" : "main"].host &&
        isDeepStrictEqual(change.source, saved.pin) && validPin(change.destination) && active === change.destination.version);
      changes.push(change);
    } else {
      check(saved ? (active === pin.version || (!saved.complete && active === null)) : active === null);
    }
  }
  const binding = hash(targets);
  if (saved) check(saved.binding === binding);
  if (changes.length) {
    check(!transport.pilotPin && changes.length === 2 && changes[0].action === changes[1].action &&
      isDeepStrictEqual(changes[0].destination, changes[1].destination));
    pin = changes[0].destination;
  }
  const base = { schema: 1, assignment, binding, script: SCRIPT_DIGEST, pin };
  async function service(role, action, extra = {}, secret = "") {
    const target = targets[role];
    const result = await send(role, action, { pin, target, ...extra }, secret);
    check(result.role === role && isDeepStrictEqual(result.pin, pin) && isDeepStrictEqual(result.target, target));
    check(result.status === (action === "stage" ? "staged" : "service-verified"));
    if (role === "main" && action !== "stage") check(uuid.test(result.environmentId));
    return result;
  }
  let expected = saved?.environmentId;
  if (!saved?.complete) {
    const secret = saved?.secret ?? randomBytes(32).toString("base64url");
    if (!saved) journal.write({ ...base, complete: false, secret }, true);
    for (const role of roles) await service(role, "stage");
    await service("second", "activate", {}, secret);
    expected = (await service("main", "activate", {}, secret)).environmentId;
  }
  await service("second", "verify");
  const { environmentId } = await service("main", "verify");
  check(expected === environmentId);
  if (!saved?.complete || changes.length) journal.write({ ...base, complete: true, environmentId }, false);
  const origin = "https://" + targets.main.dns;
  const pair = await service("main", "pair", { environmentId });
  check(pair.environmentId === environmentId);
  if (pair.pairing?.expired === true) {
    await showCode({ expired: true, origin });
  } else if (pair.pairing !== null) {
    const { code, expiresAt } = pair.pairing;
    check(/^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/.test(code) &&
      Number.isSafeInteger(expiresAt) && expiresAt > Date.now() && expiresAt <= Date.now() + 610_000);
    if (await showCode({ code, expiresAt, origin })) {
      const receipt = await service("main", "acknowledge", { environmentId, code });
      check(receipt.environmentId === environmentId);
      if (receipt.pairing?.expired === true) await showCode({ expired: true, origin });
      else check(receipt.pairing === null);
    }
  }
  if (approveLogin && pair.pairing === null) {
    for (const role of roles) await login(role, pin.commit);
  }
  return { origin, environmentId, deviceId, status: "service-verified" };
}

export async function chooseServers(profiles, ask) {
  check(profiles.length >= 2);
  const selected = {};
  for (const role of roles) {
    const choices = profiles.filter(p => p !== selected.main);
    let start = 0;
    while (true) {
      const page = choices.slice(start, start + 4);
      const buttons = page.map(profile => profile.alias);
      if (choices.length > 4) buttons.push("More…");
      buttons.push("Cancel");
      const cancelId = buttons.length - 1;
      const { response } = await ask({
        type: "question", buttons, defaultId: cancelId, cancelId, noLink: true,
        message: role === "main" ? "Choose Main, the server for your workspace" : "Choose Second to start setup on both servers",
        detail: (selected.main ? `Main is ${selected.main.alias}. Choosing Second authorizes setup or recovery on this pair. This installs services and adjusts swap and private HTTPS as needed. Your workspace stays on this computer.\n\n` :
          "Choose two dedicated Ubuntu servers from your saved SSH connections.\n\n") +
          page.map(p => `${p.alias}    ${p.user}@${p.hostname}    port ${p.port}`).join("\n"),
      });
      if (response === cancelId || response < 0 || response >= buttons.length) return null;
      if (page[response]) { selected[role] = page[response]; break; }
      start = start + 4 < choices.length ? start + 4 : 0;
    }
  }
  return selected;
}

export async function openSetupBot({ app, dialog, storage, window }) {
  if (busy || process.platform !== "win32" || !app.isPackaged || !window || window.isDestroyed()) return null;
  busy = true;
  let pairingExpired = false;
  let step = "Check the test packages. If they are missing or changed, reinstall the same Windows build.";
  const ask = options => dialog.showMessageBox(window, { title: "Set up servers", ...options });
  try {
    const pilot = bundledPilot(JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")), process.resourcesPath);
    if (pilot) {
      const { response } = await ask({
        type: "warning", message: "Use the bundled Linux test build " + pilot.pin.version + "?",
        detail: "Use two dedicated test servers. This unpublished build transfers the matching Main and Second packages over private SSH. Only continue if you trust this installer. Production setup uses verified GitHub releases.\n\nTest build SHA-256\n" + pilot.pin.manifest,
        buttons: ["Use test packages", "Cancel"], defaultId: 1, cancelId: 1,
      });
      if (response !== 0) return null;
    }
    step = "Read your saved SSH connections";
    const transport = setupTransport({ home: app.getPath("home"), temp: app.getPath("temp"), pilot });
    const profiles = await chooseServers(transport.profiles(), ask);
    if (!profiles) return null;
    step = "Prepare the private laptop identity";
    const dir = app.getPath("userData");
    const worker = createPublicKey(workerIdentity(dir, storage)).export({ type: "spki", format: "der" }).toString("base64url");
    const journal = setupJournal(dir, storage);
    let rollback = false;
    if (journal.read()?.complete) {
      const { response } = await ask({
        type: "question", message: "Manage the existing server pair",
        detail: pilot ? "Check the same test build on both servers before managing sign-in." :
          "Verify the current services or review a return to the retained previous patch. Rollback requires drained, stopped and disabled services.",
        buttons: pilot ? ["Verify and manage sign-in", "Cancel"] : ["Verify and manage sign-in", "Review rollback…", "Cancel"],
        defaultId: pilot ? 1 : 2, cancelId: pilot ? 1 : 2,
      });
      if (response !== 0 && (pilot || response !== 1)) return null;
      rollback = response === 1;
    }
    const result = await provisionPair({
      profiles, transport, worker, journal,
      approveRollback: rollback ? async ({ source, pin, confirmRestart }) => {
        const { response } = await ask({
          type: "warning", message: `Roll back ${profiles.main.alias} and ${profiles.second.alias}?`,
          detail: `Current ${source.version} (${source.commit})\nPrevious ${pin.version} (${pin.commit})\n\nConfirm that execution is paused, delegation is disabled, work has drained and both versions can safely use the current data. No backup will be made or restored.${confirmRestart ? "\n\nAn earlier start was interrupted. Continue only after reviewing it and approving a restart." : ""}`,
          buttons: ["Confirm and retain current data", "Confirm with verified backup", "Cancel"], defaultId: 2, cancelId: 2,
        });
        return ["retain", "backup-verified"][response];
      } : undefined,
      async approveLogin({ provider, role, alias, host }) {
        if (pairingExpired) return false;
        const account = provider === "Tailscale" ? "the machine" : `openbot-${role}`;
        const { response } = await ask({
          type: "question", message: `Open private ${provider} sign-in on ${alias}?`,
          detail: `Machine identity: ${host}\n\nContinue in the private SSH terminal as ${account}. Verify the account there. Never paste login details into chat. Skip if you have already signed in.`,
          buttons: ["Open terminal", provider === "Tailscale" ? "Stop setup" : "Skip"], defaultId: 1, cancelId: 1,
        });
        return response === 0;
      },
      async approvePackage({ role, alias, host, package: name, version, sha256 }) {
        const { response } = await ask({
          type: "question", message: `Install ${name} on ${role === "main" ? "Main" : "Second"}?`,
          detail: `${alias}\nMachine identity: ${host}\n\n` + (sha256
            ? `Confirm this SHA-256 against the official ${name} executable you staged privately.\n${sha256}\n\nInstall only if the checksum matches.`
            : `The installer will simulate a pinned ${name}${version ? " " + version : ""} install and refuse plans that change other packages. Review this host's configured package sources before approving.`),
          buttons: ["Install this package", "Stop setup"], defaultId: 1, cancelId: 1,
        });
        return response === 0;
      },
      progress(label) {
        step = label;
        if (!window.isDestroyed()) window.setProgressBar(2);
      },
      async showCode({ code, expiresAt, origin, expired }) {
        if (expired) {
          pairingExpired = true;
          await ask({ message: "Initial pairing expired", detail: "Use an already paired owner device to connect. If none is paired, recover access privately on Main." });
          return false;
        }
        const { response } = await ask({
          message: `Pair this computer with ${origin}`,
          detail: `Keep this code private. Enter it when connecting to the server in OpenBot. It expires at ${new Date(expiresAt).toLocaleTimeString()}.\n\n${code}`,
          buttons: ["I have the code", "Show again later"], cancelId: 1, defaultId: 1,
        });
        return response === 0;
      },
    });
    if (result.status === "rollback-verified") {
      await ask({
        message: `Both servers verified on ${result.version}`,
        detail: "Verify your workspace and accounts before restoring execution and delegation settings.",
      });
    } else if (!pairingExpired) await ask({
      message: "Both services passed their checks",
      detail: `Connect to ${result.origin} and finish pairing. Return to Set up servers → Verify and manage sign-in for private provider login. Verify the laptop connection and shared computer before moving your workspace.`,
    });
    return result;
  } catch {
    if (!window.isDestroyed()) await ask({
      type: "error", message: "Server setup stopped",
      detail: `${step}\n\nCheck your saved SSH aliases and host keys, Tailscale, installer rights and server prerequisites. Resume with the same two servers after correcting the issue. Keep the setup records and existing services in place.`,
    }).catch(() => {});
    return null;
  } finally {
    busy = false;
    if (!window.isDestroyed()) window.setProgressBar(-1);
  }
}
