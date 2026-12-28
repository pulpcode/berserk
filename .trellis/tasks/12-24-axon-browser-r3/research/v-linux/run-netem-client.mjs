#!/usr/bin/env node
/**
 * Weak-network Live View WS client running INSIDE a disposable isolated container
 * (--cap-add=NET_ADMIN on test-only Docker bridge network; NEVER touches host net/SSH).
 *
 * Supports formal LAB_AUTH_MODE=login (Cookie + CSRF + x-axon-view) and test mode.
 * Connects over eth0 to SERVER_URL while sending trusted Host/Origin headers matching
 * LAB_PUBLIC_ORIGIN so tc netem on eth0 shapes all real HTTP + WS Live View traffic.
 */
import http from 'node:http';
import WebSocket from 'ws';

const SERVER_URL = process.env.SERVER_URL; // e.g. http://172.29.0.4:18916
const FIXTURE_URL = process.env.FIXTURE_URL; // e.g. http://172.29.0.2:18980/heavy
const TRUSTED_ORIGIN = process.env.TRUSTED_ORIGIN ?? 'http://127.0.0.1:18916';
const VERIFY_USER = process.env.VERIFY_USER ?? '';
const VERIFY_PASSWORD = process.env.VERIFY_PASSWORD ?? '';

if (!SERVER_URL || !FIXTURE_URL) {
  console.error('SERVER_URL and FIXTURE_URL required');
  process.exit(2);
}

const serverParsed = new URL(SERVER_URL);
const trustedHost = new URL(TRUSTED_ORIGIN).host;

let cookieHeader = '';
let csrfToken = '';
let viewId = '';

function updateCookie(setCookieHeader) {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : (setCookieHeader ? [setCookieHeader] : []);
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim();
    if (pair && pair.startsWith('axon.session=')) cookieHeader = pair;
  }
}

function api(method, path, body) {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
  const headers = {
    Host: trustedHost,
    Origin: TRUSTED_ORIGIN,
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {}),
    ...(method !== 'GET' && csrfToken ? { 'x-csrf-token': csrfToken } : {}),
    ...(method !== 'GET' && !path.startsWith('/api/auth/') && viewId ? { 'x-axon-view': viewId } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: serverParsed.hostname,
      port: Number(serverParsed.port || 80),
      method,
      path,
      headers,
    }, res => {
      updateCookie(res.headers['set-cookie']);
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(`${method} ${path} -> ${res.statusCode}: ${text}`));
          return;
        }
        resolve(text ? JSON.parse(text) : {});
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  if (VERIFY_USER && VERIFY_PASSWORD) {
    const pre = await api('GET', '/api/auth/session');
    csrfToken = pre.csrf ?? '';
    viewId = pre.viewId ?? '';
    const logged = await api('POST', '/api/auth/login', { username: VERIFY_USER, password: VERIFY_PASSWORD });
    csrfToken = logged.csrf ?? csrfToken;
    viewId = logged.viewId ?? viewId;
  }

  const wsList = await api('GET', '/api/workspaces');
  const wsArr = Array.isArray(wsList) ? wsList : (wsList.workspaces ?? []);
  let wsId = wsArr[0]?.id;
  if (!wsId) {
    const createdWs = await api('POST', '/api/workspaces', { name: 'netem-verify' });
    wsId = createdWs.id;
  }
  const sess = await api('POST', '/api/sessions', { workspaceId: wsId });
  const sid = sess.id;

  await api('POST', `/api/sessions/${sid}/managed-browser`, {});
  const ticket = await api('POST', `/api/sessions/${sid}/managed-browser/liveview-ticket`, {});
  const wsUrl = `${SERVER_URL.replace(/^http/, 'ws')}${ticket.wsPath}`;

  const frames = [];
  const ws = new WebSocket(wsUrl, {
    headers: {
      Host: trustedHost,
      Origin: TRUSTED_ORIGIN,
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length < 18) return;
    // Match apps/axon/src/session/cdp-liveview-stream.ts encodeLiveViewFrame()
    const frameSeq = buf.readUInt32BE(0);
    const serverTs = buf.readDoubleBE(4);
    const width = buf.readUInt16BE(12);
    const height = buf.readUInt16BE(14);
    const flags = buf.readUInt8(16);
    const quality = buf.readUInt8(17);
    const ts = Date.now();
    frames.push({ ts, serverTs, frameSeq, width, height, flags, quality, bytes: buf.length });
    ws.send(JSON.stringify({ type: 'frameAck', frameSeq }));
  });

  try {
    await api('POST', `/api/sessions/${sid}/managed-browser/control`, { action: 'takeover' });
    await api('POST', `/api/sessions/${sid}/managed-browser/navigate`, { action: 'goto', url: FIXTURE_URL });
    await new Promise(r => setTimeout(r, 700));

    // Continuous scroll phase (~3.5s) under tc netem
    const tMotionStart = Date.now();
    const startIdx = frames.length;
    for (let i = 0; i < 28; i++) {
      ws.send(JSON.stringify({ type: 'wheel', x: 320, y: 320, deltaX: 0, deltaY: 160 }));
      await new Promise(r => setTimeout(r, 120));
    }
    const tMotionEnd = Date.now();

    // Settle phase (1.4s) for post-stop HD recovery (flags=1, q=85)
    await new Promise(r => setTimeout(r, 1400));
    const tEnd = Date.now();

    const motionFrames = frames.slice(startIdx).filter(f => f.ts <= tMotionEnd);
    const settleFrames = frames.slice(startIdx).filter(f => f.ts > tMotionEnd);
    const motionSec = Math.max(0.1, (tMotionEnd - tMotionStart) / 1000);
    const motionBytes = motionFrames.reduce((s, f) => s + f.bytes, 0);
    const hdRecoveryFrame = settleFrames.find(f => (f.flags & 1) !== 0 && f.quality === 85)
      ?? frames.slice(startIdx).findLast(f => (f.flags & 1) !== 0 && f.quality === 85);

    const summary = {
      passed: motionFrames.length >= 3 && Boolean(hdRecoveryFrame),
      motionDurationMs: tMotionEnd - tMotionStart,
      totalDurationMs: tEnd - tMotionStart,
      motionFrameCount: motionFrames.length,
      motionFps: Number((motionFrames.length / motionSec).toFixed(2)),
      motionAvgFrameBytes: motionFrames.length ? Math.round(motionBytes / motionFrames.length) : 0,
      motionBandwidthMbps: Number(((motionBytes * 8) / (motionSec * 1_000_000)).toFixed(3)),
      motionQualities: [...new Set(motionFrames.map(f => f.quality))],
      settleFrameCount: settleFrames.length,
      hdRecoveryObserved: Boolean(hdRecoveryFrame),
      hdRecoveryLatencyAfterStopMs: hdRecoveryFrame ? Math.max(0, hdRecoveryFrame.ts - tMotionEnd) : null,
      hdRecoveryBytes: hdRecoveryFrame ? hdRecoveryFrame.bytes : null,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.passed) process.exitCode = 1;
  } finally {
    ws.close();
    await api('DELETE', `/api/sessions/${sid}/managed-browser`).catch(() => {});
  }
}

main().catch(err => {
  console.error('NETEM_CLIENT_FATAL:', err);
  process.exit(1);
});
