"""Build reviewable Asset Inventory suggestions from a saved IOS capture."""
from ipaddress import IPv4Address
import re

from config_analysis import commands
from inventory import WORKBOOK_LABELS
from ios_observations import command_lines, model_family


REVIEW_FIELDS = ("Hostname", "IP Address", "Device_Type", "Model", "Serial", "Cisco_UDI",
                 "Cisco profile", "IOS_Version", "Software_Image")
HARDWARE_NAME = re.compile(r"(?:chassis(?:\s+\d+)?|physical chassis|switch(?:\s+stack)?\s+\d+(?:\s+chassis)?|member\s+\d+|\d+)", re.I)
HARDWARE_VALUES = re.compile(r"^\s*PID:\s*([^,]*),\s*VID:\s*([^,]*),\s*SN:\s*(\S+)", re.I)
IOS_VERSION = re.compile(r"\bVersion\s+([A-Za-z0-9.()_-]+)")
IMAGE = re.compile(r'^\s*System image file is\s+"([^"]+)"', re.I)
SHORT_IMAGE = re.compile(r"\(([A-Za-z0-9][A-Za-z0-9_-]+)\)\s*,\s*Version\b", re.I)
HOSTNAME = re.compile(r"^hostname\s+([A-Za-z0-9_.-]+)\s*$", re.I)


def proposal(value, command, line=None, detail=""):
    return {"value": value, "command": command, "line": line, "detail": detail}


def hardware_members(lines):
    members = []
    name = ""
    for number, line in enumerate(lines, 1):
        if match := re.match(r'^\s*NAME:\s*"([^"]+)"', line, re.I):
            name = match[1].strip()
        elif name and (match := HARDWARE_VALUES.match(line)):
            pid, vid, serial = (item.strip() for item in match.groups())
            # Modular Catalyst inventory also lists every FRU with the same
            # chassis prefix. Only accept the exact chassis label and matching PID.
            chassis_pid = re.fullmatch(r"Chassis\s+\d+\s+((?:WS-)?C(?:650[3469]|6513|6807)(?:-E|-XL|-V-E)?)", name, re.I)
            chassis = HARDWARE_NAME.fullmatch(name) or (chassis_pid and chassis_pid[1].casefold() == pid.casefold())
            if chassis and pid and serial and serial.upper() not in {"-", "N/A", "UNKNOWN", "UNSPECIFIED"}:
                if not any(member["serial"] == serial for member in members):
                    members.append({"id": str(number), "label": f"{name} · {pid} · {serial}", "pid": pid, "vid": vid,
                                    "serial": serial, "line": number})
            name = ""
    return members


def software(lines):
    matches = {}
    short_image = None
    for number, line in enumerate(lines, 1):
        if (match := IMAGE.match(line)) and "Software_Image" not in matches:
            matches["Software_Image"] = proposal(match[1], "show version", number)
        if not line.strip().casefold().startswith(("cisco ios software", "cisco ios xe software", "cisco ios-xe software")):
            continue
        if short_image is None and (image := SHORT_IMAGE.search(line)):
            short_image = proposal(image[1], "show version", number, "Software image identifier")
        platform = "IOS-XE" if re.search(r"\bIOS[ -]?XE\b|_IOSXE\b", line, re.I) else "IOS"
        existing = matches.get("Cisco profile")
        if existing and (existing["value"] == "IOS-XE" or platform == "IOS"):
            continue
        matches["Cisco profile"] = proposal(platform, "show version", number)
        if match := IOS_VERSION.search(line):
            matches["IOS_Version"] = proposal(match[1].rstrip(","), "show version", number)
        elif existing and platform != existing["value"]:
            matches.pop("IOS_Version", None)
    if short_image:
        matches["Software_Image"] = short_image
    return matches


def device_type(member, version_lines):
    if member:
        pid = member["pid"]
        family = model_family(pid)
        if family not in ("Unknown","Component"):
            return proposal(family, "show inventory", member["line"], pid)
    for number, line in enumerate(version_lines, 1):
        if line.startswith("Cisco IOS") and (match := re.search(r"\b(Switch|Router|Wireless Controller)\s+Software\b", line, re.I)):
            kind = match[1].title()
            return proposal("WLC" if kind == "Wireless Controller" else kind, "show version", number)
    return None


def ip_option(value, command, number=None, interface=""):
    try:
        address = IPv4Address(value.partition("/")[0])
    except ValueError:
        return None
    if address.is_unspecified or address.is_multicast or int(address) == 0xffffffff:
        return None
    return proposal(str(address), command, number, interface)


def ip_suggestions(address, running, brief):
    options = {}
    interface = ""
    if option := ip_option(address, "Collection target"):
        options[option["value"]] = option
    for number, line in enumerate(running, 1):
        if match := re.fullmatch(r"interface (\S+)", line, re.I):
            interface = match[1]
        elif not line[:1].isspace():
            interface = ""
        elif interface and (match := re.match(r"^\s+ip address (\S+) \S+", line, re.I)):
            if option := ip_option(match[1], "show running-config", number, interface):
                options.setdefault(option["value"], option)
    for number, line in enumerate(brief, 1):
        parts = line.split()
        if len(parts) >= 6 and parts[2].casefold() in {"yes", "no"}:
            if option := ip_option(parts[1], "show ip interface brief", number, parts[0]):
                options.setdefault(option["value"], option)
    return list(options.values())


def review_suggestions(capture, current, equipment=None):
    logs = commands(capture)
    running = command_lines(logs.get("show running-config")) or []
    version = command_lines(logs.get("show version")) or []
    members = hardware_members(command_lines(logs.get("show inventory")) or [])
    member = next((row for row in members if row["id"] == equipment), None)
    if equipment and member is None:
        raise ValueError("Choose a chassis from the saved inventory output.")
    if not equipment:
        matching = [row for row in members if row["serial"].casefold() == current.get("Serial", "").casefold()]
        member = matching[0] if matching else members[0] if len(members) == 1 else None
    fields = software(version)
    for number, line in enumerate(running, 1):
        if match := HOSTNAME.match(line):
            fields["Hostname"] = proposal(match[1], "show running-config", number)
            break
    if member:
        tag = f"PID:{member['pid']},VID:{member['vid']},SN:{member['serial']}"
        fields["Model"] = proposal(member["pid"], "show inventory", member["line"], member["label"])
        fields["Serial"] = proposal(member["serial"], "show inventory", member["line"], member["label"])
        if member["vid"]:
            fields["Cisco_UDI"] = proposal(tag, "show inventory", member["line"], member["label"])
    if kind := device_type(member, version):
        fields["Device_Type"] = kind
    choices = {key: [value] for key, value in fields.items() if 0 < len(value["value"]) <= 500}
    choices["IP Address"] = ip_suggestions(capture["address"], running, command_lines(logs.get("show ip interface brief")) or [])
    return {"members": members, "member": member["id"] if member else "", "choices": choices}


def inventory_review(capture, asset, inventory, equipment=None):
    current = asset["values"]
    review = review_suggestions(capture, current, equipment)
    peers = [row["values"] for row in inventory["assets"] if row["id"] != asset["id"]]
    duplicate_values = {key: {peer.get(key, "").strip().casefold() for peer in peers} for key in ("IP Address", "Serial")}
    chassis = next((member for member in review["members"] if member["id"] == review["member"]), None)
    chassis_conflict = chassis and chassis["serial"].casefold() in duplicate_values["Serial"]
    review["rows"] = []
    for key in REVIEW_FIELDS:
        value = current.get(key, "")
        options = [choice | {"duplicate": bool(chassis_conflict) if key == "Cisco_UDI" else
                             choice["value"].strip().casefold() in duplicate_values.get(key, ())}
                   for choice in review["choices"].get(key, [])]
        review["rows"].append({"key": key, "label": WORKBOOK_LABELS[key], "current": value, "options": options})
    del review["choices"]
    return review


def selected_updates(review, selected, manual, assets, asset):
    if not isinstance(selected, dict) or not selected:
        raise ValueError("Select at least one field to update.")
    if not isinstance(manual, list) or any(not isinstance(key, str) or key not in selected for key in manual):
        raise ValueError("Review the manually edited fields again.")
    rows = {row["key"]: row for row in review["rows"]}
    peers = [row["values"] for row in assets if row["id"] != asset]
    duplicates = {key: {row.get(key, "").strip().casefold() for row in peers} for key in ("IP Address", "Serial")}
    result = {}
    for key, value in selected.items():
        if key not in rows or not isinstance(value, str) or len(value) > 500 or re.search(r"[\x00-\x1f\x7f]", value):
            raise ValueError("Enter a valid value for each selected field.")
        value = value.strip()
        match = next((choice for choice in rows[key]["options"] if choice["value"] == value), None)
        if match is None and key not in manual:
            raise ValueError("Choose a value from the review for each selected field.")
        if key == "IP Address" and value and ip_option(value, "") is None:
            raise ValueError("Enter a valid IPv4 address.")
        if key == "IP Address" and "/" in value:
            raise ValueError("Enter a management IP without a prefix length.")
        serial = re.search(r"(?:^|,)\s*SN\s*:\s*([^,]+)", value, re.I) if key == "Cisco_UDI" else None
        if value and ((match and match["duplicate"]) or value.casefold() in duplicates.get(key, ()) or
                      (serial and serial[1].strip().casefold() in duplicates["Serial"])):
            raise ValueError(f"{rows[key]['label']} already belongs to another active asset.")
        if rows[key]["current"] != value:
            result[key] = value
    if not result:
        raise ValueError("Select at least one changed field.")
    return result
