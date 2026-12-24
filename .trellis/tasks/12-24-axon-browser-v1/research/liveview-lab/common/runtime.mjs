import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

export class BandwidthTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.startedAt = Date.now();
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.framesOut = 0;
    this.droppedFrames = 0;
    this.buckets = new Map(); // secIndex -> { in, out, frames }
  }

  _bucket() {
    const sec = Math.floor((Date.now() - this.startedAt) / 1000);
    let b = this.buckets.get(sec);
    if (!b) {
      b = { in: 0, out: 0, frames: 0 };
      this.buckets.set(sec, b);
    }
    return b;
  }

  recordIn(bytes) {
    this.bytesIn += bytes;
    this._bucket().in += bytes;
  }

  recordOut(bytes) {
    this.bytesOut += bytes;
    this._bucket().out += bytes;
  }

  recordFrame() {
    this.framesOut += 1;
    this._bucket().frames += 1;
  }

  recordDropped() {
    this.droppedFrames += 1;
  }

  snapshot() {
    const elapsedSec = Math.max(0.001, (Date.now() - this.startedAt) / 1000);
    const secs = [...this.buckets.entries()].sort((a, b) => a[0] - b[0]);
    let peakOutKBps = 0;
    let peakInKBps = 0;
    for (const [, b] of secs) {
      peakOutKBps = Math.max(peakOutKBps, b.out / 1024);
      peakInKBps = Math.max(peakInKBps, b.in / 1024);
    }
    return {
      elapsedSec: Number(elapsedSec.toFixed(2)),
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
      framesOut: this.framesOut,
      droppedFrames: this.droppedFrames,
      avgOutKBps: Number((this.bytesOut / 1024 / elapsedSec).toFixed(2)),
      avgInKBps: Number((this.bytesIn / 1024 / elapsedSec).toFixed(2)),
      peakOutKBps: Number(peakOutKBps.toFixed(2)),
      peakInKBps: Number(peakInKBps.toFixed(2)),
      avgFps: Number((this.framesOut / elapsedSec).toFixed(2)),
      activeSeconds: secs.length,
    };
  }
}

export async function getProcStats() {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid,ppid,rss,pcpu,comm', '--no-headers']);
    const procs = stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const parts = line.trim().split(/\s+/);
        return {
          pid: Number(parts[0]),
          ppid: Number(parts[1]),
          rssMiB: Number((Number(parts[2]) / 1024).toFixed(2)),
          cpuPct: Number(parts[3]),
          comm: parts.slice(4).join(' '),
        };
      });
    const byComm = {};
    let totalRssMiB = 0;
    for (const p of procs) {
      totalRssMiB += p.rssMiB;
      byComm[p.comm] = Number(((byComm[p.comm] || 0) + p.rssMiB).toFixed(2));
    }
    return { totalRssMiB: Number(totalRssMiB.toFixed(2)), byComm, count: procs.length, procs };
  } catch (err) {
    return { error: String(err) };
  }
}

export function serveStatic(req, res, rootDir) {
  const urlObj = new URL(req.url, 'http://localhost');
  let relPath = decodeURIComponent(urlObj.pathname);
  if (relPath === '/' || relPath === '/client' || relPath === '/client/') {
    relPath = '/client/index.html';
  } else if (relPath === '/fixtures' || relPath === '/fixtures/') {
    relPath = '/fixtures/index.html';
  }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(rootDir, safePath);
  if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return false;
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(fullPath).pipe(res);
  return true;
}

export async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function createAgentController(getPage, getPrivacyPaused) {
  let timer = null;
  let running = false;
  let ticks = 0;
  let stoppedAt = null;
  let clicksAfterStop = 0;

  async function step() {
    if (!running) return;
    const page = getPage();
    if (!page) return;
    try {
      await page.evaluate(() => {
        document.getElementById('agent-btn')?.click();
      });
      ticks += 1;
      if (!running) {
        clicksAfterStop += 1;
      }
    } catch {}
  }

  return {
    start(intervalMs = 300) {
      if (timer) clearInterval(timer);
      running = true;
      stoppedAt = null;
      clicksAfterStop = 0;
      timer = setInterval(() => {
        if (running) step();
      }, intervalMs);
      return { running, ticks };
    },
    stop() {
      running = false;
      stoppedAt = Date.now();
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      return { running, ticks, stoppedAt };
    },
    async observe() {
      if (getPrivacyPaused()) {
        return { ok: false, blocked: true, reason: 'OBSERVATION_PAUSED' };
      }
      const page = getPage();
      if (!page) return { ok: false, reason: 'no_page' };
      const title = await page.title();
      const testState = await page.evaluate(() => window.__v1TestState?.() || null);
      return { ok: true, blocked: false, title, seq: testState?.seq ?? null };
    },
    status() {
      return { running, ticks, stoppedAt, clicksAfterStop };
    },
  };
}
