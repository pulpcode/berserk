import jsQR from 'jsqr';

const params = new URLSearchParams(location.search);
const wsUrlOverride = params.get('wsUrl') || '';
const sendFrameAck = params.get('ack') !== '0';

const stageBox = document.getElementById('stage-box');
const cdpCanvas = document.getElementById('cdp-canvas');
const cdpCtx = cdpCanvas.getContext('2d', { willReadFrequently: true });
const closedOverlay = document.getElementById('closed-overlay');
const statusLine = document.getElementById('status-line');
const imeProxy = document.getElementById('ime-proxy');

const state = {
  mode: 'closed',
  privacyPaused: false,
  connected: false,
  remoteWidth: 1280,
  remoteHeight: 800,
  framesReceived: 0,
  framesPainted: 0,
  framesDroppedClient: 0,
  hdFramesPainted: 0,
  lastSeq: null,
  lastFrameSeq: 0,
  lastFrameQuality: 0,
  lastFrameHd: false,
  lastFrameAt: 0,
  clientBytesIn: 0,
  clientBytesOut: 0,
  ws: null,
};

// Ring buffer of painted frames for exact target-seq & HD recovery attribution
const paintedLog = [];
const MAX_LOG = 600;
const waiters = [];

function seqForwardDist(a, b) {
  if (a == null || b == null) return -1;
  return (b - a + 254) % 254;
}

function isTargetSeqReached(paintedSeq, targetSeq, seqBefore) {
  if (paintedSeq == null || targetSeq == null || seqBefore == null) return false;
  const need = seqForwardDist(seqBefore, targetSeq);
  if (need === 0) return false;
  const got = seqForwardDist(seqBefore, paintedSeq);
  return got >= need && got < 180;
}

function readBeaconFromCanvas() {
  if (!cdpCanvas || cdpCanvas.width < 100 || cdpCanvas.height < 20) return null;
  if (!readBeaconFromCanvas._off) {
    const off = document.createElement('canvas');
    off.width = 100;
    off.height = 20;
    readBeaconFromCanvas._off = off;
    readBeaconFromCanvas._ctx = off.getContext('2d', { willReadFrequently: true });
  }
  const offCtx = readBeaconFromCanvas._ctx;
  const sw = Math.max(10, Math.round((100 / state.remoteWidth) * cdpCanvas.width));
  const sh = Math.max(4, Math.round((20 / state.remoteHeight) * cdpCanvas.height));
  offCtx.clearRect(0, 0, 100, 20);
  offCtx.drawImage(cdpCanvas, 0, 0, sw, sh, 0, 0, 100, 20);
  const img = offCtx.getImageData(0, 0, 100, 20).data;
  const bits = [];
  for (let i = 0; i < 10; i++) {
    let sum = 0;
    let count = 0;
    for (let y = 5; y < 15; y++) {
      for (let x = i * 10 + 3; x < i * 10 + 7; x++) {
        const idx = (y * 100 + x) * 4;
        sum += 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
        count += 1;
      }
    }
    const avg = sum / count;
    if (avg > 95 && avg < 160) return null;
    bits.push(avg >= 128 ? 1 : 0);
  }
  if (bits[0] !== 1 || bits[1] !== 0) return null;
  let seq = 0;
  for (let b = 0; b < 8; b++) seq = (seq << 1) | bits[2 + b];
  return seq;
}

function notifyWaiters(entry) {
  for (let i = waiters.length - 1; i >= 0; i--) {
    const w = waiters[i];
    if (w.predicate(entry)) {
      waiters.splice(i, 1);
      w.resolve(entry);
    }
  }
}

function waitForPainted(predicate, sinceTs, timeoutMs = 3000) {
  // Check existing ring buffer first so we never miss a fast frame painted before caller awaits
  for (let i = 0; i < paintedLog.length; i++) {
    const e = paintedLog[i];
    if (e.paintTs >= sinceTs && predicate(e)) {
      return Promise.resolve({ ok: true, timedOut: false, entry: e });
    }
  }
  return new Promise((resolve) => {
    const entry = {
      predicate: (e) => e.paintTs >= sinceTs && predicate(e),
      resolve: (e) => {
        clearTimeout(timer);
        resolve({ ok: true, timedOut: false, entry: e });
      },
    };
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(entry);
      if (idx >= 0) waiters.splice(idx, 1);
      resolve({
        ok: false,
        timedOut: true,
        timeoutMs,
        lastPaintedSeq: state.lastSeq,
        lastFrameSeq: state.lastFrameSeq,
      });
    }, timeoutMs);
    waiters.push(entry);
  });
}

function updateStatusLine() {
  statusLine.textContent =
    `mode=${state.mode} | conn=${state.connected ? 'open' : 'idle'} | seq=${state.lastSeq ?? '-'} | painted=${state.framesPainted} | q=${state.lastFrameQuality}${state.lastFrameHd ? '(HD)' : ''}`;
  document.getElementById('btn-closed').classList.toggle('active', state.mode === 'closed');
  document.getElementById('btn-watching').classList.toggle('active', state.mode === 'watching');
  document.getElementById('btn-takeover').classList.toggle('active', state.mode === 'takeover');
  document.getElementById('btn-privacy').textContent = `隐私暂停: ${state.privacyPaused ? '开' : '关'}`;
  document.getElementById('btn-privacy').classList.toggle('active', state.privacyPaused);
  closedOverlay.classList.toggle('show', state.mode === 'closed');
}

let cdpDecoding = false;
let cdpPendingFrame = null;

function connectCdp() {
  disconnectCdp();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = wsUrlOverride || `${proto}//${location.host}/ws/cdp`;
  const ws = new WebSocket(url);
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
  ws.addEventListener('message', (ev) => {
    if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength <= 18) return;
    state.clientBytesIn += ev.data.byteLength;
    state.framesReceived += 1;
    const view = new DataView(ev.data);
    const frameSeq = view.getUint32(0, false);
    const serverTs = view.getFloat64(4, false);
    const width = view.getUint16(12, false);
    const height = view.getUint16(14, false);
    const flags = view.getUint8(16);
    const quality = view.getUint8(17);
    const payload = ev.data.slice(18);
    if (cdpPendingFrame) {
      state.framesDroppedClient += 1;
    }
    cdpPendingFrame = {
      frameSeq,
      serverTs,
      width,
      height,
      hdRecovery: Boolean(flags & 1),
      quality,
      bytes: ev.data.byteLength,
      payload,
    };
    if (!cdpDecoding) drainCdpFrame();
  });
}

async function drainCdpFrame() {
  cdpDecoding = true;
  try {
    while (cdpPendingFrame) {
      const f = cdpPendingFrame;
      cdpPendingFrame = null;
      const blob = new Blob([f.payload], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(blob);
      if (cdpCanvas.width !== bitmap.width || cdpCanvas.height !== bitmap.height) {
        cdpCanvas.width = bitmap.width;
        cdpCanvas.height = bitmap.height;
      }
      state.remoteWidth = f.width || bitmap.width;
      state.remoteHeight = f.height || bitmap.height;
      cdpCtx.drawImage(bitmap, 0, 0);
      bitmap.close();

      // Wait for browser paint synchronization via rAF so timestamp reflects real client presentation
      const paintTs = await new Promise((r) => requestAnimationFrame(() => r(performance.now())));
      const beaconSeq = readBeaconFromCanvas();
      state.framesPainted += 1;
      state.lastFrameSeq = f.frameSeq;
      state.lastFrameQuality = f.quality;
      state.lastFrameHd = f.hdRecovery;
      state.lastFrameAt = paintTs;
      if (f.hdRecovery) state.hdFramesPainted += 1;
      if (beaconSeq !== null) state.lastSeq = beaconSeq;

      const entry = {
        frameSeq: f.frameSeq,
        beaconSeq,
        paintTs,
        serverTs: f.serverTs,
        hdRecovery: f.hdRecovery,
        quality: f.quality,
        bytes: f.bytes,
      };
      paintedLog.push(entry);
      if (paintedLog.length > MAX_LOG) paintedLog.shift();

      if (sendFrameAck) {
        sendCdp({ type: 'frameAck', frameSeq: f.frameSeq });
      }
      notifyWaiters(entry);
      updateStatusLine();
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
  paintedLog.length = 0;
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
  if (state.mode !== 'takeover') return;
  ev.preventDefault();
  cdpCanvas.focus();
  imeProxy.focus({ preventScroll: true });
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'down', x, y, button: mapButton(ev.button), buttons: ev.buttons, clickCount: ev.detail || 1 });
});
cdpCanvas.addEventListener('mouseup', (ev) => {
  if (state.mode !== 'takeover') return;
  ev.preventDefault();
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'up', x, y, button: mapButton(ev.button), buttons: ev.buttons, clickCount: ev.detail || 1 });
});
cdpCanvas.addEventListener('mousemove', (ev) => {
  if (state.mode !== 'takeover') return;
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'mouse', action: 'move', x, y, button: 'none', buttons: ev.buttons });
});
cdpCanvas.addEventListener('wheel', (ev) => {
  if (state.mode !== 'takeover') return;
  ev.preventDefault();
  const { x, y } = canvasToRemoteCoords(ev);
  sendCdp({ type: 'wheel', x, y, deltaX: ev.deltaX, deltaY: ev.deltaY });
}, { passive: false });

let composing = false;
imeProxy.addEventListener('compositionstart', () => { composing = true; });
imeProxy.addEventListener('compositionend', (ev) => {
  composing = false;
  if (state.mode !== 'takeover') return;
  const text = ev.data || imeProxy.value;
  imeProxy.value = '';
  if (text) sendCdp({ type: 'insertText', text });
});
imeProxy.addEventListener('input', () => {
  if (composing || state.mode !== 'takeover') return;
  const text = imeProxy.value;
  imeProxy.value = '';
  if (text) sendCdp({ type: 'insertText', text });
});
imeProxy.addEventListener('paste', (ev) => {
  if (state.mode !== 'takeover') return;
  const text = ev.clipboardData?.getData('text/plain');
  if (text) {
    ev.preventDefault();
    imeProxy.value = '';
    sendCdp({ type: 'insertText', text });
  }
});

function handleSpecialKey(ev, action) {
  if (composing || state.mode !== 'takeover') return;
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
    disconnectCdp();
  } else if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    connectCdp();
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

function computePsnrSsimAgainstDataUrl(refDataUrl, roi = null) {
  return new Promise((resolve, reject) => {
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
      cmpCtx.drawImage(cdpCanvas, 0, 0, cdpCanvas.width, cdpCanvas.height, 0, 0, w, h);

      const rx = roi ? Math.max(0, Math.floor(roi.x)) : 0;
      const ry = roi ? Math.max(0, Math.floor(roi.y)) : 0;
      const rw = roi ? Math.min(w - rx, Math.floor(roi.w)) : w;
      const rh = roi ? Math.min(h - ry, Math.floor(roi.h)) : h;

      const refData = refCtx.getImageData(rx, ry, rw, rh).data;
      const cmpData = cmpCtx.getImageData(rx, ry, rw, rh).data;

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
          ssimSum += ((2 * mx * my + c1) * (2 * cov + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2));
          blocks += 1;
        }
      }
      resolve({
        psnr: Number(psnr.toFixed(2)),
        ssim: Number((blocks > 0 ? ssimSum / blocks : 0).toFixed(4)),
        lastFrameQuality: state.lastFrameQuality,
        lastFrameHd: state.lastFrameHd,
      });
    };
    img.onerror = reject;
    img.src = refDataUrl;
  });
}

window.__v11Viewer = {
  now: () => performance.now(),
  getState: () => ({
    ...state,
    wsReady: state.ws ? state.ws.readyState : -1,
    logLen: paintedLog.length,
  }),
  resetCounters: () => {
    state.framesReceived = 0;
    state.framesPainted = 0;
    state.framesDroppedClient = 0;
    state.hdFramesPainted = 0;
    state.clientBytesIn = 0;
    state.clientBytesOut = 0;
    paintedLog.length = 0;
  },
  setMode,
  setPrivacy,
  readBeacon: readBeaconFromCanvas,
  waitForAnyBeacon: (timeoutMs = 10000, sinceTs = 0) =>
    waitForPainted((e) => e.beaconSeq !== null && e.beaconSeq > 0, sinceTs, timeoutMs),
  waitForTargetSeq: (targetSeq, seqBefore, sinceTs, timeoutMs = 3000) =>
    waitForPainted((e) => isTargetSeqReached(e.beaconSeq, targetSeq, seqBefore), sinceTs, timeoutMs),
  waitForNextAnyFrame: (sinceTs, timeoutMs = 3000) =>
    waitForPainted(() => true, sinceTs, timeoutMs),
  waitForHdRecovery: (sinceTs, timeoutMs = 4000) =>
    waitForPainted((e) => e.hdRecovery === true, sinceTs, timeoutMs),
  forceDropConnection: () => {
    if (state.ws) state.ws.close();
  },
  reconnect: () => {
    connectCdp();
  },
  triggerImeComposition: (text) => {
    imeProxy.focus({ preventScroll: true });
    imeProxy.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
    imeProxy.value = text;
    imeProxy.dispatchEvent(new CompositionEvent('compositionupdate', { data: text }));
    imeProxy.dispatchEvent(new CompositionEvent('compositionend', { data: text }));
  },
  decodeQr: () => {
    const img = cdpCtx.getImageData(0, 0, cdpCanvas.width, cdpCanvas.height);
    const decoded = jsQR(img.data, img.width, img.height);
    return decoded ? { ok: true, data: decoded.data } : { ok: false };
  },
  computePsnrSsimAgainstDataUrl,
  captureClientPngDataUrl: () => cdpCanvas.toDataURL('image/png'),
  setStageSize: (w, h) => {
    stageBox.style.width = `${w}px`;
    stageBox.style.height = `${h}px`;
  },
};

updateStatusLine();
