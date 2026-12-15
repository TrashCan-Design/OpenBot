import * as fs from "node:fs/promises";
import { constants } from "node:fs";
import { browserRecipientDataDir, browserRecipientOwnerId, prepareBrowserRecipientDataDir, type BrowserProfileIdentity } from "./browser-profile-scope.ts";
import { createHash, randomUUID } from "node:crypto";
import { join, posix } from "node:path";
import { isValidSshAlias, isValidVpsBrowserDataDir, DATA_DIR, type AppConfig } from "./config.ts";
import { augmentedPath } from "./env-path.ts";
import { prepareVpsSsh, type VpsSshSetup } from "./vps-ssh.ts";

import { runVpsCommand } from "./vps-tunnel.ts";

export const purgeGuestBrowserProfileProgram = `import os,sys,json,stat,sqlite3,shutil
profile=sys.argv[1]; record=json.loads(sys.argv[2])
try: descriptor=os.open(profile,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
except FileNotFoundError: sys.exit(0)
try:
 st=os.fstat(descriptor)
 if st.st_uid!=os.getuid() or st.st_dev!=record['profileDevice'] or st.st_ino!=record['profileInode']: raise RuntimeError('refusing foreign profile cleanup')
 root='/proc/self/fd/'+str(descriptor)
 for relative in ['data/webengine/Cookies','data/webengine/Default/Cookies','data/Cache/Cookies']:
  database=os.path.join(root,relative)
  if os.path.exists(database):
   if os.path.islink(database) or not os.path.realpath(database).startswith(os.path.realpath(root)+'/'): raise RuntimeError('foreign cookie database')
   try:
    with sqlite3.connect('file:'+database+'?mode=rw',uri=True,timeout=.5) as connection: connection.execute('PRAGMA wal_checkpoint(TRUNCATE);')
   except sqlite3.DatabaseError: pass
 for name in os.listdir(descriptor):
  entry=os.stat(name,dir_fd=descriptor,follow_symlinks=False)
  if stat.S_ISDIR(entry.st_mode): shutil.rmtree(name,dir_fd=descriptor)
  else: os.unlink(name,dir_fd=descriptor)
 current=os.lstat(profile)
 if current.st_dev!=st.st_dev or current.st_ino!=st.st_ino: raise RuntimeError('profile changed during cleanup')
 os.rmdir(profile)
finally: os.close(descriptor)`;

export const discoverGuestBrowserProfilesProgram = `import os,sys,json,stat,hashlib,re
root,bot=sys.argv[1:3]; only_session=sys.argv[3] if len(sys.argv)>3 else None
try: entries=os.listdir(root)
except FileNotFoundError: print('[]'); sys.exit(0)
if len(entries)>1000: raise RuntimeError('native profile inventory exceeds its cleanup bound')
profiles=[]
for name in entries:
 if not re.fullmatch('[a-f0-9]{64}',name) or only_session and name!=hashlib.sha256(only_session.encode()).hexdigest(): continue
 profile=os.path.join(root,name); details=os.lstat(profile)
 if not stat.S_ISDIR(details.st_mode) or details.st_uid!=os.getuid(): raise RuntimeError('foreign native profile directory')
 marker=os.path.join(profile,'.openbot-profile')
 handle=os.open(marker,os.O_RDONLY|os.O_NOFOLLOW)
 with os.fdopen(handle) as source:
  owned=os.fstat(source.fileno())
  if not stat.S_ISREG(owned.st_mode) or owned.st_uid!=os.getuid() or owned.st_nlink!=1 or owned.st_mode & 0o077: raise RuntimeError('invalid native profile marker')
  fields=source.read(1025).splitlines()
 if len(fields)!=4 or fields[0]!='openbot-qutebrowser-v1' or fields[1]!=bot or fields[3]!='team' or not re.fullmatch('[A-Za-z0-9_.-]{1,96}',fields[2]) or hashlib.sha256(fields[2].encode()).hexdigest()!=name: raise RuntimeError('native profile recipient changed')
 owner=os.path.join(profile,'.openbot-owner'); record=None
 try:
  handle=os.open(owner,os.O_RDONLY|os.O_NOFOLLOW)
  with os.fdopen(handle) as source:
   owned=os.fstat(source.fileno())
   if not stat.S_ISREG(owned.st_mode) or owned.st_uid!=os.getuid() or owned.st_nlink!=1 or owned.st_mode & 0o077: raise RuntimeError('invalid native profile owner')
   record=json.loads(source.read(65537))
 except FileNotFoundError: pass
 if record is None:
  for pid in os.listdir('/proc'):
   if not pid.isdecimal() or int(pid)==os.getpid(): continue
   proc_fields=None
   try:
    proc_fields=open('/proc/'+pid+'/stat').read().rsplit(')',1)[1].split()
    if proc_fields[0] in ['Z','X'] or os.stat('/proc/'+pid).st_uid!=os.getuid(): continue
    inaccessible=False
    for descriptor in os.listdir('/proc/'+pid+'/fd'):
     try:
      target=os.readlink('/proc/'+pid+'/fd/'+descriptor).removesuffix(' (deleted)')
      if target==profile or target.startswith(profile+'/'): raise RuntimeError('live native profile lacks a verified owner')
     except FileNotFoundError: pass
     except PermissionError: inaccessible=True
    if inaccessible: raise PermissionError('native profile descriptors are inaccessible')
   except FileNotFoundError: pass
   except PermissionError:
    try:
     command=open('/proc/'+pid+'/cmdline','rb').read().split(bytes([0]))
     current=open('/proc/'+pid+'/stat').read().rsplit(')',1)[1].split()
     if current[0] in ['Z','X']: continue
     if proc_fields is None or current[19]!=proc_fields[19] or not command[0]: raise
     if any(os.path.basename(arg).lower().startswith((b'qutebrowser',b'qtwebengine',b'python')) or arg==os.fsencode(profile) or arg.startswith(os.fsencode(profile) + b'/') for arg in command): raise
    except FileNotFoundError: pass
 profiles.append({'profile':profile,'session':fields[2],'record':record,'profileDevice':details.st_dev,'profileInode':details.st_ino})
print(json.dumps(profiles))`;

export function qutebrowserProfileMount(botId: string, dataDir = DATA_DIR): { source: string; destination: string } {
  const digest = createHash("sha256").update(botId).digest("hex");
  return { source: join(dataDir, "qutebrowser-profiles", digest), destination: `/home/cua/.local/share/openbot-qute/${digest}` };
}

export async function prepareLocalBrowserProfile(source: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "linux") throw new Error("Private native desktop profiles require verified Linux filesystem ACL tools.");
  const base = join(source, "..", "..");
  await runVpsCommand("/usr/bin/python3", ["-I", "-c", prepareVpsBrowserProfileProgram, base, source, "local"], { PATH: "/usr/bin:/bin" }, { timeoutMs: 6750, termGraceMs: 250 });
}

export function vpsBrowserProfileMount(cfg: AppConfig, botId: string): ReturnType<typeof qutebrowserProfileMount> | null {
  const base = cfg.vps?.browserDataDir;
  return isValidVpsBrowserDataDir(base) && !botId.startsWith("openbot-shared-desktop:") ? { ...qutebrowserProfileMount(botId, base), source: posix.join(base, "qutebrowser-profiles", createHash("sha256").update(botId).digest("hex")) } : null;
}

export const retainedBrowserProfileProbeProgram = `import os,sys,stat,hashlib,json,subprocess
base,source=sys.argv[1:3]; session=sys.argv[3]; private_base=sys.argv[4]=='remote'
if not os.path.isabs(base) or os.path.normpath(base)!=base or os.path.dirname(os.path.dirname(source))!=base: raise RuntimeError('invalid retained browser profile base')
current='/'
for name in source.strip('/').split('/'):
 current=os.path.join(current,name)
 try: details=os.lstat(current)
 except FileNotFoundError: print('false'); sys.exit(0)
 if not stat.S_ISDIR(details.st_mode) or stat.S_ISLNK(details.st_mode): raise RuntimeError('retained browser profile path is not canonical')
 if current==base and (details.st_uid!=os.getuid() or details.st_mode & 0o022 or private_base and details.st_mode & 0o077): raise RuntimeError('retained browser profile base ownership changed')
 if current==os.path.dirname(source) and (details.st_uid!=os.getuid() or details.st_mode & 0o077): raise RuntimeError('retained browser profile parent is not private')
 if current==source and (details.st_uid!=os.getuid() or details.st_mode & 0o007): raise RuntimeError('retained browser profile mount ownership changed')
acl=subprocess.check_output(['/usr/bin/getfacl','-cpn',source],text=True,timeout=2)
allowed={'user::rwx','user:1000:rwx','group::---','mask::rwx','other::---','default:user::rwx','default:user:1000:rwx','default:group::---','default:mask::rwx','default:other::---'}
if any(line.strip() and line.strip() not in allowed for line in acl.splitlines()): raise RuntimeError('retained browser profile has unrelated ACL access')
if session:
 try: os.lstat(os.path.join(source,hashlib.sha256(session.encode()).hexdigest())); present=True
 except FileNotFoundError: present=False
else: present=bool(os.listdir(source))
print(json.dumps(present))`;

export async function retainedBrowserProfilesExist(source: string, session?: string, remote?: { alias: string; base: string }): Promise<boolean> {
  const base = remote?.base ?? join(source, "..", "..");
  if (session && !/^[A-Za-z0-9_.-]{1,96}$/.test(session)) throw new Error("Invalid retained browser profile recipient.");
  if (!remote && process.platform !== "linux") {
    const details = await fs.lstat(source).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!details) return false;
    if (!details.isDirectory() || details.isSymbolicLink() || (await fs.readdir(source)).length) throw new Error("Retained native browser profiles require verified Linux cleanup.");
    const verified = await fs.lstat(source);
    if (verified.dev !== details.dev || verified.ino !== details.ino || !verified.isDirectory() || verified.isSymbolicLink()) throw new Error("Native browser profile changed during inspection.");
    return false;
  }
  let command = "/usr/bin/python3", args = ["-I", "-c", retainedBrowserProfileProbeProgram, base, source, session ?? "", remote ? "remote" : "local"];
  let env: NodeJS.ProcessEnv | undefined;
  if (remote) {
    const ssh = prepareVpsSsh(DATA_DIR, augmentedPath());
    const prepared = vpsBrowserProfileSshArgs(remote.alias, base, source, ssh.configPath);
    command = "ssh"; args = [...prepared.slice(0, -1), `python3 -I -c ${quote(retainedBrowserProfileProbeProgram)} ${quote(base)} ${quote(source)} ${quote(session ?? "")} remote`];
    env = { PATH: ssh.path, ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) };
  }
  const { stdout } = await runVpsCommand(command, args, env ?? { PATH: "/usr/bin:/bin" }, { timeoutMs: 8750, termGraceMs: 250 });
  const result: unknown = JSON.parse(stdout);
  if (typeof result !== "boolean") throw new Error("Retained browser profile inspection did not prove absence.");
  return result;
}

export const prepareVpsBrowserProfileProgram = `import os,sys,stat,subprocess,json
base,source=sys.argv[1:3]; private_base=len(sys.argv)<4 or sys.argv[3]!='local'
if not os.path.isabs(base) or os.path.normpath(base)!=base or os.path.dirname(os.path.dirname(source))!=base: raise RuntimeError('invalid browser profile base')
current='/'
for name in base.strip('/').split('/'):
 current=os.path.join(current,name)
 try: os.mkdir(current,0o700)
 except FileExistsError: pass
 st=os.lstat(current)
 if not stat.S_ISDIR(st.st_mode) or stat.S_ISLNK(st.st_mode): raise RuntimeError('browser profile base is not canonical')
st=os.lstat(base)
if st.st_uid!=os.getuid() or st.st_mode & 0o022 or private_base and st.st_mode & 0o077: raise RuntimeError('browser profile base must be safely owned by its host user')
parent=os.path.dirname(source)
for directory in [parent,source]:
 try: os.mkdir(directory,0o700)
 except FileExistsError: pass
 st=os.lstat(directory)
 if not stat.S_ISDIR(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink<2 or os.path.realpath(directory)!=directory: raise RuntimeError('browser profile directory ownership changed')
 if directory==parent and st.st_mode & 0o077: raise RuntimeError('browser profile parent is not private')
subprocess.run(['/usr/bin/setfacl','-m','u:1000:rwx,d:u:1000:rwx,d:u::rwx,d:g::---,d:o::---',source],check=True,timeout=2)
acl=subprocess.check_output(['/usr/bin/getfacl','-cpn',source],text=True,timeout=2)
allowed={'user::rwx','user:1000:rwx','group::---','mask::rwx','other::---','default:user::rwx','default:user:1000:rwx','default:group::---','default:mask::rwx','default:other::---'}
if any(line.strip() and line.strip() not in allowed for line in acl.splitlines()): raise RuntimeError('browser profile has unrelated ACL access')
print(json.dumps({'source':source,'owner':os.getuid()}))`;

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

export function vpsBrowserProfileSshArgs(alias: string, base: string, source: string, configPath: string | null = null): string[] {
  if (!isValidSshAlias(alias) || !isValidVpsBrowserDataDir(base) || !source.startsWith(`${base}/qutebrowser-profiles/`) || !/^[a-f0-9]{64}$/.test(source.slice(`${base}/qutebrowser-profiles/`.length))) throw new Error("Invalid remote browser profile preparation.");
  return [...(configPath ? ["-F", configPath] : []), "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-o", "PermitLocalCommand=no", alias, `python3 -I -c ${quote(prepareVpsBrowserProfileProgram)} ${quote(base)} ${quote(source)}`];
}

export async function prepareVpsBrowserProfile(cfg: AppConfig, botId: string, alias: string, preparedSsh?: VpsSshSetup): Promise<void> {
  const mount = vpsBrowserProfileMount(cfg, botId);
  if (!mount) throw new Error("Set vps.browserDataDir to a private absolute directory on the VPS before enabling native browsing there.");
  const ssh = preparedSsh ?? prepareVpsSsh(DATA_DIR, augmentedPath());
  const { stdout } = await runVpsCommand("ssh", vpsBrowserProfileSshArgs(alias, cfg.vps!.browserDataDir!, mount.source, ssh.configPath), { PATH: ssh.path, ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) }, { timeoutMs: 8750, termGraceMs: 250 });
  const result = JSON.parse(stdout) as { source?: unknown; owner?: unknown };
  if (result.source !== mount.source || !Number.isInteger(result.owner) || Number(result.owner) < 0) throw new Error("Remote browser profile preparation did not prove its exact recipient.");
}

export interface NativeProfileBinding {
  version: 1; partitionId: string; ownerId: string; computer: "vm" | "vps";
  alias: string | null; remoteBase: string | null; daemonId: string;
}

function validBinding(value: unknown, profile: BrowserProfileIdentity): NativeProfileBinding {
  const row = value as NativeProfileBinding;
  const expected = browserRecipientOwnerId({ botId: "profile", profile });
  if (!row || Object.keys(row).sort().join() !== ["version", "partitionId", "ownerId", "computer", "alias", "remoteBase", "daemonId"].sort().join() || row.version !== 1 || row.partitionId !== profile.partitionId || row.ownerId !== expected || !["vm", "vps"].includes(row.computer) || typeof row.daemonId !== "string" || !row.daemonId || row.daemonId.length > 256 || /[\r\n\0]/.test(row.daemonId) || (row.computer === "vm" ? row.alias !== null || row.remoteBase !== null : !isValidSshAlias(row.alias) || !isValidVpsBrowserDataDir(row.remoteBase))) throw new Error("The shared browser physical binding is invalid.");
  return row;
}

async function profileBindingRoot(dataDir: string, profile: BrowserProfileIdentity, current: () => void) {
  current(); const path = browserRecipientDataDir(dataDir, { botId: "profile", profile });
  if (await fs.realpath(dataDir) !== dataDir) throw new Error("The shared browser data root is not canonical."); current();
  for (const directory of [join(path, ".."), path]) {
    let stat;
    try { stat = await fs.lstat(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    current(); if (!stat.isDirectory() || stat.uid !== process.getuid!() || stat.mode & 0o077 || await fs.realpath(directory) !== directory) throw new Error("The shared browser binding directory is not private.");
  }
  const root = await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW), identity = await root.stat();
  const verify = async () => { current(); const next = await fs.lstat(path); current(); if (!next.isDirectory() || next.dev !== identity.dev || next.ino !== identity.ino || next.uid !== process.getuid!() || next.mode & 0o077) throw new Error("The shared browser physical binding changed."); };
  try {
    const { stdout } = await runVpsCommand("/usr/bin/getfacl", ["-cpn", `/proc/${process.pid}/fd/${root.fd}/.`], { PATH: "/usr/bin:/bin" }, { timeoutMs: 1500, termGraceMs: 100 }); current();
    if (stdout.trim().split("\n").sort().join("\n") !== ["group::---", "other::---", "user::rwx"].join("\n")) throw new Error("The shared browser physical binding has unrelated ACL access.");
    await verify(); return { root, verify };
  } catch (error) { await root.close(); throw error; }
}

async function closeProfileBinding(root: fs.FileHandle, file?: fs.FileHandle, temp?: string): Promise<void> {
  let failure: unknown;
  try {
    if (file && temp) {
      const original = await file.stat();
      try {
        const named = await fs.lstat(temp);
        if (named.dev !== original.dev || named.ino !== original.ino) throw new Error("Shared browser temporary binding changed.");
        await fs.unlink(temp);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  } catch (error) { failure = error; }
  const closed = await Promise.allSettled([file?.close(), root.close()]);
  if (failure) throw failure;
  if (closed.some(result => result.status === "rejected")) throw new Error("Shared browser binding descriptor cleanup failed.");
}

export async function readNativeProfileBinding(dataDir: string, profile: BrowserProfileIdentity, current: () => void): Promise<NativeProfileBinding | undefined> {
  const held = await profileBindingRoot(dataDir, profile, current); if (!held) return;
  let file: fs.FileHandle | undefined;
  try {
    const path = `/proc/${process.pid}/fd/${held.root.fd}/.physical-browser.json`;
    try { file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    current(); const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid!() || stat.mode & 0o077 || stat.nlink !== 1 || stat.size > 4096) throw new Error("The shared browser physical binding is not private.");
    const result = validBinding(JSON.parse(await file.readFile("utf8")), profile); await held.verify();
    const named = await fs.lstat(path); current(); if (named.dev !== stat.dev || named.ino !== stat.ino) throw new Error("The shared browser physical binding changed.");
    return result;
  } finally { await closeProfileBinding(held.root, file); }
}

export async function saveNativeProfileBinding(dataDir: string, profile: BrowserProfileIdentity, binding: NativeProfileBinding, current: () => void): Promise<void> {
  validBinding(binding, profile); await prepareBrowserRecipientDataDir(dataDir, { botId: "profile", profile }, current);
  const existing = await readNativeProfileBinding(dataDir, profile, current);
  if (existing) { if (Object.entries(binding).some(([key, value]) => existing[key as keyof NativeProfileBinding] !== value)) throw new Error("This browser profile is bound to another desktop; explicitly delete its profile before moving it."); return; }
  const held = await profileBindingRoot(dataDir, profile, current); if (!held) throw new Error("The shared browser binding directory disappeared.");
  let file: fs.FileHandle | undefined; const temp = `/proc/${process.pid}/fd/${held.root.fd}/.binding-${randomUUID()}`;
  try {
    await held.verify(); file = await fs.open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    current(); await file.writeFile(JSON.stringify(binding)); await file.sync(); await held.verify();
    await fs.link(temp, `/proc/${process.pid}/fd/${held.root.fd}/.physical-browser.json`); await fs.unlink(temp); await held.root.sync(); await held.verify();
  } finally { await closeProfileBinding(held.root, file, temp); }
}
