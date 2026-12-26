from pathlib import Path
import sys,hashlib,json,xml.etree.ElementTree as xml
folder=Path(sys.argv[1]).resolve()
out=folder/'qa'
stage=folder/'Portable'
product='AssetStucked'
version='0.10.0'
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
app=stage/'Application'
private_ext=['.pdb','.sqlite','.sqlite3','.ps1','.cs','.csproj','.env','.bak','.db','.xlsx','.csvx','.wixpdb','.key','.pfx']
assert not [p for p in items if p.suffix.lower() in private_ext]
assert all(p.suffix.lower() in ('.pyc','.html','.js','.css','.svg') for p in app.iterdir())
assert (app/'signal.svg').read_bytes()==Path('branding/Signal-A.svg').read_bytes()
assert not any(p.name.startswith('verify-') for p in items)
import os
sensitive=[str(Path.home()).lower(), 'github_pat_', 'ghp_']
sensitive.extend(value.strip().lower() for value in os.getenv('ASSETSTUCKED_PRIVATE_MARKERS', '').split(';') if value.strip())
for f in items:
    raw=f.read_bytes().lower()
    if f.is_relative_to(app) or f.name.startswith('AssetStucked'):
        for needle in sensitive:
            assert needle.encode() not in raw and needle.encode('utf-16le') not in raw,f.name
    assert str(Path.home()).lower().encode() not in raw, f.name
    assert str(Path.home()).lower().encode('utf-16le') not in raw, f.name
ico=Path('desktop/AssetStucked.ico').read_bytes()
assert ico[4]==10
assert all(ico[-2000:] in (stage/n).read_bytes() for n in ['AssetStucked.exe','AssetStucked.UpdateHelper.exe'])
assert any(icon.get('Id')=='AssetStuckedIcon' for icon in doc.findall('.//{*}Icon'))
assert 'pk-wrk-sea/AssetStucked'.encode('utf-16le') in (stage/'AssetStucked.dll').read_bytes()
assert 'pk-wrk-sea/NodeLedger'.encode('utf-16le') not in (stage/'AssetStucked.dll').read_bytes()
result=dict(version=manifest['version'],bytes=manifest['bytes'],sha256=sha(msi),files=len(items))
(out/'installer-final.json').write_text(json.dumps(result,indent=2))
print(result)
