"""Store collected command output in the local NodeLedger profile."""
from contextlib import closing
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
from uuid import uuid4
from protected_backup import read_saved


def atomic_write(folder, filename, text, replace=False):
    stage = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=folder, delete=False) as file:
            stage = Path(file.name)
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        destination = folder / filename
        if replace:
            os.replace(stage, destination)
        elif os.name == "nt":
            os.rename(stage, destination)
        else:
            os.link(stage, destination)
    finally:
        if stage:
            stage.unlink(missing_ok=True)


class CaptureLibrary:
    def __init__(self, profile):
        self.root = profile / "Captures"
        self.index = profile / "capture-index.sqlite3"

    def connect(self):
        db = sqlite3.connect(self.index, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("PRAGMA foreign_keys = ON")
                db.execute("""CREATE TABLE IF NOT EXISTS snapshots (
                    id TEXT PRIMARY KEY, hostname TEXT NOT NULL, address TEXT NOT NULL,
                    capturedAt TEXT NOT NULL, capturedEpoch REAL NOT NULL, driver TEXT NOT NULL
                )""")
                db.execute("""CREATE TABLE IF NOT EXISTS snapshot_assets (
                    asset TEXT NOT NULL, snapshot TEXT NOT NULL REFERENCES snapshots(id),
                    PRIMARY KEY (asset, snapshot)
                ) WITHOUT ROWID""")
                db.execute("""CREATE TABLE IF NOT EXISTS imported_snapshots (
                    snapshot TEXT PRIMARY KEY REFERENCES snapshots(id) ON DELETE CASCADE,
                    importedAt TEXT NOT NULL, timeKnown INTEGER NOT NULL, partial INTEGER NOT NULL,
                    pending TEXT
                )""")
        except BaseException:
            db.close()
            raise
        return db

    def store(self, capture, assets, driver):
        identifier = uuid4().hex
        self.root.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            # Keep the write transaction open until the payload is durable so no reader
            # can discover an index entry before its file exists.
            with db:
                db.execute("INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?)", (
                    identifier, capture["hostname"], capture["address"], capture["capturedAt"],
                    datetime.fromisoformat(capture["capturedAt"]).timestamp(), driver,
                ))
                db.executemany("INSERT INTO snapshot_assets VALUES (?, ?)", ((asset, identifier) for asset in assets))
                atomic_write(self.root, identifier + ".json", json.dumps(capture, ensure_ascii=False), replace=True)
        return identifier

    def saved_assets(self):
        if not self.index.is_file():
            return []
        files = {p.stem for p in self.root.glob("*.json") if p.is_file() and p.stat().st_size}
        with closing(self.connect()) as db:
            rows = db.execute("""SELECT asset, address, snapshot, capturedAt FROM snapshot_assets
                                JOIN snapshots ON snapshot = id ORDER BY capturedEpoch DESC, id DESC""")
            saved = {}
            for row in rows:
                if row["snapshot"] in files:
                    saved.setdefault((row["asset"], row["address"]), dict(row))
            return list(saved.values())

    def devices(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("""
                SELECT asset, hostname, address FROM (
                    SELECT asset, hostname, address, ROW_NUMBER() OVER (
                        PARTITION BY asset ORDER BY capturedEpoch DESC, id DESC
                    ) AS recency FROM snapshot_assets JOIN snapshots ON snapshot = id
                ) WHERE recency = 1 ORDER BY hostname COLLATE NOCASE, address, asset
            """)]

    def history(self, asset):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("""
                SELECT id, hostname, address, capturedAt, driver, importedAt, timeKnown, partial FROM snapshot_assets
                JOIN snapshots ON snapshot_assets.snapshot = id
                LEFT JOIN imported_snapshots ON imported_snapshots.snapshot = id WHERE asset = ?
                ORDER BY capturedEpoch DESC, id DESC
            """, (asset,))]

    def snapshot_candidates(self, assets):
        if not assets or not self.index.is_file():
            return []
        with closing(self.connect()) as db:
            return db.execute("""
                SELECT asset, snapshots.id, address, capturedAt FROM json_each(?) targets
                JOIN snapshot_assets ON asset = targets.value
                JOIN snapshots ON snapshot = snapshots.id
                ORDER BY capturedEpoch DESC, snapshots.id DESC
            """, (json.dumps(list(assets)),)).fetchall()

    def latest(self, asset):
        with closing(self.connect()) as db:
            row = db.execute("""
                SELECT id FROM snapshot_assets JOIN snapshots ON snapshot = id
                WHERE asset = ? ORDER BY capturedEpoch DESC, id DESC LIMIT 1
            """, (asset,)).fetchone()
        return row["id"] if row else None

    def read(self, identifier, asset=None):
        if not isinstance(identifier, str) or not re.fullmatch("[0-9a-f]{32}", identifier):
            raise ValueError("Choose a saved configuration.")
        with closing(self.connect()) as db:
            row = (db.execute("SELECT driver FROM snapshots WHERE id = ?", (identifier,)).fetchone()
                   if asset is None else db.execute("""
                SELECT driver FROM snapshots JOIN snapshot_assets ON snapshot = id
                WHERE id = ? AND asset = ?
            """, (identifier, asset)).fetchone())
        if not row:
            raise ValueError("The configuration is not in this asset's saved history.")
        return self.read_payload(identifier), row["driver"]

    def read_payload(self, identifier):
        if not isinstance(identifier, str) or not re.fullmatch("[0-9a-f]{32}", identifier):
            raise ValueError("Choose a saved configuration.")
        try:
            return read_saved(self.root / (identifier + ".json"))
        except (OSError, UnicodeError, json.JSONDecodeError) as error:
            raise ValueError("The saved configuration file could not be read.") from error


def export_captures(directory, extension, captures):
    if extension not in ("txt", "json"):
        raise ValueError("Select TXT or JSON.")
    folder = Path(directory).expanduser()
    if not folder.is_absolute() or not folder.is_dir():
        raise ValueError("Select an existing output folder.")
    records = []
    for capture in captures:
        if capture is None:
            records.append({"error": "The saved configuration file could not be read."})
            continue
        label = re.sub(r"[^A-Za-z0-9_.-]", "_", capture["hostname"]).strip("._") or "hostname-unknown"
        stamp = datetime.fromisoformat(capture["capturedAt"]).strftime("%Y-%m-%d_%H%M%S")
        stem = f"{capture['address']}_{label[:80]}_{stamp}"
        if extension == "json":
            body = json.dumps(capture, ensure_ascii=False, indent=2)
        else:
            stamp_text = capture["capturedAt"] if capture.get("timeKnown", True) else "Unknown"
            head = f"{capture['address']}  {capture['hostname'] or 'hostname-unknown'}  {stamp_text}\n"
            body = head + "\n".join(f"\n--- {log['command']} ---\n{log['output']}" for log in capture["commands"])
        try:
            for index in range(1000):
                name = f"{stem}{f'_{index}' if index else ''}.{extension}"
                if (folder / name).exists():
                    continue
                try:
                    atomic_write(folder, name, body)
                except FileExistsError:
                    continue
                records.append({"file": name})
                break
            else:
                records.append({"error": f"Too many files named {stem}."})
        except OSError:
            records.append({"error": f"Could not save {stem}. Check folder permissions."})
    return {"folder": str(folder), "records": records}
