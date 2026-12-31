import { existsSync } from "node:fs";
import { join } from "node:path";

const SERVER_SETTINGS = ["DATA_DIR", "PORT", "WEBHOOK_PORT", "PUBLIC_URL", "CLI_OWNER_STDIN", "STATIC_DIR", "SKILLS_DIR", "ENVIRONMENT_LABEL", "TUNNEL_SOCKET", "LOOPBACK_TRUST"];

export function cliServerEnvironment(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...inherited };
  for (const setting of SERVER_SETTINGS) {
    const primary = `OPENBOT_${setting}`, legacy = `OMB_${setting}`;
    if (env[primary] === undefined && env[legacy] !== undefined) env[primary] = env[legacy];
    delete env[legacy];
  }
  return env;
}

export function cliDataDir(env: NodeJS.ProcessEnv, home: string, exists: (path: string) => boolean = existsSync): string {
  const current = join(home, ".openbot"), legacy = join(home, ".openmausbot");
  return env.OPENBOT_DATA_DIR ?? env.OMB_DATA_DIR ?? (exists(current) || !exists(legacy) ? current : legacy);
}
