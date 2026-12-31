import os
import re
import shutil
import tempfile
from pathlib import Path

from host import CODEX_HOST, ENV, run, trustworthy
from release import check, digest, flush_directory

STAGING = Path("/opt/openbot-prerequisites")
BIN = Path("/usr/local/bin")

APT = "/usr/bin/apt-get"
APT_ARGS = ("--no-install-recommends", "--no-upgrade", "--no-remove", "install")
PACKAGES = {
    "tailscale": "tailscale", "ssh": "openssh-client", "node": "nodejs", "docker": "docker-ce-cli",
    "bwrap": "bubblewrap",
}
SOURCES = {"tailscale": "https://pkgs.tailscale.com/stable/ubuntu/",
           "docker": "https://download.docker.com/linux/ubuntu/",
           "node": "https://deb.nodesource.com/node_24.x/"}


def version_of(plan, package):
    installs = re.findall(r"^Inst (\S+) \(([^ )]{1,128})(?: |\))", plan, re.MULTILINE)
    configure = re.findall(r"^Conf (\S+)\s", plan, re.MULTILINE)
    check(len(re.findall(r"^Inst\s", plan, re.MULTILINE)) == 1 and
          len(installs) == 1 and installs[0][0] == package and
          re.fullmatch(r"[0-9][A-Za-z0-9.+:~_-]{0,127}", installs[0][1]) and
          all(name == package for name in configure) and
          not re.search(r"^(?:Remv|Purg)\s", plan, re.MULTILINE),
          "Review the package plan privately before installation")
    return installs[0][1]


def simulate(package, command=run):
    check(trustworthy(Path(APT)), "Use the trusted Ubuntu package manager")
    return version_of(command(APT, "--simulate", *APT_ARGS, package), package)


def install(package, version, command=run):
    pinned = f"{package}={version}"
    check(version_of(command(APT, "--simulate", *APT_ARGS, pinned), package) == version,
          "Package version changed before installation")
    command(APT, "--yes", *APT_ARGS, pinned)


def plan_package(role, name, command=run):
    check(name in ({"tailscale", "ssh", "docker", "node", "bwrap"} if role == "main" else {"tailscale", "bwrap"}),
          "Unsupported prerequisite for this host")
    check(not shutil.which(name, path=ENV["PATH"]), "Refusing to replace an existing executable")
    package = PACKAGES[name]
    version = simulate(package, command)
    check(name != "node" or version.startswith("24."), "Main requires Node 24")
    if name in SOURCES:
        lines = command(APT, "--print-uris", "--yes", *APT_ARGS, f"{package}={version}").splitlines()
        urls = [line.split("'")[1] for line in lines if line.startswith("'")]
        check(len(urls) == 1 and urls[0].startswith(SOURCES[name]) and urls[0].endswith(".deb"),
              "Expected the official vendor APT source")
    return {"name": name, "package": package, "version": version}


BINARIES = {"codex": "main", CODEX_HOST: "main", "agy": "second"}


def plan_binary(role, name):
    check(name in BINARIES and BINARIES[name] == role, "Unsupported provider for this host")
    if name == CODEX_HOST:
        check(trustworthy(BIN / "codex") and shutil.which("codex", path=ENV["PATH"]) == str(BIN / "codex"),
              "Use the matching helper beside the installed Codex executable")
    source = STAGING / name
    check(not shutil.which(name, path=ENV["PATH"]) and not (BIN / name).is_symlink() and
          not (BIN / name).exists(), "An existing provider needs private review")
    check(trustworthy(source) and source.stat().st_nlink == 1 and 20 <= source.stat().st_size <= 512 << 20,
          "Stage the unmodified executable in the root-owned prerequisite directory")
    with source.open("rb") as stream:
        header = stream.read(20)
    check(header[:6] == b"\x7fELF\x02\x01" and header[16:20] in (b"\x02\0\x3e\0", b"\x03\0\x3e\0"),
          "Expected an x86-64 Linux executable")
    return {"name": name, "package": name, "sha256": digest(source)}


def install_binary(plan):
    name = plan["name"]
    check(name in BINARIES and BIN.is_dir() and BIN.resolve(strict=True) == BIN,
          "Use the trusted local system executable directory")
    for folder in (BIN, *BIN.parents):
        meta = folder.lstat()
        check(meta.st_uid == 0 and not meta.st_mode & 0o022, "Untrusted system binary directory")
    with tempfile.NamedTemporaryFile(dir=BIN, delete=False) as tmp:
        path = Path(tmp.name)
        try:
            with (STAGING / name).open("rb") as src:
                shutil.copyfileobj(src, tmp)
            tmp.flush()
            check(digest(path) == plan["sha256"], "Provider changed after approval")
            os.fchmod(tmp.fileno(), 0o755)
            os.fsync(tmp.fileno())
            os.link(path, BIN / name)
        finally:
            path.unlink()
    flush_directory(BIN)
