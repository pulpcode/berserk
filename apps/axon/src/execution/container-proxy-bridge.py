"""Loopback HTTP/CONNECT multiplex bridge inside --network=none sandbox containers.

Listens on 127.0.0.1:3128 inside the isolated container loopback namespace and
multiplexes binary frames over stdio to the host SandboxEgressProxy Unix socket.
"""
import asyncio
import os
import struct
import sys

FRAME_READY = 0
FRAME_OPEN = 1
FRAME_DATA = 2
FRAME_EOF = 3
FRAME_CLOSE = 4
HEADER = struct.Struct(">BII")
CHUNK_SIZE = 32768


async def main() -> None:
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
        try:
            greeting = await asyncio.wait_for(reader.readline(), timeout=5.0)
            if not greeting.startswith(b"AXON-TOKEN ") or len(greeting) > 256:
                writer.close()
                return
            token = greeting[len(b"AXON-TOKEN "):].strip()
            if not token or any(ch < 33 or ch > 126 for ch in token):
                writer.close()
                return
            peers[conn_id] = writer
            await send_frame(FRAME_OPEN, conn_id, token)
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

    bridge_port = int(os.environ.get("AXON_BRIDGE_PORT", "3128"))
    server = await asyncio.start_server(handle_client, "127.0.0.1", bridge_port, backlog=64)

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


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
