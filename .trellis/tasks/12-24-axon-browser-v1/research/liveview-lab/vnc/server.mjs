import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';
import { chromium } from 'playwright-core';
import {
  BandwidthTracker,
  createAgentController,
  getProcStats,
  readJsonBody,
  sendJson,
  serveStatic,
} from '../common/runtime.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 8080);
const VNC_BACKEND = process.env.VNC_BACKEND || 'x11vnc'; // 'x11vnc' | 'tigervnc'
const DISPLAY = ':99';
const VNC_PORT = 5900;
const CDP_PORT = 9222;

const bw = new BandwidthTracker();
let mode = 'closed';
let privacyPaused = false;
let viewport = { width: 1280, height: 800 };
let activeBridge = null; // { ws, tcp }
let browser = null;
let page = null;
let isReady = false;
const children = [];

const agent = createAgentController(() => page, () => privacyPaused);

function spawnBg(cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, {
    env: { ...process.env, DISPLAY, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', (d) => {
    const s = d.toString('utf8').trim();
    if (s) console.error(`[${cmd}] ${s.slice(0, 240)}`);
  });
  children.push(child);
  return child;
}

async function waitForTcp(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => { sock.destroy(); resolve(false); });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`TCP port ${port} not ready after ${timeoutMs}ms`);
}

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`HTTP ${url} not ready after ${timeoutMs}ms`);
}

function closeActiveVncBridge() {
  if (!activeBridge) return;
  const { ws, tcp } = activeBridge;
  activeBridge = null;
  try { tcp.destroy(); } catch {}
  try { ws.close(1000, 'preview_closed'); } catch {}
}

async function applyMode(nextMode) {
  if (!['closed', 'watching', 'takeover'].includes(nextMode)) {
    throw new Error(`Invalid mode: ${nextMode}`);
  }
  mode = nextMode;
  if (mode === 'takeover') {
    agent.stop();
  }
  if (mode === 'closed') {
    closeActiveVncBridge();
  }
}

async function applyResize(width, height) {
  const t0 = Date.now();
  const w = Math.max(320, Math.min(2560, Math.round(width)));
  const h = Math.max(320, Math.min(1600, Math.round(height)));
  let xrandrOk = false;
  let xrandrDetail = '';

  // Attempt dynamic X11 RANDR resize
  try {
    const modeName = `v1_${w}x${h}`;
    // Try existing mode or create CVT/explicit modeline
    try {
      await execFileAsync('xrandr', ['--display', DISPLAY, '-s', `${w}x${h}`]);
      xrandrOk = true;
      xrandrDetail = 'xrandr -s';
    } catch {
      // Standard reduced-blanking 60Hz modeline fallback when cvt binary is absent
      const hTotal = w + 160;
      const vTotal = h + 30;
      const pclk = ((hTotal * vTotal * 60) / 1e6).toFixed(2);
      const params = [
        pclk,
        String(w), String(w + 48), String(w + 80), String(hTotal),
        String(h), String(h + 3), String(h + 13), String(vTotal),
        '+hsync', '-vsync',
      ];
      const { stdout: qOut } = await execFileAsync('xrandr', ['--display', DISPLAY, '-q']);
      const outMatch = qOut.match(/^(\S+)\s+connected/m);
      const outputName = outMatch ? outMatch[1] : 'screen';
      try { await execFileAsync('xrandr', ['--display', DISPLAY, '--newmode', modeName, ...params]); } catch {}
      try { await execFileAsync('xrandr', ['--display', DISPLAY, '--addmode', outputName, modeName]); } catch {}
      await execFileAsync('xrandr', ['--display', DISPLAY, '--output', outputName, '--mode', modeName]);
      xrandrOk = true;
      xrandrDetail = `xrandr --newmode ${outputName} ${modeName}`;
    }
  } catch (err) {
    xrandrOk = false;
    xrandrDetail = String(err?.stderr || err?.message || err).slice(0, 200);
  }

  // Also keep Chromium fullscreen aligned to the resized X11 desktop without popping browser chrome
  if (xrandrOk) {
    viewport = { width: w, height: h };
    try {
      const cdp = await page.context().newCDPSession(page);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: 0, top: 0, width: w, height: h, windowState: 'fullscreen' },
      });
      await cdp.detach();
    } catch {}
    // Wait briefly for window manager to apply fullscreen geometry, then verify actual innerWidth/innerHeight
    await new Promise((r) => setTimeout(r, 200));
    try {
      const inner = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      if (inner.width > 0 && inner.height > 0) {
        viewport = inner;
      }
    } catch {}
  }

  return {
    ok: xrandrOk,
    backend: VNC_BACKEND,
    requested: { width: w, height: h },
    viewport,
    detail: xrandrDetail,
    elapsedMs: Date.now() - t0,
  };
}

// Parse RFB client->server messages to enforce server-side viewOnly in watching mode.
// After handshake (RFB version + security + ClientInit), client messages start with 1-byte type:
// 0=SetPixelFormat(20B), 2=SetEncodings(4+4*n), 3=FramebufferUpdateRequest(10B),
// 4=KeyEvent(8B), 5=PointerEvent(6B), 6=ClientCutText(8+len), 251=SetDesktopSize(8+16*n).
function filterClientRfbChunk(buf, bridgeState) {
  if (mode === 'takeover' || !bridgeState.rfbReady) {
    return buf;
  }
  // In watching mode, block interactive input types (4=KeyEvent, 5=PointerEvent, 6=ClientCutText)
  if (buf.length > 0 && (buf[0] === 4 || buf[0] === 5 || buf[0] === 6)) {
    bridgeState.blockedInputs += 1;
    return null;
  }
  return buf;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, 'http://localhost');
    const p = urlObj.pathname;

    if (p === '/health') {
      return sendJson(res, 200, { ok: true, route: 'vnc', backend: VNC_BACKEND, ready: isReady });
    }
    if (p === '/api/state' && req.method === 'GET') {
      const testState = page ? await page.evaluate(() => window.__v1TestState?.() || null) : null;
      return sendJson(res, 200, {
        route: 'vnc',
        backend: VNC_BACKEND,
        mode,
        privacyPaused,
        viewport,
        wsConnected: Boolean(activeBridge && activeBridge.ws.readyState === 1),
        blockedInputs: activeBridge?.state?.blockedInputs || 0,
        metrics: bw.snapshot(),
        agent: agent.status(),
        testState,
      });
    }
    if (p === '/api/mode' && req.method === 'POST') {
      const body = await readJsonBody(req);
      await applyMode(body.mode);
      return sendJson(res, 200, { ok: true, mode, privacyPaused, viewport, agent: agent.status() });
    }
    if (p === '/api/privacy' && req.method === 'POST') {
      const body = await readJsonBody(req);
      privacyPaused = Boolean(body.paused);
      return sendJson(res, 200, { ok: true, privacyPaused });
    }
    if (p === '/api/agent/start' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, agent.start(Number(body.intervalMs || 300)));
    }
    if (p === '/api/agent/stop' && req.method === 'POST') {
      return sendJson(res, 200, agent.stop());
    }
    if (p === '/api/agent/observe' && req.method === 'POST') {
      return sendJson(res, 200, await agent.observe());
    }
    if (p === '/api/tab' && req.method === 'POST') {
      const body = await readJsonBody(req);
      await page.evaluate((tab) => window.__v1SwitchTab?.(tab), body.tab);
      return sendJson(res, 200, { ok: true, tab: body.tab });
    }
    if (p === '/api/resize' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, await applyResize(body.width, body.height));
    }
    if (p === '/api/ground-truth-png' && req.method === 'GET') {
      const buf = await page.screenshot({ type: 'png' });
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(buf);
    }
    if (p === '/api/metrics/reset' && req.method === 'POST') {
      bw.reset();
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/proc' && req.method === 'GET') {
      return sendJson(res, 200, await getProcStats());
    }
    if (serveStatic(req, res, rootDir)) return;
    sendJson(res, 404, { error: 'not_found' });
  } catch (err) {
    sendJson(res, 500, { error: String(err) });
  }
});

const wss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : false),
});

server.on('upgrade', (req, socket, head) => {
  const urlObj = new URL(req.url, 'http://localhost');
  if (urlObj.pathname !== '/ws/vnc') {
    socket.destroy();
    return;
  }
  if (mode === 'closed') {
    socket.write('HTTP/1.1 409 Preview Closed\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  closeActiveVncBridge();
  const tcp = net.connect(VNC_PORT, '127.0.0.1');
  const bridgeState = { rfbReady: false, clientChunks: 0, blockedInputs: 0 };
  activeBridge = { ws, tcp, state: bridgeState };

  tcp.on('data', (chunk) => {
    if (ws.readyState !== 1 || mode === 'closed') return;
    ws.send(chunk, { binary: true });
    bw.recordOut(chunk.byteLength);
    // Count Server->Client RFB framebuffer update packets (type 0) as approximate frame events
    if (bridgeState.rfbReady && chunk.length > 0 && chunk[0] === 0) {
      bw.recordFrame();
    }
  });

  tcp.on('close', () => {
    if (ws.readyState === 1) ws.close();
  });
  tcp.on('error', () => {
    if (ws.readyState === 1) ws.close();
  });

  ws.on('message', (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    bw.recordIn(buf.byteLength);
    bridgeState.clientChunks += 1;
    // RFB handshake has 3 client steps: protocol version, security type, ClientInit; after step 3 RFB loop begins
    if (bridgeState.clientChunks > 3) bridgeState.rfbReady = true;
    const filtered = filterClientRfbChunk(buf, bridgeState);
    if (filtered && !tcp.destroyed) {
      tcp.write(filtered);
    }
  });

  ws.on('close', () => {
    if (activeBridge && activeBridge.ws === ws) {
      activeBridge = null;
    }
    if (!tcp.destroyed) tcp.destroy();
  });
});

async function main() {
  await new Promise((resolve) => server.listen(PORT, '0.0.0.0', resolve));
  console.log(`[vnc:${VNC_BACKEND}] HTTP/WS listening on :${PORT}`);

  if (VNC_BACKEND === 'tigervnc') {
    spawnBg('Xtigervnc', [
      DISPLAY,
      '-geometry', `${viewport.width}x${viewport.height}`,
      '-depth', '24',
      '-SecurityTypes', 'None',
      '-localhost', 'yes',
      '-rfbport', String(VNC_PORT),
      '-AlwaysShared=1',
      '-AcceptSetDesktopSize=1',
    ]);
    await waitForTcp(VNC_PORT, 15000);
  } else {
    spawnBg('Xvfb', [
      DISPLAY,
      '-screen', '0', `${viewport.width}x${viewport.height}x24`,
      '-ac',
      '+extension', 'RANDR',
      '+extension', 'GLX',
      '+render',
      '-noreset',
    ]);
    await new Promise((r) => setTimeout(r, 800));
    spawnBg('x11vnc', [
      '-display', DISPLAY,
      '-rfbport', String(VNC_PORT),
      '-shared',
      '-forever',
      '-nopw',
      '-localhost',
      '-xrandr', 'resize',
      '-quiet',
    ]);
    await waitForTcp(VNC_PORT, 15000);
  }

  // Minimal window manager + clipboard sync so RFB clipboardPasteFrom works with Chromium Ctrl+V
  spawnBg('openbox', []);
  spawnBg('autocutsel', ['-fork', '-selection', 'CLIPBOARD']);
  spawnBg('autocutsel', ['-fork', '-selection', 'PRIMARY']);
  if (VNC_BACKEND === 'tigervnc') {
    spawnBg('vncconfig', ['-display', DISPLAY, '-nowin']);
  }
  await new Promise((r) => setTimeout(r, 500));

  // Launch Playwright Chromium in headful kiosk mode with remote debugging port so Playwright can attach
  const execPath = chromium.executablePath();
  spawnBg(execPath, [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--user-data-dir=/tmp/chrome-profile',
    '--kiosk',
    '--window-position=0,0',
    `--window-size=${viewport.width},${viewport.height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-infobars',
    '--disable-session-crashed-bubble',
    `--remote-debugging-port=${CDP_PORT}`,
    '--remote-debugging-address=127.0.0.1',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--lang=zh-CN',
    `http://127.0.0.1:${PORT}/fixtures/index.html`,
  ]);

  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`, 25000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  const contexts = browser.contexts();
  const pages = contexts[0]?.pages() || [];
  page = pages[0];
  if (!page) {
    throw new Error('Failed to locate headful Chromium page via CDP');
  }
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => typeof window.__v1TestState === 'function');
  isReady = true;
  console.log(`[vnc:${VNC_BACKEND}] Chromium + VNC ready on fixture page`);
}

function shutdown() {
  agent.stop();
  closeActiveVncBridge();
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch {}
  }
  server.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main().catch((err) => {
  console.error(`[vnc:${VNC_BACKEND}] fatal:`, err);
  shutdown();
});
