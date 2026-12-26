"""Offline IOS evidence. Never send commands or infer a zero from missing data."""
import re
from collections import defaultdict, Counter
from config_analysis import commands, overview
from inventory_review import hardware_members, review_suggestions
from ios_observations import command_lines, interface_key
from routing_evidence import BPDU_PORT

PHYSICAL = re.compile(r"(?:fa(?:stethernet)?|gi(?:g(?:abitethernet)?)?|te(?:ngigabitethernet)?|tw(?:e|entyfivegige)?|fo(?:rtygigabitethernet)?|hu(?:ndredgige)?|eth(?:ernet)?|et)\d+(?:/\d+){1,3}", re.I)
INV = 'show inventory'
RUN = 'show running-config'
STP = 'show spanning-tree detail'


def kind(name, pid, desc):
    for pattern, label in (
        (r'\b(?:QSFP|SFP|XFP|GLC-|transceiver|GBIC|X2-)|^.*(?:gigabit|gige).*?ethernet\d', 'Transceiver'),
        (r'power supply|power module|\bPSU\b|PWR-|power unit', 'PSU'),
        (r'\bfan|fantray', 'Fan'),
        (r'supervisor|\bSUP\d', 'Supervisor'),
        (r'stack.*cable|cable.*stack|STACK-T', 'Stack cable'),
        (r'stack.*(?:adapter|module)|-STACK\b', 'Stack adapter'),
        (r'network module|FRULink|[- ]NM-', 'Network module'),
        (r'line ?card|module|slot \d', 'Line card / module'),
        (r'chassis', 'Chassis')):
        if re.search(pattern, ' '.join([name,pid,desc]), re.I):
            return label
    return 'Other'


def hardware(logs, lines, members):
    found, name = [], None
    byline = {m['line']:m for m in members}
    for num, line in enumerate(lines, 1):
        if m := re.match(r'^\s*NAME:\s*"([^"]+)"(?:,\s*DESCR:\s*"(.*?)")?', line, re.I):
            name, desc = m[1].strip(), (m[2] or '').strip()
        elif name and (m := re.match(r'^\s*PID:\s*([^,]*),\s*VID:\s*([^,]*),\s*SN:\s*(\S*)',line,re.I)):
            pid, vid, sn = [x.strip() for x in m.groups()]
            if sn.upper() in {'-', 'UNKNOWN', 'N/A', 'UNSPECIFIED'}:
                sn = ''
            member = byline.get(num)
            # A system summary may repeat a member serial. Do not count as another FRU.
            if not member and re.search(r'\bstack$',name,re.I) and not re.search(r'adapter|cable|module',desc,re.I):
                name = None
                continue
            slot = re.match(r'^(?:(?:Switch(?: Stack)?|Member|Chassis)\s+)?(\d+)(?:\s|$)', name,re.I)
            if not slot and PHYSICAL.fullmatch(name):
                slot = re.match(r'^\D+(\d+)/\d+/\d+$',name)
            parent = slot[1] if slot else ''
            if member:
                member['number'] = parent or 'Chassis'
            found.append(dict(Component='Chassis' if member else kind(name,pid,desc), Member=parent,
                              Location=name, PID=pid, VID=vid, Serial=sn, Description=desc, Line=num))
            name = None
    roles = {}
    for line in command_lines(logs.get('show switch')) or []:
        if m := re.match(r'^\s*\*?\s*(\d+)\s+(Active|Master|Standby|Member|Slave)\s+\S+\s+\d+\s+(?:V\d+\s+)?(.+?)\s*$',line,re.I):
            roles[m[1]] = (m[2],m[3])
    running = '\n'.join(command_lines(logs.get(RUN)) or [])
    mode = 'Unconfirmed'
    if any(re.match(r'(?:AIR-|C98|WS-CAC|WLC)',m['pid'],re.I) for m in members):
        mode = 'Controller / HA review'
    elif re.search(r'^stackwise-virtual\s*$', running,re.M|re.I) or re.search(r'Stackwise Virtual\s*:\s*Enabled', '\n'.join(command_lines(logs.get('show stackwise-virtual')) or []),re.I):
        mode = 'StackWise Virtual'
    elif re.search(r'^switch virtual domain\s+\d+', running, re.M|re.I) or re.search(r'Switch mode\s*:\s*Virtual','\n'.join(command_lines(logs.get('show switch virtual')) or []),re.I):
        mode = 'VSS'
    elif any(re.search(r'C(?:65|68|94|96)\d\d',m['pid']) for m in members):
        mode = 'Modular chassis'
    elif len(members)>1:
        mode = 'Switch stack' if all(roles.get(m['number'],('',''))[1].lower()=='ready' for m in members) else 'Stack candidate'
    elif len(members)==1 and len(roles)==1 and next(iter(roles.values()))[1].lower()=='ready':
        mode = 'Standalone'
    for member in members:
        member['role'], member['state'] = roles.get(member['number'],('','Unconfirmed'))
    return found,mode


def observations(logs):
    flags, peers, mac, access = defaultdict(set),defaultdict(set),defaultdict(set),{}
    def lines(key):
        return command_lines(logs.get('show '+key)) or []
    key = None
    for line in lines('spanning-tree detail'):
        if m := BPDU_PORT.search(line):
            key = interface_key(m[1])
        elif key:
            if re.search(r'is in (?:the )?portfast(?: edge)? mode|is an edge port', line,re.I): flags[key].add('Edge')
            if re.search(r'bpdu guard is enabled',line,re.I): flags[key].add('Guard')
            if re.search(r'bpdu filter is enabled',line,re.I): flags[key].add('Filter')
    for line in lines('spanning-tree'):
        if m := re.match(r'^\s*(\S+)\s+(\S+)\s+(FWD|BLK|LRN|LIS|BKN|DIS)\b',line,re.I):
            flags[interface_key(m[1])].add('Edge' if re.search(r'\bEdge\b',line,re.I) else 'Non-edge')
    key = None
    for line in lines('interfaces switchport'):
        if m := re.match(r'^\s*Name:\s*(\S+)',line,re.I): key = interface_key(m[1])
        elif key and (m := re.match(r'^\s*Operational Mode:\s*(.+)',line,re.I)): access[key] = m[1].strip().lower()
    for line in lines('etherchannel summary'):
        for name in re.findall(r'\b([a-zA-Z]+\d+(?:/\d+)+)\([A-Za-z]+\)',line):
            flags[interface_key(name)].add('Bundle')
    for line in lines('interfaces status err-disabled'):
        if line.strip(): flags[interface_key(line.split()[0])].add('Err-disabled')
    for line in lines('mac address-table'):
        if m := re.search(r'^\s*\*?\s*\d+\s+([a-f0-9]{4}\.[a-f0-9]{4}\.[a-f0-9]{4})\s+DYNAMIC\s+.*?(\S+)\s*$',line,re.I):
            mac[interface_key(m[2])].add(m[1].lower())
    key = None
    for line in lines('lldp neighbors detail'):
        if m := re.match(r'^\s*Local (?:Intf|Interface|Port id)\s*:\s*(\S+)',line,re.I):
            key = interface_key(m[1])
            peers[key].add('LLDP peer')
        elif key and (m := re.match(r'^\s*Enabled Capabilities:\s*(.*)',line,re.I)):
            for cap in re.split(r'[,\s]+',m[1]):
                peers[key].add({'B':'Bridge','R':'Router','W':'AP','T':'IP Phone','S':'Station'}.get(cap,'Other'))
    key = None
    for line in lines('running-config'):
        if line and not line[0].isspace():
            key = interface_key(line.split()[1]) if re.match(r'^interface \S+',line) else None
        elif key:
            if re.match(r'\s*channel-group ',line,re.I): flags[key].add('Bundle')
            if re.match(r'\s*spanning-tree bpdufilter enable',line,re.I): flags[key].add('Filter')
    return flags,peers,mac,access


def ports(capture,driver,logs,partial):
    info = overview(capture, driver)
    flags, peers, mac, access = observations(logs)
    for n in info['neighbors']:
        peers[interface_key(n['local'])].add(n['deviceType'] or 'CDP peer')
    config = command_lines(logs.get(RUN)) or []
    summary = command_lines(logs.get('show spanning-tree summary')) or []
    default = any(re.fullmatch(r'spanning-tree portfast (?:edge )?bpduguard default',x.strip(),re.I) for x in config) or any(
        re.search(r'bpdu\s*guard default\s+is enabled',x,re.I) for x in summary)
    filter_default = any(re.search(r'bpdufilter default',x,re.I) for x in config)
    required = [RUN,STP,'show interfaces switchport','show etherchannel summary','show mac address-table','show cdp neighbors detail','show lldp neighbors detail']
    missing = [k for k in required if not command_lines(logs.get(k)) or k in partial]
    trunks = {interface_key(s.split()[0]) for s in command_lines(logs.get('show interfaces trunk')) or [] if re.search(r'\btrunking\b',s,re.I)}
    result = {}
    for p in info['interfaces']:
        if not PHYSICAL.fullmatch(p['name']): continue
        key = interface_key(p['name'])
        f,links = flags[key],peers[key]
        mode = access.get(key,'')
        edge = 'Edge' in f and 'Non-edge' not in f
        guard = p['guard']
        if 'Guard' in f or default and edge and guard!='Disabled':
            guard = 'Operational' if 'Guard' in f else 'Global + edge'
        protected = guard in ('Operational','Global + edge','Enabled')
        rx = p.get('bpduReceived')
        count = len(mac[key])
        up = p['linkState']=='connected' or p['status'].lower()=='up' and p['protocol'].lower()=='up'
        risky = bool(p.get('routingRoles') or links & {'Switch','Core Switch','Core candidate','AP','Router','WLC','Bridge'}
                     or p['mode'] in ('Routed','Layer 3','Trunk') or p['operVlan'].lower() in ('trunk','routed')
                     or key in trunks or 'trunk' in mode or 'Bundle' in f or p['addresses'])
        if 'Err-disabled' in f or 'err-disabled' in p['linkState']:
            status, why = 'Review','Err-disabled port'
        elif risky:
            status,why = ('Policy conflict' if protected else 'Excluded'), 'Network peer, routed port, trunk or bundle'
        elif rx:
            status,why = ('Policy conflict' if protected else 'BPDU detected'),'Received BPDUs'
        elif 'Filter' in f or filter_default or 'Disabled' == guard:
            status,why = 'Review','Check explicit override or BPDU filter'
        elif protected:
            status,why = 'Protected',guard
        elif not up or rx is None or p['admin']=='Shutdown':
            status,why = 'Insufficient data','No active link or missing BPDU counters'
        elif p['voiceVlan'] or links or count>1 or 'Non-edge' in f:
            status,why = 'Review','Neighbor, voice VLAN, multiple MACs or non-edge STP role'
        elif missing or info.get('message') or partial or not capture.get('timeKnown',True):
            status,why = 'Insufficient data','Verify '+', '.join(missing or partial or ['capture date and running configuration'])
        elif not edge or p['mode']!='Access' or mode not in ('access','static access') or count!=1 or default or guard!='Unset':
            status,why = 'Review','Confirm operational edge, client MAC, guard policy and access mode'
        else:
            status,why = 'Recommended','Active access edge, one learned MAC, no network peer or received BPDU. Verify the client.'
        result[key] = dict(Interface=p['name'], Mode=p['mode'], Operational=mode, VLAN=p['accessVlan'] or p['operVlan'],
            Link=p['linkState'] or p['status'], Neighbor=', '.join(sorted(links)), MACs=count if 'show mac address-table' not in missing else None,
            PortFast='Edge' if edge else 'Non-edge' if 'Non-edge' in f else 'Unconfirmed', Guard=guard,
            RX=rx, TX=p.get('bpduSent'), Instances={s['scope']:s['received'] for s in p.get('bpdu',[])},
            Status=status,Reason=why)
    return result


def facts(capture,driver):
    logs = commands(capture)
    partial = capture.get('importSummary',{}).get('partial',[])
    lines = command_lines(logs.get(INV)) or []
    members = hardware_members(lines)
    items,mode = hardware(logs,lines,members)
    names = sum(bool(re.match(r'^\s*NAME:',x,re.I)) for x in lines)
    records = sum(bool(re.match(r'^\s*PID:',x,re.I)) for x in lines)
    complete = bool(items and names==records and INV not in partial and not any('--more--' in x.lower() for x in lines))
    return dict(members=members,items=items,mode=mode,complete=complete,partial=partial,
                stamp=capture.get('capturedAt',''),known=capture.get('timeKnown',True),
                hostname=capture.get('hostname',''),ports=ports(capture,driver,logs,partial))


def port_rows(history):
    current = history[0]
    def identity(f):
        return sorted((m['number'],m['serial']) for m in f['members'])
    for key,row in current['ports'].items():
        records = []
        warnings = set()
        previous = None
        for f in reversed(history):
            p = f['ports'].get(key)
            event, delta = 'Baseline', None
            if not p or p['RX'] is None or STP in f['partial']:
                event = 'Missing counters'
            elif p['RX']:
                warnings.add('BPDU detected')
            if not f['known']: event = 'Unknown time'
            elif len(history)>1 and (not identity(f) or not f['complete'] or identity(f)!=identity(current)):
                event = 'Device or stack changed'
            elif previous and event=='Baseline':
                if any(previous[x]!=p[x] for x in ('Mode','VLAN','Operational')) or set(previous['Instances'])!=set(p['Instances']):
                    event='VLAN, mode or instance changed'
                elif any(n<previous['Instances'][k] for k,n in p['Instances'].items()):
                    event='Counter reset'
                else:
                    delta=p['RX']-previous['RX']
                    event='BPDU increase' if delta else 'Stable'
            if event not in ('Stable','Baseline','BPDU increase'): warnings.add(event)
            if p and p['Status'] in ('Policy conflict','Excluded','Review'): warnings.add('Check previous role')
            records.append(dict(Interface=row['Interface'], Captured=f['stamp'] if f['known'] else 'Unknown',
                Status=event, Delta=delta, **{x:(p or {}).get(x) for x in ('Mode','VLAN','Guard','PortFast','Neighbor','MACs','TX','RX','Instances')}))
            previous = p if p and p['RX'] is not None else None
        summary = row | {'Samples':len(records), 'History':', '.join(sorted(warnings)) or ('Consistent' if len(records)>1 else 'Limited history')}
        if summary['Status']=='Recommended' and warnings:
            summary.update(Status='Review', Reason=summary['History'])
        yield summary,records[::-1]


def hardware_diff(before,after):
    def index(f):
        slots,serials=defaultdict(list),defaultdict(list)
        for item in f['items']:
            slots[item['Location']].append(item)
            if item['Serial']: serials[item['Serial']].append(item)
        return slots,serials
    old,prev=index(before)
    new,now=index(after)
    if (not all(f['complete'] and f['known'] and f['members'] for f in (before,after))
            or not {m['serial'] for m in before['members']}.intersection(m['serial'] for m in after['members'])):
        yield dict(Status='Unconfirmed',Location='Check device identity, inventory completeness and capture time')
        return
    for loc in sorted(old.keys()|new.keys()):
        a,b=old[loc],new[loc]
        if len(a)==len(b)==1 and a[0]['Serial'] and a[0]['Serial']==b[0]['Serial'] and a[0]['PID']==b[0]['PID']: continue
        left,right=(a or [{}])[0],(b or [{}])[0]
        src,dst=left.get('Serial',''),right.get('Serial','')
        status='Unconfirmed'
        if len(a)<=1 and len(b)<=1 and (not a or src) and (not b or dst):
            if dst and len(prev[dst])==len(now[dst])==1 and prev[dst][0]['Location']!=loc:
                yield dict(Status='Moved',Location=loc, Previous=prev[dst][0]['Location'], Serial=dst,PID=right['PID'])
                if not src or now[src]:continue
                dst=''
            if src and now[src] and src!=dst:
                if not dst: continue
                src=''
            if src!=dst: status='Replaced' if src and dst else 'Added' if dst else 'Removed'
        yield dict(Status=status,Location=loc,OldSerial=src,Serial=dst, PID=(right or left)['PID'])
