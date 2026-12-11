"""Runs inside the locked image. The Docker stdin connection belongs to one call."""
import ctypes
import errno
import os
import runpy
import select
import subprocess
import sys
import tempfile


def main():
    # Keep grandchildren that outlive the immediate helper attached to this call.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise RuntimeError("cannot supervise call")
    cleanup = runpy.run_path("/opt/berserk/command.py")["cleanup"]
    try:
        # The original helper receives just its payload and a normal EOF. Closing
        # the separate control stream cancels this call, including detached children.
        remaining = int(sys.argv[1])
        with tempfile.TemporaryFile(dir="/tmp") as payload:
            while remaining:
                data = os.read(0, min(remaining, 65536))
                if not data:
                    return 124
                payload.write(data)
                remaining -= len(data)
            if select.select([0], [], [], 0)[0]:
                return 124
            payload.seek(0)
            proc = subprocess.Popen([sys.executable, "-I", *sys.argv[3:]], stdin=payload)
        # Older kernels or a Docker profile can disallow pidfds.
        try:
            pidfd = os.pidfd_open(proc.pid)
        except OSError:
            pidfd = None
        try:
            while proc.poll() is None:
                ready = select.select([0, pidfd] if pidfd is not None else [0],
                                      [], [], None if pidfd is not None else 0.05)[0]
                if 0 in ready:
                    return 124
            return proc.returncode if proc.returncode >= 0 else 128 - proc.returncode
        finally:
            if pidfd is not None:
                os.close(pidfd)
    except OSError as error:
        if error.errno not in (errno.ENOSPC, errno.EFBIG, errno.EDQUOT):
            raise
        print("临时空间不足，本次调用已停止。", file=sys.stderr)
        return 1
    finally:
        cleanup()


if __name__ == "__main__":
    try:
        result = main()
        os.write(2, sys.argv[2].encode('ascii'))
        sys.exit(result)
    except Exception:
        print("单次执行监督或后代清理失败。", file=sys.stderr)
        sys.exit(137)
