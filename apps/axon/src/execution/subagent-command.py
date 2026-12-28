"""Fixed launcher supplied by the host to the existing Linux execution image.

The parent mounts its working directory read/write. AST checks cannot inspect
Python scripts or resolve symlinks: restrict the process before executing Bash.
"""
import ctypes
import errno
import os
import socket
import stat
import sys
import termios

libc = ctypes.CDLL(None, use_errno=True)
READ_FILE, READ_DIR, EXECUTE = 1 << 2, 1 << 3, 1
READ = READ_FILE | READ_DIR
# Ordinary files/directories only. Excludes device creation, symlinks and ioctl.
WORK = READ | (1 << 1) | (1 << 4) | (1 << 5) | (1 << 7) | (1 << 8) | (1 << 13) | (1 << 14)
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
O_ACCMODE = os.O_RDONLY | os.O_WRONLY | os.O_RDWR
SCMP_CMP_EQ = 4
SCMP_CMP_MASKED_EQ = 7


def handled_fs_mask(abi):
    if abi >= 5:
        return (1 << 16) - 1
    if abi >= 3:
        return (1 << 15) - 1
    if abi >= 2:
        return (1 << 14) - 1
    return (1 << 13) - 1


def ruleset_attr_size(abi):
    if abi >= 6:
        return 24
    if abi >= 4:
        return 16
    return 8


def work_access_mask(abi):
    return WORK & handled_fs_mask(abi)


def legacy_open_flag_rules():
    # ABI 1-2 cannot mediate truncate. Reject O_RDONLY|O_TRUNC via three disjoint
    # masked-equality allow rules while keeping normal reads and Landlock-gated writes.
    trunc = os.O_TRUNC
    both = O_ACCMODE | trunc
    return (
        (trunc, 0),
        (both, os.O_WRONLY | trunc),
        (both, os.O_RDWR | trunc),
    )


class Ruleset(ctypes.Structure):
    _fields_ = [('fs', ctypes.c_uint64), ('net', ctypes.c_uint64), ('scoped', ctypes.c_uint64)]


class PathBeneath(ctypes.Structure):
    _layout_ = 'ms'
    _pack_ = 1
    _fields_ = [('access', ctypes.c_uint64), ('parent', ctypes.c_int32)]


def checked(code):
    if code < 0:
        raise OSError(ctypes.get_errno(), '内核无法启用子专家执行隔离')
    return code


def grant(rules, fd, access):
    attr = PathBeneath(access, fd)
    checked(libc.syscall(445, rules, 1, ctypes.byref(attr), 0))


def checked_work(fd):
    # The host file operations reject links; reject pre-existing links here too.
    for name in os.listdir(fd):
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
            sub = os.open(name, DIRECTORY, dir_fd=fd)
            try:
                checked_work(sub)
            finally:
                os.close(sub)
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError('子专家临时目录内存在链接或特殊文件。')


def grant_input(rules, parent, name):
    fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
            grant(rules, fd, READ_FILE)
        elif stat.S_ISDIR(info.st_mode):
            # A directory-wide READ_FILE grant could expose a hard link to a
            # sibling file. Grant reads only to inspected, single-link inodes.
            grant(rules, fd, READ_DIR)
            directory = os.open('.', DIRECTORY, dir_fd=fd)
            try:
                for child in os.listdir(directory):
                    grant_input(rules, directory, child)
            finally:
                os.close(directory)
    finally:
        os.close(fd)


def client_socket_syscalls():
    # Client-only stream/datagram syscalls for reaching the loopback egress proxy
    # inside --network=none containers. Listening syscalls (bind/listen/accept/accept4)
    # remain strictly forbidden, and `socket` itself is domain/type-filtered via ArgCompare.
    return (
        'socketpair', 'connect', 'sendto', 'recvfrom',
        'sendmsg', 'recvmsg', 'setsockopt', 'getsockopt',
        'getsockname', 'getpeername', 'shutdown',
    )


def client_socket_rules():
    return tuple(
        (domain, sock_type)
        for domain in (socket.AF_UNIX, socket.AF_INET, socket.AF_INET6)
        for sock_type in (socket.SOCK_STREAM, socket.SOCK_DGRAM)
    )


def restrict_files(root, skill_roots=()):
    # Syscall numbers are shared by the locked amd64 and arm64 Linux images.
    if os.uname().machine not in ('aarch64', 'x86_64'):
        raise ValueError('不支持当前架构的子专家命令隔离。')
    abi = libc.syscall(444, 0, 0, 1)
    if abi < 1:
        raise ValueError('当前内核不支持子专家命令隔离（需要启用 Landlock）。')
    # ABI 1-2 fall back to seccomp truncation guards; ABI 3 mediates truncate natively;
    # ABI 5 adds device ioctl; ABI 6 isolates signals.
    attr = Ruleset(handled_fs_mask(abi), 0, 3 if abi >= 6 else 0)
    rules = checked(libc.syscall(444, ctypes.byref(attr), ruleset_attr_size(abi), 0))
    work_rights = work_access_mask(abi)
    # Image-owned runtime files only. Never grant /proc, /logs, /skills or / itself.
    for path, rights in [('/usr', READ | EXECUTE), ('/bin', READ | EXECUTE),
                         ('/lib', READ | EXECUTE), ('/lib64', READ | EXECUTE),
                         ('/etc', READ), ('/tmp', work_rights),
                         ('/dev/null', READ_FILE | (1 << 1)), ('/dev/urandom', READ_FILE)]:
        try:
            fd = os.open(path, os.O_PATH)
        except FileNotFoundError:
            continue
        grant(rules, fd, rights)
        os.close(fd)
    for skill_root in skill_roots:
        if not isinstance(skill_root, str) or not skill_root.startswith('/skills/') or '..' in skill_root.split('/'):
            continue
        try:
            fd = os.open(skill_root, DIRECTORY)
        except FileNotFoundError:
            continue
        try:
            grant(rules, fd, READ | EXECUTE)
        finally:
            os.close(fd)
    for path in ('/inputs', '/project', '/workspace'):
        try:
            seat = os.open(path, DIRECTORY)
        except FileNotFoundError:
            if path == '/workspace':
                raise
            continue
        try:
            for name in os.listdir(seat):
                if name.casefold() != '.axon-subagents':
                    grant_input(rules, seat, name)
        finally:
            os.close(seat)
    work = os.open('/workspace', DIRECTORY)
    for component in root.removeprefix('/workspace/').split('/'):
        nxt = os.open(component, DIRECTORY, dir_fd=work)
        os.close(work)
        work = nxt
    checked_work(work)
    os.fchdir(work)
    grant(rules, work, work_rights)
    os.close(work)
    checked(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
    checked(libc.syscall(446, rules, 0))
    os.close(rules)
    return abi


def restrict_syscalls(abi, allow_proxy_client=False):
    # Landlock mediates content I/O and rename. Do not expose unmediated metadata
    # writes, ptrace, cross-process handles, network, IPC, or alternate I/O APIs.
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    ctx = lib.seccomp_init(0x00050000 | errno.ENOSYS)
    if not ctx:
        raise ValueError('无法创建子专家系统调用约束。')
    allowed = """
        read write pread64 pwrite64 readv writev close close_range lseek
        dup dup2 dup3 pipe pipe2 fcntl flock fsync fdatasync ftruncate
        access faccessat faccessat2 stat lstat fstat newfstatat statx statfs fstatfs
        getdents getdents64 getcwd chdir fchdir readlink readlinkat mkdir mkdirat
        unlink unlinkat rmdir rename renameat renameat2 sendfile copy_file_range
        mmap mprotect munmap mremap madvise brk arch_prctl futex futex_waitv
        set_tid_address set_robust_list rseq membarrier fadvise64 getrandom
        rt_sigaction rt_sigprocmask rt_sigreturn rt_sigsuspend rt_sigpending
        sigaltstack restart_syscall
        poll ppoll select pselect6 epoll_create1 epoll_ctl epoll_wait epoll_pwait
        clock_gettime clock_getres gettimeofday time nanosleep clock_nanosleep
        getitimer setitimer alarm times getrusage uname sysinfo sched_getaffinity
        sched_yield getcpu getpid getppid gettid getuid geteuid getgid getegid
        getgroups getpgrp getpgid getsid umask getrlimit getpriority
        fork vfork clone execve wait4 waitid exit exit_group
    """
    if abi >= 3:
        allowed += " open openat truncate"
    if abi >= 6:
        allowed += " kill tkill tgkill"
    if allow_proxy_client:
        allowed += " " + " ".join(client_socket_syscalls())
    try:
        for name in allowed.split():
            nr = lib.seccomp_syscall_resolve_name(name.encode('ascii'))
            if nr >= 0 and lib.seccomp_rule_add(ctx, 0x7fff0000, nr, 0) != 0:
                raise ValueError('无法配置子专家系统调用约束。')
        class ArgCompare(ctypes.Structure):
            _fields_ = [('index', ctypes.c_uint), ('op', ctypes.c_uint), ('datum_a', ctypes.c_uint64), ('datum_b', ctypes.c_uint64)]
        lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(ArgCompare)]
        if abi < 3:
            # On Linux 5.13-6.1 (Landlock ABI 1-2), truncate is omitted above and
            # open/openat reject O_RDONLY|O_TRUNC while preserving normal reads and
            # Landlock-mediated write opens.
            for syscall_name, flag_arg in ((b'open', 1), (b'openat', 2)):
                nr = lib.seccomp_syscall_resolve_name(syscall_name)
                if nr < 0:
                    continue
                for mask, expected in legacy_open_flag_rules():
                    cmp_rule = ArgCompare(flag_arg, SCMP_CMP_MASKED_EQ, mask, expected)
                    if lib.seccomp_rule_add_array(ctx, 0x7fff0000, nr, 1, ctypes.byref(cmp_rule)) != 0:
                        raise ValueError('无法配置子专家截断防护约束。')
        # CPython opens a file script with stdio and marks the resulting FD
        # close-on-exec via FIOCLEX. Limit ioctl to FD/terminal inspection.
        ioctl = lib.seccomp_syscall_resolve_name(b'ioctl')
        ioctl_requests = [termios.FIOCLEX, termios.TCGETS, termios.TIOCGWINSZ]
        if allow_proxy_client and hasattr(termios, 'FIONBIO'):
            ioctl_requests.append(termios.FIONBIO)
        for request in ioctl_requests:
            cmp_rule = ArgCompare(1, SCMP_CMP_EQ, request, 0)
            if lib.seccomp_rule_add_array(ctx, 0x7fff0000, ioctl, 1, ctypes.byref(cmp_rule)) != 0:
                raise ValueError('无法配置子专家文件描述符约束。')
        if allow_proxy_client:
            sock_nr = lib.seccomp_syscall_resolve_name(b'socket')
            if sock_nr >= 0:
                for domain, sock_type in client_socket_rules():
                    pair = (ArgCompare * 2)(
                        ArgCompare(0, SCMP_CMP_EQ, domain, 0),
                        ArgCompare(1, SCMP_CMP_MASKED_EQ, 0xf, sock_type),
                    )
                    if lib.seccomp_rule_add_array(ctx, 0x7fff0000, sock_nr, 2, ctypes.cast(pair, ctypes.POINTER(ArgCompare))) != 0:
                        raise ValueError('无法配置子专家网络套接字约束。')
        if lib.seccomp_load(ctx) != 0:
            raise ValueError('无法加载子专家系统调用约束。')
    finally:
        lib.seccomp_release(ctx)


if __name__ == '__main__':
    try:
        proxy_url = os.environ.get('HTTP_PROXY', '')
        allow_proxy = proxy_url.startswith('http://127.0.0.1:')
        restrict_syscalls(restrict_files(sys.argv[1], sys.argv[3:]), allow_proxy)
        child_env = {
            'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8', 'HOME': '/tmp',
            'PYTHONDONTWRITEBYTECODE': '1', 'OPENBLAS_NUM_THREADS': '1',
        }
        if allow_proxy:
            no_proxy = os.environ.get('NO_PROXY', 'localhost,127.0.0.1,::1')
            child_env.update({
                'HTTP_PROXY': proxy_url, 'HTTPS_PROXY': proxy_url,
                'http_proxy': proxy_url, 'https_proxy': proxy_url,
                'NO_PROXY': no_proxy, 'no_proxy': no_proxy,
            })
        os.execve('/bin/bash', ['bash', '--noprofile', '--norc', '-c', sys.argv[2]], child_env)
    except (OSError, ValueError) as error:
        print(f'子专家命令未执行：{error}', file=sys.stderr)
        sys.exit(1)
