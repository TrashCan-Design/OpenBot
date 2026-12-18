import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

async function killWindowsTree(pid) {
  const args = ["/PID", String(pid), "/T", "/F"];
  const options = { windowsHide: true, timeout: 2_000, stdio: "ignore" };
  await run(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), args, options);
}

const stopping = new WeakMap();

export function stopUtilityServerProcess(proc, exited, options) {
  const existing = stopping.get(proc);
  if (existing) return existing;
  const completion = stopProcess(proc, exited, options);
  stopping.set(proc, completion);
  return completion;
}

async function stopProcess(proc, exited, {
  timeoutMs = 9_500, platform = process.platform, killTree = killWindowsTree, killWaitMs = 1_000,
} = {}) {
  let stopped = false;
  const completion = exited.then(() => { stopped = true; return true; });
  const wait = async (ms) => {
    let timer;
    try { return await Promise.race([completion, new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, ms)); })]); }
    finally { clearTimeout(timer); }
  };
  await Promise.resolve();
  if (stopped) return true;
  try { proc.postMessage({ type: "openbot:graceful-shutdown" }); } catch {}
  if (await wait(timeoutMs)) return true;
  const pid = proc.pid;
  if (!stopped && platform === "win32" && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid && proc.pid === pid) {
    try { await killTree(pid); } catch {
      if (!stopped) { try { proc.kill(); } catch {} }
      await wait(killWaitMs);
      return false;
    }
  }
  if (!stopped) { try { proc.kill(); } catch {} }
  return wait(killWaitMs);
}
