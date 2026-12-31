import hashlib
import json
import os
import re
import shutil
import stat
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

REPOSITORY = "TrashCan-Design/OpenBot"
READY = "openbot-headless.json"
SUMS = "SHA256SUMS-headless.txt"
SERVER = "openbot-server-linux.tar.gz"
RUNNER = "agy-server-linux-x86_64"
LIMITS = {READY: 65536, SUMS: 4096, SERVER: 256 << 20, RUNNER: 64 << 20}
VERSION = r"(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})"
REQUIRED = {
    "LICENSE", "dist/index.html", "dist-server/package.json", "dist-server/index.js",
    "dist-server/message-search.worker.js", "dist-server/workspace-backup.worker.js",
    "dist-server/proxy-paths.js", "dist-server/drivers/agents-proxy.js",
    "dist-server/mcp-server.js", "dist-server/openbot.js",
    "dist-server/model-catalog/models-dev.snapshot.json", "dist-server/drivers/pi-mcp-extension.ts",
}


class Stop(Exception):
    pass


def check(condition, reason):
    if not condition:
        raise Stop(reason)


def validate_pin(pin):
    check(re.fullmatch(VERSION, pin.get("version", "")) and
          re.fullmatch("[0-9a-f]{40}", pin.get("commit", "")) and
          re.fullmatch("[0-9a-f]{64}", pin.get("manifest", "")), "Invalid release pin")


class AssetRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, url):
        target = urllib.parse.urlsplit(url)
        check(target.scheme == "https" and target.netloc in {
            "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
        }, "Untrusted release redirect")
        return super().redirect_request(request, fp, code, msg, headers, url)


def fetch(url):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), AssetRedirect())
    return opener.open(url, timeout=60)


def api(path):
    with fetch(f"https://api.github.com/repos/{REPOSITORY}/{path}") as response:
        data = response.read((8 << 20) + 1)
    check(len(data) <= 8 << 20, "Oversized release metadata")
    return json.loads(data)


def published(pin):
    validate_pin(pin)
    tag = "v" + pin["version"]
    ref = api("git/ref/tags/" + tag)
    check(ref["ref"] == "refs/tags/" + tag and ref["object"]["type"] == "commit" and
          ref["object"]["sha"] == pin["commit"], "Installer tag moved or has a different commit")
    release = api("releases/tags/" + tag)
    check(release["tag_name"] == tag and release["draft"] is False and
          release["prerelease"] is False, "Expected published stable release")
    assets = {}
    for entry in release["assets"]:
        name = entry["name"]
        if name not in LIMITS:
            continue
        check(name not in assets and entry["state"] == "uploaded" and
              type(entry["size"]) is int and 0 < entry["size"] <= LIMITS[name] and
              re.fullmatch("sha256:[0-9a-f]{64}", entry["digest"]), "Invalid or duplicate asset")
        assets[name] = {"size": entry["size"], "sha256": entry["digest"][7:]}
    check(assets.keys() == LIMITS.keys() and assets[READY]["sha256"] == pin["manifest"],
          "Incomplete or changed release")
    return assets


def digest(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def download(folder, name, version, asset):
    path = folder / name
    remaining = asset["size"]
    with fetch(f"https://github.com/{REPOSITORY}/releases/download/v{version}/{name}") as src, path.open("xb") as dest:
        while remaining:
            block = src.read(min(remaining, 1 << 20))
            check(block, "Incomplete artifact download")
            remaining -= len(block)
            dest.write(block)
        check(not src.read(1), "Oversized artifact")
    check(digest(path) == asset["sha256"], "Artifact digest mismatch")


def validate_manifest(body, pin, assets):
    expected = {
        "schema": 1, "ready": True, "repository": REPOSITORY, "version": pin["version"],
        "tag": "v" + pin["version"], "commit": pin["commit"], "protocol": 1,
        "os": "linux", "arch": "x86_64", "buildImage": "ubuntu-24.04", "nodeMajor": 24,
        "runnerRequires": ["tailscale0", "/usr/bin/bwrap", "agy"],
        "assets": {name: assets[name] for name in (SERVER, RUNNER)},
    }
    check(json.dumps(body, sort_keys=True) == json.dumps(expected, sort_keys=True),
          "Unsupported or inconsistent Linux release manifest")


def latest():
    for release in api("releases?per_page=30"):
        tag = release["tag_name"]
        if release["draft"] or release["prerelease"] or not re.fullmatch("v" + VERSION, tag):
            continue
        ready = next((item for item in release["assets"] if item["name"] == READY), None)
        if not ready:
            continue
        pin = {"version": tag[1:], "commit": api("git/ref/tags/" + tag)["object"]["sha"],
               "manifest": ready["digest"].removeprefix("sha256:")}
        assets = published(pin)
        with tempfile.TemporaryDirectory() as directory:
            download(Path(directory), READY, pin["version"], assets[READY])
            body = json.loads((Path(directory) / READY).read_bytes())
            if body.get("schema") != 1 or body.get("protocol") != 1 or body.get("arch") != "x86_64":
                continue
            validate_manifest(body, pin, assets)
        return pin
    raise Stop("No compatible ready pair in the last 30 releases")


def unpack(archive, output, version):
    total = 0
    names = set()
    nonempty = set()
    with tarfile.open(archive, "r|gz") as bundle:
        for entry in bundle:
            name = entry.name
            parts = name.split("/")
            total += entry.size
            check(name not in names and len(names) < 20000 and len(name) < 1024 and
                  (name == "LICENSE" or parts[0] in {"dist", "dist-server", "skills"}) and
                  all(part not in ("", ".", "..") and not re.search(
                      r"^(?:node_modules|@duckdb|duckdb|\.env(?:\..*)?|\.git)$|\.(?:node|pem|key)$|[\\\x00-\x1f]",
                      part, re.I) for part in parts) and
                  (entry.isdir() or entry.isreg()) and entry.uid == entry.gid == 0 and
                  not (entry.mode & 0o7022) and not entry.issparse() and
                  0 <= entry.size <= 256 << 20 and total <= 768 << 20,
                  "Unsupported entry in server archive")
            names.add(name)
            target = output / name
            if entry.isdir():
                target.mkdir(mode=0o755, exist_ok=True)
                target.chmod(0o755)
            else:
                with bundle.extractfile(entry) as src, target.open("xb") as dest:
                    shutil.copyfileobj(src, dest, 1 << 20)
                check(target.stat().st_size == entry.size, "Truncated archive")
                target.chmod(0o755 if entry.mode & 0o111 else 0o644)
                if entry.size:
                    nonempty.add(name)
    check(REQUIRED <= nonempty and any(re.fullmatch(r"skills/[^/]+/SKILL.md", item) for item in nonempty),
          "Missing server runtime, interface or skills")
    meta = json.loads((output / "dist-server/package.json").read_bytes())
    check(meta.get("version") == version and meta.get("type") == "module", "Incorrect server version")


def tree_hash(root):
    meta = root.lstat()
    check(stat.S_ISDIR(meta.st_mode) and meta.st_uid == os.geteuid() and stat.S_IMODE(meta.st_mode) == 0o755,
          "Unsafe release directory")
    output = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        meta = path.lstat()
        check(not path.is_symlink() and meta.st_uid == os.geteuid() and not meta.st_mode & 0o7022 and
              (path.is_dir() or (path.is_file() and meta.st_nlink == 1)), "Unsafe staged release")
        output.update(json.dumps([str(path.relative_to(root)), meta.st_mode,
                                  None if path.is_dir() else digest(path)]).encode())
    return output.hexdigest()


def flush_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def withdraw(pin, releases, expected):
    validate_pin(pin)
    source = releases / pin["version"]
    withdrawn = releases / (".withdrawn-" + pin["version"])
    check(not source.is_symlink() and not withdrawn.is_symlink() and source.exists() != withdrawn.exists(),
          "Unexpected staged release paths")
    check(tree_hash(source if source.exists() else withdrawn) == expected, "Staged release changed")
    if source.exists():
        source.rename(withdrawn)
    flush_directory(releases)


def receive_pilot(tmp, pin, expected, stream):
    validate_pin(pin)
    line = stream.readline(LIMITS[READY])
    check(line.endswith(b"\n") and hashlib.sha256(line[:-1]).hexdigest() == expected == pin["manifest"]
          and pin["commit"] == expected[:40], "Test build identity mismatch")
    body = json.loads(line)
    check(type(body) is dict and body.keys() == {"kind", "version", "protocol", "assets"}
          and body["kind"] == "openbot-linux-x64-pilot" and body["version"] == pin["version"]
          and type(body["protocol"]) is int and body["protocol"] == 1 and type(body["assets"]) is dict
          and body["assets"].keys() == {SERVER, RUNNER}, "Unexpected test build manifest")
    for name in (SERVER, RUNNER):
        asset = body["assets"][name]
        check(type(asset) is dict and asset.keys() == {"size", "sha256"} and type(asset["size"]) is int
              and 0 < asset["size"] <= LIMITS[name] and type(asset["sha256"]) is str
              and re.fullmatch("[0-9a-f]{64}", asset["sha256"]), "Invalid test build asset")
        remaining = asset["size"]
        with (tmp / name).open("xb") as dest:
            while remaining:
                block = stream.read(min(remaining, 1 << 20))
                check(block, "Incomplete test build transfer")
                dest.write(block)
                remaining -= len(block)
        check(digest(tmp / name) == asset["sha256"], "Test build asset changed")
    check(not stream.read(1), "Unexpected bytes after test build")


def stage(pin, role, releases, *, pilot=None):
    version = pin["version"]
    with tempfile.TemporaryDirectory(dir=releases) as folder:
        tmp = Path(folder)
        if pilot is None:
            assets = published(pin)
            download(tmp, READY, version, assets[READY])
            validate_manifest(json.loads((tmp / READY).read_bytes()), pin, assets)
            download(tmp, SUMS, version, assets[SUMS])
            check((tmp / SUMS).read_bytes() == "".join(
                f"{assets[name]['sha256']}  {name}\n" for name in (SERVER, RUNNER)).encode(), "Checksum list mismatch")
            for name in (SERVER, RUNNER):
                download(tmp, name, version, assets[name])
        else:
            receive_pilot(tmp, pin, *pilot)
        with (tmp / RUNNER).open("rb") as binary:
            header = binary.read(64)
        check(len(header) == 64 and header[:6] == b"\x7fELF\x02\x01" and header[18:20] == b"\x3e\x00",
              "Expected x86-64 Linux AGY binary")
        staged = tmp / "stage"
        staged.mkdir(mode=0o755)
        staged.chmod(0o755)
        if role == "main":
            unpack(tmp / SERVER, staged, version)
        else:
            (tmp / RUNNER).rename(staged / "agy-server")
            (staged / "agy-server").chmod(0o755)
        fingerprint = tree_hash(staged)
        destination = releases / version
        withdrawn = releases / (".withdrawn-" + version)
        check(not destination.is_symlink() and not withdrawn.is_symlink(), "Unexpected release link")
        if destination.exists():
            check(not withdrawn.exists() and
                  tree_hash(destination) == fingerprint, "Version directory conflicts with pinned release")
        elif withdrawn.exists():
            check(tree_hash(withdrawn) == fingerprint, "Withdrawn release changed")
            withdrawn.rename(destination)
        else:
            staged.rename(destination)
        flush_directory(releases)
        return fingerprint
