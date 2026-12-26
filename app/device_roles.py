"""Device identity, forwarding evidence and topology roles from saved observations only."""
from collections import defaultdict, deque
from datetime import datetime, timezone
from threading import RLock
from contextlib import closing
import sqlite3
import re
from config_analysis import commands
from inventory import export_book, selected_rows
from inventory_review import hardware_members
from ios_observations import command_lines, interface_key, IP_BRIEF, PORT_STATUS, model_family, cdp_kind
from site_topology import site_diagram, inventory_ip, cdp_facts, MAC_LINE
from topology_facts import routing_facts, usable

SWITCH = "Unclassified Switch"
SITE, CORE, DIST, ACCESS, TRANSIT = "Site Core", "Dedicated Core", "Distribution Switch", "Access Switch", "Transit Switch"
TIERS = (SITE,CORE,DIST,ACCESS,TRANSIT,SWITCH)
ROLES = TIERS + ("WLC","AP","Router","IP Phone","Voice Gateway","Firewall","Security & SD-WAN",
                 "Cellular Gateway","Serial Device Server","Component")
VERSION = re.compile(r"^\s*(?:Model number\s*:\s*|Cisco\s+)([\w.-]+)", re.I)


def evidence(available):
    routing = routing_facts(available)
    lines = lambda cmd: command_lines(available.get(cmd)) or []
    refs = []
    def note(cmd,n,label):
        refs.append(f"{cmd} · L{n} · {label}")
    models=set()
    for n,line in enumerate(lines("show version"),1):
        match=VERSION.match(line)
        kind=model_family(match[1]) if match else "Unknown"
        if re.match(r"^Cisco IOS.*\bWireless Controller Software\b",line,re.I):
            kind="WLC"
        if kind not in ("Unknown","Component"):
            models.add(kind)
            note("show version",n,kind)
    for member in hardware_members(lines("show inventory")):
        kind=model_family(member["pid"])
        if kind not in ("Unknown","Component"):
            models.add(kind)
            note("show inventory",member["line"],member["pid"])
    running="show running-config"
    ports=set()
    voice=set()
    uplinks=set()
    stp=set()
    gateways=set()
    iprouting=False
    port=""
    for n,line in enumerate(lines(running),1):
        x=line.strip().lower()
        if line and not line[0].isspace():
            port=interface_key(x[10:]) if x.startswith("interface ") else ""
        if x in ("ip routing","no ip routing"):
            iprouting=x=="ip routing"
            note(running,n,x)
        if (m:=re.fullmatch(r"ip default-gateway (\S+)",x)) and usable(m[1]):
            gateways.add(m[1])
            note(running,n,"Uses gateway "+m[1]+" (outbound reference)")
        if x.startswith("voice-port ") or re.fullmatch(r"dial-peer voice \d+ pots",x):
            flag="ports" if x.startswith("voice-port") else "pots"
            if flag not in voice:note(running,n,"Voice port" if flag=="ports" else "POTS dial peer")
            voice.add(flag)
        if port and x=="switchport mode access":ports.add(port)
        if port and x in ("switchport mode trunk","no switchport"):uplinks.add(port)
    for cmd,rx,flag in (("show voice port summary",r"^\s*\d+/\d+(?:/\d+)?(?::\d+)?\s+.*\b(?:fxs|fxo|e&m|isdn|pri|cas)","ports"),
                        ("show dial-peer voice summary",r"^\s*\d+\s+pots\b","pots")):
        for n,line in enumerate(lines(cmd),1):
            if re.search(rx,line,re.I):
                note(cmd,n,"Voice hardware" if flag=="ports" else "POTS dial peer")
                voice.add(flag)
                break
    active=set()
    up=set()
    brief="show ip interface brief"
    for n,line in enumerate(lines(brief),1):
        m=IP_BRIEF.match(line.strip())
        if m and m[3].strip().lower()==m[4].lower()=="up":
            p=interface_key(m[1])
            up.add(p)
            if usable(m[2]) and not p.startswith("loopback"):
                active.add(p)
                if len(active)<=4:note(brief,n,m[1]+" up/up")
    addresses={ip for vrf,ip,p in routing.get("addresses",[]) if vrf=="default" and interface_key(p) in active}
    virtual=set()
    for cmd,rx in (("show standby brief",r"^\s*(\S+)\s+\d+\s+\d+\s+(?:P\s+)?(Active|Standby)\s+\S+\s+\S+\s+(\S+)"),
                   ("show vrrp brief",r"^\s*(\S+)\s+\d+\s+\d+.*?\s(Master|Backup)\s+\S+\s+(\S+)"),
                   ("show glbp brief",r"^\s*(\S+)\s+\d+\s+-\s+\d+.*?\s(Active|Standby)\s+(\S+)")):
        for n,line in enumerate(lines(cmd),1):
            m=re.match(rx,line,re.I)
            if m and interface_key(m[1]) in active and usable(m[3]):
                note(cmd,n,m[1]+" "+m[2]+" · virtual gateway "+m[3])
                if m[2].lower() in ("active","master"):virtual.add(m[3])
    peers=set()
    default=set()
    for key,rows in routing.items():
        if not isinstance(key,tuple) or key[1]!="default":continue
        for row in rows:
            if key[0]=="default":
                default.add(row["peer"])
            elif row.get("state") and not row["state"].upper().startswith("FULL"):continue
            else:peers.add(interface_key(row["local"]))
            if len(default)+len(peers)<=6:
                note(row["command"],row["line"],key[0].upper()+" "+row["peer"]+" · "+row["local"])
    for n,line in enumerate(lines("show ip bgp summary"),1):
        if (m:=re.match(r"^\s*([\d.]+)\s+4\s+\S+(?:\s+\S+){6}\s+\d+\s*$",line)) and usable(m[1]):
            peers.add("bgp")
            note("show ip bgp summary",n,"Established BGP neighbor "+m[1])
            break
    for n,line in enumerate(lines("show spanning-tree"),1):
        if m:=re.match(r"^\s*(\S+)\s+Root\s+FWD\b",line,re.I):
            stp.add(interface_key(m[1]))
            if len(stp)==1 and not any("Root port" in s for s in refs):note("show spanning-tree",n,"Root port "+m[1])
    # An LLDP bridge/router is infrastructure even on an untagged link.
    infrastructure=set()
    endpoints=set()
    local=None
    for n,line in enumerate(lines("show lldp neighbors detail"),1):
        if m:=re.match(r"^\s*Local (?:Intf|Interface|Port id)\s*:\s*(\S+)",line,re.I):
            local=interface_key(m[1])
        elif local and (m:=re.match(r"^\s*Enabled Capabilities:\s*(.*)",line,re.I)):
            caps=set(re.split(r"[,\s]+",m[1].upper()))
            if caps & {"W","T"}:
                endpoints.add(local)
                if len(endpoints)<=2:note("show lldp neighbors detail",n,"AP / phone on "+local)
            elif caps & {"B","R"}:infrastructure.add(local)
            local=None
    clients=set()
    status="show interfaces status"
    for n,line in enumerate(lines(status),1):
        m=PORT_STATUS.match(line.strip())
        if m and m[2].lower()=="connected":
            p=interface_key(m[1])
            if m[3].isdigit() and not p.startswith("port-channel"):
                clients.add(p)
                if len(clients)<=2:note(status,n,"Connected access port "+m[1])
            else:uplinks.add(p)
    clients.update(ports & up)
    clients.update(endpoints)
    clients.difference_update(infrastructure | uplinks)
    mac=set()
    for n,line in enumerate(lines("show mac address-table"),1):
        if (m:=MAC_LINE.match(line)) and interface_key(m[2]) in clients:
            mac.add(interface_key(m[2]))
            if len(mac)==1 and not any("Learned MAC" in s for s in refs):note("show mac address-table",n,"Learned MAC on "+m[2])
    for cmd,log in available.items():
        if log.get("available") is False:refs.append(cmd+" · Unsupported / unavailable")
    for cmd,entry in available.items():
        if cmd.startswith("show cdp ne") and entry.get("available") is not False:
            for n,line in enumerate((entry.get("output") or "").splitlines(),1):
                if line.strip().lower().startswith("interface:"):
                    note(cmd,n,"CDP link evidence")
                    break
    return dict(models=models,refs=refs,voice=len(voice)==2,active=active,addresses=addresses,
                virtual=virtual,gateways=set() if iprouting else gateways,peers=peers,default=default,
                l3=bool(active and ((peers & active) or ("bgp" in peers) or (iprouting and default))),clients=clients,mac=mac,stp=stp,uplinks=uplinks)


def identity(item,facts,peer="Unknown"):
    v=item["values"]
    model=v.get("Model","").strip()
    typed=v.get("Device_Type","").strip()
    detected=model_family(model)
    stated=cdp_kind({"platform":"","capabilities":typed},typed)
    if stated=="Core Switch":stated="Switch"
    reasons=[k+" · "+x for k,x in (("Inventory Device_Type",typed),("Inventory Part_Number",model)) if x]
    if "Component" in (stated,detected):
        return "Component","High" if detected=="Component" else "Medium",reasons+["Excluded from network topology."]
    models=facts.get("models",set())
    kinds=({stated,detected}|models)-{"Unknown"}
    if detected=="Voice Gateway" and not facts.get("voice"):
        reasons.append("Voice Gateway identified by model. Live voice service not confirmed.")
    if "Voice Gateway" in kinds and detected=="Router" and not facts.get("voice"):
        reasons.append("Inventory names a voice gateway. Voice ports and POTS peers not verified.")
    if facts.get("voice"):
        kinds.discard("Router")
        kinds.add("Voice Gateway")
    if "Voice Gateway" in kinds and "Router" in kinds and detected=="Voice Gateway":
        kinds.discard("Router")
    if peer!="Unknown" and not kinds:
        kinds.add(peer)
        reasons.append("CDP platform · "+peer)
    kind=next(iter(kinds),"Unknown")
    if len(kinds)>1:
        reasons.append("Conflicting device families · "+", ".join(sorted(kinds))+". Check Inventory and the capture.")
        kind=detected if detected!="Unknown" else next(iter(models)) if len(models)==1 else "Unknown"
        return kind,"Conflict",reasons
    if kind=="Unknown":return kind,"Unknown",reasons+["No supported model or device type."]
    score="High" if (models and detected==kind) or (facts.get("voice") and kind=="Voice Gateway") else "Medium"
    if not models and detected=="Unknown" and not facts.get("voice"):score="Low"
    return kind,score,reasons

def site_roles(items,graph,reps,obs,stamps):
    nodes={n["id"]:n for n in graph.get("nodes",[])}
    kinds={a["id"]:identity(a,obs.get(a["id"],{}),nodes.get(a["id"],{}).get("type","Unknown")) for a in items}
    switches={k for k,(kind,c,_) in kinds.items() if kind=="Switch" and c!="Conflict" and reps.get(k,k)==k}
    neighbors,ports,ends,owns,users,up=(defaultdict(set) for _ in range(6))
    for a in items:
        k=a["id"]
        if kinds[k][0]=="Component":continue
        for ip in obs.get(k,{}).get("addresses",()):owns[ip].add(reps.get(k,k))
    for k,f in obs.items():
        if k not in kinds or kinds[k][0]=="Component":continue
        for ip in f["gateways"]:
            if len(owns[ip])==1:
                target=next(iter(owns[ip]))
                if target!=reps.get(k,k):
                    users[target].add(reps.get(k,k))
                    up[reps.get(k,k)].add(target)
    extern={n["id"]:n["type"] for n in graph.get("discovered",[])}
    for edge in graph.get("links",[])+graph.get("discoveredLinks",[]):
        a,b=edge["a"],edge["b"]
        for k,p in ((a,b),(b,a)):
            if k not in switches:continue
            if p in switches:
                neighbors[k].add(p)
                for link in edge["observations"]:
                    port=interface_key(link["local"] if link["from"]==k else link["remote"])
                    ports[k,p].add(port)
                    if port in obs.get(k,{}).get("stp",()):up[k].add(p)
            if kinds.get(p,(extern.get(p),))[0] in ("AP","IP Phone"):ends[k].add(p)
    def facts(k,field):return obs.get(k,{}).get(field,set())
    def layers(roots):
        depths=dict.fromkeys(roots,0)
        q=deque(roots)
        while q:
            k=q.popleft()
            for p in neighbors[k]-depths.keys():
                depths[p]=depths[k]+1
                q.append(p)
        return depths
    # One CDP adjacency per logical switch, even with many physical links.
    clients={}
    for k in switches:
        connected=set().union(*(ports[k,p] for p in neighbors[k]))
        clients[k]=facts(k,"clients")-connected
    def edge_access(p):return bool(clients[p] or ends[p])
    # A backbone needs two routed branches, each leading to its own access group.
    dedicated=set()
    for k in switches:
        if not facts(k,"l3"):continue
        groups=[]
        for p in neighbors[k]:
            if not (ports[k,p] & facts(k,"peers") & facts(k,"active")):continue
            group={q for q in neighbors[p]-{k} if edge_access(q) and q not in neighbors[k]}
            if len(group)>=2:groups.append((p,group))
        if any(a.isdisjoint(b) and p not in neighbors[q] for i,(p,a) in enumerate(groups) for q,b in groups[i+1:]):
            dedicated.add(k)
    backbone=layers(dedicated)
    sites=set()
    for k in switches-backbone.keys():
        if not facts(k,"l3") or not (users[k] or facts(k,"virtual")):continue
        downstream={p for p in neighbors[k]-up[k] if k in up[p] or
                    (len(neighbors[p])==1 and edge_access(p))}
        if len(downstream)>=2:sites.add(k)
    depths=layers(sites|dedicated)
    out={}
    for a in items:
        key=a["id"]
        k=reps.get(key,key)
        node=nodes.get(k,{})
        kind,score,why=kinds[key]
        why=why+obs.get(key,{}).get("refs",[])
        gateway="Active virtual gateway" if facts(key,"virtual") else "Referenced gateway" if users[k] else "Not confirmed"
        if kind=="Switch" and not facts(key,"l3"):why.append("Live Layer 3 forwarding not confirmed. Review interface state, routing peers and default route.")
        if users[k]:why.append(f"ip default-gateway · {len(users[k])} device(s) reference a unique up/up address here.")
        if node.get("older"):why.append("CDP from an older capture. Refresh before relying on the links.")
        role=kind
        if kind=="Switch":
            role=SWITCH
            if score!="Conflict" and k in switches:
                higher={p for p in neighbors[k] if p in depths and depths[p]<depths.get(k,0)} | (neighbors[k]&up[k])
                lower={p for p in neighbors[k]-higher if depths.get(p,0)>depths.get(k,0) or k in up[p]}
                access={p for p in lower if edge_access(p) and not any(depths.get(x,0)>depths.get(p,0) for x in neighbors[p])}
                why.append(f"CDP · {len(neighbors[k])} logical switch peers, {len(ends[k])} AP / IP phone peers. {len(clients[k])} connected access ports.")
                why.append(f"Hierarchy · {len(higher)} upstream, {len(lower)} downstream, {len(access)} downstream access switches.")
                score="Low"
                if k in dedicated:
                    role,score=CORE,"High"
                    why.append("Routing neighbors on live L3 links to two independent distribution groups.")
                elif k in sites:
                    role,score=SITE,"High"
                    why.append("Active L3 routing, gateway evidence and two or more distinct downstream switches.")
                elif higher and len(access)>=2:
                    role,score=DIST,"High" if any(ports[k,p]&facts(k,"uplinks") for p in higher) else "Medium"
                    why.append("Separate upstream link and multiple downstream access switches.")
                elif len(neighbors[k])==2 and len(higher)==len(lower)==1:
                    role,score=TRANSIT,"Medium"
                    why.append("One upstream and one downstream switch.")
                elif edge_access(k) and not lower and (higher or (len(neighbors[k])==1 and
                        any(ports[k,p] & (facts(k,"uplinks")|facts(k,"peers")) for p in neighbors[k]))):
                    role,score=ACCESS,"High" if clients[k] & facts(k,"mac") or (clients[k] and ends[k]) else "Medium"
                    why.append("Client evidence with a distinct switch uplink.")
                elif len(neighbors[k])>=3:why.append("L2 aggregation candidate. Direction or routing evidence is incomplete.")
                else:why.append("Cannot establish the switch tier. Check uplink direction and live client ports.")
                if node.get("older") and score!="Low":score="Low"
        out[key]=dict(role=role,confidence=score,deviceFamily=kind,gateway=gateway,
                      evidence=why,captured=stamps.get(key,""),cdp=node.get("cdp",""))
    return out


def analyze(assets, library, index):
    rows={a["id"]:a for a in assets}
    by_site=defaultdict(list)
    for a in assets:
        by_site[a["values"].get("Site","").strip().casefold()].append(a)
    candidates=defaultdict(list)
    for row in index:
        key,identifier,address,stamp=row
        if key in rows and address and inventory_ip(rows[key]["values"])==address:
            candidates[key].append(row)
    observations,stamps,selected,cache={},{},{},{}
    for key,options in candidates.items():
        for _,identifier,_,stamp in options:
            if not re.fullmatch("[0-9a-f]{32}",identifier):
                continue
            try:
                if identifier not in cache:
                    available=commands(library.read_payload(identifier))
                    cache[identifier]=(evidence(available),cdp_facts(available))
                facts,neighbors=cache[identifier]
                if key not in observations:
                    observations[key]=facts
                    stamps[key]=stamp
                if neighbors is not None:
                    selected[key]=(stamp,identifier,neighbors)
                    break
            except (OSError,ValueError,KeyError,TypeError,AttributeError,IndexError):
                continue
    output={}
    active=[a for a in assets if identity(a,observations.get(a["id"],{}))[0]!="Component"]
    included={a["id"] for a in active}
    for site,items in by_site.items():
        reps={}
        local={a["id"]:selected[a["id"]] for a in items if a["id"] in selected and a["id"] in included and not a.get("demo")}
        graph=site_diagram(active,library,site,representatives_out=reps,snapshot_data=(stamps,local)) if site and local else {}
        output.update(site_roles(items,graph,reps,{a["id"]:observations[a["id"]] for a in items if a["id"] in observations},stamps))
    return output


class RoleAnalysis:
    def __init__(self,library):
        self.library=library
        self.lock=RLock()
        self.path=library.index.with_name("role-overrides.sqlite3")
        self.cached=None

    def overrides(self):
        if not self.path.exists():return {}
        with closing(sqlite3.connect(self.path)) as db:
            return {key:(role,stamp) for key,role,stamp in db.execute("SELECT asset,role,stamp FROM overrides")}

    def override(self,data,request):
        with self.lock:
            current=self.run(data)
            key=request.get("asset")
            role=request.get("role")
            if not isinstance(key,str) or key not in current["roles"] or role not in (*ROLES,""):
                raise ValueError("Choose an inventory asset and a valid role.")
            if request.get("analyzedAt")!=current["analyzedAt"]:
                raise ValueError("Analysis changed. Refresh before editing this role.")
            with closing(sqlite3.connect(self.path)) as db,db:
                db.execute("CREATE TABLE IF NOT EXISTS overrides(asset TEXT PRIMARY KEY,role TEXT NOT NULL,stamp TEXT NOT NULL)")
                if role:
                    db.execute("INSERT OR REPLACE INTO overrides VALUES(?,?,?)",(key,role,datetime.now(timezone.utc).isoformat()))
                else: db.execute("DELETE FROM overrides WHERE asset=?",(key,))
            return self.run(data)

    def run(self,data,force=False):
        with self.lock:
            assets=data["assets"]
            index=[tuple(r) for r in self.library.snapshot_candidates([a["id"] for a in assets])]
            locked=self.overrides()
            signature=(data["revision"],index,locked)
            if force or not self.cached or self.cached[0]!=signature:
                if not force and self.cached and self.cached[0][:2]==signature[:2]:
                    result={k:dict(r,role=r["automatic"],confidence=r["automaticConfidence"])
                            for k,r in self.cached[1]["roles"].items()}
                else:
                    result=analyze(assets,self.library,index)
                for key,r in result.items():
                    r.update(automatic=r["role"],automaticConfidence=r["confidence"],lockedAt="")
                    if key in locked:
                        role,stamp=locked[key]
                        r.update(role=role,confidence="Manual Verified",lockedAt=stamp)
                self.cached=(signature,{"revision":data["revision"],"roles":result,"choices":ROLES,
                              "networkCount":sum(r["role"]!="Component" for r in result.values()),
                              "analyzedAt":datetime.now(timezone.utc).isoformat()})
            return self.cached[1]

    def export(self,data,request):
        selected=selected_rows(data["assets"],request.get("ids"))
        result=self.run(data)
        if result["analyzedAt"]!=request.get("analyzedAt"):
            raise ValueError("Analysis changed. Refresh analysis and export again.")
        labels=["Hostname","IP_Address","Company","Location(Eng)","Serial_Number","Part_Number","Device_Type",
                "Detected Role","Confidence","Evidence","Capture time","CDP time","Analysis time","Device family","Gateway","Automatic role","Automatic confidence","Locked at"]
        rows=[]
        for item in selected:
            v=item["values"]
            r=result["roles"][item["id"]]
            values=[v.get(key,"") for key in ("Hostname","IP Address","Company","Site","Serial","Model","Device_Type")]
            values += [r["role"],r["confidence"]," | ".join(r["evidence"]),r["captured"],r["cdp"],result["analyzedAt"],r["deviceFamily"],r["gateway"],r["automatic"],r["automaticConfidence"],r["lockedAt"]]
            rows.append({"values":dict(zip(labels,values))})
        return export_book(labels,rows,sheet_title="Device roles")
