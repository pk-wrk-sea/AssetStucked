"""Start AssetStucked on this Windows computer. Requests stay on loopback."""
import argparse
import base64
import binascii
import json
import os
import secrets
import sqlite3
import subprocess
import sys
import threading
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import urlopen

from openpyxl.utils.exceptions import InvalidFileException

from insights import Insights
from duplicate_manager import DuplicateManager
from device_roles import RoleAnalysis
from analysis_defaults import DEFAULT_COMMANDS
from captures import CaptureLibrary, export_captures
from config_analysis import commands, compare, overview, raw_page
from config_import import ConfigImports
from inventory import CollectionHistory, Inventory, WORKBOOK_LABELS, export_book, selected_rows
from inventory_review import inventory_review, selected_updates
from profile_data import CollectorPreferences, PingHistory
from routing_evidence import gateway_interface, management_gateway
from network import CREATE_HIDDEN, Jobs, target, preview_targets
from site_topology import site_diagram, all_diagram
from ssh_settings import KEX_ALGORITHMS, SshHostKeys

HERE = Path(__file__).resolve().parent
MAX_BODY = 8 * 1024**2
MAX_FILE = 5 * 1024**2
WEB = {"/display.js": ("display.js", "text/javascript; charset=utf-8"),
       "/signal.svg": ("signal.svg", "image/svg+xml"),
       "/device_roles.js": ("device_roles.js", "text/javascript; charset=utf-8"),
       "/duplicates.js": ("duplicates.js", "text/javascript; charset=utf-8"),
       "/insights.js": ("insights.js", "text/javascript; charset=utf-8"),
       "/studio.css": ("studio.css", "text/css; charset=utf-8"),
       "/": ("index.html", "text/html; charset=utf-8"), "/style.css": ("style.css", "text/css; charset=utf-8"),
       "/workspace-theme.js": ("workspace-theme.js", "text/javascript; charset=utf-8"),
       "/ui.js": ("ui.js", "text/javascript; charset=utf-8"),
       "/scroll_state.js": ("scroll_state.js", "text/javascript; charset=utf-8"),
       "/analysis.js": ("analysis.js", "text/javascript; charset=utf-8"),
       "/config_import.js": ("config_import.js", "text/javascript; charset=utf-8"),
       "/config_import.css": ("config_import.css", "text/css; charset=utf-8"),
       "/collection_dashboard.js": ("collection_dashboard.js", "text/javascript; charset=utf-8"),
       "/all_topology.js": ("all_topology.js", "text/javascript; charset=utf-8"),
       "/topology_layout.js": ("topology_layout.js", "text/javascript; charset=utf-8"),
       "/site_topology.js": ("site_topology.js", "text/javascript; charset=utf-8"),
       "/workspace_profiles.js": ("workspace_profiles.js", "text/javascript; charset=utf-8")}
INVENTORY_MUTATIONS = {f"/api/{name}" for name in ("asset", "delete", "restore", "purge", "import")}
CAPTURE_ROUTES = {f"/api/config/{name}" for name in (
    "devices", "history", "overview", "output", "compare", "export", "inventory-review", "inventory-apply", "site-topology", "all-topology",
)}


def choose_folder(start):
    program = 'import sys, tkinter as tk; from tkinter import filedialog; root=tk.Tk(); root.withdraw(); root.attributes("-topmost",True); print(filedialog.askdirectory(initialdir=sys.argv[1], mustexist=True),flush=True); root.destroy()'
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", program, start], capture_output=True, timeout=180,
                            creationflags=CREATE_HIDDEN, encoding="utf-8")
    if result.returncode:
        raise ValueError("The folder picker is unavailable. Enter a full folder path instead.")
    return result.stdout.strip()


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port, path, brand, version=""):
        super().__init__(("127.0.0.1", port), Handler)
        self.host = f"127.0.0.1:{self.server_port}"
        self.display_name = "AssetStucked"
        self.url = "http://" + self.host
        self.token = secrets.token_urlsafe(32)
        self.inventory = Inventory(path)
        self.host_keys = SshHostKeys(Path(path).with_name("ssh-known-hosts.sqlite3"))
        self.collection_history = CollectionHistory(Path(path).with_name("collection-history.sqlite3"))
        self.capture_library = CaptureLibrary(Path(path).parent)
        self.insights = Insights(self.inventory, self.capture_library)
        self.imports = ConfigImports(self.inventory, self.capture_library)
        self.ping_history = PingHistory(Path(path).with_name("ping-history.sqlite3"))
        self.role_analysis = RoleAnalysis(self.capture_library)
        self.duplicate_manager = DuplicateManager(self.inventory, self.capture_library, self.collection_history, self.ping_history)
        self.collector_preferences = CollectorPreferences(Path(path).parent)
        self.jobs = Jobs(self.host_keys, self.collection_history, self.capture_library, self.ping_history)
        self.write_gate = threading.Lock()
        self.frozen = False
        self.files = {route: ((HERE / name).read_text(encoding="utf-8").replace("__TOKEN__", self.token)
                             .replace("__PRODUCT__", brand).replace("__VERSION__", version).encode("utf-8"), content)
                      for route, (name, content) in WEB.items()}

    def post(self, route, data):
        if route.startswith("/api/duplicates/") or route in INVENTORY_MUTATIONS or route in {
            "/api/device-roles/override", "/api/ping", "/api/collect", "/api/collect-retry", "/api/save", "/api/trust-import",
            "/api/config/export", "/api/config/inventory-apply", "/api/collector-preferences", "/api/config-import/apply", "/api/insights/apply",
        }:
            with self.write_gate:
                if self.frozen:
                    raise ValueError("The app is preparing to close for an update.")
                return self.dispatch(route, data)
        return self.dispatch(route, data)

    def update_gate(self, command):
        with self.write_gate:
            if command == "resume":
                self.frozen = False
                return "ready"
            if self.jobs.active and not self.jobs.active.done:
                return "busy"
            collector = self.jobs.latest.get("collect")
            if collector and collector.unsaved_captures():
                return "captures"
            if self.insights.job: self.insights.job.stopped.set()
            self.frozen = True
            return "ready"

    def dispatch(self, route, data):
        inventory, jobs = self.inventory, self.jobs
        if route.startswith("/api/insights/"):
            return self.insights.action(route.rsplit("/", 1)[1], data)
        if route.startswith("/api/config-import/"):
            try:
                return self.imports.action(route.rsplit("/",1)[1],data)
            except sqlite3.Error as error:
                raise ValueError("The configuration archive could not be updated.") from error
            except (UnicodeError, RecursionError, OverflowError) as error:
                raise ValueError("Invalid backup format or encoding.") from error
        if route in CAPTURE_ROUTES:
            try:
                return self.config_action(route.rsplit("/", 1)[1], data)
            except sqlite3.Error as error:
                raise ValueError("The local configuration archive could not be accessed.") from error
        if route in ("/api/device-roles", "/api/device-roles/export", "/api/device-roles/override"):
            current=inventory.get()
            if current["revision"] != data.get("revision"):
                raise ValueError("Inventory changed. Refresh the inventory first.")
            try:
                if route.endswith("/override"):
                    return self.role_analysis.override(current,data)
                if route.endswith("/export"):
                    return self.role_analysis.export(current,data)
                return self.role_analysis.run(current, data.get("refresh") is True)
            except sqlite3.Error as error:
                raise ValueError("Could not read the configuration archive for role analysis.") from error
        if route == "/api/state":
            current = inventory.get()
            return {"inventory": current | {"changes": []}, "jobs": jobs.view(), "collectionHistory": self.collection_history.all(),
                    "collectionSkips": self.collection_history.all(skipped=True),
                    "savedSnapshots": self.capture_library.saved_assets(),
                    "pingHistory": self.ping_history.matching_assets(current["assets"]),
                    "collectorPreferences": self.collector_preferences.data, "analysisCommands": DEFAULT_COMMANDS,
                    "folder": str(Path.home() / "Documents"), "kex": KEX_ALGORITHMS}
        if route == "/api/collector-preferences":
            return self.collector_preferences.update(data.get("action"), data.get("value"))
        if route.startswith("/api/duplicates/"):
            return self.duplicate_manager.action(route.rsplit("/", 1)[1], data)
        if route == "/api/data-changes":
            return inventory.change_page(data)
        if route in INVENTORY_MUTATIONS:
            return inventory.mutate(route.rsplit("/", 1)[1], data) | {"changes": []}
        if route == "/api/preview":
            content = base64.b64decode(data["data"], validate=True)
            if len(content) > MAX_FILE:
                raise ValueError("Choose a workbook up to 5 MiB.")
            try:
                return inventory.import_preview(content, data["file"])
            except (zipfile.BadZipFile, InvalidFileException, UnicodeError, OSError) as error:
                raise ValueError("Could not read this file as an XLSX or UTF-8 CSV.") from error
        if route == "/api/templates":
            state = inventory.get()
            export_rows = state["assets"] if data.get("filled") is True else []
            if data.get("ids") is not None:
                export_rows = selected_rows(state["assets"], data["ids"])
            return export_book(list(WORKBOOK_LABELS), export_rows, WORKBOOK_LABELS)
        if route == "/api/report":
            if jobs.saved_ping and data.get("id") == jobs.saved_ping["id"] and (saved := self.ping_history.report(data["id"])):
                return export_book(*saved, sheet_title="Ping Results")
            job = jobs.job(data["id"])
            columns, rows = job.report()
            return export_book(columns, rows, sheet_title="Ping Results" if job.kind == "ping" else "Collection Results")
        if route == "/api/target-summary":
            current = inventory.get()
            if data.get("revision") != current["revision"]:
                raise ValueError("Inventory changed. Review targets again.")
            return preview_targets(selected_rows(current["assets"], data.get("ids")))
        if route in {"/api/ping", "/api/collect"}:
            if route == "/api/ping":
                return jobs.start("ping", inventory.targets(data), data)
            state = inventory.get()
            if type(data.get("revision")) is not int or data["revision"] != state["revision"]:
                raise ValueError("Inventory changed. Review the target scope again.")
            assets = selected_rows(state["assets"], data.get("ids"))
            job = jobs.start("collect", assets, data)
            try:
                self.collector_preferences.update("remember-commands", data.get("commands", ""))
            except OSError:
                pass
            return job | {"collectorPreferences": self.collector_preferences.data}
        if route == "/api/collect-retry":
            previous = jobs.job(data["id"])
            expected = previous.retry_assets(data.get("keys"))
            assets = selected_rows(inventory.get()["assets"], list(expected))
            if any(target(asset)[0] != expected[asset["id"]] for asset in assets):
                raise ValueError("A selected IP address changed. Select the device from Asset Inventory again.")
            options = data | {"commands": "\n".join(previous.settings["commands"]), "sessions": previous.workers}
            return jobs.start("collect", assets, options, previous)
        if route == "/api/trust-import":
            result, trusted = self.host_keys.import_keys(data.get("files"))
            collector = jobs.latest.get("collect")
            if collector and not collector.done:
                collector.resume_imported(trusted)
            return result
        if route == "/api/jobs":
            return jobs.view()
        if route in {"/api/stop", "/api/trust", "/api/trust-skip", "/api/save"}:
            job = jobs.job(data["id"])
            if route == "/api/stop":
                job.stop()
                if data.get("wait") is True:
                    job.completed.wait(8)
                return job.view()
            if route == "/api/trust":
                job.decide(data["ip"], data["fingerprint"], data["accept"])
                return job.view()
            if route == "/api/trust-skip":
                job.skip_pending()
                return job.view()
            saved = job.save(data["folder"], data["extension"], data.get("keys"))
            return saved | {"job": job.view()}
        if route == "/api/folder":
            start = Path(data.get("folder", "")).expanduser()
            if not start.is_absolute() or not start.is_dir():
                start = Path.home()
            return {"folder": choose_folder(str(start))}
        if route == "/api/quit":
            if jobs.active and not jobs.active.done:
                jobs.active.stop()
            threading.Thread(target=self.shutdown, daemon=True).start()
            return {}
        raise ValueError("Unknown action.")

    def config_action(self, action, data):
        library = self.capture_library
        if action == "devices":
            return library.devices()
        if action in ("all-topology","site-topology"):
            current=self.inventory.get()
            roles=self.role_analysis.run(current)["roles"]
            devices=[a for a in current["assets"] if roles[a["id"]]["role"]!="Component"]
            if action=="all-topology":
                return all_diagram(devices,library,roles)
            return site_diagram(devices,library,data.get("site",""),self.ping_history,roles=roles)
        asset = data.get("asset")
        if not isinstance(asset, str) or not asset:
            raise ValueError("Choose an asset with saved configurations.")
        if action == "history":
            return library.history(asset)
        if action in {"inventory-review", "inventory-apply"}:
            return self.review_asset(asset, data, action == "inventory-apply")
        page = data.get("page", 0)
        if action == "compare":
            if data.get("before") == data.get("after"):
                raise ValueError("Choose two different snapshots.")
            before, _ = library.read(data.get("before"), asset)
            after, _ = library.read(data.get("after"), asset)
            return compare(before, after, data.get("command"), data.get("changesOnly") is not False, page)
        capture, driver = library.read(data.get("id"), asset)
        if action == "overview":
            roles, counts, identifiers = {}, {}, {}
            local = ""
            current=self.inventory.get()
            facts=self.role_analysis.run(current)["roles"]
            for row in current["assets"]:
                if facts[row["id"]]["role"]=="Component":continue
                values = row["values"]
                ip, role = values.get("IP Address", "").strip(), facts[row["id"]]["role"]
                if row["id"] == asset:
                    local = role
                if ip:
                    counts[ip] = counts.get(ip, 0) + 1
                    roles[ip] = role
                    identifiers[ip] = row["id"]
            view = overview(capture, driver, local, {ip: role for ip, role in roles.items() if counts[ip] == 1})
            if asset in facts:
                view["localDeviceType"]=facts[asset]["role"]
                view["currentRole"]=facts[asset]
            for edge in view["neighbors"]:
                if counts.get(edge["ip"])==1:
                    edge["deviceType"]=roles[edge["ip"]]
            if capture.get("protocol") == "Imported" and capture.get("importSummary"):
                view["importSummary"] = capture["importSummary"]
            gateway = management_gateway(view, capture)
            if gateway:
                checked_peers = {}
                for edge in view["neighbors"]:
                    ip = edge["ip"]
                    if counts.get(ip) != 1:
                        continue
                    if ip not in checked_peers and len(checked_peers) < 16:
                        checked_peers[ip] = self.peer_gateway(identifiers[ip], gateway["nextHop"])
                    if proof := checked_peers.get(ip):
                        edge["gatewayProof"] = proof
                        edge["basis"] += " · " + proof["kind"]
            return view
        if action == "output":
            return raw_page(capture, data.get("command"), page, data.get("line"))
        return export_captures(data["folder"], data["extension"], [capture])

    def peer_gateway(self, asset, address):
        identifier = self.capture_library.latest(asset)
        if not identifier:
            return None
        try:
            capture, _ = self.capture_library.read(identifier, asset)
        except ValueError:
            return None
        detail = gateway_interface(commands(capture).get("show running-config"), address)
        return detail | {"asset": asset, "snapshot": identifier} if detail else None

    def review_asset(self, asset, data, apply):
        inventory = self.inventory.get()
        current = next((row for row in inventory["assets"] if row["id"] == asset), None)
        if current is None:
            raise ValueError("Restore the asset to Asset Inventory before updating it.")
        snapshot = data.get("imported") or self.capture_library.latest(asset)
        if not snapshot:
            raise ValueError("Collect a configuration for this asset first.")
        if apply and (data.get("id") != snapshot or type(data.get("revision")) is not int or
                      data["revision"] != inventory["revision"]):
            raise ValueError("The asset or its latest snapshot changed. Open Review inventory updates again.")
        capture, driver = self.capture_library.read(snapshot, asset)
        if data.get("imported") and capture.get("protocol") != "Imported":
            raise ValueError("Select a saved imported snapshot.")
        if driver not in {"cisco_ios", "cisco_xe"}:
            raise ValueError("Inventory review supports saved Cisco IOS and IOS XE captures.")
        review = inventory_review(capture, current, inventory, data.get("member"))
        if capture.get("protocol") == "Imported":
            review.update(imported=snapshot, timeKnown=capture.get("timeKnown",False))
            for field in review["rows"]:
                for option in field["options"]:
                    if option["command"] == "Collection target":
                        option["command"] = "Imported address"
        if apply:
            values = selected_updates(review, data.get("selected"), data.get("manual", []), inventory["assets"], asset)
            return self.inventory.mutate("asset", {"id": asset, "revision": inventory["revision"], "values": values},
                                         via="Config Analysis") | {"changes": []}
        return review | {"id": snapshot, "asset": asset, "capturedAt": capture["capturedAt"], "revision": inventory["revision"]}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def log_message(self, *_):
        pass

    def send(self, body, content, status=200):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass

    def json(self, body, status=200):
        self.send(body, "application/json; charset=utf-8", status)

    def do_GET(self):
        if self.headers.get("Host") != self.server.host:
            return self.json({"error": "Use the loopback URL shown by the launcher."}, 403)
        if self.path not in self.server.files:
            return self.json({"error": "Page unavailable."}, 404)
        self.send(*self.server.files[self.path])

    def do_POST(self):
        if (self.headers.get("Host") != self.server.host or self.headers.get("Origin") != self.server.url
                or not secrets.compare_digest(self.headers.get("X-AssetDeck-Token", ""), self.server.token)):
            return self.json({"error": "Reload the local preview and try again."}, 403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY or self.headers.get_content_type() != "application/json":
                raise ValueError("Request size or format is unsupported.")
            request = json.loads(self.rfile.read(length))
            if not isinstance(request, dict):
                raise ValueError("Invalid request.")
            response = self.server.post(self.path, request)
            if isinstance(response, bytes):
                self.send(response, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            else:
                self.json(response)
        except (json.JSONDecodeError, binascii.Error):
            self.json({"error": "Unable to read the request or uploaded file."}, 400)
        except ValueError as error:
            self.json({"error": str(error)}, 400)
        except sqlite3.Error:
            self.json({"error": "The saved SSH host keys could not be accessed."}, 400)
        except (KeyError, TypeError, AttributeError, IndexError, UnicodeError, OSError, subprocess.TimeoutExpired):
            self.json({"error": "The request could not be completed. Check the file, input fields or folder permissions."}, 400)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8764)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--data", type=Path)
    parser.add_argument("--brand", choices=("assetdeck", "nodeledger"), default="nodeledger")
    parser.add_argument("--desktop", action="store_true")
    parser.add_argument("--version", default="", type=str)
    args = parser.parse_args()
    if args.version and not all(part.isdecimal() for part in args.version.split(".")):
        parser.error("Use a numeric version.")
    if sys.platform != "win32":
        parser.error("This preview uses Windows native ICMP.")
    product = "NodeLedger" if args.brand == "nodeledger" else "AssetDeck"
    data = args.data or Path(os.environ.get("LOCALAPPDATA", Path.home())) / f"{product}Preview" / "assets.json"
    try:
        with Server(args.port, data, args.brand, args.version) as server:
            print(f"{server.display_name} Preview | {server.url} | Ctrl+C to stop", flush=True)
            if args.desktop:
                def watch_desktop():
                    for command in sys.stdin:
                        if command.strip() in {"quiesce", "resume"}:
                            print(server.update_gate(command.strip()), flush=True)
                    server.shutdown()

                threading.Thread(target=watch_desktop, daemon=True).start()
            if not args.no_browser:
                webbrowser.open(server.url)
            try:
                server.serve_forever(poll_interval=0.2)
            except KeyboardInterrupt:
                pass
            finally:
                if server.jobs.active and not server.jobs.active.done:
                    server.jobs.active.stop()
                    server.jobs.active.completed.wait(1.8)
    except OSError as error:
        if getattr(error, "winerror", None) == 10048 and not args.no_browser:
            url = f"http://127.0.0.1:{args.port}"
            try:
                with urlopen(url, timeout=1) as response:
                    existing = f'data-product="{args.brand}"'.encode("utf-8") in response.read(4096)
                if existing:
                    webbrowser.open(url)
                    return
            except OSError:
                pass
        print(f"Could not start {product} Preview: {error}", file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
