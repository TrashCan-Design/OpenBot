import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { isValidSshAlias } from "./config.ts";

import { httpPower } from "./vps-power-http.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const instance = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/);
const grant = z.object({
  transport: z.literal("https").optional(),
  alias: z.string().refine(isValidSshAlias),
  instance,
  container: hash,
  bots: z.array(z.string().uuid()).min(1).max(128),
  sha256: hash,
}).strict();
const reply = z.object({
  instance,
  operation: z.string().uuid(),
  state: z.enum(["stopped", "starting", "running"]),
}).strict();
type State = z.infer<typeof reply>["state"];
export interface VpsPower {
  container: string;
  current(): boolean;
  call(action: "status" | "start", operation: string, signal: AbortSignal): Promise<State>;
}

function verify(value: unknown): asserts value {
  if (!value) throw new Error("Check the administrator-installed VPS power hook and its grant.");
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function approvedFile(file: string, limit: number) {
  verify(realpathSync.native(file) === file);
  for (let path = file; ; path = dirname(path)) {
    const stat = lstatSync(path);
    verify(!stat.isSymbolicLink() && (path === file
      ? stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit
      : stat.isDirectory()));
    if (process.platform !== "win32") verify(stat.uid === 0 && !(stat.mode & 0o6022));
    if (dirname(path) === path) break;
  }
  return readFileSync(file);
}

export function powerGrant(alias: string, botId: string, folder: string,
  read: typeof approvedFile = approvedFile): VpsPower | undefined {
  const file = join(folder, "power.json");
  let bytes: Buffer;
  try { bytes = read(file, 16_384); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Check the shared VPS power configuration.");
  }
  let input: unknown;
  try { input = JSON.parse(bytes.toString("utf8")); }
  catch { throw new Error("Check the shared VPS power configuration."); }
  const plan = grant.safeParse(input);
  verify(plan.success);
  const approved = plan.data;
  if (approved.alias !== alias || !approved.bots.includes(botId)) return;
  const windows = process.platform === "win32";
  const helper = join(folder, approved.transport ? "provider.json" : windows ? "provider.exe" : "provider");
  function current() {
    try { return read(file, 16_384).equals(bytes) && sha256(read(helper, 32 << 20)) === approved.sha256; }
    catch { return false; }
  }
  verify(current());
  return {
    container: approved.container, current,
    async call(action, operation, signal) {
      verify(current() && !signal.aborted && (action === "status" || action === "start") && z.string().uuid().safeParse(operation).success);
      try {
        if (approved.transport) {
          const data = read(helper, 16384);
          const credential = join(folder, "provider.token");
          if (!windows && read === approvedFile) verify(!(lstatSync(credential).mode & 0o007));
          verify(sha256(data) === approved.sha256);
          return await httpPower(data, approved.instance, read(credential, 8192).toString("utf8").trim(), operation, action, current, signal);
        }
        // The local provider alone owns cloud credentials. No model text or application environment crosses this boundary.
        const request = promisify(execFile)(helper, [action, operation], {
          signal, cwd: folder, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 4096, windowsHide: true,
          env: windows ? { SystemRoot: process.env.SystemRoot } : { PATH: "/usr/bin:/bin" },
        });
        request.child.stdin?.end();
        const { stdout } = await request;
        const result = reply.parse(JSON.parse(stdout));
        verify(result.instance === approved.instance && result.operation === operation);
        return result.state;
      } catch { throw new Error("The shared VPS power provider did not confirm this operation."); }
    },
  };
}

export function configuredVpsPower(alias: string, botId: string) {
  if (process.platform === "linux") return powerGrant(alias, botId, "/etc/openbot/vps-power");
  if (process.platform === "win32" && /^[a-z]:\\Program Files$/i.test(process.env.ProgramFiles ?? "")) {
    return powerGrant(alias, botId, join(process.env.ProgramFiles!, "OpenBot Power"));
  }
}
