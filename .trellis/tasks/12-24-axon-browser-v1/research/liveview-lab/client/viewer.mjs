import rfbMod from '@novnc/novnc/lib/rfb.js';
import jsQR from 'jsqr';

const RFB = typeof rfbMod === 'function' ? rfbMod : rfbMod.default;

const params = new URLSearchParams(location.search);
const route = params.get('route') || 'cdp'; // 'cdp' | 'vnc'
const vncScaleMode = params.get('vncScale') || 'resize'; // 'resize' | 'scale'
document.getElementById('route-label').textContent = `Live View (${route.toUpperCase()})`;

const stageBox = document.getElementById('stage-box');
const cdpCanvas = document.getElementById('cdp-canvas');
const cdpCtx = cdpCanvas.getContext('2d', { willReadFrequently: true });
const vncScreen = document.getElementById('vnc-screen');
const closedOverlay = document.getElementById('closed-overlay');
const statusLine = document.getElementById('status-line');
const imeProxy = document.getElementById('ime-proxy');

const state = {
  route,
  mode: 'closed',
  privacyPaused: false,
  connected: false,
  remoteWidth: 1280,
  remoteHeight: 800,
  frameCount: 0,
  lastSeq: null,
  lastFrameAt: 0,
  fps: 0,
  ws: null,
  rfb: null,
  reconnectCount: 0,
  clientBytesIn: 0,
  clientBytesOut: 0,
};

if (route === 'vnc') {
  cdpCanvas.style.display = 'none';
  vncScreen.style.display = 'block';
}

// --- Beacon reader: works identically on CDP canvas and noVNC canvas ---
function getActiveCanvas() {
  if (route === 'cdp') return cdpCanvas;
  return vncScreen.querySelector('canvas');
}

function readBeaconFromCanvas() {
  const canvas = getActiveCanvas();
  if (!canvas || canvas.width < 100 || canvas.height < 20) return null;
  let ctx;
  try {
    // For noVNC, canvas is 2D context; copy top-left strip to an offscreen canvas to avoid touching internal context flags
    if (!readBeaconFromCanvas._off) {
      const off = document.createElement('canvas');
      off.width = 100;
      off.height = 20;
      readBeaconFromCanvas._off = off;
      readBeaconFromCanvas._ctx = off.getContext('2d', { willReadFrequently: true });
    }
    const offCtx = readBeaconFromCanvas._ctx;
    // The fixture renders a 100x20 beacon in top-left of remote viewport (state.remoteWidth x state.remoteHeight).
    // On canvas coordinates, scale from remote viewport to actual canvas buffer dimensions:
    const sx = 0;
    const sy = 0;
    const sw = Math.max(10, Math.round((100 / state.remoteWidth) * canvas.width));
    const sh = Math.max(4, Math.round((20 / state.remoteHeight) * canvas.height));
    offCtx.clearRect(0, 0, 100, 20);
    offCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 100, 20);
    ctx = offCtx;
  } catch {
    return null;
  }
  const img = ctx.getImageData(0, 0, 100, 20).data;
  const bits = [];
  for (let i = 0; i < 10; i++) {
    let sum = 0;
    let count = 0;
    const xStart = i * 10 + 3;
    const xEnd = i * 10 + 7;
    for (let y = 5; y < 15; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * 100 + x) * 4;
        const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
        sum += lum;
        count += 1;
      }
    }
    const avg = sum / count;
    // Guard against gray/blank uninitialized canvas
    if (avg > 95 && avg < 160) return null;
    bits.push(avg >= 128 ? 1 : 0);
  }
  // Anchor check: bit 0 must be 1 (white), bit 1 must be 0 (black)
  if (bits[0] !== 1 || bits[1] !== 0) return null;
  let seq = 0;
  for (let b = 0; b < 8; b++) {
    seq = (seq << 1) | bits[2 + b];
  }
  return seq;
}

// --- Pending visual wait resolvers (for TTFF and G2G latency) ---
const waiters = [];
function notifyVisualWaiters(seq) {
  const now = performance.now();
  for (let i = waiters.length - 1; i >= 0; i--) {
    const w = waiters[i];
    if (w.predicate(seq)) {
      waiters.splice(i, 1);
      w.resolve({ seq, ts: now });
    }
  }
}

let fpsFrames = 0;
let fpsLast = performance.now();
function rafLoop() {
  if (state.mode !== 'closed') {
    const seq = readBeaconFromCanvas();
    if (seq !== null) {
      if (seq !== state.lastSeq) {
        state.lastSeq = seq;
      }
      notifyVisualWaiters(seq);
    }
  }
  const now = performance.now();
  if (now - fpsLast >= 1000) {
    state.fps = fpsFrames;
    fpsFrames = 0;
    fpsLast = now;
    updateStatusLine();
  }
  requestAnimationFrame(rafLoop);
}
requestAnimationFrame(rafLoop);

function waitForVisual(predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const immediate = readBeaconFromCanvas();
    if (immediate !== null && predicate(immediate)) {
      resolve({ seq: immediate, ts: performance.now() });
      return;
    }
    const entry = {
      predicate,
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
    };
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      reject(new Error(`waitForVisual timeout after ${timeoutMs}ms (lastSeq=${state.lastSeq})`));
    }, timeoutMs);
    waiters.push(entry);
  });
}

function updateStatusLine() {
  statusLine.textContent = `mode=${state.mode} | conn=${state.connected ? 'open' : 'idle'} | seq=${state.lastSeq ?? '-'} | fps=${state.fps} | frames=${state.frameCount}`;
  document.getElementById('btn-closed').classList.toggle('active', state.mode === 'closed');
  document.getElementById('btn-watching').classList.toggle('active', state.mode === 'watching');
  document.getElementById('btn-takeover').classList.toggle('active', state.mode === 'takeover');
  document.getElementById('btn-privacy').textContent = `隐私暂停: ${state.privacyPaused ? '开' : '关'}`;
  document.getElementById('btn-privacy').classList.toggle('active', state.privacyPaused);
  closedOverlay.classList.toggle('show', state.mode === 'closed');
}

// --- CDP Route ---
let cdpDecoding = false;
let cdpPendingFrame = null;

function connectCdp() {
  disconnectCdp();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws/cdp`);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.connected = true;
    updateStatusLine();
  });

  ws.addEventListener('close', () => {
    state.connected = false;
    updateStatusLine();
  });

  ws.addEventListener('message', async (ev) => {
    if (!(ev.data instanceof ArrayBuffer)) return;
    state.clientBytesIn += ev.data.byteLength;
    const view = new DataView(ev.data);
    const width = view.getUint16(12, false);
    const height = view.getUint16(14, false);
    const payload = ev.data.slice(16);
    cdpPendingFrame = { width, height, payload };
    if (!cdpDecoding) {
      drainCdpFrame();
    }
  });
}

async function drainCdpFrame() {
  cdpDecoding = true;
  try {
    while (cdpPendingFrame) {
      const f = cdpPendingFrame;
      cdpPendingFrame = null;
      const blob = new Blob([f.payload]);
      const bitmap = await createImageBitmap(blob);
      if (cdpCanvas.width !== bitmap.width || cdpCanvas.height !== bitmap.height) {
        cdpCanvas.width = bitmap.width;
        cdpCanvas.height = bitmap.height;
      }
      state.remoteWidth = f.width || bitmap.width;
      state.remoteHeight = f.height || bitmap.height;
      cdpCtx.drawImage(bitmap, 0, 0);
      bitmap.close();
      state.frameCount += 1;
      fpsFrames += 1;
      state.lastFrameAt = performance.now();
      const seq = readBeaconFromCanvas();
      if (seq !== null) {
        state.lastSeq = seq;
        notifyVisualWaiters(seq);
      }
    }
  } finally {
    cdpDecoding = false;
  }
}

function disconnectCdp() {
  if (state.ws) {
    try { state.ws.close(); } catch {}
    state.ws = null;
  }
  state.connected = false;
  cdpCtx.clearRect(0, 0, cdpCanvas.width, cdpCanvas.height);
  state.lastSeq = null;
}

function sendCdp(obj) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  const text = JSON.stringify(obj);
  state.clientBytesOut += text.length;
  state.ws.send(text);
}

function canvasToRemoteCoords(ev) {
  const rect = cdpCanvas.getBoundingClientRect();
  const x = ((ev.clientX - rect.left) / rect.width) * state.remoteWidth;
  const y = ((ev.clientY - rect.top) / rect.height) * state.remoteHeight;
  return { x: Math.round(x), y: Math.round(y) };
}

function mapButton(b) {
  if (b === 1) return 'middle';
  if (b === 2) return 'right';
  return 'left';
}

cdpCanvas.addEventListener('mousedown', (ev) => {
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  ev.preventDefault();
  cdpCanvas.focus();
  imeProxy.focus({ preventScroll: true });
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'down', x, y, button: mapButton(ev.button), buttons: ev.buttons, clickCount: ev.detail || 1 });
});

cdpCanvas.addEventListener('mouseup', (ev) => {
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  ev.preventDefault();
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'up', x, y, button: mapButton(ev.button), buttons: ev.buttons, clickCount: ev.detail || 1 });
});

cdpCanvas.addEventListener('mousemove', (ev) => {
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'move', x, y, button: 'none', buttons: ev.buttons });
});

cdpCanvas.addEventListener('wheel', (ev) => {
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  ev.preventDefault();
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'wheel', x, y, deltaX: ev.deltaX, deltaY: ev.deltaY });
}, { passive: false });

// IME & keyboard handling for CDP route
let composing = false;
imeProxy.addEventListener('compositionstart', () => {
  composing = true;
});
imeProxy.addEventListener('compositionend', (ev) => {
  composing = false;
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  const text = ev.data || imeProxy.value;
  imeProxy.value = '';
  if (text) sendCdp({ type: 'insertText', text });
});
imeProxy.addEventListener('input', (ev) => {
  if (composing || state.route !== 'cdp' || state.mode !== 'takeover') return;
  const text = imeProxy.value;
  imeProxy.value = '';
  if (text) sendCdp({ type: 'insertText', text });
});
imeProxy.addEventListener('paste', (ev) => {
  if (state.route !== 'cdp' || state.mode !== 'takeover') return;
  const text = ev.clipboardData?.getData('text/plain');
  if (text) {
    ev.preventDefault();
    imeProxy.value = '';
    sendCdp({ type: 'insertText', text });
  }
});

function handleSpecialKey(ev, action) {
  if (composing || state.route !== 'cdp' || state.mode !== 'takeover') return;
  const special = ['Backspace', 'Enter', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Delete', 'Home', 'End'];
  if (special.includes(ev.key) || ev.ctrlKey || ev.metaKey) {
    ev.preventDefault();
    const modifiers = (ev.altKey ? 1 : 0) | (ev.ctrlKey ? 2 : 0) | (ev.metaKey ? 4 : 0) | (ev.shiftKey ? 8 : 0);
    sendCdp({
      type: 'key',
      action,
      key: ev.key,
      code: ev.code,
      windowsVirtualKeyCode: ev.keyCode,
      modifiers,
    });
  }
}
imeProxy.addEventListener('keydown', (ev) => handleSpecialKey(ev, 'down'));
imeProxy.addEventListener('keyup', (ev) => handleSpecialKey(ev, 'up'));
cdpCanvas.addEventListener('keydown', (ev) => handleSpecialKey(ev, 'down'));
cdpCanvas.addEventListener('keyup', (ev) => handleSpecialKey(ev, 'up'));

// --- VNC Route (@novnc/novnc) ---
function connectVnc(viewOnly) {
  disconnectVnc();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const rfb = new RFB(vncScreen, `${proto}//${location.host}/ws/vnc`, {
    wsProtocols: ['binary'],
  });
  rfb.viewOnly = Boolean(viewOnly);
  rfb.scaleViewport = vncScaleMode === 'scale';
  rfb.resizeSession = vncScaleMode === 'resize';
  rfb.clipViewport = false;
  rfb.qualityLevel = 6;
  rfb.compressionLevel = 2;

  rfb.addEventListener('connect', () => {
    state.connected = true;
    updateStatusLine();
  });
  rfb.addEventListener('disconnect', () => {
    state.connected = false;
    updateStatusLine();
  });
  rfb.addEventListener('desktopname', () => {
    updateStatusLine();
  });
  state.rfb = rfb;
}

function disconnectVnc() {
  if (state.rfb) {
    try { state.rfb.disconnect(); } catch {}
    state.rfb = null;
  }
  vncScreen.innerHTML = '';
  state.connected = false;
  state.lastSeq = null;
}

// --- Unified API & Mode Control ---
async function setMode(nextMode) {
  const res = await fetch('/api/mode', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: nextMode }),
  });
  const data = await res.json();
  state.mode = data.mode;
  state.privacyPaused = data.privacyPaused;
  if (data.viewport) {
    state.remoteWidth = data.viewport.width;
    state.remoteHeight = data.viewport.height;
  }
  if (nextMode === 'closed') {
    if (route === 'cdp') disconnectCdp();
    else disconnectVnc();
  } else if (route === 'cdp') {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      connectCdp();
    }
  } else {
    if (!state.rfb || !state.connected) {
      connectVnc(nextMode === 'watching');
    } else {
      state.rfb.viewOnly = nextMode === 'watching';
    }
  }
  updateStatusLine();
  return data;
}

async function setPrivacy(paused) {
  const res = await fetch('/api/privacy', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paused }),
  });
  const data = await res.json();
  state.privacyPaused = data.privacyPaused;
  updateStatusLine();
  return data;
}

document.getElementById('btn-closed').addEventListener('click', () => setMode('closed'));
document.getElementById('btn-watching').addEventListener('click', () => setMode('watching'));
document.getElementById('btn-takeover').addEventListener('click', () => setMode('takeover'));
document.getElementById('btn-privacy').addEventListener('click', () => setPrivacy(!state.privacyPaused));

// --- Client-side quality & QR evaluation helpers ---
function captureClientPngDataUrl() {
  const canvas = getActiveCanvas();
  if (!canvas) return null;
  return canvas.toDataURL('image/png');
}

function decodeQrFromClientCanvas() {
  const canvas = getActiveCanvas();
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    return { ok: false, reason: 'no_canvas' };
  }
  const off = document.createElement('canvas');
  off.width = canvas.width;
  off.height = canvas.height;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  const img = ctx.getImageData(0, 0, off.width, off.height);
  const decoded = jsQR(img.data, img.width, img.height);
  if (decoded) {
    return { ok: true, data: decoded.data, width: off.width, height: off.height };
  }
  return { ok: false, reason: 'qr_not_decoded', width: off.width, height: off.height };
}

function computePsnrSsimAgainstDataUrl(refDataUrl, roi = null) {
  return new Promise((resolve, reject) => {
    const canvas = getActiveCanvas();
    if (!canvas) return reject(new Error('no_active_canvas'));
    const img = new Image();
    img.onload = () => {
      const w = img.width;
      const h = img.height;
      const refCanvas = document.createElement('canvas');
      refCanvas.width = w;
      refCanvas.height = h;
      const refCtx = refCanvas.getContext('2d', { willReadFrequently: true });
      refCtx.drawImage(img, 0, 0);

      const cmpCanvas = document.createElement('canvas');
      cmpCanvas.width = w;
      cmpCanvas.height = h;
      const cmpCtx = cmpCanvas.getContext('2d', { willReadFrequently: true });
      // Resample client canvas to exact reference pixel dimensions for fair pixel comparison
      cmpCtx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, w, h);

      const rx = roi ? Math.max(0, Math.floor(roi.x)) : 0;
      const ry = roi ? Math.max(0, Math.floor(roi.y)) : 0;
      const rw = roi ? Math.min(w - rx, Math.floor(roi.w)) : w;
      const rh = roi ? Math.min(h - ry, Math.floor(roi.h)) : h;

      const refData = refCtx.getImageData(rx, ry, rw, rh).data;
      const cmpData = cmpCtx.getImageData(rx, ry, rw, rh).data;

      // PSNR over RGB
      let mseSum = 0;
      const nPix = rw * rh;
      const refY = new Float32Array(nPix);
      const cmpY = new Float32Array(nPix);
      for (let i = 0; i < nPix; i++) {
        const p = i * 4;
        const dr = refData[p] - cmpData[p];
        const dg = refData[p + 1] - cmpData[p + 1];
        const db = refData[p + 2] - cmpData[p + 2];
        mseSum += (dr * dr + dg * dg + db * db) / 3;
        refY[i] = 0.299 * refData[p] + 0.587 * refData[p + 1] + 0.114 * refData[p + 2];
        cmpY[i] = 0.299 * cmpData[p] + 0.587 * cmpData[p + 1] + 0.114 * cmpData[p + 2];
      }
      const mse = mseSum / nPix;
      const psnr = mse === 0 ? 99.99 : 10 * Math.log10((255 * 255) / mse);

      // 8x8 block SSIM on luminance
      const c1 = (0.01 * 255) ** 2;
      const c2 = (0.03 * 255) ** 2;
      let ssimSum = 0;
      let blocks = 0;
      for (let by = 0; by + 8 <= rh; by += 8) {
        for (let bx = 0; bx + 8 <= rw; bx += 8) {
          let mx = 0, my = 0;
          for (let y = 0; y < 8; y++) {
            const row = (by + y) * rw + bx;
            for (let x = 0; x < 8; x++) {
              mx += refY[row + x];
              my += cmpY[row + x];
            }
          }
          mx /= 64;
          my /= 64;
          let vx = 0, vy = 0, cov = 0;
          for (let y = 0; y < 8; y++) {
            const row = (by + y) * rw + bx;
            for (let x = 0; x < 8; x++) {
              const dx = refY[row + x] - mx;
              const dy = cmpY[row + x] - my;
              vx += dx * dx;
              vy += dy * dy;
              cov += dx * dy;
            }
          }
          vx /= 63;
          vy /= 63;
          cov /= 63;
          const s = ((2 * mx * my + c1) * (2 * cov + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2));
          ssimSum += s;
          blocks += 1;
        }
      }
      const ssim = blocks > 0 ? ssimSum / blocks : 0;
      resolve({
        psnr: Number(psnr.toFixed(2)),
        ssim: Number(ssim.toFixed(4)),
        refSize: `${w}x${h}`,
        clientCanvasSize: `${canvas.width}x${canvas.height}`,
      });
    };
    img.onerror = (e) => reject(e);
    img.src = refDataUrl;
  });
}

// --- Automation API exposed on window.__v1Viewer ---
window.__v1Viewer = {
  getState: () => ({
    ...state,
    wsReady: state.ws ? state.ws.readyState : -1,
    hasRfb: Boolean(state.rfb),
    canvasSize: (() => {
      const c = getActiveCanvas();
      return c ? { width: c.width, height: c.height, cssW: Math.round(c.getBoundingClientRect().width), cssH: Math.round(c.getBoundingClientRect().height) } : null;
    })(),
  }),
  setMode,
  setPrivacy,
  setStageSize: (w, h, opts = {}) => {
    stageBox.style.width = `${w}px`;
    stageBox.style.height = `${h}px`;
    if (opts.threeCol) {
      document.getElementById('workbench').classList.remove('fullscreen-stage');
      document.documentElement.style.setProperty('--pane-w', `${w}px`);
    } else {
      document.getElementById('workbench').classList.add('fullscreen-stage');
    }
    if (route === 'vnc' && state.rfb) {
      if (opts.vncResize !== undefined) state.rfb.resizeSession = Boolean(opts.vncResize);
      if (opts.vncScale !== undefined) state.rfb.scaleViewport = Boolean(opts.vncScale);
    }
  },
  setRemoteDimsHint: (w, h) => {
    state.remoteWidth = w;
    state.remoteHeight = h;
  },
  readBeacon: readBeaconFromCanvas,
  waitForAnyBeacon: (timeoutMs = 10000) => waitForVisual((s) => s !== null && s > 0, timeoutMs),
  waitForBeaconChange: (prevSeq, timeoutMs = 6000) => waitForVisual((s) => s !== null && s !== prevSeq, timeoutMs),
  waitForBeaconValue: (targetSeq, timeoutMs = 6000) => waitForVisual((s) => s === targetSeq, timeoutMs),
  // Force drop client socket to test reconnect
  forceDropConnection: () => {
    if (route === 'cdp' && state.ws) {
      state.ws.close();
    } else if (route === 'vnc' && state.rfb) {
      state.rfb.disconnect();
    }
  },
  reconnect: () => {
    state.reconnectCount += 1;
    if (route === 'cdp') connectCdp();
    else connectVnc(state.mode === 'watching');
  },
  // Send CDP format change (jpeg q=80 / q=90 / png)
  setCdpFormat: (format, quality) => {
    if (route === 'cdp') sendCdp({ type: 'setFormat', format, quality });
  },
  // Trigger Chinese IME composition through the real client input path
  triggerImeComposition: (text) => {
    if (route === 'cdp') {
      imeProxy.focus({ preventScroll: true });
      imeProxy.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
      imeProxy.value = text;
      imeProxy.dispatchEvent(new CompositionEvent('compositionupdate', { data: text }));
      imeProxy.dispatchEvent(new CompositionEvent('compositionend', { data: text }));
      return { sentVia: 'cdp-compositionend', text };
    }
    if (route === 'vnc' && state.rfb) {
      // Find noVNC's internal target canvas/input and dispatch standard compositionend
      const target = getActiveCanvas();
      if (target) {
        target.focus();
        target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        target.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
        target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
      }
      return { sentVia: 'novnc-native-composition', text };
    }
    return { sentVia: 'none', text };
  },
  // Trigger noVNC clipboard paste fallback + Ctrl+V
  vncClipboardPaste: (text) => {
    if (route === 'vnc' && state.rfb) {
      state.rfb.clipboardPasteFrom(text);
      return true;
    }
    return false;
  },
  // Send noVNC Ctrl+V key combo
  vncSendCtrlV: () => {
    if (route === 'vnc' && state.rfb) {
      state.rfb.sendKey(0xffe3, 'ControlLeft', true);
      state.rfb.sendKey(0x0076, 'KeyV', true);
      state.rfb.sendKey(0x0076, 'KeyV', false);
      state.rfb.sendKey(0xffe3, 'ControlLeft', false);
      return true;
    }
    return false;
  },
  // Trigger CDP direct paste
  triggerCdpPaste: (text) => {
    if (route === 'cdp') {
      sendCdp({ type: 'insertText', text });
      return true;
    }
    return false;
  },
  captureClientPngDataUrl,
  decodeQrFromClientCanvas,
  computePsnrSsimAgainstDataUrl,
};

updateStatusLine();
