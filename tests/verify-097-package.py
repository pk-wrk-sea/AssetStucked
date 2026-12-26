from pathlib import Path
import sys,hashlib,json,xml.etree.ElementTree as xml
folder=Path(sys.argv[1]).resolve()
out=folder/'qa'
stage=folder/'Portable'
product='AssetStucked' if '097' in folder.name else 'NodeLedger'
version='0.9.7' if product=='AssetStucked' else '0.9.6'
manifest=json.loads((folder/f'{product}-releases.json').read_text())['releases'][0]
assert manifest['version']==version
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
assert doc.find('.//{*}Package').get('Version')==version
pkg=doc.find('.//{*}Package')
assert pkg.get('Name')==pkg.get('Manufacturer')==product
assert pkg.get('UpgradeCode').strip('{}').lower()=='8c1cac8d-cabb-46c6-9168-45b07f465368'
assert (stage/(product+'.exe')).exists() and (stage/'AssetStucked.UpdateHelper.exe').exists()
assert any(x.get('Name')=='AssetStucked' and x.get('Target')=='[INSTALLFOLDER]'+product+'.exe' for x in doc.findall('.//{*}Shortcut'))
assert all(f.name not in ['assets.json','ssh-known-hosts.sqlite3','collector-preferences.json'] and f.suffix.lower()!='.sqlite3' for f in items)
result=dict(version=manifest['version'],bytes=manifest['bytes'],sha256=sha(msi),files=len(items))
(out/'installer-final.json').write_text(json.dumps(result,indent=2))
print(result)
