import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir, userInfo } from "node:os";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createConnection } from "node:net";
import { unusedLoopbackPort, runVpsCommand, openVpsDesktopBridge, openVpsExecStream } from "./vps-tunnel.ts";
import { prepareVpsSsh } from "./vps-ssh.ts";
import { spawnCli, killCliTree } from "./procs.ts";
import { vpsBrowserProfileMount, vpsBrowserProfileSshArgs, retainedBrowserProfileProbeProgram } from "./vps-browser-profile.ts";

const exec = promisify(execFile);

async function withPrivateSsh(run: (fixture: { root: string; home: string; ssh: ReturnType<typeof prepareVpsSsh>; env: NodeJS.ProcessEnv }) => Promise<void>) {
  const root = await mkdtemp(join(userInfo().homedir, ".openbot-private-ssh-"));
  let server: ReturnType<typeof spawnCli> | undefined;
  try {
    await exec("/usr/bin/setfacl", ["-b", "-k", root]); await chmod(root, 0o700);
    const host = join(root, "host"), key = join(root, "client"), home = join(root, "home"), port = await unusedLoopbackPort();
    await mkdir(join(home, ".ssh"), { recursive: true, mode: 0o700 });
    for (const path of [host, key]) { await exec("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path]); await chmod(path, 0o600); }
    const daemonConfig = join(root, "sshd_config");
    await writeFile(daemonConfig, `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${host}\nPidFile ${root}/sshd.pid\nAuthorizedKeysFile ${key}.pub\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPubkeyAuthentication yes\nAuthenticationMethods publickey\nStrictModes yes\nAllowUsers ${userInfo().username}\nUseDNS no\nLogLevel ERROR\nSetEnv HOME=${home} BASH_ENV=/dev/null\n`, { mode: 0o600 });
    let diagnostics = "";
    server = spawnCli("/usr/sbin/sshd", ["-D", "-e", "-f", daemonConfig], { env: { PATH: "/usr/bin:/bin", HOME: home }, stdio: ["pipe", "pipe", "pipe"], box: false });
    server.stderr.on("data", bytes => { diagnostics = (diagnostics + String(bytes)).slice(-4000); }); server.stdout.resume();
    const pub = (await readFile(`${host}.pub`, "utf8")).trim().split(" "), known = join(root, "known_hosts");
    await writeFile(known, `[127.0.0.1]:${port} ${pub[0]} ${pub[1]}\n`, { mode: 0o600 });
    await writeFile(join(home, ".ssh", "config"), `Host fixture-vps\n HostName 127.0.0.1\n Port ${port}\n User ${userInfo().username}\n IdentityFile ${key}\n UserKnownHostsFile ${known}\n StrictHostKeyChecking yes\n BatchMode yes\n IdentitiesOnly yes\n ControlMaster no\n PermitLocalCommand no\n LogLevel ERROR\n`, { mode: 0o600 });
    const previous = process.env.HOME; let ssh;
    try { process.env.HOME = home; ssh = prepareVpsSsh(join(root, "app"), "/usr/bin:/bin"); }
    finally { if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous; }
    const env = { PATH: ssh.path, HOME: home };
    await expect.poll(async () => {
      try { return (await runVpsCommand("/usr/bin/ssh", ["-F", ssh.configPath!, "fixture-vps", "printf '%s' \"$HOME\""], env, { timeoutMs: 1500, termGraceMs: 100 })).stdout; }
      catch (error) { return diagnostics || String(error); }
    }, { timeout: 5000, interval: 100 }).toBe(home);
    await run({ root, home, ssh, env });
  } finally {
    if (server) expect(await killCliTree(server, 250)).toBe(true);
    await rm(root, { recursive: true, force: true });
  }
}

it.skipIf(process.env.OPENBOT_VPS_SSH_SMOKE !== "1")("qualifies real private same-host OpenSSH Docker transport and remote profile preparation", async () => {
  await withPrivateSsh(async ({ root, ssh, env }) => {
    const info = await runVpsCommand("/usr/bin/docker", ["-H", "ssh://fixture-vps", "info", "--format", "{{.ID}} {{.Architecture}}"], env, { timeoutMs: 5000, termGraceMs: 250 });
    expect(info.stdout.trim()).toMatch(/^\S+ x86_64$/);
    const base = join(root, "remote"), mount = vpsBrowserProfileMount({ vps: { browserDataDir: base } }, "fixture")!;
    const prepared = await runVpsCommand("/usr/bin/ssh", vpsBrowserProfileSshArgs("fixture-vps", base, mount.source, ssh.configPath), env, { timeoutMs: 5000, termGraceMs: 250 });
    expect(JSON.parse(prepared.stdout).source).toBe(mount.source);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const probe = `python3 -I -c ${quote(retainedBrowserProfileProbeProgram)} ${quote(base)} ${quote(mount.source)} '' remote`;
    expect((await runVpsCommand("/usr/bin/ssh", ["-F", ssh.configPath!, "fixture-vps", probe], env, { timeoutMs: 5000, termGraceMs: 250 })).stdout.trim()).toBe("false");
    expect((await exec("/usr/bin/getfacl", ["-cpn", mount.source])).stdout).toContain("default:other::---");
  });
}, 20000);

it.skipIf(process.env.OPENBOT_VPS_RFB_SMOKE !== "1")("keeps real same-host SSH private RFB viewers independent after the production join response ends", async () => {
  await withPrivateSsh(async ({ home, env }) => {
    const { VPS_IMAGE, vpsContainerName, vpsContainerRunArgs, vpsComputerStatus, vpsComputerJoin, vpsDesktopConnection, closeAllVpsDesktopTunnels } = await import("./vps-computer.ts");
    const previous = process.env.HOME, bot = `rfb-${randomUUID()}`, cfg = { vps: { sshAlias: "fixture-vps" } };
    const runner: import("./vps-computer.ts").VpsCommandRunner = (args, options) => runVpsCommand("/usr/bin/docker", args, env, { ...options, termGraceMs: 250 });
    let id: string | undefined, physical = true, firstLease = true, secondLease = true, responseEnded = false;
    let firstRelease: (() => void) | undefined, secondRelease: (() => void) | undefined;
    const sockets = new Set<WebSocket>();
    const publication = createServer(async (_request, response) => {
      response.once("close", () => { responseEnded = true; });
      try {
        const result = await vpsComputerJoin(cfg, bot, runner, true, () => { if (response.destroyed) throw new Error("Join response ended."); }, () => { if (!physical) throw new Error("Fixture physical identity revoked."); });
        response.end(JSON.stringify({ state: result.state }));
      } catch (error) { response.statusCode = 500; response.end(error instanceof Error ? error.message : "Join failed."); }
    });
    const banner = (port: number) => new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/websockify`, ["binary"]); sockets.add(socket);
      const timer = setTimeout(() => { socket.terminate(); reject(new Error("Private RFB greeting timed out.")); }, 5000);
      socket.once("error", reject); socket.once("close", () => { sockets.delete(socket); clearTimeout(timer); reject(new Error("Private RFB stream closed before its greeting.")); });
      socket.once("message", bytes => { clearTimeout(timer); resolve(bytes.toString()); });
    });
    try {
      process.env.HOME = home;
      const image = JSON.parse((await runner(["-H", "ssh://fixture-vps", "image", "inspect", VPS_IMAGE])).stdout)[0];
      expect(image.Id).toBe("sha256:79d8ec1d3914290f87cd964b09e653e6c9e96d23cc9af7e0cb61ac2e8391f628");
      id = (await runner(["-H", "ssh://fixture-vps", ...vpsContainerRunArgs(vpsContainerName(bot), image.Id)])).stdout.trim();
      expect(id).toMatch(/^[a-f0-9]{64}$/);
      await expect.poll(async () => (await vpsComputerStatus(cfg, bot, runner)).ready, { timeout: 15000, interval: 200 }).toBe(true);
      const inspected = JSON.parse((await runner(["-H", "ssh://fixture-vps", "inspect", id!])).stdout)[0];
      expect(inspected.HostConfig.PortBindings ?? {}).toEqual({}); expect(inspected.Mounts).toEqual([]);
      await new Promise<void>(resolve => publication.listen(0, "127.0.0.1", resolve));
      const address = publication.address(); if (!address || typeof address === "string") throw new Error("Fixture publication endpoint missing.");
      const response = await fetch(`http://127.0.0.1:${address.port}/join`);
      expect(response.status).toBe(200); expect(await response.json()).toEqual({ state: "running" });
      await expect.poll(() => responseEnded).toBe(true);
      const first = (await vpsDesktopConnection(bot, () => { if (!firstLease) throw new Error("First viewer lease revoked."); }))!;
      firstRelease = first.retain();
      expect((await fetch(`http://127.0.0.1:${first.port}/vnc.html`)).status).toBe(200);
      expect(await banner(first.port)).toMatch(/^RFB 003\.008\n/);
      firstLease = false;
      const second = (await vpsDesktopConnection(bot, () => { if (!secondLease) throw new Error("Second viewer lease revoked."); }))!;
      secondRelease = second.retain(); firstRelease(); firstRelease = undefined;
      expect(first.live()).toBe(false); expect(second.live()).toBe(true);
      expect(await banner(second.port)).toMatch(/^RFB 003\.008\n/);
      secondLease = false; expect(second.live()).toBe(false); secondRelease(); secondRelease = undefined;
      physical = false;
    } finally {
      try {
        firstRelease?.(); secondRelease?.(); for (const socket of sockets) socket.terminate();
        await Promise.all([closeAllVpsDesktopTunnels(), new Promise<void>(resolve => publication.close(() => resolve())), ...(id ? [runner(["-H", "ssh://fixture-vps", "rm", "-f", id])] : [])]);
      } finally { if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous; }
    }
  });
}, 45000);

it("forwards isolated private streams and stops each owned child when viewer authority changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "openbot-viewer-stream-")), files: string[] = []; let active = true;
  const current = () => { if (!active) throw new Error("viewer revoked"); };
  const bridge = await openVpsDesktopBridge({ current, async open() {
    const file = join(root, String(files.length)); files.push(file);
    return openVpsExecStream(process.execPath, ["-e", `require('node:fs').writeFileSync(${JSON.stringify(file)},String(process.pid));process.stdin.pipe(process.stdout)`], { PATH: "/usr/bin:/bin" }, current);
  } });
  const first = createConnection({ host: "127.0.0.1", port: bridge.port }), second = createConnection({ host: "127.0.0.1", port: bridge.port });
  first.on("error", () => {}); second.on("error", () => {});
  const roundTrip = (socket: typeof first, value: string) => new Promise<string>((resolve, reject) => { socket.once("error", reject); socket.once("data", bytes => resolve(bytes.toString())); socket.write(value); });
  try {
    expect(await roundTrip(first, "first-viewer")).toBe("first-viewer"); expect(await roundTrip(second, "second-viewer")).toBe("second-viewer");
    expect(files).toHaveLength(2); const pids = await Promise.all(files.map(async file => Number(await readFile(file, "utf8"))));
    active = false; first.write("refused");
    await expect.poll(() => first.destroyed, { timeout: 1500 }).toBe(true); expect(bridge.live()).toBe(false);
    await bridge.close();
    for (const pid of pids) await expect.poll(() => { try { process.kill(pid, 0); return true; } catch { return false; } }, { timeout: 1000 }).toBe(false);
  } finally { first.destroy(); second.destroy(); await bridge.close(); await rm(root, { recursive: true, force: true }); }
});
