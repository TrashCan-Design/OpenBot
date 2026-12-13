import { execFile } from "node:child_process";
import path from "node:path";

export async function stopUtilityServerChild(proc, exited, {
  timeoutMs,
  platform = process.platform,
  systemRoot = process.env.SystemRoot || "C:\\Windows",
  run = execFile,
}) {
  if (!proc) return true;
  if (!exited) return false;
  const controller = new AbortController();
  const deadline = Date.now() + timeoutMs;
  const kill = () => {
    try { proc.kill(); } catch {}
  };
  let timer;
  const stopped = (async () => {
    if (platform === "win32" && proc.pid) {
      for (const command of [path.win32.join(systemRoot, "System32", "taskkill.exe"), "taskkill"]) {
        if (controller.signal.aborted) break;
        try {
          await new Promise((resolve, reject) => {
            run(command, ["/PID", String(proc.pid), "/T", "/F"], {
              windowsHide: true,
              stdio: "ignore",
              timeout: Math.max(1, deadline - Date.now()),
              signal: controller.signal,
            }, (error) => error ? reject(error) : resolve());
          });
          break;
        } catch {}
      }
    }
    kill();
    await exited;
    return true;
  })();
  return Promise.race([
    stopped,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        kill();
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    clearTimeout(timer);
    controller.abort();
  });
}
