"""Exercise upgrade compatibility and seed isolated desktop UI checks without any network jobs."""
import sys, os, sqlite3, tempfile
from pathlib import Path
from contextlib import closing

build = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(build / "Portable/Application"))
from inventory import row, change_entry, CollectionHistory
from app import Server
from network import preview_targets


def prepare(root):
    old = root / "old.sqlite3"
    with closing(sqlite3.connect(old)) as db, db:
        db.execute("CREATE TABLE last_collection (asset_id TEXT PRIMARY KEY, ip TEXT, result TEXT, measured TEXT)")
        db.execute("INSERT INTO last_collection VALUES ('old','127.0.0.1','Failed','time')")
    assert CollectionHistory(old).all()["old"]["detail"] == ""
    with Server(0, root / "assets.json", "nodeledger") as s:
        data = s.inventory.get()
        devices = [row({"Hostname":"Lab-"+str(i),"Site":site,"Company":"OR" if i < 3 else "PTT",
                        "IP Address":ip,"Model":"C9300","Device_Type":"Switch"})
                   for i,(site,ip) in enumerate([("HQ","127.0.0.1"),("HQ","127.0.0.1"),
                        ("West",""),("North","192.0.2.4"),("East","127.0.0.2")])]
        data["assets"] = devices
        first = devices[0]
        stamp = "2026-12-20T12:30:00+00:00"
        data["changes"] = [change_entry("Added", d, stamp, {}, d["values"], "Workbook import") for d in devices]
        data["changes"].append(change_entry("Updated", first, "2026-12-23T12:30:00+00:00",
                                             {"Hostname":"Old"}, {"Hostname":"Lab-0"}, "Config Analysis"))
        del data["changes"][1]["company"]
        del data["changes"][1]["site"]
        s.inventory._save(data)
        package = dict(ids=[d["id"] for d in devices], revision=data["revision"])
        stats = s.post("/api/target-summary", package)
        assert stats["ready"] == 2 and stats["duplicates"] == stats["repeated"] == 1
        assert stats["skips"] == {"IP address missing":1,"Unicast device address required":1}
        assert preview_targets([first] * 1000)["repeated"] == 999
        assert preview_targets([row({"IP Address":"127.0.%d.%d" % divmod(i,256)}) for i in range(1,1001)])["ready"] == 1000
        assert not s.jobs.latest
        filters = dict(since="2026-12-19",until="2026-12-21",company="OR",site="HQ",via="Workbook import")
        query = s.post("/api/data-changes", filters)
        assert query["total"] == 2 and "Config Analysis" in query["options"]["via"]
        assert not s.post("/api/data-changes", filters | dict(company="PTT"))["total"]
        try:
            s.post("/api/data-changes", dict(since="2026-12-21",until="2026-12-19"))
            raise AssertionError("Reversed time range accepted")
        except ValueError:
            pass
        s.collection_history.record([first["id"]], "127.0.0.1", "Failed", stamp, "Connection timed out")
        assert CollectionHistory(s.collection_history.file).all()[first["id"]]["detail"] == "Connection timed out"
        s.capture_library.store(dict(capturedAt=stamp,hostname="Lab-0",address="127.0.0.1",protocol="SSH",
            commands=[dict(command="show version",output="Cisco C9300 processor"),
                      dict(command="show cdp neighbors detail",output="Device ID: Lab-4\nIP address: 127.0.0.2\nPlatform: WS-C2960, Capabilities: Switch\nInterface: Gi1/0/1, Port ID (outgoing port): Gi1/0/2")]),[first["id"]],"cisco_xe")
    print("PASS scope preview, history, legacy SQLite migration, saved reason and offline fixtures")


if "--fixture" in sys.argv:
    root = Path(os.environ["NODELEDGER_TEST_PROFILE"]).resolve()
    assert root.parent == Path(tempfile.gettempdir()).resolve() and root.name.startswith("AssetStucked-098-qa-")
    assert not (root / "assets.json").exists()
    prepare(root)
else:
    with tempfile.TemporaryDirectory() as tmp:
        prepare(Path(tmp))
