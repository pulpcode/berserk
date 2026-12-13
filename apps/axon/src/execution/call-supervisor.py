"""Runs inside the locked image. The Docker stdin connection belongs to one call."""
import ctypes
import errno
import os
import runpy
import select
import socket
import subprocess
import sys
import tempfile
import threading


def _pipe_socket(src: socket.socket, dst: socket.socket, close_write: bool = True) -> None:
    try:
        while True:
            chunk = src.recv(32768)
            if not chunk:
                if close_write:
                    try:
                        dst.shutdown(socket.SHUT_WR)
                    except OSError:
                        pass
                break
            dst.sendall(chunk)
    except OSError:
        pass
    finally:
        if not close_write:
            try:
                dst.close()
            except OSError:
                pass


def _start_call_proxy(exec_token: str) -> tuple[socket.socket, int]:
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", 0))
    listener.listen(64)
    port = listener.getsockname()[1]
    greeting = f"AXON-TOKEN {exec_token}\n".encode("ascii")

    def handle_conn(client: socket.socket) -> None:
        upstream = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            upstream.connect(("127.0.0.1", 3128))
            upstream.sendall(greeting)
        except OSError:
            try:
                client.close()
            except OSError:
                pass
            try:
                upstream.close()
            except OSError:
                pass
            return
        up = threading.Thread(target=_pipe_socket, args=(client, upstream, True), daemon=True)
        down = threading.Thread(target=_pipe_socket, args=(upstream, client, True), daemon=True)
        up.start()
        down.start()
        up.join()
        down.join()
        for sock in (client, upstream):
            try:
                sock.close()
            except OSError:
                pass

    def accept_loop() -> None:
        while True:
            try:
                client, _ = listener.accept()
            except OSError:
                break
            threading.Thread(target=handle_conn, args=(client,), daemon=True).start()

    threading.Thread(target=accept_loop, daemon=True).start()
    return listener, port


def main():
    # Keep grandchildren that outlive the immediate helper attached to this call.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise RuntimeError("cannot supervise call")
    _cmd_py = "/opt/axon/command.py" if os.path.exists("/opt/axon/command.py") else "/opt/berserk/command.py"
    cleanup = runpy.run_path(_cmd_py)["cleanup"]
    proxy_listener = None
    try:
        # The original helper receives just its payload and a normal EOF. Closing
        # the separate control stream cancels this call, including detached children.
        remaining = int(sys.argv[1])
        helper_args = sys.argv[3:]
        proxy_export = b""
        if len(helper_args) >= 3 and helper_args[0] in ("/opt/axon/command.py", "/opt/berserk/command.py"):
            exec_token = helper_args[2]
            helper_args = helper_args[:2]
            proxy_listener, port = _start_call_proxy(exec_token)
            url = f"http://127.0.0.1:{port}"
            no_proxy = "localhost,127.0.0.1,::1"
            proxy_export = (
                f"export HTTP_PROXY='{url}' HTTPS_PROXY='{url}' "
                f"http_proxy='{url}' https_proxy='{url}' "
                f"NO_PROXY='{no_proxy}' no_proxy='{no_proxy}'\n"
            ).encode("ascii")
        with tempfile.TemporaryFile(dir="/tmp") as payload:
            if proxy_export:
                payload.write(proxy_export)
            while remaining:
                data = os.read(0, min(remaining, 65536))
                if not data:
                    return 124
                payload.write(data)
                remaining -= len(data)
            if select.select([0], [], [], 0)[0]:
                return 124
            payload.seek(0)
            proc = subprocess.Popen([sys.executable, "-I", *helper_args], stdin=payload)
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
        if proxy_listener is not None:
            try:
                proxy_listener.close()
            except OSError:
                pass
        cleanup()


if __name__ == "__main__":
    try:
        result = main()
        os.write(2, sys.argv[2].encode('ascii'))
        sys.exit(result)
    except Exception:
        print("单次执行监督或后代清理失败。", file=sys.stderr)
        sys.exit(137)
