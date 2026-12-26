"""Offline import of IOS backups. No input is ever sent to a terminal."""
from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re

from analysis_defaults import DEFAULT_COMMANDS
from config_analysis import command_key, CONFIG_ERRORS
from inventory_review import HOSTNAME, ip_option, ip_suggestions, proposal, review_suggestions, device_type

RUN = "show running-config"
VER = "show version"
INV = "show inventory"
IP = "IP Address"
ADDRESS = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)")
PROMPT = r"(?P<host>[\w.:/@()-]{1,128})\s*[>#]"
COMMAND = re.compile(r"(?i)^(?:(?:\[[^\]\r\n]{1,64}\]|\d\d?:\d\d:\d\d(?:\.\d+)?)\s*)?(?:" + PROMPT +
                     r"\s*)?(?P<cmd>sh(?:ow)?\s+[\w ./:-]{1,155})\s*$")
MARKER = re.compile(r"^---\s+(sh(?:ow)?\s+[\w ./:-]{1,155}?)\s+---$", re.I)
HEADER = re.compile(r"^([\d.]+)\s+(\S+)\s+(\d{4}-\d\d-\d\dT\S+|Unknown)$")
HOST = re.compile(r"^[\w][\w.-]{0,127}$")
EXTRA = ("show ip route", "show spanning-tree", "show ip arp", "show mac address-table",
         "show ip dhcp pool", "show ip ssh", "show archive log config all", "show cdp neighbors",
         "show license udi", "show license usage", "show clock", "show interfaces")
ALIASES = {"show cdp ne de": "show cdp neighbors detail", "show cdp nei detail": "show cdp neighbors detail",
           "show cdp ne detail": "show cdp neighbors detail", "show cdp ne": "show cdp neighbors",
           "show ip int brief": "show ip interface brief", "show ip int br": "show ip interface brief",
           "show ip eigrp ne": "show ip eigrp neighbors", "show ip ospf nei": "show ip ospf neighbor",
           "show vlan br": "show vlan brief", "show int trunk": "show interfaces trunk",
           "show spanning-tree detail": "show spanning-tree detail"}
MAX_GROUP = 16 * 1024**2


def canonical(text):
    key = command_key(re.sub(r"^sh\s+", "show ", text.strip(), flags=re.I))
    return ALIASES.get(key, key)


def valid_stamp(text):
    if not text or not isinstance(text, str):
        return ""
    try:
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo and 1971 <= parsed.year and parsed <= datetime.now(timezone.utc):
            return parsed.isoformat()
    except (ValueError, OverflowError):
        pass
    return ""


def filename_hint(stem):
    flat = re.sub(r"[_ -]+", " ", stem.casefold())
    for key in sorted(set(DEFAULT_COMMANDS + EXTRA + tuple(ALIASES) + ("show run", "show ver", "show inv",
                           "show int des", "show int status", "show int tru", "show ip int br")), key=len, reverse=True):
        match = re.search(r"(?:^|[. ])sh(?:ow)? " + re.escape(key[5:].replace("-", " ")) + r"(?=$|[. ])", flat)
        if match:
            return canonical(key), flat[:match.start()].strip()
    return "", ""


def raw_kind(text, hint):
    if re.search(r"(?im)^(?:Building configuration|Current configuration|hostname\s+\S+|version\s+\d+\.\d+|interface\s+(?:Gigabit|FastEthernet|Vlan|Loopback|TenGigabit))", text):
        return RUN
    if re.search(r"(?im)^(?:Cisco IOS|Cisco Internetwork Operating System|System image file is|Processor board ID|Model [Nn]umber\s*:)", text):
        return VER
    if re.search(r'(?im)^NAME:\s*".+', text) and re.search(r"(?im)^PID:\s*\S+", text):
        return INV
    if re.search(r"(?im)^Interface\s+IP-Address\s+OK\?", text):
        return "show ip interface brief"
    if re.search(r"(?im)^Device ID:\s*\S", text):
        return "show cdp neighbors detail"
    return hint


def decode(data):
    try:
        text = data.decode("utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    except UnicodeError:
        text = data.decode("cp874", errors="replace")
    if "\0" in text or not text.strip():
        raise ValueError("Empty or binary file.")
    return text.replace("\r\n", "\n").replace("\r", "\n")


# Treat only a recognized device prompt as the end of a command. For example,
# " description #..." in a configuration is ordinary output.
STAMP_PREFIX = r"(?:(?:\[[^\]\r\n]{1,64}\]|\d\d?:\d\d:\d\d(?:\.\d+)?)\s*)?"
SHELL = re.compile(r"^" + STAMP_PREFIX + r"(?P<host>[\w.:/@()-]{1,128})[>#]\s*(?P<tail>.*)$")
SHOW = re.compile(r"^sh(?:ow)?\s+[\w ./:-]{1,155}$", re.I)
TERMINAL_ERROR = re.compile(
    r"^\s*(?:%\s*)?(?:Invalid (?:input|command)|Incomplete command|Ambiguous command|"
    r"Authorization failed|Command authorization failed|Permission denied|Access denied|"
    r"Unrecognized command|Unknown command|Command rejected|Unsupported command|"
    r"Command not supported|This command is not supported|No inline power card on switch)\b", re.I)
PAGING = re.compile(r"(?i)--\s*more\s*--|^\s*(?:\[output truncated\]|% Output truncated)\s*$",re.M)
BANNER = re.compile(r"^banner\s+[\w-]+\s+(\^.|.)",re.I)
LIMIT_EVENTS = 1024


def outside_banners(lines):
    """Banner payloads can contain prompt lookalikes, 'end' or even sample commands."""
    delimiter = None
    for i,line in enumerate(lines):
        if delimiter:
            if delimiter in line:
                delimiter = None
            continue
        if match := BANNER.match(line):
            if match[1] not in line[match.end():]:
                delimiter = match[1]
            continue
        yield i,line


def transcript(lines, exported):
    # AssetStucked exports use explicit command dividers. Terminal sessions use
    # one prompt identity. Standalone unprompted show commands are also accepted.
    markers, prompts, names, bare = [], [], {}, []
    for i,line in outside_banners(lines):
        if not line or len(line)>384:
            continue
        value=line.strip()
        if m:=MARKER.fullmatch(value):
            markers.append((i,m[1],False))
        elif not exported and (m:=SHELL.fullmatch(value)):
            name=m["host"]
            tail=m["tail"].strip()
            # Some pasted commands lose the first 's'. Keep an error record,
            # never promote that block to usable show output.
            typo=tail[:4].lower()=="how " and SHOW.fullmatch("s"+tail)
            cmd=("s"+tail if typo else tail if SHOW.fullmatch(tail) else "")
            if cmd:
                names.setdefault(name.casefold(),name)
            prompts.append((i,cmd,bool(typo),name.casefold()))
        elif not exported and (m:=COMMAND.fullmatch(value)) and not m["host"]:
            bare.append((i,m["cmd"],False))
        if len(markers)+len(prompts)+len(bare)>LIMIT_EVENTS*4:
            raise ValueError("Too many prompt lines. Split this session into smaller files.")
    if len(names)>1:
        raise ValueError("Different device prompts. Split this log by device.")
    if exported or (markers and not names):
        return markers,""
    if names:
        name=next(iter(names))
        # Empty prompts and non-show commands end the preceding output, but
        # never become commands or contribute login text to a saved snapshot.
        return [(i,cmd,typo) for i,cmd,typo,key in prompts if key==name],names[name]
    return bare,""


def assess(cmd, output, available, malformed):
    if malformed:
        return "Malformed command (how instead of show)"
    if not available:
        return "Unavailable in source"
    if not output.strip():
        return "Empty output"
    if cmd==RUN:
        if raw_kind(output,"")!=RUN:
            return "Unrecognized running configuration"
    for line in output.split("\n",12)[:12]:
        if CONFIG_ERRORS.search(line) or TERMINAL_ERROR.match(line):
            if "no inline power card" in line.lower():
                return "No inline power card"
            return "CLI error"
    return ""


def run_metadata(output):
    end=False
    names=set()
    interfaces=0
    for _,line in outside_banners(output.splitlines()):
        if line.rstrip().casefold()=="end":
            end=True
        if match:=HOSTNAME.fullmatch(line):
            names.add(match[1].casefold())
        if re.fullmatch(r"interface \S+",line.rstrip(),re.I):
            interfaces+=1
    if len(names)>1:
        raise ValueError("Multiple hostnames found. Split this file by device.")
    return end,interfaces,names


class CommandResults:
    """Rank attempts within one ordered transcript. Later wins only at equal quality."""
    def __init__(self):
        self.logs={}
        self.selected={}
        self.events=[]
        self.names=set()

    def add(self,cmd,output,available=True,*,line=None,malformed=False,interrupted=False):
        if not isinstance(cmd,str) or not isinstance(output,str) or not SHOW.fullmatch(cmd):
            raise ValueError("Invalid command record.")
        if len(self.events)>=LIMIT_EVENTS:
            raise ValueError("Too many command attempts. Split this session into smaller files.")
        cmd=canonical(cmd)
        output=output.strip("\r\n")
        error=assess(cmd,output,available,malformed)
        event={"command":cmd,"line":line,"status":"Skipped","reason":error}
        self.events.append(event)
        if error:
            return
        if cmd not in self.logs and len(self.logs)>=64:
            raise ValueError("Too many commands in one file.")
        issues=[]
        if PAGING.search(output):
            issues.append("Pagination or truncation detected")
        elif interrupted and cmd!=RUN:
            issues.append("Possible interrupted page before malformed command")
        if cmd==RUN:
            end,interfaces,names=run_metadata(output)
            self.names.update(names)
            if len(self.names)>1:
                raise ValueError("Different running hostnames. Split this file by device.")
            event.update(end=end,interfaces=interfaces)
            if not end:
                issues.append("Missing end marker")
        event.update(status="Partial" if issues else "Used", reason=" · ".join(issues))
        prior=self.selected.get(cmd)
        if prior:
            if prior["status"]=="Used" and issues:
                event["status"]="Superseded"
                return
            prior["status"]="Superseded"
        self.logs[cmd]={"command":cmd,"output":output}
        self.selected[cmd]=event


def import_report(parts,logs):
    selected={}
    skipped=[]
    repeats=[]
    for file_index,part in enumerate(parts):
        for item in part["events"]:
            record=item | {"file":file_index}
            cmd=record["command"]
            if record["status"]=="Skipped":
                skipped.append(record)
            elif record["status"]=="Superseded" or cmd in selected:
                repeats.append(record)
            else:
                selected[cmd]=record
    missing=[key for key in DEFAULT_COMMANDS if key not in logs]
    partial=[cmd for cmd,rec in selected.items() if rec["status"]=="Partial"]
    return {"used":len(logs),"repeated":len(repeats),"skipped":len(skipped),"missing":missing,
            "partial":partial,"selected":list(selected.values()),"replaced":repeats[:128],
            "errors":skipped[:128],"run":selected.get(RUN)}


def parse_file(name, data):
    if not isinstance(name, str) or len(name) > 255 or re.search(r'[/\\\x00-\x1f]', name):
        raise ValueError("Invalid filename.")
    ext = Path(name).suffix.lower()
    if ext not in (".txt", ".log", ".json"):
        raise ValueError("Choose a TXT, LOG or AssetStucked JSON file.")
    stem = Path(name).stem
    hint, prefix = filename_hint(stem)
    text = decode(data)
    ips = {match for match in ADDRESS.findall(stem) if ip_option(match, "")}
    file_ip = next(iter(ips)) if len(ips) == 1 else ""
    attempts=CommandResults()
    warnings=[]
    stamp = address = label = prompt = ""
    if ext == ".json":
        try:
            snapshot = json.loads(text)
        except (ValueError, RecursionError):
            raise ValueError("Invalid AssetStucked JSON.") from None
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("commands"), list):
            raise ValueError("Expected an AssetStucked capture with a commands list.")
        stamp = valid_stamp(snapshot.get("capturedAt")) if snapshot.get("timeKnown") is not False else ""
        address, label = snapshot.get("address", ""), snapshot.get("hostname", "")
        if not isinstance(address, str) or not isinstance(label, str):
            raise ValueError("Invalid capture identity.")
        for entry in snapshot["commands"]:
            if not isinstance(entry, dict):
                raise ValueError("Invalid command record.")
            attempts.add(entry.get("command"),entry.get("output"),entry.get("available",True))
    else:
        text = re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "", text).replace("\x08", "")
        first = HEADER.fullmatch(text.partition("\n")[0].strip())
        if first:
            address, label, date = first.groups()
            stamp = valid_stamp(date)
        lines = text.split("\n")
        marks,prompt=transcript(lines,bool(first))
        if prompt:
            label=prompt
        if marks:
            for pos,(start,cmd,typo) in enumerate(marks):
                if not cmd:
                    continue
                stop=marks[pos+1][0] if pos+1<len(marks) else len(lines)
                # SecureCRT may erase a pager into spaces as it consumes the
                # first letter of the next command. This is only a warning.
                interrupted=(pos+1<len(marks) and marks[pos+1][2] and stop>start+1
                             and bool(re.fullmatch(r" {8,16}",lines[stop-1])))
                attempts.add(cmd,"\n".join(lines[start+1:stop]),line=start+1,malformed=typo,interrupted=interrupted)
        else:
            kind = raw_kind(text, hint)
            if not kind:
                raise ValueError("No recognizable output. Include a show command in the filename or log.")
            attempts.add(kind,text,line=1)
    logs=attempts.logs
    if not logs:
        raise ValueError("No usable command output. Check for CLI errors and incomplete captures.")
    for event in attempts.selected.values():
        if event["status"]=="Partial" and not event["reason"].startswith("Possible interrupted"):
            warnings.append(event["command"]+" · "+event["reason"]+". Check the source before saving.")
    if any(len(line)>65536 for entry in logs.values() for line in entry["output"].splitlines()):
        raise ValueError("Unsupported line length.")
    try:
        json.dumps(logs,ensure_ascii=False).encode()
        label.encode()
    except UnicodeError:
        raise ValueError("Invalid Unicode text.") from None
    if label == "hostname-unknown":
        label = ""
    if address and (not ip_option(address, "") or "/" in address):
        raise ValueError("Invalid IP address in capture header.")
    if address and file_ip and address != file_ip:
        warnings.append("Filename IP differs from the capture header. Verify the management IP.")
    names=attempts.names
    if label and names and label.casefold() != next(iter(names)).casefold():
        warnings.append("Prompt or header differs from the running hostname.")
    fallback = re.sub(r"^\d+(?:\.\d+){3}[_ -]+","",stem)
    if hint:
        fallback = ""
    if not label and file_ip and re.fullmatch(r"[\w.-]{1,128}",fallback) and file_ip not in fallback:
        label = fallback
    addr = address or file_ip
    if len(ips)>1:
        warnings.append("Several IPs in filename. Verify the management IP.")
    return dict(logs=logs, ip=addr, label=label if HOST.fullmatch(label) else "", stamp=stamp,
                name=name, source="Capture header" if address else "Filename", size=len(data),
                group=addr or prompt or prefix, prompt=prompt.casefold(), events=attempts.events,
                host=next(iter(names),""), warnings=warnings, sha256=hashlib.sha256(data).hexdigest())


def combine(parts):
    ips = {p["ip"] for p in parts if p["ip"]}
    stamps = {p["stamp"] for p in parts if p["stamp"]}
    hosts = {p["host"].casefold() for p in parts if p["host"]}
    prompts = {p["prompt"] for p in parts if p["prompt"]}
    if len(ips)>1 or len(stamps)>1 or len(prompts)>1 or len(hosts)>1:
        raise ValueError("Different IPs, prompts or capture times. Import separately.")
    if sum(p["size"] for p in parts)>MAX_GROUP:
        raise ValueError("Combined output exceeds 16 MiB per device.")
    logs, warnings = {}, []
    for part in parts:
        for cmd, entry in part["logs"].items():
            if cmd in logs and logs[cmd] != entry:
                raise ValueError("Overlapping commands. Import each backup separately.")
            logs[cmd] = entry
        warnings.extend(part["warnings"])
    if len(logs)>64:
        raise ValueError("Limit each device to 64 commands.")
    if hosts and prompts and hosts != prompts:
        warnings.append("Prompt differs from the config hostname. Verify the files belong together.")
    return {"address":next(iter(ips),""), "capturedAt":next(iter(stamps),""),
            "commands":list(logs.values()), "warnings":list(dict.fromkeys(warnings)), "importSummary":import_report(parts,logs),
            "label":next((p["label"] for p in parts if p["label"]),""),
            "files":[{"name":p["name"],"sha256":p["sha256"]} for p in parts],
            "ipSource":next((p["source"] for p in parts if p["ip"]),"")}


def describe(capture, member=None):
    review = review_suggestions(capture, {}, member)
    choices, members = review["choices"], review["members"]
    logs = {x["command"]:x["output"] for x in capture["commands"] if x.get("available",True)}
    warnings = list(capture["warnings"])
    board_ids = sorted(set(re.findall(r"(?im)^\s*Processor board ID\s+([\w-]{1,64})",logs.get(VER,""))))
    if members and "Serial" in choices:
        chassis = choices["Serial"][0]["value"]
        if board_ids and chassis.casefold() not in {v.casefold() for v in board_ids}:
            choices["Serial"][0]["detail"] = "Chassis serial · processor board ID differs"
    if len(members)==1 and INV in capture["importSummary"]["partial"] and re.search(
            r"(?im)^switch virtual domain\s+\d+",logs.get(RUN,"")):
        warnings.append("Partial VSS inventory. Verify the listed chassis before saving.")
    if capture["address"]:
        choices[IP][0]["command"] = capture["ipSource"]
        observed={option["value"] for option in ip_suggestions("",logs.get(RUN,"").splitlines(),
                    logs.get("show ip interface brief","").splitlines())}
        if observed and capture["address"] not in observed:
            warnings.append("The backup IP is absent from the captured interface addresses.")
    if len(choices[IP])>256:
        choices[IP] = choices[IP][:256]
        warnings.append("Showing the first 256 addresses. You can enter another IP.")
    def suggest(key,value,source,number=None,guess=False):
        if value and key not in choices:
            choices[key]=[proposal(value,source,number) | {"suggested":guess}]
    if len(members)>1 and not member:
        warnings.append("Choose a stack member to use its hardware identity.")
    if not members:
        serials, models = {}, {}
        for i,line in enumerate(logs.get(VER,"").splitlines(),1):
            if match:=re.match(r"^\s*(?:System serial number\s*:|Processor board ID|Chassis Serial Number\s*:)\s*([\w-]+)",line,re.I):
                serials[match[1]]=i
            if match:=re.match(r"^\s*Model number\s*:\s*([\w.-]+)",line,re.I):
                models[match[1]]=i
        if len(serials)>1 or len(models)>1:
            warnings.append("Multiple hardware identities. Include show inventory to select a member.")
        else:
            for key,values in [("Serial",serials),("Model",models)]:
                if values:
                    value,number=next(iter(values.items()))
                    if value.upper() not in {"UNKNOWN","N/A","NONE","-","N"}:
                        suggest(key,value,VER,number)
            udis = [(i,m) for i,line in enumerate(logs.get(RUN,"").splitlines(),1)
                    if (m:=re.match(r"^license udi pid ([\w.-]+) sn ([\w-]+)\s*$",line,re.I))]
            if len(udis)==1:
                i,m=udis[0]
                if (serials and m[2] not in serials) or (models and m[1] not in models):
                    warnings.append("License UDI differs from show version.")
                else:
                    suggest("Model",m[1],RUN,i)
                    suggest("Serial",m[2],RUN,i)
                    suggest("Cisco_UDI",f"PID:{m[1]},SN:{m[2]}",RUN,i)
            if "Model" in choices:
                guess=device_type({"pid":choices["Model"][0]["value"],"line":None},[])
                if guess:
                    suggest("Device_Type",guess["value"],"Part number",guess=True)
    if "Device_Type" in choices:
        choices["Device_Type"][0]["suggested"]=True
    if "Cisco profile" in choices or "Cisco_UDI" in choices or re.search(r"(?im)^Cisco\b",logs.get(VER,"")):
        suggest("Brand","Cisco",VER if "Cisco profile" in choices else "Cisco hardware")
    if "Hostname" not in choices:
        for i,line in enumerate(logs.get(VER,"").splitlines(),1):
            if match:=re.match(r"^([\w.-]+) uptime is ",line):
                suggest("Hostname",match[1],VER,i)
        suggest("Hostname",capture["label"],"Filename / prompt",guess=True)
    host = choices.get("Hostname",[{"value":""}])[0]["value"]
    if match:=re.match(r"^(PTT|OR)[_-](?:TH[_-])?([A-Za-z0-9]{2,15})(?:[-_]|$)",host,re.I):
        suggest("Company",match[1].upper(),"Hostname",guess=True)
        suggest("Site",match[2].upper(),"Hostname",guess=True)
    elif host and re.search(r"[_-]HQ$",host,re.I):
        suggest("Site","HQ","Hostname",guess=True)
    summary=capture["importSummary"]
    missing=summary["missing"]
    return review | dict(files=[p["name"] for p in capture["files"]], ip=capture["address"],boardIds=board_ids[:16],
                         capturedAt=capture["capturedAt"], missing=missing, warnings=warnings,importSummary=summary,
                         commands=list(logs), partial=bool(missing or summary["partial"]))
