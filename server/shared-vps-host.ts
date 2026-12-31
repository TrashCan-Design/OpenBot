import { DATA_DIR, type AppConfig } from "./config.ts";
import { augmentedPath } from "./env-path.ts";
import { ChatMcpClient } from "./drivers/chat-mcp-tools.ts";
import { prepareVpsSsh } from "./vps-ssh.ts";
import { SharedVpsGateway, type SharedVpsTarget } from "./shared-vps-gateway.ts";
import type { SharedVpsSeat } from "./shared-vps-seat.ts";
import { sharedVpsOwnerId } from "./shared-vps.ts";
import * as vps from "./vps-computer.ts";
import type { BotRecord } from "./store.ts";

export async function drainSharedVpsViewers(alias: string, bots: readonly BotRecord[], aliasFor: (bot: BotRecord) => string | null, viewer: { drainForTarget(id: string): Promise<void> }): Promise<void> {
  const viewers = bots.filter(bot => bot.cloudBackend === "vps" && bot.vpsDesktopMode === "shared" && aliasFor(bot) === alias).map(async bot => viewer.drainForTarget(`vps/${bot.id}`));
  const closeTunnels = async () => vps.closeAllVpsDesktopTunnels(sharedVpsOwnerId(alias));
  const closed = await Promise.allSettled([...viewers, closeTunnels().catch(closeTunnels)]);
  if (closed.some(result => result.status === "rejected")) throw new Error("Shared desktop disconnect was not confirmed.");
}

export async function noSharedViewerConnected(alias: string, cfg: AppConfig): Promise<boolean> {
  if (cfg.vps?.sshAlias !== alias || vps.vpsLifecycleBusy(alias)) return false;
  const owner = sharedVpsOwnerId(alias);
  const status = await vps.vpsComputerStatus(cfg, owner);
  if (!status.ready || !status.managed || !status.container_id || !status.imageMatches) return false;
  const probe = `import pathlib
ports = {6901, 5900, 5901}
listening = False
for table in ("tcp", "tcp6"):
    path = pathlib.Path("/proc/net") / table
    if table == "tcp6" and not path.exists():
        continue
    for line in path.read_text().splitlines()[1:]:
        fields = line.split()
        port = int(fields[1].split(":")[-1], 16)
        if port not in ports:
            continue
        if fields[3] == "0A":
            listening |= port == 6901
        elif fields[3] != "06":
            raise SystemExit(1)
if listening:
    print("idle")`;
  const { stdout } = await vps.defaultRunner(vps.vpsDockerArgs(alias, ["exec", "-u", "cua", status.container_id, "/opt/venv/bin/python", "-I", "-c", probe]), { timeoutMs: 5_000 });
  return stdout.trim() === "idle" && cfg.vps?.sshAlias === alias && !vps.vpsLifecycleBusy(alias);
}

export function createSharedVpsGateway(seat: SharedVpsSeat): SharedVpsGateway {
  return new SharedVpsGateway(seat, target => {
    const ssh = prepareVpsSsh(DATA_DIR, augmentedPath());
    const client = new ChatMcpClient({ command: "docker", args: vps.vpsContainerMcpArgs(target.alias, target.container), env: { PATH: ssh.path } }, true);
    return { isClosed: () => client.isClosed(), tools: signal => client.tools(signal, undefined, 30_000), call: client.call.bind(client), close: () => client.close() };
  });
}

export function executeSharedVpsRpc(gateway: SharedVpsGateway, capability: { threadId: string; generation: string; sharedVps?: SharedVpsTarget }, body: unknown, active: () => boolean, claim: () => Promise<void>): Promise<unknown> {
  if (!capability.sharedVps) throw Object.assign(new Error("No shared desktop capability"), { status: 403 });
  return gateway.rpc(capability.sharedVps, { owner: `${capability.threadId}:${capability.generation}`, active, claim }, body);
}

export async function sharedVpsPreview(gateway: SharedVpsGateway, target: SharedVpsTarget, active: () => boolean = () => true) {
  const frame = await gateway.observe(target);
  if (!active()) throw Object.assign(new Error("Viewer access ended"), { status: 401 });
  const content = frame.result.content as Array<{ type?: string; data?: string; mimeType?: string }>;
  const image = content.find(part => part.type === "image" && typeof part.data === "string" && /^image\/(png|jpeg)$/.test(part.mimeType ?? ""));
  if (!image) throw new Error("Cua returned no desktop image");
  return { png: image.data!, format: image.mimeType === "image/jpeg" ? "jpeg" : "png", capturedAt: frame.at, epoch: frame.epoch, inputPermitted: false };
}

export async function requestSharedVpsRecovery(gateway: SharedVpsGateway, seat: SharedVpsSeat, cfg: AppConfig,
  alias: string | null, confirmed: boolean, claim: () => () => void) {
  if (!alias) return { status: 400, body: { error: "Recovery requires a shared desktop" } };
  if (!confirmed) return { status: 400, body: { error: "Confirm stopping running work before recovery" } };
  if (!seat.recovering(alias)) return { status: 409, body: { error: "The desktop is not awaiting recovery" } };
  const release = claim();
  try {
    await recoverSharedVps(gateway, seat, cfg, alias);
    return { status: 200, body: { ok: true } };
  } finally { release(); }
}

export async function recoverSharedVps(gateway: SharedVpsGateway, seat: SharedVpsSeat, cfg: AppConfig, alias: string): Promise<void> {
  const config = { ...cfg, vps: { sshAlias: alias } }, owner = sharedVpsOwnerId(alias);
  const status = await vps.vpsComputerStatus(config, owner);
  const container = status.container_id;
  if (!container || !status.managed) throw new Error("The managed desktop identity could not be verified");
  if (seat.unresolved(alias).some(row => row.target && row.target !== container)) throw new Error("The unresolved action names a different container; reconcile it before recovery");
  const pinnedRunner: vps.VpsCommandRunner = (args, options) => {
    const action = args[2];
    if ((action === "stop" || action === "start") && args[3] !== container) throw new Error("The desktop identity changed during recovery");
    return vps.defaultRunner(args, options);
  };
  await gateway.recover({ alias, container }, async () => {
    const current = await vps.vpsComputerStatus(config, owner, pinnedRunner);
    if (!current.managed || current.container_id !== container) throw new Error("The desktop identity changed during recovery");
    if (current.imageMatches === false) return vps.stopOutdatedSharedVps(config, container, pinnedRunner);
    const stopped = current.container === "stopped" ? current : await vps.vpsComputerAction("stop", config, owner, pinnedRunner);
    if (stopped.container_id !== container || stopped.container !== "stopped") throw new Error("The old desktop was not confirmed stopped");
    const started = await vps.vpsComputerAction("start", config, owner, pinnedRunner);
    if (started.container_id !== container || !started.ready) throw new Error("The desktop did not reconnect; recovery remains blocked");
  });
}
