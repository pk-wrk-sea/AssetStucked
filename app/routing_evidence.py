"""Join routing, VLAN, STP and CDP evidence from a single saved IOS snapshot."""
from ipaddress import IPv4Address, IPv4Interface
import re

from ios_observations import command_lines, interface_key, source


ADDRESS = r"\d{1,3}(?:\.\d{1,3}){3}"
EIGRP = re.compile(rf"^\s*\d+\s+({ADDRESS})\s+(\S+)\s+\d+\s+")
OSPF = re.compile(rf"^\s*{ADDRESS}\s+\d+\s+(\S+)\s+\S+\s+({ADDRESS})\s+(\S+)\s*$")
SVI = re.compile(r"^vlan(\d+)$")
BPDU_PORT = re.compile(r"\bPort\s+\d+\s+\(([^)]+)\)\s+of\s+(\S+)\s+is\s+(\S+)(?:\s+(\S+))?", re.I)
BPDU_COUNTS = re.compile(r"^\s*BPDU:\s+sent\s+([\d,]+),\s+received\s+([\d,]+)", re.I)
WAN_VRF = re.compile(r"(?:^|[-_])(?:wan|isp|internet)(?:$|[-_])", re.I)


def vlan_tokens(text):
    ranges = []
    for token in text.strip().split(","):
        if match := re.fullmatch(r"(\d+)(?:-(\d+))?", token.strip()):
            low, high = int(match[1]), int(match[2] or match[1])
            if 1 <= low <= high <= 4094:
                ranges.append((low, high))
    return ranges


def vlan_scope(lines, vlan):
    # The default allowed list is broad. Keep that fact distinct from an explicit inclusion.
    scope = "Unconfirmed"
    for setting in lines:
        words = setting.casefold().strip().split(maxsplit=1)
        if not words:
            continue
        action, values = (words[0], words[-1]) if words[0] in {"add", "remove", "except"} else ("replace", words[0])
        ranges = vlan_tokens(values)
        includes = any(low <= vlan <= high for low, high in ranges)
        if action == "replace":
            broad = values == "all" or ranges == [(1, 4094)]
            scope = "Unconfirmed" if broad else "Allowed" if includes else ""
        elif action == "except":
            scope = "" if includes else "Unconfirmed"
        elif includes and action == "remove":
            scope = ""
        elif includes and action == "add" and scope != "Unconfirmed":
            scope = "Allowed"
    return scope


def trunk_observations(available):
    command = "show interfaces trunk"
    observed = {}
    allowed = False
    for number, raw in enumerate(command_lines(available.get(command)) or [], 1):
        line = raw.strip()
        if re.match(r"^Port\s+Vlans\b", line, re.I):
            allowed = bool(re.fullmatch(r"Port\s+Vlans allowed on trunk", line, re.I))
            continue
        parts = line.split(maxsplit=1)
        if allowed and len(parts) == 2 and re.fullmatch(r"(?:all|none|[\d,-]+)", parts[1], re.I):
            observed[interface_key(parts[0])] = (parts[1], source(command, number, raw))
        elif allowed and line and not re.fullmatch(r"[-\s]+", line):
            allowed = False
    return observed


def vlan_candidates(ports, trunk, vlan):
    matches = []
    for key, port in ports.items():
        observed = trunk.get(key)
        mode = port["mode"].casefold()
        if observed or mode.startswith("trunk") or port["trunkVlans"]:
            scope = vlan_scope([observed[0]] if observed else port["trunkVlans"], vlan)
            if scope:
                refs = [observed[1]] if observed else [ref for ref in port["evidence"] if "switchport trunk" in ref["text"]]
                matches.append({"port": port["name"], "kind": "Trunk", "scope": scope, "evidence": refs})
        elif str(vlan) in {port["accessVlan"], port["operVlan"]}:
            matches.append({"port": port["name"], "kind": "Access", "scope": "Member",
                            "evidence": [ref for ref in port["evidence"] if "switchport access vlan" in ref["text"] or ref.get("command") == "show interfaces status"]})
    return sorted(matches, key=lambda row: row["scope"] == "Unconfirmed")


def add_neighbors(info, available):
    ports = {interface_key(port["name"]): port for port in info["interfaces"]}
    trunk = trunk_observations(available)
    routes = info["observedRoutes"] + [route for route in info["routes"] if route.get("kind") == "Static default"]
    seen = set()
    for command, entry in available.items():
        pattern = re.fullmatch(r"show ip (eigrp|ospf)(?: vrf (\S+))? neighbors?(?: detail)?", command)
        if not pattern:
            continue
        protocol, explicit_vrf = pattern.groups()
        for number, raw in enumerate(command_lines(entry) or [], 1):
            match = (EIGRP if protocol == "eigrp" else OSPF).match(raw)
            if not match:
                continue
            address, interface = match.groups()[-2:]
            try:
                IPv4Address(address)
            except ValueError:
                continue
            key = interface_key(interface)
            port = ports.get(key)
            vrf = explicit_vrf or (port and port["vrf"]) or "Default"
            unicity = (protocol, vrf.casefold(), address, key)
            if unicity in seen:
                continue
            seen.add(unicity)
            scope = SVI.fullmatch(key)
            vlan = int(scope[1]) if scope else None
            ev = [source(command, number, raw)]
            default = next((row for row in routes if row["nextHop"] == address and row["vrf"].casefold() == vrf.casefold()
                            and (not row["interface"] or interface_key(row["interface"]) == key)), None)
            role = "WAN · VRF " + vrf if WAN_VRF.search(vrf) else "Default-route uplink" if default else "Routing neighbor"
            if port and WAN_VRF.search(vrf):
                ev += [ref for ref in port["evidence"] if "vrf forwarding " in ref["text"].casefold()]
            if default:
                ev += default["evidence"]
            result = {"protocol": protocol.upper(), "address": address, "interface": interface, "vrf": vrf,
                      "state": match[1] if protocol == "ospf" else "", "role": role, "vlan": vlan,
                      "members": vlan_candidates(ports, trunk, vlan) if vlan else [], "evidence": ev}
            info["routingNeighbors"].append(result)
            if port:
                if "routingRoles" not in port:
                    port["routingRoles"] = []
                port["routingRoles"].append(f"{role} · {result['protocol']} {address}")
                port["evidence"].extend(ref for ref in ev if ref not in port["evidence"])


def add_bpdu(info, available):
    command = "show spanning-tree detail"
    measured = {}
    port = None
    for number, raw in enumerate(command_lines(available.get(command)) or [], 1):
        if match := BPDU_PORT.search(raw):
            interface, scope, role, state = match.groups()
            header = source(command, number, raw)
            port = (interface_key(interface), scope, role, state or "", header)
        elif port and (match := BPDU_COUNTS.match(raw)):
            key, scope, role, state, header = port
            record = {"scope": scope, "role": role, "state": state, "sent": int(match[1].replace(",", "")),
                      "received": int(match[2].replace(",", "")), "evidence": [header, source(command, number, raw)]}
            measured.setdefault(key, {})[scope] = record
            port = None
    for port in info["interfaces"]:
        samples = list(measured.get(interface_key(port["name"]), {}).values())
        port["bpdu"] = samples
        if samples:
            port["bpduSent"] = sum(sample["sent"] for sample in samples)
            port["bpduReceived"] = sum(sample["received"] for sample in samples)
            for sample in samples:
                port["evidence"] += sample["evidence"]


def add_bpdu_assessment(info):
    links = {}
    for edge in info["neighbors"]:
        links.setdefault(interface_key(edge["local"]), set()).add(edge["deviceType"])
    for port in info["interfaces"]:
        received = port.get("bpduReceived")
        endpoints = links.get(interface_key(port["name"]), set())
        if received is None:
            assessment = "Counters unavailable"
        elif received > 0:
            assessment = "BPDU received"
        elif endpoints & {"Switch", "Core Switch", "Core candidate", "AP", "WLC", "Router"} or port.get("routingRoles"):
            assessment = "Network link"
        elif port["mode"].casefold().startswith("access") and (port["linkState"] == "connected" or
                (port["status"].casefold() == "up" and port["protocol"].casefold() == "up")):
            assessment = "Client access · review" if "IP Phone" in endpoints else "Access · verify client"
        else:
            assessment = "Review port role"
        port["bpduAssessment"] = assessment


def management_gateway(info, capture):
    address = capture.get("address", "")
    networks = []
    for port in info["interfaces"]:
        names = [ip["address"] for ip in port["addresses"] if ip["address"].split("/")[0] == address]
        if not SVI.fullmatch(interface_key(port["name"])):
            continue
        for name in names:
            if "/" in name and ":" not in name:
                networks.append(IPv4Interface(name).network)
    for route in info["routes"]:
        if route.get("kind") == "Management gateway":
            try:
                gateway = IPv4Address(route["nextHop"])
            except ValueError:
                continue
            if not networks or any(gateway in network for network in networks):
                return route
    return None


def gateway_interface(entry, address):
    interface = ""
    for number, raw in enumerate(command_lines(entry) or [], 1):
        if not raw[:1].isspace():
            match = re.fullmatch(r"interface (Vlan\d+)", raw.strip(), re.I)
            interface = match[1] if match else ""
        elif interface:
            match = re.match(r"^\s*(ip address|standby \d+ ip|vrrp \d+ ip)\s+(\S+)", raw, re.I)
            if match and match[2] == address:
                kind = "Interface address" if match[1].casefold() == "ip address" else "Shared gateway · " + (
                    "HSRP" if match[1].casefold().startswith("standby") else "VRRP")
                return {"interface": interface, "kind": kind, "line": number, "text": raw.strip()}
    return None
