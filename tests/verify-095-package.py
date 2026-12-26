from pathlib import Path
import sys,hashlib,json,xml.etree.ElementTree as xml
folder=Path(sys.argv[1]).resolve()
out=folder/'qa'
stage=folder/'Portable'
manifest=json.loads((folder/'NodeLedger-releases.json').read_text())['releases'][0]
assert manifest['version']=='0.9.5'
msi=folder/manifest['file']
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert sha(msi)==manifest['sha256'] and msi.stat().st_size==manifest['bytes']
assert (folder/'SHA256.txt').read_text().split()==[sha(msi),msi.name]
items=[x for x in stage.rglob('*') if x.is_file()]
assert len(items)==len(list((out/'extract/File').iterdir()))
for item in items:
    key='File_'+hashlib.sha256(item.relative_to(stage).as_posix().encode()).hexdigest()[:26]
    assert sha(item)==sha(out/'extract/File'/key),key
doc=xml.parse(out/'installer.wxs')
assert doc.find('.//{*}Package').get('Version')=='0.9.5'
result=dict(version=manifest['version'],bytes=manifest['bytes'],sha256=sha(msi),files=len(items))
(out/'installer-final.json').write_text(json.dumps(result,indent=2))
print(result)
