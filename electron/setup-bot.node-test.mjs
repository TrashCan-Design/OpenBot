import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
  assert.deepEqual(Object.keys(JSON.parse(source)), ["release", "resources", "host", "provision"]);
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
