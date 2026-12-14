import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export function privateFixtureDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(directory, 0o700);
    return;
  }
  const powershell = join(process.env.SystemRoot || process.env.WINDIR || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$path = $env:OPENBOT_TEST_PRIVATE_DIRECTORY",
    "$acl = Get-Acl -LiteralPath $path",
    "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl.SetAccessRuleProtection($true, $false)",
    "@($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) | ForEach-Object { $acl.RemoveAccessRuleSpecific($_) }",
    "$acl.SetOwner($me)",
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($me, [System.Security.AccessControl.FileSystemRights]::FullControl, [System.Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit', [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow))",
    "Set-Acl -LiteralPath $path -AclObject $acl",
  ].join("; ");
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, OPENBOT_TEST_PRIVATE_DIRECTORY: directory },
    windowsHide: true, timeout: 5_000, stdio: "pipe",
  });
}
