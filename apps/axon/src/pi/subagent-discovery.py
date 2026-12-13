"""Read-only discovery in the child view of the locked workspace."""
import fnmatch
import json
import os
import runpy
import stat
import subprocess
import sys

work, verb, path, raw, skill_root = sys.argv[1:]
options = json.loads(raw)
parent = runpy.run_path('/opt/axon/files.py' if os.path.exists('/opt/axon/files.py') else '/opt/berserk/files.py')['parent']
parts = path.split('/')
if any(part in ('', '.', '..') for part in parts[1:]) or any(ord(c) < 32 or c == '\\' for c in path):
    raise ValueError('子专家文件路径无效')
in_skill = skill_root.startswith('/skills/') and (path == skill_root or path.startswith(skill_root + '/'))
if not in_skill and path != '/workspace' and not path.startswith('/workspace/'):
    raise ValueError('路径超出工作区')
if len(parts) > 2 and parts[2].casefold() == '.axon-subagents':
    if path != work and not path.startswith(work + '/'):
        raise ValueError('无法访问其他子任务')
limit = max(1, min(int(options.get('limit', 100)), 10000))
matches = []


def search(fd, name):
    flags = ['-i'] if options.get('ignoreCase') else []
    if options.get('literal'):
        flags.append('-F')
    # Use rg's bounded regex engine, on an already checked descriptor only.
    proc = subprocess.Popen(['rg', '--json', '-m', str(limit - len(matches)), *flags, '--', options['pattern']],
                            stdin=fd, stdout=subprocess.PIPE)
    try:
        for line in iter(lambda: proc.stdout.readline(2 * 1024 * 1024 + 1), b''):
            if len(line) > 2 * 1024 * 1024:
                raise ValueError('匹配行过长')
            event = json.loads(line)
            if event['type'] == 'match':
                data = event['data']
                matches.append(dict(path=name, line=data['line_number'], text=data['lines'].get('text', '')[:4096]))
        if proc.wait() not in (0, 1):
            raise ValueError('搜索表达式无效')
    finally:
        proc.kill()
        proc.wait()


def walk(fd, prefix):
    for leaf in sorted(os.listdir(fd)):
        if path == '/workspace' and not prefix and leaf.casefold() == '.axon-subagents':
            continue
        name = os.path.join(prefix, leaf)
        if any(fnmatch.fnmatchcase(name, pat) for pat in options.get('ignore', [])):
            continue
        info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
        directory = stat.S_ISDIR(info.st_mode)
        if not directory and not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
            continue
        if verb == 'ls':
            matches.append(leaf)
        elif directory:
            child = os.open(leaf, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            try:
                walk(child, name)
            finally:
                os.close(child)
        elif fnmatch.fnmatchcase(name, options.get('glob') or (options['pattern'] if verb == 'find' else '*')):
            if verb == 'find':
                matches.append(name)
            else:
                child = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                try:
                    info = os.fstat(child)
                    if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                        search(child, name)
                finally:
                    os.close(child)
        if verb != 'ls' and len(matches) >= limit:
            break


def main():
    try:
        directory, leaf = parent(path)
        try:
            fd = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        finally:
            os.close(directory)
    except FileNotFoundError:
        if verb == 'exists':
            return False
        raise
    try:
        info = os.fstat(fd)
        is_dir = stat.S_ISDIR(info.st_mode)
        if not is_dir and not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
            raise ValueError('文件类型无效')
        if verb == 'stat':
            return is_dir
        if verb == 'exists':
            return True
        if is_dir:
            walk(fd, '')
        elif verb == 'grep':
            search(fd, path)
        else:
            raise ValueError('请选择目录')
        return dict(matches=matches, limitReached=len(matches) >= limit) if verb == 'grep' else matches
    finally:
        os.close(fd)


try:
    print(json.dumps(main(), ensure_ascii=False))
except (OSError, ValueError) as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
