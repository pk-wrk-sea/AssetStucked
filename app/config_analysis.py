"""Extract config evidence and compare saved command output offline."""
from difflib import SequenceMatcher
from ipaddress import ip_address
import re

from ios_observations import add_interfaces, add_power, add_routes, add_topology, add_vlans, interface_address, new_port
from routing_evidence import add_bpdu, add_bpdu_assessment, add_neighbors, management_gateway

PAGE_SIZE = 120
MAX_DIFF_LINES = 20_000
RUNNING_ALIASES = {"sh run", "sh running-config", "show run", "show running-config"}
COMMAND_ALIASES = {
    "show int des": "show interfaces description", "show int description": "show interfaces description",
    "show ip int br": "show ip interface brief", "show ip int brief": "show ip interface brief",
    "show int status": "show interfaces status", "show ver": "show version", "show inv": "show inventory",
    "show ip ospf ne": "show ip ospf neighbor", "show ip eigrp nei": "show ip eigrp neighbors",
    "show spanning-tree det": "show spanning-tree detail", "show interfaces tru": "show interfaces trunk",
}
CONFIG_ERRORS = re.compile(r"^\s*(?:%\s*(?:Invalid input|Incomplete command|Ambiguous command|Authorization failed)|Invalid command|Permission denied)", re.I)
PORTFAST_DEFAULT = re.compile(r"spanning-tree portfast (?:edge )?default", re.I)
GUARD_DEFAULT = re.compile(r"spanning-tree portfast (?:edge )?bpduguard default", re.I)
PORTFAST = re.compile(r"spanning-tree portfast(?: (?:edge|disable|trunk|edge trunk))?", re.I)
GUARD = re.compile(r"spanning-tree bpduguard (enable|disable)", re.I)
ROUTER = re.compile(r"router (ospf|ospfv3|eigrp|bgp|isis|rip)(?:\s+(.+))?", re.I)
DEFAULT_ROUTE = re.compile(r"(ip|ipv6) route (?:vrf (\S+) )?(?:0\.0\.0\.0 0\.0\.0\.0|::/0)\s+(.+)", re.I)
CLI_PROMPT = re.compile(r"^(?:[-\w./:@()]+|\([^)\r\n]+\))\s*[#>]")


def command_key(command):
    key = " ".join(command.casefold().split())
    return "show running-config" if key in RUNNING_ALIASES else COMMAND_ALIASES.get(key, key)


def commands(capture):
    return {command_key(log["command"]): log for log in capture["commands"]}


def reference(line, text):
    return {"line": line, "text": text}


def interface_guard(port, default_portfast, default_guard):
    if port["guard"]:
        return port["guard"]
    portfast = port["_portfast"]
    if default_guard and (
        (portfast is not None and portfast[0] is True)
        or (portfast is None and default_portfast and port["mode"] == "Access")
    ):
        port["evidence"].append(default_guard)
        port["evidence"].append(portfast[1] if portfast else default_portfast)
        return "Enabled by default"
    return "Unset"


def parse_interface(port, setting, line):
    lower = setting.casefold()
    if lower.startswith("description "):
        port["description"] = setting.partition(" ")[2]
    elif lower.startswith("switchport mode "):
        port["mode"] = setting.split(maxsplit=2)[2].title()
    elif lower == "no switchport":
        port["mode"] = "Routed"
    elif lower.startswith("switchport access vlan "):
        port["accessVlan"] = setting.split()[3]
    elif lower.startswith("switchport voice vlan "):
        port["voiceVlan"] = setting.split()[3]
    elif lower.startswith("switchport trunk native vlan "):
        port["nativeVlan"] = setting.split()[4]
    elif lower.startswith("switchport trunk allowed vlan "):
        port["trunkVlans"].append(setting.split(maxsplit=4)[4])
    elif lower in {"shutdown", "no shutdown"}:
        port["admin"] = "Shutdown" if lower == "shutdown" else "Enabled"
    elif lower.startswith(("vrf forwarding ", "ip vrf forwarding ")):
        port["vrf"] = setting.split()[-1]
    elif guard := GUARD.fullmatch(setting):
        port["guard"] = "Enabled" if guard[1].casefold() == "enable" else "Disabled"
    elif PORTFAST.fullmatch(setting):
        port["_portfast"] = (not lower.endswith("disable"), reference(line, setting))
    elif not interface_address(port, lower):
        return
    port["evidence"].append(reference(line, setting))


def route_fields(arguments):
    destination = []
    for token in arguments.split(maxsplit=2)[:2]:
        if token.isdecimal() or token.casefold() in {"global", "name", "tag", "track", "permanent", "nexthop-vrf"}:
            break
        destination.append(token)
    next_hop = interface = ""
    for token in destination:
        try:
            ip_address(token)
        except ValueError:
            if not interface:
                interface = token
        else:
            next_hop = token
    return next_hop, interface


def configured_vlans(setting, number):
    members = []
    for token in setting.split(","):
        parts = token.split("-", 1)
        if not all(value.isdecimal() and 1 <= int(value) <= 4094 for value in parts):
            return []
        start, end = int(parts[0]), int(parts[-1])
        members.extend({"id": str(identifier), "name": "", "status": "", "evidence": [reference(number, "vlan " + setting)]}
                       for identifier in range(start, end + 1))
    return members


def read_config(info, lines):
    port, vlan_group = None, []
    vlans = {}
    default_guard = default_portfast = None
    for number, raw in enumerate(lines, 1):
        line = raw.strip()
        if not line:
            continue
        if raw[0].isspace() and port:
            parse_interface(port, line, number)
            continue
        if raw[0].isspace() and vlan_group:
            if line.casefold().startswith("name "):
                for vlan in vlan_group:
                    vlan["name"] = line[5:]
                    vlan["evidence"].append(reference(number, line))
            continue
        port, vlan_group = None, []
        if re.fullmatch(r"interface \S+", line, re.I):
            port = new_port(line.split()[1], reference(number, line))
            info["interfaces"].append(port)
        elif match := re.fullmatch(r"vlan ([0-9,-]+)", line, re.I):
            vlan_group = configured_vlans(match[1], number)
            vlans.update((vlan["id"], vlan) for vlan in vlan_group)
        elif match := ROUTER.fullmatch(line):
            info["protocols"].append({"protocol": match[1].upper(), "process": match[2] or "", "evidence": [reference(number, line)]})
        elif match := DEFAULT_ROUTE.fullmatch(line):
            next_hop, interface = route_fields(match[3])
            info["routes"].append({"family": match[1].upper(), "vrf": match[2] or "Default",
                                   "nextHop": next_hop, "interface": interface, "kind": "Static default",
                                   "evidence": [reference(number, line)]})
        elif match := re.fullmatch(r"ip default-gateway (\S+)", line, re.I):
            info["routes"].append({"family": "IP", "vrf": "Default", "nextHop": match[1], "interface": "",
                                   "kind": "Management gateway", "evidence": [reference(number, line)]})
        elif PORTFAST_DEFAULT.fullmatch(line):
            default_portfast = reference(number, line)
        elif GUARD_DEFAULT.fullmatch(line):
            default_guard = reference(number, line)
    for port in info["interfaces"]:
        port["guard"] = interface_guard(port, default_portfast, default_guard)
    info["vlans"] = list(vlans.values())


def overview(capture, driver, asset_role="", peers=None):
    available = commands(capture)
    info = {"commands": list(available), "config": "show running-config", "interfaces": [], "vlans": [], "routes": [],
            "protocols": [], "observedRoutes": [], "routingObservations": [], "power": [], "neighbors": [],
            "routingNeighbors": [], "localDeviceType": "Switch", "powerCollected": False, "cdpCollected": False}
    if driver not in {"cisco_ios", "cisco_xe"}:
        return info | {"message": "Overview supports Cisco IOS and IOS XE. Raw output and Compare are available for this capture."}
    entry = available.get(info["config"])
    lines = entry["output"].splitlines() if entry else []
    if not lines:
        info["message"] = "Collect show running-config to include configured addresses, routes and port settings."
    elif any(CONFIG_ERRORS.search(line) for line in lines[:12]):
        info["message"] = "The device returned a CLI error for show running-config. Review the raw output."
    elif not any(re.match(r"^(?:Building configuration|Current configuration\b|version\s|hostname\s|interface\s|router\s|ip route\s|ipv6 route\s|vlan\s)", line, re.I)
                 for line in lines):
        info["message"] = "The saved output could not be recognized as an IOS or IOS XE running configuration."
    else:
        read_config(info, lines)
    add_interfaces(info, available)
    add_vlans(info, available)
    add_routes(info, available)
    add_power(info, available)
    add_neighbors(info, available)
    add_bpdu(info, available)
    add_topology(info, available, asset_role, peers or {}, management_gateway(info, capture))
    add_bpdu_assessment(info)
    return info


def select_output(capture, command):
    if not isinstance(command, str) or command not in (available := commands(capture)):
        raise ValueError("Select a command from the saved configuration.")
    return available[command]["output"].splitlines()


def page_offset(page, total):
    if type(page) is not int or page < 0:
        raise ValueError("Choose a valid results page.")
    return min(page, max(0, (total - 1) // PAGE_SIZE)) * PAGE_SIZE


def raw_page(capture, command, page, line=None):
    lines = select_output(capture, command)
    if type(line) is int and line > 0:
        page = (line - 1) // PAGE_SIZE
    start = page_offset(page, len(lines))
    return {"rows": lines[start:start + PAGE_SIZE], "start": start, "total": len(lines), "size": PAGE_SIZE}


def diff_lines(capture, command):
    lines = select_output(capture, command)
    start, end = 0, len(lines)
    while start < end:
        text = lines[start].strip()
        if not text or command_key(CLI_PROMPT.sub("", text, count=1)) == command or (
            command == "show running-config" and (
                text.casefold() == "building configuration..." or
                re.fullmatch(r"Current configuration\s*:\s*\d+\s+bytes", text, re.I)
            )
        ):
            start += 1
        else:
            break
    while end > start and (not lines[end - 1].strip() or CLI_PROMPT.fullmatch(lines[end - 1].strip())):
        end -= 1
    return lines[start:end], start


def compare(before, after, command, changes_only, page):
    shared = [key for key in commands(after) if key in commands(before)]
    if not shared:
        return {"commands": [], "rows": [], "changes": 0, "total": 0, "size": PAGE_SIZE, "start": 0}
    if command not in shared:
        command = "show running-config" if "show running-config" in shared else shared[0]
    old, old_offset = diff_lines(before, command)
    new, new_offset = diff_lines(after, command)
    if max(len(old), len(new)) > MAX_DIFF_LINES:
        raise ValueError("This command exceeds 20,000 lines. Export both snapshots to compare them in an editor.")
    opcodes = SequenceMatcher(None, old, new).get_opcodes()
    chunks = [(tag, a, b, c, d) for tag, a, b, c, d in opcodes if tag != "equal" or not changes_only]
    total = sum(max(b - a, d - c) for _, a, b, c, d in chunks)
    start = page_offset(page, total)
    rows = []
    cursor = 0
    for tag, a, b, c, d in chunks:
        length = max(b - a, d - c)
        for index in range(max(0, start - cursor), min(length, start + PAGE_SIZE - cursor)):
            rows.append({
                "changed": tag != "equal",
                "before": [old_offset + a + index + 1, old[a + index]] if a + index < b else None,
                "after": [new_offset + c + index + 1, new[c + index]] if c + index < d else None,
            })
        cursor += length
        if cursor >= start + PAGE_SIZE:
            break
    return {"commands": shared, "command": command, "rows": rows, "start": start, "total": total,
            "size": PAGE_SIZE, "changes": sum(tag != "equal" for tag, *_ in opcodes)}
