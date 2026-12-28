"""Stdio multiplex bridge and anchored download helper inside --network=none browser containers.

Modes:
  --mode proxy
      Listens on 127.0.0.1:${AXON_BROWSER_PROXY_PORT:-18080} and multiplexes raw
      HTTP/CONNECT client connections from Chromium over stdio binary frames to
      the host. The host injects the active execution token before forwarding to
      SandboxEgressProxy so container code cannot forge or retain tokens.

  --mode cdp
      Accepts host-initiated FRAME_OPEN requests over stdio and connects to
      Chromium CDP at 127.0.0.1:${AXON_BROWSER_CDP_PORT:-9222}, multiplexing
      bidirectional bytes over stdio (zero published container TCP ports).

  --mode read-download <filename> <max_bytes>
      Reads a single regular file inside /tmp/downloads using dir_fd + O_NOFOLLOW
      and writes bounded bytes to stdout.

  --mode unlink-download <filename>
      Unlinks a single file inside /tmp/downloads using dir_fd.
"""
import asyncio
import os
import stat
import struct
import sys

FRAME_READY = 0
FRAME_OPEN = 1
FRAME_DATA = 2
FRAME_EOF = 3
FRAME_CLOSE = 4
HEADER = struct.Struct(">BII")
CHUNK_SIZE = 32768
DOWNLOAD_ROOT = os.environ.get("AXON_BROWSER_DOWNLOAD_DIR", "/tmp/downloads")


def validate_download_name(name: str) -> str:
    if not name or "/" in name or "\\" in name or name in (".", "..") or "\x00" in name:
        raise ValueError("Invalid download filename")
    return name


def read_download_cmd(name: str, max_bytes: int) -> int:
    safe_name = validate_download_name(name)
    if max_bytes <= 0:
        raise ValueError("Invalid max_bytes")
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    dir_fd = os.open(DOWNLOAD_ROOT, dir_flags)
    try:
        file_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(safe_name, file_flags, dir_fd=dir_fd)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("Not a regular file")
            if st.st_size > max_bytes:
                raise ValueError("File exceeds max_bytes")
            remaining = max_bytes
            out = sys.stdout.buffer
            while True:
                chunk = os.read(fd, min(CHUNK_SIZE, remaining + 1))
                if not chunk:
                    break
                if len(chunk) > remaining:
                    raise ValueError("File grew past max_bytes")
                remaining -= len(chunk)
                out.write(chunk)
            out.flush()
            return 0
        finally:
            os.close(fd)
    finally:
        os.close(dir_fd)


def unlink_download_cmd(name: str) -> int:
    safe_name = validate_download_name(name)
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    dir_fd = os.open(DOWNLOAD_ROOT, dir_flags)
    try:
        try:
            os.unlink(safe_name, dir_fd=dir_fd)
        except FileNotFoundError:
            pass
        return 0
    finally:
        os.close(dir_fd)


async def run_proxy_bridge(host: str, port: int) -> None:
    mux_fd = os.dup(1)
    os.dup2(2, 1)
    write_lock = asyncio.Lock()
    loop = asyncio.get_running_loop()
    peers: dict[int, asyncio.StreamWriter] = {}
    next_id = 1

    async def send_frame(kind: int, conn_id: int, payload: bytes = b"") -> None:
        packet = HEADER.pack(kind, conn_id, len(payload)) + payload
        async with write_lock:
            view = memoryview(packet)
            offset = 0
            while offset < len(packet):
                written = await loop.run_in_executor(None, os.write, mux_fd, view[offset:])
                if written <= 0:
                    raise ConnectionError("mux pipe closed")
                offset += written

    async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        nonlocal next_id
        conn_id = next_id
        next_id += 1
        peers[conn_id] = writer
        try:
            await send_frame(FRAME_OPEN, conn_id)
            while True:
                chunk = await reader.read(CHUNK_SIZE)
                if not chunk:
                    await send_frame(FRAME_EOF, conn_id)
                    break
                await send_frame(FRAME_DATA, conn_id, chunk)
        except Exception:
            pass
        finally:
            if conn_id in peers:
                peers.pop(conn_id, None)
                try:
                    await send_frame(FRAME_CLOSE, conn_id)
                except Exception:
                    pass
            try:
                writer.close()
            except Exception:
                pass

    server = await asyncio.start_server(handle_client, host, port, backlog=128)

    async def read_exact(size: int) -> bytes:
        chunks = bytearray()
        while len(chunks) < size:
            part = await loop.run_in_executor(None, os.read, 0, size - len(chunks))
            if not part:
                raise EOFError
            chunks.extend(part)
        return bytes(chunks)

    async def pump_stdin() -> None:
        try:
            while True:
                raw_header = await read_exact(HEADER.size)
                kind, conn_id, length = HEADER.unpack(raw_header)
                payload = await read_exact(length) if length else b""
                writer = peers.get(conn_id)
                if writer is None:
                    continue
                if kind == FRAME_DATA:
                    writer.write(payload)
                    await writer.drain()
                elif kind == FRAME_EOF:
                    if writer.can_write_eof():
                        writer.write_eof()
                elif kind == FRAME_CLOSE:
                    peers.pop(conn_id, None)
                    writer.close()
        except Exception:
            pass
        finally:
            server.close()
            for writer in list(peers.values()):
                writer.close()
            peers.clear()

    await send_frame(FRAME_READY, 0)
    await pump_stdin()


async def run_cdp_bridge(target_host: str, target_port: int) -> None:
    mux_fd = os.dup(1)
    os.dup2(2, 1)
    write_lock = asyncio.Lock()
    loop = asyncio.get_running_loop()
    queues: dict[int, asyncio.Queue[tuple[int, bytes]]] = {}
    tasks: set[asyncio.Task[None]] = set()

    async def send_frame(kind: int, conn_id: int, payload: bytes = b"") -> None:
        packet = HEADER.pack(kind, conn_id, len(payload)) + payload
        async with write_lock:
            view = memoryview(packet)
            offset = 0
            while offset < len(packet):
                written = await loop.run_in_executor(None, os.write, mux_fd, view[offset:])
                if written <= 0:
                    raise ConnectionError("mux pipe closed")
                offset += written

    async def pump_connection(conn_id: int, queue: asyncio.Queue[tuple[int, bytes]]) -> None:
        writer: asyncio.StreamWriter | None = None
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(target_host, target_port), timeout=5.0
            )

            async def write_loop() -> None:
                assert writer is not None
                while True:
                    kind, payload = await queue.get()
                    if kind == FRAME_DATA:
                        writer.write(payload)
                        await writer.drain()
                    elif kind == FRAME_EOF:
                        if writer.can_write_eof():
                            writer.write_eof()
                    elif kind == FRAME_CLOSE:
                        writer.close()
                        return

            async def read_loop() -> None:
                while True:
                    chunk = await reader.read(CHUNK_SIZE)
                    if not chunk:
                        await send_frame(FRAME_EOF, conn_id)
                        return
                    await send_frame(FRAME_DATA, conn_id, chunk)

            wt = asyncio.create_task(write_loop())
            rt = asyncio.create_task(read_loop())
            done, pending = await asyncio.wait({wt, rt}, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            for t in done:
                t.exception() if not t.cancelled() else None
        except Exception:
            pass
        finally:
            queues.pop(conn_id, None)
            try:
                await send_frame(FRAME_CLOSE, conn_id)
            except Exception:
                pass
            if writer is not None:
                try:
                    writer.close()
                except Exception:
                    pass

    async def read_exact(size: int) -> bytes:
        chunks = bytearray()
        while len(chunks) < size:
            part = await loop.run_in_executor(None, os.read, 0, size - len(chunks))
            if not part:
                raise EOFError
            chunks.extend(part)
        return bytes(chunks)

    await send_frame(FRAME_READY, 0)
    try:
        while True:
            raw_header = await read_exact(HEADER.size)
            kind, conn_id, length = HEADER.unpack(raw_header)
            payload = await read_exact(length) if length else b""
            if kind == FRAME_OPEN:
                q: asyncio.Queue[tuple[int, bytes]] = asyncio.Queue()
                queues[conn_id] = q
                task = asyncio.create_task(pump_connection(conn_id, q))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
                continue
            q = queues.get(conn_id)
            if q is None:
                continue
            q.put_nowait((kind, payload))
            if kind == FRAME_CLOSE:
                queues.pop(conn_id, None)
    except Exception:
        pass
    finally:
        for task in list(tasks):
            task.cancel()
        queues.clear()


def main() -> int:
    args = sys.argv[1:]
    if len(args) < 2 or args[0] != "--mode":
        sys.stderr.write("Usage: browser-container-bridge.py --mode <proxy|cdp|read-download|unlink-download>\n")
        return 2
    mode = args[1]
    if mode == "proxy":
        port = int(os.environ.get("AXON_BROWSER_PROXY_PORT", "18080"))
        asyncio.run(run_proxy_bridge("127.0.0.1", port))
        return 0
    if mode == "cdp":
        port = int(os.environ.get("AXON_BROWSER_CDP_PORT", "9222"))
        asyncio.run(run_cdp_bridge("127.0.0.1", port))
        return 0
    if mode == "read-download":
        if len(args) != 4:
            sys.stderr.write("Usage: --mode read-download <filename> <max_bytes>\n")
            return 2
        return read_download_cmd(args[2], int(args[3]))
    if mode == "unlink-download":
        if len(args) != 3:
            sys.stderr.write("Usage: --mode unlink-download <filename>\n")
            return 2
        return unlink_download_cmd(args[2])
    sys.stderr.write(f"Unknown mode: {mode}\n")
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
    except Exception as exc:
        sys.stderr.write(f"{exc}\n")
        sys.exit(1)
