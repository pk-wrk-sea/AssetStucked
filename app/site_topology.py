"""Build site and inter-site diagrams from local inventory and saved observations."""
from collections import Counter, defaultdict, deque
from functools import lru_cache
from datetime import datetime
from ipaddress import IPv4Address
import re

from config_analysis import commands
from ios_observations import cdp_kind, cdp_neighbors, command_lines, interface_key, role_level
from topology_facts import routing_facts, routing_links


CDP = "show cdp neighbors detail"
SWITCH_ROLES = ("", "Access", "Distribution", "Core")
MAC = r"([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2})"
ARP_LINE = re.compile(r"\s*Internet\s+((?:\d{1,3}\.){3}\d{1,3})\s+\S+\s+" + MAC + r"\b", re.I)
MAC_LINE = re.compile(r"\s*\*?\s*\d+\s+" + MAC + r"\s+DYNAMIC\s+(\S+)", re.I)


def name_key(value):
    return value.strip().partition("(")[0].strip().rstrip(".").casefold()


def inventory_ip(values):
    return values.get("IP Address", "").strip()


SUMMARY_ROW = re.compile(
    r"^(?:(?P<name>\S+)\s+)?(?P<local>[A-Za-z][\w.-]*\s*\d[\d/:.-]*)\s+\d+\s+"
    r"(?P<caps>(?:[A-Za-z]\s+)+)(?P<platform>\S+)\s+(?P<remote>\S+(?:\s+\d[\d/:.-]*)?)\s*$")


def summary_neighbors(lines):
    pending = ""
    for line in lines:
        text = line.strip()
        if not text or text.lower().startswith(("device id", "capability", "total cdp", "total entries")):
            pending = ""
            continue
        match = SUMMARY_ROW.match(text)
        if match and (match["name"] or pending):
            yield {"name": match["name"] or pending, "ip": "", "local": match["local"],
                   "remote": match["remote"], "platform": match["platform"], "capabilities": match["caps"].strip()}
        pending = text if len(text.split()) == 1 else ""


def cdp_facts(available):
    for detail in (True, False):
        for name, entry in available.items():
            parts = name.split()
            if (len(parts) not in (3, 4) or parts[0] not in ("sh", "show") or parts[1] != "cdp"
                    or len(parts[2]) < 2 or not "neighbors".startswith(parts[2])
                    or (len(parts) == 4 and not "detail".startswith(parts[3])) or (len(parts) == 4) != detail):
                continue
            lines = command_lines(entry)
            if not lines:
                continue
            neighbors = list(cdp_neighbors(CDP, lines) if detail else summary_neighbors(lines))
            if neighbors or any(re.search(r"total (?:cdp )?entries displayed\s*:\s*0\b", line, re.I) for line in lines):
                return [dict(row, command=name) for row in neighbors]
    return None


@lru_cache(maxsize=2048)
def projection(library, identifier, revision):
    # Only compact parsed facts survive the request. A replaced/deleted file invalidates the key.
    available = commands(library.read_payload(identifier))
    neighbors = cdp_facts(available)
    return neighbors, snapshot_evidence(available) if neighbors is not None else None, routing_facts(available)


def snapshot_neighbors(library, identifier, evidence=None, routing=None):
    try:
        if hasattr(library, "root") and not re.fullmatch("[0-9a-f]{32}", identifier):
            return None
        stat = (library.root / (identifier + ".json")).stat() if hasattr(library, "root") else None
        neighbors, details, facts = projection(library, identifier, (stat.st_mtime_ns, stat.st_size) if stat else None)
        if evidence is not None and neighbors is not None:
            evidence[identifier] = details
        if routing is not None:
            routing.update(facts)
        return neighbors
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        return None




def mac_key(value):
    compact = re.sub(r"[^0-9a-f]", "", value.casefold())
    return ":".join(compact[i:i + 2] for i in range(0, 12, 2)) if len(compact) == 12 else ""


def snapshot_evidence(available):
    arp, ip_by_mac, ports = defaultdict(set), defaultdict(set), defaultdict(set)
    for line in command_lines(available.get("show ip arp")) or []:
        if match := ARP_LINE.match(line):
            address = mac_key(match[2])
            arp[match[1]].add(address)
            ip_by_mac[address].add(match[1])
    for line in command_lines(available.get("show mac address-table")) or []:
        if match := MAC_LINE.match(line):
            ports[interface_key(match[2])].add(mac_key(match[1]))
    uptime = base_mac = ""
    for line in command_lines(available.get("show version")) or []:
        if match := re.search(r"\bBase (?:ethernet\s+)?MAC Address\s*:\s*" + MAC, line, re.I):
            base_mac = mac_key(match[1])
        if match := re.match(r"\s*\S+\s+uptime is\s+(.+)$", line, re.I):
            uptime = match[1].strip()
    stats = {port: {"mac": len(macs), "arp": len(set().union(*(ip_by_mac[value] for value in macs)))}
             for port, macs in ports.items()}
    return {"baseMac": base_mac, "uptime": uptime, "ports": stats}, arp


def select_snapshots(library, site, evidence=None, routing=None):
    latest, selected, cache = {}, {}, {}
    for asset, identifier, address, stamp in library.snapshot_candidates(site):
        if asset in selected and routing is None:
            continue
        latest.setdefault(asset, stamp)
        if inventory_ip(site[asset]["values"]) != address:
            continue
        if identifier not in cache:
            facts = {}
            cache[identifier] = snapshot_neighbors(library, identifier, evidence, facts), facts
        neighbors, facts = cache[identifier]
        if routing is not None and facts:
            slots = routing.setdefault(asset, {})
            for slot, rows in facts.items():
                slots.setdefault(slot, (stamp, rows))
        if neighbors is not None:
            selected.setdefault(asset, (stamp, identifier, neighbors))
    return latest, selected




def inventory_lookup(assets, representatives):
    by_ip, by_name, by_short = defaultdict(set), defaultdict(set), defaultdict(set)
    for item in assets:
        values, key = item["values"], representatives.get(item["id"], item["id"])
        if ip := inventory_ip(values):
            by_ip[ip].add(key)
        if name := name_key(values.get("Hostname", "")):
            by_name[name].add(key)
            by_short[name.split(".", 1)[0]].add(key)
    return by_ip, by_name, by_short


def match_neighbor(record, lookup):
    by_ip, by_name, by_short = lookup
    key = name_key(record["name"])
    ip = by_ip.get(record["ip"], set())
    name = by_name.get(key, set()) or by_short.get(key.split(".", 1)[0], set())
    candidates = (ip & name) if ip and name else (ip or name)
    if len(candidates) == 1:
        return next(iter(candidates)), ""
    return None, "ambiguous" if candidates or (ip and name) else "unmatched"


def site_diagram(assets, library, requested_site="", ping_history=None, *, representatives_out=None, snapshot_data=None, roles=None):
    active = [item for item in assets if not item.get("demo")]
    groups, labels = defaultdict(dict), {}
    for item in active:
        location = item["values"].get("Site", "").strip()
        if location:
            key = location.casefold()
            groups[key][item["id"]] = item
            labels.setdefault(key, location)
    sites = [{"key": key, "label": labels[key]} for key in sorted(labels)]
    key = requested_site.strip().casefold() if isinstance(requested_site, str) else ""
    if key not in groups:
        key = "ldc" if "ldc" in groups else next(iter(sorted(groups)), "")
    selected_site = key
    site = groups.get(key, {})
    evidence = {}
    latest, selected = snapshot_data if snapshot_data is not None else select_snapshots(library, site, evidence)
    ping = ping_history.matching_assets(site.values()) if ping_history and site else {}
    active_by_id = {item["id"]: item["values"] for item in active}
    arp = defaultdict(set)
    for _, reports in evidence.values():
        for ip, macs in reports.items():
            arp[ip].update(macs)
    representatives, identities, aliases = {}, {}, Counter()
    for key, item in site.items():
        if key not in selected:
            continue
        name = name_key(item["values"].get("Hostname", ""))
        if not name:
            continue
        try:
            ip = IPv4Address(inventory_ip(item["values"]))
        except ValueError:
            continue
        # One collector response can be attached to duplicate inventory rows.
        identity = (name, ip, selected[key][1])
        representative = identities.setdefault(identity, key)
        representatives[key] = representative
        aliases[representative] += 1
    if representatives_out is not None:
        representatives_out.update(representatives)
    unique = {key: item for key, item in site.items() if representatives.get(key, key) == key}
    lookup = inventory_lookup(active, representatives)
    observations, excluded, peer_kinds = defaultdict(dict), Counter(), defaultdict(set)
    discovered, discovered_links = {}, defaultdict(dict)
    for own, (stamp, identifier, neighbors) in selected.items():
        if own not in unique:
            continue
        for record in neighbors:
            peer, reason = match_neighbor(record, lookup)
            reading = {"from": own, "local": record["local"], "remote": record["remote"], "stamp": stamp,
                       "snapshot": identifier}
            if peer == own:
                excluded["self"] += 1
                continue
            if not peer or peer not in site:
                category = "Outside site" if peer else "Ambiguous match" if reason == "ambiguous" else "CDP only"
                label, address = record["name"].strip(), record["ip"]
                identity = ("asset", peer) if peer else ("cdp", name_key(label), address)
                if not address and not label:
                    identity += (own, record["local"], record["remote"])
                if identity not in discovered:
                    discovered[identity] = {"id": "cdp:" + str(len(discovered) + 1), "name": label or address or "Unnamed CDP peer",
                                            "ip": address, "type": cdp_kind(record, ""), "model": record["platform"],
                                            "category": category, "site": active_by_id.get(peer, {}).get("Site", "")}
                remote = discovered[identity]["id"]
                edge = (own, remote, interface_key(record["local"]), interface_key(record["remote"]))
                discovered_links[edge][own] = reading
                continue
            peer_kinds[peer].add(cdp_kind(record, ""))
            ends = tuple(sorted(((own, interface_key(record["local"])), (peer, interface_key(record["remote"])))))
            observations[ends][own] = reading
    links, connected = [], set()
    for ((left, _), (right, _)), records in sorted(observations.items()):
        links.append({"a": left, "b": right, "observations": list(records.values()), "bilateral": len(records) == 2})
        connected.update((left, right))
    connected.update(own for own, _, _, _ in discovered_links)
    nodes = []
    for key, item in unique.items():
        val = item["values"]
        ip = inventory_ip(val)
        model = val.get("Model", "")
        role = val.get("Device_Type", "")
        kind = cdp_kind({"platform": model, "capabilities": role}, role)
        observed = peer_kinds[key] - {"Unknown"}
        if kind == "Unknown" and len(observed) == 1:
            kind = next(iter(observed))
        level = role_level(role) if kind in {"Switch", "Core Switch"} else 0
        stamp, identifier, _ = selected.get(key, ("", "", ()))
        status = ping.get(key, {})
        context = evidence.get(identifier, ({}, {}))[0]
        nodes.append({
            "id": key, "name": val.get("Hostname") or ip or "Unnamed asset", "ip": ip, "model": model,
            "type": kind, "switch": kind in {"Switch", "Core Switch"}, "cdp": stamp, "snapshot": identifier,
            "role": SWITCH_ROLES[level], "roleSource": "Inventory Device_Type: " + role if level else "",
            "candidate": "candidate" in role.casefold() if level else False,
            "older": bool(stamp and stamp != latest.get(key)), "linked": key in connected, "rows": aliases.get(key, 1),
            "building": val.get("Building", ""), "room": val.get("Room", ""), "floor": val.get("Floor", ""),
            "ping": status.get("status", ""), "pingTime": status.get("time", ""), **context,
        })
    nodes.sort(key=lambda item: item["name"].casefold())
    if roles is not None:
        for node in nodes:
            fact=roles.get(node["id"],{})
            role=fact.get("role","Unknown")
            node["role"]={"Dedicated Core":"Core","Site Core":"Core","Distribution Switch":"Distribution",
                          "Access Switch":"Access","Transit Switch":"Transit"}.get(role,"")
            node["switch"]=bool(node["role"]) or role=="Unclassified Switch"
            node["type"]="Switch" if node["switch"] else role
            node["deviceRole"]=role
            node["candidate"]=fact.get("confidence") in ("Low","Conflict")
            node["roleSource"]=role+" · "+fact.get("confidence","Unknown")
    apply_hierarchy(nodes, links)
    for node in (*nodes, *discovered.values()):
        matches = arp[node["ip"]]
        node["arpMac"] = next(iter(matches)) if len(matches) == 1 else ""
    external_links = [{"a": own, "b": remote, "observations": list(records.values()), "bilateral": False}
                      for (own, remote, _, _), records in discovered_links.items()]
    return {
        "sites": sites, "site": selected_site, "nodes": nodes, "links": links, "inventoryRows": len(site),
        "discovered": list(discovered.values()), "discoveredLinks": external_links,
        "excluded": sum(excluded.values()),
        "reported": sum(bool(node["cdp"]) for node in nodes),
        "latest": max((node["cdp"] for node in nodes if node["cdp"]), key=datetime.fromisoformat, default=""),
        "checked": datetime.now().astimezone().isoformat(timespec="seconds"),
    }


def apply_hierarchy(nodes, links):
    by_id = {node["id"]: node for node in nodes}
    names = {node["id"]: node["name"].casefold() for node in nodes}
    adjacent = {key: set() for key in by_id}
    for link in links:
        left, right = link["a"], link["b"]
        adjacent[left].add(right)
        adjacent[right].add(left)
    switch_degree = {key: sum(by_id[peer]["switch"] for peer in peers) for key, peers in adjacent.items()}
    remaining = set(by_id)
    for first in by_id:
        if first not in remaining:
            continue
        component, frontier = [first], deque([first])
        remaining.remove(first)
        while frontier:
            for peer in sorted(adjacent[frontier.popleft()] & remaining, key=names.__getitem__):
                component.append(peer)
                frontier.append(peer)
                remaining.remove(peer)
        if len(component) == 1:
            by_id[first].update(component=first, tier=0, order=0)
            continue
        rank = sorted(component, key=lambda key: (-switch_degree[key], -len(adjacent[key]), names[key]))
        roots = [key for key in rank if by_id[key]["role"] == "Core"]
        core_known = bool(roots)
        if not roots:
            roots = [next((key for key in rank if by_id[key]["role"] == "Distribution"), rank[0])]
        depth = dict.fromkeys(roots, 0)
        frontier = deque(roots)
        while frontier:
            parent = frontier.popleft()
            for peer in sorted(adjacent[parent] - depth.keys(), key=names.__getitem__):
                depth[peer] = depth[parent] + 1
                frontier.append(peer)
        for order, (key, hops) in enumerate(depth.items()):
            node = by_id[key]
            tier = max(hops, 2) if core_known and node["role"] == "Access" else hops
            node.update(component=roots[0], tier=tier, order=order)


def all_diagram(assets, library, roles=None):
    """Join device and interface evidence before aggregating site pairs."""
    active = {row["id"]: row for row in assets if not row.get("demo")}
    sites, membership = {}, {}
    for key, row in active.items():
        label = row["values"].get("Site", "").strip()
        if label:
            site = label.casefold()
            membership[key] = site
            sites.setdefault(site, {"key": site, "label": label, "devices": [], "reported": 0, "latest": ""})
    routing = {}
    _, selected = select_snapshots(library, {k: active[k] for k in membership}, routing=routing)
    representatives, identities = {}, {}
    for key, site in membership.items():
        values = active[key]["values"]
        name, ip = values.get("Hostname", "").strip(), inventory_ip(values)
        if key in selected and name and ip:
            rep = identities.setdefault((site, name_key(name), ip, selected[key][1]), key)
            representatives[key] = rep
            if rep != key:
                continue
        unit = sites[site]
        unit["devices"].append({"id": key, "name": name, "ip": ip, "role":(roles or {}).get(key,{}).get("role","")})
        if key in selected:
            unit["reported"] += 1
            stamp = selected[key][0]
            if not unit["latest"] or datetime.fromisoformat(stamp) > datetime.fromisoformat(unit["latest"]):
                unit["latest"] = stamp
    lookup = inventory_lookup(active.values(), representatives)
    edges = {}
    ambiguous = 0
    for key, (stamp, _, neighbors) in selected.items():
        if representatives.get(key, key) != key:
            continue
        for n in neighbors:
            peer, reason = match_neighbor(n, lookup)
            if reason == "ambiguous":
                ambiguous += 1
            if peer not in membership or membership[key] == membership[peer]:
                continue
            left, right, local, remote = key, peer, n["local"], n["remote"]
            if membership[left] > membership[right]:
                left, right, local, remote = right, left, remote, local
            identity = (left, interface_key(local), right, interface_key(remote))
            link = edges.setdefault(identity, {"a": membership[left], "b": membership[right],
                "from": left, "to": right, "local": local, "remote": remote, "seen": {}})
            link["protocol"] = "cdp"
            link.setdefault("commands", {})[membership[key]] = n["command"]
            link["seen"][membership[key]] = stamp
    routed, unknown, skipped = routing_links(routing, membership, representatives)
    return {"sites": sorted(sites.values(), key=lambda x: x["key"]), "links": list(edges.values()),
            "routing": routed, "unknown": unknown, "skipped": skipped,
            "ambiguous": ambiguous, "checked": datetime.now().astimezone().isoformat(timespec="seconds")}
