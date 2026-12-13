"""Check both delivery formats without a Docker daemon or network."""
import json
import os
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

script = Path(__file__).resolve().with_name('pack-delivery.sh')
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    docker = out / 'docker'
    docker.write_text("""#!/bin/sh
case "$1" in
  info|build|run) exit 0 ;;
  image) printf 'sha256:%064d\\n' 1 ;;
  save) echo fixture ;;
  *) exit 1 ;;
esac
""")
    docker.chmod(0o700)
    for arch, extra in [('amd64', []), ('arm64', ['--no-archive', '--skip-probes', '--version', 'test-build'])]:
        subprocess.run(['bash', script, '--output', tmp, '--arch', arch, *extra], check=True,
                       env={**os.environ, 'PATH': tmp + os.pathsep + os.environ['PATH']})
        folder = next(out.glob(f'axon-*-{arch}'))
        manifest = json.loads((folder / 'release-manifest.json').read_text())
        notes = (folder / '版本说明.md').read_text()
        for doc in ['运维操作手册.md', '版本说明.md']:
            content = (folder / doc).read_text()
            for link in re.findall(r'\]\(([^)]+)\)', content):
                assert (folder / link).is_file(), link
            for block in re.findall(r'```bash\n(.*?)```', content, re.S):
                subprocess.run(['bash', '-n'], input=block, text=True, check=True)
        assert manifest['platform'] in notes and manifest['version'] in notes
        assert all(item['imageId'] in notes and item['image'] in notes for item in manifest['images'].values())
        assert manifest['imagesArchive']['sha256'] in notes
        checksum = next(line for line in notes.splitlines() if line.startswith('printf '))
        subprocess.run(['bash', '-c', checksum], cwd=folder, check=True)
        if extra:
            assert '已跳过' in notes and '没有与此版本号匹配' in notes
        else:
            with tarfile.open(str(folder) + '.tar.gz') as archive:
                for doc in ['运维操作手册.md', '版本说明.md']:
                    assert archive.extractfile(folder.name + '/' + doc).read() == (folder / doc).read_bytes()
