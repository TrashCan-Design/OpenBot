import io
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import host
import idle
import provision
from release import Stop, tree_hash

OLD = {"version": "0.1.161", "commit": "a" * 40, "manifest": "1" * 64}
NEW = {"version": "0.1.162", "commit": "b" * 40, "manifest": "2" * 64}
MAIN = {"role": "main", "self_id": "main", "peer_id": "second", "host": "c" * 64,
        "own_ip": "100.64.1.1", "peer_ip": "100.64.1.2", "dns": "main.test.ts.net", "primary": "laptop"}
SECOND = {"role": "second", "self_id": "second", "peer_id": "main", "host": "d" * 64,
          "own_ip": "100.64.1.2", "peer_ip": "100.64.1.1"}


class JobChecks(unittest.TestCase):
    def setUp(self):
        self.state = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_main_paused_and_all_work_resolved(self):
        path = self.state / "runtime.db"
        db = sqlite3.connect(path)
        self.addCleanup(db.close)
        db.executescript("""
          CREATE TABLE execution_settings(id, policy);
          INSERT INTO execution_settings VALUES (1, '{"paused":true,"agyEnabled":false}');
          CREATE TABLE execution_steps(state);
          INSERT INTO execution_steps VALUES ('completed');
          CREATE TABLE execution_desktop_actions(result);
          CREATE TABLE assignments(status);
          CREATE TABLE agy_assignments(status,ref);
        """)
        idle.main_idle(self.state, True)
        for table in ("agy_file_effects", "owner_shared_text_edits"):
            db.execute(f"CREATE TABLE {table}(status)")
            for status in ("uncertain", "unknown", None, "confirmed"):
                db.execute(f"DELETE FROM {table}")
                db.execute(f"INSERT INTO {table} VALUES (?)", (status,))
                db.commit()
                for offline in (True, False):
                    with self.subTest(table=table, status=status, offline=offline):
                        if status == "confirmed":
                            idle.main_idle(self.state, offline)
                        else:
                            with self.assertRaises(ValueError):
                                idle.main_idle(self.state, offline)
            db.execute(f"ALTER TABLE {table} ADD COLUMN reviewed_at")
            db.execute(f"UPDATE {table} SET status='uncertain', reviewed_at=1")
            db.commit()
            with self.assertRaises(ValueError):
                idle.main_idle(self.state, True)
            db.execute(f"ALTER TABLE {table} ADD COLUMN reviewed_sha")
            sha = "ab01" * 16
            for status, at, value in (
                ("uncertain", None, sha), ("uncertain", 0, sha), ("uncertain", -1, sha),
                ("uncertain", 2**53, sha),
                ("uncertain", "1", sha), ("uncertain", 1.5, sha), ("uncertain", 1, None),
                ("uncertain", 1, sha[:63]), ("uncertain", 1, sha.upper()), ("uncertain", 1, sha.encode()),
                ("uncertain", 1, sha + "\0x"), ("uncertain", 1, "g" * 64), ("unknown", 1, sha),
                (None, 1, sha), ("uncertain", 1, sha),
            ):
                db.execute(f"UPDATE {table} SET status=?, reviewed_at=?, reviewed_sha=?", (status, at, value))
                db.commit()
                for offline in (True, False):
                    with self.subTest(table=table, status=status, at=at, sha=value, offline=offline):
                        if (status, at, value) == ("uncertain", 1, sha):
                            idle.main_idle(self.state, offline)
                        else:
                            with self.assertRaises(ValueError):
                                idle.main_idle(self.state, offline)
        for sql in (
            """UPDATE execution_settings SET policy='{"paused":false,"agyEnabled":false}'""",
            """UPDATE execution_settings SET policy='{"paused":true,"agyEnabled":true}'""",
            "INSERT INTO execution_steps VALUES ('uncertain')",
            "INSERT INTO execution_steps VALUES ('laptop')",
            "INSERT INTO execution_steps VALUES ('parked')",
            "INSERT INTO execution_desktop_actions VALUES (NULL)",
            "INSERT INTO assignments VALUES ('running')",
            "INSERT INTO agy_assignments VALUES ('completed','pending')",
        ):
            with self.subTest(sql=sql):
                db.execute(sql)
                db.commit()
                with self.assertRaises(ValueError):
                    idle.main_idle(self.state, True)
                db.execute("DELETE FROM execution_steps WHERE state <> 'completed'")
                db.execute("DELETE FROM execution_desktop_actions")
                db.execute("DELETE FROM assignments")
                db.execute("DELETE FROM agy_assignments")
                db.execute("""UPDATE execution_settings SET policy='{"paused":true,"agyEnabled":false}'""")
                db.commit()
        (self.state / "shared-vps-operations.json").write_text('{"version":1,"operations":[{}]}')
        with self.assertRaises(ValueError):
            idle.main_idle(self.state, True)
        (self.state / "shared-vps-operations.json").unlink()
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("INSERT INTO execution_steps VALUES ('failed')")
        db.commit()
        idle.main_idle(self.state, False)
        with self.assertRaises(ValueError):
            idle.main_idle(self.state, True)

    def test_second_blocks_uploads_results_and_unresolved_stops(self):
        (self.state / "format.json").write_text("1")
        (self.state / "uploads").mkdir()
        job = self.state / "jobs" / "abc"
        job.mkdir(parents=True)
        record = job / "record.json"
        completed = {"version": 1, "job_id": "abc", "status": "completed", "acknowledged": True}
        record.write_text(json.dumps(completed))
        idle.second_idle(self.state)
        for status in ("completed", "partial"):
            expired = dict(completed, status=status, result_digest="d" * 64, acknowledged=False,
                           retention_ms=10, updated_at_ms=1)
            record.write_text(json.dumps(expired))
            with self.assertRaises(ValueError):
                idle.second_idle(self.state)
            record.write_text(json.dumps(dict(expired, acknowledged=True, reconciled=True)))
            idle.second_idle(self.state)
        (self.state / "uploads" / "partial").touch()
        with self.assertRaises(ValueError):
            idle.second_idle(self.state)
        (self.state / "uploads" / "partial").unlink()
        for change in ({"status": "staged"}, {"status": "running"}, {"status": "stopping"},
                       {"status": "uncertain"}, {"code": "cleanup_unverified"}, {"result": {}},
                       {"acknowledged": False}, {"version": 2}, {"job_id": "other"}):
            record.write_text(json.dumps(dict(completed, **change)))
            with self.subTest(change=change), self.assertRaises(ValueError):
                idle.second_idle(self.state)


class Maintenance(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.guard = root / "override" / "guard.conf"
        self.unit = root / host.SERVICES["main"]
        for key, value in dict(ROOT=root, JOURNAL=root / "receipt.json", UNITS=root, RELEASES=root).items():
            self.enterContext(patch.object(provision, key, value))
        self.enterContext(patch.object(provision, "switch_guard", return_value=self.guard))
        write, check = provision.write_once, provision.file_ok
        self.enterContext(patch.object(provision, "write_once", side_effect=lambda path, data:
                                     write(path, data, os.geteuid(), os.getegid())))
        self.enterContext(patch.object(provision, "file_ok", side_effect=lambda path, owner=0, mode=0o600:
                                     check(path, os.geteuid(), mode)))
        account = SimpleNamespace(pw_uid=100, pw_gid=100, pw_name="openbot-main",
                                  pw_dir="/var/lib/openbot-main/home", pw_shell="/usr/sbin/nologin")
        self.enterContext(patch.object(provision, "account_for", return_value=account))
        self.stopped = self.enterContext(patch.object(provision, "no_processes", return_value=True))
        self.idle = self.enterContext(patch.object(provision, "check_idle"))
        self.ready = self.enterContext(patch.object(provision, "readiness", return_value="environment"))
        self.enterContext(patch.object(provision.time, "sleep"))
        self.calls = []
        self.state, self.boot = "inactive", "disabled"
        self.enterContext(patch.object(provision, "run", side_effect=self.run_command))
        self.info = {"target": MAIN, "bins": {"node": "/usr/bin/node"}, "serve": "reuse"}
        receipt = {"schema": 1, "target": MAIN, "active": OLD["version"], "phase": "ready",
                   "environment": "environment", "pairing_acknowledged": True, "releases": {}}
        for pin in (OLD, NEW):
            folder = root / pin["version"]
            folder.mkdir()
            folder.chmod(0o755)
            (folder / "data").write_text(pin["version"])
            (folder / "data").chmod(0o644)
            receipt["releases"][folder.name] = {"pin": pin, "tree": tree_hash(folder)}
        self.unit.write_text(host.unit(MAIN, self.info["bins"], root / OLD["version"]))
        self.unit.chmod(0o644)
        self.original = self.unit.read_bytes()
        provision.save(receipt)

    def run_command(self, *args):
        self.calls.append(args)
        if args[0] == "ss":
            return ""
        if args[0] != "systemctl":
            self.fail("Unexpected command")
        if args[1] == "show":
            return {"FragmentPath": str(self.unit), "MainPID": "0", "ActiveState": self.state,
                    "UnitFileState": self.boot, "Restart": "no", "NeedDaemonReload": "no",
                    "DropInPaths": str(self.guard) if self.guard.exists() else ""}[args[4]]
        if args[1] == "start":
            self.assertTrue(self.guard.is_file())
            self.state = "active"
        elif args[1] == "enable":
            self.assertFalse(self.guard.exists())
            self.boot = "enabled"
        elif args[1] == "is-enabled":
            return self.boot
        else:
            self.assertEqual(args[1], "daemon-reload")
        return ""

    def change(self, action="upgrade", pin=NEW, proof=None, **options):
        receipt = provision.validate_receipt(provision.read_journal(), MAIN, pin, action)
        params = dict(action=action, from_commit=OLD["commit"], confirm_idle=True, confirm_compatible=True,
                      recovery="retain", confirm_restart=False)
        params.update(options)
        peer = dict(pin=pin, status="service-verified", verifiedAt=int(time.time()), target=SECOND)
        peer.update(proof or {})
        stream = SimpleNamespace(isatty=lambda: False, buffer=io.BytesIO(json.dumps(peer).encode()))
        with patch.object(sys, "stdin", stream):
            return provision.switch(SimpleNamespace(**params), self.info, receipt, pin, {})

    def test_upgrade_repeat_and_rollback_retains_binaries(self):
        self.assertEqual(self.change("check-switch")["status"], "switch-ready")
        self.assertEqual(provision.read_journal()["phase"], "ready")
        self.assertEqual(self.change()["status"], "service-verified")
        self.assertEqual(self.change()["status"], "already-verified")
        self.assertEqual(sum(call[1] == "start" for call in self.calls), 1)
        self.assertIn(NEW["version"], self.unit.read_text())
        self.state, self.boot = "inactive", "disabled"
        self.change("rollback", OLD, from_commit=NEW["commit"])
        self.assertEqual(self.original, self.unit.read_bytes())
        receipt = provision.read_journal()
        self.assertEqual(receipt["active"], OLD["version"])
        self.assertEqual(receipt["previous"], NEW["version"])
        self.assertEqual(receipt["change"]["health"], "verified")
        self.assertTrue((provision.RELEASES / NEW["version"] / "data").exists())
        with self.assertRaises(Stop):
            provision.unstage(self.info, receipt, NEW, {})

    def test_second_needs_prepared_main_and_matching_protocol(self):
        proof = self.change("check-switch")
        receipt = provision.read_journal()
        receipt.update(target=SECOND, environment=None)
        self.info = {"target": SECOND, "bins": {"agy": "/usr/bin/agy"}, "serve": None}
        self.unit = provision.UNITS / host.SERVICES["second"]
        self.unit.write_text(host.unit(SECOND, self.info["bins"], provision.RELEASES / OLD["version"]))
        self.unit.chmod(0o644)
        account = SimpleNamespace(pw_uid=101, pw_gid=101, pw_name="openbot-second",
                                  pw_dir="/var/lib/openbot-second/home", pw_shell="/usr/sbin/nologin")
        self.ready.return_value = None
        params = SimpleNamespace(action="upgrade", from_commit=OLD["commit"], confirm_idle=True,
                                 confirm_compatible=True, recovery="retain", confirm_restart=False)
        with patch.object(provision, "account_for", return_value=account), \
             patch.object(provision, "check_protocol") as protocol:
            protocol.side_effect = Stop("Invalid protocol")
            with self.assertRaises(Stop):
                provision.switch(params, self.info, receipt, NEW, {})
            protocol.side_effect = None
            for status in ("service-verified", "switch-ready"):
                stream = SimpleNamespace(isatty=lambda: False,
                                         buffer=io.BytesIO(json.dumps(dict(proof, status=status)).encode()))
                with patch.object(sys, "stdin", stream):
                    if status == "service-verified":
                        with self.assertRaises(Stop):
                            provision.switch(params, self.info, receipt, NEW, {})
                    else:
                        result = provision.switch(params, self.info, receipt, NEW, {})
                        self.assertEqual(result["status"], "service-verified")
            self.assertEqual(provision.read_journal()["change"]["peer"], MAIN["host"])

    def test_requires_peer_order_and_pin(self):
        for proof in ({"target": MAIN}, {"pin": OLD}, {"status": "switch-ready"}, {"verifiedAt": 1}):
            with self.subTest(proof=proof), self.assertRaises(Stop):
                self.change(proof=proof)
        for option in ({"confirm_idle": False}, {"confirm_compatible": False}, {"recovery": None},
                       {"from_commit": NEW["commit"]}):
            with self.subTest(option=option), self.assertRaises(Stop):
                self.change(**option)
        with self.assertRaises(Stop):
            self.change("rollback")
        self.stopped.return_value = False
        with self.assertRaises(Stop):
            self.change()
        self.stopped.return_value = True
        self.state = "active"
        with self.assertRaises(Stop):
            self.change()
        self.assertEqual(self.original, self.unit.read_bytes())
        self.assertEqual(provision.read_journal()["phase"], "ready")

    def test_idle_tamper_and_unit_conflicts_stop_before_switch(self):
        self.idle.side_effect = Stop("Held work")
        with self.assertRaises(Stop):
            self.change()
        self.idle.side_effect = None
        self.unit.write_text("operator change")
        with self.assertRaises(Stop):
            self.change()
        self.assertEqual(self.unit.read_text(), "operator change")
        self.unit.write_bytes(self.original)
        (provision.RELEASES / NEW["version"] / "data").write_text("tampered")
        with self.assertRaises(Stop):
            self.change()
        self.assertEqual(provision.read_journal()["phase"], "ready")

    def test_resume_before_and_after_rename(self):
        replace = provision.replace_unit
        with patch.object(provision, "replace_unit", side_effect=OSError()), self.assertRaises(OSError):
            self.change()
        self.assertEqual(provision.read_journal()["phase"], "switching")
        self.assertEqual(self.original, self.unit.read_bytes())

        def interrupt(*args):
            replace(*args)
            raise OSError()

        with patch.object(provision, "replace_unit", side_effect=interrupt), self.assertRaises(OSError):
            self.change()
        self.assertIn(NEW["version"], self.unit.read_text())
        status = provision.pending_status(self.info, provision.read_journal())
        self.assertEqual((status["service"], status["installed"]), ("inactive", NEW["version"]))
        self.assertEqual(self.change()["status"], "service-verified")

    def test_lost_readiness_never_restarts_live_candidate(self):
        self.ready.side_effect = Stop("unavailable")
        with self.assertRaises(Stop):
            self.change()
        held = provision.read_journal()
        self.assertEqual(held["active"], OLD["version"])
        self.assertEqual(held["pending"]["check"], "readiness")
        self.assertEqual(self.boot, "disabled")
        for action in ("stage", "verify", "activate", "unstage"):
            with self.assertRaises(Stop):
                provision.validate_receipt(held, MAIN, OLD, action)
        self.ready.side_effect = None
        self.change()
        self.assertEqual(sum(call[1] == "start" for call in self.calls), 1)

    def test_failed_start_requires_explicit_recovery(self):
        self.ready.return_value = "unexpected"
        with self.assertRaises(Stop):
            self.change()
        with self.assertRaises(Stop):
            self.change("abort-switch", OLD)
        self.state = "inactive"
        with self.assertRaises(Stop):
            self.change()
        self.ready.return_value = "environment"
        with self.assertRaises(Stop):
            self.change("abort-switch", OLD)
        self.change("abort-switch", OLD, confirm_restart=True)
        self.assertEqual(self.original, self.unit.read_bytes())
        self.assertEqual(provision.read_journal()["change"]["action"], "abort-switch")

    def test_native_rollback_requires_fresh_peer_receipt_and_rechecks_workspace(self):
        self.change()
        self.state, self.boot = "inactive", "disabled"
        target = dict(MAIN, worker="machine-key")
        self.info["target"] = target
        receipt = provision.read_journal()
        receipt["target"] = target
        provision.save(receipt)
        self.unit.write_text(host.unit(target, self.info["bins"], provision.RELEASES / NEW["version"]))
        self.info.update(swap={"zram_bytes": 1}, disk_free=10 << 30)
        self.enterContext(patch.object(provision, "installer_lock", return_value=nullcontext()))
        self.enterContext(patch.object(provision, "inventory", return_value=self.info))
        self.enterContext(patch.object(provision, "plan_swap", return_value={}))
        self.enterContext(patch.object(provision, "enroll_worker", return_value=target))
        self.enterContext(patch.object(provision, "service_preflight"))
        lstat = Path.lstat

        def directory_meta(path):
            if path in (provision.ROOT, provision.RELEASES):
                mode = 0o700 if path == provision.ROOT else 0o755
                return SimpleNamespace(st_uid=0, st_mode=0o040000 | mode)
            return lstat(path)

        root = provision.ROOT / "installer"
        root.mkdir(mode=0o700)
        self.enterContext(patch.object(provision, "ROOT", root))
        self.enterContext(patch.object(Path, "lstat", directory_meta))
        request = {"role": "main", "target": target, "action": "review-rollback", "pin": OLD,
                   "source": NEW, "environmentId": "environment"}
        self.assertEqual(provision.desktop(request)["status"], "switch-ready")
        proof = {"pin": OLD, "status": "service-verified", "verifiedAt": int(time.time()), "target": SECOND}
        request.update(action="apply-rollback", proof=proof, approved=True, recovery="retain")
        for changes in ({"environmentId": "other"}, {"approved": False}, {"recovery": "erase"},
                        {"source": OLD}, {"proof": dict(proof, verifiedAt=0)}, {"proof": dict(proof, target=MAIN)}):
            with self.subTest(changes=changes), self.assertRaises(Stop):
                provision.desktop(dict(request, **changes))
            self.assertEqual(provision.read_journal()["active"], NEW["version"])
        self.assertEqual(provision.desktop(request)["status"], "service-verified")
        self.assertEqual(provision.read_journal()["active"], OLD["version"])

    def test_maintenance_commands_are_not_desktop_actions(self):
        for action in provision.SWITCH:
            with self.assertRaises(Stop):
                provision.desktop({"role": "main", "action": action})
