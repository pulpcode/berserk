import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ensureAssetsBuilt, liveviewRoot, loadLabPackage, v11Root } from './assets.mjs';
import { findPidByArgToken } from './metrics.mjs';
import { BandwidthTracker, createAgentController, readJsonBody, sendJson } from '../../liveview-lab/common/runtime.mjs';

const { WebSocketServer } = loadLabPackage('ws');
const { chromium } = loadLabPackage('playwright-core');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
};

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;
  const ext = path.extname(filePath);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

export async function startManagedCdpServer(options = {}) {
  const {
    policy = 'baseline', // 'baseline' | 'optimized'
    engine = 'full', // 'full' | 'headless-shell'
    baselineQuality = 80,
    watchQuality = 70,
    watchMaxFps = 2.5,
    takeoverIdleQuality = 85,
    motionQuality = 55,
    motionMaxFps = 10,
    hdRecoveryQuality = 85,
    hdIdleMs = 300,
    viewport: initViewport = { width: 1280, height: 800 },
    remoteDebuggingPort = 0, // set > 0 (or true via --remote-debugging-port=0) if puppeteer-core needs CDP WS
    enableDebuggingPort = false,
    extraStaticHandler = null,
    hooks = {},
  } = options;

  const assetsRoot = await ensureAssetsBuilt();
  const bw = new BandwidthTracker();

  let mode = 'closed';
  let privacyPaused = false;
  let epoch = 1;
  let viewport = { ...initViewport };
  let screencastActive = false;
  let currentScreencastQuality = policy === 'optimized' ? watchQuality : baselineQuality;
  let motionActive = false;
  let activeWs = null;
  let frameSeq = 0;

  // Optimized pipeline state
  let inFlightSeq = null;
  let inFlightSince = 0;
  let lastSentAt = 0;
  let lastSentHash = '';
  let pendingLatest = null; // { buf, width, height, flags, quality }
  let flushTimer = null;
  let hdTimer = null;
  let screencastOp = Promise.resolve();

  const pipeStats = {
    policy,
    engine,
    framesProduced: 0,
    framesSent: 0,
    droppedBackpressure: 0,
    droppedRateLimit: 0,
    droppedDedup: 0,
    hdRecoveryTriggered: 0,
    hdRecoverySent: 0,
    qualitySwitches: 0,
    acksReceived: 0,
    totalBytesSent: 0,
  };

  function resetAllMetrics() {
    bw.reset();
    pipeStats.framesProduced = 0;
    pipeStats.framesSent = 0;
    pipeStats.droppedBackpressure = 0;
    pipeStats.droppedRateLimit = 0;
    pipeStats.droppedDedup = 0;
    pipeStats.hdRecoveryTriggered = 0;
    pipeStats.hdRecoverySent = 0;
    pipeStats.qualitySwitches = 0;
    pipeStats.acksReceived = 0;
    pipeStats.totalBytesSent = 0;
  }

  let browser = null;
  let context = null;
  let page = null;
  let cdp = null;
  let browserPid = null;
  let browserWsEndpoint = null;

  const agent = createAgentController(() => page, () => privacyPaused || mode === 'takeover');

  function desiredConfig() {
    if (policy !== 'optimized') {
      return { quality: baselineQuality, minIntervalMs: 0 };
    }
    if (mode === 'watching') {
      return { quality: watchQuality, minIntervalMs: Math.round(1000 / watchMaxFps) };
    }
    if (motionActive) {
      return { quality: motionQuality, minIntervalMs: Math.round(1000 / motionMaxFps) };
    }
    return { quality: takeoverIdleQuality, minIntervalMs: Math.round(1000 / motionMaxFps) };
  }

  function packFrame(imgBuf, width, height, flags = 0, quality = baselineQuality) {
    frameSeq += 1;
    const header = Buffer.allocUnsafe(18);
    header.writeUInt32BE(frameSeq >>> 0, 0);
    header.writeDoubleBE(Date.now(), 4);
    header.writeUInt16BE(width & 0xffff, 12);
    header.writeUInt16BE(height & 0xffff, 14);
    header.writeUInt8(flags & 0xff, 16);
    header.writeUInt8(quality & 0xff, 17);
    return { seq: frameSeq, packet: Buffer.concat([header, imgBuf]) };
  }

  function clearOptimizedTimers() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (hdTimer) { clearTimeout(hdTimer); hdTimer = null; }
    pendingLatest = null;
    inFlightSeq = null;
  }

  function transmitFrameNow(item) {
    if (!activeWs || activeWs.readyState !== 1 || mode === 'closed') return false;
    const { seq, packet } = packFrame(item.buf, item.width, item.height, item.flags, item.quality);
    activeWs.send(packet, { binary: true });
    bw.recordOut(packet.byteLength);
    bw.recordFrame();
    pipeStats.framesSent += 1;
    pipeStats.totalBytesSent += packet.byteLength;
    if (item.flags & 1) pipeStats.hdRecoverySent += 1;
    lastSentAt = performance.now();
    if (policy === 'optimized') {
      inFlightSeq = seq;
      inFlightSince = lastSentAt;
    }
    return true;
  }

  function scheduleFlush() {
    if (flushTimer || !pendingLatest || !activeWs || activeWs.readyState !== 1 || mode === 'closed') return;
    if (inFlightSeq !== null) {
      // Wait for frameAck (with 4s safety valve against lost ack)
      const waitAck = Math.max(20, 4000 - (performance.now() - inFlightSince));
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (inFlightSeq !== null && performance.now() - inFlightSince >= 4000) {
          inFlightSeq = null;
        }
        tryFlushPending();
      }, waitAck);
      return;
    }
    const { minIntervalMs } = desiredConfig();
    const waitMs = Math.max(0, minIntervalMs - (performance.now() - lastSentAt));
    if (waitMs <= 0) {
      tryFlushPending();
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      tryFlushPending();
    }, Math.max(1, Math.ceil(waitMs)));
  }

  function tryFlushPending() {
    if (!pendingLatest || !activeWs || activeWs.readyState !== 1 || mode === 'closed') return;
    if (inFlightSeq !== null) {
      scheduleFlush();
      return;
    }
    const isHd = Boolean(pendingLatest.flags & 1);
    const { minIntervalMs } = desiredConfig();
    const elapsed = performance.now() - lastSentAt;
    if (!isHd && elapsed < minIntervalMs) {
      scheduleFlush();
      return;
    }
    const next = pendingLatest;
    pendingLatest = null;
    transmitFrameNow(next);
  }

  function enqueueFrame(base64Data, width, height, flags = 0, quality = currentScreencastQuality) {
    if (!activeWs || activeWs.readyState !== 1 || mode === 'closed') return;
    const isHd = Boolean(flags & 1);
    if (!isHd) pipeStats.framesProduced += 1;

    if (policy !== 'optimized') {
      // Exact V1 baseline behavior: push immediately unless ws.bufferedAmount > 512 KiB
      if (activeWs.bufferedAmount > 512 * 1024) {
        bw.recordDropped();
        pipeStats.droppedBackpressure += 1;
        return;
      }
      const imgBuf = Buffer.from(base64Data, 'base64');
      transmitFrameNow({ buf: imgBuf, width, height, flags, quality });
      return;
    }

    const imgBuf = Buffer.from(base64Data, 'base64');
    // Fast dedup in watching mode (skip identical unchanged frames, never dedup HD recovery)
    if (!isHd && mode === 'watching') {
      const hash = crypto.createHash('sha1').update(imgBuf).digest('base64');
      if (hash === lastSentHash && !pendingLatest) {
        pipeStats.droppedDedup += 1;
        return;
      }
      lastSentHash = hash;
    } else if (isHd) {
      lastSentHash = '';
    }

    const { minIntervalMs } = desiredConfig();
    const elapsed = performance.now() - lastSentAt;
    const busy = inFlightSeq !== null;
    const rateLimited = !isHd && elapsed < minIntervalMs;

    if (!busy && !rateLimited && !pendingLatest) {
      transmitFrameNow({ buf: imgBuf, width, height, flags, quality });
      return;
    }

    // Never let a lower-priority idle frame overwrite a pending HD recovery frame while idle
    if (pendingLatest && (pendingLatest.flags & 1) && !isHd && !motionActive) {
      pipeStats.droppedDedup += 1;
      return;
    }
    // Latest-frame overwrite: keep only the newest frame
    if (pendingLatest) {
      if (busy) pipeStats.droppedBackpressure += 1;
      else pipeStats.droppedRateLimit += 1;
      bw.recordDropped();
    }
    pendingLatest = { buf: imgBuf, width, height, flags, quality };
    scheduleFlush();
  }

  function queueScreencastStart(quality, pushInitialShot = false) {
    screencastOp = screencastOp.then(async () => {
      if (!cdp || mode === 'closed' || !activeWs) return;
      if (screencastActive) {
        try { await cdp.send('Page.stopScreencast'); } catch {}
        screencastActive = false;
      }
      currentScreencastQuality = quality;
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality,
        maxWidth: viewport.width,
        maxHeight: viewport.height,
        everyNthFrame: 1,
      });
      screencastActive = true;
      if (pushInitialShot) {
        try {
          const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality });
          enqueueFrame(shot.data, viewport.width, viewport.height, 0, quality);
        } catch {}
      }
    }).catch(() => {});
    return screencastOp;
  }

  function stopScreencast() {
    clearOptimizedTimers();
    screencastOp = screencastOp.then(async () => {
      if (!cdp || !screencastActive) return;
      screencastActive = false;
      try { await cdp.send('Page.stopScreencast'); } catch {}
    }).catch(() => {});
    return screencastOp;
  }

  function triggerMotionInput() {
    if (policy !== 'optimized' || mode !== 'takeover') return;
    if (!motionActive) {
      motionActive = true;
      if (currentScreencastQuality !== motionQuality) {
        pipeStats.qualitySwitches += 1;
        queueScreencastStart(motionQuality, false);
      }
    }
    if (hdTimer) clearTimeout(hdTimer);
    hdTimer = setTimeout(async () => {
      hdTimer = null;
      if (!activeWs || activeWs.readyState !== 1 || mode !== 'takeover') return;
      motionActive = false;
      pipeStats.hdRecoveryTriggered += 1;
      if (currentScreencastQuality !== takeoverIdleQuality) {
        pipeStats.qualitySwitches += 1;
        await queueScreencastStart(takeoverIdleQuality, false);
      }
      if (!activeWs || activeWs.readyState !== 1 || mode !== 'takeover' || motionActive) return;
      try {
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'jpeg',
          quality: hdRecoveryQuality,
        });
        enqueueFrame(shot.data, viewport.width, viewport.height, 1, hdRecoveryQuality);
      } catch {}
    }, hdIdleMs);
  }

  async function applyMode(nextMode) {
    if (!['closed', 'watching', 'takeover'].includes(nextMode)) {
      throw new Error(`Invalid mode: ${nextMode}`);
    }
    const prevMode = mode;
    mode = nextMode;
    motionActive = false;
    if (prevMode !== nextMode) {
      epoch += 1;
    }
    if (mode === 'takeover') {
      agent.stop();
      hooks.onTakeover?.({ epoch, prevMode });
    } else if (prevMode === 'takeover' && mode === 'watching') {
      hooks.onHandback?.({ epoch, prevMode });
    }
    if (mode === 'closed') {
      await stopScreencast();
      if (activeWs) {
        try { activeWs.close(1000, 'preview_closed'); } catch {}
        activeWs = null;
      }
    } else if (activeWs && activeWs.readyState === 1) {
      const cfg = desiredConfig();
      await queueScreencastStart(cfg.quality, true);
    }
  }

  async function applyResize(width, height) {
    const t0 = Date.now();
    const w = Math.max(320, Math.min(2560, Math.round(width)));
    const h = Math.max(320, Math.min(1600, Math.round(height)));
    viewport = { width: w, height: h };
    await page.setViewportSize(viewport);
    if (screencastActive) {
      await queueScreencastStart(desiredConfig().quality, true);
    }
    return { ok: true, viewport, elapsedMs: Date.now() - t0 };
  }

  async function dispatchInput(msg) {
    if (msg.type === 'frameAck') {
      pipeStats.acksReceived += 1;
      if (policy === 'optimized' && inFlightSeq !== null && msg.frameSeq >= inFlightSeq) {
        inFlightSeq = null;
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        tryFlushPending();
      }
      return;
    }
    if (mode !== 'takeover' || !cdp) return;
    if (msg.type === 'mouse') {
      const typeMap = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' };
      const type = typeMap[msg.action];
      if (!type) return;
      if (msg.action === 'move' && Number(msg.buttons || 0) > 0) {
        triggerMotionInput();
      }
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x: Number(msg.x || 0),
        y: Number(msg.y || 0),
        button: msg.button || 'left',
        buttons: Number(msg.buttons || 0),
        clickCount: Number(msg.clickCount || (msg.action === 'move' ? 0 : 1)),
      });
    } else if (msg.type === 'wheel') {
      triggerMotionInput();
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
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, 'http://localhost');
      const p = urlObj.pathname;

      if (extraStaticHandler && (await extraStaticHandler(req, res, urlObj))) return;

      if (p === '/health') {
        return sendJson(res, 200, { ok: true, policy, engine, epoch, browserPid });
      }
      if (p === '/api/state' && req.method === 'GET') {
        const testState = page ? await page.evaluate(() => window.__v1TestState?.() || null) : null;
        return sendJson(res, 200, {
          policy,
          engine,
          mode,
          privacyPaused,
          epoch,
          viewport,
          screencastActive,
          currentScreencastQuality,
          motionActive,
          wsConnected: Boolean(activeWs && activeWs.readyState === 1),
          metrics: bw.snapshot(),
          pipeStats: { ...pipeStats },
          agent: agent.status(),
          testState,
        });
      }
      if (p === '/api/seq' && req.method === 'GET') {
        const seq = page ? await page.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0)) : 0;
        return sendJson(res, 200, { seq });
      }
      if (p === '/api/mode' && req.method === 'POST') {
        const body = await readJsonBody(req);
        await applyMode(body.mode);
        return sendJson(res, 200, { ok: true, mode, privacyPaused, epoch, viewport, agent: agent.status() });
      }
      if (p === '/api/privacy' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const next = Boolean(body.paused);
        if (next !== privacyPaused) {
          privacyPaused = next;
          epoch += 1;
          hooks.onPrivacyChange?.({ paused: privacyPaused, epoch });
        }
        return sendJson(res, 200, { ok: true, privacyPaused, epoch });
      }
      if (p === '/api/agent/start' && req.method === 'POST') {
        if (mode === 'takeover' || privacyPaused) {
          return sendJson(res, 403, { ok: false, blocked: true, reason: privacyPaused ? 'OBSERVATION_PAUSED' : 'TAKEOVER_ACTIVE' });
        }
        const body = await readJsonBody(req);
        return sendJson(res, 200, agent.start(Number(body.intervalMs || 250)));
      }
      if (p === '/api/agent/stop' && req.method === 'POST') {
        return sendJson(res, 200, agent.stop());
      }
      if (p === '/api/agent/tick' && req.method === 'POST') {
        if (mode === 'takeover' || privacyPaused) {
          return sendJson(res, 403, { ok: false, blocked: true, reason: privacyPaused ? 'OBSERVATION_PAUSED' : 'TAKEOVER_ACTIVE' });
        }
        const seq = await page.evaluate(() => {
          document.getElementById('agent-btn')?.click();
          return Number(document.documentElement.dataset.v1Seq || 0);
        });
        return sendJson(res, 200, { ok: true, seq });
      }
      if (p === '/api/agent/observe' && req.method === 'POST') {
        if (privacyPaused) {
          return sendJson(res, 403, { ok: false, blocked: true, reason: 'OBSERVATION_PAUSED' });
        }
        return sendJson(res, 200, await agent.observe());
      }
      if (p === '/api/agent/screenshot' && req.method === 'POST') {
        if (privacyPaused) {
          return sendJson(res, 403, { ok: false, blocked: true, reason: 'OBSERVATION_PAUSED' });
        }
        const buf = await page.screenshot({ type: 'png' });
        return sendJson(res, 200, { ok: true, blocked: false, bytes: buf.byteLength });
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
        resetAllMetrics();
        return sendJson(res, 200, { ok: true });
      }

      // Static routes: v1.1 client + built bundles + liveview-lab fixtures
      if (p === '/' || p === '/client' || p === '/client/' || p === '/client/index.html') {
        if (serveFile(res, path.join(v11Root, 'client', 'index.html'))) return;
      }
      if (p.startsWith('/client/dist/')) {
        const f = path.join(assetsRoot, 'client', 'dist', path.basename(p));
        if (serveFile(res, f)) return;
      }
      if (p === '/fixtures' || p === '/fixtures/' || p === '/fixtures/index.html') {
        if (serveFile(res, path.join(liveviewRoot, 'fixtures', 'index.html'))) return;
      }
      if (p.startsWith('/fixtures/dist/')) {
        const f = path.join(assetsRoot, 'fixtures', 'dist', path.basename(p));
        if (serveFile(res, f)) return;
      }
      if (p.startsWith('/fixtures/vendor/')) {
        const f = path.join(assetsRoot, 'fixtures', 'vendor', path.basename(p));
        if (serveFile(res, f)) return;
      }

      sendJson(res, 404, { error: 'not_found', path: p });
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
    clearOptimizedTimers();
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
        hooks.onDisconnect?.({ epoch, mode, privacyPaused });
      }
    });
    await queueScreencastStart(desiredConfig().quality, true);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const instanceTag = `axon-v11-${crypto.randomUUID().slice(0, 8)}`;
  const launchArgs = [
    `--axon-v11-tag=${instanceTag}`,
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--lang=zh-CN',
  ];
  if (enableDebuggingPort || remoteDebuggingPort > 0) {
    launchArgs.push(`--remote-debugging-port=${remoteDebuggingPort}`);
  }

  browser = await chromium.launch({
    headless: true,
    ...(engine === 'full' ? { channel: 'chromium' } : {}),
    args: launchArgs,
  });
  browserPid = await findPidByArgToken(`--axon-v11-tag=${instanceTag}`);

  if (enableDebuggingPort || remoteDebuggingPort > 0) {
    // Wait briefly for DevToolsActivePort or query version endpoint if fixed port
    if (remoteDebuggingPort > 0) {
      const verRes = await fetch(`http://127.0.0.1:${remoteDebuggingPort}/json/version`);
      const ver = await verRes.json();
      browserWsEndpoint = ver.webSocketDebuggerUrl;
    }
  }

  context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN' });
  page = await context.newPage();
  cdp = await context.newCDPSession(page);

  cdp.on('Page.screencastFrame', (params) => {
    cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    const meta = params.metadata || {};
    enqueueFrame(
      params.data,
      Math.round(meta.deviceWidth || viewport.width),
      Math.round(meta.deviceHeight || viewport.height),
      0,
      currentScreencastQuality,
    );
  });

  await page.goto(`http://127.0.0.1:${port}/fixtures/index.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => typeof window.__v1TestState === 'function');

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    browser,
    context,
    page,
    cdp,
    browserPid,
    browserWsEndpoint,
    getState: () => ({ mode, privacyPaused, epoch, viewport, pipeStats: { ...pipeStats }, metrics: bw.snapshot() }),
    applyMode,
    setPrivacy: (paused) => {
      if (Boolean(paused) !== privacyPaused) {
        privacyPaused = Boolean(paused);
        epoch += 1;
        hooks.onPrivacyChange?.({ paused: privacyPaused, epoch });
      }
    },
    resetAllMetrics,
    async close() {
      agent.stop();
      clearOptimizedTimers();
      try { await Promise.race([stopScreencast(), new Promise((r) => setTimeout(r, 1500))]); } catch {}
      try { activeWs?.terminate(); } catch {}
      try { wss.close(); } catch {}
      try { await Promise.race([browser?.close(), new Promise((r) => setTimeout(r, 3000))]); } catch {}
      try { server.closeAllConnections?.(); } catch {}
      await Promise.race([
        new Promise((resolve) => server.close(() => resolve())),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    },
  };
}
