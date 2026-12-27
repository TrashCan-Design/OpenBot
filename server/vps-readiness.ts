import { CUA_DRIVER_VERSION, CUA_EXECUTABLE, CUA_SOCKET, cuaExecArgs, cuaExecPrefix } from "./container-computer.ts";

const probe = `import json, subprocess, sys
driver, socket, version = sys.argv[1:]
def run(args, timeout, capture=False):
    stage = args[1] if args[0] == "call" else args[0]
    try:
        return subprocess.run([driver, *args], stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=timeout, check=True).stdout
    except subprocess.TimeoutExpired:
        sys.exit(stage + " timed out")
    except subprocess.CalledProcessError:
        sys.exit(stage + " failed")
if run(["--version"], 2, True).decode().strip() != version:
    sys.exit("unexpected Cua Driver version")
run(["status", "--socket", socket], 3)
try:
    report = json.loads(run(["call", "health_report", "{}", "--socket", socket], 6, True))
except ValueError:
    sys.exit("invalid Cua health report")
if not isinstance(report, dict) or report.get("schema_version") != "1" or not isinstance(report.get("checks"), list) or report.get("overall") not in ("ok", "degraded"):
    sys.exit("invalid Cua health report")
run(["call", "get_desktop_state", "{}", "--socket", socket], 8)
print("desktop-ready")
`;

export function sharedDesktopProbe(container: string) {
  return [...cuaExecPrefix({ container }), "/opt/venv/bin/python", "-I", "-S", "-c", probe,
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
