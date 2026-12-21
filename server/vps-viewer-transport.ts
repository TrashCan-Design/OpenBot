import { openVpsExecStream, type VpsPrivateStream } from "./vps-tunnel.ts";

const viewer = ["/usr/bin/socat", "STDIO", "TCP4:127.0.0.1:6901"];
type Transport = { key: string; channel: VpsPrivateStream; guard: { current(): void }; retire: () => void; timer?: ReturnType<typeof setTimeout> };

// Windows OpenSSH has no ControlMaster. Hold one authenticated Docker exec without connecting to the viewer until lease admission.
export class VpsViewerTransport {
  private idle?: Transport;
  private readonly spawn: typeof openVpsExecStream;

  constructor(spawn = openVpsExecStream) { this.spawn = spawn; }

  prepare(key: string, args: string[], env: NodeJS.ProcessEnv) {
    if (this.idle?.key === key) return;
    this.discard();
    const command = 'IFS= read -r request && [ "$request" = start ] && exec "$@"';
    const guard: { current(): void } = { current() {} };
    const channel = this.spawn("docker", [...args, "/bin/sh", "-c", command, "viewer", ...viewer], env, () => guard.current());
    const retire = () => { if (this.idle === pending) this.discard(); };
    const pending: Transport = { key, channel, guard, retire };
    this.idle = pending;
    channel.stream.once("readable", retire);
    channel.stream.once("close", retire);
    channel.stream.once("error", retire);
    channel.stream.once("end", retire);
    pending.timer = setTimeout(retire, 45_000);
    pending.timer.unref?.();
  }

  connect(key: string, args: string[], env: NodeJS.ProcessEnv, current: () => void) {
    current();
    const pending = this.idle;
    if (pending?.key === key && pending.channel.stream.writable && pending.channel.stream.readable && !pending.channel.stream.readableLength) {
      this.idle = undefined;
      clearTimeout(pending.timer);
      for (const event of ["readable", "close", "error", "end"]) pending.channel.stream.off(event, pending.retire);
      pending.guard.current = current;
      pending.channel.stream.write("start\n");
      return pending.channel;
    }
    return this.spawn("docker", [...args, ...viewer], env, current);
  }

  discard(key?: string) {
    const pending = this.idle;
    if (!pending || key && !pending.key.startsWith(key + ":")) return;
    this.idle = undefined;
    clearTimeout(pending.timer);
    void pending.channel.close().catch(() => {});
  }
}

export function viewerEnvironment(path: string) {
  return { ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: process.env.TEMP, TMP: process.env.TMP } : {}), PATH: path, ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) };
}
