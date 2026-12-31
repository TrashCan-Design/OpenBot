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

from host import (PROXY, SERVICES, enroll_worker, host_status, identity, inventory, probe, run,
                  serve_state, trustworthy, unit)
from prerequisites import APT, APT_ARGS, BINARIES, install, install_binary, plan_binary, plan_package, version_of
from release import Stop, check, flush_directory, latest, stage, tree_hash, validate_pin, withdraw
from resources import ROOT, apply_swap, plan_swap, swap_inventory

IDLE_SOURCE = None
MAINTENANCE = "[Service]\nRestart=no\n"
SWITCH = ("check-switch", "upgrade", "rollback", "abort-switch")
RELEASES = Path("/opt/openbotdeploy")
JOURNAL = ROOT / "receipt.json"
HANDOFF = Path("/run/openbotdeploy")
PAIR = HANDOFF / "pairing.json"
OWNER = HANDOFF / "owner"
DROP = Path("/run/systemd/system/openbot.service.d/openbot-bootstrap.conf")
UNITS = Path("/etc/systemd/system")
BOOTSTRAP = f"[Service]\nEnvironment=OPENBOT_CLI_OWNER_STDIN=1\nStandardInput=file:{OWNER}\n"
ZRAM_PACKAGE = "systemd-zram-generator"
ZRAM_ATTEMPT = Path("/var/lib/openbotdeploy-zram-attempt.json")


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


def install_zram_generator(info, command=run, current_swap=swap_inventory):
    state = info["swap"]
    check(not state["zram_generator"] and not state["zram_bytes"] and not state["zram_conflict"],
          "No eligible missing zram generator")
    plan_swap(dict(state, zram_generator=True), info["disk_free"])
    check(trustworthy(Path("/usr/bin/apt-get")), "Use the trusted Ubuntu package manager")
    version = version_of(command(APT, "--simulate", *APT_ARGS, ZRAM_PACKAGE), ZRAM_PACKAGE)
    install(ZRAM_PACKAGE, version, command)
    check(current_swap(command)["zram_generator"], "Package installation needs private review")


def validate_receipt(receipt, target, pin, action):
    validate_pin(pin)
    if receipt is None:
        check(action in ("inspect", "stage"), "Stage the verified pair before activation")
        return {"schema": 1, "target": target, "releases": {}, "active": None}
    check(receipt["schema"] == 1 and receipt["target"] == target, "Machine, tailnet identity or role changed")
    for item in receipt["releases"].values():
        if item["pin"]["version"] == pin["version"]:
            check(item["pin"] == pin, "Reused release version has a different pin")
    if receipt.get("phase") in ("switching", "restoring"):
        check(action in SWITCH or action == "inspect", "Interrupted release change needs explicit recovery")
    if action in SWITCH:
        check(receipt["active"] and receipt["phase"] in ("ready", "switching", "restoring"),
              "Complete the original installation before maintenance")
        return receipt
    if receipt.get("phase") == "preparing":
        preparing = receipt.get("preparing")
        if preparing is None and len(receipt["releases"]) == 1:
            preparing = next(iter(receipt["releases"]))
        check(preparing == pin["version"], "Resume preparation with its original release")
    if receipt["active"]:
        current = receipt["releases"][receipt["active"]]["pin"]
        check(action == "inspect" or version_key(pin) >= version_key(current), "Downgrade refused")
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
    maintenance = receipt.get("phase") in ("switching", "restoring") and dropins == str(switch_guard(name))
    check(not dropins or maintenance or (role == "main" and receipt.get("phase") == "starting" and dropins == str(DROP)),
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
        check(Path(f"/proc/{pid}/exe").readlink() == RELEASES / pin["version"] / "agy-server",
              "Unexpected running AGY release")
        return
    verify_peer(target)
    info = request(http.client.HTTPConnection("127.0.0.1", port, timeout=3), "/.well-known/openmausbot/environment")
    check(info.get("version") == pin["version"] and
          re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", info.get("environmentId", "")),
          "Unexpected local Main descriptor")
    remote = request(http.client.HTTPSConnection(target["dns"], timeout=5), "/.well-known/openmausbot/environment")
    check(remote.get("environmentId") == info["environmentId"] and remote.get("version") == pin["version"], "Private HTTPS points to a different environment")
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
    if receipt.get("pairing_acknowledged"):
        PAIR.unlink()
        return None
    if expires <= time.time() * 1000 or (pending and pending != invocation()):
        return {"expired": True}
    if acknowledged is not None:
        check(secrets.compare_digest(acknowledged, code), "Pairing code changed")
        receipt["pairing_acknowledged"] = True
        save(receipt)
        PAIR.unlink()
        return None
    return {"code": code, "expiresAt": expires}


def enable_service(receipt, name):
    run("systemctl", "enable", name)
    receipt["phase"] = "ready"
    save(receipt)


def verified_release(receipt, pin):
    validate_pin(pin)
    version = pin["version"]
    release = RELEASES / version
    selected = receipt["releases"].get(version)
    check(selected and not selected.get("withdrawn") and selected["pin"] == pin and not release.is_symlink() and
          tree_hash(release) == selected["tree"], "Stage an intact verified release first")
    return release


def check_protocol(account, release):
    for flag, expected in (("--version", "agy-server " + release.name), ("--protocol-version", "1")):
        check(run("runuser", "-u", account.pw_name, "--", str(release / "agy-server"), flag) == expected,
              "AGY version or protocol mismatch")


def activate(info, receipt, pin, plan, verify_only):
    target, role, version = info["target"], info["target"]["role"], pin["version"]
    release = verified_release(receipt, pin)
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
        check_protocol(account, release)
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
    environment = await_readiness(target, pin)
    if role == "main":
        handoff(receipt, environment)
    enable_service(receipt, name)
    return environment


def await_readiness(target, pin):
    for attempt in range(30):
        try:
            return readiness(target, pin)
        except (Stop, OSError, http.client.HTTPException):
            if attempt == 29:
                raise Stop("Service readiness timed out, inspect privately before resuming")
            time.sleep(1)


def unstage(info, receipt, pin, plan):
    check(receipt.get("phase") == "ready" and receipt["active"], "Complete the original installation first")
    current = receipt["releases"][receipt["active"]]["pin"]
    selected = receipt["releases"].get(pin["version"])
    check(selected and selected["pin"] == pin and version_key(pin) > version_key(current) and
          pin["version"] != receipt.get("previous"),
          "Only a staged newer release can be withdrawn")
    activate(info, receipt, current, plan, True)
    withdraw(pin, RELEASES, selected["tree"])
    selected["withdrawn"] = True
    save(receipt)
    return {"status": "unstaged", "pin": pin, "active": receipt["active"], "target": info["target"]}


def property_of(name, key):
    return run("systemctl", "show", "--value", "-p", key, name)


def check_idle(role, account, offline):
    # Service-owned SQLite and JSON data must never be parsed as root.
    source = IDLE_SOURCE or Path(__file__).with_name("idle.py").read_text()
    try:
        result = run("runuser", "-u", account.pw_name, "--", "/usr/bin/python3", "-ISB", "-c", source,
                     role, "offline" if offline else "online")
    except Stop:
        raise Stop("Check paused execution, disabled AGY, outstanding work and storage compatibility privately")
    check(result == "idle", "Idle check did not complete")


def no_processes(uid):
    for path in Path("/proc").glob("[0-9]*"):
        try:
            fields = (path / "status").read_bytes().splitlines()
            identities = next(row.split()[1:] for row in fields if row.startswith(b"Uid:"))
            if uid in map(int, identities):
                return False
        except (FileNotFoundError, ProcessLookupError):
            continue
    return True


def peer_proof(target, pin, proof=None):
    if proof is None:
        check(not sys.stdin.isatty(), "Supply a fresh private peer receipt on stdin")
        payload = sys.stdin.buffer.read(16385)
        check(len(payload) <= 16384, "Unexpected peer receipt size")
        proof = json.loads(payload)
    peer = proof["target"]
    expected = "switch-ready" if target["role"] == "second" else "service-verified"
    check(proof["status"] == expected and proof["pin"] == pin and
          type(proof["verifiedAt"]) is int and 0 <= time.time() - proof["verifiedAt"] <= 900 and
          peer["role"] == ("main" if target["role"] == "second" else "second") and
          re.fullmatch("[a-f0-9]{64}", peer["host"]) and peer["host"] != target["host"] and
          peer["self_id"] == target["peer_id"] and
          peer["peer_id"] == target["self_id"] and peer["own_ip"] == target["peer_ip"] and
          peer["peer_ip"] == target["own_ip"], "Check the peer receipt, release and switch order")
    return peer["host"]


def replace_unit(path, expected, selected):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(selected.encode())
        stream.flush()
        os.fchmod(stream.fileno(), 0o644)
        os.fsync(stream.fileno())
    try:
        file_ok(path, mode=0o644)
        check(path.read_bytes() == expected.encode(), "Service changed during maintenance")
        os.replace(stream.name, path)
        flush_directory(path.parent)
    finally:
        Path(stream.name).unlink(missing_ok=True)


def switch_guard(name):
    return Path("/run/systemd/system") / (name + ".d") / "openbot-maintenance.conf"


def prepare_guard(name):
    path = switch_guard(name)
    check(not path.parent.is_symlink(), "Unexpected systemd override directory")
    path.parent.mkdir(mode=0o755, exist_ok=True)
    write_once(path, MAINTENANCE)


def remove_guard(name):
    path = switch_guard(name)
    if path.exists() or path.is_symlink():
        check(not path.parent.is_symlink(), "Unexpected systemd override directory")
        file_ok(path, mode=0o644)
        check(path.read_bytes() == MAINTENANCE.encode(), "Maintenance override changed")
        path.unlink()
        run("systemctl", "daemon-reload")


def pending_status(info, receipt):
    pending = receipt.get("pending")
    if not pending:
        return None
    target = info["target"]
    name = SERVICES[target["role"]]
    path = UNITS / name
    file_ok(path, mode=0o644)
    installed = path.read_bytes()
    for pin in (pending["source"], pending["destination"]):
        validate_pin(pin)
        if installed == unit(target, info["bins"], RELEASES / pin["version"]).encode():
            state = property_of(name, "ActiveState")
            healthy = False
            if state == "active":
                try:
                    healthy = readiness(target, pin) == receipt.get("environment")
                except (Stop, OSError, http.client.HTTPException):
                    pass
            return dict(pending, installed=pin["version"], service=state, healthy=healthy)
    raise Stop("Unexpected service definition during maintenance")


def switch(options, info, receipt, pin, plan):
    action, target = options.action, info["target"]
    role, version = target["role"], pin["version"]
    name, account = SERVICES[role], account_for(role)
    path = UNITS / name
    active = receipt["releases"][receipt["active"]]["pin"]
    check(active["version"] == receipt["active"] and not any(plan.values()) and
          (role != "main" or (info["serve"] == "reuse" and receipt.get("pairing_acknowledged") is True)),
          "Review service configuration, pairing, Serve or swap")
    check(account and account.pw_uid != 0 and account.pw_gid != 0 and
          account.pw_dir == f"/var/lib/openbot-{role}/home" and account.pw_shell == "/usr/sbin/nologin",
          "Service account identity changed")
    pending = receipt.get("pending")
    check((receipt["phase"] == "ready") == (pending is None), "Inconsistent maintenance receipt")
    if pending:
        check(pending["source"] == active, "Unexpected previous release")
    original = unit(target, info["bins"], verified_release(receipt, active))
    release = verified_release(receipt, pin)
    selected = unit(target, info["bins"], release)
    check(version_key(active)[:2] == version_key(pin)[:2], "Only compatible patch releases are supported")
    file_ok(path, mode=0o644)
    actual = path.read_bytes().decode()
    allowed = {original}
    if pending:
        other = pending["destination"]
        validate_pin(other)
        allowed.add(unit(target, info["bins"], RELEASES / other["version"]))
        check(pin in (active, other), "Unexpected recovery release")
    check(actual in allowed and property_of(name, "FragmentPath") == str(path),
          "Installed service differs from the recorded release")
    if role == "second":
        check_protocol(account, release)
    if action != "check-switch":
        check(options.confirm_idle and options.confirm_compatible and options.recovery,
              "Confirm idle hosts, data compatibility and recovery choice")
        last = receipt.get("change")
        if not pending and active == pin and last and last["action"] == action and last["destination"] == pin:
            check(last["source"]["commit"] == options.from_commit, "Unexpected previous commit")
            activate(info, receipt, pin, plan, True)
            return {"status": "already-verified", "pin": pin, "target": target}
        check(options.from_commit == active["commit"], "Confirm the recorded active commit")
        if action == "abort-switch":
            check(pending and pin == active, "Recovery requires the original release pin")
        else:
            check((action == "upgrade" and version_key(pin) > version_key(active)) or
                  (action == "rollback" and version == receipt.get("previous") and
                   version_key(pin) < version_key(active)), "Only the retained previous release can be rolled back")
            check(not pending or (receipt["phase"] == "switching" and pending["action"] == action and
                                  pending["destination"] == pin), "Resume the pending change or explicitly abort it")
        peer = peer_proof(target, pin, getattr(options, "proof", None))
        if pending or last:
            check(peer == (pending or last)["peer"], "Peer machine changed during maintenance")
    state = property_of(name, "ActiveState")
    enabled = property_of(name, "UnitFileState")
    retry = pending and (receipt["phase"] == "restoring") == (action == "abort-switch")
    if state == "inactive":
        check(enabled == "disabled" and property_of(name, "MainPID") == "0", "Disable the drained service first")
        for port in ([8799, 8800] if role == "main" else [8798]):
            check(not run("ss", "-Hlt", "sport", "=", f":{port}"), "Service port still in use")
        check_idle(role, account, True)
        check(no_processes(account.pw_uid), "The service account still owns processes")
        if action == "check-switch":
            check(pin == active or version_key(pin) > version_key(active) or version == receipt.get("previous"),
                  "Release unavailable for rollback")
            return {"status": "switch-ready", "pin": pin, "target": target, "verifiedAt": int(time.time())}
        if not pending:
            guard = switch_guard(name)
            check(not guard.exists() and not guard.is_symlink(), "Unexpected maintenance override")
            pending = {"source": active, "destination": pin, "peer": peer, "action": action}
            receipt.update(phase="switching", pending=pending)
        if action == "abort-switch":
            receipt["phase"] = "restoring"
        check(not pending.get("attempted") or options.confirm_restart,
              "Review the interrupted start before explicitly confirming restart or recovery")
        pending.update(recovery=options.recovery, attempted=False, check="unit")
        save(receipt)
        prepare_guard(name)
        if actual != selected:
            replace_unit(path, actual, selected)
        run("systemctl", "daemon-reload")
        check(property_of(name, "DropInPaths") == str(switch_guard(name)) and
              property_of(name, "Restart") == "no" and property_of(name, "ActiveState") == "inactive",
              "Check the temporary maintenance override")
        pending.update(attempted=True, check="readiness")
        save(receipt)
        run("systemctl", "start", name)
    else:
        check(action != "check-switch" and retry and pending.get("attempted") and state == "active" and
              actual == selected and enabled in ("disabled", "enabled") and
              pending["recovery"] == options.recovery, "Drain, stop and disable the service before changing releases")
    environment = await_readiness(target, pin)
    check(environment == receipt.get("environment"), "Environment changed during maintenance")
    check_idle(role, account, False)
    pending["check"] = "enable"
    save(receipt)
    remove_guard(name)
    check(not property_of(name, "DropInPaths") and property_of(name, "NeedDaemonReload") == "no" and
          path.read_bytes() == selected.encode(), "Service changed during maintenance")
    if enabled != "enabled":
        run("systemctl", "enable", name)
    check(property_of(name, "UnitFileState") == "enabled" and readiness(target, pin) == environment,
          "Final readiness check failed")
    if action != "abort-switch":
        receipt["previous"] = active["version"]
    receipt["change"] = {"action": action, "source": active, "destination": pin, "peer": peer,
                         "recovery": options.recovery, "verifiedAt": int(time.time()), "health": "verified"}
    receipt.pop("pending")
    receipt.update(phase="ready", active=version)
    save(receipt)
    return {"status": "service-verified", "pin": pin, "target": target, "verifiedAt": receipt["change"]["verifiedAt"]}


def provision(options, pin, expected=None):
    check(not ZRAM_ATTEMPT.exists() and not ZRAM_ATTEMPT.is_symlink(),
          "Review the interrupted prerequisite installation privately")
    info = inventory(options.role, options.peer_ip, options.primary_device_id)
    info["target"] = enroll_worker(info["target"], getattr(options, "primary_worker_key", None))
    if expected is not None:
        check(info["target"] == expected, "Host changed after inspection")
    missing_zram = options.action == "inspect" and not info["swap"]["zram_bytes"] and not info["swap"]["zram_generator"]
    plan = plan_swap(dict(info["swap"], zram_generator=True) if missing_zram else info["swap"], info["disk_free"])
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
    if hasattr(options, "rollback_source"):
        check(receipt.get("previous") == pin["version"] and
              receipt["releases"][receipt["active"]]["pin"] == options.rollback_source and
              receipt.get("environment") == options.environment and
              version_key(pin) < version_key(options.rollback_source), "Check the saved release and workspace")
    service_preflight(options.role, receipt)
    if options.action == "inspect":
        return {"inventory": info, "swap_plan": plan, "active": receipt["active"], "phase": receipt.get("phase"),
                "pending": pending_status(info, receipt), "change": receipt.get("change"),
                "previous": receipt["releases"].get(receipt.get("previous"), {}).get("pin"),
                "environmentId": receipt.get("environment"),
                "missing": [ZRAM_PACKAGE] if missing_zram else []}
    if options.action in SWITCH:
        return switch(options, info, receipt, pin, plan)
    if options.action == "unstage":
        return unstage(info, receipt, pin, plan)
    if options.action == "stage":
        directory(ROOT)
        directory(RELEASES, 0o755)
        if existing is None:
            save(receipt)
        if hasattr(options, "pilot"):
            check(not receipt["releases"] or all(item["pin"] == pin for item in receipt["releases"].values()),
                  "Test builds require dedicated hosts")
            fingerprint = stage(pin, options.role, RELEASES, pilot=options.pilot)
        else:
            fingerprint = stage(pin, options.role, RELEASES)
        receipt["releases"][pin["version"]] = {"pin": pin, "tree": fingerprint}
        save(receipt)
        return {"status": "staged", "pin": pin, "role": options.role, "target": info["target"]}
    environment = activate(info, receipt, pin, plan, options.action != "activate")
    result = {"status": "service-verified", "role": options.role, "pin": pin, "target": info["target"],
              "verifiedAt": int(time.time())}
    if options.role == "main":
        result["environmentId"] = environment
    return result


def prerequisite(request):
    role, name = request["role"], request["name"]
    with installer_lock():
        check(not any(p.exists() or p.is_symlink() for p in (ROOT, RELEASES, ZRAM_ATTEMPT)),
              "Requires a new host with no pending package installation")
        state = probe(role)
        check(state == request["probe"] and name in state["missing"], "Host changed after inspection")
        if name != "tailscale":
            target = request["target"]
            _, status = host_status(role, probe_only=True)
            current = identity(status, role, target["peer_ip"], target.get("primary"))
            current["host"] = state["host"]
            check(enroll_worker(current, target.get("worker")) == target, "Peer identity changed after inspection")
        service_preflight(role, {"active": None, "phase": None})
        plan = (plan_binary if name in BINARIES else plan_package)(role, name)
        if request["action"] == "plan-package":
            return {"probe": state, "plan": plan}
        check(request.get("approved") is True and request["plan"] == plan,
              "Approve the exact prerequisite in the native setup dialog")
        write_once(ZRAM_ATTEMPT, json.dumps({"probe": state, "plan": plan}), mode=0o600)
        flush_directory(ZRAM_ATTEMPT.parent)
        if "sha256" in plan:
            install_binary(plan)
        else:
            install(plan["package"], plan["version"])
        current = probe(role)
        check(current["host"] == state["host"] and name not in current["missing"],
              "Inspect prerequisite installation privately")
        ZRAM_ATTEMPT.unlink()
        flush_directory(ZRAM_ATTEMPT.parent)
        return {"probe": current, "plan": plan}


def desktop(request, pilot_digest=None):
    action, role = request["action"], request["role"]
    check(role in SERVICES, "Select a server")
    if pilot_digest is not None:
        check(action == "stage" and re.fullmatch("[a-f0-9]{64}", pilot_digest) and
              request["pin"]["manifest"] == pilot_digest, "Unexpected test installer operation")
    if action == "probe":
        return probe(role)
    if action == "resolve":
        return latest()
    if action in ("plan-package", "install-package"):
        return prerequisite(request)
    check(action in ("inspect", "install-zram", "stage", "activate", "verify", "pair", "acknowledge",
                     "review-rollback", "apply-rollback"), "Invalid operation")
    pin, target = request["pin"], request["target"]
    validate_pin(pin)
    options = argparse.Namespace(action=action, role=role, peer_ip=target["peer_ip"],
                                 primary_device_id=target.get("primary"), primary_worker_key=target.get("worker"))
    if pilot_digest is not None:
        options.pilot = (pilot_digest, sys.stdin.buffer)
    if action == "inspect":
        return provision(options, pin)
    if action == "install-zram":
        check(role != "main" or options.primary_worker_key, "Windows worker key required")
        check(request.get("approved") is True, "Approve the exact prerequisite in the native setup dialog")
        with installer_lock():
            check(not ZRAM_ATTEMPT.exists() and not ZRAM_ATTEMPT.is_symlink(),
                  "Review the interrupted prerequisite installation privately")
            info = inventory(options.role, options.peer_ip, options.primary_device_id)
            info["target"] = enroll_worker(info["target"], options.primary_worker_key)
            check(info["target"] == target, "Host changed after inspection")
            check(not ROOT.exists() and not ROOT.is_symlink() and not JOURNAL.exists() and
                  not RELEASES.exists(), "Prerequisite installation is for a new host only")
            service_preflight(role, {"active": None, "phase": None})
            if not info["swap"]["zram_generator"]:
                write_once(ZRAM_ATTEMPT, json.dumps({"target": target, "pin": pin}), mode=0o600)
                flush_directory(ZRAM_ATTEMPT.parent)
                install_zram_generator(info)
                ZRAM_ATTEMPT.unlink()
                flush_directory(ZRAM_ATTEMPT.parent)
            return {"status": "prerequisite-ready", "role": role, "pin": pin, "target": target,
                    "package": ZRAM_PACKAGE}
    check(role != "main" or options.primary_worker_key, "Windows worker key required")
    with installer_lock():
        if action in ("review-rollback", "apply-rollback"):
            options.rollback_source = request["source"]
            options.environment = request.get("environmentId")
            options.action = "check-switch" if action == "review-rollback" else "rollback"
            if action == "apply-rollback":
                check(request.get("approved") is True and request.get("recovery") in ("retain", "backup-verified")
                      and type(request.get("proof")) is dict, "Explicit rollback approval and peer evidence required")
                options.from_commit = request["source"]["commit"]
                options.confirm_idle = options.confirm_compatible = True
                options.confirm_restart = request.get("confirmRestart") is True
                options.proof = request["proof"]
                options.recovery = request["recovery"]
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
    parser.add_argument("action", choices=["resolve", "inspect", "stage", "unstage", "activate", "verify", *SWITCH])
    parser.add_argument("--role", choices=["main", "second"])
    parser.add_argument("--peer-ip")
    parser.add_argument("--primary-device-id")
    parser.add_argument("--primary-worker-key")
    parser.add_argument("--version")
    parser.add_argument("--commit")
    parser.add_argument("--manifest")
    parser.add_argument("--from-commit")
    parser.add_argument("--confirm-idle", action="store_true")
    parser.add_argument("--confirm-restart", action="store_true")
    parser.add_argument("--confirm-compatible", action="store_true")
    parser.add_argument("--recovery", choices=["retain", "backup-verified"])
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
