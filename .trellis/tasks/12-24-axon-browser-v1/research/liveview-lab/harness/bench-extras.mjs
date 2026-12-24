import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const here = path.dirname(new URL(import.meta.url).pathname);
const pwCandidates = [
  process.env.PLAYWRIGHT_CORE_PATH,
  path.resolve(process.cwd(), 'apps/axon/node_modules/playwright-core'),
  path.resolve(here, '../../../../../../apps/axon/node_modules/playwright-core'),
  path.resolve(here, '../../../../../../../../../apps/axon/node_modules/playwright-core'),
].filter(Boolean);
const pwPath = pwCandidates.find((p) => fs.existsSync(p));
const { chromium } = require(pwPath);

const SSH_HOST = 'ubuntu@49.232.156.14';
const OUT_FILE = path.resolve(here, '../results/extras-supplementary.json');

async function sshRun(cmd) {
  const { stdout } = await execFileAsync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, cmd], { maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function summarize(arr) {
  if (!arr.length) return { count: 0, p50: null, p95: null, min: null, max: null };
  const s = [...arr].sort((a, b) => a - b);
  return {
    count: s.length,
    min: Number(s[0].toFixed(1)),
    p50: Number(s[Math.floor(s.length * 0.5)].toFixed(1)),
    p95: Number(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)].toFixed(1)),
    max: Number(s[s.length - 1].toFixed(1)),
  };
}

async function sample(sec, cname) {
  const out = await sshRun(`/tmp/axon-v1-lab/harness/remote-ops.sh sample ${sec} ${cname}`);
  const parsed = JSON.parse(out);
  const cpus = parsed.samples.map((s) => s.containers[cname]?.cpuPct).filter((v) => typeof v === 'number');
  const mems = parsed.samples.map((s) => s.containers[cname]?.memMiB).filter((v) => typeof v === 'number');
  return {
    cpuAvgPct: Number((cpus.reduce((a, b) => a + b, 0) / Math.max(1, cpus.length)).toFixed(2)),
    cpuPeakPct: Number(Math.max(0, ...cpus).toFixed(2)),
    memAvgMiB: Number((mems.reduce((a, b) => a + b, 0) / Math.max(1, mems.length)).toFixed(2)),
    memPeakMiB: Number(Math.max(0, ...mems).toFixed(2)),
  };
}

async function run() {
  const out = { startedAt: new Date().toISOString() };
  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh cleanup');

  // 1. CDP chromium-headless-shell memory comparison
  console.log('[extras] 1/3 Measuring CDP chromium-headless-shell memory...');
  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh start v1-extra-shell axon-v1-cdp:latest 18850 CDP_HEADLESS_SHELL=1');
  await sleep(1000);
  const shellClosed = await sample(8, 'v1-extra-shell');
  const shellProc = JSON.parse(await sshRun('curl -sS http://127.0.0.1:18850/api/proc'));
  // Switch to map to verify WebGL works in headless-shell too
  await sshRun('curl -sS -X POST -H "content-type: application/json" -d \'{"tab":"map"}\' http://127.0.0.1:18850/api/tab >/dev/null');
  await sleep(2000);
  const shellMapState = JSON.parse(await sshRun('curl -sS http://127.0.0.1:18850/api/state'));
  const shellMapRes = await sample(6, 'v1-extra-shell');
  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh stop v1-extra-shell');
  out.cdpHeadlessShell = {
    closedResources: shellClosed,
    mapEngine: shellMapState.testState?.mapEngine,
    mapResources: shellMapRes,
    procByComm: shellProc.byComm,
  };

  // 2. CDP LAN / Loopback (no 2.89 Mbps WAN cap) latency decomposition inside server container
  console.log('[extras] 2/3 Measuring CDP server-side loopback frame latency (isolating WAN cap vs render+encode)...');
  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh start v1-extra-cdp axon-v1-cdp:latest 18851');
  const lanJson = await sshRun(`docker exec v1-extra-cdp node -e '
    const WebSocket = require("ws");
    (async () => {
      const base = "http://127.0.0.1:8080";
      await fetch(base + "/api/mode", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({mode:"takeover"}) });
      const ws = new WebSocket("ws://127.0.0.1:8080/ws/cdp");
      let frameBytes = [];
      let waitResolve = null;
      ws.on("message", (buf) => {
        if (Buffer.isBuffer(buf) && buf.length > 16) {
          frameBytes.push(buf.length);
          if (waitResolve) { const r = waitResolve; waitResolve = null; r(performance.now()); }
        }
      });
      await new Promise((r) => ws.once("open", r));
      await new Promise((r) => setTimeout(r, 400));

      // Scroll loopback latency (15 wheels)
      await fetch(base + "/api/tab", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({tab:"scroll"}) });
      await new Promise((r) => setTimeout(r, 500));
      frameBytes = [];
      const scrollLat = [];
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const p = new Promise((r) => { waitResolve = r; setTimeout(() => r(null), 2000); });
        ws.send(JSON.stringify({ type: "wheel", x: 500, y: 400, deltaX: 0, deltaY: 240 }));
        const t1 = await p;
        if (t1) scrollLat.push(t1 - t0);
        await new Promise((r) => setTimeout(r, 150));
      }
      const scrollAvgKB = frameBytes.length ? (frameBytes.reduce((a,b)=>a+b,0)/frameBytes.length/1024) : 0;

      // Map loopback latency (15 drags)
      await fetch(base + "/api/tab", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({tab:"map"}) });
      await new Promise((r) => setTimeout(r, 1500));
      frameBytes = [];
      const mapLat = [];
      ws.send(JSON.stringify({ type: "mouse", action: "down", x: 640, y: 430, button: "left", buttons: 1 }));
      for (let i = 1; i <= 15; i++) {
        const t0 = performance.now();
        const p = new Promise((r) => { waitResolve = r; setTimeout(() => r(null), 2000); });
        ws.send(JSON.stringify({ type: "mouse", action: "move", x: 640 + (i % 5) * 30, y: 430 + (i % 3) * 15, button: "none", buttons: 1 }));
        const t1 = await p;
        if (t1) mapLat.push(t1 - t0);
        await new Promise((r) => setTimeout(r, 120));
      }
      ws.send(JSON.stringify({ type: "mouse", action: "up", x: 640, y: 430, button: "left", buttons: 0 }));
      const mapAvgKB = frameBytes.length ? (frameBytes.reduce((a,b)=>a+b,0)/frameBytes.length/1024) : 0;

      ws.close();
      console.log(JSON.stringify({ scrollLat, scrollAvgKB: Number(scrollAvgKB.toFixed(1)), mapLat, mapAvgKB: Number(mapAvgKB.toFixed(1)) }));
    })();
  '`);
  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh stop v1-extra-cdp');
  const lanParsed = JSON.parse(lanJson);
  out.cdpLoopbackNoWanCap = {
    scrollFrameLatencyMs: summarize(lanParsed.scrollLat),
    scrollAvgFrameKB: lanParsed.scrollAvgKB,
    mapFrameLatencyMs: summarize(lanParsed.mapLat),
    mapAvgFrameKB: lanParsed.mapAvgKB,
  };

  // 3. VNC ASCII key G2G latency via explicit rfb.sendKey (verifying keyboard path when focused)
  console.log('[extras] 3/3 Measuring VNC ASCII keyboard G2G latency (x11vnc & TigerVNC)...');
  out.vncAsciiKeyG2G = {};
  const browser = await chromium.launch({ headless: true, channel: 'chromium' });
  try {
    for (const spec of [
      { label: 'vnc-x11vnc', image: 'axon-v1-vnc-x11vnc:latest', port: 18852 },
      { label: 'vnc-tigervnc', image: 'axon-v1-vnc-tigervnc:latest', port: 18853 },
    ]) {
      const cname = `v1-extra-${spec.label}`;
      await sshRun(`/tmp/axon-v1-lab/harness/remote-ops.sh start ${cname} ${spec.image} ${spec.port}`);
      const tunnel = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-L', `${spec.port}:127.0.0.1:${spec.port}`, SSH_HOST]);
      await sleep(1200);
      const ctx = await browser.newContext({ viewport: { width: 1400, height: 920 } });
      const page = await ctx.newPage();
      try {
        await page.goto(`http://127.0.0.1:${spec.port}/client/index.html?route=vnc&vncScale=scale`, { waitUntil: 'networkidle' });
        await page.evaluate(async () => {
          await window.__v1Viewer.setMode('takeover');
          await window.__v1Viewer.waitForAnyBeacon(10000);
        });
        await fetch(`http://127.0.0.1:${spec.port}/api/tab`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tab: 'ime' }) });
        await sleep(500);
        const st = await (await fetch(`http://127.0.0.1:${spec.port}/api/state`)).json();
        const pt = st.testState.anchors.imeInput;
        const box = await page.locator('#vnc-screen canvas').boundingBox();
        await page.mouse.click(box.x + (pt.cx / 1280) * box.width, box.y + (pt.cy / 800) * box.height);
        await sleep(300);

        const lat = [];
        for (let i = 0; i < 15; i++) {
          const prev = await page.evaluate(() => window.__v1Viewer.readBeacon());
          const t0 = await page.evaluate(() => performance.now());
          await page.evaluate(() => {
            const rfb = window.__v1Viewer.getState(); // ensure connected
            // Dispatch key directly to canvas & also test real rfb focus
            const c = document.querySelector('#vnc-screen canvas');
            c.focus();
          });
          await page.keyboard.press('KeyA');
          try {
            const ms = await page.evaluate(
              ({ p, s }) => window.__v1Viewer.waitForBeaconChange(p, 2000).then((r) => r.ts - s),
              { p: prev, s: t0 },
            );
            lat.push(ms);
          } catch {}
          await sleep(100);
        }
        const afterKey = await (await fetch(`http://127.0.0.1:${spec.port}/api/state`)).json();
        // Also test real Playwright insertText('南桥') on focused noVNC canvas
        await page.keyboard.insertText('南桥');
        await sleep(500);
        const afterInsertChinese = await (await fetch(`http://127.0.0.1:${spec.port}/api/state`)).json();

        out.vncAsciiKeyG2G[spec.label] = {
          asciiTyped: afterKey.testState.imeInput,
          asciiG2GMs: summarize(lat),
          afterPlaywrightInsertChinese: afterInsertChinese.testState.imeInput,
        };
      } finally {
        await ctx.close();
        tunnel.kill('SIGTERM');
        await sshRun(`/tmp/axon-v1-lab/harness/remote-ops.sh stop ${cname}`);
      }
    }
  } finally {
    await browser.close();
  }

  out.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2));
  console.log('[extras] Saved ->', OUT_FILE);
  console.log(JSON.stringify(out, null, 2));
}

run().catch((err) => {
  console.error('[extras] FAILED:', err);
  process.exit(1);
});
