"""Run from apps/axon. Supply a NEW output directory. Never installs into the repo."""
from concurrent.futures import ThreadPoolExecutor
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
    lock = here/'npm-lock.json'
    shutil.copy(lock,home/'package-lock.json')
    (home/'package.json').write_text(json.dumps(json.loads(lock.read_text())['packages']['']))
    run(['npm','ci','--ignore-scripts','--no-audit','--no-fund'],cwd=home)
    for name in ['lab.cjs','identity.cjs','check.py']:
        shutil.copy(here/name,home/name)

    def execute(mode):
        with (home/f'main-{mode}.json').open('wb') as stream:
            run(['node',home/'lab.cjs',tmp,'5',mode],stdout=stream,timeout=600)
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(execute,['crx','pp','nano']))
    run(['node',home/'identity.cjs',tmp],timeout=240)
    for pattern in ['main-*.json','identity-*.json','lab.cjs','check.py','identity.cjs']:
        for file in home.glob(pattern):
            shutil.copy(file,dest/file.name)
    run([sys.executable,dest/'check.py',previous/'observations.json'])
