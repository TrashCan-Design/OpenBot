#!/usr/bin/env node
import { constants, createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import net from 'node:net';

export const RESERVE = 1_000_000_000;
const BASE = '/workspaces/.openbot-verification';
const SDK_PLATFORM_METADATA = { path: 'platforms/android-37.0/package.xml', size: 18814, sha256: '9efedaa8306dc2b690b3ed328b417f19dde7537000701fc761241c6b6ed94c32', cache: path.join(BASE, 'codespace-recover/sdk-platform-package.xml') };
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = '/usr/local/share/nvm/versions/node/v24.22.2/bin/node';
const PNPM = '/home/codespace/.cache/node/corepack/v1/pnpm/10.33.0/bin/pnpm.cjs';
const JDK = '/home/codespace/.gradle/jdks/eclipse_adoptium-17-amd64-linux.2';
const JDK_ARCHIVE = '/home/codespace/.gradle/jdks/OpenJDK17U-jdk_x64_linux_hotspot_17-any-vendor-17.0.21_9.tar.gz';
const IMAGE = 'docker.io/trycua/xfce-cua@sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b';
const BUSYBOX = 'docker.io/library/busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec';
const SDK_LICENSE_PINS = [
  { size: 41, sha256: 'c43fa37686457c3f18caa3607945f4ec52a9d1beaaad8117e50dc4e863270c85' },
  { size: 41, sha256: 'f901577f579807c73d1bf6c52f4b4fd0a1827df847ca4b552e1b879c8b32c7e6' },
  { size: 82, sha256: '384e3997318728146d9ce7869271b222bad8c0e903c6e7a01bd3dfbad4586021' },
];
const PIN_FILES = {
  'restart-1950-native/asset-cache/manifest.json': '4373e969004a0499c2e5a3445ae36fd498956149d04979fe298214659656aef3',
  'restart-1950-native/native/fresh-expectation.json': '04dc70cb5cead01a856c744954b9ce7556cf964dbaa9fd72c69c52293ecc7e39',
  'recovery-20261204-native/qt-recovery/candidate-expected.json': 'f2145d0b9c70dcb6704db6fafa4601f2ba181b74fa312a7a6593d4b872d08d94',
  'recovery-20261204-native/qt-recovery/setuptools-actual.json': '85b4109d7dc69b7635d163e7a6f35f5493c41e070b68daad7b78cae842fff8de',
  'recovery-20261204-native/qt-recovery/wheel-actual.json': '2fcb8175b83d91b70119d653478d77b94835d25fbba2068a287178fe6347a8e8',
  'recovery-20261204-native/qt-recovery/packaging-actual.json': '89b58e4d754e414bdeb89a22d894a3c52474313f83a8e790669259ad7d922439',
  'recovery-20261204-native/qt-recovery/debian-selected-libs.json': 'd0b4c53447fd9831e934cd5b4ee0c4da29dacb9ef63ec3674990bb75d06b1dce',
  'recovery-20261204-native/qt-recovery/debian-security-tools.json': '4d9869391408512b7cfa423cc12648bddc7bf9ddfb72a097c155d850d01c72d5',
  'recovery-20261204-native/qt-recovery/debian-overlay-inventory.json': '853fbd2a25e38d288275f19515d752d31129766ac4859d927ed68912ca9db373',
  'recovery-20261204-native/tls/nss-u4-manifest.json': '077993c235d5b40377ee871d763b1e347a73b2751f1024b45a3f74b09e0e1456',
  'recovery-20261204-native/tls/provenance.json': '9543a1a1038da0710aa720a2cab6731b894358f1cafd16a2beb81eced5989a5d',
  'recovery-credits-resume-android-sdk/selected-packages.json': 'be297588d463818842ec71da3f3f9a593587699f015a832b998ac15a92dc74e5',
  'recovery-credits-resume-android-sdk/sdk-package-verification.json': '24c97b4dd06964ce248995078e6040c553d2ef64541299ff58422a48ae9ee942',
  'recovery-credits-resume-android-sdk/sdk-agp-buildtools-verification.json': '1b62d768af4ac693c03047667fde7f5be24070e7d8acf79633ed32eb67f1d93b',
  'recovery-credits-resume-android-sdk/sdk-checkpoint.json': 'b5b5cdc5d15352fa206e6dd4e5dacb1e644994d61c871d5a21c2f2550eb5fd67',
};
let activeLockFd = null;
let interruptedBy = null;
const activeStops = new Set();
const DEPENDENCIES = {
  host: [], deps: ['host'], jdk: [], gradle: ['jdk'], sdk: ['jdk'], android: ['gradle', 'sdk'],
  assets: [], podman: [], native: ['assets', 'podman'], docker: [],
};
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const json = async (name) => JSON.parse(await fs.readFile(name, 'utf8'));
const exists = async (name) => { try { await fs.lstat(name); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const fail = (message) => { throw new Error(message); };
export function contained(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\') || relative.includes('\0')) fail('Invalid relative path');
  const target = path.resolve(root, relative);
  if (!target.startsWith(path.resolve(root) + path.sep)) fail('Path escapes owned root');
  return target;
}
export async function privateDirectory(name, create = false) {
  if (!(await exists(name))) {
    if (!create) fail(`Private directory is missing: ${name}`);
    await fs.mkdir(name, { mode: 0o700 });
    await fs.chmod(name, 0o700);
    await run('/usr/bin/setfacl', ['--remove-default', '--', name]);
  }
  const st = await fs.lstat(name);
  if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o700 || await fs.realpath(name) !== name) fail(`Refused nonprivate or redirected directory: ${name}`);
  const acl = (await run('/usr/bin/getfacl', ['--omit-header', '--numeric', '--absolute-names', '--', name])).stdout.split('\n');
  if (!acl.includes('other::---') || (acl.some((line) => line.startsWith('mask::')) ? !acl.includes('mask::---') : !acl.includes('group::---'))) fail('Private directory access ACL exposes another identity');
}
export async function atomicJson(name, value) {
  await privateDirectory(path.dirname(name));
  const content = JSON.stringify(value, null, 2) + '\n';
  await diskBudget(path.dirname(name), Buffer.byteLength(content));
  const temporary = path.join(path.dirname(name), `.receipt-${randomUUID()}`);
  const fd = await fs.open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try { await fd.chmod(0o600); await fd.writeFile(content); await fd.sync(); }
  finally { await fd.close(); }
  await fs.rename(temporary, name);
  const directory = await fs.open(path.dirname(name), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}
export async function verifyFile(name, pin) {
  const fd = await fs.open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({ bigint: true });
    if (!before.isFile() || before.uid !== BigInt(process.getuid()) || (pin.size !== undefined && before.size !== BigInt(pin.size))) fail(`Artifact type, owner or size mismatch: ${name}`);
    const hash = createHash('sha256');
    for await (const block of fd.createReadStream({ autoClose: false })) hash.update(block);
    const after = await fd.stat({ bigint: true });
    if (hash.digest('hex') !== pin.sha256 || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some((k) => before[k] !== after[k])) fail(`Artifact digest or identity mismatch: ${name}`);
    return { size: Number(before.size), sha256: pin.sha256 };
  } finally { await fd.close(); }
}
export function checkDiskBudget(name, { free, freeInodes }, required = 0, reserve = RESERVE, requiredInodes = 0) {
  if (!Number.isSafeInteger(reserve) || reserve < RESERVE || !Number.isSafeInteger(required) || required < 0 || free - required < reserve) fail(`Disk reserve blocked ${name}: ${free} bytes available, ${required} required, ${reserve} reserved; no automatic cleanup`);
  if (!Number.isSafeInteger(requiredInodes) || requiredInodes < 0 || freeInodes - requiredInodes < 4096) fail(`Inode reserve blocked ${name}: ${freeInodes} free, ${requiredInodes} required,4096 reserved`);
  return { free, required, reserve, freeInodes, requiredInodes, inodeReserve: 4096 };
}
export async function diskBudget(name, required = 0, reserve = RESERVE, requiredInodes = 0) {
  const st = await fs.statfs(name);
  return checkDiskBudget(name, { free: st.bavail * st.bsize, freeInodes: st.ffree }, required, reserve, requiredInodes);
}
export async function processIdentity(pid, bootId) {
  try {
    const raw = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = raw.slice(raw.lastIndexOf(')') + 2).trim().split(/\s+/);
    const st = await fs.stat(`/proc/${pid}`);
    if (['Z', 'X'].includes(fields[0])) return null;
    return { bootId, uid: st.uid, pid: Number(pid), startTime: fields[19] };
  } catch (e) { if (['ENOENT', 'ESRCH'].includes(e.code)) return null; throw e; }
}
export const sameProcess = (a, b) => !!a && !!b && ['bootId', 'uid', 'pid', 'startTime'].every((k) => a[k] === b[k]);
export function childEnvironment(root, extra = {}) {
  const allowed = new Set(['JAVA_HOME', 'GRADLE_USER_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'LD_LIBRARY_PATH', 'ELECTRON_RUN_AS_NODE']);
  for (const key of Object.keys(extra)) if (!allowed.has(key)) fail(`Refused child environment field: ${key}`);
  return { PATH: `${path.dirname(NODE)}:/usr/local/bin:/usr/bin:/bin`, HOME: path.join(root, 'home'), XDG_RUNTIME_DIR: path.join(root, 'xdg'), TMPDIR: path.join(root, 'tmp'), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', COREPACK_ENABLE_NETWORK: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', ...extra };
}
export async function run(command, args, { root = '/nonexistent-openbot-recovery', timeout = 60000, env = {}, cwd = REPO, maxOutput = 1024 * 1024 } = {}) {
  if (interruptedBy) fail('Recovery interrupted by ' + interruptedBy);
  if (!path.isAbsolute(command)) fail('Child executable must be absolute');
  const boot = (await fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: childEnvironment(root, env), detached: true, stdio: activeLockFd === null ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', activeLockFd] });
    let stdout = '', stderr = '', bytes = 0, failure, identityPromise;
    const stop = async (reason) => {
      failure ??= reason;
      const identity = await identityPromise;
      const leaderStillOwned = child.exitCode === null && child.signalCode === null;
      if (leaderStillOwned) child.kill('SIGKILL');
      child.stdout.destroy(); child.stderr.destroy();
      const ended = child.exitCode !== null || child.signalCode !== null || await new Promise((settle) => {
        const bounded = setTimeout(() => settle(false), 2000);
        child.once('exit', () => { clearTimeout(bounded); settle(true); });
      });
      reject(Object.assign(new Error(reason + '; direct-child exit ' + (ended ? 'observed' : 'unproven') + '; descendant cleanup is unproven'), { result: { exit: child.exitCode, stdout, stderr, identity, failure: reason, cleanup: 'unproven' } }));
    };
    activeStops.add(stop);
    const timer = setTimeout(() => { void stop('Command timed out').catch(reject); }, timeout);
    for (const [stream, append] of [[child.stdout, (value) => { stdout += value; }], [child.stderr, (value) => { stderr += value; }]]) stream.on('data', (block) => { bytes += block.length; if (bytes > maxOutput) void stop('Command exceeded output limit').catch(reject); else append(block.toString()); });
    child.once('error', (error) => { clearTimeout(timer); activeStops.delete(stop); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer); activeStops.delete(stop);
      void identityPromise.then((identity) => { const result = { exit: code, signal, stdout, stderr, identity, failure: failure ?? null }; if (failure) return; if (code !== 0) reject(Object.assign(new Error( `Command failed (${code}): ${path.basename(command)}: ${stderr.slice(-2048)}`), { result })); else resolve(result); }).catch(reject);
    });
    identityPromise = processIdentity(child.pid, boot);
  });
}
export function officialUrl(value, hosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !hosts.includes(url.hostname)) fail('Refused artifact route outside approved official HTTPS origins');
  return url;
}
export async function download(url, target, pin, hosts, depth = 0) {
  officialUrl(url, hosts);
  if (depth > 5) fail('Too many official artifact redirects');
  await privateDirectory(path.dirname(target));
  if (await exists(target)) return await verifyFile(target, pin);
  const response = await new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'OpenBot-scoped-recovery', Accept: 'application/octet-stream' }, timeout: 60000 }, resolve);
    request.once('timeout', () => request.destroy(new Error('Artifact request timed out')));
    request.once('error', reject);
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) { response.resume(); if (!response.headers.location) fail('Missing artifact redirect'); return download(new URL(response.headers.location, url).href, target, pin, hosts, depth + 1); }
  if (response.statusCode !== 200) { response.destroy(); fail(`Official artifact route returned HTTP ${response.statusCode}`); }
  if (response.headers['content-length'] && Number(response.headers['content-length']) !== pin.size) { response.destroy(); fail('Official artifact Content-Length differs from exact pin'); }
  const temporary = path.join(path.dirname(target), `.download-${randomUUID()}`);
  const fd = await fs.open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  const timer = setTimeout(() => response.destroy(new Error('Artifact overall deadline exceeded')), 10 * 60000);
  try {
    await fd.chmod(0o600);
    let count = 0;
    for await (const block of response) { count += block.length; if (count > pin.size) fail('Artifact download exceeds exact size'); await diskBudget(path.dirname(target), block.length); await fd.writeFile(block); }
    await fd.sync(); await fd.close();
    await verifyFile(temporary, pin); await fs.link(temporary, target); await fs.unlink(temporary);
    return await verifyFile(target, pin);
  } finally { clearTimeout(timer); response.destroy(); await fd.close().catch(() => {}); await fs.unlink(temporary).catch((e) => { if (e.code !== 'ENOENT') throw e; }); }
}
export async function acquire(pin, target, cache) {
  if (await exists(target)) return await verifyFile(target, pin);
  await diskBudget(path.dirname(target), pin.size);
  if (cache && await exists(cache)) {
    await verifyFile(cache, pin);
    const temporary = path.join(path.dirname(target), `.copy-${randomUUID()}`);
    try { await fs.copyFile(cache, temporary, constants.COPYFILE_EXCL); await fs.chmod(temporary, 0o600); await verifyFile(temporary, pin); await fs.link(temporary, target); }
    finally { await fs.unlink(temporary).catch((e) => { if (e.code !== 'ENOENT') throw e; }); }
    return await verifyFile(target, pin);
  }
  if (!pin.url) fail(`Missing reviewed official route: ${path.basename(target)}`);
  return await download(pin.url, target, pin, pin.hosts);
}
export function closure(targets) {
  const result = [];
  function visit(target) { if (!(target in DEPENDENCIES)) fail(`Unknown target: ${target}`); for (const dep of DEPENDENCIES[target]) visit(dep); if (!result.includes(target)) result.push(target); }
  for (const target of targets) visit(target);
  return result;
}
export function shellExports(values) {
  const allowed = new Set(['PATH', 'JAVA_HOME', 'GRADLE_USER_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'OPENBOT_RECOVERY_RUNTIME']);
  return Object.entries(values).map(([key, value]) => { if (!allowed.has(key) || typeof value !== 'string' || /[\0\r\n]/.test(value)) fail('Invalid shell export'); return `export ${key}='${value.replaceAll("'", "'\\''")}'`; }).join('\n') + '\n';
}
export async function unixProbe(root) {
  const directory = await fs.mkdtemp(path.join(root, 'unix-')); await fs.chmod(directory, 0o700);
  const descriptor = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const socket = `/proc/self/fd/${descriptor.fd}/probe.sock`;
  const server = net.createServer((connection) => { connection.on('error', () => {}); connection.pipe(connection); });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
    await fs.chmod(socket, 0o600);
    const echo = await new Promise((resolve, reject) => {
      const connection = net.createConnection(socket);
      connection.setTimeout(2000, () => connection.destroy(new Error('AF_UNIX roundtrip timed out')));
      connection.on('error', reject); connection.on('connect', () => connection.write('OpenBot-private-probe'));
      connection.once('data', (bytes) => { resolve(bytes.toString()); connection.destroy(); });
    });
    if (echo !== 'OpenBot-private-probe') fail('AF_UNIX echo mismatch');
    return { bind: true, roundTrip: true };
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { await fs.unlink(socket).catch((e) => { if (e.code !== 'ENOENT') throw e; }); }
    finally { await descriptor.close(); await fs.rmdir(directory); }
  }
}
export async function readPinnedJson(name, expectedHash) {
  const fd = await fs.open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({ bigint: true });
    if (!before.isFile() || before.uid !== BigInt(process.getuid()) || before.size > 16n * 1024n * 1024n) fail('Unsafe pinned JSON identity/size');
    const bytes = await fd.readFile(); const after = await fd.stat({ bigint: true });
    if (sha256(bytes) !== expectedHash || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some((key) => before[key] !== after[key])) fail('Pinned JSON bytes/identity changed');
    return JSON.parse(bytes.toString('utf8'));
  } finally { await fd.close(); }
}
async function pinnedData(relative) {
  return await readPinnedJson(contained(BASE, relative), PIN_FILES[relative] ?? fail(`Unreviewed evidence file: ${relative}`));
}
async function catalog() {
  const cache = await pinnedData('restart-1950-native/asset-cache/manifest.json');
  const qt = 'recovery-20261204-native/qt-recovery/';
  const python = [...await pinnedData(qt + 'candidate-expected.json')];
  for (const name of ['setuptools', 'wheel', 'packaging']) python.push(await pinnedData(qt + name + '-actual.json'));
  const packages = [...await pinnedData(qt + 'debian-selected-libs.json'), ...await pinnedData(qt + 'debian-security-tools.json')];
  const assets = cache.entries.map((entry) => {
    contained('/safe', entry.path);
    const wheel = python.find((row) => row.filename === path.basename(entry.path));
    const deb = packages.find((row) => path.basename(row.Filename) === path.basename(entry.path));
    const url = wheel?.url ?? (deb ? (deb.origin ?? 'https://deb.debian.org/debian/') + deb.Filename : 'https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.8/obscura-x86_64-linux.tar.gz');
    const source = wheel ? { size: wheel.size, sha256: wheel.digests.sha256 } : deb ? { size: Number(deb.Size), sha256: deb.SHA256 } : { size: 72326697, sha256: 'f651a7f478affbc386d2b1a64b8583893b7d81760fb00de7b1ce75a7f8c244ec' };
    if (source.size !== entry.size || source.sha256 !== entry.sha256) fail('Reviewed artifact manifests disagree');
    const hosts = ['files.pythonhosted.org', 'deb.debian.org', 'security.debian.org', 'github.com', 'release-assets.githubusercontent.com']; officialUrl(url, hosts);
    return { ...entry, url, hosts, cache: contained(path.join(BASE, 'restart-1950-native/asset-cache'), entry.path) };
  });
  return { assets, overlay: await pinnedData(qt + 'debian-overlay-inventory.json'), nss: await pinnedData('recovery-20261204-native/tls/nss-u4-manifest.json'), tls: await pinnedData('recovery-20261204-native/tls/provenance.json') };
}
async function sdkCatalog() {
  const sdkBase = 'recovery-credits-resume-android-sdk/';
  const selected = await pinnedData(sdkBase + 'selected-packages.json');
  const verified = (await pinnedData(sdkBase + 'sdk-package-verification.json')).independent_official_archive_verification;
  const extra = await pinnedData(sdkBase + 'sdk-agp-buildtools-verification.json');
  const sdk = selected.map((row) => ({ ...row, ...verified.find((item) => item.package === row.package), sha256: row.actual_sha256 ?? verified.find((item) => item.package === row.package)?.actual_sha256, size: row.bytes }));
  sdk.push({ ...extra, sha256: extra.actual_sha256, size: extra.expected_size });
  for (const entry of sdk) { if (!/^[a-zA-Z0-9_.-]+$/.test(entry.archive) || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail('Incomplete reviewed SDK pin'); entry.url = 'https://dl.google.com/android/repository/' + entry.archive; entry.hosts = ['dl.google.com']; }
  return { sdk, sdkKeys: await pinnedData(sdkBase + 'sdk-checkpoint.json') };
}
const EXTRACT = String.raw`
import os,sys,stat,pathlib,tarfile,zipfile,shutil,hashlib,uuid
archive,output,strip=sys.argv[1:];root=pathlib.Path(output);strip=int(strip);count=0;total=0
if root.is_symlink() or root.resolve()!=root or root.stat().st_uid!=os.getuid():raise RuntimeError('Unsafe extraction root')
def destination(name):
 parts=pathlib.PurePosixPath(name).parts
 if name.startswith('/') or '\\' in name or '..' in parts:raise RuntimeError('Unsafe archive member')
 parts=parts[strip:]
 if not parts:return None
 dest=root.joinpath(*parts)
 if not str(dest.resolve()).startswith(str(root)+'/'):raise RuntimeError('Archive escapes extraction root')
 for parent in reversed(dest.parents):
  if parent==root or str(parent).startswith(str(root)+'/'):
   if parent.is_symlink():raise RuntimeError('Archive writes through symbolic link')
   parent.mkdir(exist_ok=True,mode=0o700);parent.chmod(0o700)
 return dest
def write(name,mode,source,size,link=None):
 global count,total
 count+=1;total+=size
 if count>250000 or total>16*1024**3:raise RuntimeError('Archive extraction bound exceeded')
 dest=destination(name)
 if dest is None:return
 if stat.S_ISDIR(mode):dest.mkdir(exist_ok=True,mode=0o700);dest.chmod(0o700)
 elif stat.S_ISLNK(mode):
  if not link or pathlib.Path(link).is_absolute() or not str((dest.parent/link).resolve()).startswith(str(root)+'/'):raise RuntimeError('Unsafe archive link')
  if dest.is_symlink():
   if os.readlink(dest)!=link:raise RuntimeError('Interrupted archive link differs')
  else:os.symlink(link,dest)
 elif stat.S_ISREG(mode):
  v=os.statvfs(root)
  if v.f_favail<4096:raise RuntimeError('Archive inode reserve blocked')
  if v.f_bavail*v.f_frsize-size<${RESERVE}:raise RuntimeError('Archive extraction disk reserve blocked')
  if dest.exists():
   if dest.is_symlink() or not dest.is_file() or dest.stat().st_size!=size or hashlib.file_digest(dest.open('rb'),'sha256').digest()!=hashlib.file_digest(source,'sha256').digest():raise RuntimeError('Interrupted archive member differs')
  else:
   temporary=dest.parent/('.extract-'+uuid.uuid4().hex)
   with temporary.open('xb') as out:os.fchmod(out.fileno(),0o700 if mode&0o111 else 0o600);shutil.copyfileobj(source,out);out.flush();os.fsync(out.fileno())
   if temporary.stat().st_size!=size:raise RuntimeError('Truncated archive member')
   os.link(temporary,dest);temporary.unlink()
  if dest.stat().st_size!=size:raise RuntimeError('Truncated archive member')
 else:raise RuntimeError('Unsupported archive member type')
if zipfile.is_zipfile(archive):
 with zipfile.ZipFile(archive) as z:
  for item in z.infolist():
   mode=item.external_attr>>16
   if item.is_dir():write(item.filename,stat.S_IFDIR,None,0)
   elif stat.S_ISLNK(mode):write(item.filename,mode,None,0,z.read(item).decode())
   else:
    with z.open(item) as source:write(item.filename,stat.S_IFREG|(mode&0o777),source,item.file_size)
else:
 with tarfile.open(archive) as tar:
  for item in tar:
   if item.isdir():write(item.name,stat.S_IFDIR,None,0)
   elif item.issym():write(item.name,stat.S_IFLNK,None,0,item.linkname)
   elif item.isfile():
    with tar.extractfile(item) as source:write(item.name,stat.S_IFREG|item.mode,source,item.size)
   else:raise RuntimeError('Unsupported tar member type')
print('verified archive extraction')
`;
export async function extractArchive(archive, destination, strip = 1, root = destination) {
  await privateDirectory(destination);
  return await run('/usr/bin/python3', ['-I', '-c', EXTRACT, archive, destination, String(strip)], { root, timeout: 300000 });
}
async function inventory(root, entries) {
  for (const entry of entries) {
    const target = contained(root, entry.path);
    if ('guestSymlink' in entry) {
      if (!entry.path.startsWith('venv/bin/') || !['/usr/local/bin/python3.13', 'python', 'python3', 'python3.13'].includes(entry.guestSymlink) || await fs.readlink(target) !== entry.guestSymlink) fail('Guest-only venv link differs');
    } else if ('symlink' in entry) {
      const st = await fs.lstat(target);
      if (!st.isSymbolicLink() || await fs.readlink(target) !== entry.symlink || !(await fs.realpath(target)).startsWith(root + path.sep)) fail('Overlay symbolic link differs from reviewed inventory');
    } else await verifyFile(target, { size: entry.size ?? entry.bytes, sha256: entry.sha256 });
  }
}
export async function stagedTree(ctx, name, build, verify) {
  const target = contained(ctx.runtime, name);
  if (await exists(target)) { await privateDirectory(target); await verify(target); return target; }
  const pointer = path.join(ctx.state, 'working-' + name + '.json');
  let stage;
  if (await exists(pointer)) {
    const previous = await json(pointer);
    if (previous.bootId === ctx.boot && previous.sourceSha256 === ctx.sourceHash && typeof previous.stage === 'string' && previous.stage.startsWith(ctx.runtime + '/.stage-' + name + '-')) {
      await privateDirectory(previous.stage); stage = previous.stage;
    }
  }
  stage ??= path.join(ctx.runtime, `.stage-${name}-${randomUUID()}`);
  await privateDirectory(stage, true);
  await atomicJson(pointer, { bootId: ctx.boot, sourceSha256: ctx.sourceHash, stage, target });
  await build(stage); await verify(stage);
  await fs.rename(stage, target);
  return target;
}
async function ensureRuntime(ctx) {
  await privateDirectory(ctx.runtime, true);
  for (const part of ['home', 'tmp', 'archives', 'gradle-home', 'podman-graph', 'xdg']) await privateDirectory(path.join(ctx.runtime, part), true);
}
async function assetPins(ctx) {
  const data = await ctx.data();
  const extra = [data.nss.package, data.tls.package].map((row) => ({ path: 'tls/' + path.basename(row.Filename), size: Number(row.Size), sha256: row.SHA256, url: 'https://security.debian.org/debian-security/' + row.Filename, hosts: ['security.debian.org'] }));
  return [...data.assets, ...extra];
}
async function verifyAssets(ctx, root) {
  for (const entry of await assetPins(ctx)) await verifyFile(contained(root, entry.path), entry);
  await inventory(path.join(root, 'system-libs'), (await ctx.data()).overlay);
  await inventory(path.join(root, 'nss-u4'), (await ctx.data()).nss.inventory);
  await verifyFile(path.join(root, 'certutil/usr/bin/certutil'), { size: 207680, sha256: '2bd9deab438d1a76b0406a648c762dfe3255c0423b7ed8eac6de95df1efb4faf' });
  for (const [name, size, digest] of [['obscura', 81284184, '5d12335cce2dcee0d70c890210108f71d1ff283fd6698f772d3a796bc448807c'], ['obscura-worker', 76254288, '89eb5d3e4edb2e8ac048972e31bd2cbeaf753341a1e3491f7ff7f173e0e38179']]) await verifyFile(path.join(root, 'executables', name), { size, sha256: digest });
}
async function restoreAssets(ctx) {
  if (await exists(path.join(ctx.runtime, 'assets'))) { await verifyAssets(ctx, path.join(ctx.runtime, 'assets')); return path.join(ctx.runtime, 'assets'); }
  await diskBudget(ctx.runtime, 1024 ** 3, RESERVE, 1024);
  return stagedTree(ctx, 'assets', async (stage) => {
    for (const part of ['native', 'qt', 'debs', 'tls', 'system-libs', 'nss-u4', 'certutil', 'executables']) await privateDirectory(path.join(stage, part), true);
    for (const pin of await assetPins(ctx)) await acquire(pin, contained(stage, pin.path), pin.cache);
    for (const pin of (await ctx.data()).assets.filter((row) => row.path.startsWith('debs/'))) await run('/usr/bin/dpkg-deb', ['-x', contained(stage, pin.path), path.join(stage, 'system-libs')], { root: ctx.runtime });
    for (const [kind, output] of [['libnss3_', 'nss-u4'], ['libnss3-tools_', 'certutil']]) {
      const pin = (await assetPins(ctx)).find((row) => row.path.startsWith('tls/' + kind));
      await run('/usr/bin/dpkg-deb', ['-x', contained(stage, pin.path), path.join(stage, output)], { root: ctx.runtime });
    }
    await extractArchive(path.join(stage, 'native/obscura-x86_64-linux.tar.gz'), path.join(stage, 'executables'), 0, ctx.runtime);
  }, (stage) => verifyAssets(ctx, stage));
}
async function verifyJdk(root, execute = true) {
  const release = await fs.readFile(path.join(root, 'release'), 'utf8');
  if (!release.includes('JAVA_RUNTIME_VERSION="17.0.21+9"') || !release.includes('IMPLEMENTOR="Eclipse Adoptium"')) fail('JDK differs from retained Temurin17.0.21+9');
  if (!execute) return root;
  const version = await run(path.join(root, 'bin/java'), ['-version']);
  if (!version.stderr.includes('17.0.21')) fail('Actual JDK version differs');
  return root;
}
async function resolveJdk(ctx) {
  if (await exists(path.join(JDK, 'release'))) return await verifyJdk(JDK, !['status', 'plan'].includes(ctx.mode));
  return await verifyJdk(path.join(ctx.runtime, 'jdk'), !['status', 'plan'].includes(ctx.mode));
}
async function restoreJdk(ctx) {
  if (await exists(path.join(JDK, 'release'))) return await verifyJdk(JDK);
  await diskBudget(ctx.runtime, 1024 ** 3);
  await verifyFile(JDK_ARCHIVE, { size: 193594705, sha256: '8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711' });
  return await stagedTree(ctx, 'jdk', (stage) => extractArchive(JDK_ARCHIVE, stage, 1, ctx.runtime), verifyJdk);
}
async function officialSmall(url, hosts) {
  officialUrl(url, hosts);
  return await new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 30000 }, (response) => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error('Official metadata route did not return200')); return; }
      let body = '';
      response.on('data', (chunk) => { body += chunk; if (body.length > 4096) response.destroy(new Error('Official metadata exceeds bound')); });
      response.once('error', reject); response.once('end', () => resolve(body));
    });
    request.once('timeout', () => request.destroy(new Error('Official metadata timed out'))); request.once('error', reject);
  });
}
async function officialArchiveSize(url, hosts, redirects = 0) {
  officialUrl(url, hosts);
  if (redirects > 5) fail('Official archive redirect limit exceeded');
  return await new Promise((resolve, reject) => {
    const request = https.request(url, { method: 'HEAD', timeout: 30000 }, (response) => {
      response.resume();
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        officialArchiveSize(new URL(response.headers.location, url).href, hosts, redirects + 1).then(resolve, reject); return;
      }
      const length = Number(response.headers['content-length']);
      if (response.statusCode !== 200 || !Number.isSafeInteger(length) || length < 1000000 || length > 1024 ** 3) reject(new Error('Missing bounded official Gradle archive size'));
      else resolve(length);
    });
    request.once('timeout', () => request.destroy(new Error('Gradle metadata timed out'))); request.once('error', reject); request.end();
  });
}
async function gradlePin(ctx) {
  const name = path.join(ctx.state, 'gradle-pin.json');
  if (await exists(name)) {
    const pin = await json(name);
    if (pin.url !== 'https://downloads.gradle.org/distributions/gradle-9.5.0-bin.zip' || !/^[a-f0-9]{64}$/.test(pin.sha256) || !Number.isSafeInteger(pin.size) || pin.size < 1000000 || pin.size > 1024 ** 3) fail('Invalid durable Gradle pin');
    return pin;
  }
  if (ctx.mode !== 'restore') fail('Official Gradle pin is absent; explicit restore is required before verification');
  const digest = (await officialSmall('https://downloads.gradle.org/distributions/gradle-9.5.0-bin.zip.sha256', ['downloads.gradle.org'])).trim();
  if (!/^[a-f0-9]{64}$/.test(digest)) fail('Invalid official Gradle SHA256');
  const hosts = ['downloads.gradle.org', 'github.com', 'release-assets.githubusercontent.com'];
  const size = await officialArchiveSize('https://downloads.gradle.org/distributions/gradle-9.5.0-bin.zip', hosts);
  const pin = { size, sha256: digest, url: 'https://downloads.gradle.org/distributions/gradle-9.5.0-bin.zip', hosts, provenance: 'Exact9.5.0 official checksum and archive HEAD obtained during explicit restore' };
  await atomicJson(name, pin); return pin;
}
async function verifyGradle(ctx, refreshSource = false) {
  const root = path.join(ctx.runtime, 'gradle');
  const receipt = await json(path.join(root, '.recovery.json'));
  if (receipt.bootId !== ctx.boot || !refreshSource && receipt.sourceSha256 !== ctx.sourceHash || receipt.pin.sha256 !== (await gradlePin(ctx)).sha256) fail('Gradle qualification receipt differs from current boot/source/pin');
  await verifyExactTree(root, receipt.inventory);
  const result = await run(path.join(root, 'bin/gradle'), ['--offline', '--no-daemon', '--version'], { root: ctx.runtime, env: { JAVA_HOME: await resolveJdk(ctx), GRADLE_USER_HOME: path.join(ctx.runtime, 'gradle-home') } });
  if (!result.stdout.includes('Gradle 9.5.0')) fail('Actual Gradle version differs');
  if (refreshSource && receipt.sourceSha256 !== ctx.sourceHash) await atomicJson(path.join(root, '.recovery.json'), { ...receipt, previousSourceSha256: receipt.sourceSha256, sourceSha256: ctx.sourceHash });
  return root;
}
async function restoreGradle(ctx) {
  if (await exists(path.join(ctx.runtime, 'gradle'))) return await verifyGradle(ctx, true);
  const pin = await gradlePin(ctx); const archive = path.join(ctx.runtime, 'archives/gradle-9.5.0-bin.zip');
  await diskBudget(ctx.runtime, pin.size + 512 * 1024 ** 2);
  await acquire(pin, archive);
  await stagedTree(ctx, 'gradle', async (stage) => {
    await extractArchive(archive, stage, 1, ctx.runtime);
    const launcher = path.join(stage, 'bin/gradle'); const stat = await fs.stat(launcher);
    await atomicJson(path.join(stage, '.recovery.json'), { pin, bootId: ctx.boot, sourceSha256: ctx.sourceHash, inventory: (await treeManifest(stage)).filter((row) => row.path !== '.recovery.json'), launcher: { size: stat.size, sha256: sha256(await fs.readFile(launcher)) } });
  }, async (stage) => { await fs.access(path.join(stage, 'bin/gradle'), constants.X_OK); });
  return await verifyGradle(ctx);
}
async function verifySdk(ctx, root) {
  for (const entry of (await ctx.data('sdk')).sdk) {
    const pin = await json(path.join(root, '.pin-' + entry.archive + '.json'));
    if (pin.sha256 !== entry.sha256 || pin.size !== entry.size) fail('SDK installed receipt differs from reviewed archive');
    await inventory(root, pin.inventory);
  }
  const check = (await ctx.data('sdk')).sdkKeys;
  for (const [relative, pin] of Object.entries(check.installed_key_artifacts)) await verifyFile(contained(root, relative), { size: pin.bytes, sha256: pin.sha256 });
  await verifyFile(contained(root, SDK_PLATFORM_METADATA.path), SDK_PLATFORM_METADATA);
  await verifyAcceptedSdkLicense(path.join(root, 'licenses/android-sdk-license'));
  const result = await run(path.join(root, 'platform-tools/adb'), ['version'], { root: ctx.runtime });
  if (!result.stdout.includes('37.0.3-16887417')) fail('Actual ADB version differs from reviewed SDK');
  return root;
}
export async function treeManifest(root, relative = '') {
  const result = [];
  for (const item of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = path.join(relative, item.name); const file = path.join(root, name);
    if (item.isDirectory()) result.push(...await treeManifest(root, name));
    else if (item.isSymbolicLink()) result.push({ path: name, symlink: await fs.readlink(file) });
    else if (item.isFile()) { const st = await fs.stat(file); result.push({ path: name, size: st.size, sha256: await new Promise((resolve, reject) => { const digest = createHash('sha256'); const input = createReadStream(file); input.on('data', (b) => digest.update(b)); input.once('error', reject); input.once('end', () => resolve(digest.digest('hex'))); }) }); }
    else fail('Unsupported extracted file type');
  }
  return result;
}
export async function verifyAcceptedSdkLicense(name) {
  for (const pin of SDK_LICENSE_PINS) {
    try { return await verifyFile(name, pin); } catch (error) { if (pin === SDK_LICENSE_PINS.at(-1)) throw error; }
  }
}
export async function restoreSdk(ctx) {
  if (await exists(path.join(ctx.runtime, 'sdk'))) return await verifySdk(ctx, path.join(ctx.runtime, 'sdk'));
  const source = ctx.licenseFile ?? path.join((await ctx.data('sdk')).sdkKeys.sdk, 'licenses/android-sdk-license');
  try { await verifyAcceptedSdkLicense(source); }
  catch { fail('Prior accepted SDK license bytes are absent or invalid; supply --license-file with the retained exact reviewed accepted license. No SDK archives were downloaded; recovery never accepts licenses or signs in'); }
  await verifyFile(SDK_PLATFORM_METADATA.cache, SDK_PLATFORM_METADATA);
  await diskBudget(ctx.runtime, 2 * 1024 ** 3, RESERVE, 15000);
  return await stagedTree(ctx, 'sdk', async (stage) => {
    for (const entry of (await ctx.data('sdk')).sdk) {
      const archive = path.join(ctx.runtime, 'archives', entry.archive); await acquire(entry, archive);
      const relative = entry.package === 'cmdline-tools;24.0' ? 'cmdline-tools/24.0' : entry.package.replace(';', '/');
      const pieces = relative.split('/'); let output = stage;
      for (const piece of pieces) { output = path.join(output, piece); await privateDirectory(output, true); }
      await extractArchive(archive, output, 1, ctx.runtime);
      const files = (await treeManifest(output)).map((row) => ({ ...row, path: relative + '/' + row.path }));
      await atomicJson(path.join(stage, '.pin-' + entry.archive + '.json'), { size: entry.size, sha256: entry.sha256, inventory: files });
    }
    await acquire(SDK_PLATFORM_METADATA, contained(stage, SDK_PLATFORM_METADATA.path), SDK_PLATFORM_METADATA.cache);
    await privateDirectory(path.join(stage, 'licenses'), true);
    if (!(await exists(path.join(stage, 'licenses/android-sdk-license')))) await fs.copyFile(source, path.join(stage, 'licenses/android-sdk-license'), constants.COPYFILE_EXCL); await fs.chmod(path.join(stage, 'licenses/android-sdk-license'), 0o600);
  }, (stage) => verifySdk(ctx, stage));
}
export async function verifyExactTree(root, entries) {
  await inventory(root, entries);
  const current = (await treeManifest(root)).filter((row) => row.path !== '.recovery.json');
  const paths = (rows) => rows.map((row) => row.path).sort();
  if (JSON.stringify(paths(current)) !== JSON.stringify(paths(entries))) fail('Restored tool tree contains missing or unreviewed files');
}
async function verifyNativeWork(ctx) {
  const root = path.join(ctx.runtime, 'native-work'); await privateDirectory(root);
  const receipt = await json(path.join(root, '.recovery.json'));
  if (receipt.bootId !== ctx.boot || receipt.sourceSha256 !== ctx.sourceHash || receipt.image !== IMAGE) fail('Native tool receipt is not current boot/source/image');
  await verifyExactTree(root, receipt.inventory);
  return { root, tools: receipt.versions, browserReadiness: 'unqualified: no display/CDP/Vault/egress/provider/image/package/platform proof' };
}
export function podmanRunroot(ctx) { return `/tmp/obpr-${process.getuid()}-${sha256(ctx.runtime).slice(0, 24)}`; }
function podmanArgs(ctx) { return ['--root', path.join(ctx.runtime, 'podman-graph'), '--runroot', podmanRunroot(ctx), '--storage-driver', 'vfs']; }
async function podmanInfo(ctx) {
  await privateDirectory(podmanRunroot(ctx), ctx.mode === 'restore');
  const result = await run('/usr/bin/podman', [...podmanArgs(ctx), 'info', '--format', 'json'], { root: ctx.runtime });
  const info = JSON.parse(result.stdout);
  if (info.host?.security?.rootless !== true || info.store?.graphDriverName !== 'vfs' || info.store?.graphRoot !== path.join(ctx.runtime, 'podman-graph') || info.store?.runRoot !== podmanRunroot(ctx)) fail('Podman did not establish the exact private rootless/vfs graph');
  return info;
}
const CONTAINER_PROBE = 'id; cat /proc/self/status; cat /proc/self/uid_map; ls /sys/class/net; cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/pids.max /sys/fs/cgroup/cpu.max; if touch /should-fail 2>/tmp/error; then echo ROOT_WRITE_UNEXPECTED; else cat /tmp/error >&2; echo ROOT_WRITE_REFUSED; fi; echo private-check > /tmp/check; test "$(cat /tmp/check)" = private-check && echo PRIVATE_TMP_OK';
export async function withOwnedCleanup(operation, cleanup) {
  let result, primary;
  try { result = await operation(); } catch (error) { primary = error; }
  try { await cleanup(); }
  catch (error) {
    const failure = new Error((primary ? primary.message + '; finalization failed: ' : 'Owned finalization failed: ') + error.message, { cause: primary ?? error });
    failure.result = { ...primary?.result, cleanup: 'unproven' }; throw failure;
  }
  if (primary) throw primary;
  return result;
}
async function containerProbe(ctx, image) {
  const cli = (args) => run('/usr/bin/podman', [...podmanArgs(ctx), ...args], { root: ctx.runtime, timeout: 120000 });
  const name = 'openbot-recovery-' + randomUUID();
  const create = await cli(['create', '--name', name, '--pull=never', '--network=none', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--user=65534:65534', '--memory=256m', '--pids-limit=64', '--cpus=.5', '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=32m', '--entrypoint=/bin/sh', image, '-c', CONTAINER_PROBE]);
  const id = create.stdout.trim(); if (!/^[a-f0-9]{64}$/.test(id)) fail('Podman returned an invalid owned container ID');
  let result;
  await withOwnedCleanup(async () => {
    const before = JSON.parse((await cli(['inspect', id])).stdout)[0];
    if (before.Name?.replace(/^\//, '') !== name || before.HostConfig?.Privileged || before.HostConfig?.PortBindings && Object.keys(before.HostConfig.PortBindings).length || before.HostConfig?.ReadonlyRootfs !== true) fail('Disposable container identity or isolation differs');
    const started = await cli(['start', '--attach', id]);
    const after = JSON.parse((await cli(['inspect', id])).stdout)[0];
    const text = started.stdout;
    const checks = { nonroot: text.includes('uid=65534'), capEffective: /CapEff:\s+0000000000000000/.test(text), capBounding: /CapBnd:\s+0000000000000000/.test(text), noNewPrivileges: /NoNewPrivs:\s+1/.test(text), seccomp: /Seccomp:\s+2/.test(text), network: !text.includes('eth0') && /\nlo\n/.test(text), readOnly: text.includes('ROOT_WRITE_REFUSED') && !text.includes('ROOT_WRITE_UNEXPECTED') && started.stderr.includes('Read-only file system'), privateTmp: text.includes('PRIVATE_TMP_OK'), memory: text.includes('268435456'), pids: /\n64\n/.test(text), cpu: text.includes('50000 100000'), exited: after.State?.Running === false && after.State?.ExitCode === 0 };
    if (Object.values(checks).some((value) => !value)) fail('Real disposable Podman qualification failed: ' + JSON.stringify(checks));
    result = { checks, image, id, scope: 'Real disposable Linux container execution; no browser/device/platform acceptance' };
  }, async () => {
    const identity = JSON.parse((await cli(['inspect', id])).stdout)[0];
    if (identity.Name?.replace(/^\//, '') !== name) fail('Owned container identity changed; cleanup refused');
    await cli(['rm', '--force', id]);
    const remaining = await cli(['ps', '--all', '--no-trunc', '--filter', 'id=' + id, '--format', '{{.ID}}']);
    if (remaining.stdout.trim()) fail('Owned container cleanup did not finish');
  });
  return { ...result, cleanup: true };
}
async function restorePodman(ctx) {
  await podmanInfo(ctx); await diskBudget(ctx.runtime, 512 * 1024 ** 2);
  const args = podmanArgs(ctx);
  try { await run('/usr/bin/podman', [...args, 'image', 'inspect', BUSYBOX], { root: ctx.runtime }); }
  catch { await run('/usr/bin/podman', [...args, 'pull', BUSYBOX], { root: ctx.runtime, timeout: 900000 }); }
  return await containerProbe(ctx, BUSYBOX);
}
async function runNativeTools(ctx, work, install) {
  await verifyAssets(ctx, path.join(ctx.runtime, 'assets')); await podmanInfo(ctx);
  if (install) await diskBudget(ctx.runtime, 32 * 1024 ** 3, RESERVE, 250000);
  const args = podmanArgs(ctx);
  try { await run('/usr/bin/podman', [...args, 'image', 'inspect', IMAGE], { root: ctx.runtime }); }
  catch { await run('/usr/bin/podman', [...args, 'pull', IMAGE], { root: ctx.runtime, timeout: 1800000 }); }
  await privateDirectory(work);
  const name = 'openbot-native-tools-' + randomUUID();
  const code = 'import glob,json,os,pathlib,subprocess,sys;s=dict(line.split(":",1) for line in pathlib.Path("/proc/self/status").read_text().splitlines() if ":" in line);assert os.getuid()==1000 and int(s["CapEff"],16)&~0xc0==0 and int(s["CapPrm"],16)&~0xc0==0 and int(s["CapBnd"],16)==0xc0 and s["NoNewPrivs"].strip()=="1" and s["Seccomp"].strip()=="2";print("Verified native guest isolation "+json.dumps({k:s[k].strip() for k in ["CapEff","CapPrm","CapBnd","NoNewPrivs","Seccomp"]}),flush=True);' + (install ? 'subprocess.run([sys.executable,"-m","venv","/work/venv"],check=True);p="/work/venv/bin/python";w=glob.glob("/artifacts/qt/*.whl");subprocess.run([p,"-m","pip","install","--no-index","--no-deps","--no-compile",*w],check=True);subprocess.run([p,"-m","pip","install","--no-index","--no-deps","--no-compile","--no-build-isolation","/artifacts/qt/qutebrowser-3.7.0.tar.gz"],check=True);' : 'p="/work/venv/bin/python";') + 'subprocess.run([p,"-m","qutebrowser","--qt-flag","no-sandbox","--qt-flag","disable-dev-shm-usage","--version"],check=True);subprocess.run(["/artifacts/executables/obscura","--version"],check=True)';
  const cli = (more) => run('/usr/bin/podman', [...args, ...more], { root: ctx.runtime, timeout: 600000 });
  const create = await cli(['create', '--name', name, '--pull=never', '--network=none', '--userns=keep-id', `--user=${process.getuid()}:${process.getgid()}`, '--cap-drop=ALL', '--cap-add=SETUID', '--cap-add=SETGID', '--security-opt=no-new-privileges', '--read-only', '--memory=2g', '--pids-limit=256', '--cpus=2', '--tmpfs=/tmp:rw,nosuid,nodev,size=256m', '--volume', `${path.join(ctx.runtime, 'assets')}:/artifacts:ro`, '--volume', `${work}:/work:rw`, '--env', 'HOME=/work', '--env', 'QT_QPA_PLATFORM=offscreen', '--env', 'LD_LIBRARY_PATH=/artifacts/nss-u4/usr/lib/x86_64-linux-gnu:/artifacts/system-libs/usr/lib/x86_64-linux-gnu', '--entrypoint=/usr/local/bin/python3.13', IMAGE, '-I', '-c', code]);
  const id = create.stdout.trim(); if (!/^[a-f0-9]{64}$/.test(id)) fail('Native tool container returned invalid ID');
  return await withOwnedCleanup(async () => {
    const before = JSON.parse((await cli(['inspect', id])).stdout)[0];
    if (before.Name?.replace(/^\//, '') !== name || before.HostConfig?.Privileged || before.HostConfig?.ReadonlyRootfs !== true || Object.keys(before.HostConfig?.PortBindings ?? {}).length || before.HostConfig?.CapAdd?.some((capability) => !['CAP_SETGID', 'CAP_SETUID'].includes(capability))) fail('Native tool container identity/isolation differs');
    const result = await cli(['start', '--attach', id]);
    if (!result.stdout.includes('qutebrowser v3.7.0') || !/0\.2\.8/.test(result.stdout)) fail('Native tools did not report reviewed versions');
    const after = JSON.parse((await cli(['inspect', id])).stdout)[0];
    if (after.State?.Running || after.State?.ExitCode !== 0) fail('Native tool qualification did not exit successfully');
    return { toolsExecuted: true, image: IMAGE, browserReadiness: 'unqualified: no browser startup, display, CDP, egress, Vault or production provider proof', output: result.stdout.slice(-16384) };
  }, async () => {
    const before = JSON.parse((await cli(['inspect', id])).stdout)[0];
    if (before.Name?.replace(/^\//, '') !== name) fail('Native container identity changed; cleanup refused');
    await cli(['rm', '--force', id]);
    const remaining = await cli(['ps', '--all', '--no-trunc', '--filter', 'id=' + id, '--format', '{{.ID}}']); if (remaining.stdout.trim()) fail('Native tool container cleanup incomplete');
  });
}
async function nativeTools(ctx) {
  const root = path.join(ctx.runtime, 'native-work');
  if (await exists(root)) { await verifyNativeWork(ctx); return await runNativeTools(ctx, root, false); }
  await stagedTree(ctx, 'native-work', async (stage) => {
    const versions = await runNativeTools(ctx, stage, true);
    const entries = (await treeManifest(stage)).filter((row) => row.path !== '.recovery.json').map((row) => row.symlink && row.path.startsWith('venv/bin/') ? { path: row.path, guestSymlink: row.symlink } : row);
    await atomicJson(path.join(stage, '.recovery.json'), { bootId: ctx.boot, sourceSha256: ctx.sourceHash, image: IMAGE, versions, inventory: entries });
  }, async (stage) => { const receipt = await json(path.join(stage, '.recovery.json')); await verifyExactTree(stage, receipt.inventory); });
  return await verifyNativeWork(ctx);
}
async function hostCheck(ctx) {
  const node = await run(NODE, ['--version']); if (node.stdout.trim() !== 'v24.22.2') fail('Pinned host Node24.22.2 missing; no reviewed replacement archive is available');
  const pkg = await json(path.join(REPO, 'package.json')); if (pkg.packageManager !== 'pnpm@10.33.0') fail('Repository pnpm pin changed; recovery requires review');
  const pnpm = await run(NODE, [PNPM, '--version'], { root: ctx.runtime }); if (pnpm.stdout.trim() !== '10.33.0') fail('Pinned pnpm10.33.0 missing; no reinstall of valid host tooling');
  return { node: '24.22.2', pnpm: '10.33.0', reused: true };
}
async function depsCheck(ctx, executeNative = false) {
  const source = await fs.readFile(path.join(REPO, 'pnpm-lock.yaml'));
  const installed = await fs.readFile(path.join(REPO, 'node_modules/.pnpm/lock.yaml'));
  if (sha256(source) !== sha256(installed)) fail('Project dependencies do not match frozen pnpm lockfile');
  const code = 'const fs=require("fs"),path=require("path"),esbuild=require("esbuild");' + (executeNative ? 'if(!esbuild.transformSync("const value=1",{minify:true}).code.includes("value=1"))throw Error("esbuild native transform failed");' : '') + 'for(const p of ["typescript","vitest"]){require.resolve(p)}const binary=require("electron"),pkg=require("electron/package.json");if(!fs.existsSync(binary)||fs.readFileSync(path.join(path.dirname(binary),"version"),"utf8").trim()!==pkg.version)throw Error("Electron distribution missing or mismatched");process.stdout.write(JSON.stringify({binary,version:pkg.version,esbuild:esbuild.version}))';
  const result = JSON.parse((await run(NODE, ['-e', code], { cwd: REPO })).stdout);
  if (executeNative) {
    const electron = await run(result.binary, ['-e', 'process.stdout.write(process.versions.electron)'], { root: ctx.runtime, env: { ELECTRON_RUN_AS_NODE: '1' } });
    if (electron.stdout.trim() !== result.version) fail('Actual Electron binary version differs from frozen distribution');
  }
  return { lockSha256: sha256(source), resolution: true, esbuildNativeTransform: executeNative ? 'verified' : 'unproven by observational status', electron: result.version, electronExecution: executeNative ? 'verified in Node mode, no app/profile' : 'unproven by observational status', applicationReadiness: 'separate isolated fixture required' };
}
async function restoreDeps(ctx) {
  try { return await depsCheck(ctx, true); } catch { /* Security invariant: only explicitly selected frozen dependencies can run the approved build scripts. */ }
  await diskBudget(REPO, 2 * 1024 ** 3);
  const workspace = await fs.readFile(path.join(REPO, 'pnpm-workspace.yaml'), 'utf8');
  if (!/onlyBuiltDependencies:\s*\n  - electron\s*\n  - esbuild/.test(workspace)) fail('Dependency lifecycle allowlist changed; review required');
  await run(NODE, [PNPM, 'install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', path.join(ctx.runtime, 'pnpm-store')], { root: ctx.runtime, timeout: 1800000, maxOutput: 4 * 1024 * 1024 });
  await run(NODE, [PNPM, 'rebuild', 'electron', 'esbuild'], { root: ctx.runtime, timeout: 1800000, maxOutput: 4 * 1024 * 1024 });
  return await depsCheck(ctx, true);
}
async function inspectTarget(ctx, target) {
  switch (target) {
    case 'host': return await hostCheck(ctx);
    case 'deps': return await depsCheck(ctx, ctx.mode === 'doctor');
    case 'jdk': return { path: await resolveJdk(ctx), provenance: 'Retained local Temurin17.0.21+9; archive SHA is observed retention evidence, not new upstream release qualification' };
    case 'gradle': return { path: await verifyGradle(ctx) };
    case 'sdk': return { path: await verifySdk(ctx, path.join(ctx.runtime, 'sdk')), sdkManager: '24.0 launcher restored; new AndroidCLI bootstrap remains unqualified and is never invoked', device: 'unqualified; emulator/KVM/physical-device execution is external' };
    case 'android': return { path: await verifyGradle(ctx), sdk: await verifySdk(ctx, path.join(ctx.runtime, 'sdk')), tests: 'Recovery never reruns or claims historical app/core tests' };
    case 'assets': await verifyAssets(ctx, path.join(ctx.runtime, 'assets')); return { verified: 31, productionActivation: false };
    case 'podman': await podmanInfo(ctx); return await containerProbe(ctx, BUSYBOX);
    case 'native': await verifyNativeWork(ctx); return await runNativeTools(ctx, path.join(ctx.runtime, 'native-work'), false);
    case 'docker': {
      const result = await run('/usr/bin/docker', ['--host', 'unix:///var/run/docker.sock', 'info', '--format', '{{json .ServerVersion}}']);
      return { externalDaemonResponded: JSON.parse(result.stdout), restore: 'unsupported: no verified private rootless dockerd facility; default daemon/graph are never changed', readiness: 'API response only; no default-graph fixture mutation' };
    }
    default: fail('Unknown recovery target');
  }
}
async function restoreTarget(ctx, target) {
  switch (target) {
    case 'host': return await hostCheck(ctx);
    case 'deps': return await restoreDeps(ctx);
    case 'jdk': return { path: await restoreJdk(ctx) };
    case 'gradle': return { path: await restoreGradle(ctx) };
    case 'sdk': return { path: await restoreSdk(ctx) };
    case 'android': return await inspectTarget(ctx, target);
    case 'assets': return { path: await restoreAssets(ctx) };
    case 'podman': return await restorePodman(ctx);
    case 'native': return await nativeTools(ctx);
    case 'docker': fail('Docker restore unsupported: no verified private rootless daemon facility. Do not start or change the default Docker service/graph');
    default: fail('Unknown recovery target');
  }
}
export async function guardSharedWorkspace(ctx, targets, previous) {
  const guardFile = path.join(ctx.state, 'workspace-uncertain.json');
  const uncertain = previous?.bootId === ctx.boot && previous.steps?.find((step) => step.target === 'deps' && (step.status === 'running' || step.cleanup === 'unproven'));
  if (uncertain) await atomicJson(guardFile, { bootId: ctx.boot, sourceSha256: previous.sourceSha256, identity: previous.identity, reason: 'A prior dependency mutation has no proven terminal descendant cleanup; private runtime rotation cannot isolate shared node_modules' });
  if (targets.includes('deps') && await exists(guardFile)) {
    const guard = await json(guardFile);
    if (guard.bootId === ctx.boot) fail('Dependency recovery is blocked: shared workspace mutation cleanup is unproven. Preserve its receipt and prove the owned installer descendants ended before removing this private guard; no automatic replay or PID signalling');
  }
}
export async function executeSteps(ctx, targets, perform = restoreTarget) {
  const report = { schema: 1, bootId: ctx.boot, sourceSha256: ctx.sourceHash, identity: await processIdentity(process.pid, ctx.boot), started: new Date().toISOString(), mode: 'restore', reserve: RESERVE, targets, steps: [] };
  await atomicJson(path.join(ctx.state, 'latest.json'), report);
  for (const target of targets) {
    const step = { target, status: 'running', started: new Date().toISOString() }; report.steps.push(step);
    await atomicJson(path.join(ctx.state, 'latest.json'), report);
    try { step.result = await perform(ctx, target); step.status = 'complete'; }
    catch (error) { step.status = 'blocked'; step.error = error.message; if (error.result?.cleanup) step.cleanup = error.result.cleanup; report.failed = target; }
    step.finished = new Date().toISOString(); await atomicJson(path.join(ctx.state, 'latest.json'), report);
    if (target === 'deps' && step.cleanup === 'unproven') await guardSharedWorkspace(ctx, [], report);
    if (report.failed) break;
  }
  report.finished = new Date().toISOString(); report.status = report.failed ? 'blocked' : 'complete';
  await atomicJson(path.join(ctx.state, 'latest.json'), report);
  await atomicJson(path.join(ctx.state, `run-${Date.now()}-${randomUUID()}.json`), report);
  return report;
}
const HELP = `OpenBot Codespace recovery (Linux x64 private verification tools)

  node scripts/codespace-recover.mjs [status|plan|doctor|restore|env] [options]

Default/status and plan are observational. No download, install, cleanup, login,
service start, app mutation or public port is implicit. doctor explicitly runs
bounded private AF_UNIX/container probes; its container probes require the
selected already-restored private Podman graph and pinned image.

  --target NAME[,NAME]   Repeatable explicit restore/probe scope
  --profile dev         host,deps
  --profile android     android (closure: jdk,gradle,sdk)
  --profile native      native (closure: assets,podman)
  --profile all         host,deps,android,native; explicit full tooling scope
  --dry-run             Alias for plan; never restores
  --license-file PATH   Existing previously accepted exact SDK license only
                        Required when the old SDK /tmp license bytes are gone;
                        validated before any SDK archive download
  --help                This help

Targets: host deps jdk gradle sdk android assets podman native docker
restore, doctor and env require an explicit target/profile. Targets include only
their dependencies. restore rechecks existing tools; interrupted private stages
resume from verified bytes. Planned writes retain a 1 GB (1,000,000,000 bytes)
free reserve in /workspaces and the private /tmp graph, in addition to each step's
download/extraction budget and inode reserve. Nothing is deleted to make space. Interrupted private partial files remain as
evidence; verified final members and stages resume without duplicate installs.
An uncertain prior mutation selects a fresh isolated generation, retaining the old
one and its evidence without replay. Unproven shared dependency-installer cleanup
blocks dependency writes even after private generation rotation. Direct child handles are supervised; detached descendants that close inherited
lock descriptors are not qualified and cleanup is reported unproven.

Durable state: /workspaces/.openbot-verification/codespace-recover
Boot-scoped tools: /tmp/openbot-recovery-UID-BOOTID
After a new terminal/login: inspect status, restore the required scope if needed,
then run env with the same scope and source its reviewed output in that shell.
For the complete supported scope:
  node scripts/codespace-recover.mjs restore --profile all
  node scripts/codespace-recover.mjs env --profile all
  eval "$(node scripts/codespace-recover.mjs env --profile all)"
Node cannot modify a parent shell. env emits fixed allowlisted tool paths only;
it never exports credentials, host HOME, account/login state or proxy settings.
No Codespace reboot or shell startup-file edits are required.

A real reboot invalidates /tmp tools/graphs; durable history is not readiness.
Podman is daemonless, scoped rootless/vfs. Docker is external-service inspection
only: no verified private rootless dockerd setup is available. Missing host
Node/pnpm or retained JDK archive pins fail closed. Gradle9.5 gets its exact hash
and size from the official distribution route during explicit restore. Deps use
the frozen lockfile and only the repository-approved electron/esbuild lifecycle
builds, then execute their native checks in private Node mode. AndroidCLI bootstrap/metrics, emulator/KVM/device, native
browser/CDP/Vault/provider/image/package and Windows/macOS gates remain separate.
Historical test passes are never replayed or asserted by this tool.
`;
export function parseArgs(argv) {
  const options = { mode: 'status', targets: [] }; let index = 0;
  if (argv[0] && !argv[0].startsWith('--')) options.mode = argv[index++];
  if (!['status', 'plan', 'doctor', 'restore', 'env'].includes(options.mode)) fail('Unknown command; use --help');
  const profiles = { dev: ['host', 'deps'], android: ['android'], native: ['native'], all: ['host', 'deps', 'android', 'native'] };
  while (index < argv.length) {
    const arg = argv[index++];
    if (arg === '--help') options.help = true;
    else if (arg === '--dry-run') options.mode = 'plan';
    else if (['--target', '--profile', '--license-file'].includes(arg)) {
      const value = argv[index++]; if (!value || value.startsWith('--')) fail(`Missing ${arg} value`);
      if (arg === '--target') options.targets.push(...value.split(','));
      else if (arg === '--profile') { if (!(value in profiles)) fail('Unknown profile'); options.targets.push(...profiles[value]); }
      else { if (!path.isAbsolute(value)) fail('License path must be absolute'); options.licenseFile = value; }
    } else fail(`Unknown option: ${arg}`);
  }
  if (!options.help && ['restore', 'doctor', 'env'].includes(options.mode) && !options.targets.length) fail('An explicit --target or --profile is required');
  options.targets = closure(options.targets.length ? options.targets : Object.keys(DEPENDENCIES));
  return options;
}
async function context(options) {
  if (process.platform !== 'linux' || process.arch !== 'x64') fail('Unsupported platform: retained pins require Linux x64/amd64; Windows/macOS/arm64 need their own verified runners');
  const boot = (await fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  if (!/^[a-f0-9-]{36}$/.test(boot)) fail('Invalid Linux boot identity');
  const data = new Map();
  return { ...options, boot, state: path.join(BASE, 'codespace-recover'), runtime: `/tmp/openbot-recovery-${process.getuid()}-${boot}`, sourceHash: sha256(await fs.readFile(fileURLToPath(import.meta.url))), data: (kind = 'assets') => { if (!data.has(kind)) data.set(kind, kind === 'sdk' ? sdkCatalog() : catalog()); return data.get(kind); } };
}
export async function withKernelLock(lock, action, root = '/nonexistent-openbot-recovery') {
  await privateDirectory(path.dirname(lock));
  const fd = await fs.open(lock, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    await fd.chmod(0o600); const st = await fd.stat();
    if (!st.isFile() || st.uid !== process.getuid()) fail('Unsafe recovery lock');
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/flock', ['--nonblock', '--conflict-exit-code', '73', '3'], { env: childEnvironment(root), stdio: ['ignore', 'ignore', 'pipe', fd.fd] });
      let detail = ''; child.stderr.on('data', (block) => { detail += block.toString().slice(0, 1024); });
      child.once('error', reject); child.once('close', (code) => { if (code === 0) resolve(); else reject(new Error(code === 73 ? 'Another recovery process owns the kernel lock' : 'Kernel lock failed: ' + detail)); });
    });
    if (activeLockFd !== null) fail('Nested recovery locks are unsupported');
    activeLockFd = fd.fd;
    const onSignal = (signal) => { interruptedBy ??= signal; for (const stop of activeStops) void stop('Recovery interrupted by ' + signal).catch(() => {}); };
    const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => [signal, () => onSignal(signal)]));
    for (const [signal, handler] of handlers) process.on(signal, handler);
    try { return await action(); }
    finally { for (const [signal, handler] of handlers) process.off(signal, handler); activeLockFd = null; interruptedBy = null; }
  } finally { await fd.close(); }
}
export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv); if (options.help) { process.stdout.write(HELP); return 0; }
  const ctx = await context(options);
  const volume = await exists(BASE) ? BASE : path.dirname(BASE);
  const generationFile = path.join(ctx.state, 'generation.json');
  if (await exists(generationFile)) {
    await privateDirectory(ctx.state); const generation = await json(generationFile);
    if (generation.bootId === ctx.boot && typeof generation.runtime === 'string' && generation.runtime.startsWith(ctx.runtime + '-')) { await privateDirectory(generation.runtime); ctx.runtime = generation.runtime; }
  }
  if (options.mode === 'restore') {
    await diskBudget(volume, 1024 * 1024); await diskBudget('/tmp', 1024 * 1024);
    if (volume !== BASE) await privateDirectory(BASE, true);
    await privateDirectory(ctx.state, true);
    const result = await withKernelLock(path.join(ctx.state, 'restore.lock'), async () => {
      const previousFile = path.join(ctx.state, 'latest.json');
      const previous = await exists(previousFile) ? await json(previousFile) : null;
      await guardSharedWorkspace(ctx, options.targets, previous);
      if (previous) {
        if (previous.bootId === ctx.boot && (previous.steps?.some((step) => step.cleanup === 'unproven') || (!previous.finished && !sameProcess(previous.identity, await processIdentity(previous.identity?.pid, ctx.boot))))) {
          const abandoned = ctx.runtime; ctx.runtime = `/tmp/openbot-recovery-${process.getuid()}-${ctx.boot}-${randomUUID()}`;
          await privateDirectory(ctx.runtime, true);
          await atomicJson(generationFile, { bootId: ctx.boot, runtime: ctx.runtime, abandoned, reason: 'Previous mutation outcome/descendant cleanup unproven; old generation preserved and never replayed' });
        }
      }
      await ensureRuntime(ctx);
      return await executeSteps(ctx, options.targets);
    }, ctx.runtime);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n'); return result.failed ? 1 : 0;
  }
  if (options.mode === 'env') {
    const values = { OPENBOT_RECOVERY_RUNTIME: ctx.runtime };
    await privateDirectory(ctx.runtime);
    let executablePath = `${path.dirname(NODE)}:/usr/local/bin:/usr/bin:/bin`;
    for (const target of options.targets) {
      if (target === 'host') await hostCheck(ctx);
      if (target === 'jdk') values.JAVA_HOME = await resolveJdk(ctx);
      if (target === 'gradle') { executablePath = (await verifyGradle(ctx)) + '/bin:' + executablePath; values.GRADLE_USER_HOME = path.join(ctx.runtime, 'gradle-home'); }
      if (target === 'sdk') { values.ANDROID_HOME = await verifySdk(ctx, path.join(ctx.runtime, 'sdk')); values.ANDROID_SDK_ROOT = values.ANDROID_HOME; executablePath = values.ANDROID_HOME + '/platform-tools:' + executablePath; }
      if (target === 'assets') await verifyAssets(ctx, path.join(ctx.runtime, 'assets'));
      if (target === 'native') await verifyNativeWork(ctx);
      if (target === 'podman') { await privateDirectory(path.join(ctx.runtime, 'podman-graph')); await privateDirectory(podmanRunroot(ctx)); }
      if (target === 'docker') fail('No private Docker endpoint exists to export');
    }
    values.PATH = executablePath; process.stdout.write(shellExports(values)); return 0;
  }
  const report = { mode: options.mode, bootId: ctx.boot, sourceSha256: ctx.sourceHash, runtime: ctx.runtime, state: ctx.state, reserve: RESERVE, targets: options.targets, components: {}, limitations: ['No credential/account recovery or authentication automation', 'No production provider/image/package/device/platform acceptance', 'Docker default daemon and graph are never mutated'] };
  const disk = async (name) => { const st = await fs.statfs(name); return { free: st.bavail * st.bsize, freeInodes: st.ffree, inodeReserve: 4096, reserve: RESERVE, sufficient: st.bavail * st.bsize >= RESERVE && st.ffree >= 4096 }; };
  report.disk = { durable: await disk(volume), runtime: await disk('/tmp') };
  if (await exists(path.join(ctx.state, 'latest.json'))) {
    await privateDirectory(ctx.state);
    try { const previous = await json(path.join(ctx.state, 'latest.json')); report.history = { bootId: previous.bootId, sourceSha256: previous.sourceSha256, status: previous.status ?? 'interrupted/unknown', sameBoot: previous.bootId === ctx.boot, processStillMatches: previous.bootId === ctx.boot && sameProcess(previous.identity, await processIdentity(previous.identity?.pid, ctx.boot)), evidence: 'Historical receipt only; current component probes take precedence' }; }
    catch { report.history = { status: 'unreadable/corrupt; never success' }; }
  }
  if (options.mode === 'doctor') { await privateDirectory(ctx.runtime); report.unix = await unixProbe(ctx.runtime); }
  for (const target of options.targets) {
    try {
      if (['status', 'plan'].includes(options.mode) && ['podman', 'native', 'gradle', 'sdk', 'android'].includes(target)) {
        const directory = path.join(ctx.runtime, target === 'podman' ? 'podman-graph' : target === 'native' ? 'native-work' : target === 'android' ? 'sdk' : target);
        report.components[target] = { bytesPresent: await exists(directory), readiness: 'Unproven by observational status; run explicit doctor for bounded checks', dependencies: DEPENDENCIES[target] };
      } else report.components[target] = { status: 'checked', result: await inspectTarget(ctx, target) };
    } catch (error) { report.components[target] = { status: 'unavailable', reason: error.message }; }
  }
  if (options.mode === 'plan') {
    let data;
    try { data = await ctx.data(); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      report.cacheUnavailable = 'Reviewed recovery catalog missing. Asset restore requires the retained manifests.';
    }
    const cache = [];
    for (const pin of data?.assets ?? []) {
      try { await verifyFile(pin.cache, pin); cache.push({ path: pin.path, status: 'verified-existing', size: pin.size }); }
      catch (error) { cache.push({ path: pin.path, status: error.code === 'ENOENT' ? 'missing-exact-official-restore' : 'invalid-refused', size: pin.size, sha256: pin.sha256, url: pin.url }); }
    }
    report.cache = cache; report.cacheSummary = !data ? null : { present: cache.filter((row) => row.status === 'verified-existing').length, missing: cache.filter((row) => row.status === 'missing-exact-official-restore').length, invalid: cache.filter((row) => row.status === 'invalid-refused').length };
    report.proposed = options.targets.map((target) => ({ target, dependencies: DEPENDENCIES[target], scope: target === 'docker' ? 'Unavailable private-daemon restore; inspect external API only' : target === 'deps' ? 'Frozen workspace dependencies; requires workspace reserve+2GiB; approved electron/esbuild builds only' : target === 'native' ? 'Pinned private rootless image+offline Qt/Obscura tool execution;32GiB runtime allowance' : 'Reuse valid tooling or restore only exact retained pins in private runtime' }));
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  return options.mode === 'doctor' && Object.values(report.components).some((row) => row.status === 'unavailable') ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((code) => { process.exitCode = code; }).catch((error) => { process.stderr.write('Recovery refused: ' + error.message + '\n'); process.exitCode = 1; });
