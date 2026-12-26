"""Offline IPv4 topology. Only observations are exported, never whole configurations."""
from collections import defaultdict
from ipaddress import IPv4Address
import re

from ios_observations import IP_BRIEF, ROUTE_COMMAND, command_lines, interface_key, route_observations
from routing_evidence import EIGRP, OSPF

NEIGHBOR = re.compile(r"show ip (eigrp|ospf)(?: vrf (\S+))? (?:ne|nei|neig|neigh|neighb|neighbo|neighbors?)(?: detail)?")
AS_NUMBER = re.compile(r"(?:\bAS\s*\(?|AS Number\s*[:(]?\s*)(\d+)", re.I)
VRF = re.compile(r"(?:ip )?vrf forwarding (\S+)", re.I)


def usable(value):
    try:
        ip = IPv4Address(value)
        return not (ip.is_unspecified or ip.is_multicast or ip.is_loopback or ip.is_reserved)
    except ValueError:
        return False


def routing_facts(available):
    # Each slot replaces older evidence independently, including a successful empty table.
    result = {}
    addresses, vrfs, labels = defaultdict(set), {}, {}
    borrowed = set()
    lines = command_lines(available.get("show running-config")) or []
    port = None
    for line in lines:
        if line.startswith("interface "):
            name = line.split(" ", 1)[1].strip()
            port = interface_key(name)
            labels[port] = name
        elif port and line and not line[0].isspace():
            port = None
        elif port:
            setting = line.strip()
            if match := VRF.fullmatch(setting):
                vrfs[port] = match[1].casefold()
            elif setting.startswith("ip unnumbered "):
                borrowed.add(port)
            elif setting.startswith("ip address "):
                parts = setting.split()
                if len(parts) >= 4 and usable(parts[2]):
                    addresses[port].add(parts[2])
    brief = command_lines(available.get("show ip interface brief")) or []
    for line in brief:
        if match := IP_BRIEF.match(line.strip()):
            key = interface_key(match[1])
            labels.setdefault(key, match[1])
            if key not in borrowed and usable(match[2]):
                addresses[key].add(match[2])
    if labels or any("IP-Address" in line for line in brief):
        result["addresses"] = [(vrfs.get(key, "default"), ip, labels[key])
                               for key, ips in addresses.items() for ip in sorted(ips)]
    for cmd, entry in available.items():
        neighbor, default = NEIGHBOR.fullmatch(cmd), ROUTE_COMMAND.fullmatch(cmd)
        if not (neighbor or default) or entry.get("available") is False:
            continue
        lines = command_lines(entry)
        if not lines:
            if neighbor and not entry.get("output", "").strip():
                result[(neighbor[1], neighbor[2] or "default")] = []
            continue
        if default:
            vrf = default[1] or "default"
            status, rows = route_observations(vrf, cmd, lines)
            if status == "Unrecognized output":
                continue
            slot = result.setdefault(("default", vrf), [])
            for row in rows:
                if usable(row["nextHop"]):
                    slot.append({"protocol": "default", "peer": row["nextHop"], "local": row["interface"],
                                 "vrf": vrf, "via": row["protocol"], "command": cmd,
                                 "line": row["evidence"][-1]["line"]})
            continue
        proto, explicit = neighbor.groups()
        slot = result.setdefault((proto, explicit or "default"), [])
        asn = ""
        for number, line in enumerate(lines, 1):
            if proto == "eigrp" and (group := AS_NUMBER.search(line)):
                asn = group[1]
            match = (EIGRP if proto == "eigrp" else OSPF).match(line)
            if not match:
                continue
            address, local = match.groups()[-2:]
            if not usable(address):
                continue
            state = match[1] if proto == "ospf" else ""
            slot.append({"protocol": proto, "peer": address, "local": local, "state": state,
                         "asn": asn, "vrf": explicit or vrfs.get(interface_key(local), "default"),
                         "command": cmd, "line": number})
    return result


def routing_links(facts, membership, representatives):
    owners = defaultdict(set)
    observations = []
    for asset, slots in facts.items():
        if representatives.get(asset, asset) != asset:
            continue
        for slot, (stamp, rows) in slots.items():
            if slot == "addresses":
                for vrf, ip, port in rows:
                    owners[(vrf, ip)].add((asset, port, stamp))
            else:
                for item in rows:
                    observations.append((asset, stamp, item))
    reports = defaultdict(set)
    for asset, _, item in observations:
        if item["protocol"] != "default":
            reports[(asset, item["vrf"], item["protocol"], item["asn"])].add((interface_key(item["local"]), item["peer"]))
    paired, unresolved, skipped, unique = {}, [], [], set()
    for asset, stamp, record in observations:
        site, vrf, ip = membership[asset], record["vrf"], record["peer"]
        proto, local = record["protocol"], record["local"]
        marker = (asset, vrf, proto, record.get("asn"), ip, interface_key(local), record.get("state"))
        if marker in unique:
            continue
        unique.add(marker)
        row = {**record, "from": asset, "a": site, "seen": {site: stamp}}
        if proto == "ospf" and record["state"].split("/")[0].upper() != "FULL":
            skipped.append({**row, "reason": "OSPF adjacency is not FULL"})
            continue
        matches = owners.get((vrf, ip), set())
        # A router can repeat a borrowed address on several tunnels. Only an
        # exact reciprocal report can identify the interface in that case.
        if len(matches) > 1 and len({m[0] for m in matches}) == 1 and proto != "default":
            reverse = {m for m in matches
                       for port, addr in reports[(m[0], vrf, proto, record["asn"])]
                       if port == interface_key(m[1]) and any(a == asset and interface_key(p) == interface_key(local)
                                                             for a, p, _ in owners.get((vrf, addr), ()))}
            if len(reverse) == 1:
                matches = reverse
        if len(matches) != 1:
            unresolved.append({**row, "reason": "Ambiguous address" if matches else "No matching interface"})
            continue
        peer, remote, peer_time = next(iter(matches))
        target = membership[peer]
        if site == target:
            continue
        row.update(b=target, to=peer, remote=remote, addressTime=peer_time)
        ends = ((asset, interface_key(local)), (peer, interface_key(remote)))
        identity = (proto, vrf, record.get("asn"), ends if proto == "default" else tuple(sorted(ends)))
        # Multiple paths through different ports remain independently inspectable.
        if proto == "default":
            identity += (ip,)
        if identity not in paired:
            paired[identity] = row
        else:
            original = paired[identity]
            if original["b"] == site:
                original["seen"][site] = stamp
                original["reverse"] = {**record, "addressTime": peer_time}
    return list(paired.values()), unresolved, skipped
