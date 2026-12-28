"""Render the operator-facing notes from the exact offline bundle manifest."""
import json
import re
import sys
from pathlib import Path

bundle = Path(sys.argv[1])
manifest = json.loads((bundle / 'release-manifest.json').read_text(encoding='utf-8'))
version = manifest['version']
archive = manifest['imagesArchive']
images = manifest['images']
arch = manifest['platform'].split('/')[-1]
cpu = {'amd64': 'x86_64', 'arm64': 'aarch64'}[arch]
probe = '已跳过，交付前需补验' if sys.argv[2] == 'true' else '已通过'
changelog = Path(__file__).resolve().parents[2] / 'CHANGELOG.md'
changes = ''
if changelog.is_file():
    for section in re.split(r'^## ', changelog.read_text(encoding='utf-8'), flags=re.M):
        title, _, body = section.partition('\n')
        if title.split('·')[0].strip() == version:
            changes = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', body.strip())
            break
if not changes:
    changes = '没有与此版本号匹配的变更记录。首次安装可按手册进行。升级前请向交付方确认兼容性和迁移要求，勿自行推断。'

image_entries = [('app', '主服务'), ('runtime', '执行沙盒'), ('scanner', '技能扫描')]
if 'browser' in images:
    image_entries.append(('browser', '托管浏览器'))
rows = '\n'.join(
    f"| {label} | `{images[key]['image']}` | `{images[key]['imageId']}` |"
    for key, label in image_entries
)
notes = f"""# {manifest['product']} {version} 离线版本说明

[打开运维操作手册](运维操作手册.md) · [查看交付清单](release-manifest.json)

- 目标平台为 `{manifest['platform']}`，对应 `uname -m` 输出 `{cpu}` 或 `{arch}`。
- 构建时间为 `{manifest['builtAt']}`，源码基线为 `{manifest['gitRevision']}`。基线不包含未提交的修改，实际镜像以表中 ID 为准。
- 构建期沙盒和扫描探针{probe}。
- 本包的 .env 镜像设置为 `AXON_IMAGE={images['app']['image']}`。

## 离线校验

在解压目录运行以下命令，只有显示 OK 才继续。请保留旧版本交付包及升级前的数据和密钥快照。

```bash
printf '%s  %s\\n' '{archive['sha256']}' '{archive['file']}' | sha256sum -c -
```

| 用途 | 镜像标签 | 镜像 ID |
| --- | --- | --- |
{rows}

## 版本变更与兼容性

{changes}

## 现场升级与回退

本包采用 Docker Compose 部署。常规升级使用 `./deploy.sh upgrade`，不得用首次初始化替代升级。若需要专项迁移，先核对适用的旧版本和迁移目标。回退时将旧版程序、原配置和升级前快照配对，按手册第 5 节恢复。
"""
(bundle / '版本说明.md').write_text(notes, encoding='utf-8')
