import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const outputLimit = 2048;

export function boundedOutput(output) {
  const text = String(output ?? "");
  return text.length > outputLimit ? `${text.slice(0, outputLimit)}… [truncated]` : text;
}

export async function extractCuaArchive(archive, destination, execute = run, environment = process.env) {
  // PowerShell 7's module path is incompatible with Windows PowerShell 5.1 when inherited through Node.
  const env = Object.fromEntries(Object.entries(environment).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"));
  return execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath $env:OMB_CUA_ARCHIVE -DestinationPath $env:OMB_CUA_EXTRACT"], {
    env: { ...env, OMB_CUA_ARCHIVE: archive, OMB_CUA_EXTRACT: destination },
    timeout: 60_000,
    windowsHide: true,
  });
}

export async function probeCuaBinary(candidate, execute = run) {
  let stdout = "", stderr = "", code = 0, signal = null, killed = false, errorMessage = null;
  try {
    ({ stdout, stderr } = await execute(candidate, ["--version"], { timeout: 5000, windowsHide: true }));
  } catch (error) {
    ({ stdout = "", stderr = "", code = null, signal = null, killed = false } = error);
    errorMessage = boundedOutput(error.message);
  }
  const version = code === 0 && !signal && !killed ? stdout.match(/cua-driver\s+([\d.]+)/)?.[1] ?? null : null;
  return {
    version,
    diagnostic: JSON.stringify({ code, signal, killed, timeoutMs: 5000, error: errorMessage,
      stdout: boundedOutput(stdout), stderr: boundedOutput(stderr) }),
  };
}

export async function requireCuaBinaryVersion(candidate, expectedVersion, label, execute = run) {
  const probe = await probeCuaBinary(candidate, execute);
  if (probe.version !== expectedVersion) {
    throw new Error(`${label} must report cua-driver ${expectedVersion}: ${JSON.stringify(candidate)}; ${probe.diagnostic}`);
  }
}
