"""Fixed file operations for a child, anchored at the locked image's workspace."""
import json
import os
import runpy
import stat
import sys

files = runpy.run_path('/opt/axon/files.py' if os.path.exists('/opt/axon/files.py') else '/opt/berserk/files.py')


def main():
    op, path, limit = sys.argv[1:4]
    limit = int(limit)
    if op == 'create':
        # Exclusive leaf ownership: never adopt or clean up a pre-existing child.
        for attempt in range(4):
            try:
                parent, leaf = files['parent'](path, writable=True, create=True)
                try:
                    os.mkdir(leaf, 0o700, dir_fd=parent)
                finally:
                    os.close(parent)
                return
            except FileNotFoundError:
                # A sibling's dispose may prune an empty request directory
                # between opening its descriptor and creating our leaf.
                if attempt == 3:
                    raise
    if op == 'read':
        fd = files['opened'](path)
        with os.fdopen(fd, 'rb') as f:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('仅支持未链接的普通文件。')
            if info.st_size > limit:
                raise ValueError('文件超过读取上限。')
            data = f.read(limit + 1)
            if len(data) > limit:
                raise ValueError('文件超过读取上限。')
            sys.stdout.buffer.write(data)
        return
    parent, leaf = files['parent'](path, writable=True, create=op == 'write')
    try:
        flags = os.O_RDWR | (os.O_CREAT if op == 'write' else 0)
        fd = os.open(leaf, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
        with os.fdopen(fd, 'r+b') as target:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('拒绝修改链接或特殊文件。')
            if op == 'edit':
                old, new = json.load(sys.stdin)
                data = target.read(limit + 1)
                if len(data) > limit:
                    raise ValueError('文件超过编辑上限。')
                content = data.decode('utf-8')
                if not old or content.count(old) != 1:
                    raise ValueError('编辑原文必须唯一匹配。')
                data = content.replace(old, new, 1).encode('utf-8')
            elif op == 'write':
                data = sys.stdin.buffer.read(limit + 1)
            else:
                raise ValueError('文件操作无效。')
            if len(data) > limit:
                raise ValueError('文件超过写入上限。')
            target.seek(0)
            target.write(data)
            target.truncate()
            target.flush()
            os.fsync(fd)
    finally:
        os.close(parent)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError) as error:
        print(f'子专家文件操作失败：{error}', file=sys.stderr)
        sys.exit(1)
