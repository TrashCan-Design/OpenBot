import base64
import hashlib
import ipaddress
import json
import mmap
import os
import platform
import re
import shutil
import subprocess
from pathlib import Path

from release import Stop, check
from resources import swap_inventory

ENV = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}
PROXY = "http://127.0.0.1:8799"
NETWORK = ipaddress.ip_network("100.64.0.0/10")
SERVICES = {"main": "openbot.service", "second": "agy-server.service"}


def run(*args):
    proc = subprocess.run(args, env=ENV, stdin=subprocess.DEVNULL, capture_output=True, timeout=90)
    check(not proc.returncode, f"{Path(args[0]).name} failed, inspect the host privately before retrying")
    return proc.stdout.decode().strip()


def trustworthy(path):
    if not path.is_file() or not os.access(path, os.X_OK):
        return False
    for item in (path, *path.parents):
        meta = item.lstat()
        if item.is_symlink() or meta.st_uid != 0 or meta.st_mode & 0o6022:
            return False
    return True


def program_inventory(role):
    programs = ["tailscale", "ss", "systemctl", "runuser", "useradd", "findmnt", "mkswap"]
    programs += ["node", "codex", "ssh", "docker"] if role == "main" else ["agy", "bwrap"]
    bins = {}
    for name in programs:
        exe = shutil.which(name, path=ENV["PATH"])
        if exe:
            source = Path(exe)
            path = source.resolve(strict=True)
            if not source.is_symlink() and path == source and trustworthy(path) and \
                    re.fullmatch(r"/usr/(?:local/)?[\w./@+-]+", str(path)):
                bins[name] = str(path)
    return programs, bins


CODEX_HOST = "codex-code-mode-host"


def missing_codex_host(executable):
    binary = Path(executable)
    helper = binary.with_name(CODEX_HOST)
    if trustworthy(helper):
        return False
    # Codex 0.180.0 looks for the code-mode host beside its executable.
    with binary.open("rb") as stream:
        if not os.fstat(stream.fileno()).st_size:
            return False
        with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
            return data.find(CODEX_HOST.encode()) >= 0


def prerequisite_gaps(role):
    programs, bins = program_inventory(role)
    missing = sorted(set(programs) - bins.keys())
    if role == "main" and "codex" in missing and not trustworthy(Path("/usr/bin/bwrap")):
        missing.insert(0, "bwrap")
    if role == "main" and "codex" in bins and missing_codex_host(bins["codex"]):
        missing.append(CODEX_HOST)
    if role == "main" and "node" in bins:
        try:
            if not run(bins["node"], "--version").startswith("v24."):
                missing.append("node24")
        except Stop:
            missing.append("node24")
    if role == "main":
        try:
            import csv
            next(csv.reader(["ready"]))
        except Exception:
            missing.append("python-csv")
        try:
            import sqlite3
            from contextlib import closing
            with closing(sqlite3.connect(":memory:")) as connection:
                connection.execute("SELECT 1").fetchone()
        except Exception:
            missing.append("python-sqlite")
    if role == "second" and bins.get("bwrap") not in (None, "/usr/bin/bwrap"):
        missing.append("bwrap-system")
    return missing


def dependencies(role):
    programs, bins = program_inventory(role)
    check(len(bins) == len(programs), "Missing trusted executables " + ", ".join(sorted(set(programs) - bins.keys())))
    if role == "main":
        check(not prerequisite_gaps(role), "Check Node 24, Codex and its helper, and Python CSV/SQLite")
    else:
        check(bins["bwrap"] == "/usr/bin/bwrap", "Use non-setuid Ubuntu bubblewrap")
    return bins


def address(value):
    try:
        return ipaddress.ip_address(value) in NETWORK
    except ValueError:
        return False


def identity(status, role, peer_ip, primary):
    own = status["Self"]
    check(status.get("BackendState") == "Running" and own.get("Online") is True and not status.get("Health"),
          "Tailscale needs owner sign-in or attention")
    ips = [item for item in own["TailscaleIPs"] if address(item)]
    peers = list(status["Peer"].values())
    peer = [item for item in peers if peer_ip in item.get("TailscaleIPs", [])]
    check(len(ips) == 1 and address(peer_ip) and ips[0] != peer_ip and len(peer) == 1 and
          not peer[0].get("Expired") and peer[0]["ID"] != own["ID"], "Expected distinct verified Tailscale machines")
    dns = own.get("DNSName", "").rstrip(".").lower()
    if role == "main":
        laptops = [item for item in peers if item.get("ID") == primary]
        check(re.fullmatch("[A-Za-z0-9_-]{4,128}", primary or "") and len(laptops) == 1 and
              not laptops[0].get("Expired") and primary not in {own["ID"], peer[0]["ID"]},
              "Select a distinct registered primary Windows device by stable Tailscale ID")
        check(re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net", dns), "Main requires a private MagicDNS name")
    else:
        check(not primary, "Primary device selection belongs to Main")
    return {"self_id": own["ID"], "peer_id": peer[0]["ID"], "own_ip": ips[0],
            "peer_ip": peer_ip, "dns": dns, "primary": primary, "role": role}


def serve_state(config, dns):
    endpoint = dns + ":443"
    tcp = config.get("TCP") or {}
    web = config.get("Web") or {}
    check(not (config.get("AllowFunnel") or {}).get(endpoint), "Funnel conflicts with private HTTPS")
    for key in ("Foreground", "Services"):
        check(not config.get(key), "Review existing nonstandard Serve configuration")
    if "443" not in tcp and not any(key.endswith(":443") for key in web):
        return "create"
    check(tcp.get("443") == {"HTTPS": True} and
          [key for key in web if key.endswith(":443")] == [endpoint] and
          web[endpoint] == {"Handlers": {"/": {"Proxy": PROXY}}}, "Port 443 already belongs to a different Serve route")
    return "reuse"


def host_status(role, probe_only=False):
    check(os.geteuid() == 0 and platform.system() == "Linux" and platform.machine() == "x86_64" and
          Path("/run/systemd/system").is_dir() and Path("/sys/fs/cgroup/cgroup.controllers").exists(),
          "Requires an x86-64 Linux systemd host with cgroup v2 and installer rights")
    system = platform.freedesktop_os_release()
    check(system["ID"] == "ubuntu" and system["VERSION_ID"] in ("24.04", "26.04"),
          "Expected Ubuntu 24.04 or 26.04 LTS")
    bins = program_inventory(role)[1] if probe_only else dependencies(role)
    if probe_only and "tailscale" not in bins:
        return bins, None
    check("tailscale" in bins, "Expected a trusted system Tailscale installation")
    status = json.loads(run(bins["tailscale"], "status", "--json"))
    if probe_only and status.get("BackendState") == "NeedsLogin":
        return bins, status
    check(Path("/sys/class/net/tailscale0").exists(), "Expected Tailscale kernel networking")
    return bins, status


def machine():
    machine_id = Path("/etc/machine-id").read_bytes()
    check(re.fullmatch(rb"[a-f0-9]{32}\n?", machine_id), "Check host identity")
    return hashlib.sha256(machine_id).hexdigest()


def probe(role):
    _, status = host_status(role, probe_only=True)
    if status is None or status.get("BackendState") == "NeedsLogin":
        return {"host": machine(), "role": role, "tailnet": "absent" if status is None else "login",
                "missing": prerequisite_gaps(role)}
    own = status["Self"]
    ips = [item for item in own["TailscaleIPs"] if address(item)]
    check(status.get("BackendState") == "Running" and own.get("Online") is True and
          not status.get("Health") and len(ips) == 1, "Check Tailscale on this host")
    return {"host": machine(), "role": role, "self_id": own["ID"], "own_ip": ips[0],
            "dns": own.get("DNSName", "").rstrip(".").lower(), "missing": prerequisite_gaps(role)}


def inventory(role, peer_ip, primary):
    bins, status = host_status(role)
    target = identity(status, role, peer_ip, primary)
    target["host"] = machine()
    route = serve_state(json.loads(run("tailscale", "serve", "status", "--json")), target["dns"]) if role == "main" else None
    memory = {parts[0][:-1]: int(parts[1]) for row in Path("/proc/meminfo").read_text().splitlines()
              if (parts := row.split())[0] in ("MemTotal:", "MemAvailable:")}
    return {
        "target": target, "bins": bins, "serve": route, "swap": swap_inventory(run), "memory_kib": memory,
        "disk_free": min(shutil.disk_usage(folder).free for folder in ("/opt", "/var/lib")),
        "wazuh_present": Path("/var/ossec").is_dir(), "load": os.getloadavg(),
        "cpu_max": (Path("/sys/fs/cgroup/cpu.max").read_text().strip()
                    if Path("/sys/fs/cgroup/cpu.max").exists() else "root"),
        "memory_max": (Path("/sys/fs/cgroup/memory.max").read_text().strip()
                       if Path("/sys/fs/cgroup/memory.max").exists() else "root"),
    }


def enroll_worker(target, key):
    if key is None:
        return target
    check(target["role"] == "main" and re.fullmatch(r"[A-Za-z0-9_-]{59}", key),
          "Select the Windows worker public key for Main only")
    public = base64.urlsafe_b64decode(key + "=")
    check(public.startswith(bytes.fromhex("302a300506032b6570032100")) and
          base64.urlsafe_b64encode(public).decode() == key + "=", "Invalid Windows worker public key")
    return dict(target, worker=key)


def unit(target, bins, release):
    role = target["role"]
    user = "openbot-" + role
    root = f"/var/lib/{user}"
    home = root + "/home"
    state = root + "/state"
    env = {"HOME": home, "PATH": ENV["PATH"]}
    if role == "main":
        if target.get("worker"):
            env["OPENBOT_PRIMARY_WORKER_KEY"] = target["worker"]
        env.update({
            "OPENBOT_ALWAYS_ON": "1", "OPENBOT_PRIMARY_DEVICE_ID": target["primary"],
            "OPENBOT_MAX_CONCURRENT_TURNS": "1", "OPENBOT_ENGINE_MEMORY": "1", "OPENBOT_LIGHTWEIGHT": "1",
            "OPENBOT_PORT": "8799", "OPENBOT_DATA_DIR": state, "OPENBOT_LOOPBACK_TRUST": "service",
            "OPENBOT_STATIC_DIR": f"{release}/dist", "OPENBOT_SKILLS_DIR": f"{release}/skills",
            "OPENBOT_PUBLIC_URL": "https://" + target["dns"], "OMB_CODEX_LAUNCH_SLOTS": "1",
            "OMB_SESSION_IDLE_MS": "15000", "OMB_AI_CHECKS": "0",
            "OPENBOT_AGY_URL": f"http://{target['peer_ip']}:8798", "OPENBOT_AGY_TOKEN_FILE": root + "/peer",
        })
        cmd = f"{bins['node']} --no-global-search-paths {release}/dist-server/index.js"
    else:
        env.update({
            "AGY_BIND": target["own_ip"] + ":8798", "AGY_PEER_IP": target["peer_ip"],
            "AGY_TOKEN_FILE": root + "/peer", "AGY_CLI": bins["agy"], "AGY_HOME": home, "AGY_STATE_DIR": state,
        })
        cmd = f"{release}/agy-server"
    settings = "\n".join(f"Environment={key}={value}" for key, value in env.items())
    return f"""[Unit]
Description=OpenBot {role} service
After=network-online.target tailscaled.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User={user}
Group={user}
WorkingDirectory={home}
UMask=0077
{settings}
ExecStart={cmd}
Restart=always
RestartSec=15s
KillMode=control-group
TimeoutStopSec=45s
TasksMax=128
MemoryHigh=768M
MemoryMax=896M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths={state} {home}
ProtectHome=true
LimitCORE=0

[Install]
WantedBy=multi-user.target
"""
