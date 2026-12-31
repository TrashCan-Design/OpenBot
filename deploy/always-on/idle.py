import json
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path


def require(value):
    if not value:
        raise ValueError("State needs review")


def regular(path):
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)
    return meta


def read(path):
    require(regular(path).st_size <= 4 * 1024 * 1024)
    return json.loads(path.read_bytes())


def main_idle(state, offline):
    path = state / "runtime.db"
    regular(path)
    for suffix in ("-wal", "-journal", "-shm"):
        sidecar = state / (path.name + suffix)
        if sidecar.exists() or sidecar.is_symlink():
            size = regular(sidecar).st_size
            require(not offline or suffix == "-shm" or not size)
    uri = path.as_uri() + ("?mode=ro&immutable=1" if offline else "?mode=ro")
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        require({"execution_settings", "execution_steps", "execution_desktop_actions", "agy_assignments",
                 "assignments"} <= tables)
        policy = json.loads(db.execute("SELECT policy FROM execution_settings WHERE id=1").fetchone()[0])
        require(policy["paused"] is True and policy["agyEnabled"] is False)
        for query in (
            "execution_steps WHERE coalesce(state,'') NOT IN ('completed','failed','expired','cancelled')",
            "execution_desktop_actions WHERE result IS NULL",
            "assignments WHERE coalesce(status,'') NOT IN ('completed','failed','cancelled')",
            "agy_assignments WHERE ref IS NOT NULL OR coalesce(status,'') NOT IN "
            "('completed','partial','failed','expired','cancelled')",
        ):
            require(db.execute("SELECT 1 FROM " + query + " LIMIT 1").fetchone() is None)
        for table in ("agy_file_effects", "owner_shared_text_edits"):
            if table not in tables:
                continue
            columns = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
            unresolved = "status IS NOT 'confirmed'"
            if {"reviewed_at", "reviewed_sha"} <= columns:
                unresolved += """ AND NOT (
                    status IS 'uncertain' AND typeof(reviewed_at)='integer'
                    AND reviewed_at BETWEEN 1 AND 9007199254740991
                    AND typeof(reviewed_sha)='text' AND length(reviewed_sha)=64
                    AND instr(reviewed_sha,char(0))=0 AND reviewed_sha NOT GLOB '*[^0-9a-f]*'
                )"""
            require(db.execute(f"SELECT 1 FROM {table} WHERE {unresolved} LIMIT 1").fetchone() is None)
    operations = state / "shared-vps-operations.json"
    if operations.exists() or operations.is_symlink():
        require(read(operations) == {"version": 1, "operations": []})


def second_idle(state):
    require(read(state / "format.json") == 1)
    jobs, uploads = state / "jobs", state / "uploads"
    for folder in (jobs, uploads):
        require(stat.S_ISDIR(folder.lstat().st_mode))
    require(not any(uploads.iterdir()))
    for folder in jobs.iterdir():
        require(stat.S_ISDIR(folder.lstat().st_mode))
        record = read(folder / "record.json")
        require(record["version"] == 1 and record["job_id"] == folder.name)
        require(record.get("result") is None and not record.get("challenge"))
        require(record.get("code") not in ("worker_interrupted", "cleanup_unverified"))
        if record["status"] in ("completed", "partial"):
            require(record["acknowledged"] is True)
        else:
            require(record["status"] in ("failed", "cancelled", "expired") or
                    (record["status"] == "uncertain" and record.get("code") == "stop_confirmed"))


if __name__ == "__main__":
    role, mode = sys.argv[1:]
    require(role in ("main", "second") and mode in ("online", "offline"))
    state = Path("/var/lib/openbot-" + role + "/state")
    require(stat.S_ISDIR(state.lstat().st_mode))
    if role == "main":
        main_idle(state, mode == "offline")
    else:
        second_idle(state)
    print("idle")
