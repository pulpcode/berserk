"""Portable command subset for CPUs where an emulated kernel rejects Landlock.

Only fixed utilities receive approved flags and descriptor-bound paths. No shell
or interpreter runs user code. Directory traversal never follows symbolic links.
"""
import contextlib
import json
import os
import shutil
import stat
import subprocess
import sys

DIRECTORY = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY


def parts(root, value, write=False):
    if not value or '..' in value.split('/') or '\\' in value or '\0' in value:
        raise ValueError('子专家文件路径无效。')
    path = os.path.normpath(os.path.join(root, value))
    work = path == root or path.startswith(root + '/')
    tmp = path == '/tmp' or path.startswith('/tmp/')
    seat = any(path == mount or (path.startswith(mount + '/') and
                                 path.split('/')[2].casefold() != '.axon-subagents')
               for mount in ('/workspace', '/inputs', '/project'))
    if not (work or tmp or seat and not write):
        raise ValueError('子专家文件路径越界。')
    return path.split('/')[1:]


def directory(stack, components, create=False):
    fd = os.open('/', DIRECTORY)
    try:
        for part in components:
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            nxt = os.open(part, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = nxt
    except BaseException:
        os.close(fd)
        raise
    stack.callback(os.close, fd)
    return fd


def opened(stack, root, value, write=False, append=False):
    if value == '/dev/null':
        return stack.enter_context(open(value, 'wb' if write else 'rb'))
    path = parts(root, value, write)
    parent = directory(stack, path[:-1])
    flags = os.O_WRONLY | os.O_CREAT if write else os.O_RDONLY
    f = os.open(path[-1], flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
    stream = stack.enter_context(os.fdopen(f, 'wb' if write else 'rb'))
    info = os.fstat(f)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('仅支持未链接的普通文件。')
    if write:
        if append:
            os.lseek(f, 0, os.SEEK_END)
        else:
            os.ftruncate(f, 0)
    return stream


def utility(stack, root, part):
    name, flags, paths = part['name'], part['flags'], part['files']
    if name == 'pwd':
        return ['/usr/bin/printf', '%s\n', root], [], None
    if name == 'ls':
        path = parts(root, paths[0] if paths else '.')
        fd = directory(stack, path)
        names = []
        for leaf in os.listdir(fd):
            if (leaf.startswith('.') and not any('a' in flag for flag in flags)) or (
                    path in (['workspace'], ['project'], ['inputs']) and leaf.casefold() == '.axon-subagents'):
                continue
            info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
                names.append(leaf)
        return (['/usr/bin/ls', *flags, '-d', '--', *names] if names else ['/usr/bin/true']), [fd], f'/proc/self/fd/{fd}'
    args = ['/usr/bin/' + name, *flags]
    if name not in ('echo', 'printf'):
        args.append('--')
    args.extend(part['literals'])
    fds = [opened(stack, root, path, name == 'tee', '-a' in flags).fileno() for path in paths]
    args.extend('/proc/self/fd/' + str(fd) for fd in fds)
    return args, fds, None


def mutate(stack, root, part):
    name, paths = part['name'], part['files']
    if not paths:
        raise ValueError('缺少文件路径。')
    if name == 'mv':
        src, dst = [parts(root, value, True) for value in paths]
        src_parent, dst_parent = directory(stack, src[:-1]), directory(stack, dst[:-1])
        for parent, path, required in [(src_parent, src, True), (dst_parent, dst, False)]:
            try:
                info = os.stat(path[-1], dir_fd=parent, follow_symlinks=False)
            except FileNotFoundError:
                if required:
                    raise
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('只能移动未链接的普通文件。')
        os.rename(src[-1], dst[-1], src_dir_fd=src_parent, dst_dir_fd=dst_parent)
    elif name == 'cp':
        source = opened(stack, root, paths[0])
        target = opened(stack, root, paths[1], True, append=True)
        if os.path.samestat(os.fstat(source.fileno()), os.fstat(target.fileno())):
            raise ValueError('目标与源文件相同。')
        target.seek(0)
        target.truncate()
        shutil.copyfileobj(source, target, 65536)
    elif name == 'mkdir':
        for path in paths:
            components = parts(root, path, True)
            if '-p' in part['flags']:
                directory(stack, components, create=True)
            else:
                os.mkdir(components[-1], 0o700, dir_fd=directory(stack, components[:-1]))
    elif name == 'touch':
        for path in paths:
            os.utime(opened(stack, root, path, True, append=True).fileno())


def main(root, plan):
    with contextlib.ExitStack() as files:
        source = opened(files, root, plan['input']) if plan.get('input') else subprocess.DEVNULL
        target = opened(files, root, plan['output'], True, plan.get('append')) if plan.get('output') else None
        processes = []
        for index, part in enumerate(plan['commands']):
            if part['name'] in ('mv', 'cp', 'mkdir', 'touch'):
                mutate(files, root, part)
                return 0
            args, fds, cwd = utility(files, root, part)
            last = index + 1 == len(plan['commands'])
            proc = subprocess.Popen(args, stdin=source, stdout=target if last else subprocess.PIPE,
                                    pass_fds=fds, cwd=cwd, env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
            if processes:
                source.close()
            processes.append(proc)
            source = proc.stdout
        for proc in processes:
            proc.wait()
        return processes[-1].returncode


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1], json.loads(sys.argv[2])))
    except (OSError, ValueError) as error:
        print(f'子专家分析命令失败：{error}', file=sys.stderr)
        sys.exit(1)
