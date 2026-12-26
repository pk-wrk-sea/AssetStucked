"""Durable nonsecret collector preferences and Ping results in the local profile."""
from contextlib import closing
from datetime import datetime, timezone
import json
import sqlite3

from captures import atomic_write


class CollectorPreferences:
    def __init__(self, folder):
        self.path = folder / "collector-preferences.json"
        self.data = {"draft": None, "commands": [], "usernames": []}
        if self.path.is_file():
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            self.data = {key: saved.get(key, default) for key, default in self.data.items()}

    def update(self, action, value):
        updated = self.data.copy()
        if action in {"draft", "remember-commands"}:
            if not isinstance(value, str) or len(value) > 32768:
                raise ValueError("The command list is too long.")
            updated["draft"] = value
            if action == "remember-commands":
                commands = "\n".join(line.strip() for line in value.splitlines() if line.strip())
                if not commands:
                    raise ValueError("Enter at least one command.")
                stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
                others = [row for row in self.data["commands"] if row["text"] != commands]
                updated["commands"] = ([{"text": commands, "savedAt": stamp}] + others)[:25]
        elif action in {"add-username", "delete-username"}:
            if not isinstance(value, str) or not value.strip() or len(value) > 250 or any(ord(char) < 32 for char in value):
                raise ValueError("Enter a valid username.")
            value = value.strip()
            names = [name for name in self.data["usernames"] if name != value]
            if action == "add-username":
                names.insert(0, value)
            updated["usernames"] = names
        else:
            raise ValueError("Unknown collector preference.")
        if updated != self.data:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            atomic_write(self.path.parent, self.path.name, json.dumps(updated, ensure_ascii=False), replace=True)
            self.data = updated
        return self.data


class PingHistory:
    def __init__(self, file):
        self.file = file
        with closing(sqlite3.connect(self.file)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS ping_run (singleton INTEGER PRIMARY KEY, id TEXT, result TEXT, report TEXT)")
            db.execute("""CREATE TABLE IF NOT EXISTS last_ping
                        (asset TEXT, ip TEXT, result TEXT, PRIMARY KEY(asset, ip)) WITHOUT ROWID""")

    def record(self, job, report):
        records = (
            (asset, item["ip"], json.dumps({key: item[key] for key in ("ip", "status", "time", "detail")}, ensure_ascii=False))
            for item in job["results"] if item["ip"] and item["status"] not in {"Cancelled", "Skipped"}
            for asset in item["assetIds"]
        )
        with closing(sqlite3.connect(self.file, timeout=15)) as db, db:
            db.executemany("INSERT OR REPLACE INTO last_ping VALUES (?, ?, ?)", records)
            db.execute("INSERT OR REPLACE INTO ping_run VALUES (1, ?, ?, ?)",
                       (job["id"], json.dumps(job, ensure_ascii=False), json.dumps(report, ensure_ascii=False)))

    def latest(self):
        with closing(sqlite3.connect(self.file)) as db:
            row = db.execute("SELECT result FROM ping_run WHERE singleton=1").fetchone()
        return json.loads(row[0]) if row else None

    def report(self, identifier):
        with closing(sqlite3.connect(self.file)) as db:
            row = db.execute("SELECT report FROM ping_run WHERE singleton=1 AND id=?", (identifier,)).fetchone()
        return json.loads(row[0]) if row else None

    def matching_assets(self, assets):
        current = {(item["id"], item["values"].get("IP Address", "").strip()) for item in assets}
        with closing(sqlite3.connect(self.file)) as db:
            return {key: json.loads(result) for key, ip, result in db.execute("SELECT asset, ip, result FROM last_ping")
                    if (key, ip) in current}
