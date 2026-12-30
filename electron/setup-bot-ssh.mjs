import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";

export const SCRIPT_DIGEST = "2a18774b7c5d147f89d67a3f968b3dc2b64800be1c79cf8cb2378f577e48dada";
const names = ["release", "resources", "host", "provision"];
const loader = `import hashlib,json,sys,types
src=sys.stdin.buffer.readline(131072)
if hashlib.sha256(src.rstrip(b"\\n")).hexdigest() != "${SCRIPT_DIGEST}":
    sys.exit(1)
for name,text in json.loads(src).items():
    module=types.ModuleType(name)
    sys.modules[name]=module
    exec(compile(text,name+".py","exec"),vars(module))
request=json.loads(sys.stdin.buffer.readline(8192))
print(json.dumps(sys.modules["provision"].desktop(request)))`;
export const remoteCommand = `/usr/bin/sudo -n -- /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C /usr/bin/python3 -ISB -c '${loader}'`;

function check(ok) {
  if (!ok) throw new Error("Check the saved SSH profiles, host keys and private setup channel.");
}

export function scriptPayload(read = readFileSync) {
  const source = JSON.stringify(Object.fromEntries(names.map(name => {
    const text = read(new URL(`../deploy/always-on/${name}.py`, import.meta.url), "utf8");
    return [name, text.replaceAll("\r\n", "\n")];
  })));
  check(createHash("sha256").update(source).digest("hex") === SCRIPT_DIGEST);
  return source;
}

const simple = /^[a-z0-9][a-z0-9_.-]{0,127}$/i;
const ignorable = /^(?:serveraliveinterval|serveralivecountmax|connecttimeout|loglevel|batchmode|stricthostkeychecking|forwardagent|requesttty|addkeystoagent)$/;
const accepted = /^(?:hostname|user|port|identityfile|identitiesonly)$/;

export function savedHosts(text, home) {
  check(text.length <= 1024 * 1024);
  const profiles = [];
  const seen = new Set();
  let current;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.replace(/(?:^|\s+)#.*$/, "").trim();
    if (!trimmed) continue;
    const pair = /^(\w+)(?:\s*=\s*|\s+)(.+)$/.exec(trimmed);
    check(pair);
    const key = pair[1].toLowerCase(), value = pair[2].replace(/^"([^"]+)"$/, "$1");
    if (key === "host") {
      check(simple.test(value) && !seen.has(value.toLowerCase()));
      seen.add(value.toLowerCase());
      current = { alias: value };
      profiles.push(current);
      continue;
    }
    check(!["match", "include"].includes(key));
    if (ignorable.test(key)) continue;
    check(current);
    if (!accepted.test(key) || Object.hasOwn(current, key)) current.unsupported = true;
    else current[key] = value;
  }
  return profiles.flatMap(profile => {
    const { alias, user, hostname, port = "22", identityfile, identitiesonly = "no" } = profile;
    if (profile.unsupported || !simple.test(user ?? "") || !simple.test(hostname ?? "") ||
        !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || !/^(yes|no)$/i.test(identitiesonly)) return [];
    let identity;
    if (identityfile) {
      const path = identityfile.replace(/^~[/\\]/, () => home + "\\");
      if (!/^[A-Za-z]:[/\\]/.test(path) || /[\p{Cc}"%`$<>|?*]/u.test(path) || path.slice(2).includes(":")) return [];
      identity = win32.normalize(path);
    }
    return [{ alias, user, hostname: hostname.toLowerCase(), port, identity, identitiesonly }];
  });
}

export function pinnedHost(saved, records) {
  const keys = new Set();
  for (const line of records.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [name, algorithm, data] = line.trim().split(/\s+/);
    check(!name.startsWith("@") && !/[*?!]/.test(name));
    if (algorithm !== "ssh-ed25519") continue;
    const raw = Buffer.from(data, "base64");
    check(raw.length === 51 && raw.toString("base64") === data &&
      raw.subarray(0, 19).toString("hex") === "0000000b7373682d6564323535313900000020");
    keys.add(data);
  }
  check(keys.size === 1);
  const [key] = keys;
  return { ...saved, key };
}

export function sshArgs(saved, known) {
  const path = known.replaceAll("\\", "/");
  check(!/["%\r\n]/.test(path));
  return [
    "-F", "none", "-T", "-a", "-x",
    "-oBatchMode=yes", "-oPreferredAuthentications=publickey", "-oClearAllForwardings=yes",
    "-oStrictHostKeyChecking=yes", "-oUpdateHostKeys=no", "-oVerifyHostKeyDNS=no",
    "-oHostKeyAlgorithms=ssh-ed25519", "-oHostKeyAlias=openbot-target", "-oGlobalKnownHostsFile=none",
    `-oUserKnownHostsFile="${path}"`, "-oPermitLocalCommand=no", "-oConnectTimeout=12",
    "-oServerAliveInterval=15", "-oServerAliveCountMax=3",
    `-oIdentitiesOnly=${saved.identitiesonly}`, ...(saved.identity ? ["-i", saved.identity] : []),
    "-p", saved.port, "-l", saved.user, "--", saved.hostname, remoteCommand,
  ];
}

function windowsRun(command, args, input = "", timeout = 15_000) {
  const env = {};
  for (const key of ["SystemRoot", "ProgramData", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SSH_AUTH_SOCK"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { env, timeout, windowsHide: true, maxBuffer: 4 << 20 }, (err, out) => {
      if (err) reject(new Error("Private setup command failed."));
      else resolve(out);
    });
    child.stdin.on("error", () => child.kill());
    child.stdin.end(input);
  });
}

export function setupTransport({ home, temp, run = windowsRun, systemRoot = process.env.SystemRoot, programs = process.env.ProgramFiles }) {
  const ssh = join(systemRoot, "System32", "OpenSSH");
  const scripts = scriptPayload();
  return {
    profiles() {
      return savedHosts(readFileSync(join(home, ".ssh", "config"), "utf8"), home);
    },
    async primary() {
      const status = JSON.parse(await run(join(programs, "Tailscale", "tailscale.exe"), ["status", "--json"]));
      check(status?.BackendState === "Running" && status.Self?.Online === true && !status.Health?.length);
      return status.Self.ID;
    },
    async pin(saved) {
      const host = saved.port === "22" ? saved.hostname : `[${saved.hostname}]:${saved.port}`;
      const records = await run(join(ssh, "ssh-keygen.exe"), ["-F", host, "-f", join(home, ".ssh", "known_hosts")]);
      return pinnedHost(saved, records);
    },
    async send(saved, request, secret = "") {
      check(!secret || (request.action === "activate" && /^[A-Za-z0-9_-]{43}$/.test(secret)));
      const dir = mkdtempSync(join(temp, "openbot-setup-"));
      try {
        const known = join(dir, "known_hosts");
        writeFileSync(known, `openbot-target ssh-ed25519 ${saved.key}\n`, { mode: 0o600, flag: "wx" });
        const input = scripts + "\n" + JSON.stringify(request) + "\n" + secret;
        const output = await run(join(ssh, "ssh.exe"), sshArgs(saved, known), input, 15 * 60_000);
        check(output.length <= 65536);
        return JSON.parse(output);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
