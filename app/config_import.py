"""Session-scoped previews and recoverable inventory + snapshot commits."""
import base64
from collections import defaultdict
from contextlib import closing
from datetime import datetime,timezone
import json
import os
import re
import secrets
import threading
import time
from uuid import uuid4

from backup_parser import parse_file, combine, describe, valid_stamp, IP
from captures import atomic_write
from inventory import change_entry, get_values, row, LIMIT, WORKBOOK_LABELS
from inventory_review import ip_option
from protected_backup import encode_import

MAX_TOTAL = 160 * 1024**2
KEYS = (IP, "Serial", "Hostname")


def recover(inventory, library):
    """Resolve an interrupted add against the marker inside the atomically replaced inventory."""
    if not library.index.exists():
        return
    with closing(library.connect()) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='imported_snapshots'").fetchone():
            return
        with db:
            for token, in db.execute("SELECT DISTINCT pending FROM imported_snapshots WHERE pending IS NOT NULL").fetchall():
                if token == inventory.data.get("lastConfigImport"):
                    db.execute("UPDATE imported_snapshots SET pending=NULL WHERE pending=?", (token,))
                else:
                    undo(db,library,token)


def undo(db, library, token):
    for identifier, in db.execute("SELECT snapshot FROM imported_snapshots WHERE pending=?", (token,)).fetchall():
        if not re.fullmatch("[0-9a-f]{32}",identifier):
            raise ValueError("Invalid snapshot identifier.")
        db.execute("DELETE FROM snapshot_assets WHERE snapshot=?", (identifier,))
        db.execute("DELETE FROM snapshots WHERE id=?", (identifier,))
        (library.root/(identifier+".json")).unlink(missing_ok=True)


def persist(inventory, library, updated, operations):
    # The DB journal distinguishes an interrupted write from a complete batch after restart.
    token = updated["lastConfigImport"]
    library.root.mkdir(parents=True,exist_ok=True)
    inventory.path.parent.mkdir(parents=True,exist_ok=True)
    with closing(library.connect()) as db:
        with db:
            for target,identifier,capture,driver in operations:
                epoch = datetime.fromisoformat(capture["capturedAt"]).timestamp()
                # Keep backups of unknown age behind any dated evidence, newest import first.
                if not capture["timeKnown"]:
                    epoch -= 10**11
                db.execute("INSERT INTO snapshots VALUES (?,?,?,?,?,?)",
                           (identifier,capture["hostname"],capture["address"],capture["capturedAt"],epoch,driver))
                db.execute("INSERT INTO snapshot_assets VALUES (?,?)",(target,identifier))
                db.execute("INSERT INTO imported_snapshots VALUES (?,?,?,?,?)",
                           (identifier,capture["importedAt"],capture["timeKnown"],capture["partial"],token))
        try:
            for _,identifier,capture,_ in operations:
                with (library.root/(identifier+".json")).open("xb") as f:
                    f.write(encode_import(capture))
                    f.flush()
                    os.fsync(f.fileno())
            atomic_write(inventory.path.parent,inventory.path.name,json.dumps(updated,ensure_ascii=False,separators=(",",":")),True)
        except BaseException:
            with db:
                undo(db,library,token)
            raise
        inventory.data,inventory.preview = updated,None
        with db:
            db.execute("UPDATE imported_snapshots SET pending=NULL WHERE pending=?",(token,))


def prepare(state, captures, items):
    if not isinstance(items,list) or not 1<=len(items)<=1000:
        raise ValueError("Select one or more parsed backups.")
    index = {a["id"]:a for a in state["assets"]}
    peers = defaultdict(set)
    for a in index.values():
        for k in KEYS:
            v = a["values"].get(k,"").strip().casefold()
            if v:
                peers[k,v].add(a["id"])
    stamp = datetime.now(timezone.utc).isoformat()
    seen, targets, changes, ops, summary = set(),set(),[],[],[]
    for request in items:
        key, target = request["key"], request["target"]
        if key not in captures or key in seen:
            raise ValueError("Review the selected backups again.")
        seen.add(key)
        capture = captures[key]
        existing = index.get(target)
        if target!="new" and (not existing or existing.get("demo") or target in targets):
            raise ValueError("Choose a distinct active inventory row for each backup.")
        old = existing["values"] if existing else {}
        selected = request["values"]
        if not isinstance(selected,dict) or not selected.keys()<=WORKBOOK_LABELS.keys():
            raise ValueError("Review the selected fields again.")
        values = get_values(selected,list(selected)) if selected else {}
        merged = old | values
        ip=merged.get(IP,"")
        if not ip_option(ip,"") or "/" in ip:
            raise ValueError("Choose or enter a valid management IPv4 address.")
        if any(re.search(r"[\x00-\x1f]",value) for value in values.values()):
            raise ValueError("Values must be a single line.")
        if not existing and not merged.get("Hostname"):
            raise ValueError("Enter a hostname for each new asset.")
        member=request.get("member","")
        suggestions=describe(capture,member)
        if len(suggestions["members"])>1 and not member:
            raise ValueError("Choose the stack member before saving.")
        if member and (serial:=merged.get("Serial")) and serial.casefold()!=suggestions["choices"]["Serial"][0]["value"].casefold():
            raise ValueError("Chosen stack member and final Serial_Number do not match.")
        if merged.get("Serial") and (udi:=re.search(r"\bSN:\s*([^,]+)",merged.get("Cisco_UDI",""),re.I)):
            if ("Serial" in values or "Cisco_UDI" in values) and merged["Serial"].casefold()!=udi[1].strip().casefold():
                raise ValueError("Serial_Number and Cisco_UDI do not match. Review both fields.")
        when=request.get("stamp","")
        if when and not valid_stamp(when):
            raise ValueError("Choose a valid capture time that is not in the future.")
        when=valid_stamp(when)
        conflicts=list(suggestions["warnings"])
        for k in KEYS:
            val=merged.get(k,"").strip().casefold()
            if val and peers[k,val]-{target}:
                conflicts.append(WORKBOOK_LABELS[k]+" also appears on another row.")
            if k in (IP,"Serial"):
                observed=suggestions["choices"].get(k,[])
                if observed and (k!="IP Address" or capture["address"]) and val and val!=observed[0]["value"].casefold():
                    conflicts.append(WORKBOOK_LABELS[k]+" differs from the backup.")
                if old.get(k) and val!=old[k].strip().casefold():
                    conflicts.append("Existing "+WORKBOOK_LABELS[k]+" will change.")
        delta={k:v for k,v in values.items() if old.get(k,"")!=v}
        asset=existing or row(merged)
        target=asset["id"]
        if delta:
            asset=asset | {"values":merged,"infoUpdated":stamp}
            changes.append(change_entry("Updated" if existing else "Added",asset,stamp,
                           {k:old.get(k,"") for k in delta} if existing else {},delta,"Config Import"))
        index[target]=asset
        targets.add(target)
        for k in KEYS:
            if merged.get(k):
                peers[k,merged[k].strip().casefold()].add(target)
        actual=suggestions["choices"].get("Hostname",[{}])[0]
        host=actual.get("value") if not actual.get("suggested") else ""
        imported={"hostname":host or merged.get("Hostname") or ip,"address":ip,
                  "capturedAt":when or stamp,"importedAt":stamp,"timeKnown":bool(when),
                  "protocol":"Imported","partial":suggestions["partial"],"files":capture["files"],
                  "importSummary":suggestions["importSummary"],
                  "member":member,"backupAddress":capture["address"],"commands":capture["commands"]}
        driver="cisco_xe" if suggestions["choices"].get("Cisco profile",[{}])[0].get("value")=="IOS-XE" else "cisco_ios"
        identifier=uuid4().hex
        ops.append((target,identifier,imported,driver))
        summary.append({"asset":target,"id":identifier,"ip":ip,"host":merged.get("Hostname",""),
                       "kind":"Add" if not existing else "Update" if delta else "Snapshot only",
                       "fields":{k:[old.get(k,""),v] for k,v in delta.items()},"warnings":conflicts})
    if len(index)>LIMIT:
        raise ValueError("This batch would exceed the inventory limit.")
    return state | {"assets":list(index.values()),"changes":state["changes"]+changes,
                    "revision":state["revision"]+1,"lastConfigImport":uuid4().hex},ops,summary


class ConfigImports:
    def __init__(self,inventory,library):
        self.inventory,self.library=inventory,library
        self.lock=threading.Lock()
        self.clear()
        recover(inventory,library)

    def clear(self):
        self.token,self.parts,self.captures,self.plan="",[],{},None
        self.size=0

    def action(self,action,data):
        with self.lock:
            if action=="start":
                self.clear()
                self.revision=self.inventory.get()["revision"]
                if data.get("revision")!=self.revision:
                    raise ValueError("Inventory changed. Reload before importing.")
                self.token=secrets.token_hex(16)
                self.touched=time.monotonic()
                return {"token":self.token}
            if not self.token or data.get("token")!=self.token or time.monotonic()-self.touched>3600:
                raise ValueError("This preview expired. Select the files again.")
            self.touched=time.monotonic()
            if action=="cancel":
                self.clear()
                return {}
            if action=="file":
                if self.captures or len(self.parts)>=1000:
                    raise ValueError("Start a new batch of up to 1,000 files.")
                content=base64.b64decode(data["content"],validate=True)
                if len(content)>5*1024**2 or self.size+len(content)>MAX_TOTAL:
                    raise ValueError("Limit each file to 5 MiB and each batch to 160 MiB.")
                self.size+=len(content)
                self.parts.append(parse_file(data["name"],content))
                return {}
            if action=="preview":
                if self.captures:
                    raise ValueError("Start a new preview.")
                mode=data.get("mode")
                groups=defaultdict(list)
                for i,part in enumerate(self.parts):
                    k=part["group"].casefold() if mode=="auto" else "together" if mode=="single" else ""
                    groups[k or i].append(part)
                results=[]
                for i,parts in enumerate(groups.values()):
                    try:
                        capture=combine(parts)
                        info=describe(capture)
                        self.captures[str(i)]=capture
                        results.append(info | {"key":str(i)})
                    except ValueError as error:
                        results.append({"files":[p["name"] for p in parts],"error":str(error)})
                self.parts=[]
                return {"results":results}
            if action=="member":
                return describe(self.captures[data["key"]],data.get("member"))
            with self.inventory.lock:
                state=self.inventory.data
                if state["revision"]!=self.revision:
                    raise ValueError("Inventory changed. Reopen Import from Config to review current values.")
                if action=="review":
                    self.plan=None
                    updated,ops,summary=prepare(state,self.captures,data["items"])
                    review=secrets.token_hex(16)
                    self.plan=(review,updated,ops,any(r["warnings"] for r in summary))
                    return {"review":review,"summary":summary}
                if action=="apply" and self.plan and data.get("review")==self.plan[0]:
                    _,updated,ops,conflict=self.plan
                    if conflict and data.get("acknowledged") is not True:
                        raise ValueError("Confirm the flagged differences before saving.")
                    persist(self.inventory,self.library,updated,ops)
                    self.clear()
                    return {"inventory":updated | {"changes":[]},"saved":self.library.saved_assets()}
            raise ValueError("Review the selected changes before saving.")
