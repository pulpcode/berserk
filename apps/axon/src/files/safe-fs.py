"""Fixed host filesystem operations; never executes uploaded/user code.

Directory descriptors and O_NOFOLLOW keep every untrusted component anchored,
including when a sandbox concurrently renames directories or replaces symlinks.
"""
import errno
import hashlib
import json
import os
import re
import stat
import sys


SCRATCH = ".axon-subagents"
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def segments(path):
    if not isinstance(path, str) or path.startswith('/') or '\\' in path or any(ord(c) < 32 for c in path):
        raise ValueError('path')
    parts = path.split('/') if path else []
    if (parts and parts[0].casefold() == SCRATCH) or any(p in ('', '.', '..') for p in parts):
        raise ValueError('path')
    return parts


def directory(root, parts, create=False):
    fd = os.open(root, DIRECTORY)
    try:
        for part in parts:
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            nxt = os.open(part, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = nxt
        return fd
    except BaseException:
        os.close(fd)
        raise


def filefd(root, path):
    parts = segments(path)
    if not parts:
        raise ValueError('file')
    parent = directory(root, parts[:-1])
    try:
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            os.close(fd)
            raise ValueError('regular file')
        return fd
    finally:
        os.close(parent)


def remove_child(parent, name):
    # Only descend through a directory descriptor. Unlink links as leaves.
    try:
        fd = os.open(name, DIRECTORY, dir_fd=parent)
    except OSError as error:
        if error.errno not in (errno.ENOTDIR, errno.ELOOP):
            raise
        os.unlink(name, dir_fd=parent)
        return
    try:
        for child in os.listdir(fd):
            remove_child(fd, child)
    finally:
        os.close(fd)
    os.rmdir(name, dir_fd=parent)


def scratch_dispose(root, request, child):
    if not all(isinstance(i, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,99}', i)
               for i in (request, child)):
        raise ValueError('scope')
    try:
        fd = directory(root, [SCRATCH, request])
        try:
            remove_child(fd, child)
        finally:
            os.close(fd)
    except FileNotFoundError:
        pass
    for parts, name in (([SCRATCH], request), ([], SCRATCH)):
        try:
            parent = directory(root, parts)
            try:
                os.rmdir(name, dir_fd=parent)
            finally:
                os.close(parent)
        except OSError as error:
            if error.errno not in (errno.ENOTEMPTY, errno.EEXIST, errno.ENOENT):
                raise
    return dict(disposed=True)


def main(a):
    verb, root = a['verb'], a['root']
    if verb == 'scratch-dispose':
        return scratch_dispose(root, a['requestId'], a['subagentId'])
    if verb == 'list':
        fd = directory(root, segments(a['path']))
        try:
            entries = []
            for name in os.listdir(fd):
                if not a['path'] and name.casefold() == SCRATCH:
                    continue
                if a['search'].casefold() not in name.casefold():
                    continue
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
                    entries.append(dict(name=name, path='/'.join(filter(None, [a['path'], name])), kind='directory' if stat.S_ISDIR(info.st_mode) else 'file', size=info.st_size))
            entries.sort(key=lambda e: (e['kind'] != 'directory', e['name']))
            return dict(path=a['path'], entries=entries[a['offset']:a['offset'] + a['limit']], total=len(entries), offset=a['offset'], limit=a['limit'])
        finally:
            os.close(fd)
    if verb in ('install', 'install-artifact'):
        parts = segments(a['path'])
        if not parts or (verb == 'install' and len(parts) != 1):
            raise ValueError('root upload')
        fd = directory(root, parts[:-1], create=(verb == 'install-artifact'))
        try:
            os.link(a['source'], parts[-1], dst_dir_fd=fd, follow_symlinks=False)
            os.fsync(fd)
            return dict(installed=True)
        finally:
            os.close(fd)
    if verb in ('copy', 'hash'):
        fd = filefd(root, a['path'])
        dest = None
        try:
            if os.fstat(fd).st_size > a['maxBytes']:
                raise OverflowError('size')
            if verb == 'copy':
                dest = os.open(a['destination'], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            digest, size = hashlib.sha256(), 0
            while True:
                chunk = os.read(fd, 64 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > a['maxBytes']:
                    raise OverflowError('size')
                digest.update(chunk)
                if dest is not None:
                    view = memoryview(chunk)
                    while view:
                        view = view[os.write(dest, view):]
            if dest is not None:
                os.fsync(dest)
            return dict(size=size, hash=digest.hexdigest())
        finally:
            os.close(fd)
            if dest is not None:
                os.close(dest)
    raise ValueError('verb')


if __name__ == '__main__':
    try:
        raw = sys.stdin.buffer.read(65537)
        if len(raw) > 65536:
            raise ValueError('arguments')
        result = main(json.loads(raw))
        print(json.dumps(result, ensure_ascii=False))
    except BaseException as error:
        code = 'EXISTS' if isinstance(error, FileExistsError) else 'NOT_FOUND' if isinstance(error, FileNotFoundError) else 'TOO_LARGE' if isinstance(error, OverflowError) else 'UNSAFE_FILE'
        print(json.dumps(dict(error=code)))
        sys.exit(1)
