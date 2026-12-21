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


    framework = here.parent/'framework-lab'
    shutil.copy(framework/'lab.cjs',home)
    (home/'hybrid').mkdir()
    shutil.copy(here.parent/'snapshot-lab/hybrid/observe.js',home/'hybrid')

    old=here.parent/'qwen-lab'
    for f in ['qgen.cjs','agent.js']:
        shutil.copy(old/f,home)
    for f in ['pgen.cjs','loop.js']:
        shutil.copy(here.parent/'pi-lab'/f,home)
    for f in ['gen24.cjs','score24.cjs']:
        shutil.copy(here/f,home)
    run(['node','pgen.cjs'],cwd=home)
    run(['node','gen24.cjs'],cwd=home)
    import time
    for trial in range(14):
        with (dest/'results.json').open('wb') as stream:
            res=subprocess.run(['node','--max-old-space-size=170',home/'ab.cjs',tmp,'3','real'],stdout=stream,stderr=subprocess.PIPE,timeout=1800,env={**os.environ,'OUT':str(dest/'progress')})
        if res.returncode==0:
            break
        if b'memory' not in res.stderr.lower() or trial==13:
            raise RuntimeError(res.stderr[-400:])
        time.sleep(9)
    with (dest/'summary.json').open('wb') as stream:
        run(['node','score24.cjs',dest/'results.json',here.parent/'pi-lab/results.json'],cwd=home,stdout=stream)
