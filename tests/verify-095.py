"""Offline role analysis and WebView fixtures, never start device jobs."""
from pathlib import Path
import os, sys, tempfile, json, io, copy
stage=Path(sys.argv[1]).resolve()
sys.path.insert(0,str(stage/'Portable/Application'))
from app import Server
from inventory import row
from openpyxl import load_workbook

def seed(server):
    inv=server.inventory
    data=inv.get()
    data['assets']=[]
    def add(i,kind,model='',site='LAB',alias=''):
        entry=row(dict(Hostname=alias or 'Device-'+str(i),Site=site,Company='Example' if site=='LAB' else 'Another',
                      Model=model,Device_Type=kind,Serial='SN'+str(i),**{'IP Address':'192.0.2.'+str(i)}))
        data["assets"].append(entry)
        return entry["id"]
    keys={i:add(i,'Switch','C9300') for i in range(1,6)}
    keys[6]=add(6,'Switch','C9800-L-F-K9')
    keys[7]=add(7,'WLC','AIR-CT3504-K9','WEST')
    keys[8]=add(8,'Switch','C1300-8FP-2G',alias='CORE-WLC')
    keys[9]=add(9,'Router','ISR4331')
    keys[10]=add(10,'AP','C9120AXI')
    keys[11]=add(11,'UPS')
    keys[12]=add(12,'Switch','C9300',site='')
    keys[13]=add(1,'Switch','C9300')
    for i in range(20,45):add(i,'Access Switch','WS-C2960','WEST')
    for i,neighbors in {1:[2,3,4],2:[1,5],3:[1],4:[1],5:[2,10],6:[]}.items():
        cdp='\n'.join(f'Device ID: Device-{peer}\nIP address: 192.0.2.{peer}\nPlatform: {"C9120" if peer==10 else "WS-C2960"}, Capabilities: Switch\nInterface: Gi1/0/{peer}, Port ID (outgoing port): Gi1/0/{i}' for peer in neighbors)
        outputs={'show version':'Cisco C9800-L-F-K9 processor' if i==6 else 'Cisco C9300-24T processor',
                 'show running-config':'hostname Lab\n'+('ip default-gateway 192.0.2.1\n' if i in (3,4) else '')+'end'}
        if i==1:outputs['show ip interface brief']='Vlan1 192.0.2.1 YES manual up up\nGi1/1/3 192.0.2.250 YES manual up up'
        if i in (3,4,5):outputs['show interfaces status']='Gi1/0/24 client connected 23 a-full a-1000 BaseT'
        if cdp: outputs['show cdp neighbors detail']=cdp
        if i==1:outputs['show ip eigrp neighbors']='0 192.0.2.200 Gi1/1/3 11 1w3d 6 100 0 17225863'
        capture=dict(capturedAt='2026-12-20T00:00:00+00:00',hostname='Device-'+str(i),address='192.0.2.'+str(i),protocol='SSH',
                     commands=[dict(command=k,output=v) for k,v in outputs.items()])
        server.capture_library.store(capture,[keys[1],keys[13]] if i==1 else [keys[i]],"cisco_xe")
    inv._save(data)
    return keys

def verify(s):
    keys=seed(s)
    source=s.inventory.path.read_bytes()
    def run(**params):return s.post('/api/device-roles',{'revision':0,**params})
    first=run()
    roles=first["roles"]
    expected=['Site Core','Transit Switch','Access Switch','Access Switch','Access Switch','WLC','WLC','Unclassified Switch','Router','AP','Unknown','Unclassified Switch','Site Core']
    for i,role in enumerate(expected,1):
        assert roles[keys[i]]['role']==role,(i,roles[keys[i]])
    assert roles[keys[1]]['confidence']=='High' and 'EIGRP' in str(roles[keys[1]])
    assert roles[keys[6]]['confidence']=='Conflict' and 'Conflicting' in str(roles[keys[6]])
    assert len(roles)==38 and run()==first
    assert sum(r["role"]=="Access Switch" for r in roles.values())==3
    from device_roles import identity, evidence, site_roles, RoleAnalysis
    from ios_observations import model_family
    from analysis_defaults import DEFAULT_COMMANDS
    assert len(DEFAULT_COMMANDS)==37 and len(set(DEFAULT_COMMANDS))==37
    from network import collection_options
    opts=dict(username="fixture",password="fixture",protocol="Ssh",port=22,commands="\n".join(DEFAULT_COMMANDS))
    assert tuple(collection_options(opts)["commands"])==DEFAULT_COMMANDS
    for invalid in ["show version | redirect file","\n".join(["show version"]*65)]:
        try:collection_options(dict(opts,commands=invalid))
        except ValueError:pass
        else:raise AssertionError("Invalid command set")
    for model,expected in {"MR44":"AP","MX67W":"Security & SD-WAN","MS130-24":"Switch","MG41":"Cellular Gateway",
        "Cisco VG224":"Voice Gateway","VG310":"Voice Gateway","AIR-CT3504":"WLC","C9120AXI":"AP","PWR-C1-715WAC":"Component","C9300-NM-8X":"Component","SFP-10G-SR":"Component","NPort 5150":"Serial Device Server","EDS-205":"Switch","FPR1120":"Firewall"}.items():
        assert model_family(model)==expected,(model,model_family(model))
    vg=evidence({"show running-config":{"output":"voice-port 0/0/0\ndial-peer voice 1 pots"}})
    assert identity(row({"Device_Type":"Router","Model":"ISR4431"}),vg)[0]=="Voice Gateway"
    conflict=identity(row({"Device_Type":"AP","Model":"MX67"}),{})
    assert conflict[:2]==("Security & SD-WAN","Conflict")
    assert identity(row({"Device_Type":"Router"}),evidence({"show running-config":{"output":"dial-peer voice 1 voip"}}))[0]=="Router"
    assert evidence({"show voice port summary":{"output":"0/0/0 -- fxs-ls up up on-hook"},"show dial-peer voice summary":{"output":"12 pots up up 55"}})["voice"]
    assert evidence({"show standby brief":{"output":"Vl1 10 110 P Active local 192.0.2.5 192.0.2.9"},"show ip interface brief":{"output":"Vl1 192.0.2.1 YES manual up up"}})["virtual"]=={"192.0.2.9"}
    assert not evidence({"show voice port summary":{"available":False}})["voice"]
    locked=s.post('/api/device-roles/override',dict(asset=keys[1],revision=0,role="Voice Gateway",analyzedAt=first["analyzedAt"]))
    s.role_analysis=RoleAnalysis(s.capture_library)
    r=run()["roles"][keys[1]]
    assert r["role"]=="Voice Gateway" and r["automatic"]=="Site Core" and r["lockedAt"]
    assert any(n["deviceRole"]=="Voice Gateway" for n in s.config_action("site-topology",{"site":"LAB"})["nodes"])
    def lock(k,label):
        return s.post('/api/device-roles/override',dict(asset=keys[k],revision=0,role=label,analyzedAt=run()["analyzedAt"]))
    assert lock(9,"Component")["networkCount"]==37
    assert not any(n["id"]==keys[9] for n in s.config_action("site-topology",{"site":"LAB"})["nodes"])
    assert not any(n["id"]==keys[9] for site in s.config_action("all-topology",{})["sites"] for n in site["devices"])
    lock(9,"")
    assert lock(11,"Router")["roles"][keys[11]]["role"]=="Router"
    s.capture_library.store(dict(capturedAt="2026-12-24T00:00:00+00:00",address="192.0.2.11",hostname="Lab",commands=[dict(command="show version",output="Cisco VG310 processor")]),[keys[11]],"cisco_ios")
    fact=run()["roles"][keys[11]]
    assert fact["role"]=="Router" and fact["automatic"]=="Voice Gateway"
    assert lock(11,"")["roles"][keys[11]]["role"]=="Voice Gateway"
    first=lock(1,"")
    # Distinct routed branches with two access switches on each side.
    items=[{"id":i,"values":{"Model":"C9300","Device_Type":"Switch"}} for i in range(7)]
    links=[dict(a=i,b=j,observations=[{"from":i,"local":"Gi0/"+str(j),"remote":"Gi0/9"}]) for i,j in ((0,1),(0,2),(1,3),(1,4),(2,5),(2,6))]
    obs={i:dict(gateways=set(),clients={"gigabitethernet0/24"}) for i in range(3,7)}
    obs[0]=dict(gateways=set(),l3=True,active={"gigabitethernet0/1","gigabitethernet0/2"},peers={"gigabitethernet0/1","gigabitethernet0/2"})
    def test_graph():return [r["role"] for r in site_roles(items,{"links":links},{},obs,{}).values()]
    assert test_graph()==["Dedicated Core","Distribution Switch","Distribution Switch"]+["Access Switch"]*4,test_graph()
    obs[0]={"gateways":set()}
    assert test_graph()[:3]==["Unclassified Switch"]*3
    assert test_graph()[3]=="Unclassified Switch"
    params=dict(ids=[keys[1],keys[6]],revision=0,analyzedAt=first['analyzedAt'])
    blob=s.post('/api/device-roles/export',params)
    sheet=load_workbook(io.BytesIO(blob)).active
    assert sheet.max_row==3 and sheet['G3'].value=='Switch' and sheet['H3'].value=='WLC'
    assert sheet['I2'].value=='High' and 'EIGRP' in sheet['J2'].value
    assert load_workbook(io.BytesIO(s.post('/api/templates',{}))).active.max_column==27
    assert run(refresh=True)['analyzedAt']!=first['analyzedAt']
    try:s.post('/api/device-roles/export',params)
    except ValueError:pass
    else:raise AssertionError('stale export')
    assert source==s.inventory.path.read_bytes()
    for addr,expected in [('192.0.2.99','Voice Gateway'),('192.0.2.11','WLC')]:
        s.capture_library.store(dict(capturedAt='2026-12-25T00:00:00+00:00',address=addr,hostname='Lab',commands=[dict(command='show version',output='Cisco C9800-L-F-K9 processor')]),[keys[11]],'cisco_ios')
        assert run()['roles'][keys[11]]['role']==expected
    assert s.inventory.path.read_bytes()==source
    print('PASS all roles, confidence, CDP tiers, gateway + EIGRP, aliases, inventory conflicts, no name inference, cache, XLSX, stale export and unchanged inventory')
if '--fixture' in sys.argv:
    with Server(0,Path(os.environ["NODELEDGER_TEST_PROFILE"])/"assets.json","nodeledger") as s:seed(s)
else:
    with tempfile.TemporaryDirectory() as root:
        with Server(0,Path(root)/'assets.json','nodeledger') as s:verify(s)
