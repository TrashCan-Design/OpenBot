import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  RESERVE, acquire, atomicJson, childEnvironment, checkDiskBudget, closure, contained, diskBudget,
  executeSteps, extractArchive, parseArgs, podmanRunroot, guardSharedWorkspace, restoreSdk, withOwnedCleanup, privateDirectory, processIdentity,
  readPinnedJson, run, sameProcess, officialUrl, download, treeManifest, verifyExactTree, sha256, shellExports, stagedTree, unixProbe,
  verifyAcceptedSdkLicense, verifyFile, withKernelLock,
} from './codespace-recover.mjs';

const moduleUrl = new URL('./codespace-recover.mjs', import.meta.url).href;
const script = fileURLToPath(new URL('./codespace-recover.mjs', import.meta.url));
const boot = (await fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
async function fixture(t) {
  const root = await fs.mkdtemp('/tmp/openbot-recovery-test-'); await fs.chmod(root, 0o700);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = path.join(root, 'state'), runtime = path.join(root, 'runtime');
  await privateDirectory(state, true); await privateDirectory(runtime, true);
  return { root, state, runtime, boot, sourceHash: 'fixture-source-hash' };
}
async function waitFor(check, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
  throw new Error('Fixture condition did not become true');
}
async function present(name) { try { await fs.access(name); return true; } catch { return false; } }
function childModule(source) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = ''; child.stdout.on('data', (block) => { stdout += block; }); child.stderr.on('data', (block) => { stderr += block; });
  const finished = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (exit, signal) => resolve({ exit, signal, stdout, stderr })); });
  return { child, finished };
}
const prelude = `import * as recovery from ${JSON.stringify(moduleUrl)}; import * as fs from 'node:fs/promises'; import {watch,existsSync} from 'node:fs'; import path from 'node:path'; async function barrier(name){if(existsSync(name))return;await new Promise((resolve,reject)=>{const watcher=watch(path.dirname(name),()=>{if(existsSync(name)){watcher.close();clearTimeout(bound);resolve()}});const bound=setTimeout(()=>{watcher.close();reject(Error('fixture barrier timeout'))},10000);if(existsSync(name)){watcher.close();clearTimeout(bound);resolve()}})}`;

test('CLI scopes are explicit and dependency closures are ordered/deduplicated', () => {
  assert.deepEqual(closure(['android', 'host', 'android']), ['jdk', 'gradle', 'sdk', 'android', 'host']);
  assert.deepEqual(parseArgs(['restore', '--profile', 'native']).targets, ['assets', 'podman', 'native']);
  assert.equal(parseArgs(['restore', '--target', 'host', '--dry-run']).mode, 'plan');
  assert.deepEqual(parseArgs(['restore', '--profile', 'all']).targets, ['host', 'deps', 'jdk', 'gradle', 'sdk', 'android', 'assets', 'podman', 'native']);
  for (const args of [['restore'], ['doctor'], ['env'], ['restore', '--locked', '--target', 'host'], ['plan', '--target', '../x'], ['status', '--profile', 'unknown'], ['restore', '--target']]) assert.throws(() => parseArgs(args));
});

test('real CLI help and observational host/dependency status never create runtime/state', async () => {
  const help = await run(process.execPath, [script, '--help']); assert.match(help.stdout, /no.*login/is);
  assert.match(help.stdout, /1 GB \(1,000,000,000 bytes\)/);
  const runtime = `/tmp/openbot-recovery-${process.getuid()}-${boot}`;
  const state = '/workspaces/.openbot-verification/codespace-recover';
  const before = [await present(runtime), await present(state)];
  const result = await run(process.execPath, [script, 'status', '--target', 'host,deps']);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'status'); assert.equal(report.bootId, boot); assert.equal(report.reserve, RESERVE);
  assert.deepEqual([await present(runtime), await present(state)], before);
  if (await present('/home/codespace/.cache/node/corepack/v1/pnpm/10.33.0/bin/pnpm.cjs')) {
    assert.equal(report.components.host.result.node, '24.22.2');
  } else {
    assert.equal(report.components.host.status, 'unavailable');
    assert.match(report.components.host.reason, /pnpm/);
  }
  if (await present(new URL('../node_modules/.pnpm/lock.yaml', import.meta.url))) {
    assert.equal(report.components.deps.result.resolution, true);
  } else {
    assert.equal(report.components.deps.status, 'unavailable');
    assert.match(report.components.deps.reason, /lock.yaml/);
  }
});

test('real reserve failure stops explicit restore before creating any durable state', async (t) => {
  const base = '/workspaces/.openbot-verification';
  const st = await fs.statfs(await present(base) ? base : path.dirname(base));
  if (st.bavail * st.bsize >= RESERVE + 1024 * 1024) { t.skip('Actual workspace now has adequate reserve; reserve arithmetic is tested separately'); return; }
  const state = '/workspaces/.openbot-verification/codespace-recover'; const existed = await present(state);
  await assert.rejects(run(process.execPath, [script, 'restore', '--target', 'host']), /Disk reserve blocked/);
  assert.equal(await present(state), existed);
});

test('private roots and files reject symlinks, wrong modes and escaped paths', async (t) => {
  const ctx = await fixture(t); const unsafe = path.join(ctx.root, 'unsafe');
  await fs.mkdir(unsafe); await fs.chmod(unsafe, 0o755); await assert.rejects(privateDirectory(unsafe), /nonprivate/);
  await fs.symlink(ctx.runtime, path.join(ctx.root, 'link')); await assert.rejects(privateDirectory(path.join(ctx.root, 'link')), /nonprivate|redirected/);
  for (const entry of ['../outside', '/absolute', 'a\\b', '\0', '.', '']) assert.throws(() => contained(ctx.root, entry));
  assert.equal(contained(ctx.root, 'a/b'), path.join(ctx.root, 'a/b'));
  const file = path.join(ctx.runtime, 'file'); await fs.writeFile(file, 'verified'); await fs.chmod(file, 0o600);
  const pin = { size: 8, sha256: sha256('verified') }; await verifyFile(file, pin);
  await fs.symlink(file, path.join(ctx.runtime, 'alias')); await assert.rejects(verifyFile(path.join(ctx.runtime, 'alias'), pin));
  await assert.rejects(verifyFile(file, { ...pin, size: 9 }), /size mismatch/);
  await assert.rejects(verifyFile(file, { ...pin, sha256: '0'.repeat(64) }), /digest/);
});

test('metadata is hashed and parsed from the same bounded nofollow descriptor', async (t) => {
  const ctx = await fixture(t); const name = path.join(ctx.runtime, 'metadata.json');
  const content = '{"url":"https://example.invalid/pinned"}'; await fs.writeFile(name, content); await fs.chmod(name, 0o666);
  assert.equal((await readPinnedJson(name, sha256(content))).url, 'https://example.invalid/pinned');
  await fs.writeFile(name, '{"url":"http://127.0.0.1/secret"}'); await assert.rejects(readPinnedJson(name, sha256(content)), /Pinned JSON/);
  await fs.unlink(name); await fs.symlink('/etc/passwd', name); await assert.rejects(readPinnedJson(name, sha256(content)));
});

test('decimal reserve admits its exact boundary and budgets each additional byte/inode', () => {
  assert.equal(RESERVE, 1_000_000_000);
  const disk = { free: RESERVE, freeInodes: 4096 };
  assert.equal(checkDiskBudget('fixture', disk).reserve, 1_000_000_000);
  assert.throws(() => checkDiskBudget('fixture', { ...disk, free: RESERVE - 1 }), /Disk reserve blocked/);
  assert.throws(() => checkDiskBudget('fixture', disk, 1), /Disk reserve blocked/);
  assert.throws(() => checkDiskBudget('fixture', disk, 0, RESERVE - 1), /Disk reserve blocked/);
  const required = 72_326_697;
  const extra = { free: RESERVE + required, freeInodes: 4096 + 1024 };
  assert.equal(checkDiskBudget('fixture', extra, required, RESERVE, 1024).required, required);
  assert.throws(() => checkDiskBudget('fixture', extra, required + 1, RESERVE, 1024), /Disk reserve blocked/);
  assert.throws(() => checkDiskBudget('fixture', extra, required, RESERVE, 1025), /Inode reserve blocked/);
});

test('real statfs reserve accounts for additional writes without lowering its floor', async (t) => {
  const ctx = await fixture(t); const st = await fs.statfs(ctx.runtime); const free = st.bavail * st.bsize;
  await diskBudget(ctx.runtime, Math.max(0, free - RESERVE - 1024 * 1024));
  await assert.rejects(diskBudget(ctx.runtime, free - RESERVE + 1024 * 1024), /Disk reserve blocked/);
  await assert.rejects(diskBudget(ctx.runtime, -1), /Disk reserve blocked/);
});

test('atomic receipts are private real JSON and replaced without torn values', async (t) => {
  const ctx = await fixture(t); const name = path.join(ctx.state, 'receipt.json');
  await atomicJson(name, { status: 'running', boot }); await atomicJson(name, { status: 'complete', numbers: [1, 2, 3] });
  assert.deepEqual(JSON.parse(await fs.readFile(name, 'utf8')), { status: 'complete', numbers: [1, 2, 3] });
  assert.equal((await fs.lstat(name)).mode & 0o777, 0o600);
  assert.deepEqual(await fs.readdir(ctx.state), ['receipt.json']);
});

test('asset recovery copies exact cached bytes once and refuses corruption/symlink replacement', async (t) => {
  const ctx = await fixture(t); const source = path.join(ctx.root, 'cached'); const target = path.join(ctx.runtime, 'asset');
  const bytes = Buffer.alloc(65537, 77); await fs.writeFile(source, bytes); const pin = { size: bytes.length, sha256: sha256(bytes) };
  await acquire(pin, target, source); const first = await fs.stat(target); await acquire(pin, target, source);
  assert.equal((await fs.stat(target)).ino, first.ino); assert.equal((await fs.stat(target)).mode & 0o777, 0o600);
  await fs.writeFile(target, 'bad'); await assert.rejects(acquire(pin, target, source), /mismatch/);
  await fs.unlink(target); await fs.symlink(source, target); await assert.rejects(acquire(pin, target, source));
  await fs.unlink(target); await fs.writeFile(source, bytes.subarray(1)); await assert.rejects(acquire(pin, target, source), /mismatch/);
  assert.equal(await present(target), false);
});

test('interrupted staged filesystem orchestration resumes only its verified current generation', async (t) => {
  const ctx = await fixture(t); let executions = 0; let staged;
  const perform = async (context) => stagedTree(context, 'tool', async (directory) => {
    executions++; staged ??= directory; assert.equal(directory, staged);
    const file = path.join(directory, 'payload');
    if (!(await present(file))) { await fs.writeFile(file, 'payload'); await fs.chmod(file, 0o600); }
    if (executions === 1) throw new Error('synthetic interruption after actual staged filesystem write');
  }, (directory) => verifyFile(path.join(directory, 'payload'), { size: 7, sha256: sha256('payload') }));
  const failed = await executeSteps(ctx, ['tool'], perform); assert.equal(failed.status, 'blocked');
  assert.equal(await present(path.join(ctx.runtime, 'tool')), false);
  const recovered = await executeSteps(ctx, ['tool'], perform); assert.equal(recovered.status, 'complete');
  await executeSteps(ctx, ['tool'], perform); assert.equal(executions, 2);
  assert.equal((await fs.stat(path.join(ctx.runtime, 'tool'))).mode & 0o777, 0o700);
  const receipts = (await fs.readdir(ctx.state)).filter((name) => name.startsWith('run-')); assert.equal(receipts.length, 3);
});

test('stale boot stage pointer and corrupted publication cannot become success', async (t) => {
  const ctx = await fixture(t); const old = path.join(ctx.runtime, '.stage-other-old'); await privateDirectory(old, true);
  await atomicJson(path.join(ctx.state, 'working-other.json'), { bootId: 'old-boot', sourceSha256: ctx.sourceHash, stage: old });
  let current;
  await stagedTree(ctx, 'other', async (directory) => { current = directory; await fs.writeFile(path.join(directory, 'data'), 'new'); }, async (directory) => { assert.equal(await fs.readFile(path.join(directory, 'data'), 'utf8'), 'new'); });
  assert.notEqual(current, old); assert.equal(await present(old), true);
  await fs.writeFile(path.join(ctx.runtime, 'other/data'), 'corrupt');
  await assert.rejects(stagedTree(ctx, 'other', () => assert.fail('Must not reinstall over invalid owned publication'), async (directory) => { assert.equal(await fs.readFile(path.join(directory, 'data'), 'utf8'), 'new'); }));
});

test('kernel lock excludes another real process and releases on normal exit', async (t) => {
  const ctx = await fixture(t); const lock = path.join(ctx.state, 'lock'); const ready = path.join(ctx.root, 'ready'); const release = path.join(ctx.root, 'release');
  const owner = childModule(prelude + `await recovery.withKernelLock(${JSON.stringify(lock)},async()=>{await fs.writeFile(${JSON.stringify(ready)},'ready');await barrier(${JSON.stringify(release)});});`);
  await waitFor(() => present(ready));
  await assert.rejects(withKernelLock(lock, async () => assert.fail('Concurrent lock acquired')), /Another recovery/);
  await fs.writeFile(release, 'release'); assert.equal((await owner.finished).exit, 0);
  let acquired = false; await withKernelLock(lock, async () => { acquired = true; }); assert.equal(acquired, true);
});

test('SIGKILL of orchestrator leaves kernel lock with the actual active child until it exits', async (t) => {
  const ctx = await fixture(t); const lock = path.join(ctx.state, 'lock'); const ready = path.join(ctx.root, 'child-ready'); const done = path.join(ctx.root, 'child-done'); const release = path.join(ctx.root, 'release');
  const childCode = `const fs=require('fs');const w=fs.watch(${JSON.stringify(ctx.root)},()=>{if(fs.existsSync(${JSON.stringify(release)})){w.close();fs.writeFileSync(${JSON.stringify(done)},'done')}});fs.writeFileSync(${JSON.stringify(ready)},String(process.pid));`;
  const owner = childModule(prelude + `await recovery.withKernelLock(${JSON.stringify(lock)},()=>recovery.run(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(childCode)}],{root:${JSON.stringify(ctx.root)}}));`);
  await waitFor(() => present(ready)); const pid = Number(await fs.readFile(ready, 'utf8')); const identity = await processIdentity(pid, boot);
  assert.ok(identity); owner.child.kill('SIGKILL'); await owner.finished;
  await assert.rejects(withKernelLock(lock, async () => assert.fail('Active mutation lost its inherited lock')), /Another recovery/);
  await fs.writeFile(release, 'release'); await waitFor(() => present(done)); await waitFor(async () => !(await processIdentity(pid, boot)));
  await withKernelLock(lock, async () => {});
});

test('SIGHUP cancels the owned running child before another restore can acquire its lock', async (t) => {
  const ctx = await fixture(t); const lock = path.join(ctx.state, 'lock'); const ready = path.join(ctx.root, 'ready');
  const childCode = `require('fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>{},10000)`;
  const owner = childModule(prelude + `try{await recovery.withKernelLock(${JSON.stringify(lock)},()=>recovery.run(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(childCode)}],{root:${JSON.stringify(ctx.root)}}));}catch(e){process.stderr.write(e.message);process.exitCode=1;}`);
  await waitFor(() => present(ready)); const pid = Number(await fs.readFile(ready, 'utf8'));
  owner.child.kill('SIGHUP'); const result = await owner.finished;
  assert.equal(result.exit, 1); assert.match(result.stderr, /interrupted by SIGHUP/);
  await waitFor(async () => !(await processIdentity(pid, boot))); await withKernelLock(lock, async () => {});
});

test('spawn failures/fast children and real timeout are bounded, with exact process authority', async (t) => {
  const ctx = await fixture(t);
  await assert.rejects(run('/nonexistent/openbot-tool', []), /ENOENT/);
  assert.equal((await run(process.execPath, ['-e', 'process.stdout.write("ok")'])).stdout, 'ok');
  const start = Date.now(); let identity;
  await assert.rejects(run(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeout: 100, root: ctx.root }), (error) => { identity = error.result.identity; return /timed out/.test(error.message); });
  assert.ok(Date.now() - start < 2000); await waitFor(async () => !(await processIdentity(identity.pid, boot)));
  const self = await processIdentity(process.pid, boot); assert.equal(sameProcess(self, { ...self, bootId: 'older' }), false); assert.equal(sameProcess(self, { ...self, startTime: 'wrong' }), false);
});

test('an exited command leader with inherited pipes cannot cause an unbounded wait', async (t) => {
  const ctx = await fixture(t);
  const code = 'const c=require("child_process").spawn(process.execPath,["-e","setTimeout(()=>{},10000)"],{stdio:["ignore",1,2]});process.stdout.write(String(c.pid));process.exit(0)';
  const start = Date.now(); let pid;
  try { await run(process.execPath, ['-e', code], { timeout: 200, root: ctx.root }); assert.fail('Expected bounded cleanup-unknown timeout'); }
  catch (error) { assert.match(error.message, /timed out/); assert.equal(error.result.cleanup, 'unproven'); pid = Number(error.result.stdout); }
  assert.ok(Date.now() - start < 2000); assert.ok(Number.isSafeInteger(pid) && pid > 1);
  const identity = await processIdentity(pid, boot);
  if (sameProcess(identity, await processIdentity(pid, boot))) process.kill(pid, 'SIGKILL');
  await waitFor(async () => !(await processIdentity(pid, boot)));
});

test('AF_UNIX probe performs a real private echo and removes only its own resources', async (t) => {
  const ctx = await fixture(t); await fs.writeFile(path.join(ctx.runtime, 'preserve'), 'preserve');
  assert.deepEqual(await unixProbe(ctx.runtime), { bind: true, roundTrip: true });
  assert.deepEqual(await fs.readdir(ctx.runtime), ['preserve']);
});

test('long private generations support real AF_UNIX and distinct Podman runroots below its 50-character limit', async (t) => {
  const ctx = await fixture(t); const long = path.join(ctx.runtime, 'generation-'.repeat(12)); await privateDirectory(long, true);
  assert.ok(long.length > 108);
  assert.deepEqual(await unixProbe(long), { bind: true, roundTrip: true });
  assert.deepEqual(await fs.readdir(long), []);
  const runroot = podmanRunroot({ runtime: long });
  assert.ok(runroot.length <= 50); assert.match(runroot, /^\/tmp\/obpr-\d+-[a-f0-9]{24}$/);
  assert.equal(podmanRunroot({ runtime: long }), runroot);
  assert.notEqual(podmanRunroot({ runtime: long + '-other' }), runroot);
});

test('child environment excludes credentials/proxies/flags and refuses arbitrary propagation', async (t) => {
  const ctx = await fixture(t); const previous = process.env.OPENBOT_TEST_SECRET; process.env.OPENBOT_TEST_SECRET = 'must-not-cross';
  try {
    const env = childEnvironment(ctx.root, { JAVA_HOME: '/retained/jdk' });
    assert.equal(env.OPENBOT_TEST_SECRET, undefined); assert.equal(env.HTTPS_PROXY, undefined); assert.equal(env.NODE_OPTIONS, undefined); assert.equal(env.JAVA_HOME, '/retained/jdk');
    assert.throws(() => childEnvironment(ctx.root, { OPENAI_API_KEY: 'secret' }), /Refused/);
    const result = await run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { root: ctx.root });
    assert.equal(JSON.parse(result.stdout).OPENBOT_TEST_SECRET, undefined); assert.equal(JSON.parse(result.stdout).HOME, path.join(ctx.root, 'home'));
  } finally { if (previous === undefined) delete process.env.OPENBOT_TEST_SECRET; else process.env.OPENBOT_TEST_SECRET = previous; }
});

test('generated shell exports survive quotes/spaces and cannot execute substitutions', async (t) => {
  const ctx = await fixture(t); const sentinel = path.join(ctx.root, 'should-not-exist');
  const value = `${ctx.root}/space ' $(touch ${sentinel}) \`touch ${sentinel}\``;
  const envFile = path.join(ctx.root, 'env.sh'); await fs.writeFile(envFile, shellExports({ JAVA_HOME: value }));
  const result = await run('/bin/bash', ['--noprofile', '--norc', '-c', 'source "$1"; exec "$2" -e \'process.stdout.write(process.env.JAVA_HOME)\'', 'fixture', envFile, process.execPath], { root: ctx.root });
  assert.equal(result.stdout, value); assert.equal(await present(sentinel), false);
  assert.throws(() => shellExports({ OPENAI_API_KEY: 'secret' })); assert.throws(() => shellExports({ PATH: 'bad\nvalue' }));
});

test('real zip extraction is private, idempotent and blocks traversal/escaping symlinks', async (t) => {
  const ctx = await fixture(t); const archive = path.join(ctx.root, 'good.zip'); const output = path.join(ctx.runtime, 'extracted'); await privateDirectory(output, true);
  await run('/usr/bin/python3', ['-I', '-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w");i=zipfile.ZipInfo("root/bin/tool");i.external_attr=(0o100755)<<16;z.writestr(i,b"pinned executable");z.close()', archive]);
  await extractArchive(archive, output); const stat = await fs.stat(path.join(output, 'bin/tool'));
  await extractArchive(archive, output); assert.equal((await fs.stat(path.join(output, 'bin/tool'))).ino, stat.ino); assert.equal(stat.mode & 0o777, 0o700);
  for (const [name, member, mode, content] of [['traversal.zip', '../escape', 0o100644, 'bad'], ['link.zip', 'root/link', 0o120777, '/etc/passwd']]) {
    const bad = path.join(ctx.root, name); await run('/usr/bin/python3', ['-I', '-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1],"w");i=zipfile.ZipInfo(sys.argv[2]);i.external_attr=int(sys.argv[3])<<16;z.writestr(i,sys.argv[4]);z.close()', bad, member, String(mode), content]);
    await assert.rejects(extractArchive(bad, output), /Unsafe archive/);
  }
  assert.equal(await present(path.join(ctx.runtime, 'escape')), false);
});

test('late step failures are durably explicit and never become a complete chain', async (t) => {
  const ctx = await fixture(t); const executed = [];
  const report = await executeSteps(ctx, ['first', 'second', 'unreached'], async (_context, target) => { executed.push(target); if (target === 'second') throw new Error('actual controlled fixture failure'); return { actual: true }; });
  assert.deepEqual(executed, ['first', 'second']); assert.equal(report.status, 'blocked'); assert.equal(report.failed, 'second');
  const saved = JSON.parse(await fs.readFile(path.join(ctx.state, 'latest.json'), 'utf8'));
  assert.equal(saved.steps[1].error, 'actual controlled fixture failure'); assert.equal(saved.steps[1].status, 'blocked'); assert.equal(saved.sourceSha256, ctx.sourceHash);
});

test('test evidence identifies exact script bytes without claiming native/container/device proof', async () => {
  const hash = sha256(await fs.readFile(script));
  assert.match(hash, /^[a-f0-9]{64}$/);
  process.stdout.write(`Recovery test source SHA256 ${hash}; filesystem/process/AF_UNIX orchestration evidence only; no downloads, bulk restores, native/browser/container/device acceptance.\n`);
});


test('official artifact routes refuse credentials, HTTP, foreign origins, ports and redirected foreign hosts before network I/O', async (t) => {
  const ctx = await fixture(t);
  for (const url of ['http://files.pythonhosted.org/a', 'https://user:password@files.pythonhosted.org/a', 'https://files.pythonhosted.org:8443/a', 'https://files.pythonhosted.org.attacker.invalid/a', 'https://127.0.0.1/a']) assert.throws(() => officialUrl(url, ['files.pythonhosted.org']), /Refused/);
  assert.equal(officialUrl('https://files.pythonhosted.org/a', ['files.pythonhosted.org']).hostname, 'files.pythonhosted.org');
  await assert.rejects(download('https://attacker.invalid/redirect', path.join(ctx.runtime, 'never-created'), { size: 1, sha256: sha256('a') }, ['files.pythonhosted.org']), /Refused/);
  assert.equal(await present(path.join(ctx.runtime, 'never-created')), false);
});

test('actual CLI plan accounts for the retained catalog or reports missing evidence without restoring', async () => {
  const result = await run(process.execPath, [script, 'plan', '--target', 'host'], { timeout: 60000 });
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'plan'); assert.deepEqual(report.targets, ['host']);
  if (await present('/workspaces/.openbot-verification/restart-1950-native/asset-cache/manifest.json')) {
    assert.equal(report.cache.length, 29);
    assert.equal(report.cacheSummary.invalid, 0);
    assert.equal(report.cacheSummary.present + report.cacheSummary.missing, 29);
  } else {
    assert.match(report.cacheUnavailable, /catalog missing/);
    assert.deepEqual(report.cache, []);
    assert.equal(report.cacheSummary, null);
  }
  assert.equal(report.disk.durable.sufficient, report.disk.durable.free >= RESERVE && report.disk.durable.freeInodes >= 4096); assert.equal(report.reserve, 1_000_000_000);
  assert.equal(report.disk.runtime.reserve, 1_000_000_000);
});

test('full tree qualification rejects replaced JARs and unreviewed extra files', async (t) => {
  const ctx = await fixture(t); const root = path.join(ctx.runtime, 'tool'); await privateDirectory(root, true);
  await fs.mkdir(path.join(root, 'lib')); await fs.writeFile(path.join(root, 'lib/tool.jar'), 'pinned jar');
  const entries = await treeManifest(root); await verifyExactTree(root, entries);
  await fs.writeFile(path.join(root, '.recovery.json'), '{}'); await verifyExactTree(root, entries);
  await fs.writeFile(path.join(root, 'lib/extra.jar'), 'unreviewed'); await assert.rejects(verifyExactTree(root, entries), /unreviewed/);
  await fs.unlink(path.join(root, 'lib/extra.jar')); await fs.writeFile(path.join(root, 'lib/tool.jar'), 'replaced jar'); await assert.rejects(verifyExactTree(root, entries), /mismatch/);
});

test('inode floor is enforced from real statfs without inventing an asset pin', async (t) => {
  const ctx = await fixture(t); const st = await fs.statfs(ctx.runtime);
  await assert.rejects(diskBudget(ctx.runtime, 0, RESERVE, st.ffree - 4096 + 1), /Inode reserve blocked/);
  const budget = await diskBudget(ctx.runtime); assert.equal(budget.inodeReserve, 4096); assert.ok(budget.freeInodes > budget.inodeReserve);
});


test('unproven shared dependency mutation remains blocked after unrelated private recovery', async (t) => {
  const ctx = await fixture(t);
  const prior = { bootId: ctx.boot, sourceSha256: ctx.sourceHash, identity: await processIdentity(process.pid, boot), steps: [{ target: 'deps', status: 'running' }] };
  await assert.rejects(guardSharedWorkspace(ctx, ['deps'], prior), /shared workspace mutation cleanup is unproven/);
  await guardSharedWorkspace(ctx, ['assets'], prior);
  await executeSteps(ctx, ['assets'], async () => ({ controlledPrivateFixture: true }));
  const unrelated = JSON.parse(await fs.readFile(path.join(ctx.state, 'latest.json'), 'utf8'));
  await assert.rejects(guardSharedWorkspace(ctx, ['deps'], unrelated), /blocked/);
  assert.equal((JSON.parse(await fs.readFile(path.join(ctx.state, 'workspace-uncertain.json'), 'utf8'))).bootId, boot);
  await guardSharedWorkspace({ ...ctx, boot: 'new-boot-with-no-old-processes' }, ['deps'], unrelated);
});


test('missing accepted SDK license blocks before downloads, extraction or archive staging', async (t) => {
  const ctx = await fixture(t); ctx.data = async () => ({ sdkKeys: { sdk: path.join(ctx.root, 'missing-old-sdk') } });
  await assert.rejects(restoreSdk(ctx), /No SDK archives were downloaded/);
  assert.deepEqual(await fs.readdir(ctx.runtime), []);
});

test('explicit accepted SDK license bytes require an exact reviewed digest', async (t) => {
  const ctx = await fixture(t); const name = path.join(ctx.runtime, 'android-sdk-license');
  await fs.writeFile(name, '\nefa68a6b3c661d18699d5c026771d5911cdc2f83', { mode: 0o600 });
  assert.equal((await verifyAcceptedSdkLicense(name)).sha256, 'f901577f579807c73d1bf6c52f4b4fd0a1827df847ca4b552e1b879c8b32c7e6');
  await fs.writeFile(name, 'efa68a6b3c661d18699d5c026771d5911cdc2f83\n');
  await assert.rejects(verifyAcceptedSdkLicense(name), /mismatch/);
  await fs.writeFile(name, '\nefa68a6b3c661d18699d5c026771d5911cdc2f83\n24333f8a63b6825ea9c5514f83c2829b004d1fee');
  assert.equal((await verifyAcceptedSdkLicense(name)).size, 82);
});

test('owned cleanup preserves the original failure and marks failed finalization unproven', async () => {
  const primary = Object.assign(new Error('controlled dispatched operation failure'), { result: { cleanup: 'unproven', identity: 'fixture-only' } });
  await assert.rejects(withOwnedCleanup(async () => { throw primary; }, async () => { throw new Error('controlled cleanup refusal'); }), (error) => error.message.includes(primary.message) && error.message.includes('controlled cleanup refusal') && error.result.cleanup === 'unproven' && error.cause === primary);
  let cleaned = false;
  await assert.rejects(withOwnedCleanup(async () => { throw primary; }, async () => { cleaned = true; }), (error) => error === primary);
  assert.equal(cleaned, true);
});
