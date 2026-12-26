"""Bounded ICMP and AssetStucked Collector jobs for explicitly selected rows."""
import ctypes
import ipaddress
import json
import os
import re
import sqlite3
import socket
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
from datetime import datetime
from pathlib import Path
from captures import export_captures
from ssh_settings import AUTH_METHODS, allowed_kex

WORKER = Path(__file__).with_name("collector_entry" + Path(__file__).suffix)
RUNTIME = Path(sys.executable)
DRIVERS = {"cisco_ios", "cisco_xe", "cisco_xr", "cisco_nxos"}
COLLECTION_DRIVER_HINTS = {
    "ios": "cisco_ios", "ciscoios": "cisco_ios",
    "iosxe": "cisco_xe", "ciscoiosxe": "cisco_xe", "ciscoxe": "cisco_xe",
    "iosxr": "cisco_xr", "ciscoiosxr": "cisco_xr", "ciscoxr": "cisco_xr",
    "nxos": "cisco_nxos", "cisconxos": "cisco_nxos",
}
CREATE_HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MAX_COLLECTION_TARGETS = 1000
DEFAULT_COLLECTION_SESSIONS = 8
MAX_COLLECTION_SESSIONS = 16
RESERVED_NETWORKS = [ipaddress.IPv4Network(net) for net in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24")]
SUPPORT = {
    "HostKey": "SSH host key declined or not verified in time.",
    "AuthenticationRejected": "Authentication rejected.",
    "UnsupportedAuthentication": "Authentication method or login prompt is unsupported.",
    "Transport": "Connection or transport failed.",
    "Timeout": "Connection or command timed out.",
    "SshMacMismatch": "SSH MAC mismatch. No allowed MAC algorithm is shared with this server.",
    "SshKexMismatch": "SSH key exchange mismatch.",
    "SshHostKeyMismatch": "SSH host-key algorithm mismatch.",
    "SshCipherMismatch": "SSH cipher mismatch.",
    "SshGroupTooSmall": "SSH group exchange modulus below 2048 bits.",
    "SshNegotiation": "No shared allowed SSH algorithm.",
    "Command": "Device rejected a command. Check the command and account privileges.",
    "Confirmation": "Unexpected prompt or command was blocked.",
    "OutputLimit": "Device output exceeded the 1 MiB capture limit.",
}
AUTH_DETAILS = {
    "method": "The server offered different SSH authentication methods.",
    "additional": "The server requested another authentication step.",
    "multiple": "Keyboard-interactive requested multiple prompts.",
    "echo": "Keyboard-interactive requested visible input.",
    "prompt": "Keyboard-interactive sent an unrecognized password prompt.",
    "timeout": "SSH login timed out while waiting for the device or its authentication server.",
    "closed": "The device closed the SSH connection during login.",
    "incomplete": "The server did not complete SSH authentication.",
}


class EchoReply(ctypes.Structure):
    _fields_ = [("address", wintypes.DWORD), ("status", wintypes.DWORD), ("round_trip", wintypes.DWORD)]


def number(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be between {low} and {high}.")
    return value


def now(precision="seconds"):
    return datetime.now().astimezone().isoformat(timespec=precision)


def preview_targets(assets):
    # Use the exact same validation and deduplication policy as Jobs.start.
    unique, duplicates, reasons = set(), set(), {}
    repeated = 0
    for item in assets:
        address, reason = target(item)
        if not address:
            reasons[reason] = reasons.get(reason, 0) + 1
        elif address in unique:
            duplicates.add(address)
            repeated += 1
        else:
            unique.add(address)
    return {"ready": len(unique), "duplicates": len(duplicates), "repeated": repeated,
            "examples": sorted(duplicates)[:5], "skips": reasons}


def target(item):
    value = item["values"].get("IP Address", "")
    if item["demo"]:
        return None, "Sample asset"
    if not value:
        return None, "IP address missing"
    try:
        address = ipaddress.IPv4Address(value)
    except ValueError:
        return None, "Valid IPv4 address required"
    if address.is_multicast or address.is_unspecified or address == ipaddress.IPv4Address("255.255.255.255") or any(address in net for net in RESERVED_NETWORKS):
        return None, "Unicast device address required"
    return str(address), ""


def ping(ip, count, cancel, slot):
    api = ctypes.WinDLL("iphlpapi", use_last_error=True)
    api.IcmpCreateFile.restype = wintypes.HANDLE
    api.IcmpCloseHandle.argtypes = [wintypes.HANDLE]
    api.IcmpSendEcho.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.WORD,
                                ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD]
    api.IcmpSendEcho.restype = wintypes.DWORD
    handle = api.IcmpCreateFile()
    if handle in (None, ctypes.c_void_p(-1).value):
        return {"status": "Failed", "detail": "Windows could not open an ICMP handle."}
    address = int.from_bytes(socket.inet_aton(ip), "little")
    buffer = ctypes.create_string_buffer(1024)
    payload = ctypes.create_string_buffer(b"AssetStucked ICMP")
    replies = []
    errors = []
    sent = 0
    try:
        for attempt in range(count):
            if cancel.is_set() or not slot(cancel):
                break
            ctypes.set_last_error(0)
            found = api.IcmpSendEcho(handle, address, payload, len(payload) - 1, None, buffer, len(buffer), 900)
            if found:
                reply = EchoReply.from_buffer(buffer)
                sent += 1
                if reply.status == 0:
                    replies.append(reply.round_trip)
                else:
                    errors.append(reply.status)
            else:
                code = ctypes.get_last_error()
                if 11000 <= code < 11200:
                    sent += 1
                errors.append(code)
            if attempt + 1 < count and cancel.wait(0.25):
                break
    finally:
        api.IcmpCloseHandle(handle)
    unreachable = any(error in {11002, 11003, 11004, 11005} for error in errors)
    status = ("Cancelled" if cancel.is_set() else "Reply received" if replies else
              "Unreachable" if unreachable else "No reply" if sent else "Failed")
    average_ms = sum(replies) / len(replies) if replies else None
    if replies:
        detail = f"{len(replies)}/{sent} replies · {average_ms:g} ms avg"
    elif sent:
        detail = f"0/{sent} replies" + (f" · Windows ICMP {errors[-1]}" if errors else "")
    else:
        detail = f"0 probes completed" + (f" · Windows error {errors[-1]}" if errors else "")
    return {"status": status, "detail": detail, "sent": sent, "received": len(replies), "averageMs": average_ms}


def collection_options(raw):
    protocol = raw.get("protocol")
    if protocol not in {"Ssh", "Telnet"}:
        raise ValueError("Choose SSH or Telnet.")
    if protocol == "Telnet" and raw.get("cleartext") is not True:
        raise ValueError("Acknowledge that Telnet sends credentials in plaintext.")
    ssh_auth = raw.get("sshAuth", "auto") if protocol == "Ssh" else "auto"
    if ssh_auth not in ("auto", "interactive"):
        raise ValueError("Choose an SSH authentication method.")
    commands = [line.strip() for line in raw.get("commands", "").splitlines() if line.strip()]
    block = r"\b(tech|tech-support|password|secret|crypto|redirect|copy|delete|erase|reload|configure)\b"
    if not 1 <= len(commands) <= 64 or any(not re.fullmatch(r"show [A-Za-z0-9 _./:-]{1,155}", cmd) or re.search(block, cmd, re.I) for cmd in commands):
        raise ValueError("Enter 1–64 Cisco read-only show commands, one per line, without pipes or redirects.")
    def credentials(username, password, label):
        if not username.strip() or not password or any(len(value) > 250 or re.search(r"[\x00-\x1f\x7f]", value) for value in (username, password)):
            raise ValueError(f"Enter both {label} username and password without control characters.")
        return {"username": username, "password": password}

    primary = credentials(raw.get("username", ""), raw.get("password", ""), "primary")
    backup_user, backup_pass = raw.get("backupUsername", ""), raw.get("backupPassword", "")
    backup = credentials(backup_user, backup_pass, "backup") if backup_user or backup_pass else None
    return {"schema": 1, "protocol": protocol, "basic": [], "commands": commands,
            "kex": allowed_kex(raw.get("kex")),
            "sshCompatibility": protocol == "Ssh" and raw.get("sshCompatibility", True) is True,
            "sshAuth": ssh_auth,
            "port": number(raw.get("port"), 1, 65535, "Port"), **primary, "backup": backup, "enable": "",
            "connectTimeout": 9, "commandTimeout": 12, "maxBytes": 1024**2}


def collect(job, item, options):
    request = options.copy()
    backup = request.pop("backup", None)
    secrets = (request["username"], request["password"], *(backup or {}).values())
    result = collect_attempt(job, item, request, secrets)
    if backup and result.get("code") == "AuthenticationRejected" and not job.cancel.is_set():
        result = collect_attempt(job, item, request | backup, secrets)
        if result.get("status") in {"Collected", "Failed"}:
            result["detail"] += " Backup account tried."
    return result


def collect_attempt(job, item, options, secrets):
    if not WORKER.is_file():
        return {"status": "Failed", "detail": "AssetStucked Collector worker is unavailable."}
    key = item["ip"]
    request = options | {"host": key}
    flags = CREATE_HIDDEN if os.name == "nt" else 0
    with subprocess.Popen([str(RUNTIME) if RUNTIME.is_file() else sys.executable, "-B", "-u", str(WORKER)],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          encoding="utf-8", creationflags=flags) as process:
        with job.lock:
            if job.cancel.is_set():
                process.kill()
                return {"status": "Cancelled", "detail": "Cancelled before connecting."}
            job.children.add(process)
        timed_out = threading.Event()

        def expire():
            if process.poll() is None:
                timed_out.set()
                process.kill()

        deadline = threading.Timer(120 + options["commandTimeout"] * len(options["commands"]), expire)
        deadline.daemon = True
        deadline.start()
        try:
            process.stdin.write(json.dumps(request) + "\n")
            process.stdin.flush()
            identity = {"address": key, "hostname": ""}
            algorithms = {}
            command_logs = []
            unavailable = set()
            for line in process.stdout:
                event = json.loads(line)
                if job.cancel.is_set():
                    break
                kind = event["kind"]
                if kind == "hostkey":
                    observed = (event["algorithm"], event["fingerprint"])
                    port = request["port"]
                    trusted = job.host_keys.get(key, port)
                    if trusted is None:
                        trusted = job.host_keys.remember_first(key, port, observed)
                    if trusted != observed:
                        return {"challenge": {"ip": key, "port": request["port"], "observed": observed,
                                              "previous": trusted}}
                    if process.poll() is None and not job.cancel.is_set():
                        process.stdin.write('{"accept":true}\n')
                        process.stdin.flush()
                elif kind == "ssh_algorithms":
                    algorithms = {name: event[name] for name in ("kex", "mac", "hostKey") if isinstance(event.get(name), str)}
                elif kind == "identity":
                    identity = {field: event[field] for field in ("address", "hostname")}
                elif kind == "command":
                    command_logs.append((event["command"], []))
                elif kind == "output" and command_logs:
                    command_logs[-1][1].append(event["text"])
                elif kind == "command_unavailable" and command_logs:
                    unavailable.add(len(command_logs) - 1)
                elif kind == "error":
                    code = event["code"]
                    detail = SUPPORT.get(code, "Collection failed.")
                    if code == "UnsupportedAuthentication" and isinstance(auth := event.get("authDetails"), dict):
                        detail = AUTH_DETAILS.get(auth.get("reason"), "The server did not complete SSH authentication.")
                        methods = [name for name in AUTH_METHODS if name in auth.get("methods", [])]
                        if methods:
                            detail += " Server methods: " + ", ".join(methods) + "."
                        method = auth.get("method")
                        if method in AUTH_METHODS:
                            detail += " Attempted: " + method + "."
                        if auth.get("reason") == "timeout" and type(auth.get("timeout")) is int:
                            detail += f' Login timeout: {auth["timeout"]} s.'
                        if auth.get("reason") == "closed" and type(auth.get("disconnect")) is int:
                            detail += f' SSH disconnect code: {auth["disconnect"]}.'
                    return {"status": "Failed", "detail": detail, "code": code, "algorithms": algorithms}
                elif kind == "done":
                    def redact(value):
                        for secret in sorted(set(secrets), key=len, reverse=True):
                            value = value.replace(secret, "[REDACTED]")
                        return value

                    output = [{"command": redact(cmd), "output": redact("".join(chunks))} |
                              ({"available": False} if index in unavailable else {})
                              for index, (cmd, chunks) in enumerate(command_logs)]
                    captured = len(output) - len(unavailable)
                    if not captured:
                        return {"status": "Failed", "detail": "The device rejected all requested commands.", "algorithms": algorithms}
                    capture = {"address": identity["address"], "hostname": redact(identity["hostname"]) or "hostname-unknown",
                               "protocol": options["protocol"], "port": options["port"],
                               "capturedAt": datetime.now().astimezone().isoformat(), "commands": output}
                    if algorithms:
                        capture["sshAlgorithms"] = algorithms
                    detail = f"{captured} command(s) captured"
                    if unavailable:
                        detail += f" · {len(unavailable)} analysis command(s) unavailable"
                    return {"status": "Collected", "detail": detail, "capture": capture, "algorithms": algorithms}
            if job.cancel.is_set():
                return {"status": "Cancelled", "detail": "Stopped."}
            return {"status": "Failed", "detail": "Collection exceeded its time limit." if timed_out.is_set() else "Collector exited before completion."}
        finally:
            deadline.cancel()
            if process.poll() is None:
                process.kill()
            process.wait()
            with job.lock:
                job.children.discard(process)


class Job:
    def __init__(self, kind, targets, host_keys, workers, history=None, settings=None, previous=None, library=None, ping_history=None):
        self.id = uuid.uuid4().hex
        self.kind = kind
        self.started = now()
        self.done = False
        self.completed = threading.Event()
        self.saved_keys = previous.saved_keys.copy() if previous else set()
        self.results = {key: row for key, row in previous.results.items() if key not in targets} if previous else {}
        self.total = len(targets) + len(self.results)
        self.history = history
        self.library = library
        self.ping_history = ping_history
        self.history_error = False
        self.settings = settings
        self.challenges = {}
        self.children = set()
        self.lock = threading.Lock()
        self.has_work = threading.Condition(self.lock)
        self.ready = deque()
        self.queued = 0
        self.workers = workers
        self.host_keys = host_keys
        self.rate_lock = threading.Lock()
        self.next_ping = 0.0
        self.cancel = threading.Event()

    def rate_slot(self, cancel):
        with self.rate_lock:
            moment = time.monotonic()
            slot = max(self.next_ping, moment)
            self.next_ping = slot + 0.0125
        return not cancel.wait(slot - moment)

    def decide(self, ip, fingerprint, accept):
        with self.has_work:
            challenge = self.challenges.get(ip)
            if not challenge or challenge["observed"][1] != fingerprint or self.cancel.is_set():
                raise ValueError("This SSH verification request has expired.")
            if accept is True:
                self.host_keys.save(ip, challenge["port"], challenge["observed"], challenge["previous"])
                self.ready.appendleft(challenge["target"])
            else:
                self.finish_challenge(challenge, "Skipped", "SSH host key was not approved.")
            del self.challenges[ip]
            self.has_work.notify()

    def finish_challenge(self, challenge, status, detail):
        target = challenge["target"]
        measured = now("microseconds")
        if not self.save_collection_result(target, status, measured, detail):
            self.history_error = True
        self.results[target["key"]] = target | {"status": status, "detail": detail, "time": measured}

    def save_collection_result(self, target, status, measured, detail=""):
        if not self.history or self.kind != "collect" or status not in {"Collected", "Failed", "Skipped"}:
            return True
        ip = target["inventoryIp"] if status == "Skipped" else target["ip"]
        try:
            self.history.record(target["assetIds"], ip, status, measured, detail if status == "Failed" else "")
        except sqlite3.Error:
            return False
        return True

    def skip_pending(self):
        with self.has_work:
            for challenge in self.challenges.values():
                self.finish_challenge(challenge, "Skipped", "SSH host key was not approved.")
            self.challenges.clear()
            self.has_work.notify()

    def resume_imported(self, trusted):
        with self.has_work:
            if self.cancel.is_set():
                return
            for ip, challenge in list(self.challenges.items()):
                if trusted.get((ip, challenge["port"])) == challenge["observed"]:
                    self.ready.appendleft(challenge["target"])
                    del self.challenges[ip]
            self.has_work.notify()

    def stop(self):
        with self.has_work:
            if self.done:
                return
            self.cancel.set()
            for challenge in self.challenges.values():
                self.finish_challenge(challenge, "Cancelled", "Stopped while waiting for SSH host key review.")
            self.challenges.clear()
            for process in self.children:
                if process.poll() is None:
                    process.kill()
            self.has_work.notify()

    def view(self, finished=False):
        with self.lock:
            items = sorted(self.results.values(), key=lambda item: not item["ip"])
            return {"id": self.id, "kind": self.kind, "started": self.started, "total": self.total, "finished": len(items),
                    "workers": self.workers,
                    "done": self.done or finished, "cancelled": self.cancel.is_set(),
                    "connection": {name: self.settings[name] for name in ("protocol", "port")} if self.settings else None,
                    "historyError": self.history_error,
                    "unsavedCaptures": self._unsaved_capture_keys(),
                    "trust": [{"ip": item["ip"], "port": item["port"], "algorithm": item["observed"][0],
                               "fingerprint": item["observed"][1], "previous": item["previous"][1] if item["previous"] else None}
                              for item in self.challenges.values()],
                    "results": [{k: v for k, v in item.items() if k not in {"capture", "reportAssets"}} for item in items]
                    if self.done or finished or self.kind == "collect" else []}

    def retry_assets(self, keys):
        with self.lock:
            if self.kind != "collect" or not self.done or not isinstance(keys, list) or not 1 <= len(keys) <= MAX_COLLECTION_TARGETS:
                raise ValueError("Select failed targets from a completed collection.")
            selected = {}
            for key in keys:
                item = self.results.get(key) if isinstance(key, str) else None
                if not item or item["status"] != "Failed" or not item["ip"]:
                    raise ValueError("Retry can only run on the selected failed targets.")
                selected.update((asset_id, item["ip"]) for asset_id in item["assetIds"])
            return selected

    def report(self, finished=False):
        columns = ["Hostname", "IP_Address", "Serial_Number", "Company", "Location(Eng)", "Result", "Details", "Time"]
        ping_report = self.kind == "ping"
        columns += ["Requests sent", "Replies received", "Avg RTT (ms)"] if ping_report else ["Key Exchange", "MAC", "Host Key"]
        with self.lock:
            if not (self.done or finished):
                raise ValueError("Wait for the job to finish before exporting the report.")
            rows = []
            for item in self.results.values():
                summary = {"Result": item["status"], "Details": item["detail"], "Time": item["time"]}
                if item["ip"]:
                    summary["IP_Address"] = item["ip"]
                if ping_report:
                    summary.update({"Requests sent": item.get("sent", ""), "Replies received": item.get("received", ""),
                                    "Avg RTT (ms)": item.get("averageMs")})
                else:
                    algorithms = item.get("algorithms", {})
                    summary.update({"Key Exchange": algorithms.get("kex", ""), "MAC": algorithms.get("mac", ""),
                                    "Host Key": algorithms.get("hostKey", "")})
                rows.extend({"values": asset | summary} for asset in item["reportAssets"])
            return columns, rows

    def perform(self, targets, controls):
        def run(item):
            if self.cancel.is_set():
                return {"status": "Cancelled", "detail": "Stopped before starting."}
            if self.kind == "ping":
                return ping(item["ip"], controls, self.cancel, self.rate_slot)
            return collect(self, item, controls | {"driver": item["driver"]})

        def one(item):
            result = {"status": "Failed", "detail": "The operation ended before a complete result."}
            try:
                result = run(item) if item["ip"] else {"status": "Skipped", "detail": item["skip"]}
            except sqlite3.Error:
                result = {"status": "Failed", "detail": "The saved SSH host keys could not be read."}
            except (OSError, ValueError, KeyError):
                if self.cancel.is_set():
                    result = {"status": "Cancelled", "detail": "Stopped."}
            finally:
                measured = now("microseconds" if self.kind == "collect" else "seconds")
                if self.library and "capture" in result:
                    try:
                        result["snapshotId"] = self.library.store(result["capture"], item["assetIds"], item["driver"])
                        del result["capture"]
                    except (OSError, sqlite3.Error, ValueError):
                        result["detail"] += " Local archive failed. Use Save captures to keep this output."
                recorded = self.save_collection_result(item, result.get("status"), measured, result.get("detail", ""))
                with self.has_work:
                    if not recorded:
                        self.history_error = True
                    challenge = result.get("challenge")
                    if challenge and not self.cancel.is_set():
                        self.challenges[item["ip"]] = challenge | {"target": item}
                    elif challenge:
                        self.finish_challenge(challenge | {"target": item}, "Cancelled", "Stopped.")
                    else:
                        self.results[item["key"]] = item | result | {"time": measured}
                    self.queued -= 1
                    self.has_work.notify()

        try:
            with ThreadPoolExecutor(max_workers=self.workers) as pool, self.has_work:
                self.ready.extend(targets)
                while self.ready or self.queued or self.challenges:
                    while self.ready and self.queued < self.workers:
                        self.queued += 1
                        pool.submit(one, self.ready.popleft())
                    self.has_work.wait()
        finally:
            try:
                if self.kind == "ping" and self.ping_history:
                    self.ping_history.record(self.view(finished=True), self.report(finished=True))
            except (OSError, sqlite3.Error):
                with self.lock:
                    self.history_error = True
            finally:
                with self.lock:
                    self.done = True
                    self.completed.set()

    def save(self, directory, extension, keys=None):
        with self.lock:
            if not self.done:
                raise ValueError("Wait for collection to finish before saving.")
            available = {key: item for key, item in self.results.items() if "capture" in item or "snapshotId" in item}
            if keys is None:
                keys = list(available)
            if not isinstance(keys, list) or not keys or len(keys) > MAX_COLLECTION_TARGETS or any(not isinstance(key, str) or key not in available for key in keys):
                raise ValueError("Choose one or more completed captures from this run.")
            captures = {key: available[key] for key in dict.fromkeys(keys)}

        def payloads():
            for item in captures.values():
                if "capture" in item:
                    yield item["capture"]
                else:
                    try:
                        capture, _ = self.library.read(item["snapshotId"])
                    except (ValueError, sqlite3.Error):
                        capture = None
                    yield capture

        saved = export_captures(directory, extension, payloads())
        with self.lock:
            self.saved_keys.update(key for key, row in zip(captures, saved["records"]) if "file" in row)
        return saved

    def _unsaved_capture_keys(self):
        return [key for key, item in self.results.items() if "capture" in item and key not in self.saved_keys]

    def unsaved_captures(self):
        with self.lock:
            return bool(self._unsaved_capture_keys())


class Jobs:
    def __init__(self, host_keys, history=None, library=None, ping_history=None):
        self.lock = threading.Lock()
        self.latest = {}
        self.active = None
        self.host_keys = host_keys
        self.history = history
        self.library = library
        self.ping_history = ping_history
        self.saved_ping = ping_history.latest() if ping_history else None

    def start(self, kind, assets, raw, previous=None):
        if raw.get("authorized") is not True:
            raise ValueError("Confirm you are authorized to connect to these targets.")
        controls = number(raw.get("count"), 1, 20, "Ping count") if kind == "ping" else collection_options(raw)
        workers = 16 if kind == "ping" else number(raw.get("sessions", DEFAULT_COLLECTION_SESSIONS),
                                                   1, MAX_COLLECTION_SESSIONS, "Parallel sessions")
        targets = {}
        driver_hints = {}
        for item in assets:
            ip, skip = target(item)
            key = ip or item["id"]
            values = item["values"]
            if kind == "collect" and ip:
                hint = re.sub(r"[^a-z0-9]", "", values.get("Cisco profile", "").casefold())
                candidates = driver_hints.setdefault(key, set())
                if hint in COLLECTION_DRIVER_HINTS:
                    candidates.add(COLLECTION_DRIVER_HINTS[hint])
            if key not in targets:
                targets[key] = {"key": key, "ip": ip, "inventoryIp": values.get("IP Address", ""), "skip": skip, "assetIds": [],
                                "label": values.get("Hostname") or ip or "Unnamed asset", "site": values.get("Site", ""),
                                "company": values.get("Company", ""), "driver": "", "reportAssets": []}
            targets[key]["assetIds"].append(item["id"])
            targets[key]["reportAssets"].append({"Hostname": values.get("Hostname", ""), "Company": values.get("Company", ""),
                                                 "IP_Address": values.get("IP Address", ""),
                                                 "Location(Eng)": values.get("Site", ""), "Serial_Number": values.get("Serial", "")})
        for key, candidates in driver_hints.items():
            # A single recognized hint is useful. Missing or conflicting hints use the Cisco default.
            targets[key]["driver"] = next(iter(candidates)) if len(candidates) == 1 else "cisco_ios"
        addressed = sum(bool(item["ip"]) for item in targets.values())
        if not addressed:
            raise ValueError("Select an active device with a valid IPv4 address.")
        if addressed > MAX_COLLECTION_TARGETS and kind == "collect":
            raise ValueError("Choose up to 1,000 distinct devices per collection run.")
        with self.lock:
            if self.active and not self.active.done:
                raise ValueError("A network job is running. Wait for it to finish or cancel it first.")
            if previous and self.latest.get("collect") is not previous:
                raise ValueError("The collection changed. Select failed targets from the current results.")
            if kind == "collect" and self.library and not previous:
                last = self.latest.get("collect")
                if last and last.unsaved_captures():
                    raise ValueError("Save the unarchived captures from the previous run before starting a new collection.")
            settings = {name: controls[name] for name in ("protocol", "port", "commands")} if kind == "collect" else None
            job = Job(kind, targets, self.host_keys, workers, self.history, settings, previous, self.library, self.ping_history)
            self.active = self.latest[kind] = job
            threading.Thread(target=job.perform, args=(list(targets.values()), controls), daemon=True).start()
            return job.view()

    def job(self, key):
        with self.lock:
            item = next((job for job in self.latest.values() if job.id == key), None)
            if not item:
                raise ValueError("Run a job first.")
            return item

    def view(self):
        with self.lock:
            jobs = {key: job.view() for key, job in self.latest.items()}
            if self.saved_ping and "ping" not in jobs:
                jobs["ping"] = self.saved_ping
            return jobs
