"""Background, snapshot-scoped analysis and optimistic, single-write inventory reconciliation."""
from collections import defaultdict,Counter
from contextlib import closing
import hashlib,json,re,secrets,sqlite3,threading,zlib
from advisor import facts,port_rows,hardware_diff,INV,RUN
from inventory_review import review_suggestions
from inventory import WORKBOOK_LABELS,serial_key
from protected_backup import transform

TABLES=('advisor','history','stack','parts','changes','review','missing')
MANUAL={'IP Address','Serial'}
IDENTITY={'Hostname','Model','Serial','Cisco_UDI','Device_Type'}
SCHEMA='090.2'


def groups(library, inventory, scope):
    byid={a['id']:a for a in inventory['assets'] if not a.get('demo')}
    selected=set(scope or byid)
    grouped=defaultdict(dict)
    assets=defaultdict(dict)
    if not library.index.exists(): return {}
    with closing(library.connect()) as db:
        for row in db.execute("""SELECT s.*,a.asset,i.timeKnown FROM snapshots s
          JOIN snapshot_assets a ON a.snapshot=s.id LEFT JOIN imported_snapshots i ON i.snapshot=s.id
          WHERE i.pending IS NULL ORDER BY s.capturedEpoch DESC,s.id DESC"""):
            ip=row['address']
            asset=byid.get(row['asset'])
            if not asset or asset['values'].get('IP Address','').strip()!=ip: continue
            if len(grouped[ip])<5:
                grouped[ip].setdefault(row['id'],dict(row))
            if row['id']==next(iter(grouped[ip])):
                assets[ip][row['asset']]=asset
    return {ip:(list(rows.values()),[a for key,a in assets[ip].items() if key in selected])
            for ip,rows in grouped.items() if selected.intersection(assets[ip])}


def cache_read(db, library, row):
    sid=row['id']
    path=library.root/(sid+'.json')
    if not re.fullmatch('[0-9a-f]{32}',sid): raise ValueError('Invalid snapshot')
    digest=hashlib.sha256(path.read_bytes()).hexdigest()
    key=SCHEMA+row['driver']+digest
    entry=db.execute('SELECT payload FROM facts WHERE fingerprint=?',(key,)).fetchone()
    if entry:
        try: return json.loads(zlib.decompress(transform(entry[0],True))),digest
        except (ValueError,zlib.error): pass
    cap=library.read_payload(sid)
    if cap['address']!=row['address']:raise ValueError('Capture mismatch')
    f=facts(cap,row['driver'])
    f['known']=f['known'] and row['timeKnown']!=0
    payload=transform(zlib.compress(json.dumps(f,separators=(',',':')).encode(),3))
    with db:db.execute('INSERT OR REPLACE INTO facts VALUES(?,?)',(key,payload))
    return f,digest


class AnalysisRun:
    def __init__(self,data,inventory,library):
        self.token=secrets.token_hex(16)
        self.scope=data.get('scope') or {}
        self.mode=data.get('mode')
        if self.mode not in ('advisor','hardware','review') or not isinstance(self.scope,dict):
            raise ValueError('Choose a report.')
        self.inventory=inventory
        self.library=library
        self.total=self.done=0
        self.stopped=threading.Event()
        self.finished=False
        self.error=''
        self.skipped=[]
        self.tables={key:[] for key in TABLES}
        self.expected={}
        self.serials=Counter(serial_key(a['values']) for a in inventory['assets'])
        self.same=defaultdict(list)
        for a in inventory['assets']:
            if not a.get('demo'):self.same[a['values'].get('IP Address','').strip()].append(a)
        self.addresses=Counter(a['values'].get('IP Address','').strip() for a in inventory['assets'])
        self.serial_ips=defaultdict(set)

    def work(self):
        try:
            selected=groups(self.library,self.inventory,self.scope)
            self.total=len(selected)
            with closing(sqlite3.connect(self.library.index.with_name('insights.sqlite3'),timeout=10)) as db:
                db.execute('CREATE TABLE IF NOT EXISTS facts(fingerprint TEXT PRIMARY KEY, payload BLOB NOT NULL)')
                for ip,(rows,assets) in selected.items():
                    if self.stopped.is_set():return
                    current=rows[0]
                    try:
                        if current['driver'] not in ('cisco_ios','cisco_xe') or any(self.scope.get(a['id']) not in (None,current['id']) for a in assets):
                            self.skipped.append(ip)
                            continue
                        history=[]
                        for row in (rows[:1] if self.mode=='review' else rows):
                            if self.stopped.is_set():return
                            f,digest=cache_read(db,self.library,row)
                            if not history:self.expected[ip]=(current['id'],digest)
                            history.append(f|{"id":row["id"]})
                        self.add(ip,assets,history,current)
                    except (ValueError,OSError,KeyError,TypeError,IndexError,OverflowError):
                        self.skipped.append(ip)
                    finally:self.done+=1
                for item in self.tables['missing']:
                    if len(self.serial_ips[item['Serial'].lower()])!=1:
                        item.update(Status='Multiple devices report this serial',_locked=True)
        except Exception:
            self.error='Analysis could not complete. Check the local archive and available storage.'
        finally:self.finished=True

    def add(self,ip,assets,history,current):
        f=history[0]
        main=assets[0]['values']
        base=dict(Device=main.get('Hostname') or f['hostname'] or ip,IP=ip,Site=main.get('Site',''),
                  Company=main.get('Company',''),Captured=f['stamp'] if f['known'] else 'Unknown',Snapshot=current['id'])
        tables=self.tables
        if self.mode=='advisor':
            for summary,records in port_rows(history):
                tables['advisor'].append(base|summary)
                for i,record in enumerate(records):
                    tables['history'].append(base|record|{'Snapshot':history[i]['id']})
            if not f['ports']:self.skipped.append(ip)
            return
        members=f['members']
        same=self.same[ip]
        here=Counter(serial_key(a['values']) for a in same)
        if self.mode=='hardware':
            matched=sum(here[m['serial'].lower()]==1 for m in members)
            mismatch=matched!=len(members) or len(same)!=len(members)
            tables['stack'].append(base|dict(Status=f['mode'], Members=len(members), Assets=len(same), Matched=matched,
                Inventory='Incomplete' if not f['complete'] else 'Mismatch' if mismatch else 'Matched',
                Components=len(f['items']),Roles=', '.join(m['number']+' '+m['role']+' '+m['state'] for m in members)))
            for item in f['items']:
                member=next((m for m in members if m['line']==item['Line']),{})
                tables['parts'].append(base|item|dict(Role=member.get('role',''),State=member.get('state','')))
            for before,after in zip(history[1:],history):
                for change in hardware_diff(before,after):
                    tables['changes'].append(base|dict(From=before['stamp'],Captured=after['stamp'],Snapshot=after['id'])|change)
            for m in members:
                sn=m['serial'].lower()
                self.serial_ips[sn].add(ip)
                if here[sn] or len(members)<2 or f['mode']=='Controller / HA review':continue
                blocked=bool(self.serials[sn] or not f['complete'] or not f['known'] or f['mode'] not in ('Switch stack','Stack candidate','StackWise Virtual','VSS'))
                tables['missing'].append(base|dict(Member=m['number'],PID=m['pid'],VID=m['vid'],Serial=m['serial'],
                    Status='Review identity or incomplete output' if blocked else 'Review before adding',_locked=blocked))
            return
        cap=self.library.read_payload(current['id'])
        if not self.scope:
            linked={a['id'] for a in assets}
            identified={m['serial'].lower() for m in members}
            assets=assets+[a for a in same if a['id'] not in linked and serial_key(a['values']) in identified]
        for a in assets:
            vals=a['values']
            result=review_suggestions(cap,vals)
            sn=serial_key(vals)
            member=next((m for m in members if m['id']==result['member']),None)
            collision=bool((sn and (self.serials[sn]>1 or members and not any(m['serial'].lower()==sn for m in members))) or
                           (len(members)>1 or len(same)>1) and (not member or not sn or sn!=member['serial'].lower()))
            context=base|dict(Device=vals.get('Hostname') or base['Device'],Site=vals.get('Site',''),Company=vals.get('Company',''),
                              AssetSerial=vals.get('Serial',''),_asset=a['id'])
            count=0
            for key,choices in result['choices'].items():
                old=vals.get(key,'')
                if not choices:continue
                choice=choices[0]
                if key=='IP Address':
                    choice=next((x for x in choices if x['value']!=old),choice)
                new=choice['value']
                if new==old or not new.strip() or new in ('-','N/A'):continue
                if key=='IP Address' and self.addresses[new]:continue
                partial=choice['command'] in f['partial'] or not f['known'] or choice['command']==INV and not f['complete']
                single_conflict=bool(collision and len(same)==1 and len(members)==1 and self.serials[sn]==1)
                duplicate=bool(member and key in ('Serial','Cisco_UDI','Model') and member['serial'].lower()!=sn and self.serials[member['serial'].lower()])
                manual=key in MANUAL or collision or (key=='Hostname' and len(same)>1) or (key in IDENTITY and old not in ('','-','N/A') and (key!='Hostname' or len(same)>1))
                status='Duplicate serial' if duplicate else 'Incomplete evidence' if partial else 'Identity conflict' if collision else 'Manual review' if manual else 'Changed' if old else 'Empty'
                tables['review'].append(context|dict(Field=WORKBOOK_LABELS[key],Existing=old,Collected=new,Status=status,
                    Source=choice['command'],Line=choice.get('line'),_field=key,_locked=duplicate or partial or (collision and not single_conflict),_manual=manual))
                count+=1
            if not count:
                tables['review'].append(context|dict(Status='Identity conflict' if collision else 'No changes',_locked=True))

    def apply(self,request,inventory):
        selected=request.get('selected')
        key='review' if self.mode=='review' else 'missing'
        if self.mode=='advisor' or not self.finished or self.error or self.stopped.is_set() or not isinstance(selected,list) or not selected or request.get('confirm') is not True:
            raise ValueError('Review the selected changes first.')
        if not all(type(i) is int and 0<=i<len(self.tables[key]) for i in selected):raise ValueError('Invalid selection.')
        current=inventory.get()
        if current['revision']!=self.inventory['revision']: raise ValueError('Inventory changed. Refresh the review.')
        targets=groups(self.library,current,self.scope)
        edits=defaultdict(dict)
        additions=[]
        seen=set()
        manual=set(request.get('manual',[]))
        verified=set()
        if not all(type(n) is int for n in manual):raise ValueError('Invalid manual selection.')
        for index in sorted(set(selected)):
            row=self.tables[key][index]
            ip=row['IP']
            if row.get('_locked') or row.get('_manual') and index not in manual:
                raise ValueError('Review conflicts and manually select sensitive fields.')
            if ip not in verified:
                sid,digest=self.expected[ip]
                if ip not in targets or targets[ip][0][0]['id']!=sid or hashlib.sha256((self.library.root/(sid+'.json')).read_bytes()).hexdigest()!=digest:
                    raise ValueError('New or changed capture detected. Refresh and review again.')
                verified.add(ip)
            if key=='missing':
                sn=row['Serial'].lower()
                if self.serials[sn] or sn in seen: raise ValueError('Serial already exists.')
                seen.add(sn)
                additions.append({'IP Address':ip,'Hostname':row['Device'],'Site':row['Site'],'Company':row['Company'],
                    'Model':row['PID'],'Serial':row['Serial'],'Brand':'Cisco','Device_Type':'Switch',
                    'Cisco_UDI':f"PID:{row['PID']},VID:{row['VID']},SN:{row['Serial']}"})
            else:
                name,value=row['_field'],row['Collected']
                if name in MANUAL:
                    token=(name,value.casefold())
                    if token in seen:raise ValueError('Conflicting IP or serial in this batch.')
                    seen.add(token)
                edits[row['_asset']][name]=value
        for item in self.tables['review']:
            if item['Status']=='Identity conflict' and item['_asset'] in edits and 'Serial' not in edits[item['_asset']]:
                raise ValueError('Confirm the replacement serial together with these changes or review the individual asset.')
        return inventory.mutate('_review_batch',dict(revision=current['revision'],edits=edits,additions=additions),via='Config Analysis')|{'changes':[]}


class Insights:
    def __init__(self,inventory,library):
        self.inventory,self.library=inventory,library
        self.job=None
        self.lock=threading.Lock()

    def action(self,action,request):
        with self.lock:
            if action=='start':
                if self.job and not self.job.finished:
                    self.job.stopped.set()
                self.job=AnalysisRun(request,self.inventory.get(),self.library)
                threading.Thread(target=self.job.work,daemon=True).start()
                return {'token':self.job.token}
            j=self.job
            if not j or j.token!=request.get('token'): raise ValueError('Report expired. Refresh to continue.')
            if action=='cancel':
                j.stopped.set()
                return {}
            if action=='status':
                return dict(finished=j.finished,done=j.done,total=j.total,skipped=j.skipped,error=j.error,
                            counts={key:len(v) for key,v in j.tables.items()})
            if action=='rows' and j.finished and request.get('table') in TABLES:
                start=max(0,int(request.get('offset',0)))
                return {'rows':j.tables[request['table']][start:start+3000]}
            if action=='apply':return j.apply(request,self.inventory)
            raise ValueError('Choose a valid report.')
