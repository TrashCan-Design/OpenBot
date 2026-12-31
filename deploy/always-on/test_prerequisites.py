import io
import json
import tempfile
import unittest
from contextlib import nullcontext, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import host
import login
import prerequisites as packages
import provision
from release import Stop, digest

HOST = "a" * 64
COMMIT = "b" * 40


class PackageTests(unittest.TestCase):
    def test_trusted_candidate_must_match_source_version_role_and_plan(self):
        with patch.object(packages, "trustworthy", return_value=True), patch.object(packages.shutil, "which", return_value=None):
            def apt(*args):
                if "--print-uris" in args:
                    self.assertIn("nodejs=24.15-1", args)
                    return "'https://deb.nodesource.com/node_24.x/pool/node.deb' node.deb 50000"
                self.assertIn("--simulate", args)
                return "Inst nodejs (24.15-1 candidate)\nConf nodejs (24.15-1 candidate)"
            self.assertEqual(packages.plan_package("main", "node", apt),
                             {"name": "node", "package": "nodejs", "version": "24.15-1"})
            for role, name in (("second", "node"), ("second", "ssh"), ("main", "docker-daemon")):
                with self.assertRaises(Stop):
                    packages.plan_package(role, name, apt)
            for invalid in ("Inst nodejs (22.0 candidate)", "Inst nodejs (24.0 candidate)\nInst other (1)",
                            "Inst nodejs (24.0 candidate)\nRemv other", "Inst nodejs (24.0 candidate)"):
                with self.assertRaises(Stop):
                    packages.plan_package("main", "node", lambda *args: invalid)
            with self.assertRaises(Stop):
                packages.plan_package("main", "node", lambda *args: apt(*args).replace("nodesource.com", "untrusted.invalid"))
            with patch.object(packages.shutil, "which", return_value="/untrusted/node"), self.assertRaises(Stop):
                packages.plan_package("main", "node", apt)

    def test_codex_helper_is_detected_next_to_the_binary_and_requires_its_own_plan(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        folder = root / "bin"
        folder.mkdir()
        cli = folder / "codex"
        helper = host.CODEX_HOST
        cli.write_bytes(b"older cli")
        self.assertFalse(host.missing_codex_host(cli))
        cli.write_bytes(b"cli\0codex-code-mode-host\0")
        with patch.object(host, "program_inventory", return_value=(["codex"], {"codex": str(cli)})):
            self.assertIn(helper, host.prerequisite_gaps("main"))
            with patch.object(host, "trustworthy", return_value=True):
                self.assertNotIn(helper, host.prerequisite_gaps("main"))
        staged = root / helper
        staged.write_bytes(b"\x7fELF\x02\x01" + b"\0" * 10 + b"\x02\0\x3e\0" + b"fixture")
        with patch.object(packages, "STAGING", root), patch.object(packages, "BIN", folder), \
                patch.object(packages, "trustworthy", return_value=True), \
                patch.object(packages.shutil, "which", side_effect=lambda name, path: str(cli) if name == "codex" else None):
            self.assertEqual(packages.plan_binary("main", helper)["sha256"], digest(staged))
            with self.assertRaises(Stop):
                packages.plan_binary("second", helper)

    def test_staged_provider_must_be_the_exact_approved_binary(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        folder = root / "bin"
        folder.mkdir()
        self.enterContext(patch.object(packages, "STAGING", root))
        self.enterContext(patch.object(packages, "BIN", folder))
        self.enterContext(patch.object(packages, "trustworthy", return_value=True))
        self.enterContext(patch.object(packages.shutil, "which", return_value=None))
        staged = root / "agy"
        staged.write_bytes(b"unsupported" * 3)
        with self.assertRaises(Stop):
            packages.plan_binary("second", "agy")
        staged.write_bytes(b"\x7fELF\x02\x01" + b"\0" * 10 + b"\x02\0\x3e\0" + b"fixture")
        with self.assertRaises(Stop):
            packages.plan_binary("main", "agy")
        plan = packages.plan_binary("second", "agy")
        self.assertEqual(plan["sha256"], digest(staged))
        original = Path.lstat

        def trusted(path):
            if path in [folder, *folder.parents]:
                return SimpleNamespace(st_uid=0, st_mode=0o755)
            return original(path)

        with patch.object(Path, "lstat", trusted):
            with self.assertRaises(Stop):
                packages.install_binary(dict(plan, sha256="a" * 64))
            self.assertEqual(list(folder.iterdir()), [])
            packages.install_binary(plan)
            self.assertEqual((folder / "agy").read_bytes(), staged.read_bytes())
            self.assertEqual((folder / "agy").stat().st_mode & 0o777, 0o755)
            with self.assertRaises(FileExistsError):
                packages.install_binary(plan)

    def test_install_requires_bound_host_approval_and_stops_after_interruption(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        attempt = root / "attempt"
        state = {"host": HOST, "tailnet": "absent", "missing": ["tailscale"], "role": "main"}
        plan = {"name": "tailscale", "package": "tailscale", "version": "1.0"}
        request = {"probe": state, "name": "tailscale", "role": "main", "action": "plan-package"}
        for key, value in dict(ROOT=root / "install", RELEASES=root / "versions", ZRAM_ATTEMPT=attempt).items():
            self.enterContext(patch.object(provision, key, value))
        self.enterContext(patch.object(provision, "installer_lock", return_value=nullcontext()))
        self.enterContext(patch.object(provision, "service_preflight"))
        self.enterContext(patch.object(provision, "plan_package", return_value=plan))
        self.enterContext(patch.object(provision, "probe", return_value=state))
        self.enterContext(patch.object(provision.os, "fchown"))
        install = self.enterContext(patch.object(provision, "install", side_effect=Stop("interrupted")))
        self.assertEqual(provision.desktop(request), {"plan": plan, "probe": state})
        request.update(action="install-package", approved=True, plan=plan)
        for changed in ({"approved": False}, {"probe": dict(state, host="c" * 64)}, {"plan": dict(plan, version="1.1")}):
            with self.assertRaises(Stop):
                provision.desktop(dict(request, **changed))
        install.assert_not_called()
        self.assertFalse(attempt.exists())
        with self.assertRaises(Stop):
            provision.desktop(request)
        self.assertEqual(json.loads(attempt.read_bytes()), {"probe": state, "plan": plan})
        with self.assertRaises(Stop):
            provision.desktop(request)
        install.assert_called_once_with("tailscale", "1.0")

    def test_before_login_probe_reports_no_unverified_tailnet_identity(self):
        with patch.object(host, "machine", return_value=HOST), patch.object(host, "prerequisite_gaps", return_value=[]):
            for state, expected in ((None, "absent"), ({"BackendState": "NeedsLogin"}, "login")):
                with patch.object(host, "host_status", return_value=({}, state)):
                    self.assertEqual(host.probe("main"), {"role": "main", "host": HOST, "missing": [], "tailnet": expected})


class LoginTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(login.os.environ, {"HOME": "/var/lib/openbot-second/home"}))
        self.account = self.enterContext(patch.object(login, "service_account"))
        self.enterContext(patch.object(login, "executable", side_effect=lambda name: "/usr/bin/" + name))

    def test_no_provider_identity_for_tailscale_and_no_change_to_an_active_login(self):
        with patch.object(login.subprocess, "check_output", return_value=b'{"BackendState":"Running"}'), self.assertRaises(SystemExit):
            login.login_args("main", HOST, "tailscale")
        with patch.object(login.subprocess, "check_output", return_value=b'{"BackendState":"NeedsLogin"}'):
            self.assertEqual(login.login_args("second", HOST, "tailscale"), ["/usr/bin/tailscale", "up"])
        self.account.assert_not_called()

    def test_agy_requires_login_support(self):
        with patch.object(login.subprocess, "check_output", return_value=b"--login-helper"), self.assertRaises(SystemExit):
            login.login_args("second", HOST, COMMIT)
        with patch.object(login.subprocess, "check_output", return_value=b"  --login    Authenticate"):
            command = login.login_args("second", HOST, COMMIT)
            self.assertEqual(command[-3:], ["/usr/bin/agy", "acp", "--login"])
            self.assertEqual(command[0], "/usr/bin/bwrap")
            self.assertIn("--unshare-pid", command)
            self.assertIn("/home/agy", command)
            self.assertNotIn("/var/lib/openbot-second", command)
        self.account.assert_called_with("second", HOST, COMMIT)

    def test_codex_starts_device_flow_only_when_explicitly_logged_out(self):
        result = SimpleNamespace(stdout=b"", stderr=b"Not logged in", returncode=1)
        with patch.object(login.subprocess, "run", return_value=result), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(login.login_args("main", HOST, COMMIT)[-3:], ["/usr/bin/codex", "login", "--device-auth"])
            result.stderr = b"Error checking login status: private output"
            with self.assertRaises(SystemExit):
                login.login_args("main", HOST, COMMIT)
            result.returncode, result.stderr = 0, b"Logged in with private account"
            self.assertIsNone(login.login_args("main", HOST, COMMIT))
            self.assertNotIn("private account", output.getvalue())
        self.account.assert_called_with("main", HOST, COMMIT)
