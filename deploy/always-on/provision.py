import argparse
import fcntl
import http.client
import json
import os
import pwd
import re
import secrets
import socket
import stat
import sys
import tempfile
import time
from pathlib import Path

from host import PROXY, SERVICES, enroll_worker, inventory, probe, run, serve_state, unit
from release import Stop, check, flush_directory, latest, stage, tree_hash, validate_pin, withdraw
from resources import ROOT, apply_swap, plan_swap

RELEASES = Path("/opt/openbotdeploy")
JOURNAL = ROOT / "receipt.json"
HANDOFF = Path("/run/openbotdeploy")
PAIR = HANDOFF / "pairing.json"
OWNER = HANDOFF / "owner"
DROP = Path("/run/systemd/system/openbot.service.d/openbot-bootstrap.conf")
UNITS = Path("/etc/systemd/system")
BOOTSTRAP = f"[Service]\nEnvironment=OPENBOT_CLI_OWNER_STDIN=1\nStandardInput=file:{OWNER}\n"


def file_ok(path, owner=0, mode=0o600):
    s = path.lstat()
    check(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == owner and
          stat.S_IMODE(s.st_mode) == mode, "Unexpected file ownership or mode")


def directory(path, mode=0o700, owner=0, gid=0):
    if not path.exists():
        path.mkdir(mode=mode)
        path.chmod(mode)
        os.chown(path, owner, gid)
    s = path.lstat()
    check(stat.S_ISDIR(s.st_mode) and s.st_uid == owner and stat.S_IMODE(s.st_mode) == mode,
          "Unexpected installation directory or access mode")


def write_once(path, data, uid=0, gid=0, mode=0o644):
    if path.exists() or path.is_symlink():
        file_ok(path, uid, mode)
        check(path.read_bytes() == data.encode(), "Existing file differs, refusing replacement")
        return
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
        stream.write(data.encode())
        stream.flush()
        os.fchmod(stream.fileno(), mode)
        os.fchown(stream.fileno(), uid, gid)
        os.fsync(stream.fileno())


def save(receipt):
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as tmp:
        tmp.write(json.dumps(receipt, sort_keys=True).encode())
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, JOURNAL)
    flush_directory(ROOT)


def read_journal():
    file_ok(JOURNAL)
    return json.loads(JOURNAL.read_bytes())


def protected_secret(path, account, source):
    if path.exists() or path.is_symlink():
        file_ok(path, account.pw_uid)
        check(path.stat().st_size <= 129 and re.fullmatch(rb"[A-Za-z0-9_-]{32,128}\n?", path.read_bytes()),
              "Check existing private peer credential")
        return
    check(not source.isatty(), "Requires protected input from the setup channel")
    secret = source.read(130)
    check(re.fullmatch(rb"[A-Za-z0-9_-]{32,128}\n?", secret), "Invalid peer credential input")
    write_once(path, secret.decode().rstrip() + "\n", account.pw_uid, account.pw_gid, 0o600)


def version_key(pin):
    return tuple(map(int, pin["version"].split(".")))


def validate_receipt(receipt, target, pin, action):
    validate_pin(pin)
    if receipt is None:
        check(action in ("inspect", "stage"), "Stage the verified pair before activation")
        return {"schema": 1, "target": target, "releases": {}, "active": None}
    check(receipt["schema"] == 1 and receipt["target"] == target, "Machine, tailnet identity or role changed")
    for item in receipt["releases"].values():
        if item["pin"]["version"] == pin["version"]:
            check(item["pin"] == pin, "Reused release version has a different pin")
    if receipt.get("phase") == "preparing":
        preparing = receipt.get("preparing")
        if preparing is None and len(receipt["releases"]) == 1:
            preparing = next(iter(receipt["releases"]))
        check(preparing == pin["version"], "Resume preparation with its original release")
    if receipt["active"]:
        current = receipt["releases"][receipt["active"]]["pin"]
        check(version_key(pin) >= version_key(current), "Downgrade refused")
        check(receipt.get("phase") != "starting" or current == pin,
              "Resume startup with its original release")
        check(action in ("inspect", "stage", "unstage") or current == pin,
              "Upgrade is staged only, reconcile active jobs and migration safety before switching")
    return receipt


def account_for(role):
    try:
        return pwd.getpwnam("openbot-" + role)
    except KeyError:
        return None


def service_preflight(role, receipt):
    name = SERVICES[role]
    if role == "main":
        check(run("systemctl", "show", "-p", "LoadState", "--value", "openmausbot.service") == "not-found",
              "Existing openmausbot service needs review")
    fragment = run("systemctl", "show", "-p", "FragmentPath", "--value", name)
    check(not fragment or (receipt["active"] and fragment == str(UNITS / name)), "Service name already occupied")
    dropins = run("systemctl", "show", "-p", "DropInPaths", "--value", name)
    check(not dropins or (role == "main" and receipt.get("phase") == "starting" and dropins == str(DROP)),
          "Unexpected systemd drop-ins")
    if not receipt["active"]:
        ports = [8799, 8800] if role == "main" else [8798]
        for port in ports:
            check(not run("ss", "-Hlt", "sport", "=", f":{port}"), "Service port already in use")
        check(not (UNITS / name).is_symlink() and not (UNITS / name).exists(), "Service already configured")
    if receipt.get("phase") is None:
        paths = [Path("/var/lib/openbot-" + role)]
        if role == "main":
            for base in [Path("/root"), *Path("/home").glob("*")]:
                paths.extend([base / ".openbot", base / ".openmausbot"])
        check(not account_for(role) and not any(path.exists() or path.is_symlink() for path in paths),
              "Previous account or workspace detected, migration must be explicit")


def create_account(role):
    user = "openbot-" + role
    base = Path("/var/lib") / user
    if not account_for(role):
        run("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", str(base / "home"),
            "--shell", "/usr/sbin/nologin", user)
    account = account_for(role)
    check(account and account.pw_uid != 0 and account.pw_gid != 0 and account.pw_dir == str(base / "home") and
          account.pw_shell == "/usr/sbin/nologin", "Service account identity changed")
    directory(base, 0o755)
    for child in ("state", "home"):
        directory(base / child, 0o700, account.pw_uid, account.pw_gid)
    return account, base


def verify_peer(target):
    key = Path("/var/lib/openbot-main/peer")
    file_ok(key, account_for("main").pw_uid)
    check(key.stat().st_size <= 129, "Unexpected peer credential size")
    token = key.read_text().strip()
    check(re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token), "Unexpected peer credential")
    path = "/jobs/readiness-" + secrets.token_hex(16)
    for headers, expected in (({}, 403), ({"Authorization": "Bearer " + token}, 404)):
        conn = http.client.HTTPConnection(target["peer_ip"], 8798, timeout=3)
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                sock.settimeout(3)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, b"tailscale0\0")
                sock.bind((target["own_ip"], 0))
                sock.connect((target["peer_ip"], 8798))
                conn.sock = sock
                conn.request("GET", path, headers=headers)
                check(conn.getresponse().status == expected, "Private AGY authorization probe failed")
        finally:
            conn.close()


def readiness(target, pin):
    role = target["role"]
    name = SERVICES[role]
    pid = run("systemctl", "show", "--value", "-p", "MainPID", name)
    check(pid.isdigit() and int(pid) > 1, "Wait for the service to start")
    port = 8799 if role == "main" else 8798
    addr = "127.0.0.1" if role == "main" else target["own_ip"]
    sockets = run("ss", "-Hltpn", "sport", "=", f":{port}").splitlines()
    listener = f"{addr}%tailscale0:{port}" if role == "second" else f"{addr}:{port}"
    check(len(sockets) == 1 and listener in sockets[0].split() and f"pid={pid}," in sockets[0],
          "Wait for the expected private service listener")
    if role == "second":
        return
    verify_peer(target)
    info = request(http.client.HTTPConnection("127.0.0.1", port, timeout=3), "/.well-known/openmausbot/environment")
    check(info.get("version") == pin["version"] and
          re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", info.get("environmentId", "")),
          "Unexpected local Main descriptor")
    remote = request(http.client.HTTPSConnection(target["dns"], timeout=5), "/.well-known/openmausbot/environment")
    check(remote.get("environmentId") == info["environmentId"], "Private HTTPS points to a different environment")
    return info["environmentId"]


def request(conn, path, owner=None):
    try:
        if owner:
            conn.request("POST", path, '{"label":"Primary owner","ttlMs":600000}', {
                "Content-Type": "application/json", "x-openbot-cli": "1", "x-openbot-cli-owner": owner,
            })
        else:
            conn.request("GET", path)
        res = conn.getresponse()
        check(res.status == 200, "Private service request failed")
        return json.loads(res.read(65536))
    finally:
        conn.close()


def bootstrap():
    directory(HANDOFF)
    if not OWNER.exists():
        write_once(OWNER, secrets.token_urlsafe(32) + "\n", mode=0o600)
    file_ok(OWNER)
    check(not DROP.parent.is_symlink(), "Unexpected systemd bootstrap directory")
    DROP.parent.mkdir(mode=0o755, exist_ok=True)
    write_once(DROP, BOOTSTRAP)


def invocation():
    value = run("systemctl", "show", "--value", "-p", "InvocationID", SERVICES["main"])
    check(re.fullmatch("[a-f0-9]{32}", value) and value != "0" * 32, "Check the Main service invocation")
    return value


def clear_bootstrap():
    if DROP.exists() or DROP.is_symlink():
        check(not DROP.parent.is_symlink(), "Unexpected systemd bootstrap directory")
        file_ok(DROP, mode=0o644)
        check(DROP.read_text() == BOOTSTRAP, "Bootstrap settings changed")
        DROP.unlink()
    if OWNER.exists() or OWNER.is_symlink():
        file_ok(OWNER)
        OWNER.unlink()
    run("systemctl", "daemon-reload")


def handoff(receipt, environment):
    check("pairing_invocation" not in receipt and not PAIR.exists() and not PAIR.is_symlink(),
          "Initial pairing already attempted")
    file_ok(OWNER)
    owner = OWNER.read_text().strip()
    check(re.fullmatch("[A-Za-z0-9_-]{43}", owner), "Check the private bootstrap credential")
    receipt.update(environment=environment, pairing_invocation=invocation())
    save(receipt)
    try:
        value = request(http.client.HTTPConnection("127.0.0.1", 8799, timeout=5),
                        "/api/auth/pairing", owner)
        write_once(PAIR, json.dumps({"code": value["code"], "expiresAt": value["expiresAt"],
                                     "invocation": receipt["pairing_invocation"]}), mode=0o600)
        private_pairing(receipt)
    finally:
        clear_bootstrap()


def private_pairing(receipt, acknowledged=None):
    pending = receipt.get("pairing_invocation")
    if not PAIR.exists() and not PAIR.is_symlink():
        if pending and not receipt.get("pairing_acknowledged"):
            return {"expired": True}
        return None
    file_ok(PAIR)
    check(PAIR.stat().st_size <= 1024, "Unexpected pairing data")
    value = json.loads(PAIR.read_bytes())
    code, expires = value["code"], value["expiresAt"]
    check(value.get("invocation") == pending and re.fullmatch(r"[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}", code) and
          type(expires) is int, "Check the private pairing handoff")
    if acknowledged is not None:
        check(secrets.compare_digest(acknowledged, code), "Pairing code changed")
        receipt["pairing_acknowledged"] = True
        save(receipt)
    if receipt.get("pairing_acknowledged"):
        PAIR.unlink()
        return None
    if expires <= time.time() * 1000 or (pending and pending != invocation()):
        return {"expired": True}
    return {"code": code, "expiresAt": expires}


def enable_service(receipt, name):
    run("systemctl", "enable", name)
    receipt["phase"] = "ready"
    save(receipt)


def activate(info, receipt, pin, plan, verify_only):
    target, role, version = info["target"], info["target"]["role"], pin["version"]
    release = RELEASES / version
    selected = receipt["releases"].get(version)
    check(selected and not selected.get("withdrawn") and selected["pin"] == pin and not release.is_symlink() and
          tree_hash(release) == selected["tree"], "Stage an intact verified release first")
    name = SERVICES[role]
    definition = unit(target, info["bins"], release)
    resume_pairing = (not verify_only and role == "main" and receipt.get("phase") == "starting" and
                      "pairing_invocation" in receipt)
    if verify_only or receipt.get("phase") == "ready" or resume_pairing:
        check((receipt.get("phase") == "ready" or resume_pairing) and receipt["active"] == version,
              "Installation incomplete")
        file_ok(UNITS / name, mode=0o644)
        check((UNITS / name).read_text() == definition and info["serve"] != "create" and
              not any(plan.values()), "Review changed service configuration, Serve or swap")
        if resume_pairing:
            clear_bootstrap()
            check(PAIR.exists(), "Initial pairing outcome unknown, review access privately")
        else:
            check(run("systemctl", "is-enabled", name) == "enabled", "Service is not enabled")
        environment = readiness(target, pin)
        check(receipt.get("environment") == environment, "Main environment changed")
        if resume_pairing:
            private_pairing(receipt)
            enable_service(receipt, name)
        return environment
    receipt["phase"] = receipt.get("phase", "preparing")
    if receipt["phase"] == "preparing":
        receipt["preparing"] = version
    save(receipt)
    account, base = create_account(role)
    protected_secret(base / "peer", account, sys.stdin.buffer)
    if role == "second":
        for flag, expected in (("--version", "agy-server " + version), ("--protocol-version", "1")):
            check(run("runuser", "-u", account.pw_name, "--", str(release / "agy-server"), flag) == expected,
                  "AGY version or protocol mismatch")
    apply_swap(run, plan, write_once)
    receipt.pop("preparing", None)
    receipt.update(active=version, phase="starting")
    save(receipt)
    write_once(UNITS / name, definition)
    if role == "main":
        check(not PAIR.exists() and not PAIR.is_symlink(), "Unclaimed pairing data needs review")
        bootstrap()
        if info["serve"] == "create":
            check(serve_state(json.loads(run("tailscale", "serve", "status", "--json")), target["dns"]) == "create",
                  "Serve configuration changed")
            run("tailscale", "serve", "--bg", "--https=443", PROXY)
            receipt["created_serve"] = True
            save(receipt)
        check(serve_state(json.loads(run("tailscale", "serve", "status", "--json")), target["dns"]) == "reuse",
              "Private HTTPS configuration needs review")
    run("systemctl", "daemon-reload")
    run("systemctl", "start", name)
    for attempt in range(30):
        try:
            environment = readiness(target, pin)
            break
        except (Stop, OSError, http.client.HTTPException):
            if attempt == 29:
                raise Stop("Service readiness timed out, inspect privately before resuming")
            time.sleep(1)
    if role == "main":
        handoff(receipt, environment)
    enable_service(receipt, name)
    return environment


def unstage(info, receipt, pin, plan):
    check(receipt.get("phase") == "ready" and receipt["active"], "Complete the original installation first")
    current = receipt["releases"][receipt["active"]]["pin"]
    selected = receipt["releases"].get(pin["version"])
    check(selected and selected["pin"] == pin and version_key(pin) > version_key(current),
          "Only a staged newer release can be withdrawn")
    activate(info, receipt, current, plan, True)
    withdraw(pin, RELEASES, selected["tree"])
    selected["withdrawn"] = True
    save(receipt)
    return {"status": "unstaged", "pin": pin, "active": receipt["active"], "target": info["target"]}


def provision(options, pin, expected=None):
    info = inventory(options.role, options.peer_ip, options.primary_device_id)
    info["target"] = enroll_worker(info["target"], getattr(options, "primary_worker_key", None))
    if expected is not None:
        check(info["target"] == expected, "Host changed after inspection")
    plan = plan_swap(info["swap"], info["disk_free"])
    if ROOT.exists() or ROOT.is_symlink():
        meta = ROOT.lstat()
        check(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and stat.S_IMODE(meta.st_mode) == 0o700,
              "Installer receipt directory ownership changed")
    if RELEASES.exists() or RELEASES.is_symlink():
        meta = RELEASES.lstat()
        check(stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and stat.S_IMODE(meta.st_mode) == 0o755,
              "Installer release directory ownership changed")
    existing = read_journal() if JOURNAL.exists() or JOURNAL.is_symlink() else None
    if existing is None:
        check(not ROOT.exists() or not any(ROOT.iterdir()), "Unclaimed installer state needs review")
        check(not RELEASES.exists() or not any(RELEASES.iterdir()), "Unclaimed release directory needs review")
    receipt = validate_receipt(existing, info["target"], pin, options.action)
    service_preflight(options.role, receipt)
    if options.action == "inspect":
        return {"inventory": info, "swap_plan": plan, "active": receipt["active"]}
    if options.action == "unstage":
        return unstage(info, receipt, pin, plan)
    if options.action == "stage":
        directory(ROOT)
        directory(RELEASES, 0o755)
        if existing is None:
            save(receipt)
        fingerprint = stage(pin, options.role, RELEASES)
        receipt["releases"][pin["version"]] = {"pin": pin, "tree": fingerprint}
        save(receipt)
        return {"status": "staged", "pin": pin, "role": options.role, "target": info["target"]}
    environment = activate(info, receipt, pin, plan, options.action != "activate")
    result = {"status": "service-verified", "role": options.role, "pin": pin, "target": info["target"]}
    if options.role == "main":
        result["environmentId"] = environment
    return result


def desktop(request):
    action, role = request["action"], request["role"]
    check(role in SERVICES, "Select a server")
    if action == "probe":
        return probe(role)
    if action == "resolve":
        return latest()
    check(action in ("inspect", "stage", "activate", "verify", "pair", "acknowledge"), "Invalid operation")
    pin, target = request["pin"], request["target"]
    validate_pin(pin)
    options = argparse.Namespace(action=action, role=role, peer_ip=target["peer_ip"],
                                 primary_device_id=target.get("primary"), primary_worker_key=target.get("worker"))
    if action == "inspect":
        return provision(options, pin)
    check(role != "main" or options.primary_worker_key, "Windows worker key required")
    with installer_lock():
        receipt = provision(options, pin, target)
        if action in ("pair", "acknowledge"):
            check(role == "main" and receipt["environmentId"] == request["environmentId"],
                  "Unexpected pairing destination")
            receipt["pairing"] = private_pairing(read_journal(), request["code"] if action == "acknowledge" else None)
        return receipt


def installer_lock():
    check(os.geteuid() == 0, "Requires installer rights")
    lock = os.fdopen(os.open("/run/openbotdeploy.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+b")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        raise
    return lock


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("action", choices=["resolve", "inspect", "stage", "unstage", "activate", "verify"])
    parser.add_argument("--role", choices=["main", "second"])
    parser.add_argument("--peer-ip")
    parser.add_argument("--primary-device-id")
    parser.add_argument("--primary-worker-key")
    parser.add_argument("--version")
    parser.add_argument("--commit")
    parser.add_argument("--manifest")
    options = parser.parse_args()
    if options.action == "resolve":
        return latest()
    check(options.role and options.peer_ip, "Select a role and a distinct Tailscale peer")
    pin = {"version": options.version or "", "commit": options.commit or "", "manifest": options.manifest or ""}
    validate_pin(pin)
    if options.action == "inspect":
        return provision(options, pin)
    with installer_lock():
        return provision(options, pin)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Stop as problem:
        sys.exit(str(problem))
    except Exception:
        sys.exit("Provisioning stopped. Check the pinned release, host and private service diagnostics before retrying.")
