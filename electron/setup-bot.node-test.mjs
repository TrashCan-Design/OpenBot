import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { bundledPilot, pilotManifest } from "./setup-pilot.mjs";
import { chooseServers, provisionPair, setupJournal } from "./setup-bot.mjs";
import { pinnedHost, remoteCommand, savedHosts, scriptPayload, setupTransport, sshArgs } from "./setup-bot-ssh.mjs";

const home = "C:\\Users\\Open Bot";
const config = `Host OracleMain
 HostName Main.example
 User ubuntu
 IdentityFile "~/.ssh/main key"
 IdentitiesOnly yes
Host OracleSecond
 HostName second.example
 Port 2222
 User ubuntu`;
const [main, second] = savedHosts(config, home);
const pin = { version: "0.1.161", commit: "c".repeat(40), manifest: "d".repeat(64) };
const key = i => Buffer.concat([Buffer.from("0000000b7373682d6564323535313900000020", "hex"), Buffer.alloc(32, i)]).toString("base64");
const worker = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64url");
const environmentId = "85a14959-2260-4a1c-ac0a-22a350e5daba";
const profiles = { main, second };
const code = "A2BC-DEFG-HJKL";

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "Open Bot fixture "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("native second selection assigns the pair and cancel never selects an alias", async () => {
  assert.deepEqual(await chooseServers([main, second], async () => ({ response: 0 })), profiles);
  assert.equal(await chooseServers([main, second], async options => ({ response: options.cancelId })), null);
  const otherProfiles = Array.from({ length: 7 }, (_, i) => ({ ...main, alias: "option" + i }));
  const replies = [4, 1, 4, 0];
  const picked = await chooseServers(otherProfiles, async options => {
    assert.equal(options.defaultId, options.cancelId);
    return { response: replies.shift() };
  });
  assert.deepEqual(picked, { main: otherProfiles[5], second: otherProfiles[4] });
});

test("only single literal saved aliases with direct connections qualify", () => {
  assert.equal(main.identity, "C:\\Users\\Open Bot\\.ssh\\main key");
  assert.equal(second.port, "2222");
  for (const directive of ["Include other", 'Match exec "run"', "Host ORACLEMAtN *", "Host oraclemain", "Host -oProxyCommand", "Host b;c"]) {
    assert.throws(() => savedHosts(config + "\n" + directive, home));
  }
  for (const option of ["ProxyCommand cmd", "ProxyJump tunnel", "LocalCommand command", "IdentityFile \\\\server\\key", "User bob", "RemoteCommand id"]) {
    assert.deepEqual(savedHosts(config + "\n " + option, home), [main]);
  }
  assert.deepEqual(savedHosts(config.replace("Main.example", "bad;hostname"), home), [second]);
});

test("requires one unambiguous previously trusted Ed25519 host key", () => {
  const record = "main.example ssh-ed25519 " + key(1);
  assert.equal(pinnedHost(main, record).key, key(1));
  for (const invalid of ["", "host ssh-ed25519 bad", "@revoked " + record, "*.example ssh-ed25519 " + key(1), record + "\nmain.example ssh-ed25519 " + key(2)]) {
    assert.throws(() => pinnedHost(main, invalid));
  }
  const args = sshArgs(main, "C:\\private file");
  assert.ok(args.includes("-oStrictHostKeyChecking=yes"));
  assert.ok(args.includes("-oBatchMode=yes"));
  assert.ok(args.includes('-oUserKnownHostsFile="C:/private file"'));
  assert.deepEqual(args.slice(-3), ["--", main.hostname, remoteCommand]);
  assert.equal(args[args.indexOf("-F") + 1], "none");
  assert.equal(args[args.indexOf("-i") + 1], main.identity);
});

test("reviewed scripts match the Windows package and any source change stops dispatch", () => {
  const bundle = readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8");
  assert.match(bundle, /- deploy\/always-on\/\*\.py/);
  assert.match(bundle, /!deploy\/always-on\/test_\*\.py/);
  const source = scriptPayload();
  assert.deepEqual(Object.keys(JSON.parse(source)), ["release", "resources", "host", "prerequisites", "idle", "login", "provision"]);
  assert.equal(scriptPayload(path => readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n")), source);
  assert.throws(() => scriptPayload(path => readFileSync(path, "utf8") + "\n"));
});

test("fixed bootstrap consumes the pinned modules in isolated Python before validating requests",
  { skip: process.platform !== "linux" || !existsSync("/usr/bin/python3") }, () => {
    const loader = remoteCommand.split(" -c '")[1].slice(0, -1);
    const run = payload => spawnSync("/usr/bin/python3", ["-ISB", "-c", loader], {
      input: payload + '\n{"action":"unknown","role":"main"}\n', encoding: "utf8", env: {},
    });
    const fixed = run(scriptPayload());
    assert.notEqual(fixed.status, 0);
    assert.match(fixed.stderr, /Invalid operation/);
    assert.equal(fixed.stdout, "");
    const altered = run(scriptPayload() + " ");
    assert.equal(altered.status, 1);
    assert.equal(altered.stderr, "");
  });

test("private input is delivered over a single noninteractive SSH channel and temporary pins are cleaned up", async t => {
  const folder = temp(t);
  const secret = "A".repeat(43);
  const transport = setupTransport({ home, temp: folder, systemRoot: "C:/Windows", programs: "C:/Program Files",
    async run(cmd, args, stdin) {
      if (cmd.endsWith("tailscale.exe")) return JSON.stringify({ BackendState: "Running", Self: { Online: true, ID: "laptop" } });
      if (cmd.endsWith("ssh-keygen.exe")) {
        assert.equal(args[1], "[second.example]:2222");
        return "second.example ssh-ed25519 " + key(1);
      }
      assert.ok(cmd.endsWith("ssh.exe"));
      assert.ok(!JSON.stringify(args).includes(secret));
      const known = join(folder, readdirSync(folder)[0], "known_hosts");
      assert.equal(readFileSync(known, "utf8"), "openbot-target ssh-ed25519 " + key(1) + "\n");
      assert.equal(args.at(-1), remoteCommand);
      const [payload, request, supplied] = stdin.split("\n");
      assert.equal(payload, scriptPayload());
      assert.equal(JSON.parse(request).action, "activate");
      assert.equal(supplied, secret);
      return JSON.stringify({ ok: true });
    },
  });
  assert.equal(await transport.primary(), "laptop");
  const saved = await transport.pin(second);
  assert.deepEqual(await transport.send(saved, { action: "activate" }, secret), { ok: true });
  await assert.rejects(transport.send(saved, { action: "stage" }, secret));
  assert.deepEqual(readdirSync(folder), []);
});

function fixture() {
  let state, pairing = { code, expiresAt: Date.now() + 600_000 };
  const actions = [], secrets = [], progress = [], shown = [];
  const probes = {
    main: { host: "a".repeat(64), self_id: "main01", own_ip: "100.64.1.1", role: "main", dns: "main.owner.ts.net", missing: [] },
    second: { host: "b".repeat(64), self_id: "second01", own_ip: "100.64.1.2", role: "second", dns: "second.owner.ts.net", missing: [] },
  };
  const active = { main: null, second: null };
  const transport = {
    primary: () => "laptop",
    pin: saved => ({ ...saved, key: key(saved.alias === main.alias ? 1 : 2) }),
    send(saved, request, secret) {
      const { action, role, target } = request;
      assert.equal(saved.alias, profiles[role].alias);
      actions.push(action + "/" + role);
      if (action === "probe") return probes[role];
      if (action === "resolve") return pin;
      assert.deepEqual(request.pin, pin);
      assert.equal(target.worker, role === "main" ? worker : undefined);
      assert.equal(target.peer_ip, probes[role === "main" ? "second" : "main"].own_ip);
      if (action === "inspect") return { inventory: { target }, active: active[role], missing: [] };
      if (action === "activate") {
        secrets.push(secret);
        active[role] = pin.version;
      } else assert.equal(secret, "");
      const result = { target, role, pin, environmentId, status: action === "stage" ? "staged" : "service-verified" };
      if (action === "pair" || action === "acknowledge") {
        assert.equal(request.environmentId, environmentId);
        if (action === "acknowledge") {
          assert.equal(request.code, code);
          pairing = null;
        }
        result.pairing = pairing;
      }
      return result;
    },
  };
  const params = {
    profiles, worker, transport,
    journal: {
      read: () => state ?? null, write(value, first) { assert.equal(first, !state); state = value; },
    },
    progress: value => progress.push(value),
    showCode: value => { shown.push(value); return true; },
  };
  return { run: () => provisionPair(params), actions, secrets, progress, shown, probes, params };
}

test("stage both pinned hosts before Second and Main, verify, acknowledge private pairing, repeat without a new secret", async () => {
  const f = fixture();
  const result = await f.run();
  assert.deepEqual(result, { status: "service-verified", environmentId, deviceId: "laptop", origin: "https://main.owner.ts.net" });
  assert.deepEqual(f.actions, ["probe/main", "probe/second", "resolve/main", "inspect/main", "inspect/second",
    "stage/main", "stage/second", "activate/second", "activate/main", "verify/second", "verify/main", "pair/main", "acknowledge/main"]);
  assert.equal(f.shown[0].code, code);
  assert.match(f.secrets[0], /^[A-Za-z0-9_-]{43}$/);
  assert.equal(f.secrets[0], f.secrets[1]);
  const publicValues = JSON.stringify([f.progress, f.params.journal.read(), result]);
  assert.ok(!publicValues.includes(f.secrets[0]));
  assert.ok(!publicValues.includes(code));
  f.actions.length = 0;
  assert.deepEqual(await f.run(), result);
  assert.deepEqual(f.actions, ["probe/main", "probe/second", "inspect/main", "inspect/second", "verify/second", "verify/main", "pair/main"]);
  assert.equal(f.shown.length, 1);
});

test("a code invalidated while displayed shows the private recovery notice on acknowledgement", async () => {
  const f = fixture();
  const send = f.params.transport.send;
  f.params.transport.send = (host, request, secret) => {
    const receipt = send(host, request, secret);
    if (request.action === "acknowledge") receipt.pairing = { expired: true };
    return receipt;
  };
  await f.run();
  assert.equal(f.shown[0].code, code);
  assert.deepEqual(f.shown[1], { origin: "https://main.owner.ts.net", expired: true });
});

test("missing zram package requires a separate approval bound to the selected machine", async () => {
  const f = fixture();
  const send = f.params.transport.send;
  let installed = false;
  f.params.transport.send = (host, request, secret) => {
    if (request.action === "install-zram") {
      assert.equal(request.approved, true);
      assert.equal(request.role, "main");
      assert.equal(host.alias, profiles.main.alias);
      assert.deepEqual(request.target.worker, worker);
      installed = true;
      f.actions.push("install-zram/main");
      return { status: "prerequisite-ready", role: "main", pin, target: request.target, package: "systemd-zram-generator" };
    }
    const result = send(host, request, secret);
    return request.action === "inspect" && request.role === "main"
      ? { ...result, missing: installed ? [] : ["systemd-zram-generator"] } : result;
  };
  f.params.approvePackage = async choice => {
    assert.deepEqual(choice, { role: "main", alias: main.alias, host: f.probes.main.host,
      package: "systemd-zram-generator" });
    return false;
  };
  await assert.rejects(f.run());
  assert.equal(installed, false);
  assert.equal(f.params.journal.read(), null);
  assert.deepEqual(f.actions, ["probe/main", "probe/second", "resolve/main", "inspect/main"]);

  f.actions.length = 0;
  f.params.approvePackage = async () => true;
  const result = await f.run();
  assert.equal(result.status, "service-verified");
  assert.equal(installed, true);
  assert.deepEqual(f.actions.slice(0, 7), ["probe/main", "probe/second", "resolve/main", "inspect/main",
    "install-zram/main", "inspect/main", "inspect/second"]);
});

test("missing trusted prerequisites stop setup before release resolution or host changes", async () => {
  const f = fixture();
  f.probes.second.missing = ["agy", "bwrap"];
  await assert.rejects(f.run());
  assert.deepEqual(f.actions, ["probe/main", "probe/second"]);
  assert.equal(f.params.journal.read(), null);
  assert.match(f.progress.at(-1), /Second needs trusted prerequisites: agy, bwrap/);
  f.probes.second.missing = ["unknown-package"];
  f.actions.length = 0;
  await assert.rejects(f.run());
  assert.deepEqual(f.actions, ["probe/main", "probe/second"]);
  f.probes.second.missing = [];
  f.probes.main.missing = ["python-sqlite"];
  f.actions.length = 0;
  await assert.rejects(f.run());
  assert.deepEqual(f.actions, ["probe/main", "probe/second"]);
  assert.match(f.progress.at(-1), /Main needs trusted prerequisites: python-sqlite/);
});

test("setup refuses an inspect response without an explicit prerequisite result", async () => {
  const f = fixture();
  const send = f.params.transport.send;
  f.params.transport.send = (host, request, secret) => {
    const result = send(host, request, secret);
    if (request.action === "inspect") delete result.missing;
    return result;
  };
  await assert.rejects(f.run());
  assert.deepEqual(f.actions, ["probe/main", "probe/second", "resolve/main", "inspect/main"]);
  assert.equal(f.params.journal.read(), null);
});

test("refresh a completed pin only after both hosts confirm the same operator change and pass verification", async () => {
  const next = { version: "0.1.162", commit: "a".repeat(40), manifest: "e".repeat(64) };
  for (const failure of ["one-host", "source", "destination", "phase", "identity", "health", "environment", null]) {
    const f = fixture();
    await f.run();
    f.actions.length = 0;
    const send = f.params.transport.send;
    f.params.transport.send = (host, request, secret) => {
      const { action, role, target } = request;
      if (action === "inspect") {
        const result = send(host, request, secret);
        if (failure === "one-host" && role === "second") return result;
        const change = { source: pin, destination: next, action: "upgrade", health: "verified",
          peer: f.probes[role === "main" ? "second" : "main"].host };
        if (failure === "source") change.source = { ...pin, commit: next.commit };
        if (failure === "destination" && role === "second") change.destination = { ...next, manifest: pin.manifest };
        if (failure === "identity") change.peer = target.host;
        if (failure === "health") change.health = "unknown";
        return { ...result, active: next.version, phase: failure === "phase" ? "switching" : "ready", change };
      }
      if (action === "probe") return send(host, request, secret);
      assert.deepEqual(request.pin, next);
      assert.ok(["verify", "pair"].includes(action));
      assert.equal(secret, "");
      f.actions.push(action + "/" + role);
      return { role, target, pin: next, status: "service-verified", pairing: null,
        environmentId: failure === "environment" ? environmentId.replace(/^8/, "7") : environmentId };
    };
    if (failure) await assert.rejects(f.run());
    else {
      await f.run();
      assert.deepEqual(f.actions.slice(-3), ["verify/second", "verify/main", "pair/main"]);
    }
    assert.deepEqual(f.params.journal.read().pin, failure ? pin : next);
    assert.equal(f.secrets.length, 2);
  }
});

test("mismatched hosts, peers, stage receipts and release identifiers never reach activation", async () => {
  for (const failure of ["host", "self_id", "own_ip", "pin", "inspect", "stage", "key"]) {
    const f = fixture(), transport = f.params.transport;
    if (failure in f.probes.main) f.probes.second[failure] = f.probes.main[failure];
    if (failure === "key") transport.pin = saved => ({ ...saved, key: key(1) });
    const send = transport.send;
    transport.send = (...args) => {
      const request = args[1], response = send(...args);
      if (failure === "pin" && request.action === "resolve") return { ...pin, version: "dev" };
      if (request.action === failure && request.role === "second") {
        if (failure === "inspect") return { ...response, inventory: { target: { ...request.target, peer_id: "other" } } };
        return { ...response, pin: { ...pin, commit: "b".repeat(40) } };
      }
      return response;
    };
    await assert.rejects(f.run());
    assert.equal(f.secrets.length, 0);
  }
});

test("an interrupted first install reuses its exact pair and secret, refusing changed host keys and roles", async () => {
  const f = fixture(), transport = f.params.transport;
  const { send, pin: pinHost } = transport;
  transport.send = (...args) => {
    const response = send(...args);
    if (args[1].action === "activate") throw new Error("lost SSH response");
    return response;
  };
  await assert.rejects(f.run(), /lost SSH response/);
  assert.equal(f.params.journal.read().secret, f.secrets[0]);
  transport.send = send;
  transport.pin = saved => ({ ...saved, key: key(9) });
  await assert.rejects(f.run());
  transport.pin = pinHost;
  f.params.profiles = { main: second, second: main };
  await assert.rejects(f.run());
  f.params.profiles = profiles;
  await f.run();
  assert.equal(new Set(f.secrets).size, 1);
  assert.equal(f.actions.filter(label => label === "resolve/main").length, 1);
});

test("private recovery record requires encryption, ignores no errors and forgets the bearer after verification", t => {
  const dir = temp(t);
  assert.throws(() => setupJournal(dir, { isEncryptionAvailable: () => false }));
  const journal = setupJournal(dir, {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(Buffer.from(value).toString("base64")),
    decryptString: data => Buffer.from(data.toString(), "base64").toString(),
  });
  const record = { secret: "private setup value" };
  assert.equal(journal.read(), null);
  journal.write(record, true);
  assert.deepEqual(journal.read(), record);
  assert.throws(() => journal.write(record, true));
  const file = join(dir, "server-setup.bin");
  assert.equal(readFileSync(file, "utf8").includes(record.secret), false);
  journal.write({ complete: true }, false);
  assert.deepEqual(journal.read(), { complete: true });
  writeFileSync(file, "bad");
  assert.throws(() => journal.read());
});

test("private sign-in uses the same pinned SSH account, a separate terminal and fixed account arguments", async t => {
  const folder = temp(t);
  const calls = [];
  const transport = setupTransport({ home, temp: folder, systemRoot: "C:/Windows", programs: "C:/Program Files",
    async run(command, args, input) {
      assert.equal(input, "");
      assert.ok(command.endsWith("powershell.exe"));
      assert.ok(args.at(-1).length < 32000);
      const source = Buffer.from(args.at(-1), "base64").toString("utf16le");
      const [exe, line] = [...source.matchAll(/FromBase64String\('([^']+)'\)/g)].map(match => Buffer.from(match[1], "base64").toString());
      assert.ok(exe.endsWith("ssh.exe"));
      assert.match(line, /"-tt"/);
      assert.match(line, /StrictHostKeyChecking=yes/);
      assert.match(line, /openbot-login-/);
      assert.ok(line.includes(`main ${"a".repeat(64)} ${pin.commit}`));
      const encoded = line.match(/b64decode\(\\"([A-Za-z0-9+/=]+)/)[1];
      assert.equal(inflateSync(Buffer.from(encoded, "base64")).toString(), JSON.parse(scriptPayload()).login);
      assert.ok(!line.includes(key(1)));
      calls.push(line);
    },
  });
  const saved = { ...main, key: key(1) };
  await transport.login(saved, "main", "a".repeat(64), pin.commit);
  await assert.rejects(transport.login(saved, "second;anything", "a".repeat(64), pin.commit));
  await assert.rejects(transport.login(saved, "main", "a".repeat(64), pin.commit + " --anything"));
  assert.equal(calls.length, 1);
  assert.deepEqual(readdirSync(folder), []);
});

test("new host plans and approvals are bound to machine, package version and staged provider hash", async () => {
  for (const fault of ["plan", "declined", "postcondition", null]) {
    const f = fixture();
    const send = f.params.transport.send;
    const plans = {
      agy: { package: "agy", name: "agy", sha256: "9".repeat(64) },
      bwrap: { package: "bubblewrap", name: "bwrap", version: "0.1.2-1" },
    };
    f.probes.second.missing = ["agy", "bwrap"];
    const installed = [];
    f.params.approvePackage = async ({ host, alias, role, ...plan }) => {
      assert.equal(host, f.probes.second.host);
      assert.equal(alias, second.alias);
      assert.equal(role, "second");
      assert.deepEqual(plan, plans[plan.name]);
      return fault !== "declined";
    };
    f.params.transport.send = (host, request, secret) => {
      const { action, name, probe } = request;
      if (action === "plan-package") {
        return { probe, plan: fault === "plan" ? { ...plans[name], package: "unrelated" } : plans[name] };
      }
      if (action === "install-package") {
        assert.deepEqual(probe, f.probes.second);
        assert.deepEqual(request.plan, plans[name]);
        assert.equal(request.approved, true);
        installed.push(name);
        if (fault !== "postcondition") f.probes.second = { ...probe, missing: probe.missing.filter(item => item !== name) };
        return { probe: f.probes.second, plan: request.plan };
      }
      return send(host, request, secret);
    };
    if (fault) {
      await assert.rejects(f.run());
      assert.equal(f.params.journal.read(), null);
      assert.equal(installed.length, fault === "postcondition" ? 1 : 0);
    } else {
      await f.run();
      assert.deepEqual(installed, ["agy", "bwrap"]);
    }
  }
});

test("a newly installed Codex can require its own separately approved tool host", async () => {
  const f = fixture();
  const send = f.params.transport.send;
  const helper = "codex-code-mode-host";
  f.probes.main.missing = ["codex"];
  const approvals = [];
  f.params.approvePackage = async ({ name, role, sha256 }) => {
    assert.equal(role, "main");
    approvals.push([name, sha256]);
    return true;
  };
  f.params.transport.send = (host, request, secret) => {
    const { action, name, probe } = request;
    if (action === "plan-package") {
      return { probe, plan: { name, package: name, sha256: (name === helper ? "a" : "b").repeat(64) } };
    }
    if (action === "install-package") {
      assert.equal(request.approved, true);
      f.probes.main = { ...probe, missing: name === "codex" ? [helper] : [] };
      return { probe: f.probes.main, plan: request.plan };
    }
    return send(host, request, secret);
  };
  await f.run();
  assert.deepEqual(approvals, [["codex", "b".repeat(64)], [helper, "a".repeat(64)]]);
});

test("tailnet sign-in must return the original machine before setup can reach either provider", async () => {
  for (const fault of ["declined", "substitution", null]) {
    const f = fixture();
    const mainProbe = f.probes.main;
    f.probes.main = { host: mainProbe.host, role: "main", tailnet: "login", missing: [] };
    const logins = [];
    f.params.approveLogin = ({ provider }) => provider !== "AGY" && fault !== "declined";
    f.params.transport.login = (saved, role, host, commit) => {
      assert.equal(saved.key, key(1));
      assert.equal(role, "main");
      assert.equal(host, mainProbe.host);
      logins.push(commit);
      if (commit === "tailscale") {
        f.probes.main = fault === "substitution" ? { ...mainProbe, host: "c".repeat(64) } : mainProbe;
      } else assert.equal(f.params.journal.read().complete, true);
    };
    if (fault) {
      await assert.rejects(f.run());
      assert.ok(!f.actions.includes("resolve/main"));
    } else {
      await f.run();
      assert.deepEqual(logins, ["tailscale"]);
      await f.run();
      assert.deepEqual(logins, ["tailscale", pin.commit]);
    }
  }
});

test("native rollback uses peer receipts, resumes an interrupted pair and refreshes the pin only after verification", async () => {
  const previous = { version: "0.1.160", commit: "e".repeat(40), manifest: "7".repeat(64) };
  for (const fault of ["declined", "different", "environment", "mismatch", "second-response", "pending", null]) {
    const f = fixture();
    await f.run();
    const send = f.params.transport.send;
    const changed = new Set(), writes = [];
    let interrupted = false;
    f.params.approveRollback = ({ source, pin: target, confirmRestart }) => {
      assert.deepEqual(source, pin);
      assert.deepEqual(target, previous);
      assert.equal(confirmRestart, fault === "pending");
      return fault === "declined" ? null : "retain";
    };
    f.params.transport.send = (host, request, secret) => {
      const { role, action, target } = request;
      if (action === "probe") return send(host, request, secret);
      const other = role === "main" ? "second" : "main";
      const change = { action: "rollback", source: pin, destination: previous, peer: f.probes[other].host, recovery: "retain" };
      if (action === "inspect") {
        const value = { inventory: { target }, active: pin.version, environmentId, missing: [], phase: "ready", previous };
        if (fault === "different" && role === "second") value.previous = { ...previous, manifest: "f".repeat(64) };
        if (changed.has(role)) return { ...value, active: previous.version, change: { ...change, health: "verified" } };
        if (fault === "pending" && role === "second") {
          return { ...value, phase: "switching", pending: { ...change, attempted: true, service: "inactive" } };
        }
        return value;
      }
      assert.deepEqual(request.pin, previous);
      assert.equal(secret, "");
      if (action === "apply-rollback") {
        assert.equal(request.approved, true);
        assert.equal(request.recovery, "retain");
        assert.equal(request.confirmRestart, fault === "pending");
        assert.equal(request.proof.target.host, f.probes[other].host);
        assert.equal(request.proof.status, role === "second" ? "switch-ready" : "service-verified");
        assert.equal(changed.has(role), false);
        changed.add(role);
        writes.push(role);
        if (fault === "second-response" && !interrupted) {
          interrupted = true;
          throw new Error("lost response");
        }
      } else if (action === "verify") assert.ok(changed.has(role));
      else assert.equal(action, "review-rollback");
      return { target: fault === "mismatch" ? { ...target, host: "wrong-host" } : target, pin: previous,
        verifiedAt: Math.floor(Date.now() / 1000), environmentId: fault === "environment" ? "unexpected" : environmentId,
        status: action === "review-rollback" ? "switch-ready" : "service-verified" };
    };
    if (fault && fault !== "pending") {
      await assert.rejects(f.run());
      assert.deepEqual(f.params.journal.read().pin, pin);
      if (fault !== "second-response") {
        if (fault !== "environment") assert.deepEqual(writes, []);
        continue;
      }
    }
    assert.deepEqual(await f.run(), { status: "rollback-verified", version: previous.version });
    assert.deepEqual(f.params.journal.read().pin, previous);
    assert.deepEqual(writes, ["second", "main"]);
  }
});

test("test setup pins both stages, resumes without release lookup and refuses a changed installer", async () => {
  const f = fixture();
  f.params.transport.pilotPin = pin;
  const send = f.params.transport.send;
  let interrupted = false;
  f.params.transport.send = (host, request, secret) => {
    if (!interrupted && request.action === "stage" && request.role === "second") {
      interrupted = true;
      throw new Error("transfer interrupted");
    }
    return send(host, request, secret);
  };
  await assert.rejects(f.run(), /interrupted/);
  assert.equal(f.secrets.length, 0);
  const saved = f.params.journal.read();
  f.params.transport.pilotPin = { ...pin, manifest: "b".repeat(64) };
  await assert.rejects(f.run(), /identity/);
  f.params.transport.pilotPin = pin;
  await f.run();
  await f.run();
  assert.ok(!f.actions.includes("resolve/main"));
  assert.deepEqual(f.secrets, [saved.secret, saved.secret]);
  assert.deepEqual(f.actions.filter(x => x.startsWith("stage/")), ["stage/main", "stage/main", "stage/second"]);
});

test("only a pinned test installer transmits Linux bytes, only on stage, with a fresh digest per transfer", async t => {
  const resources = temp(t);
  const directory = join(resources, "linux-pilot");
  mkdirSync(directory);
  const server = Buffer.from([0, 10, 255, 13]);
  const runner = Buffer.from([255, 0, 10]);
  const binary = join(directory, "agy-server-linux-x86_64");
  writeFileSync(join(directory, "openbot-server-linux.tar.gz"), server);
  writeFileSync(binary, runner);
  const line = pilotManifest(directory, pin.version);
  const openbotPilot = createHash("sha256").update(line).digest("hex");
  const metadata = { version: pin.version, openbotPilot };
  assert.equal(bundledPilot({ version: pin.version }, resources), null);
  assert.throws(() => bundledPilot({ ...metadata, version: "0.1.162" }, resources));
  const pilot = bundledPilot(metadata, resources);
  const target = { ...main, key: key(1) };
  const stage = { action: "stage", role: "main", pin: pilot.pin };
  let calls = 0;
  const transport = setupTransport({ home, temp: resources, systemRoot: "C:/Windows", pilot,
    async run(_cmd, args, input) {
      calls++;
      if (calls === 1) {
        assert.equal(args.at(-1), remoteCommand);
        assert.equal(input, scriptPayload() + '\n{"action":"probe","role":"main"}\n');
      } else {
        assert.equal(args.at(-1), remoteCommand + " " + openbotPilot);
        const header = scriptPayload() + "\n" + JSON.stringify(stage) + "\n" + line + "\n";
        assert.deepEqual(input, Buffer.concat([Buffer.from(header), server, runner]));
      }
      return "{}";
    },
  });
  await transport.send(target, { action: "probe", role: "main" });
  await transport.send(target, stage);
  await assert.rejects(transport.send(target, { ...stage, pin }));
  writeFileSync(binary, Buffer.alloc(runner.length));
  await assert.rejects(transport.send(target, stage), /changed/);
  assert.throws(() => bundledPilot(metadata, resources), /changed/);
  assert.equal(calls, 2);
  assert.deepEqual(readdirSync(resources), ["linux-pilot"]);
});
