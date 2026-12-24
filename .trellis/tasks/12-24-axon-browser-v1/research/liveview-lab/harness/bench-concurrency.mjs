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
if (!pwPath) throw new Error(`playwright-core not found in: ${pwCandidates.join(', ')}`);
const { chromium } = require(pwPath);

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const ROUTE = getArg('route', 'cdp'); // cdp | vnc
const IMAGE = getArg('image', 'axon-v1-cdp:latest');
const LABEL = getArg('label', ROUTE);
const MAX_INSTANCES = Number(getArg('max', '4'));
const BASE_PORT = Number(getArg('base-port', '18820'));
const SSH_HOST = getArg('ssh', 'ubuntu@49.232.156.14');
const OUT_DIR = path.resolve(getArg('out', path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'results')));

fs.mkdirSync(OUT_DIR, { recursive: true });

async function sshRun(cmd) {
  const { stdout } = await execFileAsync('ssh', ['-o', 'BatchMode=yes', SSH_HOST, cmd], { maxBuffer: 10 * 1024 * 1024 });
  return stdout.trim();
}

function startTunnel(ports) {
  const fwd = ports.flatMap((p) => ['-L', `${p}:127.0.0.1:${p}`]);
  const proc = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', ...fwd, SSH_HOST], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  return proc;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function api(port, method, endpoint, body = null) {
  const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

async function sampleContainers(durationSec, names) {
  const out = await sshRun(`/tmp/axon-v1-lab/harness/remote-ops.sh sample ${durationSec} ${names.join(' ')}`);
  const parsed = JSON.parse(out);
  let cpuSumAvg = 0;
  let cpuSumPeak = 0;
  let memSumAvg = 0;
  let memSumPeak = 0;
  let hostAvailMin = Infinity;
  const perInst = {};

  for (const s of parsed.samples) {
    let stepCpu = 0;
    let stepMem = 0;
    for (const n of names) {
      const c = s.containers[n];
      if (!c) continue;
      stepCpu += c.cpuPct;
      stepMem += c.memMiB;
      if (!perInst[n]) perInst[n] = { cpus: [], mems: [] };
      perInst[n].cpus.push(c.cpuPct);
      perInst[n].mems.push(c.memMiB);
    }
    cpuSumAvg += stepCpu;
    cpuSumPeak = Math.max(cpuSumPeak, stepCpu);
    memSumAvg += stepMem;
    memSumPeak = Math.max(memSumPeak, stepMem);
    if (s.hostMem?.MemAvailable) hostAvailMin = Math.min(hostAvailMin, s.hostMem.MemAvailable);
  }
  const n = Math.max(1, parsed.samples.length);
  return {
    instanceCount: names.length,
    totalCpuAvgPct: Number((cpuSumAvg / n).toFixed(2)),
    totalCpuPeakPct: Number(cpuSumPeak.toFixed(2)),
    totalMemAvgMiB: Number((memSumAvg / n).toFixed(2)),
    totalMemPeakMiB: Number(memSumPeak.toFixed(2)),
    perInstanceMemAvgMiB: Number((memSumAvg / n / names.length).toFixed(2)),
    hostMemAvailMinMiB: hostAvailMin === Infinity ? null : hostAvailMin,
  };
}

async function run() {
  const result = {
    label: LABEL,
    route: ROUTE,
    image: IMAGE,
    maxRequested: MAX_INSTANCES,
    startedAt: new Date().toISOString(),
    steps: [],
    guardTrippedAt: null,
  };

  await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh cleanup');
  const activeNames = [];
  const activePorts = [];
  const allPorts = Array.from({ length: MAX_INSTANCES }, (_, i) => BASE_PORT + i);
  const tunnel = startTunnel(allPorts);
  await sleep(1200);

  const browser = await chromium.launch({ headless: true, channel: 'chromium' });

  try {
    for (let count = 1; count <= MAX_INSTANCES; count++) {
      const name = `v1-conc-${LABEL}-${count}`;
      const port = BASE_PORT + count - 1;
      console.log(`[conc:${LABEL}] Launching instance #${count} (${name} on :${port})...`);
      try {
        const out = await sshRun(`/tmp/axon-v1-lab/harness/remote-ops.sh start ${name} ${IMAGE} ${port}`);
        console.log(`  -> ${out}`);
      } catch (err) {
        const msg = String(err?.stderr || err?.message || err);
        console.log(`  -> Stopped scaling at #${count}: ${msg}`);
        result.guardTrippedAt = { attemptedCount: count, reason: msg.trim() };
        break;
      }
      activeNames.push(name);
      activePorts.push(port);
      await sleep(1000);

      // Phase A: All instances CLOSED (idle background tabs)
      for (const p of activePorts) {
        await api(p, 'POST', '/api/mode', { mode: 'closed' });
        await api(p, 'POST', '/api/agent/stop');
      }
      await sleep(1000);
      const allClosed = await sampleContainers(8, activeNames);

      // Phase B: 1 Active Watching (with periodic agent clicks) + (N-1) Closed
      const pages = [];
      const ctx = await browser.newContext({ viewport: { width: 1320, height: 860 } });
      try {
        const p0 = activePorts[0];
        const page0 = await ctx.newPage();
        pages.push(page0);
        await page0.goto(`http://127.0.0.1:${p0}/client/index.html?route=${ROUTE}&vncScale=scale`, { waitUntil: 'networkidle' });
        const ttffOne = await page0.evaluate(async () => {
          const t0 = performance.now();
          await window.__v1Viewer.setMode('watching');
          await window.__v1Viewer.waitForAnyBeacon(10000);
          return Number((performance.now() - t0).toFixed(1));
        });
        await api(p0, 'POST', '/api/agent/start', { intervalMs: 500 });
        await sleep(500);
        const oneActiveRestClosed = await sampleContainers(8, activeNames);
        await api(p0, 'POST', '/api/agent/stop');

        // Phase C: All N instances Active Watching + periodic agent updates (every 500ms)
        const ttffAll = [ttffOne];
        for (let i = 1; i < activePorts.length; i++) {
          const pi = activePorts[i];
          const pg = await ctx.newPage();
          pages.push(pg);
          await pg.goto(`http://127.0.0.1:${pi}/client/index.html?route=${ROUTE}&vncScale=scale`, { waitUntil: 'networkidle' });
          const ttff = await pg.evaluate(async () => {
            const t0 = performance.now();
            await window.__v1Viewer.setMode('watching');
            await window.__v1Viewer.waitForAnyBeacon(10000);
            return Number((performance.now() - t0).toFixed(1));
          });
          ttffAll.push(ttff);
        }
        for (const p of activePorts) {
          await api(p, 'POST', '/api/metrics/reset');
          await api(p, 'POST', '/api/agent/start', { intervalMs: 500 });
        }
        await sleep(500);
        const allActive = await sampleContainers(10, activeNames);

        // Measure click G2G on instance #1 under full N-instance active load
        await api(p0, 'POST', '/api/tab', { tab: 'resize' });
        await page0.evaluate(() => window.__v1Viewer.setMode('takeover'));
        await sleep(400);
        const st0 = await api(p0, 'GET', '/api/state');
        const targetC = st0.testState.targets.find((t) => t.id === 'C');
        const sel = ROUTE === 'cdp' ? '#cdp-canvas' : '#vnc-screen canvas';
        const box = await page0.locator(sel).boundingBox();
        const cx = box.x + (targetC.cx / 1280) * box.width;
        const cy = box.y + (targetC.cy / 800) * box.height;
        const loadClicks = [];
        for (let k = 0; k < 10; k++) {
          const prev = await page0.evaluate(() => window.__v1Viewer.readBeacon());
          const t0 = await page0.evaluate(() => performance.now());
          await page0.mouse.click(cx, cy);
          try {
            const ms = await page0.evaluate(
              ({ prevSeq, start }) => window.__v1Viewer.waitForBeaconChange(prevSeq, 4000).then((r) => r.ts - start),
              { prevSeq: prev, start: t0 },
            );
            loadClicks.push(Number(ms.toFixed(1)));
          } catch {}
          await sleep(100);
        }

        // Collect aggregate bandwidth across all N active instances
        let totalOutKBps = 0;
        for (const p of activePorts) {
          const st = await api(p, 'GET', '/api/state');
          totalOutKBps += st.metrics.avgOutKBps || 0;
          await api(p, 'POST', '/api/agent/stop');
          await api(p, 'POST', '/api/tab', { tab: 'water' });
        }

        const sortedClicks = [...loadClicks].sort((a, b) => a - b);
        const p50 = sortedClicks.length ? sortedClicks[Math.floor(sortedClicks.length * 0.5)] : null;
        const p95 = sortedClicks.length ? sortedClicks[Math.min(sortedClicks.length - 1, Math.ceil(sortedClicks.length * 0.95) - 1)] : null;

        result.steps.push({
          count,
          allClosed,
          oneActiveRestClosed: { ...oneActiveRestClosed, ttffMs: ttffOne },
          allActive: {
            ...allActive,
            ttffPerInstanceMs: ttffAll,
            totalOutKBps: Number(totalOutKBps.toFixed(2)),
            loadedClickG2G: { count: loadClicks.length, p50, p95, raw: loadClicks },
          },
        });
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    tunnel.kill('SIGTERM');
    await sshRun('/tmp/axon-v1-lab/harness/remote-ops.sh cleanup');
  }

  result.finishedAt = new Date().toISOString();
  const outFile = path.join(OUT_DIR, `concurrency-${LABEL}.json`);
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log(`[conc:${LABEL}] Saved -> ${outFile}`);
}

run().catch((err) => {
  console.error(`[conc:${LABEL}] FAILED:`, err);
  process.exit(1);
});
