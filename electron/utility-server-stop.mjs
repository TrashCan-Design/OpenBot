import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

async function killWindowsTree(pid) {
  const args = ["/PID", String(pid), "/T", "/F"];
  const options = { windowsHide: true, timeout: 2_000, stdio: "ignore" };
  try { await run(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), args, options); }
  catch { await run("taskkill", args, options); }
}

export async function stopUtilityServerProcess(proc, exited, {
  timeoutMs = 9_500, platform = process.platform, killTree = killWindowsTree, killWaitMs = 1_000,
} = {}) {
  let stopped = false;
  const completion = exited.then(() => { stopped = true; return true; });
  const wait = async (ms) => {
    let timer;
    try { return await Promise.race([completion, new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, ms)); })]); }
    finally { clearTimeout(timer); }
  };
  try { proc.postMessage({ type: "openbot:graceful-shutdown" }); } catch {}
  if (await wait(timeoutMs)) return true;
  if (!stopped && platform === "win32" && Number.isSafeInteger(proc.pid) && proc.pid > 0) {
    try { await killTree(proc.pid); } catch {}
  }
  if (!stopped) { try { proc.kill(); } catch {} }
  return wait(killWaitMs);
}
