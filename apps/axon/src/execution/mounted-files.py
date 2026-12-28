"""Container-only extension of the locked image's anchored file helper."""
import json
import os
import runpy
import stat
import sys

files = runpy.run_path('/opt/axon/files.py' if os.path.exists('/opt/axon/files.py') else '/opt/berserk/files.py')
image_path_parts = files['path_parts']


def mounted_path_parts(path, writable=False):
    for root in ('/inputs', '/project'):
        if path == root or path.startswith(root + '/'):
            if writable:
                raise ValueError('对话附件和项目文件只读。')
            # Apply the image's normal path validation, then open the actual
            # read-only mount, never a relative path inside /workspace.
            _, parts = image_path_parts('/workspace' + path[len(root):])
            if parts and parts[0].casefold() == '.axon-subagents':
                raise ValueError('无法访问其他子任务。')
            return root, parts
    return image_path_parts(path, writable)


# The released image predates these mounts. Extend only its root selector in
# this one helper process, reusing its O_NOFOLLOW traversal and byte limits.
files['parent'].__globals__['path_parts'] = mounted_path_parts


def run_mounted_operation():
    try:
        if sys.argv[1] == 'stat' and sys.argv[4:] == ['full']:
            fd = files['opened'](sys.argv[2])
            try:
                info = os.fstat(fd)
                print(json.dumps(dict(directory=stat.S_ISDIR(info.st_mode), size=info.st_size,
                                      mtimeMs=info.st_mtime_ns / 1_000_000)))
            finally:
                os.close(fd)
        else:
            files['main']()
    except (OSError, ValueError) as error:
        print(f'读取文件失败：{error}', file=sys.stderr)
        sys.exit(1)
