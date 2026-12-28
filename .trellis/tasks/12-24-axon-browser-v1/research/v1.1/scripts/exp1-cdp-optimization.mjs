import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { liveviewRoot, loadLabPackage, v11Root } from '../lib/assets.mjs';
import { startManagedCdpServer } from '../lib/cdp-server-v11.mjs';
import { createTcpShaper } from '../lib/net-shaper.mjs';
import { sleep, summarizeNumbers, summarizeStepResults } from '../lib/metrics.mjs';

const { chromium } = loadLabPackage('playwright-core');
const { WebSocket } = loadLabPackage('ws');

const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const OUT_FILE = outIdx >= 0 && argv[outIdx + 1]
  ? path.resolve(argv[outIdx + 1])
  : path.join(v11Root, 'results', 'exp1-cdp-optimization-stepwise.json');
const TIMEOUT_MS = 2500;

const NETWORK_PROFILES = [
  { id: 'loopback', mbps: 0, rttMs: 0 },
  { id: '3mbps', mbps: 3, rttMs: 16 },
  { id: '10mbps', mbps: 10, rttMs: 16 },
  { id: '100mbps', mbps: 100, rttMs: 2 },
];

const POLICIES = ['baseline', 'optimized'];

async function getRemoteSeq(serverPage) {
  return serverPage.evaluate(() => Number(document.documentElement.dataset.v1Seq || 0));
}

async function waitRemoteSeqChange(serverPage, prevSeq, maxWaitMs = 500) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const s = await getRemoteSeq(serverPage);
    if (s !== prevSeq) return s;
    await sleep(10);
  }
  return getRemoteSeq(serverPage);
}

async function getGroundTruthDataUrl(baseUrl) {
  const res = await fetch(`${baseUrl}/api/ground-truth-png`);
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:image/png;base64,${buf.toString('base64')}`;
}

async function getCanvasBox(viewerPage) {
  const box = await viewerPage.locator('#cdp-canvas').boundingBox();
  if (!box) throw new Error('Missing #cdp-canvas bounding box');
  return box;
}

/**
 * Evaluate each recorded step against the client's painted frame ring buffer
 * using exact targetSeq matching, waiting up to TIMEOUT_MS per step.
 * STRICTLY handles targetSeq === seqBefore (marks target_seq_unchanged + timedOut, never matches stale frame).
 * NEVER silently discards timeouts.
 */
async function evaluateSteps(viewerPage, recordedSteps, timeoutMs = TIMEOUT_MS) {
  const results = [];
  for (const st of recordedSteps) {
    const sentAt = Number(st.sentAt.toFixed(1));
    if (st.targetSeq === st.seqBefore) {
      results.push({
        step: st.step,
        seqBefore: st.seqBefore,
        targetSeq: st.targetSeq,
        targetSeqChanged: false,
        sentAt,
        paintTs: null,
        paintedSeq: null,
        frameSeq: null,
        quality: null,
        hdRecovery: null,
        status: 'target_seq_unchanged',
        timedOut: true,
        latencyMs: null,
      });
      continue;
    }

    const elapsedSinceSend = (await viewerPage.evaluate(() => window.__v11Viewer.now())) - st.sentAt;
    const remaining = Math.max(10, timeoutMs - elapsedSinceSend);
    const res = await viewerPage.evaluate(
      ({ targetSeq, seqBefore, sentAt: s0, waitMs }) =>
        window.__v11Viewer.waitForTargetSeq(targetSeq, seqBefore, s0, waitMs),
      { targetSeq: st.targetSeq, seqBefore: st.seqBefore, sentAt: st.sentAt, waitMs: remaining },
    );
    if (res.ok && !res.timedOut) {
      const paintTs = Number(res.entry.paintTs.toFixed(1));
      const lat = Number((res.entry.paintTs - st.sentAt).toFixed(1));
      if (lat > timeoutMs) {
        results.push({
          step: st.step,
          seqBefore: st.seqBefore,
          targetSeq: st.targetSeq,
          targetSeqChanged: true,
          sentAt,
          paintTs,
          paintedSeq: res.entry.beaconSeq,
          frameSeq: res.entry.frameSeq,
          quality: res.entry.quality,
          hdRecovery: res.entry.hdRecovery,
          status: 'timeout',
          timedOut: true,
          latencyMs: null,
          lateArrivalMs: lat,
        });
      } else {
        results.push({
          step: st.step,
          seqBefore: st.seqBefore,
          targetSeq: st.targetSeq,
          targetSeqChanged: true,
          sentAt,
          paintTs,
          paintedSeq: res.entry.beaconSeq,
          frameSeq: res.entry.frameSeq,
          quality: res.entry.quality,
          hdRecovery: res.entry.hdRecovery,
          status: 'completed',
          timedOut: false,
          latencyMs: lat,
        });
      }
    } else {
      results.push({
        step: st.step,
        seqBefore: st.seqBefore,
        targetSeq: st.targetSeq,
        targetSeqChanged: true,
        sentAt,
        paintTs: null,
        paintedSeq: null,
        frameSeq: null,
        quality: null,
        hdRecovery: null,
        status: 'timeout',
        timedOut: true,
        latencyMs: null,
        lastPaintedSeq: res.lastPaintedSeq ?? null,
      });
    }
  }
  return results;
}

async function runScrollWorkload(srv, shaper, viewerPage, policy) {
  await viewerPage.evaluate(() => window.__v11Viewer.setMode('takeover'));
  await srv.page.evaluate(() => {
    window.__v1SwitchTab('scroll');
    document.getElementById('scroll-reset')?.click();
  });
  await sleep(600);
  // Ensure client has initial frame
  await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(6000));
  srv.resetAllMetrics();
  shaper.resetStats();
  await viewerPage.evaluate(() => window.__v11Viewer.resetCounters());

  const box = await getCanvasBox(viewerPage);
  const mx = box.x + (500 / 1280) * box.width;
  const my = box.y + (400 / 800) * box.height;
  await viewerPage.mouse.move(mx, my);

  const tStart = performance.now();
  const recorded = [];
  const STEPS = 20;
  let lastInputTs = 0;
  for (let i = 0; i < STEPS; i++) {
    const seqBefore = await getRemoteSeq(srv.page);
    const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
    lastInputTs = sentAt;
    await viewerPage.mouse.wheel(0, i < 10 ? 220 : -220);
    const targetSeq = await waitRemoteSeqChange(srv.page, seqBefore, 600);
    recorded.push({ step: i + 1, seqBefore, targetSeq, sentAt });
    // Continuous user scroll cadence (~120ms between wheel ticks)
    if (i < STEPS - 1) {
      const elapsed = (await viewerPage.evaluate(() => window.__v11Viewer.now())) - sentAt;
      if (elapsed < 120) await sleep(120 - elapsed);
    }
  }

  // Wait for last motion frame to land on client (up to TIMEOUT_MS) and capture motion-phase clarity
  const stepResults = await evaluateSteps(viewerPage, recorded, TIMEOUT_MS);
  const elapsedActiveSec = Math.max(0.001, (performance.now() - tStart) / 1000);
  const midViewerState = await viewerPage.evaluate(() => window.__v11Viewer.getState());
  const midServerState = srv.getState();

  const roi = { x: 40, y: 150, w: 1180, h: 480 };
  const gtUrl = await getGroundTruthDataUrl(srv.baseUrl);
  const clarityAtMotionEnd = await viewerPage.evaluate(
    ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
    { ref: gtUrl, r: roi },
  );

  // Measure idle HD recovery (optimized triggers 300ms after last motion input)
  let hdRecovery = {
    supported: policy === 'optimized',
    triggered: false,
    recoveryMs: null,
    postHdClarity: null,
  };
  if (policy === 'optimized') {
    const hdWait = await viewerPage.evaluate(
      (since) => window.__v11Viewer.waitForHdRecovery(since, 4000),
      lastInputTs - 50,
    );
    if (hdWait.ok && !hdWait.timedOut) {
      const postGtUrl = await getGroundTruthDataUrl(srv.baseUrl);
      const postClarity = await viewerPage.evaluate(
        ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
        { ref: postGtUrl, r: roi },
      );
      hdRecovery = {
        supported: true,
        triggered: true,
        recoveryMs: Number((hdWait.entry.paintTs - lastInputTs).toFixed(1)),
        hdQuality: hdWait.entry.quality,
        postHdClarity: postClarity,
      };
    }
  } else {
    // Give baseline 600ms settle to check steady clarity
    await sleep(600);
    const postGtUrl = await getGroundTruthDataUrl(srv.baseUrl);
    const postClarity = await viewerPage.evaluate(
      ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
      { ref: postGtUrl, r: roi },
    );
    hdRecovery.postHdClarity = postClarity;
  }

  const endServerState = srv.getState();
  const avgFrameKB = midServerState.pipeStats.framesSent
    ? Number((midServerState.pipeStats.totalBytesSent / midServerState.pipeStats.framesSent / 1024).toFixed(1))
    : 0;

  return {
    latency: summarizeStepResults(stepResults, TIMEOUT_MS),
    steps: stepResults,
    clientFps: Number((midViewerState.framesPainted / elapsedActiveSec).toFixed(2)),
    clientFramesPainted: midViewerState.framesPainted,
    clientFramesDropped: midViewerState.framesDroppedClient,
    serverFramesProduced: midServerState.pipeStats.framesProduced,
    serverFramesSent: midServerState.pipeStats.framesSent,
    droppedBackpressure: midServerState.pipeStats.droppedBackpressure,
    droppedRateLimit: midServerState.pipeStats.droppedRateLimit,
    droppedDedup: midServerState.pipeStats.droppedDedup,
    avgOutKBps: Number((midServerState.pipeStats.totalBytesSent / 1024 / elapsedActiveSec).toFixed(1)),
    peakOutKBps: midServerState.metrics.peakOutKBps,
    avgFrameKB,
    shaperPeakQueueKB: Number((shaper.stats.peakQueueDownBytes / 1024).toFixed(1)),
    shaperPauses: shaper.stats.pauseCountDown,
    clarityAtMotionEnd,
    hdRecovery,
    hdRecoverySentCount: endServerState.pipeStats.hdRecoverySent,
  };
}

async function runMapWorkload(srv, shaper, viewerPage, policy) {
  await viewerPage.evaluate(() => window.__v11Viewer.setMode('takeover'));
  await srv.page.evaluate(() => {
    window.__v1SwitchTab('map');
    document.getElementById('map-reset')?.click();
  });
  await sleep(1400);
  await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(6000));
  srv.resetAllMetrics();
  shaper.resetStats();
  await viewerPage.evaluate(() => window.__v11Viewer.resetCounters());

  const box = await getCanvasBox(viewerPage);
  const cx = box.x + (640 / 1280) * box.width;
  const cy = box.y + (430 / 800) * box.height;

  const tStart = performance.now();
  const recorded = [];
  let stepIdx = 0;
  let lastInputTs = 0;
  for (let round = 0; round < 4; round++) {
    const dir = round % 2 === 0 ? 1 : -1;
    await viewerPage.mouse.move(cx, cy);
    await viewerPage.mouse.down();
    await sleep(40);
    for (let s = 1; s <= 5; s++) {
      stepIdx += 1;
      const seqBefore = await getRemoteSeq(srv.page);
      const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
      lastInputTs = sentAt;
      await viewerPage.mouse.move(cx + dir * s * 36, cy + dir * s * 14);
      const targetSeq = await waitRemoteSeqChange(srv.page, seqBefore, 600);
      recorded.push({ step: stepIdx, seqBefore, targetSeq, sentAt });
      if (s < 5 || round < 3) {
        const elapsed = (await viewerPage.evaluate(() => window.__v11Viewer.now())) - sentAt;
        if (elapsed < 130) await sleep(130 - elapsed);
      }
    }
    await viewerPage.mouse.up();
    if (round < 3) await sleep(90);
  }

  const stepResults = await evaluateSteps(viewerPage, recorded, TIMEOUT_MS);
  const elapsedActiveSec = Math.max(0.001, (performance.now() - tStart) / 1000);
  const midViewerState = await viewerPage.evaluate(() => window.__v11Viewer.getState());
  const midServerState = srv.getState();

  const roi = { x: 40, y: 170, w: 1200, h: 520 };
  const gtUrl = await getGroundTruthDataUrl(srv.baseUrl);
  const clarityAtMotionEnd = await viewerPage.evaluate(
    ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
    { ref: gtUrl, r: roi },
  );

  let hdRecovery = {
    supported: policy === 'optimized',
    triggered: false,
    recoveryMs: null,
    postHdClarity: null,
  };
  if (policy === 'optimized') {
    const hdWait = await viewerPage.evaluate(
      (since) => window.__v11Viewer.waitForHdRecovery(since, 4000),
      lastInputTs - 50,
    );
    if (hdWait.ok && !hdWait.timedOut) {
      const postGtUrl = await getGroundTruthDataUrl(srv.baseUrl);
      const postClarity = await viewerPage.evaluate(
        ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
        { ref: postGtUrl, r: roi },
      );
      hdRecovery = {
        supported: true,
        triggered: true,
        recoveryMs: Number((hdWait.entry.paintTs - lastInputTs).toFixed(1)),
        hdQuality: hdWait.entry.quality,
        postHdClarity: postClarity,
      };
    }
  } else {
    await sleep(600);
    const postGtUrl = await getGroundTruthDataUrl(srv.baseUrl);
    const postClarity = await viewerPage.evaluate(
      ({ ref, r }) => window.__v11Viewer.computePsnrSsimAgainstDataUrl(ref, r),
      { ref: postGtUrl, r: roi },
    );
    hdRecovery.postHdClarity = postClarity;
  }

  const endServerState = srv.getState();
  const mapEngine = await srv.page.evaluate(() => window.__v1TestState?.().mapEngine || 'unknown');
  const avgFrameKB = midServerState.pipeStats.framesSent
    ? Number((midServerState.pipeStats.totalBytesSent / midServerState.pipeStats.framesSent / 1024).toFixed(1))
    : 0;

  return {
    mapEngine,
    latency: summarizeStepResults(stepResults, TIMEOUT_MS),
    steps: stepResults,
    clientFps: Number((midViewerState.framesPainted / elapsedActiveSec).toFixed(2)),
    clientFramesPainted: midViewerState.framesPainted,
    clientFramesDropped: midViewerState.framesDroppedClient,
    serverFramesProduced: midServerState.pipeStats.framesProduced,
    serverFramesSent: midServerState.pipeStats.framesSent,
    droppedBackpressure: midServerState.pipeStats.droppedBackpressure,
    droppedRateLimit: midServerState.pipeStats.droppedRateLimit,
    droppedDedup: midServerState.pipeStats.droppedDedup,
    avgOutKBps: Number((midServerState.pipeStats.totalBytesSent / 1024 / elapsedActiveSec).toFixed(1)),
    peakOutKBps: midServerState.metrics.peakOutKBps,
    avgFrameKB,
    shaperPeakQueueKB: Number((shaper.stats.peakQueueDownBytes / 1024).toFixed(1)),
    shaperPauses: shaper.stats.pauseCountDown,
    clarityAtMotionEnd,
    hdRecovery,
    hdRecoverySentCount: endServerState.pipeStats.hdRecoverySent,
  };
}

async function runPartialRefreshWorkload(srv, shaper, viewerPage) {
  await viewerPage.evaluate(() => window.__v11Viewer.setMode('watching'));
  await srv.page.evaluate(() => window.__v1SwitchTab('water'));
  await sleep(500);
  await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(6000));
  srv.resetAllMetrics();
  shaper.resetStats();
  await viewerPage.evaluate(() => window.__v11Viewer.resetCounters());

  const tStart = performance.now();
  const recorded = [];
  const TICKS = 20;
  for (let i = 0; i < TICKS; i++) {
    const seqBefore = await getRemoteSeq(srv.page);
    const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
    // Trigger small local partial DOM update (1 table cell + beacon) every 200ms (5 Hz)
    const targetSeq = await srv.page.evaluate(() => {
      document.getElementById('agent-btn')?.click();
      return Number(document.documentElement.dataset.v1Seq || 0);
    });
    recorded.push({ step: i + 1, seqBefore, targetSeq, sentAt });
    await sleep(200);
  }

  const stepResults = await evaluateSteps(viewerPage, recorded, TIMEOUT_MS);
  const elapsedSec = Math.max(0.001, (performance.now() - tStart) / 1000);
  const viewerState = await viewerPage.evaluate(() => window.__v11Viewer.getState());
  const serverState = srv.getState();
  const avgFrameKB = serverState.pipeStats.framesSent
    ? Number((serverState.pipeStats.totalBytesSent / serverState.pipeStats.framesSent / 1024).toFixed(1))
    : 0;

  return {
    latency: summarizeStepResults(stepResults, TIMEOUT_MS),
    steps: stepResults,
    clientFps: Number((viewerState.framesPainted / elapsedSec).toFixed(2)),
    clientFramesPainted: viewerState.framesPainted,
    serverFramesProduced: serverState.pipeStats.framesProduced,
    serverFramesSent: serverState.pipeStats.framesSent,
    droppedBackpressure: serverState.pipeStats.droppedBackpressure,
    droppedRateLimit: serverState.pipeStats.droppedRateLimit,
    droppedDedup: serverState.pipeStats.droppedDedup,
    avgOutKBps: Number((serverState.pipeStats.totalBytesSent / 1024 / elapsedSec).toFixed(1)),
    peakOutKBps: serverState.metrics.peakOutKBps,
    avgFrameKB,
    shaperPeakQueueKB: Number((shaper.stats.peakQueueDownBytes / 1024).toFixed(1)),
  };
}

/**
 * Direct empirical reproduction proving why V1's loopback bench-extras.mjs
 * misattributed MapLibre drag latency (P50=12.9ms) by resolving on the NEXT WS frame
 * instead of matching the true targetSeq painted on client Canvas.
 */
async function runV1LoopbackAttributionProof(clientBrowser) {
  const srv = await startManagedCdpServer({ policy: 'baseline', baselineQuality: 80, engine: 'full' });
  try {
    await srv.applyMode('takeover');
    await srv.page.evaluate(() => window.__v1SwitchTab('map'));
    await sleep(1400);

    // Part A: V1 bench-extras.mjs "next WS frame" method (no beacon decode, no canvas paint)
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/cdp`);
    let nextFrameResolver = null;
    const frameSizes = [];
    ws.on('message', (buf) => {
      if (Buffer.isBuffer(buf) && buf.length > 18) {
        frameSizes.push(buf.length);
        if (nextFrameResolver) {
          const r = nextFrameResolver;
          nextFrameResolver = null;
          r(performance.now());
        }
      }
    });
    await new Promise((r) => ws.once('open', r));
    await sleep(400);

    const v1NextFrameLat = [];
    ws.send(JSON.stringify({ type: 'mouse', action: 'down', x: 640, y: 430, button: 'left', buttons: 1 }));
    for (let i = 1; i <= 15; i++) {
      const t0 = performance.now();
      const p = new Promise((r) => {
        nextFrameResolver = r;
        setTimeout(() => r(null), 2000);
      });
      ws.send(JSON.stringify({ type: 'mouse', action: 'move', x: 640 + (i % 5) * 35, y: 430 + (i % 3) * 15, button: 'none', buttons: 1 }));
      const t1 = await p;
      if (t1) v1NextFrameLat.push(t1 - t0);
      await sleep(120);
    }
    ws.send(JSON.stringify({ type: 'mouse', action: 'up', x: 640, y: 430, button: 'left', buttons: 0 }));
    ws.close();
    await sleep(300);

    // Part B: V1.1 true targetSeq client canvas presentation latency on the exact same loopback server
    const ctx = await clientBrowser.newContext({ viewport: { width: 1400, height: 920 } });
    const viewerPage = await ctx.newPage();
    await viewerPage.goto(`${srv.baseUrl}/client/index.html?ack=0`, { waitUntil: 'networkidle' });
    await viewerPage.evaluate(() => window.__v11Viewer.setMode('takeover'));
    await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(6000));
    await srv.page.evaluate(() => document.getElementById('map-reset')?.click());
    await sleep(400);

    const box = await getCanvasBox(viewerPage);
    const cx = box.x + (640 / 1280) * box.width;
    const cy = box.y + (430 / 800) * box.height;
    const recorded = [];
    await viewerPage.mouse.move(cx, cy);
    await viewerPage.mouse.down();
    for (let i = 1; i <= 15; i++) {
      const seqBefore = await getRemoteSeq(srv.page);
      const sentAt = await viewerPage.evaluate(() => window.__v11Viewer.now());
      await viewerPage.mouse.move(cx + (i % 5) * 35, cy + (i % 3) * 15);
      const targetSeq = await waitRemoteSeqChange(srv.page, seqBefore, 600);
      recorded.push({ step: i, seqBefore, targetSeq, sentAt });
      await sleep(120);
    }
    await viewerPage.mouse.up();
    const trueSteps = await evaluateSteps(viewerPage, recorded, TIMEOUT_MS);
    await ctx.close();

    return {
      v1NextWsFrameMs: summarizeNumbers(v1NextFrameLat),
      v1NextWsFrameRawMs: v1NextFrameLat.map((v) => Number(v.toFixed(1))),
      v11TrueTargetSeqClientPaintMs: summarizeStepResults(trueSteps, TIMEOUT_MS),
      v11TrueTargetSeqSteps: trueSteps,
      avgFrameKB: frameSizes.length ? Number((frameSizes.reduce((a, b) => a + b, 0) / frameSizes.length / 1024).toFixed(1)) : 0,
    };
  } finally {
    await srv.close();
  }
}

function auditV1RawJson() {
  const resDir = path.join(liveviewRoot, 'results');
  const q60 = JSON.parse(fs.readFileSync(path.join(resDir, 'single-cdp-jpeg60.json'), 'utf8'));
  const q80 = JSON.parse(fs.readFileSync(path.join(resDir, 'single-cdp-jpeg80.json'), 'utf8'));
  const q90 = JSON.parse(fs.readFileSync(path.join(resDir, 'single-cdp-jpeg90.json'), 'utf8'));
  const extras = JSON.parse(fs.readFileSync(path.join(resDir, 'extras-supplementary.json'), 'utf8'));

  function auditMap(doc, label) {
    const m = doc.tests.scrollAndMap.map;
    const total = m.movesAfter - m.movesBefore;
    const recorded = m.g2gMs.count;
    const droppedTimeouts = total - recorded;
    return {
      label,
      totalDragSteps: total,
      recordedSamples: recorded,
      silentlyDroppedTimeouts: droppedTimeouts,
      timeoutRatePct: Number(((droppedTimeouts / total) * 100).toFixed(1)),
      v1ReportedP50Ms: m.g2gMs.p50,
      v1ReportedP95Ms: m.g2gMs.p95,
      v1ReportedMaxMs: m.g2gMs.max,
      correctedP95LowerBoundMs: droppedTimeouts >= Math.ceil(total * 0.05) ? '>=2500.0 (timeout threshold)' : m.g2gMs.p95,
    };
  }

  return {
    v1MapTimeoutAudit: [auditMap(q60, 'cdp-jpeg60'), auditMap(q80, 'cdp-jpeg80'), auditMap(q90, 'cdp-jpeg90')],
    v1LoopbackExtras: extras.cdpLoopbackNoWanCap,
  };
}

async function main() {
  const report = {
    experiment: 'V1.1-Exp1-CDP-Baseline-vs-Optimized',
    startedAt: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      timeoutThresholdMs: TIMEOUT_MS,
      networkProfiles: NETWORK_PROFILES,
      policies: {
        baseline: { quality: 80, backpressure: 'ws.bufferedAmount>512KiB only', dynamicQuality: false, fpsCap: false, hdRecovery: false },
        optimized: {
          backpressure: '1-in-flight client frameAck + latest-frame overwrite',
          watching: { quality: 70, maxFps: 2.5, dedup: true },
          takeoverMotion: { quality: 55, maxFps: 10 },
          hdRecovery: { idleMs: 300, quality: 85 },
        },
      },
    },
    v1RawDataAudit: auditV1RawJson(),
    v1LoopbackAttributionProof: null,
    matrix: {},
  };

  const clientBrowser = await chromium.launch({ headless: true, channel: 'chromium' });
  try {
    console.log('[Exp1] Running V1 loopback attribution proof...');
    report.v1LoopbackAttributionProof = await runV1LoopbackAttributionProof(clientBrowser);
    console.log('[Exp1] Loopback proof:', JSON.stringify(report.v1LoopbackAttributionProof));

    for (const policy of POLICIES) {
      report.matrix[policy] = {};
      const srv = await startManagedCdpServer({ policy, engine: 'full', baselineQuality: 80 });
      try {
        for (const netProfile of NETWORK_PROFILES) {
          console.log(`[Exp1] Running policy=${policy}, network=${netProfile.id} (${netProfile.mbps} Mbps, RTT=${netProfile.rttMs}ms)...`);
          const shaper = await createTcpShaper({
            targetPort: srv.port,
            mbps: netProfile.mbps,
            rttMs: netProfile.rttMs,
          });
          const ctx = await clientBrowser.newContext({ viewport: { width: 1400, height: 920 } });
          const viewerPage = await ctx.newPage();
          try {
            const wsUrl = encodeURIComponent(`ws://127.0.0.1:${shaper.port}/ws/cdp`);
            const ackFlag = policy === 'optimized' ? '1' : '0';
            await viewerPage.goto(`${srv.baseUrl}/client/index.html?wsUrl=${wsUrl}&ack=${ackFlag}`, {
              waitUntil: 'networkidle',
            });
            await viewerPage.evaluate(() => window.__v11Viewer.setMode('watching'));
            await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(8000));

            const partialRefresh = await runPartialRefreshWorkload(srv, shaper, viewerPage);
            const scroll = await runScrollWorkload(srv, shaper, viewerPage, policy);
            const map = await runMapWorkload(srv, shaper, viewerPage, policy);

            report.matrix[policy][netProfile.id] = {
              profile: netProfile,
              partialRefresh,
              scroll,
              map,
            };
            console.log(
              `  -> ${policy}/${netProfile.id}: scroll p50=${scroll.latency.allWithTimeoutCapMs.p50}ms p95=${scroll.latency.allWithTimeoutCapMs.p95}ms to=${scroll.latency.timeoutCount}/${scroll.latency.totalSteps} bw=${scroll.avgOutKBps}KB/s | map p50=${map.latency.allWithTimeoutCapMs.p50}ms p95=${map.latency.allWithTimeoutCapMs.p95}ms to=${map.latency.timeoutCount}/${map.latency.totalSteps} bw=${map.avgOutKBps}KB/s | partial bw=${partialRefresh.avgOutKBps}KB/s`,
            );
          } finally {
            await viewerPage.evaluate(() => window.__v11Viewer.setMode('closed')).catch(() => {});
            await ctx.close();
            await shaper.close();
          }
        }
      } finally {
        await srv.close();
      }
    }
  } finally {
    await clientBrowser.close();
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
  console.log(`[Exp1] Saved -> ${OUT_FILE}`);
}

main().catch((err) => {
  console.error('[Exp1] FAILED:', err);
  process.exit(1);
});
