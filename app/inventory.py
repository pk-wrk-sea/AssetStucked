"""Preview inventory storage and workbook round trips."""
import csv
import io
import json
import os
import re
import sqlite3
import tempfile
import threading
import uuid
import zipfile
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

LIMIT = 10_000
BASE = ["Hostname", "IP Address", "Serial", "Model", "Site"]
WORKBOOK_LABELS = {
    "No": "No", "Contract_Name": "Contract_Name", "Company": "Company", "Site": "Location(Eng)",
    "Location(Thai)": "Location(Thai)", "Vendor_Service_Center": "Vendor_Service_Center", "Province": "Province",
    "Building": "Building", "Floor": "Floor", "Room": "Room", "Rack": "Rack", "Hostname": "Hostname",
    "IP Address": "IP_Address", "Brand": "Brand", "Model": "Part_Number", "Serial": "Serial_Number",
    "Device_Type": "Device_Type", "MA_Type": "MA_Type", "SLA_Type": "SLA_Type", "PM_Status": "PM_Status",
    "MA Expiry": "MA_Expired_Date", "LDoS": "LDoS", "Cisco_UDI": "Cisco_UDI", "Cisco profile": "Cisco_IOS_Type",
    "IOS_Version": "IOS_Version", "Software_Image": "Software_Image", "MA_Vendor": "MA_Vendor",
}
CORE = list(WORKBOOK_LABELS)
ALIASES = {"serialnumber": "Serial", "serial number": "Serial", "ip": "IP Address", "address": "IP Address",
           "partnumber": "Model", "part number": "Model"}
LEGACY_IOS = {"cisco_ios": "IOS", "cisco_xe": "IOS-XE", "cisco_xr": "IOS XR", "cisco_nxos": "NX-OS"}
SAMPLES = [
    ("BKK-CORE-01", "192.0.2.10", "FOC2500A01", "Catalyst 9500", "Bangkok", "DC-01", "2027-06-30"),
    ("BKK-CORE-02", "192.0.2.11", "FOC2500A02", "Catalyst 9500", "Bangkok", "DC-01", "2027-06-30"),
    ("BKK-DIST-01", "192.0.2.21", "FCW2521D01", "Catalyst 9300", "Bangkok", "HQ / 03", "2027-03-31"),
    ("BKK-ACC-03", "192.0.2.31", "FCW2521A03", "Catalyst 9200", "Bangkok", "HQ / 07", "2027-03-31"),
    ("RYG-EDGE-01", "198.51.100.10", "FGL2510X01", "ISR 4431", "Rayong", "WH / 01", "2027-01-31"),
    ("RYG-ACC-01", "198.51.100.21", "FCW2522R01", "Catalyst 9200", "Rayong", "WH / 01", "2027-04-30"),
    ("CNX-EDGE-01", "203.0.113.10", "FGL2512C01", "ISR 4331", "Chiang Mai", "Office", "2027-01-31"),
    ("CNX-ACC-01", "203.0.113.22", "FCW2523C01", "Catalyst 9200", "Chiang Mai", "Office", "2027-04-30"),
    ("BKK-SPARE-01", "", "FCW2521A03", "Catalyst 9200", "Bangkok", "Stock", ""),
    ("RYG-SPARE-02", "", "", "SFP-10G-SR", "Rayong", "Stock", ""),
]


def row(values, demo=False):
    return {"id": uuid.uuid4().hex, "values": values, "demo": demo}


def serial_key(values):
    value = values.get("Serial", "").strip().casefold()
    return "" if value in {"-", "--", "—", "n/a", "na", "unknown", "none", "null", "0"} else value


def duplicates(items):
    groups = defaultdict(list)
    for item in items:
        key = serial_key(item["values"])
        if key:
            groups[key].append(item)
    return [group for group in groups.values() if len(group) > 1]


def get_values(values, columns):
    if not isinstance(values, dict):
        raise ValueError("Invalid asset fields.")
    result = {}
    for name in columns:
        value = values.get(name, "")
        if not isinstance(value, str) or len(value) > 500 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value):
            raise ValueError(f"{name} must contain valid text up to 500 characters.")
        result[name] = value.strip()
    if not any(result.values()):
        raise ValueError("Enter at least one asset field.")
    return result


def export_book(columns, rows, labels=None, *, sheet_title="Assets"):
    book = Workbook()
    sheet = book.active
    sheet.title = sheet_title
    sheet.freeze_panes = "A2"
    for index, key in enumerate(columns, 1):
        name = (labels or {}).get(key, key)
        cell = sheet.cell(1, index, name)
        cell.data_type = "s"
        cell.fill = PatternFill("solid", fgColor="164E49")
        cell.font = Font(bold=True, color="FFFFFF")
        sheet.column_dimensions[get_column_letter(index)].width = max(17, min(len(name) + 6, 42))
        sheet.column_dimensions[get_column_letter(index)].number_format = "@"
    for index, item in enumerate(rows, 2):
        for column, name in enumerate(columns, 1):
            cell = sheet.cell(index, column, item["values"].get(name, ""))
            if isinstance(cell.value, str):
                cell.data_type = "s"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{max(1, len(rows) + 1)}"
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def read_book(file_name, content, columns, labels=None):
    if file_name.lower().endswith(".csv"):
        return read_rows(csv.reader(io.StringIO(content.decode("utf-8-sig"))), columns, labels)
    if not file_name.lower().endswith(".xlsx"):
        raise ValueError("Choose an XLSX or UTF-8 CSV file.")
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        if len(archive.infolist()) > 300 or sum(info.file_size for info in archive.infolist()) > 40 * 1024**2:
            raise ValueError("This workbook exceeds the expanded-size limit.")
    book = load_workbook(io.BytesIO(content), read_only=True, keep_links=False)
    try:
        sheet = book["Assets"] if "Assets" in book.sheetnames else book.worksheets[0]
        if sheet.max_column and sheet.max_column > 80:
            raise ValueError("This workbook has too many columns.")

        def values():
            for cells in sheet.iter_rows():
                if any(cell.data_type in {"f", "e"} for cell in cells):
                    raise ValueError("The workbook contains a formula or an error cell. Paste values before importing.")
                yield [cell.value for cell in cells]

        return read_rows(values(), columns, labels)
    finally:
        book.close()


def read_rows(records, columns, labels=None):
    records = iter(records)
    known = {alias: key for alias, key in ALIASES.items() if key in columns}
    known.update({key.casefold(): key for key in columns})
    known.update({(labels or {}).get(key, key).casefold(): key for key in columns})
    raw = list(next(records, ()))
    if len(raw) > 80:
        raise ValueError("This file has too many columns.")
    labels = [str(value or "").strip() for value in raw]
    names = [known.get(label.casefold(), "") for label in labels]
    mapped = [name for name in names if name]
    if not mapped or len(set(mapped)) != len(mapped):
        raise ValueError("Use unique column headers from your template or a recognized NetStucked header.")
    rows = []
    for count, values in enumerate(records, 2):
        if count > LIMIT + 1:
            raise ValueError(f"Import up to {LIMIT:,} rows at a time.")
        value_map = {name: str(value).strip() for name, value in zip(names, values) if name and value is not None}
        if any(value_map.values()):
            try:
                data = get_values(value_map, columns)
            except ValueError as exc:
                raise ValueError(f"Row {count}: {exc}") from exc
            rows.append({"source": count, "values": data})
    if not rows:
        raise ValueError("No asset rows were found under the headers.")
    return {"rows": rows, "unmapped": [label for label, name in zip(labels, names) if label and not name]}


def _base_template(data):
    if data.get("fixedTemplate") == 1:
        return data
    old_fields = data.get("fields") or [{"key": key, "name": key} for key in data["columns"]]
    known = {key.casefold(): key for key in CORE} | {label.casefold(): key for key, label in WORKBOOK_LABELS.items()}
    legacy = {}
    matches = {}
    for field in old_fields:
        key = field["key"]
        if key in CORE:
            continue
        standard = known.get(key.casefold()) or known.get(field["name"].casefold())
        if standard:
            matches[key] = standard
        legacy[key] = {"key": key, "name": field["name"] + (" (previous)" if standard and standard != "MA_Vendor" else ""), "hidden": True}
    def migrate_assets(rows):
        updated = []
        for asset in rows:
            values = dict(asset["values"])
            for old, standard in matches.items():
                if values.get(old) and not values.get(standard):
                    values[standard] = values[old]
            if "Cisco profile" in values:
                profile = values["Cisco profile"]
                values["Cisco profile"] = LEGACY_IOS.get(profile, profile)
            updated.append(asset | {"values": values})
        return updated
    values = {"columns": CORE, "fields": [{"key": key, "name": name, "hidden": False} for key, name in WORKBOOK_LABELS.items()] + list(legacy.values()),
              "assets": migrate_assets(data["assets"]), "deleted": migrate_assets(data.get("deleted", [])), "fixedTemplate": 1}
    return data | values


def migrate(data):
    data = _base_template(data)
    # Old custom fields can have a generated key. Match only the retired labels
    # and never remove Site (Location(Eng)) or Location(Thai).
    retired = {"Location", "ฟหกฟหกฟหก"}
    extras = []
    vendor_keys = []
    for field in data["fields"]:
        key = field["key"]
        if key in CORE:
            continue
        label = field["name"].strip().casefold()
        if key.casefold() in {"location", "ฟหกฟหกฟหก"} or label in {"location", "ฟหกฟหกฟหก"}:
            retired.add(key)
        elif label == "ma_vendor" or (key.casefold() == "ma_vendor" and label != "ma_vendor (previous)"):
            vendor_keys.append(key)
        else:
            extras.append(field)
    fields = [{"key": key, "name": label, "hidden": False} for key, label in WORKBOOK_LABELS.items()]
    rows = data["assets"] + data.get("deleted", [])
    for key in vendor_keys:
        conflict = False
        for item in rows:
            values = item["values"]
            if values.get(key):
                if not values.get("MA_Vendor"):
                    values["MA_Vendor"] = values[key]
                elif values[key] != values["MA_Vendor"]:
                    conflict = True
        if conflict:
            extras.append({"key": key, "name": "MA_Vendor (previous)", "hidden": True})
        else:
            retired.add(key)
    if not vendor_keys and data["columns"] == CORE and data["fields"] == fields + extras and not any(
            not retired.isdisjoint(item["values"]) for item in rows):
        return data
    for item in rows:
        for key in retired:
            item["values"].pop(key, None)
    return data | {"columns": list(CORE), "fields": fields + extras}


def selected_rows(rows, ids):
    if not isinstance(ids, list) or not 1 <= len(ids) <= LIMIT or any(not isinstance(key, str) for key in ids):
        raise ValueError("Select at least one valid asset.")
    keys = set(ids)
    selected = [item for item in rows if item["id"] in keys]
    if len(selected) != len(keys):
        raise ValueError("Some selected assets are missing. Refresh and review your selection.")
    return selected


def change_entry(kind, item, stamp, before, after, via="Asset Inventory"):
    values = item["values"]
    return {"id": uuid.uuid4().hex, "asset": item["id"], "kind": kind, "at": stamp,
            "label": values.get("Hostname") or values.get("Serial") or "Unnamed asset",
            "company": values.get("Company", ""), "site": values.get("Site", ""),
            "ip": values.get("IP Address", ""), "via": via, "before": before, "after": after}


class CollectionHistory:
    def __init__(self, file):
        self.file = file
        file.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(file)) as db, db:
            for table in ("last_collection", "last_collection_skip"):
                db.execute(f"""CREATE TABLE IF NOT EXISTS {table} (
                    asset_id TEXT PRIMARY KEY, ip TEXT NOT NULL, result TEXT NOT NULL, measured TEXT NOT NULL
                )""")

                # Older versions use explicit column lists and can still read this table.
                if not any(col[1] == "detail" for col in db.execute(f"PRAGMA table_info({table})")):
                    db.execute(f"ALTER TABLE {table} ADD COLUMN detail TEXT NOT NULL DEFAULT ''")

    def record(self, assets, ip, status, measured, detail=""):
        table = "last_collection_skip" if status == "Skipped" else "last_collection"
        with closing(sqlite3.connect(self.file)) as db, db:
            db.executemany(f"""INSERT INTO {table} (asset_id, ip, result, measured, detail) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET ip=excluded.ip, result=excluded.result, measured=excluded.measured, detail=excluded.detail""",
                ((asset_id, ip, status, measured, detail[:512]) for asset_id in assets))

    def all(self, *, skipped=False):
        table = "last_collection_skip" if skipped else "last_collection"
        with closing(sqlite3.connect(self.file)) as db:
            return {asset_id: {"ip": ip, "status": status, "time": measured, "detail": detail}
                    for asset_id, ip, status, measured, detail in db.execute(f"SELECT asset_id, ip, result, measured, detail FROM {table}")}


class Inventory:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()
        source = self.path.read_bytes() if self.path.exists() else None
        if source is not None:
            self.data = json.loads(source.decode("utf-8"))
        else:
            columns = BASE + ["Room", "MA Expiry"]
            self.data = {"revision": 0, "name": "Network assets", "columns": columns,
                         "assets": [row(dict(zip(columns, values)), demo=True) for values in SAMPLES]}
        original = self.data
        self.data = migrate(original)
        if "changes" not in self.data:
            self.data["changes"] = [change_entry("Deleted", item, item.get("deletedAt", ""), item["values"], {})
                                    for item in self.data.get("deleted", [])]
        if source is not None and self.data is not original:
            self.backup(source, "0.9.2")
            self._save(self.data, source)
        self.preview = None

    def backup(self, source, reason):
        directory = self.path.parent / "InventoryBackups"
        directory.mkdir(parents=True, exist_ok=True)
        backup = directory / f"assets-before-{reason}-{uuid.uuid4().hex}.json"
        with backup.open("xb") as f:
            f.write(source)
            f.flush()
            os.fsync(f.fileno())
        if backup.read_bytes() != source:
            raise OSError("Could not verify the inventory backup.")

    def _save(self, data, expected=None):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        file = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=self.path.parent, delete=False)
        staged = Path(file.name)
        try:
            with file:
                json.dump(data, file, ensure_ascii=False, separators=(",", ":"))
                file.flush()
                os.fsync(file.fileno())
            if expected is not None and self.path.read_bytes() != expected:
                raise ValueError("Inventory changed during the update. Restart and try again.")
            os.replace(staged, self.path)
        finally:
            staged.unlink(missing_ok=True)

    def get(self):
        with self.lock:
            return self.data

    def change_page(self, request):
        inventory = self.get()
        changes = inventory["changes"]
        if identifier := request.get("id"):
            match = next((item for item in changes if item["id"] == identifier), None)
            if match is None:
                raise ValueError("The change is no longer available.")
            return match
        field = request.get("sort")
        field = field if field in {"at", "label", "ip", "kind", "via"} else "at"
        kind = request.get("kind", "")
        query = str(request.get("query", "")).strip().casefold()
        page, size = request.get("page", 0), request.get("size", 20)
        if type(page) is not int or page < 0 or size not in {20, 50, 100}:
            raise ValueError("Choose a valid history page.")
        since, until = request.get("since", ""), request.get("until", "")
        if since and until and since > until:
            raise ValueError("Choose an end date on or after the start date.")
        locations = {a["id"]: a["values"] for group in ("assets", "deleted") for a in inventory[group]}
        options = {key: set() for key in ("via", "company", "site")}
        rows = []
        for change in changes:
            # Old events only retained the fields that changed.
            values = locations.get(change["asset"], {})
            item = dict(change)
            for key, column in (("company", "Company"), ("site", "Site")):
                item.setdefault(key, change["after"].get(column, change["before"].get(column, values.get(column, ""))))
            for key in options:
                if item[key]:
                    options[key].add(item[key])
            if kind and item["kind"] != kind or any(request.get(k) and item[k] != request[k] for k in options):
                continue
            if since or until:
                try:
                    day = datetime.fromisoformat(item["at"].replace("Z", "+00:00")).astimezone().date().isoformat()
                except (ValueError, OverflowError, OSError):
                    continue
                if (since and day < since) or (until and day > until):
                    continue
            if not query or query in " ".join(item[k] for k in ("label", "ip", "kind", "via", "site", "company")).casefold():
                rows.append(item)
        rows.sort(key=lambda item: (item[field].casefold(), item["at"], item["id"]), reverse=request.get("descending") is not False)
        page = min(page, max(0, (len(rows) - 1) // size))
        start = page * size
        counts = defaultdict(int)
        for item in changes:
            counts[item["kind"]] += 1
        return {"options": {k: sorted(v, key=str.casefold) for k, v in options.items()},
                "counts": counts, "total": len(rows), "page": page, "rows": [
            {key: value for key, value in item.items() if key not in {"before", "after"}} |
            {"fields": len(item["before"].keys() | item["after"].keys())} for item in rows[start:start + size]
        ]}

    def targets(self, request):
        data = self.get()
        if "revision" in request and request["revision"] != data["revision"]:
            raise ValueError("Inventory changed. Review the target scope again.")
        ids = request.get("ids")
        if ids is None:
            return data["assets"]
        if not isinstance(ids, list) or len(ids) > LIMIT or any(not isinstance(key, str) for key in ids):
            raise ValueError("Invalid asset selection.")
        selected = set(ids)
        return [item for item in data["assets"] if item["id"] in selected]

    def import_preview(self, content, name):
        data = self.get()
        keys = [field["key"] for field in data["fields"]]
        preview = read_book(name, content, keys, {field["key"]: field["name"] for field in data["fields"]})
        incoming = [row(item["values"]) | {"source": item["source"]} for item in preview["rows"]]
        counts = {item["id"] for group in duplicates(data["assets"] + incoming) for item in group}
        rows = [item | {"duplicate": item["id"] in counts} for item in incoming]
        with self.lock:
            if data is not self.data:
                raise ValueError("Inventory changed during preview. Select the workbook again.")
            token = uuid.uuid4().hex
            self.preview = (token, data["revision"], {item["id"]: item for item in incoming})
        return {"rows": rows, "token": token, "unmapped": preview["unmapped"]}

    def mutate(self, action, request, via="Asset Inventory"):
        with self.lock:
            data = self.data
            if request.get("revision") != data["revision"]:
                raise ValueError("Inventory changed in another tab. Refresh and review your selection.")
            assets = data["assets"]
            columns = data["columns"]
            fields = data["fields"]
            deleted = data["deleted"]
            name = data["name"]
            changes = list(data["changes"])
            stamp = datetime.now(timezone.utc).isoformat()
            if action == "_review_batch" and via == "Config Analysis":
                edits = request["edits"]
                assets = list(assets)
                for index, original in enumerate(assets):
                    if original["id"] in edits:
                        delta = get_values(edits[original["id"]], list(edits[original["id"]]))
                        item = original | {"values": original["values"] | delta, "infoUpdated": stamp}
                        before = {field: original["values"].get(field, "") for field in delta}
                        changes.append(change_entry("Updated", item, stamp, before, delta, via))
                        assets[index] = item
                for addition in request["additions"]:
                    values = get_values(addition, list(addition))
                    item = row(values) | {"infoUpdated": stamp}
                    assets.append(item)
                    changes.append(change_entry("Added", item, stamp, {}, values, via))
                if not edits and not request["additions"]:
                    raise ValueError("Choose at least one change.")
            elif action == "asset":
                incoming = request["values"]
                if not isinstance(incoming, dict):
                    raise ValueError("Invalid asset fields.")
                values = get_values(incoming, [field["key"] for field in fields if field["key"] in incoming])
                key = request.get("id")
                if key and not any(item["id"] == key for item in assets):
                    raise ValueError("The asset no longer exists.")
                if key:
                    original = next(item for item in assets if item["id"] == key)
                    delta = {field: value for field, value in values.items() if value != original["values"].get(field, "")}
                    if delta:
                        item = original | {"values": original["values"] | delta, "infoUpdated": stamp}
                        before = {field: original["values"].get(field, "") for field in delta}
                        changes.append(change_entry("Updated", item, stamp, before, delta, via))
                        assets = [item if candidate["id"] == key else candidate for candidate in assets]
                else:
                    item = row(values) | {"infoUpdated": stamp}
                    assets = assets + [item]
                    changes.append(change_entry("Added", item, stamp, {}, values, via))
            elif action in {"delete", "restore", "purge"}:
                source = assets if action == "delete" else deleted
                selected = selected_rows(source, request.get("ids"))
                ids = {item["id"] for item in selected}
                remaining = [item for item in source if item["id"] not in ids]
                if action == "delete":
                    if len(deleted) + len(selected) > LIMIT:
                        raise ValueError("Deleted assets is full. Review it before moving more assets.")
                    deleted = deleted + [item | {"deletedAt": stamp} for item in selected]
                    assets = remaining
                    changes.extend(change_entry("Deleted", item, stamp, item["values"], {}) for item in selected)
                else:
                    deleted = remaining
                    if action == "restore":
                        assets = assets + [{key: value for key, value in item.items() if key != "deletedAt"} |
                                           {"infoUpdated": stamp} for item in selected]
                        changes.extend(change_entry("Restored", item, stamp, {}, item["values"]) for item in selected)
                    else:
                        changes = [item for item in changes if item["asset"] not in ids]
            elif action == "import":
                if not self.preview or self.preview[:2] != (request["token"], data["revision"]):
                    raise ValueError("This import preview expired. Select the workbook again.")
                lookup = self.preview[2]
                excluded = set(request["excluded"])
                addition = [item for key, item in lookup.items() if key not in excluded]
                if not addition:
                    raise ValueError("Select at least one row to import.")
                imported = [{key: item[key] for key in ("id", "values", "demo")} | {"infoUpdated": stamp} for item in addition]
                assets = assets + imported
                changes.extend(change_entry("Added", item, stamp, {}, item["values"], "Workbook import") for item in imported)
            else:
                raise ValueError("Unknown operation.")
            if len(assets) > LIMIT:
                raise ValueError(f"The preview supports up to {LIMIT:,} assets.")
            updated = data | {"revision": data["revision"] + 1, "name": name, "columns": columns, "fields": fields,
                              "assets": assets, "deleted": deleted, "changes": changes, "inventorySchema": 2}
            self._save(updated)
            self.data, self.preview = updated, None
            return updated
