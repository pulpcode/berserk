"""Run from apps/axon. Supply a NEW output directory. Never installs into the repo."""
import os
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
commit = '09ffdf47e53b1f2b35ccc815fbc83c56f266965f'
if len(sys.argv) != 2 or not (Path.cwd()/'fixtures/water-ops/index.html').is_file():
    raise SystemExit('From apps/axon: python3 rerun.py NEW_RESULT_DIRECTORY')
dest = Path(sys.argv[1]).resolve()
dest.mkdir(exist_ok=False)
previous = here.parent/'input-lab'
baseline = runpy.run_path(str(previous/'replay.py'))
run = subprocess.check_call
with tempfile.TemporaryDirectory(prefix='axon-framework-lab-') as temp:
    tmp = Path(temp)
    home = tmp/'frames'
    home.mkdir()
    for filename,url in baseline['assets'].items():
        file = tmp / filename
        file.parent.mkdir(exist_ok=True, parents=True)
        run(['curl','--proto','=https','-fsSL','--max-time','45',url,'-o',file])
        key = '/'+filename
        if 'the-internet.' in url:
            key = '/'+url.split('.com/')[-1]
        elif filename!='web-form.html' and 'demo.playwright.' not in url:
            key = url.replace('https:', 'http:')
        baseline['check'](baseline['digest'](file),baseline['reference']['fixtures'][key],filename)
    run(['git','init','-q'],cwd=home)
    run(['git','fetch','-q','--depth=1','https://github.com/nanobrowser/nanobrowser.git',commit],cwd=home)
    run(['git','checkout',commit,'--','src/browser-control'],cwd=home)
    lock = here.parent/'framework-lab'/'npm-lock.json'
    shutil.copy(lock,home/'package-lock.json')
    (home/'package.json').write_text(json.dumps(json.loads(lock.read_text())['packages']['']))
    run(['npm','ci','--ignore-scripts','--no-audit','--no-fund'],cwd=home)

    tokens = tmp/'tokens'
    tokens.mkdir()
    shutil.copy(here/'token-lock.json',tokens/'package-lock.json')
    (tokens/'package.json').write_text(json.dumps(json.loads((tokens/'package-lock.json').read_text())['packages']['']))
    run(['npm','ci','--ignore-scripts','--no-audit','--no-fund'],cwd=tokens)
    framework = here.parent/'framework-lab'
    shutil.copy(framework/'lab.cjs',home)
    shutil.copy(here/'verify.cjs',home)
    for group,modes in [('primary',['ax','full','raw','local']),('hybrid',['hybrid'])]:
        out = dest/group
        out.mkdir()
        for name in ['generate.cjs','observe.js']:
            shutil.copy(here/group/name,home)
        run(['node','generate.cjs'],cwd=home)
        with (home/'results.json').open('wb') as f:
            run(['node',home/'snapshot.cjs',tmp,'5',*modes],stdout=f,timeout=600)
        with (out/'summary.json').open('wb') as f:
            run(['node','verify.cjs',framework/'main-pp.json',group],cwd=home,stdout=f,env={**os.environ,'NODE_PATH':str(tokens/'node_modules')})
        shutil.copy(home/'results.json',out)
