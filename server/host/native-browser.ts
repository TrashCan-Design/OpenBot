import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createConnection, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { promisify } from "node:util";

import { browserEngineEncryptionKey, resolveAgentBrowserBinary, closeBrowserSession } from "../browser-engine.ts";
import { browserRuntimeEnv } from "../browser-runtime-env.ts";
import { resolveAgentBrowserReleaseAsset } from "../browser-engine-release.ts";
import type { BrowserSpawnSpec } from "../browser-runtime.ts";
import { exportFromQutebrowserCdp } from "../browser/auth-vault.ts";
import { createObscuraSession, resolveObscuraBinary, obscuraProcessEnv, purgeObscuraAuthProfiles } from "../browser/obscura.ts";
import type { NativeProfileAclTools } from "../browser/native-state.ts";
import { browserEgress } from "../browser/egress/registry.ts";
import { openQutebrowserExportTransport } from "../browser-dual-transport.ts";
import { IMAGE, OPENBOT_IMAGE_LAYER_LABEL, dockerSecurityIsHardened, imageLabelsMatch, containerOwnershipLabelsMatch, qutebrowserProfileMount, perBotLocalVmTarget, type LocalVmTarget } from "../container-computer.ts";
import { OPENBOT_VPS_CONTAINER_LABEL, OPENBOT_VPS_MANAGED_LABEL, vpsContainerName, vpsDockerArgs } from "../vps-computer.ts";
import { vpsBrowserProfileMount, purgeGuestBrowserProfileProgram, discoverGuestBrowserProfilesProgram, retainedBrowserProfilesExist } from "../vps-browser-profile.ts";
import { vpsSshAlias, type AppConfig } from "../config.ts";
import { augmentedPath } from "../env-path.ts";
import { killCliTree, spawnCli } from "../procs.ts";
import { deleteBrowserAuthVault, deleteBrowserAuthVaultBot, browserAuthVaultBotDirectory } from "../browser/auth-vault.ts";
import type { Audience } from "../audience.ts";
import { DualBrowserUnavailableError, type DualBrowserBackend, type DualBrowserContext, type DualBrowserProvider } from "./dual-browser.ts";

const run = promisify(execFile);
interface NativeSpecBinding {
  check(): void;
  spec: BrowserSpawnSpec;
  run<T>(current: () => void, run: (guard: () => void) => Promise<T>): Promise<T>;
}
const nativeSpecs = new Map<string, NativeSpecBinding>();
const controllerIdentities = new Map<string, { identity: string; approved: boolean }>();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const sameContext = (a: DualBrowserContext, b: DualBrowserContext) => a.session === b.session && a.botId === b.botId && a.threadId === b.threadId && a.dataDir === b.dataDir;

function verifiedLaunchRecord(value: unknown, generation: string): Record<string, unknown> & { port: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Qutebrowser process acknowledgement.");
  const row = value as Record<string, unknown>, args = row.args;
  if (row.generation !== generation || typeof row.start !== "string" || !/^\d{1,32}$/.test(row.start) || !Number.isSafeInteger(row.pid) || Number(row.pid) <= 1 || !Number.isSafeInteger(row.profileFd) || Number(row.profileFd) < 3 || !Number.isSafeInteger(row.profileDevice) || !Number.isSafeInteger(row.profileInode) || Number(row.profileInode) <= 0 || !Number.isInteger(row.port) || Number(row.port) < 1024 || Number(row.port) > 65535 || !Array.isArray(args) || args.length > 100 || args.some(arg => typeof arg !== "string" || arg.includes("\0") || arg.length > 4096) || !["/opt/openbot-browser/bin/python", "/opt/openbot-browser/bin/python3.13"].includes(args[0]) || args[1] !== "/usr/local/bin/qutebrowser" || args.filter(arg => arg === "--basedir").length !== 1 || args[args.indexOf("--basedir") + 1] !== `/proc/${row.pid}/fd/${row.profileFd}`) throw new Error("Invalid owned Qutebrowser process acknowledgement.");
  return { ...row, args: [...args], port: Number(row.port) };
}

export function approvedNativeController(): string | null {
  const controller = resolveAgentBrowserBinary({ managedOnly: true }), pin = resolveAgentBrowserReleaseAsset(process.platform, process.arch);
  if (!controller || !pin) return null;
  try {
    const details = lstatSync(controller, { bigint: true });
    if (realpathSync(controller) !== controller || !details.isFile() || details.size !== BigInt(pin.bytes) || details.mode & 0o022n || ![0n, BigInt(process.getuid!())].includes(details.uid)) return null;
    const identity = [details.dev, details.ino, details.mtimeNs, details.ctimeNs, details.size].join(":");
    const cached = controllerIdentities.get(controller);
    if (cached?.identity === identity) return cached.approved ? controller : null;
    const approved = createHash("sha256").update(readFileSync(controller)).digest("hex") === pin.sha256;
    controllerIdentities.set(controller, { identity, approved });
    return approved ? controller : null;
  } catch { return null; }
}

export function qutebrowserRuntimeSpec(spec: BrowserSpawnSpec): BrowserSpawnSpec | undefined {
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser" || spec.command !== "openbot-qutebrowser-native" || spec.args?.length !== 1) return;
  const bound = nativeSpecs.get(spec.args[0]);
  if (!bound) return;
  bound.check();
  if (bound.spec.env.AGENT_BROWSER_SESSION !== spec.env.AGENT_BROWSER_SESSION) return;
  return { command: bound.spec.command, args: [...bound.spec.args], env: { ...bound.spec.env } };
}

export async function withQutebrowserAdmission<T>(spec: BrowserSpawnSpec, current: () => void, run: (guard: () => void) => Promise<T>): Promise<T> {
  current();
  if (spec.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser") { const result = await run(current); current(); return result; }
  if (spec.command !== "openbot-qutebrowser-native" || spec.args.length !== 1) throw new Error("Native desktop operation requires its captured provider binding.");
  const binding = nativeSpecs.get(spec.args[0]);
  if (!binding || binding.spec.env.AGENT_BROWSER_SESSION !== spec.env.AGENT_BROWSER_SESSION) throw new Error("Native desktop operation generation changed.");
  return binding.run(current, run);
}

const GUEST_PROBE = `import os,sys,subprocess,json
if os.uname().machine != 'x86_64': raise RuntimeError('unverified native architecture')
for p in ['/usr/local/bin/qutebrowser','/usr/bin/socat','/usr/bin/sqlite3','/etc/qutebrowser/config.py']:
 if not os.path.isfile(p): raise RuntimeError('missing native prerequisite')
print(json.dumps({'qute':subprocess.check_output(['/opt/openbot-browser/bin/python','-c','import importlib.metadata; print(importlib.metadata.version("qutebrowser"))'],text=True).strip()}))`;

const GUEST_OWNER_CHECK = `def reconcile_owner(profile,root):
 owner=os.path.join(root,'.openbot-owner')
 try: before=os.lstat(owner)
 except FileNotFoundError: return
 if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_nlink!=1 or before.st_mode & 0o077: raise RuntimeError('invalid existing profile owner')
 try:
  handle=os.open(owner,os.O_RDONLY|os.O_NOFOLLOW)
  with os.fdopen(handle) as source: previous=json.loads(source.read(65537))
 except (ValueError,UnicodeError): previous={}
 pid=previous.get('pid',previous.get('launcherPid')); born=previous.get('start',previous.get('launcherStart'))
 if isinstance(pid,int) and pid>1 and isinstance(born,str):
  try:
   fields=open('/proc/'+str(pid)+'/stat').read().rsplit(')',1)[1].split()
   if fields[0] not in ['Z','X'] and fields[19]==born: raise RuntimeError('the existing profile owner is still alive')
  except FileNotFoundError: pass
 for name in os.listdir('/proc'):
  if not name.isdecimal() or int(name)==os.getpid(): continue
  base='/proc/'+name
  try:
   fields=open(base+'/stat').read().rsplit(')',1)[1].split()
   if fields[0] in ['Z','X'] or os.stat(base).st_uid!=os.getuid(): continue
   for number in os.listdir(base+'/fd'):
    try:
     target=os.readlink(base+'/fd/'+number).removesuffix(' (deleted)')
     if target==profile or target.startswith(profile+'/'): raise RuntimeError('the profile still has a live process')
    except FileNotFoundError: pass
  except FileNotFoundError: pass
  except PermissionError:
   try:
    if open(base+'/stat').read().rsplit(')',1)[1].split()[0] not in ['Z','X']: raise
   except FileNotFoundError: pass
 if os.lstat(owner).st_ino!=before.st_ino: raise RuntimeError('profile owner changed during reconciliation')
 os.unlink(owner)`;

function guardedGuestLaunch(body: string): string {
  const [imports, ...lines] = body.split("\n");
  return `${imports}\nspawned=False\ntry:\n${lines.map(line => ` ${line}`).join("\n")}\nexcept Exception as error:\n print(json.dumps({'uncertain':True} if spawned else {'refused':True,'reason':str(error)}),flush=True)`;
}

const GUEST_LAUNCH = guardedGuestLaunch(`import os,sys,socket,json,subprocess,time,stat
${GUEST_OWNER_CHECK}
profile,generation,proxy,bot_digest,session=sys.argv[1:]
os.makedirs(profile,mode=0o700,exist_ok=True)
s=os.lstat(profile)
if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o077: raise RuntimeError('profile is not private')
profile_fd=os.open(profile,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
if os.fstat(profile_fd).st_ino!=s.st_ino or os.fstat(profile_fd).st_dev!=s.st_dev: raise RuntimeError('profile changed before launch')
root='/proc/self/fd/'+str(profile_fd)
marker=os.path.join(root,'.openbot-profile'); expected_marker='openbot-qutebrowser-v1\\n'+bot_digest+'\\n'+session+'\\nteam\\n'
try:
 marker_fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
except FileExistsError:
 marker_fd=os.open(marker,os.O_RDONLY|os.O_NOFOLLOW)
 with os.fdopen(marker_fd) as existing:
  marker_stat=os.fstat(existing.fileno())
  if marker_stat.st_uid!=os.getuid() or marker_stat.st_nlink!=1 or marker_stat.st_mode & 0o077 or existing.read(1025)!=expected_marker: raise RuntimeError('native profile recipient changed')
else:
 with os.fdopen(marker_fd,'w') as created: created.write(expected_marker); created.flush(); os.fsync(created.fileno())
reconcile_owner(profile,root)
owner=os.path.join(root,'.openbot-owner')
fd=os.open(owner,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
launcher_start=open('/proc/self/stat').read().rsplit(')',1)[1].split()[19]
os.write(fd,json.dumps({'launcherPid':os.getpid(),'launcherStart':launcher_start,'generation':generation}).encode()); os.fsync(fd)
probe=socket.socket(); probe.bind(('127.0.0.1',0)); port=probe.getsockname()[1]; probe.close()
args=['/usr/local/bin/qutebrowser','--no-err-windows','--config-py','/etc/qutebrowser/config.py','--basedir',profile,'--set','content.proxy','socks://127.0.0.1:'+proxy,'--set','content.proxy_dns_requests','true','--qt-flag','remote-debugging-address=127.0.0.1','--qt-flag','remote-debugging-port='+str(port),'--qt-flag','remote-allow-origins=http://127.0.0.1:'+str(port),'--qt-flag','proxy-server=socks5://127.0.0.1:'+proxy,'--qt-flag','proxy-bypass-list=<-loopback>','--qt-flag','webrtc-ip-handling-policy=disable_non_proxied_udp','--qt-flag','force-webrtc-ip-handling-policy=disable_non_proxied_udp','about:blank']
env={'HOME':'/home/cua','USER':'cua','DISPLAY':':1','XAUTHORITY':'/home/cua/.Xauthority','PATH':'/usr/local/bin:/usr/bin:/bin','QTWEBENGINE_DISABLE_SANDBOX':'1'}
script="import os,sys; fd=int(sys.argv[1]); args=sys.argv[2:]; base='/proc/'+str(os.getpid())+'/fd/'+str(fd); args[args.index('--basedir')+1]=base; os.environ.update({'HOME':base,'XDG_DATA_HOME':base+'/qt-data','XDG_CONFIG_HOME':base+'/qt-config','XDG_CACHE_HOME':base+'/qt-cache'}); os.execv(args[0],args)"
try:
 with open(os.path.join(root,'browser.log'),'ab',buffering=0) as log: p=subprocess.Popen(['/opt/openbot-browser/bin/python','-I','-c',script,str(profile_fd),*args],pass_fds=(profile_fd,),stdin=subprocess.DEVNULL,stdout=log,stderr=log,env=env,start_new_session=True)
 spawned=True
 until=time.monotonic()+2
 while True:
  actual=[a.decode() for a in open('/proc/'+str(p.pid)+'/cmdline','rb').read().split(bytes([0]))[:-1]]
  if len(actual)>2 and actual[1]=='/usr/local/bin/qutebrowser' and '--basedir' in actual and actual[actual.index('--basedir')+1]=='/proc/'+str(p.pid)+'/fd/'+str(profile_fd): break
  if time.monotonic()>=until: raise RuntimeError('qutebrowser exec acknowledgement is uncertain')
  time.sleep(.01)
 start=open('/proc/'+str(p.pid)+'/stat').read().rsplit(')',1)[1].split()[19]
 record={'generation':generation,'pid':p.pid,'start':start,'args':actual,'port':port,'profileDevice':s.st_dev,'profileInode':s.st_ino,'profileFd':profile_fd}
 os.lseek(fd,0,os.SEEK_SET); os.ftruncate(fd,0); os.write(fd,json.dumps(record).encode()); os.fsync(fd)
 print(json.dumps(record),flush=True)
finally: os.close(fd); os.close(profile_fd)`);

const GUEST_DISCOVER = `import sys,time,json,urllib.request
port=int(sys.argv[1]); deadline=time.monotonic()+8
while True:
 try:
  opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
  with opener.open('http://127.0.0.1:'+str(port)+'/json/version',timeout=.5) as response: print(response.read().decode()); break
 except Exception:
  if time.monotonic()>=deadline: raise
  time.sleep(.1)`;

const GUEST_VERIFY = `import os,sys,json
expected=json.loads(sys.argv[1]); pid=expected['pid']
def identity(p):
 try:
  fields=open('/proc/'+str(p)+'/stat').read().rsplit(')',1)[1].split()
  return (fields[19],int(fields[1]),[a.decode() for a in open('/proc/'+str(p)+'/cmdline','rb').read().split(bytes([0]))[:-1]]) if fields[0] not in ['Z','X'] else None
 except FileNotFoundError: return None
live=identity(pid)
profile_stat=os.stat('/proc/'+str(pid)+'/fd/'+str(expected['profileFd']))
if profile_stat.st_dev!=expected['profileDevice'] or profile_stat.st_ino!=expected['profileInode']: raise RuntimeError('profile descriptor identity changed')
if not live or live[0]!=expected['start'] or live[2]!=expected['args']: raise RuntimeError('browser process identity changed')
table={}
for name in os.listdir('/proc'):
 if name.isdecimal():
  row=identity(int(name))
  if row: table[int(name)]=row
tree={pid}
while True:
 more={p for p,r in table.items() if p not in tree and r[1] in tree}
 if not more: break
 tree.update(more)
inodes=set()
for line in open('/proc/net/tcp').readlines()[1:]:
 fields=line.split(); address,port=fields[1].split(':')
 if int(port,16)==expected['port'] and fields[3]=='0A':
  if address!='0100007F': raise RuntimeError('browser endpoint is not loopback')
  inodes.add('socket:['+fields[9]+']')
for p in tree:
 try:
  for fd in os.listdir('/proc/'+str(p)+'/fd'):
   try:
    if os.readlink('/proc/'+str(p)+'/fd/'+fd) in inodes: print('verified'); sys.exit(0)
   except FileNotFoundError: pass
 except FileNotFoundError: pass
raise RuntimeError('browser does not own its CDP listener')`;

const GUEST_STOP = `import os,sys,json,time,signal,sqlite3,stat,shutil
profile,generation,expected_record,purge,budget=sys.argv[1:]; expected_record=json.loads(expected_record); owner=os.path.join(profile,'.openbot-owner')
try:
 st=os.lstat(owner)
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_nlink!=1: raise RuntimeError('invalid owner record')
 with open(owner) as f: saved=json.load(f)
except FileNotFoundError: sys.exit(0)
if saved['generation'] != generation or saved != expected_record: raise RuntimeError('foreign generation')
profile_stat=os.lstat(profile)
if profile_stat.st_dev!=saved['profileDevice'] or profile_stat.st_ino!=saved['profileInode']: raise RuntimeError('profile directory identity changed')
def identity(pid):
 try:
  raw=open('/proc/'+str(pid)+'/stat').read().rsplit(')',1)[1].split()
  if raw[0] in ['Z','X']: return None
  return (raw[19],int(raw[1]),open('/proc/'+str(pid)+'/cmdline','rb').read().split(bytes([0]))[:-1],int(raw[3]))
 except FileNotFoundError: return None
pid=saved['pid']; expected=[a.encode() for a in saved['args']]; live=identity(pid)
if live and (live[0]!=saved['start'] or live[2]!=expected): raise RuntimeError('process identity changed')
if live:
 owned_profile=os.stat('/proc/'+str(pid)+'/fd/'+str(saved['profileFd']))
 if owned_profile.st_dev!=saved['profileDevice'] or owned_profile.st_ino!=saved['profileInode']: raise RuntimeError('live process profile identity changed')
table={}
for name in os.listdir('/proc'):
 if name.isdecimal():
  row=identity(int(name))
  if row: table[int(name)]=row
tree={p:row for p,row in table.items() if row[3]==pid}
if live: tree[pid]=live
while True:
 more={p:r for p,r in table.items() if p not in tree and r[1] in tree}
 if not more: break
 tree.update(more)
def same(p,row):
 now=identity(p)
 return now and now[0]==row[0] and now[2]==row[2]
if live:
 os.kill(pid,signal.SIGTERM); until=time.monotonic()+min(3,max(0,float(budget)/1000-1.7))
 while time.monotonic()<until and same(pid,live): time.sleep(.05)
checkpoint_error=None
try:
 for relative in ['data/webengine/Cookies','data/webengine/Default/Cookies','data/Cache/Cookies']:
  db=os.path.join(profile,relative)
  if os.path.exists(db):
   if os.path.islink(db) or os.path.commonpath([os.path.realpath(db),os.path.realpath(profile)])!=os.path.realpath(profile): raise RuntimeError('foreign cookie database')
   with sqlite3.connect('file:'+db+'?mode=rw',uri=True,timeout=.5) as c: c.execute('PRAGMA wal_checkpoint(TRUNCATE);')
except Exception as error: checkpoint_error=error
finally:
 for p,row in reversed(list(tree.items())):
  if same(p,row):
   try: os.kill(p,signal.SIGKILL)
   except ProcessLookupError: pass
if checkpoint_error and purge!='purge': raise checkpoint_error
if os.lstat(owner).st_ino!=st.st_ino: raise RuntimeError('owner changed')
os.unlink(owner)
if purge=='purge':
 directory=os.open(profile,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  st=os.fstat(directory)
  if st.st_dev!=saved['profileDevice'] or st.st_ino!=saved['profileInode']: raise RuntimeError('profile changed before deletion')
  for name in os.listdir(directory):
   entry=os.stat(name,dir_fd=directory,follow_symlinks=False)
   if stat.S_ISDIR(entry.st_mode): shutil.rmtree(name,dir_fd=directory)
   else: os.unlink(name,dir_fd=directory)
  st=os.lstat(profile)
  if st.st_dev!=saved['profileDevice'] or st.st_ino!=saved['profileInode']: raise RuntimeError('profile changed during deletion')
  os.rmdir(profile)
 finally: os.close(directory)`;

const GUEST_PROXY = `import socket,threading,sys,json,base64
lock=threading.Lock(); sockets={}; next_id=0
server=socket.socket(); server.bind(('127.0.0.1',0)); server.listen(32)
def send(message):
 with lock: sys.stdout.write(json.dumps(message)+'\\n'); sys.stdout.flush()
send({'ready':server.getsockname()[1]})
def read_client(identifier,client):
 try:
  while True:
   data=client.recv(32768)
   if not data: break
   send({'id':identifier,'data':base64.b64encode(data).decode()})
 finally:
  sockets.pop(identifier,None); client.close(); send({'id':identifier,'end':True})
def accept():
 global next_id
 while True:
  client,_=server.accept()
  if len(sockets)>=128: client.close(); continue
  next_id+=1; sockets[next_id]=client; send({'id':next_id,'open':True})
  threading.Thread(target=read_client,args=(next_id,client),daemon=True).start()
threading.Thread(target=accept,daemon=True).start()
try:
 for line in sys.stdin:
  if len(line)>131072: break
  message=json.loads(line); client=sockets.get(message['id'])
  if not client: continue
  if 'data' in message:
   try: client.sendall(base64.b64decode(message['data'],validate=True))
   except OSError: client.close()
  if message.get('end'):
   try: client.shutdown(socket.SHUT_RDWR)
   except OSError: pass
finally:
 server.close()
 for client in list(sockets.values()): client.close()`;

export const qutebrowserGuestPrograms = Object.freeze({ probe: GUEST_PROBE, launch: GUEST_LAUNCH, discover: GUEST_DISCOVER, verify: GUEST_VERIFY, stop: GUEST_STOP, proxy: GUEST_PROXY, owner: `import os,sys,stat,json\n${GUEST_OWNER_CHECK}\nprofile=sys.argv[1]; reconcile_owner(profile,profile)` });

type Guest = { command: string; prefix: string[]; id: string; profile: string; image: string; daemonId: string; mount: { source: string; destination: string } };
type Owned = { reservations?: Set<() => void>; controller?: BrowserSpawnSpec; ready?: boolean; admitted?: boolean; route: string; record?: Record<string, unknown>; launched?: boolean; sockets?: Set<Duplex>; context: DualBrowserContext; backend: DualBrowserBackend; id: string; guest?: Guest; obscura?: ReturnType<typeof createObscuraSession>; proxy?: GuestProxy; server?: Server; cdpPort?: number; path?: string; closing?: boolean; revoking?: boolean; channelHealthy?: () => boolean; closeCdp?: () => Promise<void> };
type GuestProxy = { port: number; alive(): boolean; check(): void; close(): Promise<void> };

interface GuestInspection {
  Id?: string;
  Image?: string;
  State?: { Running?: boolean };
  Config?: { Labels?: Record<string, string> };
  HostConfig?: Parameters<typeof dockerSecurityIsHardened>[0] & { Binds?: string[]; VolumesFrom?: string[]; PortBindings?: Record<string, unknown>; NetworkMode?: string; PublishAllPorts?: boolean };
  NetworkSettings?: { Ports?: Record<string, { HostPort?: string }[] | null>; Networks?: Record<string, unknown> };
  Mounts?: Array<{ Type?: string; Source?: string; Destination?: string; RW?: boolean }>;
}

export function nativeGuestIsSafe(detail: GuestInspection | undefined, image: GuestInspection | undefined, context: DualBrowserContext, target?: LocalVmTarget, remoteProfile?: { source: string; destination: string }, allowStopped = false): boolean {
  const labels = detail?.Config?.Labels, mount = target ? qutebrowserProfileMount(context.botId, context.dataDir) : remoteProfile;
  if (!mount) return false;
  if (!detail?.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(detail.Id) || typeof detail.State?.Running !== "boolean" || !allowStopped && !detail.State.Running || !image?.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(image.Id) || detail.Image !== image.Id || !imageLabelsMatch(image.Config?.Labels) || !imageLabelsMatch(labels) || labels?.[OPENBOT_IMAGE_LAYER_LABEL] !== "8") return false;
  if (!dockerSecurityIsHardened(detail.HostConfig, { restartPolicy: "any" }) || detail.HostConfig?.Binds?.length || detail.HostConfig?.VolumesFrom?.length || Object.keys(detail.HostConfig?.PortBindings ?? {}).length) return false;
  if (!["default", "bridge"].includes(detail.HostConfig?.NetworkMode ?? "")) return false;
  if (detail.HostConfig?.PublishAllPorts || Object.values(detail.NetworkSettings?.Ports ?? {}).some(bindings => bindings?.length) || Object.keys(detail.NetworkSettings?.Networks ?? {}).length !== 1 || !detail.NetworkSettings?.Networks?.bridge) return false;
  if (target ? !containerOwnershipLabelsMatch(labels, target) : labels?.[OPENBOT_VPS_MANAGED_LABEL] !== "1" || labels?.[OPENBOT_VPS_CONTAINER_LABEL] !== vpsContainerName(context.botId)) return false;
  const expected = [{ source: mount.source, destination: mount.destination }, ...(target ? [{ source: target.workspaceDir, destination: "/home/cua/workspace" }] : [])];
  return detail.Mounts?.length === expected.length && expected.every(row => detail.Mounts!.some(actual => actual.Type === "bind" && actual.Source === row.source && actual.Destination === row.destination && actual.RW === true));
}

export interface NativeBrowserProviderOptions {
  cfg: AppConfig;
  botComputer(botId: string): string | undefined;
  localTarget(botId: string, threadId: string): LocalVmTarget;
  vpsAlias?(botId: string): string | null;
  vpsMode?(botId: string): string;
  audienceOf?(threadId: string): Audience;
  guestCurrent?(context: DualBrowserContext): void;
  guestAdmit?(context: DualBrowserContext, current: () => void): void | (() => void) | Promise<void | (() => void)>;
  egressPort?(session: string): Promise<number>;
  key32?: Buffer;
  obscuraCandidates?: readonly string[];
  aclTools?: NativeProfileAclTools;
}

function guestArgs(guest: Guest, command: readonly string[], interactive = false): string[] {
  return [...guest.prefix, "exec", ...(interactive ? ["-i"] : []), "-u", "cua", guest.id, ...command];
}
function guestCliEnv() { return { PATH: augmentedPath(), ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) }; }
async function guestDocker(guest: Guest, args: string[], timeout = 5_000): Promise<string> {
  return (await run(guest.command, [...guest.prefix, ...args], { timeout, maxBuffer: 1024 * 1024, env: guestCliEnv() })).stdout;
}
async function guestRun(guest: Guest, script: string, args: string[] = [], timeout = 10_000): Promise<string> {
  const { stdout } = await run(guest.command, guestArgs(guest, ["/opt/venv/bin/python", "-I", "-c", script, ...args]), { timeout, maxBuffer: 1024 * 1024, env: guestCliEnv() });
  return stdout;
}
function guestSpawn(guest: Guest, command: readonly string[]) {
  return spawnCli(guest.command, guestArgs(guest, command, true), { stdio: ["pipe", "pipe", "pipe"], env: guestCliEnv(), windowsHide: true, box: false });
}

async function isolatedProfileCommand(guest: Guest, program: string, args: string[], current: () => void): Promise<string> {
  const daemon = JSON.parse(await guestDocker(guest, ["info", "--format", "{{json .ID}}"])); current();
  if (daemon !== guest.daemonId) throw new Error("Refusing profile cleanup on a different Docker host.");
  const name = `openbot-native-cleanup-${randomUUID()}`, label = "com.openbot.native-cleanup";
  let id: string | undefined, failure: unknown, output = "";
  const matches = (detail: { Id?: string; Image?: string; Config?: { Labels?: Record<string, string>; User?: string }; HostConfig?: { NetworkMode?: string }; Mounts?: { Type?: string; Source?: string; Destination?: string; RW?: boolean }[] }) => detail.Image === guest.image && detail.Config?.Labels?.[label] === name && detail.Config.User === "1000:1000" && detail.HostConfig?.NetworkMode === "none" && detail.Mounts?.length === 1 && detail.Mounts[0].Type === "bind" && detail.Mounts[0].Source === guest.mount.source && detail.Mounts[0].Destination === guest.mount.destination && detail.Mounts[0].RW === true;
  try {
    current();
    const created = (await guestDocker(guest, ["create", "--name", name, "--label", `${label}=${name}`, "--network", "none", "--user", "1000:1000", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true", "--pids-limit", "64", "--memory", "256m", "--mount", `type=bind,source=${guest.mount.source},target=${guest.mount.destination}`, "--entrypoint", "/opt/venv/bin/python", guest.image, "-I", "-c", program, ...args])).trim();
    if (!/^[a-f0-9]{64}$/.test(created)) throw new Error("Profile cleanup container identity is uncertain."); id = created;
    current(); const detail = JSON.parse(await guestDocker(guest, ["inspect", id]))[0]; current();
    if (!matches(detail) || JSON.parse(await guestDocker(guest, ["info", "--format", "{{json .ID}}"])) !== guest.daemonId) throw new Error("Profile cleanup ownership changed.");
    current(); output = await guestDocker(guest, ["start", "-a", id], 8_000); current();
    const state = JSON.parse(await guestDocker(guest, ["inspect", "--format", "{{json .State}}", id])) as { Running?: boolean; ExitCode?: number }; current();
    if (state.Running !== false || state.ExitCode !== 0) throw new Error("The owned profile cleanup did not complete successfully.");
  } catch (error) { failure = error; }
  finally {
    if (!id) { try { const detail = JSON.parse(await guestDocker(guest, ["inspect", name]))[0]; if (matches(detail) && /^[a-f0-9]{64}$/.test(detail.Id)) id = detail.Id; } catch { /* An unconfirmed cleanup namespace is never adopted or removed. */ } }
    if (id) { try { await guestDocker(guest, ["rm", "-f", id]); } catch (error) { failure ??= error; } }
  }
  if (failure) throw failure;
  return output;
}
async function purgeStoppedGuestProfile(guest: Guest, record: Record<string, unknown>, current: () => void): Promise<void> {
  await isolatedProfileCommand(guest, purgeGuestBrowserProfileProgram, [guest.profile, JSON.stringify(record)], current);
}
function privateStream(guest: Guest, port: number): { stream: Duplex; close(): Promise<void> } {
  const child = guestSpawn(guest, ["/usr/bin/socat", "STDIO", `TCP4:127.0.0.1:${port}`]);
  child.stderr.resume();
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return stopping;
    const work = killCliTree(child, 1_000).then(stopped => { if (!stopped) throw new Error("Private guest stream cleanup is uncertain."); }); stopping = work;
    void work.catch(() => { if (stopping === work) stopping = undefined; }); return work;
  };
  const stream = new Duplex({
    read() { child.stdout.resume(); },
    write(chunk, encoding, callback) { child.stdin.write(chunk, encoding, callback); },
    final(callback) { child.stdin.end(callback); },
    destroy(error, callback) { child.stdout.destroy(); child.stdin.destroy(); void stop().then(() => callback(error), callback); },
  });
  child.stdout.on("data", (chunk: Buffer) => { if (!stream.push(chunk)) child.stdout.pause(); });
  child.stdout.on("end", () => stream.push(null));
  child.stdout.on("error", (error) => stream.destroy(error));
  child.stdin.on("error", (error) => stream.destroy(error));
  child.on("error", (error) => stream.destroy(error));
  return { stream, close: async () => { stream.destroy(); await stop(); } };
}

async function openGuestProxy(guest: Guest, gate: number, current: () => void): Promise<GuestProxy> {
  current(); return openPrivateGuestProxy(guestSpawn(guest, ["/opt/venv/bin/python", "-I", "-u", "-c", GUEST_PROXY]), gate, current);
}

export async function openPrivateGuestProxy(child: ReturnType<typeof guestSpawn>, gate: number, current: () => void): Promise<GuestProxy> {
  current();
  child.stderr.resume();
  const sockets = new Map<number, Socket>();
  let failed = false, buffer = "", ready = false;
  let closing: Promise<void> | undefined;
  let fail!: (error: unknown) => void;
  const write = (message: object) => { if (child.stdin.writableLength > 2 * 1024 * 1024 || !child.stdin.writable) throw new Error("Private proxy backpressure exceeded."); child.stdin.write(`${JSON.stringify(message)}\n`, error => { if (error) fail(error); }); };
  const close = () => {
    if (closing) return closing;
    const work = (async () => { failed = true; for (const socket of sockets.values()) socket.destroy(); sockets.clear(); child.stdin.destroy(); child.stdout.destroy(); if (!await killCliTree(child, 1_000)) throw new Error("Private guest egress cleanup is uncertain."); })(); closing = work;
    void work.catch(() => { if (closing === work) closing = undefined; }); return work;
  };
  const alive = () => !failed && child.exitCode === null && child.signalCode === null;
  const check = () => { current(); if (!alive()) throw new Error("Private guest egress channel closed."); };
  return new Promise<GuestProxy>((resolve, reject) => {
    const timer = setTimeout(() => fail(new DualBrowserUnavailableError("qutebrowser", "Private guest egress channel did not become ready.")), 5_000);
    fail = (error: unknown) => { clearTimeout(timer); void close().then(() => { if (!ready) reject(error); }, cleanup => { if (!ready) reject(cleanup); }); };
    child.on("error", fail); child.on("exit", () => fail(new Error("Private guest egress channel exited.")));
    child.stdin.on("error", fail); child.stdout.on("error", fail); child.stderr.on("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        check(); buffer += chunk.toString("utf8"); if (buffer.length > 262144) throw new Error("Private proxy message exceeded its bound.");
        for (let index; (index = buffer.indexOf("\n")) >= 0;) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          if (line.length > 131072) throw new Error("Private proxy message exceeded its bound.");
          const message = JSON.parse(line) as { ready?: number; id?: number; open?: boolean; data?: string; end?: boolean };
          if (!ready) {
            if (!Number.isInteger(message.ready) || message.ready! < 1024 || message.ready! > 65535) throw new Error("Invalid guest proxy endpoint.");
            ready = true; clearTimeout(timer); resolve({ port: message.ready!, alive, check, close }); continue;
          }
          const id = message.id;
          if (!Number.isSafeInteger(id) || id! <= 0) throw new Error("Invalid private proxy channel.");
          if (message.open) {
            if (sockets.has(id!) || sockets.size >= 128) throw new Error("Private proxy channel limit exceeded.");
            const socket = createConnection({ host: "127.0.0.1", port: gate }); sockets.set(id!, socket);
            socket.on("data", (data) => { try { check(); write({ id, data: data.toString("base64") }); } catch (error) { fail(error); } });
            socket.on("error", () => { try { write({ id, end: true }); } catch (error) { fail(error); } });
            socket.on("close", () => { sockets.delete(id!); try { write({ id, end: true }); } catch (error) { fail(error); } });
          } else if (message.data !== undefined) {
            if (typeof message.data !== "string" || message.data.length > 44000) throw new Error("Invalid private proxy payload.");
            const socket = sockets.get(id!); if (!socket || socket.writableLength > 2 * 1024 * 1024) throw new Error("Private proxy backpressure exceeded.");
            socket.write(Buffer.from(message.data, "base64"));
          } else if (message.end) sockets.get(id!)?.end();
          else throw new Error("Invalid private proxy message.");
        }
      } catch (error) { fail(error); }
    });
  });
}

async function cdpProxy(guest: Guest, port: number, path: string, record: Record<string, unknown>, current: () => void): Promise<{ server: Server; sockets: Set<Duplex>; url: string; healthy(): boolean; closeOwned(): Promise<void> }> {
  const sockets = new Set<Duplex>();
  const channels = new Set<ReturnType<typeof privateStream>>(), failedChannels = new Set<ReturnType<typeof privateStream>>(), closing = new Set<Promise<void>>();
  let failed = false;
  const closeChannel = (channel: ReturnType<typeof privateStream>) => {
    if (!channels.delete(channel)) return;
    const work = channel.close(); closing.add(work);
    void work.then(() => closing.delete(work), () => { failed = true; failedChannels.add(channel); closing.delete(work); });
  };
  const token = randomUUID(), prefix = `/${token}`;
  const server = createServer((request, response) => {
    try {
      current();
      if (request.headers.origin || request.url !== `${prefix}/json/version`) { response.writeHead(403).end(); return; }
      const address = server.address(); if (!address || typeof address === "string") throw new Error("Private browser endpoint closed.");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ Browser: "OpenBot Qutebrowser", "Protocol-Version": "1.3", webSocketDebuggerUrl: `ws://127.0.0.1:${address.port}${prefix}${path}` }));
    } catch { response.writeHead(403).end(); }
  });
  server.on("upgrade", (request, socket, head) => {
    void (async () => { try {
      current();
      if (request.headers.origin || request.url !== `${prefix}${path}`) { socket.destroy(); return; }
      sockets.add(socket); socket.on("close", () => sockets.delete(socket));
      await guestRun(guest, GUEST_VERIFY, [JSON.stringify(record)]); current();
      if (socket.destroyed) return;
      const channel = privateStream(guest, port); channels.add(channel);
      const headers = Object.entries(request.headers).filter(([name]) => !["host", "origin"].includes(name)).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`).join("\r\n");
      channel.stream.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers}\r\n\r\n`);
      if (head.length) channel.stream.write(head);
      socket.pipe(channel.stream).pipe(socket); socket.on("close", () => closeChannel(channel)); channel.stream.on("error", () => socket.destroy());
    } catch { socket.destroy(); } })();
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address(); if (!address || typeof address === "string") throw new Error("Private browser endpoint did not open.");
  return { server, sockets, url: `ws://127.0.0.1:${address.port}${prefix}${path}`, healthy: () => !failed, closeOwned: async () => {
    for (const channel of failedChannels) channels.add(channel); failedChannels.clear(); failed = false;
    for (const socket of sockets) socket.destroy(); for (const channel of channels) closeChannel(channel);
    server.closeAllConnections(); if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await Promise.allSettled(closing); if (failed) throw new Error("Native CDP channel cleanup is uncertain.");
  } };
}

export function createNativeBrowserProvider(options: NativeBrowserProviderOptions): DualBrowserProvider {
  const owned = new Map<string, Owned>();
  const route = (context: DualBrowserContext) => {
    const computer = options.botComputer(context.botId);
    return JSON.stringify(computer === "vps" ? { computer, alias: options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg), mode: options.vpsMode?.(context.botId), profile: options.cfg.vps?.browserDataDir } : computer === "vm" || computer === undefined ? { computer, target: options.localTarget(context.botId, context.threadId) } : { computer });
  };
  const checkPhysical = (entry: Owned) => { if (owned.get(entry.context.session) !== entry || entry.closing) throw new Error("Native browser physical generation changed."); };
  const checkScope = (entry: Owned) => { checkPhysical(entry); if (entry.revoking) throw new Error("Native browser is retiring."); if (entry.proxy && !entry.proxy.alive() || entry.channelHealthy && !entry.channelHealthy()) throw new Error("Native browser private channel failed."); if (route(entry.context) !== entry.route) throw new Error("Native browser target configuration changed."); if (entry.controller && approvedNativeController() !== entry.controller.command) throw new Error("The approved browser controller changed."); if (entry.backend === "qutebrowser" && options.audienceOf?.(entry.context.threadId) && options.audienceOf(entry.context.threadId) !== "team") throw new Error("Native desktop audience changed."); };
  const checkOwned = (entry: Owned) => { checkScope(entry); if (entry.admitted) options.guestCurrent?.(entry.context); };
  const admitted = async <T>(entry: Owned, current: () => void, run: (guard: () => void) => Promise<T>, operation = true): Promise<T> => {
    const before = () => { current(); checkScope(entry); };
    before(); if (!options.guestAdmit) throw new Error("Native desktop admission is unavailable.");
    let release: (() => void) | undefined, dispatched = false;
    try {
      const reservation = await options.guestAdmit(entry.context, before);
      if (typeof reservation === "function") release = reservation;
      else if (reservation !== undefined) throw new Error("Invalid native desktop admission.");
      const guard = () => { current(); checkOwned(entry); };
      guard(); dispatched = operation;
      const result = await run(guard); guard(); release?.(); return result;
    } catch (error) {
      if (dispatched && release) (entry.reservations ??= new Set()).add(release);
      else release?.();
      throw error;
    }
  };
  const key = (context: DualBrowserContext) => options.key32 ?? Buffer.from(browserEngineEncryptionKey(context.dataDir), "hex");
  const entryFor = (context: DualBrowserContext) => { const entry = owned.get(context.session); if (!entry || !sameContext(entry.context, context)) throw new Error("Native browser authentication context changed."); checkOwned(entry); return entry; };
  const planGuest = async (context: DualBrowserContext): Promise<Guest> => {
    if (process.platform !== "linux" || process.arch !== "x64" || !["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync)) throw new DualBrowserUnavailableError("qutebrowser", "Native desktop browsing requires a verified Linux x64 Docker runtime.", false);
    if (options.audienceOf?.(context.threadId) !== undefined && options.audienceOf(context.threadId) !== "team") throw new DualBrowserUnavailableError("qutebrowser", "Private audiences require a dedicated desktop before GUI browsing is available.", false);
    if (!options.guestCurrent || !options.guestAdmit) throw new DualBrowserUnavailableError("qutebrowser", "The desktop ownership authority is unavailable.", false);
    const computer = options.botComputer(context.botId);
    let command: string, prefix: string[], id: string;
    let target: LocalVmTarget | undefined;
    const mount = computer === "vps" ? vpsBrowserProfileMount(options.cfg, context.botId) : qutebrowserProfileMount(context.botId, context.dataDir);
    if (!mount) throw new DualBrowserUnavailableError("qutebrowser", "Configure vps.browserDataDir as a private absolute directory on the VPS.", false);
    if (computer === "vps") {
      const alias = options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg); if (!alias || options.vpsMode?.(context.botId) === "shared") throw new DualBrowserUnavailableError("qutebrowser", "A verified per-bot VPS is required.", false);
      command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync)!; prefix = vpsDockerArgs(alias, []); id = vpsContainerName(context.botId);
    } else if (computer === "vm" || computer === undefined) {
      target = options.localTarget(context.botId, context.threadId);
      if (!target.key.startsWith("bot:") || !target.quteProfile || target.quteProfile.source !== qutebrowserProfileMount(context.botId, context.dataDir).source) throw new DualBrowserUnavailableError("qutebrowser", "Native browsing requires a per-bot desktop with a private profile mount.", false);
      command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync)!; prefix = []; id = target.containerName;
    } else throw new DualBrowserUnavailableError("qutebrowser", "Native browsing requires a verified per-bot Linux desktop.", false);
    let inspected: GuestInspection[];
    try { inspected = JSON.parse((await run(command, [...prefix, "inspect", id], { timeout: 5_000, env: guestCliEnv() })).stdout); }
    catch (error) { if (/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw new DualBrowserUnavailableError("qutebrowser", "Start this bot's private desktop before opening its native browser.", false); throw error; }
    if (!inspected[0]?.State?.Running) throw new DualBrowserUnavailableError("qutebrowser", "Start this bot's private desktop before opening its native browser.", false);
    const image = JSON.parse((await run(command, [...prefix, "image", "inspect", IMAGE], { timeout: 5_000, env: guestCliEnv() })).stdout) as GuestInspection[];
    if (!nativeGuestIsSafe(inspected[0], image[0], context, target, mount)) throw new DualBrowserUnavailableError("qutebrowser", "The per-bot guest image, mounts or security prerequisites are unavailable.", false);
    id = inspected[0].Id!;
    const profile = `${mount.destination}/${digest(context.session)}`;
    const daemonId: unknown = JSON.parse((await run(command, [...prefix, "info", "--format", "{{json .ID}}"], { timeout: 5_000, env: guestCliEnv() })).stdout);
    if (typeof daemonId !== "string" || !daemonId || daemonId.length > 256) throw new Error("Invalid Docker host identity.");
    const guest: Guest = { command, prefix, id, profile, image: inspected[0].Image!, daemonId, mount };
    const mounts = JSON.parse((await run(command, [...prefix, "inspect", "--format", "{{json .Mounts}}", id], { timeout: 5_000, env: guestCliEnv() })).stdout) as Array<{ Type: string; Source: string; Destination: string; RW: boolean }>;
    if (!mounts.some(row => row.Type === "bind" && row.Source === mount.source && row.Destination === mount.destination && row.RW)) throw new DualBrowserUnavailableError("qutebrowser", "The guest has no verified private browser profile mount.", false);
    const result = JSON.parse(await guestRun(guest, GUEST_PROBE)) as { qute?: string };
    if (result.qute !== "3.7.0") throw new DualBrowserUnavailableError("qutebrowser", "The guest browser version has not been verified.", false);
    return guest;
  };
  const retire = async (context: DualBrowserContext, current: () => void, purge: boolean): Promise<void> => {
    current(); const entry = owned.get(context.session);
    if (!entry || !sameContext(entry.context, context) && purge) { if (purge) await purgeRetained(context.dataDir, context.botId, current, context.session); return; }
    if (!sameContext(entry.context, context)) throw new Error("Refusing cleanup of a foreign native browser.");
    const guard = () => { current(); checkPhysical(entry); }; guard(); entry.ready = false; entry.revoking = true;
    let failure: unknown, channelCleanup: Promise<void> | undefined;
    const closeChannels = () => channelCleanup ??= (async () => {
      nativeSpecs.delete(entry.id);
      const results = await Promise.allSettled([entry.closeCdp?.(), entry.proxy?.close()]);
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length) throw new AggregateError(errors, "Native private channel cleanup is uncertain.");
    })();
    const deadline = performance.now() + 8_000, remaining = () => Math.max(1, Math.ceil(deadline - performance.now()));
    try {
      if (entry.obscura) await entry.obscura.close(guard);
      if (entry.guest && entry.launched) {
        if (!entry.record) throw new Error("Qutebrowser launch identity is uncertain; refusing an automatic retry or cleanup.");
        const guest = entry.guest, controller = entry.controller;
        guard();
        const controllerClose = async () => {
          if (!controller) return;
          if (controller.env.AGENT_BROWSER_SESSION !== context.session || controller.env.AGENT_BROWSER_NAMESPACE !== "qutebrowser" || approvedNativeController() !== controller.command) throw new Error("The owned controller identity changed before retirement.");
          if (!await closeBrowserSession(controller.command, browserRuntimeEnv(controller.env), Math.min(250, remaining()))) throw new Error("The owned browser controller did not retire safely.");
          guard();
        };
        const metadata = async () => {
          const [rawDaemon, rawState] = await Promise.all([
            guestDocker(guest, ["info", "--format", "{{json .ID}}"], Math.min(2_000, remaining())),
            guestDocker(guest, ["inspect", "--format", "{{json .State}}", guest.id], Math.min(2_000, remaining())).catch(error => { if (!/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw error; return '{"Running":false}'; }),
          ]); guard();
          if (JSON.parse(rawDaemon) !== guest.daemonId) throw new Error("The captured browser Docker host changed.");
          return (JSON.parse(rawState) as { Running?: boolean }).Running === true;
        };
        const [stoppedController, guestState] = await Promise.allSettled([controllerClose(), metadata()]);
        if (stoppedController.status === "rejected") failure = stoppedController.reason;
        if (guestState.status === "rejected") throw guestState.reason;
        const running = guestState.value;
        void closeChannels().catch(() => {});
        guard();
        if (running) {
          await guestRun(guest, GUEST_STOP, [guest.profile, entry.id, JSON.stringify(entry.record), "retain", String(remaining())], remaining()); guard();
          if (purge) { await guestRun(guest, purgeGuestBrowserProfileProgram, [guest.profile, JSON.stringify(entry.record)], 8_000); guard(); }
        } else if (purge) await purgeStoppedGuestProfile(guest, entry.record, guard);
        else throw new Error("The stopped browser guest requires explicit profile cleanup.");

      }
    } catch (error) { failure = error; }
    finally {
      try { await closeChannels(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    for (const release of entry.reservations ?? []) release(); entry.reservations?.clear();
    guard();
    if (purge) { await purgeObscuraAuthProfiles(context.dataDir, context.botId, guard, context.session); await deleteBrowserAuthVault(context.dataDir, context.botId, context.session, guard); }
    guard(); entry.closing = true; if (owned.get(context.session) === entry) owned.delete(context.session);
  };
  const purgeRetained = async (dataDir: string, botId: string, current: () => void, onlySession?: string): Promise<void> => {
    const eraseVault = async () => {
      await purgeObscuraAuthProfiles(dataDir, botId, current, onlySession); current();
      if (onlySession) await deleteBrowserAuthVault(dataDir, botId, onlySession, current);
      else await deleteBrowserAuthVaultBot(dataDir, botId, current);
    };
    current();
    for (const entry of owned.values()) if (entry.context.botId === botId && entry.context.dataDir === dataDir && (!onlySession || entry.context.session === onlySession)) { await retire(entry.context, current, true); current(); }
    const remote = options.botComputer(botId) === "vps", mount = remote ? vpsBrowserProfileMount(options.cfg, botId) : qutebrowserProfileMount(botId, dataDir);
    if (!mount) { if (existsSync(browserAuthVaultBotDirectory(dataDir, botId))) throw new Error("Restore vps.browserDataDir before deleting retained native browser state."); await eraseVault(); return; }
    const alias = remote ? options.vpsAlias ? options.vpsAlias(botId) : vpsSshAlias(options.cfg) : null;
    if (remote && !alias) throw new Error("Restore the bot's VPS SSH alias before deleting its retained native profile.");
    if (!await retainedBrowserProfilesExist(mount.source, onlySession, remote ? { alias: alias!, base: options.cfg.vps!.browserDataDir! } : undefined)) { current(); await eraseVault(); return; }
    current();
    const command = ["/usr/bin/docker", "/usr/local/bin/docker"].find(existsSync);
    if (!command) throw new Error("Docker is required to delete retained private native browser profiles.");
    const prefix = alias ? vpsDockerArgs(alias, []) : [], target = remote ? undefined : perBotLocalVmTarget(botId, dataDir), name = remote ? vpsContainerName(botId) : target!.containerName;
    const read = async (args: string[]) => (await run(command, [...prefix, ...args], { timeout: 5_000, maxBuffer: 1024 * 1024, env: guestCliEnv() })).stdout;
    let detail: GuestInspection | undefined;
    try { detail = JSON.parse(await read(["inspect", name]))[0]; }
    catch (error) { if (!/No such (?:object|container)/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) throw error; }
    current();
    const image = JSON.parse(await read(["image", "inspect", detail?.Image ?? IMAGE]))[0] as GuestInspection; current();
    const context = { botId, dataDir, session: "native-profile-cleanup", threadId: "native-profile-cleanup" };
    if (detail ? !nativeGuestIsSafe(detail, image, context, target, mount, true) : !imageLabelsMatch(image.Config?.Labels) || !image.Id || !/^(?:sha256:)?[a-f0-9]{64}$/.test(image.Id)) throw new Error("Refusing retained profile cleanup on an unverified guest or image.");
    const daemonId: unknown = JSON.parse(await read(["info", "--format", "{{json .ID}}"])) ; current();
    if (typeof daemonId !== "string" || !daemonId || daemonId.length > 256) throw new Error("Invalid cleanup Docker host identity.");
    const guest: Guest = { command, prefix, id: detail?.Id ?? name, profile: mount.destination, image: image.Id!, daemonId, mount };
    const running = detail?.State?.Running === true;
    let raw: string;
    try { raw = running ? await guestRun(guest, discoverGuestBrowserProfilesProgram, [mount.destination, digest(botId), ...(onlySession ? [onlySession] : [])]) : await isolatedProfileCommand(guest, discoverGuestBrowserProfilesProgram, [mount.destination, digest(botId), ...(onlySession ? [onlySession] : [])], current); }
    catch (error) { if (remote && !detail && /bind source path does not exist/i.test(String((error as { stderr?: unknown }).stderr ?? ""))) { await eraseVault(); return; } throw error; }
    current();
    const profiles: unknown = JSON.parse(raw);
    if (!Array.isArray(profiles) || profiles.length > 1000) throw new Error("Invalid retained native profile inventory.");
    for (const item of profiles) {
      current();
      if (!item || typeof item.session !== "string" || !/^[A-Za-z0-9_.-]{1,96}$/.test(item.session) || item.profile !== `${mount.destination}/${digest(item.session)}` || !Number.isSafeInteger(item.profileDevice) || !Number.isSafeInteger(item.profileInode)) throw new Error("Retained native profile recipient changed.");
      const scope = { ...guest, profile: item.profile }, record = item.record ? verifiedLaunchRecord(item.record, item.record.generation) : { profileDevice: item.profileDevice, profileInode: item.profileInode };
      if (record.profileDevice !== item.profileDevice || record.profileInode !== item.profileInode) throw new Error("Retained native profile identity changed.");
      if (running && item.record) { const generation = verifiedLaunchRecord(item.record, item.record.generation).generation; await guestRun(scope, GUEST_STOP, [scope.profile, String(generation), JSON.stringify(record), "retain", "8000"], 8_000); current(); }
      if (running) await guestRun(scope, purgeGuestBrowserProfileProgram, [scope.profile, JSON.stringify(record)], 8_000);
      else await purgeStoppedGuestProfile(scope, record, current);
      current();
    }
    await eraseVault(); current();
  };
  return {
    status() {
      const obscura = resolveObscuraBinary(options.obscuraCandidates) !== null;
      const active = [...owned.values()].filter(entry => { try { checkOwned(entry); return entry.ready; } catch { return false; } });
      const activeBackends = [...new Set(active.map(entry => entry.backend))];
      const qutebrowser = active.some(entry => entry.backend === "qutebrowser" && nativeSpecs.has(entry.id));
      const qutePrerequisites = process.platform === "linux" && process.arch === "x64" && ["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync) && approvedNativeController() !== null;
      return { obscura: { available: obscura, state: obscura ? activeBackends.includes("obscura") ? "ready" : "cold" : "missing", missing: obscura ? [] : ["Verified Obscura binaries are unavailable."] }, qutebrowser: { available: qutebrowser, state: qutebrowser ? "ready" : qutePrerequisites ? "cold" : "missing", missing: qutePrerequisites ? [] : ["The approved Linux x64 Docker browser controller is unavailable."] }, activeBackends };
    },
    available(backend, context) {
      if (backend === "obscura") return resolveObscuraBinary(options.obscuraCandidates) !== null;
      if (process.platform !== "linux" || process.arch !== "x64" || !approvedNativeController() || !options.guestAdmit || !options.guestCurrent || !["/usr/bin/docker", "/usr/local/bin/docker"].some(existsSync) || options.audienceOf?.(context.threadId) && options.audienceOf(context.threadId) !== "team") return false;
      if (options.botComputer(context.botId) === "vps") return options.vpsMode?.(context.botId) !== "shared" && (options.vpsAlias ? options.vpsAlias(context.botId) : vpsSshAlias(options.cfg)) !== null;
      const target = options.localTarget(context.botId, context.threadId);
      return target.key.startsWith("bot:") && Boolean(target.quteProfile);
    },
    async resolve(backend, context) {
      const plannedRoute = route(context);
      if (backend === "obscura") {
        if (!resolveObscuraBinary(options.obscuraCandidates)) throw new DualBrowserUnavailableError(backend, "Verified Obscura binaries are unavailable.", false);
      } else if (!approvedNativeController()) throw new DualBrowserUnavailableError(backend, "The approved browser controller is unavailable.", false);
      const guest = backend === "qutebrowser" ? await planGuest(context) : undefined;
      if (route(context) !== plannedRoute) throw new Error("Native browser target changed during resolution.");
      const id = randomUUID();
      return { command: backend === "obscura" ? "openbot-obscura-native" : "openbot-qutebrowser-native", args: [id], env: { AGENT_BROWSER_NAMESPACE: backend, AGENT_BROWSER_SESSION: context.session, AGENT_BROWSER_NATIVE_ROUTE: digest(plannedRoute), ...(guest ? { OPENBOT_NATIVE_GUEST: guest.id } : {}) } };
    },
    async prepare(backend, context, spec, current) {
      current();
      if (owned.has(context.session) || spec.args?.length !== 1 || !/^[a-f0-9-]{36}$/.test(spec.args[0]) || spec.command !== `openbot-${backend}-native` || spec.env.AGENT_BROWSER_NAMESPACE !== backend || spec.env.AGENT_BROWSER_SESSION !== context.session || spec.env.AGENT_BROWSER_NATIVE_ROUTE !== digest(route(context))) throw new Error("Native browser plan no longer matches its owner.");
      const entry: Owned = { context: { ...context }, route: route(context), backend, id: spec.args[0] }; owned.set(context.session, entry);
      const physical = () => checkOwned(entry), guard = () => { current(); physical(); };
      let releaseAdmission: (() => void) | undefined;
      try {
      if (backend === "obscura") {
        const binary = resolveObscuraBinary(options.obscuraCandidates); if (!binary) throw new DualBrowserUnavailableError(backend, "Verified Obscura binaries are unavailable.", false);
        const port = await (options.egressPort ?? (session => browserEgress.open(session)))(context.session); guard();
        entry.obscura = createObscuraSession({ scope: { ...context, namespace: "obscura", guestId: `host-${process.pid}`, connectionId: entry.id, assertCurrent: physical }, key32: key(context), aclTools: options.aclTools ?? { setfacl: "/usr/bin/setfacl", getfacl: "/usr/bin/getfacl" }, binary, env: obscuraProcessEnv(process.env), proxyUrl: `socks5://127.0.0.1:${port}` });
        if (entry.obscura.spec.command !== spec.command || entry.obscura.spec.args?.[0] !== entry.id) throw new Error("Native browser binding differs from its plan.");
        await entry.obscura.prepare(guard); guard(); entry.ready = true;
        guard(); return;
      }
      entry.guest = await planGuest(context); guard();
      if (entry.guest.id !== spec.env.OPENBOT_NATIVE_GUEST) throw new Error("The resolved browser guest was replaced before preparation.");
      const admission = await options.guestAdmit!(context, guard);
      if (typeof admission === "function") releaseAdmission = admission;
      else if (admission !== undefined) throw new Error("Invalid native desktop admission.");
      guard(); entry.admitted = true; guard();
      const gate = await (options.egressPort ?? (session => browserEgress.open(session)))(context.session); guard();
      entry.proxy = await openGuestProxy(entry.guest, gate, physical); guard();
      let record: { port?: number; generation?: string; refused?: boolean; uncertain?: boolean };
      entry.launched = true;
      try { record = JSON.parse(await guestRun(entry.guest, GUEST_LAUNCH, [entry.guest.profile, entry.id, String(entry.proxy.port), digest(context.botId), context.session])); }
      catch { throw new Error("Qutebrowser launch outcome is uncertain; recovery must retire this owned generation before retrying."); }
      if (record.refused === true) { entry.launched = false; throw new DualBrowserUnavailableError(backend, "Qutebrowser refused to start before spawning; close any existing profile owner and verify private profile permissions.", false); }
      const acknowledged = verifiedLaunchRecord(record, entry.id);
      entry.record = Object.freeze(acknowledged);
      entry.cdpPort = acknowledged.port;
      guard();
      let version: { webSocketDebuggerUrl?: string };
      try { version = JSON.parse(await guestRun(entry.guest, GUEST_DISCOVER, [String(record.port)], 9_000)); }
      catch { throw new DualBrowserUnavailableError(backend, "Qutebrowser did not expose its private CDP endpoint."); }
      guard(); const endpoint = new URL(version.webSocketDebuggerUrl ?? "");
      if (endpoint.protocol !== "ws:" || !["127.0.0.1", "localhost"].includes(endpoint.hostname) || Number(endpoint.port) !== entry.cdpPort || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(endpoint.pathname)) throw new Error("Invalid guest Qutebrowser endpoint.");
      entry.path = endpoint.pathname;
      await guestRun(entry.guest, GUEST_VERIFY, [JSON.stringify(entry.record)]); guard();
      const controller = approvedNativeController(); if (!controller) throw new DualBrowserUnavailableError(backend, "The approved browser controller disappeared.", false);
      const proxy = await cdpProxy(entry.guest, entry.cdpPort, entry.path, entry.record!, () => { physical(); entry.proxy!.check(); }); entry.server = proxy.server; entry.sockets = proxy.sockets; entry.closeCdp = proxy.closeOwned; entry.channelHealthy = proxy.healthy; guard();
      entry.controller = { command: controller, args: ["mcp"], env: { AGENT_BROWSER_SESSION: context.session, AGENT_BROWSER_NAMESPACE: backend, AGENT_BROWSER_CDP: proxy.url, AGENT_BROWSER_RESTORE_SAVE: "never", AGENT_BROWSER_NO_WEBMCP: "1" } };
      nativeSpecs.set(entry.id, { check: () => { physical(); entry.proxy!.check(); if (approvedNativeController() !== controller) throw new Error("The approved browser controller changed."); }, spec: entry.controller, run: (caller, run) => admitted(entry, caller, run) }); entry.ready = true;
      } finally { releaseAdmission?.(); }
    },
    async admit(context, current) {
      current(); const entry = owned.get(context.session);
      if (!entry || !sameContext(entry.context, context)) throw new Error("Native browser authentication context changed.");
      if (entry.backend === "qutebrowser") await admitted(entry, current, async guard => guard(), false);
      else { current(); checkOwned(entry); }
    },
    async export(context, current) {
      current(); const entry = entryFor(context); if (entry.backend !== "qutebrowser") return;
      if (!entry.guest || !entry.cdpPort || !entry.path) throw new Error("The Qutebrowser export endpoint is incomplete.");
      const guard = () => { current(); checkOwned(entry); entry.proxy?.check(); };
      await guestRun(entry.guest, GUEST_VERIFY, [JSON.stringify(entry.record)]); guard();
      const channel = privateStream(entry.guest, entry.cdpPort);
      const connection = await openQutebrowserExportTransport({ stream: channel.stream, endpoint: { backend: "qutebrowser", namespace: "qutebrowser", connectionId: entry.id, guestLoopbackPort: entry.cdpPort, devtoolsPath: entry.path, assertCurrent: guard }, closeOwned: channel.close });
      let failure: unknown;
      try {
        guard(); const { targetInfos } = await connection.client.send("Target.getTargets"); guard();
        if (!Array.isArray(targetInfos)) throw new Error("Qutebrowser target inventory is unavailable.");
        const anchor = targetInfos.find((target: Record<string, unknown>) => target.type === "page" && typeof target.targetId === "string" && typeof target.browserContextId === "string") as { targetId: string; browserContextId: string } | undefined;
        if (!anchor) throw new Error("Qutebrowser did not prove a named export context.");
        await exportFromQutebrowserCdp(connection.client, context.dataDir, context.botId, key(context), { ...context, targetId: anchor.targetId, browserContextId: anchor.browserContextId, assertCurrent: guard }); guard();
      } catch (error) { failure = error; }
      const closed = await connection.close();
      if (failure) throw failure;
      if (!closed) throw new Error("Qutebrowser export channel cleanup is uncertain.");
    },
    async hydrate(context, targetUrl, current) {
      current(); const entry = entryFor(context);
      if (!entry.obscura) return { hydratedCookies: 0 };
      const result = await entry.obscura.hydrate(targetUrl, () => { current(); checkOwned(entry); });
      current(); checkOwned(entry); entry.ready = result.requiresEscalation !== true; return result;
    },
    teardown: (context, current) => retire(context, current, false),
    purge: (context, current) => retire(context, current, true),
    purgeBot: (dataDir, botId, current) => purgeRetained(dataDir, botId, current),
  };
}
