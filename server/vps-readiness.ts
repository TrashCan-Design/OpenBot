import { CUA_DRIVER_VERSION, CUA_EXECUTABLE, CUA_SOCKET, cuaExecArgs } from "./container-computer.ts";

const probe = `import json, subprocess, sys
driver, socket, version = sys.argv[1:]
def run(args, timeout, capture=False):
    return subprocess.run([driver, *args], stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                          timeout=timeout, check=True).stdout
if run(["--version"], 10, True).decode().strip() != version:
    sys.exit("unexpected Cua Driver version")
run(["status", "--socket", socket], 10)
report = json.loads(run(["call", "health_report", "{}", "--socket", socket], 15, True))
if report.get("schema_version") != "1" or not isinstance(report.get("checks"), list) or report.get("overall") not in ("ok", "degraded"):
    sys.exit("invalid Cua health report")
run(["call", "get_desktop_state", "{}", "--socket", socket], 20)
print("desktop-ready")
`;

export function sharedDesktopProbe(container: string) {
  const args = cuaExecArgs([], { container });
  return [...args.slice(0, -1), "/opt/venv/bin/python", "-I", "-S", "-c", probe,
    CUA_EXECUTABLE, CUA_SOCKET, `cua-driver ${CUA_DRIVER_VERSION}`];
}

export async function checkDesktop(containerRef: string, run: (args: string[], timeoutMs?: number) => Promise<{ stdout: string }>) {
  const version = await run(cuaExecArgs(["--version"], { container: containerRef }));
  if (version.stdout.trim() !== `cua-driver ${CUA_DRIVER_VERSION}`) throw new Error("unexpected Cua Driver version");
  await run(cuaExecArgs(["status", "--socket", CUA_SOCKET], { container: containerRef }));
  const health = await run(
    cuaExecArgs(["call", "health_report", "{}", "--socket", CUA_SOCKET], { container: containerRef }),
    15_000,
  );
  const report = JSON.parse(health.stdout) as {
    schema_version?: string;
    overall?: string;
    checks?: unknown[];
  };
  if (
    report.schema_version !== "1" ||
    !Array.isArray(report.checks) ||
    (report.overall !== "ok" && report.overall !== "degraded")
  ) {
    throw new Error(`Cua health report is ${report.overall ?? "invalid"}`);
  }
  await run(
    cuaExecArgs(["call", "get_desktop_state", "{}", "--socket", CUA_SOCKET], { container: containerRef }),
    20_000,
  );
}
