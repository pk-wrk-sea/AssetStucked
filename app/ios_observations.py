"""Interpret read-only IOS and IOS XE output stored with a configuration."""
from ipaddress import IPv4Interface, ip_address
import re


CLI_ERROR = re.compile(r"^\s*%?\s*(?:Invalid input|Invalid command|Incomplete command|Ambiguous command|Authorization failed|Permission denied)", re.I)
INTERFACE_ALIASES = {
    "fa": "fastethernet", "gi": "gigabitethernet", "gig": "gigabitethernet",
    "te": "tengigabitethernet", "twe": "twentyfivegige", "tw": "twogigabitethernet",
    "fo": "fortygigabitethernet", "hu": "hundredgige", "et": "ethernet", "eth": "ethernet",
    "vl": "vlan", "lo": "loopback", "po": "port-channel", "tu": "tunnel", "se": "serial",
}
IP_BRIEF = re.compile(r"^(\S+)\s+(\S+)\s+(?:YES|NO)\s+\S+\s+(.+?)\s+(\S+)\s*$", re.I)
DESCRIPTION = re.compile(r"^(\S+)\s+(up|down|admin down|administratively down|deleted|reset|testing)\s+(\S+)(?:\s+(.*))?$", re.I)
PORT_STATUS = re.compile(r"^(\S+).*?\s+(connected|notconnect|disabled|err-disabled|inactive|monitoring|sfpAbsent|suspended|faulty|xcvrInval|notpresent)\s+(trunk|routed|\d+|unassigned)\s+\S+\s+\S+", re.I)
VLAN_BRIEF = re.compile(r"^\s*(\d+)\s+(.+?)\s+(active|act/unsup|suspended|shutdown|act/lshut|sus/lshut|unsup)(?:\s|$)", re.I)
ROUTE_COMMAND = re.compile(r"show ip route(?: vrf (\S+))?(?: 0\.0\.0\.0(?: 0\.0\.0\.0|/0)?)?")
DEFAULT_ENTRY = re.compile(r"^\s*([A-Z][A-Z0-9*+\s-]*?)\s+0\.0\.0\.0/0(?:\s+|$)(.*)$")
ROUTE_VIA = re.compile(r"(?:\[(\d+)/(\d+)\]\s+)?via\s+(\d+(?:\.\d+){3})(?:,\s*(.*))?", re.I)
ROUTE_DETAIL = re.compile(r'Known via "([^"]+)"(?:, distance (\d+), metric (\d+))?', re.I)
VIA_INTERFACE = re.compile(r"\bvia\s+(\S+)\s*$", re.I)
IPV4 = re.compile(r"\d{1,3}(?:\.\d{1,3}){3}")


def interface_key(name):
    match = re.fullmatch(r"([a-z-]+)([0-9][a-z0-9./:-]*)", name.casefold())
    if not match:
        return name.casefold()
    prefix, number = match.groups()
    return INTERFACE_ALIASES.get(prefix, prefix) + number


def new_port(name, evidence=None):
    mode = "SVI" if interface_key(name).startswith("vlan") else "Unspecified"
    return {
        "name": name, "mode": mode, "accessVlan": "", "trunkVlans": [], "nativeVlan": "", "voiceVlan": "",
        "description": "", "guard": "", "role": "Unconfirmed", "addresses": [], "vrf": "",
        "admin": "", "status": "", "protocol": "", "linkState": "", "operVlan": "",
        "_portfast": None, "evidence": [evidence] if evidence else [],
    }


def interface_address(port, setting):
    parts = setting.split()
    address = kind = ""
    try:
        if len(parts) >= 4 and parts[:2] == ["ip", "address"]:
            address = str(IPv4Interface(parts[2] + "/" + parts[3]))
            kind = "Secondary" if "secondary" in parts[4:] else "Primary"
        elif len(parts) >= 3 and parts[:2] == ["ipv6", "address"]:
            if ip_address(parts[2].split("/", 1)[0]).version == 6:
                address = parts[2]
                kind = "IPv6 link-local" if "link-local" in parts[3:] else "IPv6"
    except ValueError:
        return False
    if not address:
        return False
    port["addresses"].append({"address": address, "kind": kind})
    if port["mode"] == "Unspecified":
        port["mode"] = "Layer 3"
    return True


def source(command, number, text):
    return {"command": command, "line": number, "text": text}


def command_lines(entry):
    if not entry or entry.get("available") is False or not entry["output"].strip():
        return None
    lines = entry["output"].splitlines()
    if any(CLI_ERROR.match(line) for line in lines):
        return None
    return lines


def add_ip_brief(port, match):
    _, address, status, protocol = match.groups()
    if IPV4.fullmatch(address) and all(item["address"].partition("/")[0] != address for item in port["addresses"]):
        port["addresses"].append({"address": address, "kind": "Observed"})
    port["status"], port["protocol"] = status, protocol


def add_description(port, match):
    _, status, protocol, description = match.groups()
    port["description"] = description or port["description"]
    port["status"], port["protocol"] = status, protocol


def add_port_status(port, match):
    _, status, vlan = match.groups()
    port["linkState"] = status
    port["operVlan"] = vlan if vlan.isdecimal() else ""
    if port["mode"] == "Unspecified" and vlan.casefold() in {"trunk", "routed"}:
        port["mode"] = vlan.title() + " (observed)"
    if port["mode"] == "Unspecified" and port["operVlan"]:
        port["mode"] = "Access (observed)"


def add_interfaces(info, available):
    ports = {interface_key(port["name"]): port for port in info["interfaces"]}
    for command, pattern, apply in (
        ("show interfaces description", DESCRIPTION, add_description),
        ("show ip interface brief", IP_BRIEF, add_ip_brief),
        ("show interfaces status", PORT_STATUS, add_port_status),
    ):
        for number, line in enumerate(command_lines(available.get(command)) or [], 1):
            match = pattern.match(line)
            if not match:
                continue
            name = match[1]
            key = interface_key(name)
            if key not in ports:
                ports[key] = new_port(name)
                info["interfaces"].append(ports[key])
            apply(ports[key], match)
            ports[key]["evidence"].append(source(command, number, line))
    for port in ports.values():
        if port["status"].casefold() in {"admin down", "administratively down"}:
            port["admin"] = "Shutdown"
        elif port["status"].casefold() == "up":
            port["admin"] = "Enabled"
        port.pop("_portfast", None)


def add_vlans(info, available):
    vlans = {row["id"]: row for row in info["vlans"]}
    command = "show vlan brief"
    for number, line in enumerate(command_lines(available.get(command)) or [], 1):
        if not (match := VLAN_BRIEF.match(line)) or not 1 <= int(match[1]) <= 4094:
            continue
        identifier, name, status = match.groups()
        vlan = vlans.setdefault(identifier, {"id": identifier, "name": "", "status": "", "evidence": []})
        vlan.update(name=name.strip(), status=status)
        vlan["evidence"].append(source(command, number, line))
    info["vlans"] = sorted(vlans.values(), key=lambda row: int(row["id"]))


def outbound_interface(text):
    for part in reversed((text or "").split(",")):
        candidate = part.strip()
        if candidate.startswith("via "):
            candidate = candidate[4:]
        if re.fullmatch(r"[a-zA-Z][a-zA-Z-]*\d[\w./:-]*", candidate):
            return candidate
    return ""


def route_candidate(vrf, protocol, next_hop, interface, distance, metric, evidence):
    return {"family": "IP", "vrf": vrf, "protocol": protocol, "nextHop": next_hop, "interface": interface,
            "distance": distance or "", "metric": metric or "", "evidence": evidence}


def route_observations(vrf, command, lines):
    routes = []
    protocol = distance = metric = ""
    detail_source = entry_source = protocol_source = None
    gateway = None
    recognized = False
    in_descriptors = False
    for number, raw in enumerate(lines, 1):
        line = raw.strip()
        evidence = source(command, number, raw)
        if line.startswith(("Codes:", "Gateway of last resort", "% Network not in table", "% Subnet not in table")):
            recognized = True
            if line.startswith("Gateway of last resort is ") and (match := IPV4.search(line)):
                gateway = route_candidate(vrf, "Gateway of last resort", match[0], "", "", "", [evidence])
        if line.startswith("Routing entry for 0.0.0.0/0"):
            detail_source = evidence
        elif detail_source and (match := ROUTE_DETAIL.search(line)):
            protocol, distance, metric = match.groups()
            protocol_source = evidence
        elif detail_source and line.startswith("Routing Descriptor Blocks"):
            in_descriptors = True
        elif in_descriptors and (match := IPV4.match(line.lstrip("* "))):
            via = VIA_INTERFACE.search(line)
            detail_evidence = [ref for ref in (detail_source, protocol_source, evidence) if ref]
            routes.append(route_candidate(vrf, protocol or "Reported route", match[0],
                via[1].rstrip(",") if via else "", distance, metric, detail_evidence))
        elif in_descriptors and line.lstrip("* ").startswith("directly connected"):
            routes.append(route_candidate(vrf, protocol or "Directly connected", "", outbound_interface(line),
                distance, metric, [detail_source, evidence]))
        if match := DEFAULT_ENTRY.match(raw):
            protocol = match[1].strip(" *+")
            entry_source = evidence
            payload = match[2]
            recognized = True
        elif entry_source and raw[:1].isspace() and ROUTE_VIA.match(line):
            payload = line
        else:
            entry_source = None
            continue
        if match := ROUTE_VIA.match(payload):
            distance, metric, address, remainder = match.groups()
            refs = [entry_source, evidence] if entry_source != evidence else [evidence]
            routes.append(route_candidate(vrf, protocol, address, outbound_interface(remainder), distance, metric, refs))
        elif "directly connected" in payload:
            routes.append(route_candidate(vrf, protocol, "", outbound_interface(payload), "", "", [evidence]))
    if routes or gateway:
        return "Available", routes or [gateway]
    return ("None reported" if recognized and not detail_source else "Unrecognized output"), []


def add_routes(info, available):
    observations = {}
    for command, entry in available.items():
        match = ROUTE_COMMAND.fullmatch(command)
        if not match:
            continue
        vrf = match[1] or "Default"
        rows = command_lines(entry)
        status, routes = route_observations(vrf, command, rows) if rows else ("Unavailable", [])
        prior = observations.get(vrf)
        if prior is None or status == "Available" or prior["status"] in {"Unavailable", "Unrecognized output"}:
            observations[vrf] = {"vrf": vrf, "command": command, "status": status, "routes": routes}
    info["routingObservations"] = list(observations.values())
    info["observedRoutes"] = [row for result in observations.values() for row in result["routes"]]


POE_ROW = re.compile(
    r"^\s*(\S+)\s+(auto|static|never|off|on)\s+(on|off|faulty|denied|power-deny|searching|err-disabled|n/a)\s+"
    r"([\d.]+|n/a)\s+(.*?)\s+(\S+)\s+([\d.]+|n/a)\s*$", re.I)
CDP_PORTS = re.compile(r"^Interface:\s*([^,]+),\s*Port ID \(outgoing port\):\s*(.+)$", re.I)
CDP_PLATFORM = re.compile(r"^Platform:\s*(.*?),\s*Capabilities:\s*(.+)$", re.I)


def add_power(info, available):
    command = "show power inline"
    lines = command_lines(available.get(command))
    info["powerCollected"] = lines is not None
    ports = {interface_key(port["name"]): port for port in info["interfaces"]}
    for number, line in enumerate(lines or [], 1):
        match = POE_ROW.match(line)
        if not match:
            continue
        name, admin, state, watts, device, device_class, maximum = match.groups()
        evidence = source(command, number, line)
        row = {"name": name, "admin": admin, "status": state, "watts": watts, "device": device,
               "class": device_class, "maximum": maximum, "evidence": [evidence]}
        info["power"].append(row)
        if port := ports.get(interface_key(name)):
            port["poe"] = state + (" · " + watts + " W" if watts.casefold() != "n/a" else "")
            port["evidence"].append(evidence)


def cdp_neighbors(command, lines):
    neighbor = None
    for number, raw in enumerate(lines, 1):
        line = raw.strip()
        if line.casefold().startswith("device id:"):
            if neighbor and neighbor["local"] and neighbor["remote"]:
                yield neighbor
            neighbor = {"name": line.partition(":")[2].strip(), "local": "", "remote": "", "ip": "",
                        "platform": "", "capabilities": "", "evidence": [source(command, number, raw)]}
            continue
        if neighbor is None:
            continue
        if match := CDP_PORTS.match(line):
            neighbor["local"], neighbor["remote"] = (part.strip() for part in match.groups())
        elif match := CDP_PLATFORM.match(line):
            neighbor["platform"], neighbor["capabilities"] = (part.strip() for part in match.groups())
        elif not neighbor["ip"] and line.lower().startswith(("ip address:", "ipv4 address:")) and (match := IPV4.search(line)):
            neighbor["ip"] = match[0]
        else:
            continue
        neighbor["evidence"].append(source(command, number, raw))
    if neighbor and neighbor["local"] and neighbor["remote"]:
        yield neighbor


def role_level(text):
    match = re.search(r"\b(core|distribution|access)\b", text.casefold())
    return {"access": 1, "distribution": 2, "core": 3}.get(match[1], 0) if match else 0



def model_family(value):
    pid=re.sub(r"^(?:(?:CISCO(?: SYSTEMS)?|MERAKI|MOXA)\s+)+", "", value.strip().upper())
    if re.search(r"\b(?:PSU|PWR|GLC|STACK(?:WISE)?[- ]?MODULE|POWER SUPPLY|TRANSCEIVER|LINE[- ]?CARD|MODULES?|FLEXSTACK|FAN|COMPONENT)\b|^(?:SFP|QSFP|XFP|X2-|XENPAK|C3900-SPE|PWR|C\d+[-A-Z]*-NM-|C\d+[-A-Z]*-STACK|STACK-|WS-X|N[235679]K-(?:M|X|PWR)|C9\d{3}-LC|CAB-)",pid):
        return "Component"
    for pattern,kind in (
        (r"(?:MERAKI )?MX\d{2,4}\w*\b","Security & SD-WAN"),(r"MG\d{2,3}\w*\b","Cellular Gateway"),
        (r"MR\d{2,3}\w*\b|AIR-(?:AP|CAP|LAP|SAP)\d|(?:C|CW)91\d\d|AIR-OEAP","AP"),
        (r"CW?9800|AIR-CT|AIR-WLC","WLC"),(r"(?:CISCO)?VG[- ]?\d{3,4}|CATA?LYST VG\d","Voice Gateway"),
        (r"(?:ASA|FPR|FIREPOWER)[ -]?\d","Firewall"),(r"NPORT[ -]?\d","Serial Device Server"),
        (r"MS\d{2,4}\b|EDS[- ]?\d|WS-C\d|C(?:1000|1200|1300|2960|3560|3650|3750|3850|4500|65\d\d|68\d\d|9[2-6]\d\d)|N[235679]K-C|NEXUS\s*\d","Switch"),
        (r"ISR|ASR|CSR|IR\d|C8\d{3}|C1\d{3}[-_]|CISCO\d+","Router"),
        (r"CP-\d","IP Phone"),
    ):
        if re.match(pattern,pid):return kind
    return "Unknown"


def cdp_kind(edge, inventory_role):
    kind=model_family(edge["platform"])
    if kind!="Unknown":return kind
    if model_family(inventory_role)=="Component":return "Component"
    if re.search(r"\bvoice[ -]?gateway\b",inventory_role,re.I):return "Voice Gateway"
    if inventory_role in ("Security & SD-WAN","Cellular Gateway","Serial Device Server","Firewall"):return inventory_role
    data = " ".join((edge["platform"], edge["capabilities"], inventory_role)).casefold()
    if re.search(r"\b(?:phone|ipphone|cp-\d)", data):
        return "IP Phone"
    if re.search(r"\b(?:air-ct|c9800|cw9800|wlc|wireless controller)", data):
        return "WLC"
    if re.search(r"\b(?:air-(?:ap|cap|lap)\d|(?:c|cw)91\d{2}|access point\b|ap\b)", data):
        return "AP"
    if role_level(inventory_role) == 3:
        return "Core Switch"
    if re.search(r"\b(?:switch|catalyst|ws-c)", data) or role_level(inventory_role):
        return "Switch"
    return "Router" if "router" in data else "Unknown"


def add_topology(info, available, asset_role, peers, gateway=None):
    command = "show cdp neighbors detail"
    lines = command_lines(available.get(command))
    info["cdpCollected"] = lines is not None
    ports = {interface_key(port["name"]): port for port in info["interfaces"]}
    stp_roots = {}
    for key, port in ports.items():
        for sample in port.get("bpdu", []):
            if sample["role"].casefold() == "root" and sample["state"].casefold() == "forwarding":
                stp_roots[key] = sample["evidence"][0]
    for key, entry in available.items():
        if not re.fullmatch(r"show spanning-tree(?: vlan [0-9,-]+)?", key):
            continue
        for number, raw in enumerate(command_lines(entry) or [], 1):
            if match := re.match(r"^\s*(\S+)\s+Root\s+FWD\b", raw):
                stp_roots[interface_key(match[1])] = source(key, number, raw)
    seen = set()
    for edge in cdp_neighbors(command, lines or []):
        local = interface_key(edge["local"])
        dedupe = (local, edge["name"].casefold(), edge["remote"].casefold())
        if dedupe in seen:
            continue
        seen.add(dedupe)
        port = ports.get(local)
        far_role = peers.get(edge["ip"], "")
        edge["deviceType"] = cdp_kind(edge, far_role)
        core_candidate = bool(gateway and edge["ip"] == gateway["nextHop"] and edge["deviceType"] == "Switch")
        if core_candidate:
            edge["evidence"].extend(gateway["evidence"])
        near, far = role_level(asset_role), role_level(far_role)
        edge["direction"] = "Unknown"
        edge["basis"] = "Switch link" if "switch" in edge["capabilities"].casefold() else "CDP neighbor"
        if local in stp_roots:
            edge["direction"], edge["basis"] = "Uplink", "Likely · STP root port"
            edge["evidence"].append(stp_roots[local])
        elif near and far and near != far:
            edge["direction"] = "Uplink" if far > near else "Downlink"
            edge["basis"] = "Device roles · " + asset_role + " → " + far_role
        elif core_candidate:
            edge["direction"], edge["basis"] = "Uplink", "Candidate · management gateway IP"
        if port:
            port.setdefault("connected", []).append(edge["deviceType"])
            for ref in edge["evidence"]:
                if ref not in port["evidence"]:
                    port["evidence"].append(ref)
            if port["role"] == "Unconfirmed" and edge["direction"] != "Unknown":
                port["role"] = edge["direction"] + " (" + edge["basis"] + ")"
        info["neighbors"].append(edge)
    if role_level(asset_role) == 3:
        info["localDeviceType"] = "Core Switch"
