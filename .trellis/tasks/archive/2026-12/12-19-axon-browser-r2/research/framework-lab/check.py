"""Offline consistency check. Optional argument is the previous lab's observations.json."""
import hashlib
import json
from pathlib import Path
from statistics import median
import sys

root = Path(__file__).resolve().parent
prev = Path(sys.argv[1]) if len(sys.argv)>1 else root.parent/'input-lab'/'observations.json'
base = json.loads(prev.read_text())
cases = {(r['name'], r['round']):r['want'] for r in base['results'] if r['mode']=='cdp'}
assert len(cases)==75
group={}
for mode in ['crx','pp','nano']:
    d=json.loads((root/f'main-{mode}.json').read_text())
    assert d['scriptHash']==hashlib.sha256((root/'lab.cjs').read_bytes()).hexdigest()
    assert all(d[k]==base[k] for k in ['browser','playwright','fixtures','node','arch','platform'])
    rows=d['results']
    assert len(rows)==75 and {(r['name'],r['round']):r['want'] for r in rows}==cases
    group[mode]={}
    for r in rows:
        assert r['mode']==mode and not r['errors'] and not r.get('cleanup')
        assert 'not attached' in r['postDetach'] and 'attachMs' in r
        assert r['ok']==('error' not in r and r.get('got')==r['want'])
        group[mode][r['name'],r['round']]=r
    print(mode,d['buildStats'][mode]['bytes'],'bytes',sum(r['ok'] for r in rows),'/ 75')
    print('Failures',sorted(set(r['name'] for r in rows if not r['ok'])))
    identity=json.loads((root/f'identity-{mode}.json').read_text())
    assert len(identity)==5 and all(r['mode']==mode and 'observed' in r for r in identity)
    print({r['variant']:r['state'] for r in identity})
shared=[case for case in cases if all(g[case]['ok'] for g in group.values())]
for m,g in group.items():
    print(m,'common passes',len(shared),'median ms',*[median(g[c][k] for c in shared) for k in ('attachMs','inputMs')])
for name in sorted({c[0] for c in cases}):
    print(name,*[sum(r['ok'] for r in g.values() if r['name']==name) for g in group.values()])
