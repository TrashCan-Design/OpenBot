import hashlib
import json
import os
import pwd
import re
import stat
import subprocess
import sys
from pathlib import Path

PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"


def require(condition):
    if not condition:
        raise SystemExit("Private sign-in stopped. Check the machine, installation and account.")


def executable(name):
    for folder in PATH.split(":"):
        path = Path(folder) / name
        if path.exists() or path.is_symlink():
            require(path.is_file() and os.access(path, os.X_OK))
            for item in (path, *path.parents):
                meta = item.lstat()
                require(not item.is_symlink() and meta.st_uid == 0 and not meta.st_mode & 0o6022)
            return str(path)
    raise SystemExit("Install the trusted system executable before signing in.")


def service_account(role, host, commit):
    user = "openbot-" + role
    home = Path("/var/lib") / user / "home"
    receipt = Path("/var/lib/openbotdeploy/receipt.json")
    for item in (receipt, *receipt.parents, *home.parents):
        meta = item.lstat()
        require(not item.is_symlink() and meta.st_uid == 0 and not meta.st_mode & 0o022)
    require(receipt.is_file() and receipt.stat().st_size <= 1048576)
    state = json.loads(receipt.read_bytes())
    require(state["target"]["role"] == role and state["target"]["host"] == host and
            state["phase"] == "ready" and state["releases"][state["active"]]["pin"]["commit"] == commit)
    account = pwd.getpwnam(user)
    meta = home.lstat()
    require(account.pw_uid and account.pw_gid and account.pw_dir == str(home) and
            account.pw_shell == "/usr/sbin/nologin" and stat.S_ISDIR(meta.st_mode) and
            meta.st_uid == account.pw_uid and stat.S_IMODE(meta.st_mode) == 0o700)
    os.setgroups([])
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)
    os.umask(0o077)
    os.chdir(home)
    os.environ.clear()
    os.environ.update(PATH=PATH, HOME=str(home), USER=user, LOGNAME=user, TERM="xterm", LANG="C.UTF-8")


def provider_command(role, host, commit):
    name = "codex" if role == "main" else "agy"
    path = executable(name)
    require(executable("bwrap") == "/usr/bin/bwrap")
    service_account(role, host, commit)
    home = "/home/" + name
    command = ["/usr/bin/bwrap", "--unshare-user", "--unshare-pid", "--unshare-uts", "--unshare-ipc",
               "--die-with-parent", "--disable-userns", "--proc", "/proc", "--dev", "/dev",
               "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
               "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--tmpfs", "/tmp"]
    for item in ("/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl/certs", "/etc/localtime"):
        command.extend(["--ro-bind-try", item, item])
    return command + ["--bind", os.environ["HOME"], home, "--setenv", "HOME", home, "--chdir", home, "--", path]


def login_args(role, host, commit):
    require(role in ("main", "second"))
    if commit == "tailscale":
        path = executable("tailscale")
        state = json.loads(subprocess.check_output([path, "status", "--json"], timeout=20))
        require(state["BackendState"] == "NeedsLogin" and not (state.get("Self") or {}).get("ID"))
        return [path, "up"]
    require(re.fullmatch("[0-9a-f]{40}", commit))
    command = provider_command(role, host, commit)
    if role == "main":
        status = subprocess.run([*command, "login", "status"], capture_output=True, timeout=20)
        output = status.stdout + b"\n" + status.stderr
        if status.returncode == 0 and re.search(rb"^logged in\b", output, re.I | re.M):
            print("Codex already reports a signed-in account. Verify its identity privately.")
            return None
        require(status.returncode and re.search(rb"^not logged in\b", output, re.I | re.M))
        return [*command, "login", "--device-auth"]
    help_text = subprocess.check_output([*command, "acp", "--help"], timeout=20, stderr=subprocess.STDOUT)
    require(re.search(rb"(?:^|[\s,])--login(?:[\s,]|$)", help_text))
    return [*command, "acp", "--login"]


if __name__ == "__main__":
    role, host, commit = sys.argv[1:]
    require(os.geteuid() == 0 and sys.stdin.isatty() and sys.stdout.isatty() and
            hashlib.sha256(Path("/etc/machine-id").read_bytes()).hexdigest() == host)
    args = login_args(role, host, commit)
    if args:
        os.execv(args[0], args)
