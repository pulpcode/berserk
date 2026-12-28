import net from 'node:net';
import { performance } from 'node:perf_hooks';

/**
 * Byte-level TCP bandwidth & RTT shaper for local isolated simulation.
 * Faithfully reproduces TCP pipe queuing + backpressure when sender exceeds link bitrate.
 */
export async function createTcpShaper({
  targetHost = '127.0.0.1',
  targetPort,
  mbps = 0, // 0 = unthrottled loopback passthrough
  rttMs = 0,
  maxPipeBytes = 384 * 1024,
  chunkBytes = 4096,
}) {
  const rateBytesPerSec = mbps > 0 ? (mbps * 1_000_000) / 8 : Infinity;
  const oneWayDelayMs = rttMs / 2;
  const burstBytes = mbps > 0 ? Math.min(16384, Math.max(4096, Math.round(rateBytesPerSec * 0.02))) : Infinity;

  const stats = {
    mbps,
    rttMs,
    connections: 0,
    bytesDown: 0,
    bytesUp: 0,
    peakQueueDownBytes: 0,
    pauseCountDown: 0,
  };

  const activeSockets = new Set();
  const activeTimers = new Set();

  function pipeShaped(src, dst, isDown) {
    if (!Number.isFinite(rateBytesPerSec) && oneWayDelayMs <= 0) {
      src.on('data', (chunk) => {
        if (isDown) stats.bytesDown += chunk.length;
        else stats.bytesUp += chunk.length;
      });
      src.pipe(dst);
      return;
    }

    const queue = [];
    let queuedBytes = 0;
    let tokens = burstBytes;
    let lastTick = performance.now();
    let srcPaused = false;
    let ended = false;

    const timer = setInterval(() => {
      const now = performance.now();
      const dt = Math.max(0, (now - lastTick) / 1000);
      lastTick = now;
      if (Number.isFinite(rateBytesPerSec)) {
        tokens = Math.min(burstBytes, tokens + dt * rateBytesPerSec);
      } else {
        tokens = Infinity;
      }

      while (queue.length > 0 && queue[0].readyAt <= now) {
        const head = queue[0];
        if (Number.isFinite(tokens) && tokens < 1) break;
        const allow = Number.isFinite(tokens) ? Math.min(head.buf.length, Math.floor(tokens)) : head.buf.length;
        if (allow <= 0) break;

        let slice;
        if (allow >= head.buf.length) {
          slice = head.buf;
          queue.shift();
        } else {
          slice = head.buf.subarray(0, allow);
          head.buf = head.buf.subarray(allow);
        }
        queuedBytes -= slice.length;
        if (Number.isFinite(tokens)) tokens -= slice.length;
        if (isDown) stats.bytesDown += slice.length;
        else stats.bytesUp += slice.length;
        if (!dst.destroyed) {
          dst.write(slice);
        }
      }

      if (srcPaused && queuedBytes < maxPipeBytes / 2 && !src.destroyed) {
        srcPaused = false;
        src.resume();
      }
      if (ended && queue.length === 0) {
        clearInterval(timer);
        activeTimers.delete(timer);
        if (!dst.destroyed) dst.end();
      }
    }, 2);
    activeTimers.add(timer);

    src.on('data', (chunk) => {
      const readyAt = performance.now() + oneWayDelayMs;
      for (let off = 0; off < chunk.length; off += chunkBytes) {
        const piece = chunk.subarray(off, Math.min(chunk.length, off + chunkBytes));
        queue.push({ buf: piece, readyAt });
      }
      queuedBytes += chunk.length;
      if (isDown && queuedBytes > stats.peakQueueDownBytes) {
        stats.peakQueueDownBytes = queuedBytes;
      }
      if (queuedBytes >= maxPipeBytes && !srcPaused) {
        srcPaused = true;
        if (isDown) stats.pauseCountDown += 1;
        src.pause();
      }
    });

    src.on('end', () => {
      ended = true;
    });
    const cleanup = () => {
      clearInterval(timer);
      activeTimers.delete(timer);
      queue.length = 0;
    };
    src.on('close', cleanup);
    dst.on('close', cleanup);
  }

  const server = net.createServer((clientSock) => {
    stats.connections += 1;
    clientSock.setNoDelay(true);
    const serverSock = net.connect({ host: targetHost, port: targetPort });
    serverSock.setNoDelay(true);

    activeSockets.add(clientSock);
    activeSockets.add(serverSock);
    const drop = () => {
      activeSockets.delete(clientSock);
      activeSockets.delete(serverSock);
      if (!clientSock.destroyed) clientSock.destroy();
      if (!serverSock.destroyed) serverSock.destroy();
    };
    clientSock.on('error', drop);
    serverSock.on('error', drop);
    clientSock.on('close', () => { if (!serverSock.destroyed) serverSock.destroy(); activeSockets.delete(clientSock); });
    serverSock.on('close', () => { if (!clientSock.destroyed) clientSock.destroy(); activeSockets.delete(serverSock); });

    pipeShaped(serverSock, clientSock, true);
    pipeShaped(clientSock, serverSock, false);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  return {
    port: address.port,
    stats,
    resetStats() {
      stats.bytesDown = 0;
      stats.bytesUp = 0;
      stats.peakQueueDownBytes = 0;
      stats.pauseCountDown = 0;
    },
    async close() {
      for (const t of activeTimers) clearInterval(t);
      activeTimers.clear();
      for (const s of activeSockets) {
        try { s.destroy(); } catch {}
      }
      activeSockets.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
