import fs from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

const hash = value => createHash("sha256").update(value).digest("hex");
const ORIGINAL_LIMIT = 2 * 1024 * 1024;

async function inspectedDigest(name, identity) {
  const file = await fs.open(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await file.stat({ bigint: true });
    const named = await fs.lstat(name, { bigint: true });
    if (!opened.isFile() || opened.dev !== identity.dev || opened.ino !== identity.ino ||
        named.dev !== opened.dev || named.ino !== opened.ino || named.isSymbolicLink() ||
        opened.size > ORIGINAL_LIMIT) throw new Error("The displaced file needs review");
    const bytes = Buffer.alloc(Number(opened.size) + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (total !== Number(opened.size) || after.size !== opened.size ||
        after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs) {
      throw new Error("The displaced file changed while checking it");
    }
    return hash(bytes.subarray(0, total));
  } finally { await file.close(); }
}

const windowsScript = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OpenBotFileReplacement {
  [DllImport("kernel32.dll", EntryPoint="ReplaceFileW", ExactSpelling=true, CharSet=CharSet.Unicode, SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool Replace(string original, string staged, string backup, uint flags, IntPtr exclude, IntPtr reserved);
}
'@
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
try { $request = $reader.ReadToEnd() | ConvertFrom-Json }
finally { $reader.Dispose() }
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
  $source = [IO.File]::OpenRead($request.target)
  try { $actual = [BitConverter]::ToString($sha.ComputeHash($source)).Replace('-', '').ToLowerInvariant() }
  finally { $source.Dispose() }
  $candidate = [IO.File]::OpenRead($request.staged)
  try { $replacement = [BitConverter]::ToString($sha.ComputeHash($candidate)).Replace('-', '').ToLowerInvariant() }
  finally { $candidate.Dispose() }
} finally { $sha.Dispose() }
if ($actual -cne $request.expected) { exit 41 }
if ($replacement -cne $request.replacement) { exit 43 }
if (-not [OpenBotFileReplacement]::Replace($request.target, $request.staged, $request.backup, 0, [IntPtr]::Zero, [IntPtr]::Zero)) {
  if (-not [IO.File]::Exists($request.target) -and [IO.File]::Exists($request.backup)) {
    try { [IO.File]::Move($request.backup, $request.target) } catch {}
  }
  exit 42
}
[Console]::Out.Write('replaced')`;

export async function replaceWindowsFile(target, staged, backup, expected, replacement, signal, start = spawn) {
  signal.throwIfAborted();
  const root = process.env.SystemRoot || "C:\\Windows";
  const powershell = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Windows PowerShell 5.1 can write CLIXML progress to stderr even when ReplaceFileW succeeds.
  const child = start(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand",
    Buffer.from(windowsScript, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  let output = "", failed = false;
  const stop = () => child.kill();
  child.stdin.on("error", () => {});
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, 30_000);
  timer.unref();
  try {
    const completion = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => resolve(code));
      child.stdout.on("data", chunk => { output += chunk; if (output.length > 32) { failed = true; stop(); } });
    });
    child.stdin.end(JSON.stringify({ target, staged, backup, expected, replacement }));
    const code = await completion;
    signal.throwIfAborted();
    if (code === 41) throw new Error("The file changed before Windows replacement");
    if (code === 43) throw new Error("The staged file changed before Windows replacement");
    if (code !== 0 || failed || output !== "replaced") throw new Error("Windows file replacement outcome is uncertain; inspect both files before retrying");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

export async function replaceWholeFile({ target, data, original, expected, signal, verify, releaseOriginal,
  platform = process.platform, windowsReplace = replaceWindowsFile }) {
  if (platform !== "win32") throw new Error("Staged replacement is available only on Windows");
  signal.throwIfAborted();
  const directory = path.dirname(target);
  const staged = path.join(directory, `.openbot-${randomUUID()}.tmp`);
  const backup = `${staged}.bak`;
  let temp, tempStat;
  try {
    temp = await fs.open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (constants.O_NOFOLLOW ?? 0), 0o600);
    tempStat = await temp.stat({ bigint: true });
    if (!tempStat.isFile() || tempStat.nlink !== 1n || tempStat.dev !== original.dev) {
      throw new Error("The staged file is not an ordinary file beside the original");
    }
    for (let offset = 0; offset < data.length;) {
      signal.throwIfAborted();
      const { bytesWritten } = await temp.write(data, offset, data.length - offset, offset);
      if (!bytesWritten) throw new Error("The staged file write did not make progress");
      offset += bytesWritten;
    }
    await temp.sync();
    await temp.close();
    temp = null;
    await verify();
    signal.throwIfAborted();
    const check = await fs.open(staged, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await check.stat({ bigint: true });
      const named = await fs.lstat(staged, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== tempStat.dev || opened.ino !== tempStat.ino ||
          named.dev !== tempStat.dev || named.ino !== tempStat.ino || named.isSymbolicLink() ||
          hash(await check.readFile()) !== hash(data)) throw new Error("The staged file changed before replacement");
    } finally { await check.close(); }
    signal.throwIfAborted();
    await releaseOriginal();
    try { await windowsReplace(target, staged, backup, expected, hash(data), signal); }
    catch { throw new Error("Windows file replacement outcome is uncertain; inspect both files before retrying"); }
    const result = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await result.stat({ bigint: true });
      const named = await fs.lstat(target, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || opened.size !== BigInt(data.length) ||
          opened.dev !== tempStat.dev || opened.ino !== tempStat.ino ||
          named.dev !== opened.dev || named.ino !== opened.ino || named.isSymbolicLink() ||
          opened.dev !== original.dev) {
        throw new Error("File replacement outcome needs review");
      }
      const actual = Buffer.alloc(data.length + 1);
      let total = 0;
      while (total < actual.length) {
        const { bytesRead } = await result.read(actual, total, actual.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total !== data.length || hash(actual.subarray(0, total)) !== hash(data)) {
        throw new Error("File replacement outcome needs review");
      }
    } finally { await result.close(); }
    const displaced = await inspectedDigest(backup, original);
    if (displaced !== expected) {
      throw new Error("File changed during replacement; inspect the recovery backup before retrying");
    }
    await fs.unlink(backup);
    return { written: true, bytes: data.length, sha256: hash(data) };
  } finally {
    if (temp) await temp.close();
    if (tempStat) {
      const named = await fs.lstat(staged, { bigint: true }).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (named?.dev === tempStat.dev && named.ino === tempStat.ino) await fs.unlink(staged);
    }
  }
}
