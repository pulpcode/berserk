import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8080);

const bw = new BandwidthTracker();
let mode = 'closed'; // 'closed' | 'watching' | 'takeover'
let privacyPaused = false;
let viewport = { width: 1280, height: 800 };
let screencastFormat = process.env.CDP_FORMAT || 'jpeg'; // 'jpeg' | 'png'
let screencastQuality = Number(process.env.CDP_QUALITY || 80);
let screencastActive = false;
let frameSeq = 0;
let activeWs = null;
let browser = null;
let context = null;
let page = null;
let cdp = null;
let isReady = false;

const agent = createAgentController(() => page, () => privacyPaused);

function packFrame(buffer, width, height) {
  frameSeq += 1;
  const header = Buffer.allocUnsafe(16);
  header.writeUInt32BE(frameSeq >>> 0, 0);
  header.writeDoubleBE(Date.now(), 4);
  header.writeUInt16BE(width & 0xffff, 12);
  header.writeUInt16BE(height & 0xffff, 14);
  return Buffer.concat([header, buffer]);
}

function sendFrameToClient(base64Data, width, height) {
  if (!activeWs || activeWs.readyState !== 1 || mode === 'closed') return;
  if (activeWs.bufferedAmount > 512 * 1024) {
    bw.recordDropped();
    return;
  }
  const imgBuf = Buffer.from(base64Data, 'base64');
  const packet = packFrame(imgBuf, width, height);
  activeWs.send(packet, { binary: true });
  bw.recordOut(packet.byteLength);
  bw.recordFrame();
}

async function startScreencast() {
  if (!cdp || mode === 'closed' || !activeWs) return;
  if (screencastActive) {
    try { await cdp.send('Page.stopScreencast'); } catch {}
    screencastActive = false;
  }
  const opts = {
    format: screencastFormat,
    maxWidth: viewport.width,
    maxHeight: viewport.height,
    everyNthFrame: 1,
  };
  if (screencastFormat === 'jpeg') opts.quality = screencastQuality;
  await cdp.send('Page.startScreencast', opts);
  screencastActive = true;

  // Immediately push an initial frame so static pages achieve minimal TTFF
  try {
    const shotOpts = { format: screencastFormat };
    if (screencastFormat === 'jpeg') shotOpts.quality = screencastQuality;
    const shot = await cdp.send('Page.captureScreenshot', shotOpts);
    sendFrameToClient(shot.data, viewport.width, viewport.height);
  } catch {}
}

async function stopScreencast() {
  if (!cdp || !screencastActive) return;
  screencastActive = false;
  try { await cdp.send('Page.stopScreencast'); } catch {}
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
    await stopScreencast();
    if (activeWs) {
      try { activeWs.close(1000, 'preview_closed'); } catch {}
      activeWs = null;
    }
  } else if (activeWs && activeWs.readyState === 1) {
    await startScreencast();
  }
}

async function applyResize(width, height) {
  const t0 = Date.now();
  const w = Math.max(320, Math.min(2560, Math.round(width)));
  const h = Math.max(320, Math.min(1600, Math.round(height)));
  viewport = { width: w, height: h };
  await page.setViewportSize(viewport);
  if (screencastActive) {
    await startScreencast();
  }
  return { ok: true, viewport, elapsedMs: Date.now() - t0 };
}

async function dispatchInput(msg) {
  if (mode !== 'takeover' || !cdp) return;
  if (msg.type === 'mouse') {
    const typeMap = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' };
    const type = typeMap[msg.action];
    if (!type) return;
    await cdp.send('Input.dispatchMouseEvent', {
      type,
      x: Number(msg.x || 0),
      y: Number(msg.y || 0),
      button: msg.button || 'left',
      buttons: Number(msg.buttons || 0),
      clickCount: Number(msg.clickCount || (msg.action === 'move' ? 0 : 1)),
    });
  } else if (msg.type === 'wheel') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: Number(msg.x || 0),
      y: Number(msg.y || 0),
      deltaX: Number(msg.deltaX || 0),
      deltaY: Number(msg.deltaY || 0),
    });
  } else if (msg.type === 'insertText') {
    if (typeof msg.text === 'string' && msg.text.length > 0) {
      await cdp.send('Input.insertText', { text: msg.text });
    }
  } else if (msg.type === 'key') {
    await cdp.send('Input.dispatchKeyEvent', {
      type: msg.action === 'up' ? 'keyUp' : 'rawKeyDown',
      key: msg.key,
      code: msg.code,
      windowsVirtualKeyCode: Number(msg.windowsVirtualKeyCode || 0),
      nativeVirtualKeyCode: Number(msg.windowsVirtualKeyCode || 0),
      modifiers: Number(msg.modifiers || 0),
    });
  } else if (msg.type === 'resize') {
    await applyResize(msg.width, msg.height);
  } else if (msg.type === 'setFormat') {
    if (msg.format === 'jpeg' || msg.format === 'png') screencastFormat = msg.format;
    if (typeof msg.quality === 'number') screencastQuality = msg.quality;
    if (screencastActive) await startScreencast();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, 'http://localhost');
    const p = urlObj.pathname;

    if (p === '/health') {
      return sendJson(res, 200, { ok: true, route: 'cdp', ready: isReady });
    }
    if (p === '/api/state' && req.method === 'GET') {
      const testState = page ? await page.evaluate(() => window.__v1TestState?.() || null) : null;
      return sendJson(res, 200, {
        route: 'cdp',
        mode,
        privacyPaused,
        viewport,
        format: screencastFormat,
        quality: screencastQuality,
        screencastActive,
        wsConnected: Boolean(activeWs && activeWs.readyState === 1),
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
    if (p === '/api/format' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (body.format === 'jpeg' || body.format === 'png') screencastFormat = body.format;
      if (typeof body.quality === 'number') screencastQuality = body.quality;
      if (screencastActive) await startScreencast();
      return sendJson(res, 200, { ok: true, format: screencastFormat, quality: screencastQuality });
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

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const urlObj = new URL(req.url, 'http://localhost');
  if (urlObj.pathname !== '/ws/cdp') {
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

wss.on('connection', async (ws) => {
  if (activeWs && activeWs !== ws) {
    try { activeWs.close(1000, 'replaced'); } catch {}
  }
  activeWs = ws;
  ws.on('message', async (data) => {
    bw.recordIn(Buffer.byteLength(data));
    try {
      const msg = JSON.parse(data.toString('utf8'));
      await dispatchInput(msg);
    } catch {}
  });
  ws.on('close', async () => {
    if (activeWs === ws) {
      activeWs = null;
      await stopScreencast();
    }
  });
  await startScreencast();
});

async function main() {
  await new Promise((resolve) => server.listen(PORT, '0.0.0.0', resolve));
  console.log(`[cdp] HTTP/WS listening on :${PORT}`);

  const useFullChromium = process.env.CDP_HEADLESS_SHELL !== '1';
  browser = await chromium.launch({
    headless: true,
    ...(useFullChromium ? { channel: 'chromium' } : {}),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--lang=zh-CN',
    ],
  });
  context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN' });
  page = await context.newPage();
  cdp = await context.newCDPSession(page);

  cdp.on('Page.screencastFrame', async (params) => {
    // Ack immediately to keep pipeline fluid; backpressure is enforced on ws.bufferedAmount
    cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    const meta = params.metadata || {};
    sendFrameToClient(params.data, Math.round(meta.deviceWidth || viewport.width), Math.round(meta.deviceHeight || viewport.height));
  });

  await page.goto(`http://127.0.0.1:${PORT}/fixtures/index.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof window.__v1TestState === 'function');
  isReady = true;
  console.log('[cdp] Chromium ready on fixture page');
}

async function shutdown() {
  agent.stop();
  try { await stopScreencast(); } catch {}
  try { await browser?.close(); } catch {}
  server.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main().catch((err) => {
  console.error('[cdp] fatal:', err);
  process.exit(1);
});
