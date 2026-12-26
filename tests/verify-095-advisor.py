"""Only synthetic captures in a fresh test profile."""
from pathlib import Path
import sys,os,tempfile,copy
sys.path.insert(0,str(Path(sys.argv[1]).resolve()/'Portable/Application'))
from app import Server
from insights import AnalysisRun
from advisor import facts,port_rows,hardware_diff
from analysis_defaults import DEFAULT_COMMANDS

def sample(ip,serial,second='LAB002',rx=0,day=1):
    outputs={
    'show running-config':"""hostname LAB-SW
interface GigabitEthernet1/0/1
 switchport mode access
 switchport access vlan 10
 spanning-tree portfast
!
interface GigabitEthernet1/0/2
 switchport mode trunk
!
end""",
    'show inventory':f'''NAME: "Switch 1", DESCR: "Switch"
PID: C9300-24T, VID: V01, SN: {serial}
NAME: "Switch 1 Power Supply A", DESCR: "Power Supply"
PID: PWR-C1, VID: A, SN: POWER1
NAME: "Switch 2", DESCR: "Switch"
PID: C9300-24T, VID: V02, SN: {second}
NAME: "Gi2/1/1", DESCR: "SFP"
PID: GLC-LH-SMD, VID: A, SN: OPT1''',
    'show switch':'*1 Active 0000.0000.0001 15 V01 Ready\n 2 Standby 0000.0000.0002 13 V01 Ready',
    'show version':'Cisco IOS XE Software, Version 17.09.04a\nCisco IOS Software, Catalyst (CAT9K_IOSXE), Version 17.9.4a',
    'show interfaces switchport':'Name: Gi1/0/1\nOperational Mode: static access',
    'show spanning-tree detail':f'Port 1 (GigabitEthernet1/0/1) of VLAN0010 is designated forwarding\n The port is in the portfast mode\n BPDU: sent 142, received {rx}',
    'show interfaces status':'Gi1/0/1  Laptop    connected  10    a-full a-1000 10/100/1000BaseTX',
    'show ip interface brief':'GigabitEthernet1/0/1 unassigned YES unset up up',
    'show etherchannel summary':'Number of channel-groups in use: 0',
    'show mac address-table':'10   1234.5678.abcd DYNAMIC Gi1/0/1',
    'show cdp neighbors detail':'Total cdp entries displayed : 0',
    'show lldp neighbors detail':'Total entries displayed: 0'}
    return dict(capturedAt=f'2026-12-{day:02}T00:00:00+00:00',hostname='LAB-SW',address=ip,protocol='SSH',
                commands=[dict(command=k,output=v) for k,v in outputs.items()])
def test(path):
    assert len(DEFAULT_COMMANDS)==37
    def parse(c):return facts(c,'cisco_xe')
    a=sample('192.0.2.20','LAB001')
    f=parse(a)
    assert f['mode']=='Switch stack' and len(f['items'])==4
    def verdict(*snap):return list(port_rows(snap))[0][0]['Status']
    assert verdict(f)=='Recommended',f['ports']
    assert list(port_rows([f]))[1][0]['Status']=='Excluded'
    assert verdict(f,parse(sample(a['address'],'LAB001',rx=1)))=='Review'
    assert verdict(f,parse(sample(a['address'],'CHANGED')))=='Review'
    assert verdict(parse(dict(a,commands=a['commands'][:-1])))=='Insufficient data'
    for expr,append,want in [('show etherchannel summary','1 Po1(SU) LACP Gi1/0/1(P)','Excluded'),('show running-config','spanning-tree portfast bpduguard default','Protected'),('show lldp neighbors detail','Local Intf: Gi1/0/1\nEnabled Capabilities: B','Excluded'),('show mac address-table','10 1111.0000.abcd DYNAMIC Gi1/0/1','Review')]:
        c=copy.deepcopy(a)
        next(x for x in c['commands'] if x['command']==expr)['output']+='\n'+append
        assert verdict(parse(c))==want,expr
    assert list(hardware_diff(f,f|dict(complete=False)))[0]['Status']=='Unconfirmed'
    with Server(0,path/'assets.json','nodeledger','0.9.0') as s:
        inv=s.inventory
        def add(ip,sn):
            return inv.mutate('asset',dict(revision=inv.get()['revision'],values={'IP Address':ip,'Serial':sn,'Hostname':'LAB-SW','Site':'LAB','Company':'Example'}))['assets'][-1]['id']
        u=add(a['address'],'LAB001')
        s.capture_library.store(sample(a['address'],'LAB001','LABOLD'),[u],'cisco_xe')
        sid=s.capture_library.store(sample(a['address'],'LAB001',day=2),[u],'cisco_xe')
        v=add('192.0.2.21','LAB003')
        s.capture_library.store(sample('192.0.2.21','LAB003','LAB004',rx=0 if os.environ.get('NODELEDGER_TEST_PROFILE') else 2),[v],'cisco_ios')
        def run(mode,scope=None):
            job=AnalysisRun(dict(mode=mode,scope=scope),inv.get(),s.capture_library)
            job.work();assert not job.error and not job.skipped,(job.error,job.skipped)
            return job
        hw=run('hardware')
        assert hw.tables['changes'][0]['Status']=='Replaced'
        assert len(hw.tables['missing'])==2
        assert len(run('advisor').tables['history'])==6
        assert run('review',{u:sid}).total==1
        review=run('review')
        rows=review.tables['review']
        choices=[k for k,r in enumerate(rows) if not r.get('_manual') and not r.get('_locked')]
        assert len(choices)>=4
        if os.environ.get('NODELEDGER_TEST_PROFILE'):return
        def check_fail(fn):
            try:fn()
            except ValueError:return
            raise AssertionError('unsafe write')
        def apply(job,sel):return job.apply(dict(confirm=True,selected=sel),inv)
        check_fail(lambda:apply(review,[-1]))
        before=inv.get()
        changed=apply(review,choices)
        assert changed['revision']==before['revision']+1 and len(inv.get()['changes'])==len(before['changes'])+2
        check_fail(lambda:apply(hw,[0]))
        assert len(apply(run('hardware'),[0])['assets'])==len(before['assets'])+1
        later=run('hardware')
        s.capture_library.store(sample('192.0.2.21','LAB003','LAB005',day=3),[v],'cisco_ios')
        check_fail(lambda:apply(later,[0]))
        assert b'LAB001' not in (path/'insights.sqlite3').read_bytes()
with tempfile.TemporaryDirectory() as td:test(Path(os.environ.get('NODELEDGER_TEST_PROFILE') or td))
print('PASS advisor, hardware, historical analysis and inventory review')
