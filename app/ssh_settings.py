"""Algorithm choices supported by the bundled SSH transport."""
import base64
import binascii
import hashlib
import re
import sqlite3
from contextlib import closing
from ipaddress import IPv4Address
from pathlib import Path

from paramiko import Message, PKey, SSHException, Transport

KEX_ALGORITHMS = Transport._preferred_kex
AUTH_METHODS = ("password", "keyboard-interactive", "publickey", "gssapi-with-mic", "hostbased")


def allowed_kex(values=None):
    if values is None:
        return KEX_ALGORITHMS
    if (not isinstance(values, list) or not values or len(values) > len(KEX_ALGORITHMS)
            or any(not isinstance(value, str) or value not in KEX_ALGORITHMS for value in values)):
        raise ValueError("Select at least one supported SSH key exchange algorithm.")
    return tuple(value for value in KEX_ALGORITHMS if value in values)


def legacy_host_key_endpoint(value=None):
    if value is None:
        return None
    message = "Legacy Host Key requires one IPv4 address and a port from 1 to 65535."
    if not isinstance(value, dict):
        raise ValueError(message)
    host, port = value.get("host"), value.get("port")
    if not isinstance(host, str) or type(port) is not int or not 1 <= port <= 65535:
        raise ValueError(message)
    try:
        address = IPv4Address(host.strip())
    except ValueError as error:
        raise ValueError(message) from error
    if address.is_unspecified or address.is_multicast or int(address) == 0xFFFFFFFF:
        raise ValueError(message)
    return {"host": str(address), "port": port}


def securecrt_key(name, content):
    match = re.fullmatch(r"[^/\\\[\]]+\[([0-9.]+)\]([0-9]{1,5})\.pub", name, re.I)
    if not match or not isinstance(content, str) or len(content) > 16384:
        raise ValueError("Choose a SecureCRT IPv4 host public key (.pub).")
    endpoint = legacy_host_key_endpoint({"host": match[1], "port": int(match[2])})
    lines = content.strip().splitlines()
    if not lines:
        raise ValueError("The public key file is empty.")
    if lines[0] == "---- BEGIN SSH2 PUBLIC KEY ----" and lines[-1] == "---- END SSH2 PUBLIC KEY ----":
        body = []
        continued = False
        for line in lines[1:-1]:
            if continued or ":" in line:
                continued = line.endswith("\\")
            else:
                body.append(line.strip())
        encoded = "".join(body)
    else:
        parts = lines[0].split()
        if len(lines) != 1 or len(parts) < 2 or not parts[0].startswith(("ssh-", "ecdsa-")):
            raise ValueError("The file must contain only the server's SSH public key.")
        encoded = parts[1]
    try:
        blob = base64.b64decode(encoded, validate=True)
        key = PKey.from_type_string(Message(blob).get_text(), blob)
        if key.asbytes() != blob:
            raise ValueError("The public key is malformed.")
    except (binascii.Error, SSHException, ValueError, UnicodeError) as error:
        raise ValueError("The SSH public key is invalid or unsupported.") from error
    fingerprint = "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")
    return endpoint["host"], endpoint["port"], (key.get_name(), fingerprint)


class SshHostKeys:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS ssh_host_keys (
                ip TEXT NOT NULL, port INTEGER NOT NULL, algorithm TEXT NOT NULL,
                fingerprint TEXT NOT NULL, PRIMARY KEY (ip, port))""")

    def get(self, ip, port):
        with closing(sqlite3.connect(self.path)) as db:
            return self._lookup(db, ip, port)

    @staticmethod
    def _lookup(db, ip, port):
        return db.execute(
            "SELECT algorithm, fingerprint FROM ssh_host_keys WHERE ip=? AND port=?", (ip, port)
        ).fetchone()

    def remember_first(self, ip, port, observed):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT OR IGNORE INTO ssh_host_keys VALUES (?, ?, ?, ?)", (ip, port, *observed))
            return self._lookup(db, ip, port)

    def save(self, ip, port, observed, previous):
        with closing(sqlite3.connect(self.path)) as db, db:
            if previous is None:
                wrote = db.execute("INSERT OR IGNORE INTO ssh_host_keys VALUES (?, ?, ?, ?)", (ip, port, *observed))
            else:
                wrote = db.execute("""UPDATE ssh_host_keys SET algorithm=?, fingerprint=?
                    WHERE ip=? AND port=? AND algorithm=? AND fingerprint=?""", (*observed, ip, port, *previous))
            if wrote.rowcount == 0 and self._lookup(db, ip, port) != observed:
                raise ValueError("The saved SSH host key changed. Review the latest key in a new collection.")

    def import_keys(self, files):
        if not isinstance(files, list) or not 1 <= len(files) <= 1000:
            raise ValueError("Choose up to 1,000 trusted SecureCRT host public keys.")
        result = {"added": 0, "alreadyTrusted": 0, "conflicts": [], "invalid": []}
        trusted = {}
        with closing(sqlite3.connect(self.path)) as db, db:
            for item in files:
                name = item.get("name") if isinstance(item, dict) else None
                try:
                    if not isinstance(name, str) or len(name) > 255:
                        raise ValueError()
                    ip, port, observed = securecrt_key(name, item.get("content"))
                except ValueError:
                    result["invalid"].append(name[:255] if isinstance(name, str) else "Invalid file")
                    continue
                inserted = db.execute("INSERT OR IGNORE INTO ssh_host_keys VALUES (?, ?, ?, ?)", (ip, port, *observed))
                if inserted.rowcount:
                    result["added"] += 1
                elif self._lookup(db, ip, port) == observed:
                    result["alreadyTrusted"] += 1
                else:
                    result["conflicts"].append(f"{ip}:{port}")
                    continue
                trusted[(ip, port)] = observed
        return result, trusted
