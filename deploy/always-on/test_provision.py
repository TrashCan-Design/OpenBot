import hashlib
import builtins
import io
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import host
import provision as setup
import release
import resources

PIN = {"version": "0.1.161", "commit": "c" * 40, "manifest": "a" * 64}
STATUS = {
    "Self": {"ID": "main1", "DNSName": "robot.test.ts.net.", "Online": True, "TailscaleIPs": ["100.64.0.1"]},
    "Peer": {"a": {"ID": "laptop1"}, "b": {"ID": "second1", "TailscaleIPs": ["100.64.0.2"]}},
    "BackendState": "Running",
}
TARGET = host.identity(STATUS, "main", "100.64.0.2", "laptop1")
SWAPS = {
    "disk_bytes": (2 << 30) - 4096, "zram_bytes": 0, "zram_generator": True, "zram_priority": -1,
    "disk_priority": -2, "zram_conflict": False, "filesystem": "ext4", "disk_active": False, "boot_conflict": False,
}


def archive(extra=None):
    buf = io.BytesIO()
    with tarfile.open(mode="w:gz", fileobj=buf) as tar:
        dirs = set()
        for name in sorted(release.REQUIRED | {"skills/headless/SKILL.md"}):
            for parent in reversed(Path(name).parents):
                if str(parent) != "." and parent not in dirs:
                    dirs.add(parent)
                    info = tarfile.TarInfo(str(parent))
                    info.type = tarfile.DIRTYPE
                    info.mode = 0o755
                    tar.addfile(info)
            data = b'{"type":"module","version":"0.1.161"}' if name.endswith("package.json") else b"data"
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        if extra:
            tar.addfile(extra)
    return buf.getvalue()


def metadata(body):
    return {"sha256": hashlib.sha256(body).hexdigest(), "size": len(body)}


def release_fixture():
    files = {
        release.SERVER: archive(),
        release.RUNNER: b"\x7fELF\x02\x01" + bytes(12) + b"\x3e" + bytes(45),
    }
    assets = {name: metadata(body) for name, body in files.items()}
    files[release.READY] = json.dumps({
        "schema": 1, "ready": True, "repository": release.REPOSITORY, "version": PIN["version"],
        "tag": "v0.1.161", "commit": PIN["commit"], "protocol": 1, "os": "linux", "arch": "x86_64",
        "buildImage": "ubuntu-24.04", "nodeMajor": 24, "runnerRequires": ["tailscale0", "/usr/bin/bwrap", "agy"],
        "assets": assets,
    }).encode()
    files[release.SUMS] = "".join(f"{item['sha256']}  {name}\n" for name, item in assets.items()).encode()
    pin = dict(PIN, manifest=metadata(files[release.READY])["sha256"])
    published = {
        "tag_name": "v0.1.161", "draft": False, "prerelease": False,
        "assets": [{"name": name, "state": "uploaded", "size": len(body),
                    "digest": "sha256:" + metadata(body)["sha256"]} for name, body in files.items()],
    }
    ref = {"object": {"sha": PIN["commit"], "type": "commit"}, "ref": "refs/tags/v0.1.161"}
    return pin, files, published, ref


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.pin, self.files, self.published, self.ref = release_fixture()
        self.enterContext(patch.object(release, "api", side_effect=lambda path:
                                self.ref if path.startswith("git/") else
                                [self.published] if "?" in path else self.published))
        self.enterContext(patch.object(release, "fetch", side_effect=lambda url: io.BytesIO(self.files[url.split("/")[-1]])))

    def pilot(self, **changes):
        names = (release.SERVER, release.RUNNER)
        manifest = {"kind": "openbot-linux-x64-pilot", "version": PIN["version"], "protocol": 1,
                    "assets": {name: metadata(self.files[name]) for name in names}}
        line = json.dumps(dict(manifest, **changes), separators=(",", ":")).encode()
        digest = hashlib.sha256(line).hexdigest()
        return (dict(PIN, commit=digest[:40], manifest=digest),
                line + b"\n" + b"".join(self.files[name] for name in names))

    def test_pilot_verifies_both_packages_offline_and_stages_only_selected_role(self):
        pin, data = self.pilot()
        with patch.object(release, "published", side_effect=AssertionError("unexpected release lookup")):
            for role, expected, excluded in (("main", "dist/index.html", "agy-server"),
                                             ("second", "agy-server", "dist")):
                base = self.root / role
                base.mkdir()
                def stage():
                    return release.stage(pin, role, base, pilot=(pin["manifest"], io.BytesIO(data)))
                self.assertEqual(stage(), stage())
                self.assertTrue((base / pin["version"] / expected).is_file())
                self.assertFalse((base / pin["version"] / excluded).exists())

    def test_pilot_rejects_changed_incomplete_extra_and_wrong_version_payloads(self):
        pin, data = self.pilot()
        split = data.index(b"\n") + 1
        for identity, body in ((pin, data[1:]), (pin, data[:-1]), (pin, data + b"x"),
                               (pin, data[:split] + b"x" + data[split+1:]), (pin, data[:-1] + b"x"),
                               (dict(pin, commit="0" * 40), data), self.pilot(protocol=True),
                               self.pilot(version="0.1.162"), self.pilot(assets={})):
            with self.subTest(size=len(body)), self.assertRaises(release.Stop):
                release.stage(identity, "second", self.root, pilot=(identity["manifest"], io.BytesIO(body)))
            self.assertFalse(list(self.root.iterdir()))

    def test_pilot_digest_cannot_authorize_other_operations(self):
        pin, _ = self.pilot()
        for action in ("probe", "resolve", "activate", "verify", "pair", "install-package", "apply-rollback"):
            with self.assertRaisesRegex(release.Stop, "Unexpected test installer"):
                setup.desktop({"action": action, "role": "main", "pin": pin}, pin["manifest"])
        with self.assertRaisesRegex(release.Stop, "Unexpected test installer"):
            setup.desktop({"action": "stage", "role": "main", "pin": pin}, "a" * 64)

    def test_resolve_stage_main_repeat_and_detect_tampering(self):
        self.assertEqual(release.latest(), self.pin)
        fingerprint = release.stage(self.pin, "main", self.root)
        self.assertEqual(fingerprint, release.stage(self.pin, "main", self.root))
        folder = self.root / "0.1.161"
        self.assertFalse((folder / "agy-server").exists())
        (folder / "dist/index.html").write_bytes(b"changed")
        with self.assertRaises(release.Stop):
            release.stage(self.pin, "main", self.root)

    def test_second_only_installs_verified_binary(self):
        release.stage(self.pin, "second", self.root)
        binary = self.root / "0.1.161/agy-server"
        self.assertEqual(list(binary.parent.iterdir()), [binary])
        self.assertTrue(os.access(binary, os.X_OK))

    def test_withdrawn_stage_restores_only_after_pair_verification(self):
        fingerprint = release.stage(self.pin, "second", self.root)
        release.withdraw(self.pin, self.root, fingerprint)
        destination = self.root / self.pin["version"]
        with patch.dict(self.files, {release.SERVER: b"changed"}), self.assertRaises(release.Stop):
            release.stage(self.pin, "second", self.root)
        self.assertFalse(destination.exists())
        self.assertEqual(release.stage(self.pin, "second", self.root), fingerprint)
        self.assertEqual(release.tree_hash(destination), fingerprint)
        release.withdraw(self.pin, self.root, fingerprint)
        (next(self.root.iterdir()) / "agy-server").write_bytes(b"changed")
        with self.assertRaisesRegex(release.Stop, "Withdrawn release changed"):
            release.stage(self.pin, "second", self.root)
        self.assertFalse(destination.exists())

    def test_withdraw_refuses_changed_permissions_and_destination_conflicts(self):
        fingerprint = release.stage(self.pin, "main", self.root)
        source = self.root / self.pin["version"]
        source.chmod(0o777)
        with self.assertRaisesRegex(release.Stop, "Unsafe release directory"):
            release.withdraw(self.pin, self.root, fingerprint)
        source.chmod(0o755)
        destination = self.root / (".withdrawn-" + self.pin["version"])
        destination.symlink_to(self.root / "missing")
        with self.assertRaises(release.Stop):
            release.withdraw(self.pin, self.root, fingerprint)
        self.assertTrue(destination.is_symlink())
        destination.unlink()
        destination.mkdir()
        with self.assertRaises(release.Stop):
            release.withdraw(self.pin, self.root, fingerprint)
        self.assertTrue(destination.is_dir())
        self.assertEqual(release.tree_hash(source), fingerprint)

    def test_wrong_binary_blocks_main_before_staging(self):
        self.files[release.RUNNER] = bytes(64)
        with self.assertRaises(release.Stop):
            release.stage(self.pin, "main", self.root)
        self.assertFalse(list(self.root.iterdir()))

    def test_wrong_server_blocks_second(self):
        self.files[release.SERVER] = b"truncated"
        with self.assertRaises(release.Stop):
            release.stage(self.pin, "second", self.root)
        self.assertFalse(list(self.root.iterdir()))

    def test_release_pin_ready_and_tag_checks(self):
        for changes in [{"commit": "0" * 40}, {"manifest": "1" * 64}, {"version": "../0"}]:
            with self.assertRaises(release.Stop):
                release.published(dict(self.pin, **changes))
        self.published["draft"] = True
        with self.assertRaises(release.Stop):
            release.published(self.pin)
        self.published["draft"] = False
        self.published["assets"].pop()
        with self.assertRaises(release.Stop):
            release.published(self.pin)

    def test_manifest_rejects_wrong_protocol_arch_or_repo(self):
        manifest = json.loads(self.files[release.READY])
        for changes in [{"ready": False}, {"protocol": True}, {"arch": "aarch64"}, {"repository": "other"}]:
            with self.assertRaises(release.Stop):
                release.validate_manifest(dict(manifest, **changes), self.pin, manifest["assets"])

    def test_reject_unsafe_archive(self):
        entries = [tarfile.TarInfo(name) for name in ("dist/../../escape", "/etc/passwd", "dist/a.node",
                   "dist/node_modules", "dist/.env", "dist/index.html", "dist/link")]
        entries[-1].type = tarfile.SYMTYPE
        entries[-1].linkname = "/etc"
        for entry in entries:
            with self.subTest(entry.name), tempfile.TemporaryDirectory(dir=self.root) as output:
                fixture = self.root / "fixture.tar.gz"
                fixture.write_bytes(archive(entry))
                with self.assertRaises(release.Stop):
                    release.unpack(fixture, Path(output), PIN["version"])
        self.assertFalse((self.root / "escape").exists())


class HostTest(unittest.TestCase):
    def test_supported_ubuntu_lts_hosts_still_require_systemd_and_cgroup_v2(self):
        with patch.object(host.os, "geteuid", return_value=0), patch.object(host.platform, "system", return_value="Linux"), \
             patch.object(host.platform, "machine", return_value="x86_64"), patch.object(Path, "is_dir", return_value=True), \
             patch.object(Path, "exists", return_value=True) as available, patch.object(host, "program_inventory", return_value=([], {})), \
             patch.object(host.platform, "freedesktop_os_release") as release_info:
            for version in ("24.04", "26.04"):
                release_info.return_value = {"ID": "ubuntu", "VERSION_ID": version}
                self.assertEqual(host.host_status("main", probe_only=True), ({}, None))
            for name, version in (("ubuntu", "25.10"), ("other", "26.04")):
                release_info.return_value = {"ID": name, "VERSION_ID": version}
                with self.assertRaisesRegex(release.Stop, "Expected Ubuntu"):
                    host.host_status("main", probe_only=True)
            available.return_value = False
            with self.assertRaisesRegex(release.Stop, "cgroup v2"):
                host.host_status("main", probe_only=True)

    def test_program_inventory_rejects_replaceable_symlink_entry(self):
        with patch.object(host.shutil, "which", side_effect=lambda name, path: "/usr/bin/agy" if name == "agy" else None), \
             patch.object(Path, "resolve", return_value=Path("/usr/bin/agy")), \
             patch.object(Path, "is_symlink", return_value=True), \
             patch.object(host, "trustworthy", return_value=True):
            self.assertNotIn("agy", host.program_inventory("second")[1])

    def test_probe_exposes_only_the_selected_machine(self):
        with patch.object(host, "host_status", return_value=({}, STATUS)), patch.object(host, "machine", return_value="a" * 64), \
             patch.object(host, "prerequisite_gaps", return_value=[]):
            self.assertEqual(host.probe("main"), {"role": "main", "host": "a" * 64, "own_ip": "100.64.0.1",
                                                  "self_id": "main1", "dns": "robot.test.ts.net", "missing": []})
            with patch.dict(STATUS, {"Health": ["Needs attention"]}), self.assertRaises(release.Stop):
                host.probe("main")

    def test_probe_reports_missing_trusted_programs_without_starting_setup(self):
        with patch.object(host, "program_inventory", return_value=(["tailscale", "agy", "bwrap"],
                                                                  {"tailscale": "/usr/bin/tailscale"})), \
             patch.object(host, "host_status", return_value=({}, STATUS)), \
             patch.object(host, "machine", return_value="a" * 64):
            self.assertEqual(host.probe("second")["missing"], ["agy", "bwrap"])

    def test_probe_reports_broken_python_modules_before_setup(self):
        imported = builtins.__import__
        def missing_sqlite(name, *args, **kwargs):
            if name == "sqlite3":
                raise ImportError("SQLite unavailable")
            return imported(name, *args, **kwargs)
        with patch.object(host, "program_inventory", return_value=(["node"], {"node": "/usr/bin/node"})), \
             patch.object(host, "run", return_value="v24.0.0"), \
             patch.object(host, "host_status", return_value=({}, STATUS)), \
             patch.object(host, "machine", return_value="a" * 64), \
             patch.object(builtins, "__import__", side_effect=missing_sqlite):
            self.assertEqual(host.probe("main")["missing"], ["python-sqlite"])

    def test_desktop_refuses_host_substitution_before_disk_changes(self):
        target = dict(TARGET, host="a" * 64)
        actual = {"target": dict(target, host="b" * 64)}
        with patch.object(setup, "inventory", return_value=actual), patch.object(setup, "plan_swap") as plan, \
             patch.object(setup, "stage") as stage, patch.object(setup, "activate") as activate:
            for action in ("stage", "activate", "verify"):
                with self.assertRaisesRegex(release.Stop, "changed after inspection"):
                    setup.provision(SimpleNamespace(role="main", peer_ip="100.64.0.2", primary_device_id="laptop1",
                                                    action=action), PIN, target)
            plan.assert_not_called()
            stage.assert_not_called()
            activate.assert_not_called()

    def test_desktop_handoff_requires_verified_environment_and_correct_role(self):
        request = {"action": "pair", "role": "main", "target": dict(TARGET, worker="public"),
                   "environmentId": "expected", "pin": PIN}
        with patch.object(setup, "installer_lock", return_value=nullcontext()), \
             patch.object(setup, "provision", return_value={"environmentId": "changed"}) as provision, \
             patch.object(setup, "read_journal", return_value={}), \
             patch.object(setup, "private_pairing", return_value=None) as pairing:
            for changed in ({}, {"role": "second"}, {"target": TARGET}, {"action": "login"}, {"action": "unstage"}):
                with self.assertRaises(release.Stop):
                    setup.desktop(dict(request, **changed))
            pairing.assert_not_called()
            provision.return_value = {"environmentId": "expected"}
            self.assertEqual(setup.desktop(request), {"environmentId": "expected", "pairing": None})
            pairing.assert_called_once_with({}, None)

    def test_pairing_code_is_private_until_acknowledged_and_expires(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "PAIR", Path(tmp) / "pair.json"), \
             patch.object(setup, "file_ok") as file_ok, patch.object(setup.time, "time", return_value=1000), \
             patch.object(setup, "save") as save:
            value = {"code": "ABCD-EFGH-JKLM", "expiresAt": 1500000}
            receipt = {}
            self.assertIsNone(setup.private_pairing(receipt))
            setup.PAIR.write_text(json.dumps(dict(value, credential="not for desktop")))
            self.assertEqual(setup.private_pairing(receipt), value)
            file_ok.assert_called_once_with(setup.PAIR)
            with self.assertRaises(release.Stop):
                setup.private_pairing(receipt, "WXYZ-WXYZ-WXYZ")
            with patch.object(setup.time, "time", return_value=1500):
                self.assertEqual(setup.private_pairing(receipt), {"expired": True})
                self.assertEqual(setup.private_pairing(receipt, value["code"]), {"expired": True})
                self.assertNotIn("pairing_acknowledged", receipt)
            self.assertTrue(setup.PAIR.exists())
            save.assert_not_called()
            self.assertIsNone(setup.private_pairing(receipt, value["code"]))
            save.assert_called_once_with({"pairing_acknowledged": True})
            self.assertFalse(setup.PAIR.exists())

    def test_rejects_ambiguous_or_missing_hosts(self):
        for peer, laptop in [("100.64.0.1", "laptop1"), ("100.64.0.2", "second1"),
                             ("203.0.113.1", "laptop1"), ("100.64.0.2", "laptop1\nBad=true")]:
            with self.assertRaises(release.Stop):
                host.identity(STATUS, "main", peer, laptop)

    def test_private_serve_never_replaces_routes_or_enables_funnel(self):
        name = TARGET["dns"]
        endpoint = name + ":443"
        config = {"TCP": {"443": {"HTTPS": True}}, "Web": {endpoint: {"Handlers": {"/": {"Proxy": host.PROXY}}}}}
        self.assertEqual(host.serve_state(config, name), "reuse")
        self.assertEqual(host.serve_state({"TCP": {"8443": {}}}, name), "create")
        with self.assertRaises(release.Stop):
            host.serve_state(dict(config, AllowFunnel={endpoint: True}), name)
        with self.assertRaises(release.Stop):
            host.serve_state(dict(config, Web={}), name)

    def test_worker_key_is_pinned_only_on_main(self):
        import base64
        public = bytes.fromhex("302a300506032b6570032100") + bytes(range(32))
        key = base64.urlsafe_b64encode(public).decode().rstrip("=")
        enrolled = host.enroll_worker(TARGET, key)
        unit = host.unit(enrolled, {"node": "/usr/bin/node"}, "/opt/openbotdeploy/0.1.161")
        self.assertIn("OPENBOT_PRIMARY_WORKER_KEY=" + key, unit)
        self.assertNotIn("worker", TARGET)
        for invalid in ("", "a" * 59, key + "\nEnvironment=OTHER=1"):
            with self.assertRaises(release.Stop):
                host.enroll_worker(TARGET, invalid)
        with self.assertRaises(release.Stop):
            host.enroll_worker(dict(TARGET, role="second"), key)
        receipt = setup.validate_receipt(None, enrolled, PIN, "stage")
        with self.assertRaises(release.Stop):
            setup.validate_receipt(receipt, TARGET, PIN, "verify")

    def test_role_units(self):
        main = host.unit(TARGET, {"node": "/usr/bin/node"}, "/opt/openbotdeploy/0.1.161")
        second = host.unit(dict(TARGET, role="second"), {"agy": "/usr/local/bin/agy"}, "/opt/openbotdeploy/0.1.161")
        for text in [main, second]:
            self.assertIn("KillMode=control-group", text)
            for forbidden in ("CLOUD_ROLE", "DuckDB", "OOMScoreAdjust", "Bearer ", "Wazuh"):
                self.assertNotIn(forbidden, text)
        self.assertIn("OPENBOT_LOOPBACK_TRUST=service", main)
        self.assertIn("OPENBOT_PRIMARY_DEVICE_ID=laptop1", main)
        self.assertIn("OPENBOT_AGY_URL=http://100.64.0.2:8798", main)
        self.assertIn("OPENBOT_MAX_CONCURRENT_TURNS=1", main)
        self.assertIn("AGY_BIND=100.64.0.1:8798", second)
        self.assertNotIn("OPENBOT_", second)

    @unittest.skipUnless(shutil.which("systemd-analyze"), "requires offline systemd verifier")
    def test_systemd_units_in_disposable_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            units = root / "etc/systemd/system"
            units.mkdir(parents=True)
            for name in ("sysinit.target", "basic.target", "multi-user.target", "shutdown.target",
                         "swap.target", "network-online.target", "sockets.target", "local-fs.target"):
                (units / name).write_text("[Unit]\nDescription=Fixture\nDefaultDependencies=no\n")
            for name in ("usr/bin/node", "opt/openbotdeploy/0.1.161/agy-server"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"fixture")
                path.chmod(0o755)
            release_path = "/opt/openbotdeploy/0.1.161"
            (units / "openbot.service").write_text(host.unit(TARGET, {"node": "/usr/bin/node"}, release_path))
            (units / "agy-server.service").write_text(host.unit(dict(TARGET, role="second"),
                                                                {"agy": "/usr/local/bin/agy"}, release_path))
            (units / resources.UNIT.name).write_text(resources.SWAP_CONFIG)
            for entry in units.iterdir():
                entry.chmod(0o644)
            result = subprocess.run(["systemd-analyze", "verify", "--root", tmp,
                                     "openbot.service", "agy-server.service", resources.UNIT.name],
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn("Unknown", result.stderr)

    def test_swap_additive_repeat_and_conflicts(self):
        self.assertEqual(resources.plan_swap(SWAPS, 8 << 30), {"add_disk_mib": 2049, "configure_zram": True})
        ready = dict(SWAPS, disk_bytes=(4 << 30) - 8192, zram_bytes=(512 << 20) - 4096, zram_priority=100)
        self.assertFalse(any(resources.plan_swap(ready, 8 << 30).values()))
        for change in [{"disk_active": True}, {"boot_conflict": True}, {"zram_generator": False},
                       {"filesystem": "btrfs"}, {"zram_conflict": True}, {"zram_bytes": 1024}]:
            with self.assertRaises(release.Stop):
                resources.plan_swap(dict(SWAPS, **change), 8 << 30)
        with self.assertRaises(release.Stop):
            resources.plan_swap(SWAPS, 1 << 30)

    def test_dry_run_does_not_mutate(self):
        info = {"target": TARGET, "swap": SWAPS, "disk_free": 10 << 30}
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "inventory", return_value=info), \
             patch.object(setup, "service_preflight"), patch.object(setup, "run") as run, \
             patch.object(setup, "RELEASES", Path(tmp) / "staged"), patch.object(setup, "ROOT", Path(tmp) / "empty"), \
             patch.object(setup, "JOURNAL", Path(tmp) / "journal"):
            result = setup.provision(SimpleNamespace(role="main", peer_ip="100.64.0.2",
                                     primary_device_id="laptop1", action="inspect"), PIN)
            self.assertEqual(result["inventory"], info)
            run.assert_not_called()
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_inspect_reports_only_missing_zram_generator_without_mutation(self):
        info = {"target": TARGET, "swap": dict(SWAPS, zram_generator=False), "disk_free": 10 << 30}
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "inventory", return_value=info), \
             patch.object(setup, "service_preflight"), patch.object(setup, "run") as run, \
             patch.object(setup, "RELEASES", Path(tmp) / "staged"), \
             patch.object(setup, "ROOT", Path(tmp) / "empty"), patch.object(setup, "JOURNAL", Path(tmp) / "journal"):
            result = setup.provision(SimpleNamespace(role="main", peer_ip="100.64.0.2",
                                     primary_device_id="laptop1", action="inspect"), PIN)
            self.assertEqual(result["missing"], ["systemd-zram-generator"])
            self.assertTrue(result["swap_plan"]["configure_zram"])
            run.assert_not_called()
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_installs_only_approved_zram_package_after_matching_host_and_plan(self):
        info = {"swap": dict(SWAPS, zram_generator=False), "disk_free": 10 << 30}
        calls = []

        def command(*args):
            calls.append(args)
            return "Inst systemd-zram-generator (1.0 Ubuntu:24.04/noble [amd64])" if "--simulate" in args else ""

        with patch.object(setup, "trustworthy", return_value=True):
            setup.install_zram_generator(info, command, lambda _: dict(SWAPS))
            self.assertEqual(calls, [
                ("/usr/bin/apt-get", "--simulate", "--no-install-recommends", "--no-upgrade", "--no-remove", "install", "systemd-zram-generator"),
                ("/usr/bin/apt-get", "--simulate", "--no-install-recommends", "--no-upgrade", "--no-remove", "install", "systemd-zram-generator=1.0"),
                ("/usr/bin/apt-get", "--yes", "--no-install-recommends", "--no-upgrade", "--no-remove", "install", "systemd-zram-generator=1.0"),
            ])
            for plan in ("Inst other-package (1.0)", "Inst systemd-zram-generator (1.0)\nInst other-package (1.0)",
                         "Inst systemd-zram-generator (1.0)\nConf other-package (1.0)",
                         "Inst systemd-zram-generator (1.0)\nRemv important-package (1.0)"):
                calls.clear()
                with self.assertRaises(release.Stop):
                    setup.install_zram_generator(info, lambda *args: calls.append(args) or plan,
                                                 lambda _: dict(SWAPS))
                self.assertEqual(len(calls), 1)
            calls.clear()
            with self.assertRaises(release.Stop):
                setup.install_zram_generator(info, lambda *args: calls.append(args) or
                                             ("Inst systemd-zram-generator (2.0 Ubuntu:24.04/noble [amd64])"
                                              if "=1.0" in args[-1] else
                                              "Inst systemd-zram-generator (1.0 Ubuntu:24.04/noble [amd64])"),
                                             lambda _: dict(SWAPS))
            self.assertEqual(len(calls), 2)
            with self.assertRaises(release.Stop):
                setup.install_zram_generator(dict(info, swap=dict(info["swap"], zram_conflict=True)), command)
        with patch.object(setup, "trustworthy", return_value=False), self.assertRaises(release.Stop):
            setup.install_zram_generator(info, command)

    def test_package_install_requires_native_approval_and_exact_machine(self):
        target = dict(TARGET, role="second", primary=None)
        info = {"target": target, "swap": dict(SWAPS, zram_generator=False), "disk_free": 10 << 30}
        request = {"action": "install-zram", "role": "second", "pin": PIN, "target": target, "approved": True}
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "ROOT", Path(tmp) / "empty"), \
             patch.object(setup, "JOURNAL", Path(tmp) / "journal"), \
             patch.object(setup, "RELEASES", Path(tmp) / "releases"), \
             patch.object(setup, "ZRAM_ATTEMPT", Path(tmp) / "zram-attempt.json"), \
             patch.object(setup, "installer_lock", return_value=nullcontext()), \
             patch.object(setup.os, "fchown"), \
             patch.object(setup, "inventory", return_value=info), \
             patch.object(setup, "service_preflight"), \
             patch.object(setup, "install_zram_generator") as install:
            with self.assertRaises(release.Stop):
                setup.desktop(dict(request, approved=False))
            with self.assertRaises(release.Stop):
                setup.desktop(dict(request, target=dict(target, host="f" * 64)))
            install.assert_not_called()
            self.assertEqual(setup.desktop(request)["status"], "prerequisite-ready")
            install.assert_called_once_with(info)
            self.assertFalse(setup.ZRAM_ATTEMPT.exists())
            Path(tmp, "journal").touch()
            with self.assertRaises(release.Stop):
                setup.desktop(request)

    def test_interrupted_package_install_blocks_setup_until_private_review(self):
        target = dict(TARGET, role="second", primary=None)
        info = {"target": target, "swap": dict(SWAPS, zram_generator=False), "disk_free": 10 << 30}
        request = {"action": "install-zram", "role": "second", "pin": PIN, "target": target, "approved": True}
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "ROOT", Path(tmp) / "empty"), \
             patch.object(setup, "JOURNAL", Path(tmp) / "journal"), \
             patch.object(setup, "RELEASES", Path(tmp) / "releases"), \
             patch.object(setup, "ZRAM_ATTEMPT", Path(tmp) / "zram-attempt.json"), \
             patch.object(setup, "installer_lock", return_value=nullcontext()), \
             patch.object(setup.os, "fchown"), \
             patch.object(setup, "inventory", return_value=info), \
             patch.object(setup, "service_preflight"), \
             patch.object(setup, "install_zram_generator", side_effect=release.Stop("apt interrupted")) as install:
            with self.assertRaises(release.Stop):
                setup.desktop(request)
            self.assertTrue(setup.ZRAM_ATTEMPT.exists())
            self.assertEqual(json.loads(setup.ZRAM_ATTEMPT.read_text()), {"target": target, "pin": PIN})
            with self.assertRaises(release.Stop):
                setup.desktop(request)
            with self.assertRaises(release.Stop):
                setup.provision(SimpleNamespace(role="second", peer_ip=target["peer_ip"],
                                                primary_device_id=None, action="inspect"), PIN)
            install.assert_called_once_with(info)

    def test_upgrade_stages_only_and_downgrades_stop(self):
        receipt = {"schema": 1, "target": TARGET, "active": PIN["version"], "releases": {PIN["version"]: {"pin": PIN}}}
        upgrade = dict(PIN, version="0.1.162")
        self.assertEqual(setup.validate_receipt(receipt, TARGET, upgrade, "stage"), receipt)
        for pin in [upgrade, dict(PIN, version="0.1.160"), dict(PIN, commit="d" * 40)]:
            with self.assertRaises(release.Stop):
                setup.validate_receipt(receipt, TARGET, pin, "activate")
        with self.assertRaises(release.Stop):
            setup.validate_receipt(receipt, dict(TARGET, role="second"), PIN, "stage")

    def test_private_peer_input_reused_and_never_echoed(self):
        account = SimpleNamespace(pw_uid=os.geteuid(), pw_gid=os.getegid())
        with tempfile.TemporaryDirectory() as tmp, patch("sys.stdout", new_callable=io.StringIO) as output:
            path = Path(tmp) / "peer"
            with self.assertRaises(release.Stop):
                setup.protected_secret(path, account, io.BytesIO(b"bad"))
            setup.protected_secret(path, account, io.BytesIO(b"z" * 43))
            setup.protected_secret(path, account, io.BytesIO(b"x" * 43))
            self.assertEqual(path.read_bytes(), b"z" * 43 + b"\n")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(output.getvalue(), "")
            path.unlink()
            path.symlink_to(Path(tmp) / "other")
            with self.assertRaises(release.Stop):
                setup.protected_secret(path, account, io.BytesIO(b"y" * 43))

    def main_fixture(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(tmp)
        for key, value in {"RELEASES": root, "UNITS": root, "PAIR": root / "pairing.json",
                           "OWNER": root / "owner", "DROP": root / "bootstrap.conf", "HANDOFF": root,
                           "ROOT": root, "JOURNAL": root / "receipt.json"}.items():
            self.enterContext(patch.object(setup, key, value))
        self.enterContext(patch.object(setup, "readiness", return_value="4d0e1276-3e99-4c66-befb-c71eceb47424"))
        for method in ("apply_swap", "protected_secret", "directory"):
            self.enterContext(patch.object(setup, method))
        for method in ("bootstrap", "handoff"):
            self.enterContext(patch.object(setup, method, wraps=getattr(setup, method)))
        self.invocation = "a" * 32
        self.code = {"code": "ABCD-EFGH-JKLM", "expiresAt": 1500000}
        self.enterContext(patch.object(setup.time, "time", return_value=1000))
        self.enterContext(patch.object(setup, "request", return_value=dict(self.code, credential="private")))
        self.enterContext(patch.object(setup, "create_account", return_value=(object(), root)))
        write_once, file_ok = setup.write_once, setup.file_ok
        self.enterContext(patch.object(setup, "write_once", side_effect=lambda path, data, mode=0o644:
                                      write_once(path, data, os.geteuid(), os.getegid(), mode)))
        self.enterContext(patch.object(setup, "file_ok", side_effect=lambda path, owner=0, mode=0o600:
                                      file_ok(path, os.geteuid(), mode)))
        self.enterContext(patch("sys.stdin", SimpleNamespace(buffer=io.BytesIO())))
        release_dir = root / PIN["version"]
        release_dir.mkdir()
        release_dir.chmod(0o755)
        (release_dir / "fixture").write_bytes(b"fixture")
        (release_dir / "fixture").chmod(0o644)
        receipt = setup.validate_receipt(None, TARGET, PIN, "stage")
        receipt["releases"][PIN["version"]] = {"pin": PIN, "tree": release.tree_hash(release_dir)}
        info = {"target": TARGET, "bins": {"node": "/usr/bin/node"}, "serve": "reuse"}
        plan = {"add_disk_mib": 0, "configure_zram": False}
        endpoint = TARGET["dns"] + ":443"
        serve = {"TCP": {"443": {"HTTPS": True}}, "Web": {endpoint: {"Handlers": {"/": {"Proxy": host.PROXY}}}}}
        def run(*args):
            if args[0] == "tailscale":
                return json.dumps(serve)
            if "InvocationID" in args:
                return self.invocation
            return "enabled"
        self.enterContext(patch.object(setup, "run", side_effect=run))
        return info, receipt, plan

    def test_main_activation_repeat_preserves_grants_and_reuses_service(self):
        info, receipt, plan = self.main_fixture()
        setup.activate(info, receipt, PIN, plan, False)
        self.assertEqual(receipt["phase"], "ready")
        self.assertEqual(receipt["environment"], setup.readiness.return_value)
        config = (setup.UNITS / "openbot.service").read_text()
        setup.run.reset_mock()
        setup.activate(info, receipt, PIN, plan, False)
        setup.run.assert_called_once_with("systemctl", "is-enabled", "openbot.service")
        self.assertEqual((setup.UNITS / "openbot.service").read_text(), config)
        setup.protected_secret.assert_called_once()
        setup.apply_swap.assert_called_once()
        setup.bootstrap.assert_called_once()
        setup.handoff.assert_called_once()
        self.assertEqual(setup.readiness.call_count, 2)
        setup.readiness.return_value = "0d9090ad-ee96-4cba-a56c-51a4c8155fc2"
        with self.assertRaises(release.Stop):
            setup.activate(info, receipt, PIN, plan, True)

    def test_lost_pairing_response_stops_without_reissuing_owner_access(self):
        info, receipt, plan = self.main_fixture()
        setup.request.side_effect = OSError("lost response")
        with self.assertRaises(OSError):
            setup.activate(info, receipt, PIN, plan, False)
        self.assertFalse(setup.OWNER.exists() or setup.DROP.exists() or setup.PAIR.exists())
        saved = setup.read_journal()
        self.assertEqual(saved["environment"], setup.readiness.return_value)
        self.assertEqual(saved["pairing_invocation"], self.invocation)
        self.assertNotIn(setup.request.call_args.args[2], setup.JOURNAL.read_text())
        with self.assertRaisesRegex(release.Stop, "outcome unknown"):
            setup.activate(info, saved, PIN, plan, False)
        setup.request.assert_called_once()
        setup.bootstrap.assert_called_once()

    def test_changed_bootstrap_configuration_is_preserved_for_review(self):
        info, receipt, plan = self.main_fixture()
        def change_dropin(*args):
            setup.DROP.write_text("changed")
            return self.code
        setup.request.side_effect = change_dropin
        with self.assertRaisesRegex(release.Stop, "Bootstrap settings changed"):
            setup.activate(info, receipt, PIN, plan, False)
        with self.assertRaisesRegex(release.Stop, "Bootstrap settings changed"):
            setup.activate(info, setup.read_journal(), PIN, plan, False)
        self.assertEqual(setup.DROP.read_text(), "changed")
        setup.request.assert_called_once()

    def test_resume_after_pairing_recovers_one_code_for_the_same_environment(self):
        info, receipt, plan = self.main_fixture()
        with patch.object(setup, "enable_service", side_effect=OSError("interrupted")), self.assertRaises(OSError):
            setup.activate(info, receipt, PIN, plan, False)
        saved = setup.read_journal()
        self.assertNotIn(self.code["code"], setup.JOURNAL.read_text())
        self.assertNotIn("private", setup.PAIR.read_text())
        environment = saved["environment"]
        setup.readiness.return_value = "changed"
        with self.assertRaisesRegex(release.Stop, "environment changed"):
            setup.activate(info, saved, PIN, plan, False)
        setup.readiness.return_value = environment
        setup.activate(info, setup.read_journal(), PIN, plan, False)
        ready = setup.read_journal()
        self.assertEqual(ready["phase"], "ready")
        self.assertEqual(setup.private_pairing(ready), self.code)
        setup.request.assert_called_once()
        setup.apply_swap.assert_called_once()
        setup.private_pairing(ready, self.code["code"])
        self.assertIsNone(setup.private_pairing(setup.read_journal()))

    def test_service_restart_or_lost_runtime_file_expires_undelivered_code(self):
        info, receipt, plan = self.main_fixture()
        setup.activate(info, receipt, PIN, plan, False)
        self.invocation = "d" * 32
        self.assertEqual(setup.private_pairing(receipt), {"expired": True})
        self.assertEqual(setup.private_pairing(receipt, self.code["code"]), {"expired": True})
        self.assertNotIn("pairing_acknowledged", receipt)
        setup.PAIR.unlink()
        self.assertEqual(setup.private_pairing(receipt), {"expired": True})
        setup.activate(info, setup.read_journal(), PIN, plan, False)
        setup.request.assert_called_once()

    def test_interrupted_preparation_and_startup_require_original_release(self):
        info, receipt, plan = self.main_fixture()
        setup.apply_swap.side_effect = OSError("interrupted")
        with self.assertRaises(OSError):
            setup.activate(info, receipt, PIN, plan, False)
        preparing = setup.read_journal()
        self.assertEqual(preparing["preparing"], PIN["version"])
        for phase in (preparing, dict(preparing, phase="starting", active=PIN["version"])):
            self.assertEqual(setup.validate_receipt(phase, TARGET, PIN, "activate"), phase)
            with self.assertRaisesRegex(release.Stop, "original release"):
                setup.validate_receipt(phase, TARGET, dict(PIN, version="0.1.162"), "stage")

    def test_withdraw_only_intact_newer_stage_after_verifying_active_service(self):
        info, receipt, plan = self.main_fixture()
        setup.activate(info, receipt, PIN, plan, False)
        upgrade = dict(PIN, version="0.1.162")
        root = setup.RELEASES
        source = root / upgrade["version"]
        source.mkdir()
        source.chmod(0o755)
        (source / "file").write_bytes(b"fixture")
        (source / "file").chmod(0o644)
        receipt["releases"][upgrade["version"]] = {"pin": upgrade, "tree": release.tree_hash(source)}
        setup.save(receipt)
        with self.assertRaises(release.Stop):
            setup.unstage(info, receipt, PIN, plan)
        with patch.object(setup, "readiness", return_value="changed"), self.assertRaises(release.Stop):
            setup.unstage(info, receipt, upgrade, plan)
        (source / "file").write_bytes(b"changed")
        with self.assertRaisesRegex(release.Stop, "Staged release changed"):
            setup.unstage(info, receipt, upgrade, plan)
        (source / "file").write_bytes(b"fixture")
        with patch.object(setup, "save", side_effect=OSError("interrupted")), self.assertRaises(OSError):
            setup.unstage(info, receipt, upgrade, plan)
        self.assertFalse(source.exists())
        self.assertEqual(setup.unstage(info, setup.read_journal(), upgrade, plan)["status"], "unstaged")
        self.assertTrue(setup.read_journal()["releases"][upgrade["version"]]["withdrawn"])
        self.assertEqual((root / PIN["version"] / "fixture").read_bytes(), b"fixture")
        setup.apply_swap.assert_called_once()

    def test_journal_is_private_and_resumable(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(setup, "ROOT", Path(tmp)), \
             patch.object(setup, "JOURNAL", Path(tmp) / "receipt.json"):
            setup.save({"phase": "preparing"})
            setup.save({"phase": "ready"})
            self.assertEqual(json.loads(setup.JOURNAL.read_bytes()), {"phase": "ready"})
            self.assertEqual(setup.JOURNAL.stat().st_mode & 0o777, 0o600)
