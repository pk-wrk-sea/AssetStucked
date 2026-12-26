"""Selection-scoped serial review. Only the confirmed server-side plan is writable."""
from datetime import datetime, timezone
import json
import secrets
from inventory import LIMIT, change_entry, duplicates, selected_rows


def epoch(value):
    try:
        return datetime.fromisoformat(value).timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return 0


def differences(ordered, fields):
    # First nonblank value wins in the chosen order. Ignore row numbering.
    keep = ordered[0]["values"]
    fill, conflicts = {}, []
    for key in fields:
        if key in {"No", "Serial"}:
            continue
        values = {item["values"].get(key, "").strip() for item in ordered}
        values.discard("")
        if len(values) > 1:
            conflicts.append(key)
        if values and not keep.get(key, "").strip():
            fill[key] = next(item["values"][key] for item in ordered if item["values"].get(key, "").strip())
    return fill, conflicts


class DuplicateManager:
    def __init__(self, inventory, library, collections, pings):
        self.inventory, self.library = inventory, library
        self.collections, self.pings = collections, pings
        self.preview = self.review = None

    def action(self, operation, request):
        with self.inventory.lock:
            data = self.inventory.data
            if request.get("revision") != data["revision"]:
                raise ValueError("Inventory changed. Refresh and check duplicates again.")
            if operation == "preview":
                return self.prepare(data, request)
            if operation == "review":
                return self.plan(data, request)
            if operation == "apply":
                return self.commit(data, request)
            raise ValueError("Unknown duplicate action.")

    def prepare(self, data, request):
        self.preview = self.review = None
        rows = selected_rows(data["assets"], request.get("ids"))
        groups = duplicates(rows)
        if not groups:
            return {"groups": []}
        imported = {}
        for index, entry in enumerate(data["changes"]):
            if entry["via"] in {"Workbook import", "Config Import"} and entry["kind"] in {"Added", "Updated"}:
                key = entry["asset"]
                stamp = entry["at"]
                imported[key] = max(imported.get(key, (0, -1, "")), (epoch(stamp), index, stamp))
        saved = {(item["asset"], item["address"]) for item in self.library.saved_assets()}
        collected = self.collections.all()
        ping = self.pings.matching_assets(rows)
        fields = [f["key"] for f in data["fields"]]
        facts, ranks, recent, positions = {}, {}, {}, {}
        for i, row in enumerate(rows):
            key, values = row["id"], row["values"]
            ip = values.get("IP Address", "").strip()
            last = collected.get(key, {})
            config = (key, ip) in saved or (last.get("status") == "Collected" and last.get("ip") == ip)
            reply = ping.get(key, {}).get("status") == "Reply received"
            full = sum(bool(values.get(k, "").strip()) for k in fields if k != "No")
            when, order, stamp = imported.get(key, (0, -1, ""))
            facts[key] = dict(config=config, reply=reply, fields=full, imported=stamp)
            ranks[key] = (config, full, reply, epoch(row.get("infoUpdated")), -i)
            recent[key] = (when, order, ranks[key])
            positions[key] = row
        result = []
        for group in groups:
            keys = [r["id"] for r in group]
            result.append(dict(best=sorted(keys, key=ranks.get, reverse=True),
                               latest=sorted(keys, key=recent.get, reverse=True),
                               conflicts=differences(group, fields)[1]))
        token = secrets.token_hex(16)
        self.preview = (token, data, result, positions, fields)
        return {"token": token, "groups": result, "facts": facts}

    def plan(self, data, request):
        self.review = None
        if not self.preview or self.preview[0] != request.get("token") or self.preview[1] is not data:
            raise ValueError("Check duplicates again before reviewing.")
        _, _, groups, positions, fields = self.preview
        strategy, choices = request.get("strategy"), request.get("choices")
        if strategy not in ("best", "latest") or not isinstance(choices, list) or not 1 <= len(choices) <= len(groups):
            raise ValueError("Choose a strategy and at least one duplicate group.")
        seen, plans, count = set(), [], 0
        for choice in choices:
            index, kept, removed = choice["group"], choice["keep"], choice["remove"]
            if type(index) is not int or not 0 <= index < len(groups) or index in seen:
                raise ValueError("Invalid duplicate group.")
            seen.add(index)
            order = groups[index][strategy]
            if (kept not in order or not isinstance(removed, list) or not 1 <= len(removed) < len(order)
                    or len(set(removed)) != len(removed) or kept in removed or not set(removed).issubset(order)):
                raise ValueError("Keep one asset in each selected group. Check the marked rows.")
            ids = set(removed)
            ordered = [key for key in order if key in ids]
            fill, conflicts = differences([positions[k] for k in [kept, *ordered]], fields)
            count += len(ordered)
            plans.append(dict(group=index, keep=kept, remove=ordered, fill=fill, conflicts=conflicts))
        if len(data["deleted"]) + count > LIMIT:
            raise ValueError("Deleted assets is full. Review the archive before moving more assets.")
        token = secrets.token_hex(16)
        self.review = (token, data, plans)
        return {"token": token, "groups": plans, "count": count}

    def commit(self, data, request):
        if not self.review or self.review[0] != request.get("token") or self.review[1] is not data:
            raise ValueError("Review the changes again before applying.")
        plans = self.review[2]
        removed = {k: p["keep"] for p in plans for k in p["remove"]}
        fills = {p["keep"]: p["fill"] for p in plans if p["fill"]}
        active, deleted, changes = [], list(data["deleted"]), list(data["changes"])
        stamp = datetime.now(timezone.utc).isoformat()
        for item in data["assets"]:
            key, values = item["id"], item["values"]
            if key in removed:
                deleted.append(item | {"deletedAt": stamp})
                changes.append(change_entry("Duplicate Removed", item, stamp, values, {}, "Duplicate Manager")
                               | {"keptAsset": removed[key]})
                continue
            if key in fills:
                delta = fills[key]
                before = {k: values.get(k, "") for k in delta}
                if any(v.strip() for v in before.values()):
                    raise ValueError("A field changed. Check duplicates again.")
                item = item | {"infoUpdated": stamp, "values": values | delta}
                changes.append(change_entry("Updated", item, stamp, before, delta, "Duplicate Manager"))
            active.append(item)
        updated = data | dict(assets=active, deleted=deleted, changes=changes,
                              revision=data["revision"] + 1, inventorySchema=2)
        inv = self.inventory
        source = inv.path.read_bytes() if inv.path.exists() else None
        if source is not None and json.loads(source) != data:
            raise ValueError("Inventory changed on disk. Restart and review duplicates again.")
        if source is None and data["revision"]:
            raise ValueError("The inventory file is missing. Restart before continuing.")
        inv.backup(source if source is not None else json.dumps(data).encode(), "duplicates")
        inv._save(updated, source)
        inv.data, inv.preview = updated, None
        self.review = self.preview = None
        return updated | {"changes": []}
