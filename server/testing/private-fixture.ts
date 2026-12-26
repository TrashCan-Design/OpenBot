import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function privateFixtureDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  privateFixturePath(directory, "Directory");
}

export function privateFixtureFile(file: string): void {
  privateFixturePath(file, "File");
}

function privateFixturePath(path: string, kind: "Directory" | "File"): void {
  if (process.platform !== "win32") {
    chmodSync(path, kind === "Directory" ? 0o700 : 0o600);
    return;
  }
  const powershell = join(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const inheritance = kind === "Directory" ? "ContainerInherit,ObjectInherit" : "None";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$path = $env:OPENBOT_TEST_PRIVATE_PATH",
    `$acl = [System.IO.${kind}]::GetAccessControl($path)`,
    "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl.SetAccessRuleProtection($true, $false)",
    "foreach ($rule in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) { $acl.RemoveAccessRuleSpecific($rule) }",
    "$acl.SetOwner($me)",
    `$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($me, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.InheritanceFlags]'${inheritance}', [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow))`,
    `[System.IO.${kind}]::SetAccessControl($path, $acl)`,
  ].join("; ");
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, OPENBOT_TEST_PRIVATE_PATH: path },
    windowsHide: true, timeout: 20_000, stdio: "pipe",
  });
}
