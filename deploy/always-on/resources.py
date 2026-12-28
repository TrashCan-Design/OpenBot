import os
from pathlib import Path

from release import check

ROOT = Path("/var/lib/openbotdeploy")
SWAP = ROOT / "swap"
UNIT = Path("/etc/systemd/system/var-lib-openbotdeploy-swap.swap")
ZRAM = Path("/etc/systemd/zram-generator.conf.d/openbot.conf")
ZRAM_UNIT = "dev-zram0.swap"
ZRAM_CONFIG = "[zram0]\nzram-size = 512\nswap-priority = 100\n"
SWAP_CONFIG = f"""[Unit]
Description=Additional OpenBot disk swap
[Swap]
What={SWAP}
[Install]
WantedBy=swap.target
"""
MIB = 1024**2


def swap_inventory(run):
    disk, zram = [], []
    for row in Path("/proc/swaps").read_text().splitlines()[1:]:
        name, _, size, _, priority = row.split()
        entry = {"name": name, "size": int(size) * 1024, "prio": int(priority)}
        (zram if name.startswith("/dev/zram") else disk).append(entry)
    boot = [line.split()[0] for row in Path("/etc/fstab").read_text().splitlines()
            if len((line := row.split("#")[0]).split()) >= 3 and line.split()[2] == "swap"]
    active = {item["name"] for item in disk}
    unmanaged = set(boot) ^ (active - {str(SWAP)})
    managers = any(
        (base / "zram-generator.conf").exists() or
        any(item != ZRAM for item in (base / "zram-generator.conf.d").glob("*.conf"))
        for base in map(Path, ("/usr/lib/systemd", "/etc/systemd", "/run/systemd", "/usr/local/lib/systemd")))
    return {
        "disk_bytes": sum(int(entry["size"]) for entry in disk),
        "disk_priority": max((int(item["prio"]) for item in disk), default=-1),
        "disk_active": str(SWAP) in active,
        "boot_conflict": bool(unmanaged),
        "zram_bytes": sum(int(entry["size"]) for entry in zram),
        "zram_priority": min((int(item["prio"]) for item in zram), default=-1),
        "zram_generator": Path("/usr/lib/systemd/system-generators/zram-generator").is_file(),
        "zram_conflict": managers or Path("/etc/default/zramswap").exists() or
                         bool(list(Path("/sys/block").glob("zram*"))),
        "filesystem": run("findmnt", "--noheadings", "--output", "FSTYPE", "--target", str(ROOT.parent)),
    }


def plan_swap(state, free_bytes):
    # Linux excludes the swap header page from the reported usable size.
    missing = max(4096 * MIB - state["disk_bytes"], 0)
    add = (missing + MIB - 1) // MIB if missing > MIB else 0
    if add:
        check(not state["boot_conflict"] and not state["disk_active"],
              "Resolve active and boot-time disk swap differences before adding capacity")
        check(state["filesystem"] == "ext4", "This installer creates swapfiles only on ext4")
    check(free_bytes >= (add + 1536) * MIB, "Insufficient disk headroom for staging and swap")
    if state["zram_bytes"]:
        check(state["zram_bytes"] >= 511 * MIB and state["zram_priority"] > state["disk_priority"],
              "Existing zram needs a capacity or priority review")
    else:
        check(not state["zram_conflict"] and state["disk_priority"] < 100,
              "Existing zram manager or disk priority needs review")
        check(state["zram_generator"], "Install the Ubuntu systemd-zram-generator package first")
    return {"add_disk_mib": add, "configure_zram": not state["zram_bytes"]}


def apply_swap(run, plan, write_once):
    size = plan["add_disk_mib"]
    if size:
        check(not SWAP.is_symlink() and not SWAP.exists() and not UNIT.exists() and not UNIT.is_symlink(),
              "Existing inactive managed swap needs review")
        check(run("findmnt", "--noheadings", "--output", "FSTYPE", "--target", str(ROOT)) == "ext4",
              "Expected ext4 swap location")
        with SWAP.open("xb") as handle:
            os.fchmod(handle.fileno(), 0o600)
            chunk = bytes(MIB)
            for _ in range(size):
                handle.write(chunk)
            handle.flush()
            os.fsync(handle.fileno())
        run("mkswap", str(SWAP))
        write_once(UNIT, SWAP_CONFIG)
        run("systemctl", "daemon-reload")
        run("systemctl", "enable", "--now", UNIT.name)
    if plan["configure_zram"]:
        check(not ZRAM.parent.is_symlink(), "Unexpected zram configuration directory")
        ZRAM.parent.mkdir(mode=0o755, exist_ok=True)
        write_once(ZRAM, ZRAM_CONFIG)
        run("systemctl", "daemon-reload")
        run("systemctl", "start", ZRAM_UNIT)
    actual = swap_inventory(run)
    check(actual["disk_bytes"] >= 4095 * MIB and actual["zram_bytes"] >= 511 * MIB and
          actual["zram_priority"] > actual["disk_priority"], "Swap verification failed, preserve the current capacity")
