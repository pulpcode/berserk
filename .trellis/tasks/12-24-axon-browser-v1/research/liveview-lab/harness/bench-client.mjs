import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFileAsync = promisify(execFile);
// Load playwright-core from the main apps/axon node_modules on macOS host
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
const LABEL = getArg('label', ROUTE); // cdp-jpeg80 | cdp-jpeg90 | vnc-x11vnc | vnc-tigervnc
const LOCAL_PORT = Number(getArg('port', '18801'));
const CONTAINER_NAME = getArg('container', 'v1-test');
const SSH_HOST = getArg('ssh', 'ubuntu@49.232.156.14');
const OUT_DIR = path.resolve(getArg('out', path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'results')));
const CDP_QUALITY = getArg('cdp-quality', '');
const CDP_FORMAT = getArg('cdp-format', '');
const BASE_URL = `http://127.0.0.1:${LOCAL_PORT}`;

fs.mkdirSync(OUT_DIR, { recursive: true });
const shotsDir = path.join(OUT_DIR, 'screenshots', LABEL);
fs.mkdirSync(shotsDir, { recursive: true });

function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return Number(s[idx].toFixed(1));
}

function summarizeMs(arr) {
  if (!arr.length) return { count: 0, p50: null, p95: null, min: null, max: null, avg: null };
  const s = [...arr].sort((a, b) => a - b);
  const avg = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    count: s.length,
    min: Number(s[0].toFixed(1)),
    p50: percentile(s, 50),
    p95: percentile(s, 95),
    max: Number(s[s.length - 1].toFixed(1)),
    avg: Number(avg.toFixed(1)),
  };
}

async function api(method, endpoint, body = null) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`API ${method} ${endpoint} -> ${res.status}`);
  return res.json();
}

async function getGroundTruthDataUrl() {
  const res = await fetch(`${BASE_URL}/api/ground-truth-png`);
  if (!res.ok) throw new Error(`ground-truth-png failed ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, dataUrl: `data:image/png;base64,${buf.toString('base64')}` };
}

function saveDataUrlPng(dataUrl, filePath) {
  const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
}

async function remoteSample(durationSec) {
  const { stdout } = await execFileAsync('ssh', [
    '-o', 'BatchMode=yes',
    SSH_HOST,
    `/tmp/axon-v1-lab/harness/remote-ops.sh sample ${durationSec} ${CONTAINER_NAME}`,
  ]);
  const parsed = JSON.parse(stdout);
  const cpus = [];
  const mems = [];
  const availMems = [];
  for (const s of parsed.samples) {
    const c = s.containers[CONTAINER_NAME];
    if (c) {
      cpus.push(c.cpuPct);
      mems.push(c.memMiB);
    }
    if (s.hostMem?.MemAvailable) availMems.push(s.hostMem.MemAvailable);
  }
  return {
    sampleCount: parsed.count,
    cpuAvgPct: cpus.length ? Number((cpus.reduce((a, b) => a + b, 0) / cpus.length).toFixed(2)) : null,
    cpuPeakPct: cpus.length ? Number(Math.max(...cpus).toFixed(2)) : null,
    memAvgMiB: mems.length ? Number((mems.reduce((a, b) => a + b, 0) / mems.length).toFixed(2)) : null,
    memPeakMiB: mems.length ? Number(Math.max(...mems).toFixed(2)) : null,
    hostMemAvailMinMiB: availMems.length ? Math.min(...availMems) : null,
  };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getCanvasBox(page) {
  const sel = ROUTE === 'cdp' ? '#cdp-canvas' : '#vnc-screen canvas';
  await page.waitForSelector(sel, { timeout: 10000 });
  const box = await page.locator(sel).boundingBox();
  if (!box) throw new Error(`No bounding box for ${sel}`);
  return box;
}

async function run() {
  const report = {
    label: LABEL,
    route: ROUTE,
    startedAt: new Date().toISOString(),
    config: { localPort: LOCAL_PORT, container: CONTAINER_NAME, cdpFormat: CDP_FORMAT || 'default', cdpQuality: CDP_QUALITY || 'default' },
    tests: {},
  };

  if (ROUTE === 'cdp' && (CDP_FORMAT || CDP_QUALITY)) {
    await api('POST', '/api/format', {
      ...(CDP_FORMAT ? { format: CDP_FORMAT } : {}),
      ...(CDP_QUALITY ? { quality: Number(CDP_QUALITY) } : {}),
    });
  }

  const browser = await chromium.launch({ headless: true, channel: 'chromium' });
  const context = await browser.newContext({ viewport: { width: 1720, height: 980 } });
  const page = await context.newPage();

  try {
    await page.goto(`${BASE_URL}/client/index.html?route=${ROUTE}&vncScale=scale`, { waitUntil: 'networkidle' });

    // =========================================================================
    // 1. State 1: CLOSED (idle resources + zero bandwidth + page preserved)
    // =========================================================================
    console.log(`[${LABEL}] 1/8 Testing CLOSED state & idle resources...`);
    await page.evaluate(() => window.__v1Viewer.setMode('closed'));
    await api('POST', '/api/tab', { tab: 'water' });
    await sleep(1000);
    await api('POST', '/api/metrics/reset');
    const closedStatsPromise = remoteSample(10);
    await sleep(10200);
    const closedResources = await closedStatsPromise;
    const closedApi = await api('GET', '/api/state');
    const closedProc = await api('GET', '/api/proc');
    report.tests.closedState = {
      wsConnected: closedApi.wsConnected,
      bandwidth: closedApi.metrics,
      resources: closedResources,
      procByComm: closedProc.byComm,
      totalRssMiB: closedProc.totalRssMiB,
    };

    // =========================================================================
    // 2. TTFF (10 repeats: closed -> watching -> first valid beacon painted)
    // =========================================================================
    console.log(`[${LABEL}] 2/8 Measuring TTFF (10 repeats)...`);
    const ttffSamples = [];
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => window.__v1Viewer.setMode('closed'));
      await sleep(300);
      const ms = await page.evaluate(async () => {
        const t0 = performance.now();
        await window.__v1Viewer.setMode('watching');
        await window.__v1Viewer.waitForAnyBeacon(10000);
        return performance.now() - t0;
      });
      ttffSamples.push(ms);
    }
    report.tests.ttff = { samples: ttffSamples.map((v) => Number(v.toFixed(1))), summary: summarizeMs(ttffSamples) };

    // =========================================================================
    // 3. State 2: WATCHING (static bandwidth/CPU + input blocked + Agent active)
    // =========================================================================
    console.log(`[${LABEL}] 3/8 Testing WATCHING state (static bandwidth & input isolation)...`);
    await api('POST', '/api/tab', { tab: 'water' });
    await sleep(600);
    await api('POST', '/api/metrics/reset');
    const watchStaticResPromise = remoteSample(10);
    await sleep(10200);
    const watchStaticResources = await watchStaticResPromise;
    const watchStaticApi = await api('GET', '/api/state');

    // Verify input is blocked during watching mode (click exact #ping-target coordinate)
    const beforeBlockedPing = watchStaticApi.testState.pingCount;
    const pingAnchor = watchStaticApi.testState.anchors.pingBtn;
    const cBox = await getCanvasBox(page);
    await page.mouse.click(cBox.x + (pingAnchor.cx / 1280) * cBox.width, cBox.y + (pingAnchor.cy / 800) * cBox.height);
    await sleep(400);
    const afterBlockedApi = await api('GET', '/api/state');
    const watchInputBlocked = afterBlockedApi.testState.pingCount === beforeBlockedPing;

    report.tests.watchingState = {
      staticBandwidth: watchStaticApi.metrics,
      staticResources: watchStaticResources,
      watchInputBlocked,
      pingBefore: beforeBlockedPing,
      pingAfter: afterBlockedApi.testState.pingCount,
    };

    // =========================================================================
    // 4. State 3: TAKEOVER (aborts Agent immediately) + G2G Click Latency (30x)
    // =========================================================================
    console.log(`[${LABEL}] 4/8 Testing TAKEOVER agent-abort & G2G click latency (30x)...`);
    await api('POST', '/api/agent/start', { intervalMs: 250 });
    await sleep(1200); // let agent run ~4 steps while watching
    const preTakeover = await api('GET', '/api/state');
    await page.evaluate(() => window.__v1Viewer.setMode('takeover'));
    const atTakeover = await api('GET', '/api/state');
    await sleep(1200); // ensure no further agent ticks after takeover
    const postTakeover = await api('GET', '/api/state');
    const agentAbortedCleanly =
      preTakeover.testState.agentCount > 0 &&
      postTakeover.testState.agentCount === atTakeover.testState.agentCount &&
      postTakeover.agent.running === false;

    // Locate #ping-target exact coordinates inside remote viewport by reading page layout via resize-free fixed layout
    // Actually we can measure click G2G cleanly by clicking #ping-target; let's locate its rect from API or DOM
    // Wait: let's click the #ping-target button directly by querying its center from remote DOM? No, let's click where ping button is OR test via clicking tab buttons. Let's read #ping-target exact center via a helper? Better yet, let's check where #ping-target sits by checking ground truth or clicking center of #ping-target!
    // In Tab 1 (1280x800), #ping-target is visible; let's verify first click increments pingCount!
    // Let's find ping button coords safely by scanning known positions or we can click anywhere? Let's test Tab 6 target C (exact center of resize arena) or check water ping-target.
    // Wait: Tab 6 has window.__v1TestState().targets with exact {cx, cy} coordinates for all 5 targets! Let's use Tab 6 target C for 100% deterministic G2G click latency (30x) AND also verify Tab 1 ping!
    await api('POST', '/api/tab', { tab: 'resize' });
    await sleep(500);
    const resizeState = await api('GET', '/api/state');
    const centerTarget = resizeState.testState.targets.find((t) => t.id === 'C');
    const clickBox = await getCanvasBox(page);
    const clickX = clickBox.x + (centerTarget.cx / 1280) * clickBox.width;
    const clickY = clickBox.y + (centerTarget.cy / 800) * clickBox.height;

    const clickG2G = [];
    for (let i = 0; i < 30; i++) {
      const prevSeq = await page.evaluate(() => window.__v1Viewer.readBeacon());
      const t0 = await page.evaluate(() => performance.now());
      await page.mouse.click(clickX, clickY);
      const res = await page.evaluate(
        ({ prev, start }) => window.__v1Viewer.waitForBeaconChange(prev, 4000).then((r) => r.ts - start),
        { prev: prevSeq, start: t0 },
      );
      clickG2G.push(res);
      await sleep(80);
    }
    report.tests.takeoverAndClickG2G = {
      agentTicksBeforeTakeover: preTakeover.testState.agentCount,
      agentTicksAtTakeover: atTakeover.testState.agentCount,
      agentTicksAfter1200ms: postTakeover.testState.agentCount,
      agentAbortedCleanly,
      clickG2GMs: summarizeMs(clickG2G),
      rawClickG2G: clickG2G.map((v) => Number(v.toFixed(1))),
    };

    // =========================================================================
    // 5. Clarity & QR Login + Privacy Pause (Water table, Map, QR)
    // =========================================================================
    console.log(`[${LABEL}] 5/8 Measuring clarity (PSNR/SSIM), QR decode & login privacy gate...`);
    // 5a. Water table clarity
    await api('POST', '/api/tab', { tab: 'water' });
    await sleep(800);
    const waterGt = await getGroundTruthDataUrl();
    const waterClarity = await page.evaluate(
      (ref) => window.__v1Viewer.computePsnrSsimAgainstDataUrl(ref, { x: 40, y: 120, w: 1200, h: 480 }),
      waterGt.dataUrl,
    );
    const waterClientPng = await page.evaluate(() => window.__v1Viewer.captureClientPngDataUrl());
    fs.writeFileSync(path.join(shotsDir, 'water-gt.png'), waterGt.buf);
    if (waterClientPng) saveDataUrlPng(waterClientPng, path.join(shotsDir, 'water-client.png'));

    // 5b. QR login clarity + real jsQR decode + privacy observation block
    await api('POST', '/api/tab', { tab: 'qr' });
    await sleep(900);
    const qrStateBefore = await api('GET', '/api/state');
    const qrGt = await getGroundTruthDataUrl();
    const qrClarity = await page.evaluate(
      (ref) => window.__v1Viewer.computePsnrSsimAgainstDataUrl(ref, { x: 20, y: 120, w: 400, h: 350 }),
      qrGt.dataUrl,
    );
    const qrDecode = await page.evaluate(() => window.__v1Viewer.decodeQrFromClientCanvas());
    const qrClientPng = await page.evaluate(() => window.__v1Viewer.captureClientPngDataUrl());
    fs.writeFileSync(path.join(shotsDir, 'qr-gt.png'), qrGt.buf);
    if (qrClientPng) saveDataUrlPng(qrClientPng, path.join(shotsDir, 'qr-client.png'));

    // Privacy mode check: agent observe must succeed before privacy, fail when privacyPaused=true, succeed again when false
    const obsNormal = await api('POST', '/api/agent/observe');
    await page.evaluate(() => window.__v1Viewer.setPrivacy(true));
    const obsBlocked = await api('POST', '/api/agent/observe');
    await page.evaluate(() => window.__v1Viewer.setPrivacy(false));
    const obsResumed = await api('POST', '/api/agent/observe');

    report.tests.clarityAndQr = {
      waterTable: waterClarity,
      qrRegion: qrClarity,
      qrExpectedToken: qrStateBefore.testState.qrToken,
      qrDecodeResult: qrDecode,
      qrTokenExactMatch: qrDecode.ok && qrDecode.data === qrStateBefore.testState.qrToken,
      privacyGate: {
        normalAllowed: obsNormal.ok === true && obsNormal.blocked === false,
        pausedBlocked: obsBlocked.ok === false && obsBlocked.blocked === true && obsBlocked.reason === 'OBSERVATION_PAUSED',
        resumedAllowed: obsResumed.ok === true && obsResumed.blocked === false,
      },
    };

    // =========================================================================
    // 6. Chinese Input (IME composition, ASCII+Backspace, Clipboard Paste)
    // =========================================================================
    console.log(`[${LABEL}] 6/8 Testing Chinese IME composition & clipboard paste...`);
    await api('POST', '/api/tab', { tab: 'ime' });
    await sleep(600);
    const imeInitState = await api('GET', '/api/state');
    const imeBox = await getCanvasBox(page);
    const imeInputPt = imeInitState.testState.anchors.imeInput;
    const imeTextPt = imeInitState.testState.anchors.imeTextarea;
    // Focus #ime-input via exact DOM center
    await page.mouse.click(imeBox.x + (imeInputPt.cx / 1280) * imeBox.width, imeBox.y + (imeInputPt.cy / 800) * imeBox.height);
    await sleep(250);

    // 6a. Native IME composition test
    const chinesePhrase = '南桥站昨日水位复核6.42米';
    const imeDispatch = await page.evaluate((t) => window.__v1Viewer.triggerImeComposition(t), chinesePhrase);
    await sleep(500);
    const afterIme = await api('GET', '/api/state');
    const nativeImeExact = afterIme.testState.imeInput === chinesePhrase;

    // 6b. Measure G2G key latency (ASCII typing x10)
    const keyG2G = [];
    for (let i = 0; i < 10; i++) {
      const prevSeq = await page.evaluate(() => window.__v1Viewer.readBeacon());
      const t0 = await page.evaluate(() => performance.now());
      await page.keyboard.press('KeyA');
      try {
        const ms = await page.evaluate(
          ({ prev, start }) => window.__v1Viewer.waitForBeaconChange(prev, 3000).then((r) => r.ts - start),
          { prev: prevSeq, start: t0 },
        );
        keyG2G.push(ms);
      } catch {}
      await sleep(80);
    }
    const afterAscii = await api('GET', '/api/state');

    // Focus #ime-textarea via exact DOM center and test Clipboard paste fallback
    await page.mouse.click(imeBox.x + (imeTextPt.cx / 1280) * imeBox.width, imeBox.y + (imeTextPt.cy / 800) * imeBox.height);
    await sleep(250);
    const pastePhrase = '东港闸超警0.15米需加密观测';
    if (ROUTE === 'cdp') {
      await page.evaluate((t) => window.__v1Viewer.triggerCdpPaste(t), pastePhrase);
    } else {
      await page.evaluate((t) => window.__v1Viewer.vncClipboardPaste(t), pastePhrase);
      await sleep(300);
      await page.evaluate(() => window.__v1Viewer.vncSendCtrlV());
    }
    await sleep(600);
    const afterPaste = await api('GET', '/api/state');
    const pasteExact = afterPaste.testState.imeTextarea === pastePhrase;

    report.tests.chineseInput = {
      expectedIme: chinesePhrase,
      actualImeInput: afterIme.testState.imeInput,
      dispatchPath: imeDispatch.sentVia,
      nativeImeExact,
      asciiAfter10Keys: afterAscii.testState.imeInput,
      keyG2GMs: summarizeMs(keyG2G),
      expectedPaste: pastePhrase,
      actualPasteTextarea: afterPaste.testState.imeTextarea,
      pasteExact,
    };

    // =========================================================================
    // 7. Continuous Scroll (200 rows) + Offline MapLibre GL Map Drag & Zoom
    // =========================================================================
    console.log(`[${LABEL}] 7/8 Testing continuous scroll & offline MapLibre GL drag...`);
    // 7a. Scroll
    await api('POST', '/api/tab', { tab: 'scroll' });
    await sleep(600);
    const scrollBox = await getCanvasBox(page);
    await page.mouse.move(scrollBox.x + (500 / 1280) * scrollBox.width, scrollBox.y + (400 / 800) * scrollBox.height);
    await api('POST', '/api/metrics/reset');
    const scrollStatsPromise = remoteSample(10);
    const scrollG2G = [];
    for (let i = 0; i < 30; i++) {
      const prevSeq = await page.evaluate(() => window.__v1Viewer.readBeacon());
      const t0 = await page.evaluate(() => performance.now());
      await page.mouse.wheel(0, i < 15 ? 240 : -240);
      try {
        const ms = await page.evaluate(
          ({ prev, start }) => window.__v1Viewer.waitForBeaconChange(prev, 2500).then((r) => r.ts - start),
          { prev: prevSeq, start: t0 },
        );
        scrollG2G.push(ms);
      } catch {}
      await sleep(220);
    }
    const scrollResources = await scrollStatsPromise;
    const scrollApi = await api('GET', '/api/state');

    // 7b. Offline MapLibre GL Drag
    await api('POST', '/api/tab', { tab: 'map' });
    await sleep(1500); // wait for WebGL SwiftShader initial render
    const mapInitState = await api('GET', '/api/state');
    const mapGt = await getGroundTruthDataUrl();
    const mapClarityStatic = await page.evaluate(
      (ref) => window.__v1Viewer.computePsnrSsimAgainstDataUrl(ref, { x: 40, y: 170, w: 1200, h: 520 }),
      mapGt.dataUrl,
    );
    const mapClientPng = await page.evaluate(() => window.__v1Viewer.captureClientPngDataUrl());
    fs.writeFileSync(path.join(shotsDir, 'map-gt.png'), mapGt.buf);
    if (mapClientPng) saveDataUrlPng(mapClientPng, path.join(shotsDir, 'map-client.png'));

    const mapBox = await getCanvasBox(page);
    const mapCx = mapBox.x + (640 / 1280) * mapBox.width;
    const mapCy = mapBox.y + (430 / 800) * mapBox.height;

    await api('POST', '/api/metrics/reset');
    const mapStatsPromise = remoteSample(12);
    const mapDragG2G = [];
    for (let round = 0; round < 6; round++) {
      const dir = round % 2 === 0 ? 1 : -1;
      await page.mouse.move(mapCx, mapCy);
      await page.mouse.down();
      for (let step = 1; step <= 5; step++) {
        const prevSeq = await page.evaluate(() => window.__v1Viewer.readBeacon());
        const t0 = await page.evaluate(() => performance.now());
        await page.mouse.move(mapCx + dir * step * 35, mapCy + dir * step * 14);
        try {
          const ms = await page.evaluate(
            ({ prev, start }) => window.__v1Viewer.waitForBeaconChange(prev, 2500).then((r) => r.ts - start),
            { prev: prevSeq, start: t0 },
          );
          mapDragG2G.push(ms);
        } catch {}
        await sleep(120);
      }
      await page.mouse.up();
      await sleep(200);
    }
    const mapResources = await mapStatsPromise;
    const mapFinalState = await api('GET', '/api/state');
    const mapProc = await api('GET', '/api/proc');

    report.tests.scrollAndMap = {
      scroll: {
        bandwidth: scrollApi.metrics,
        resources: scrollResources,
        g2gMs: summarizeMs(scrollG2G),
        finalScrollTop: scrollApi.testState.scrollTop,
      },
      map: {
        engine: mapInitState.testState.mapEngine,
        movesBefore: mapInitState.testState.mapMoves,
        movesAfter: mapFinalState.testState.mapMoves,
        centerBefore: mapInitState.testState.mapCenter,
        centerAfter: mapFinalState.testState.mapCenter,
        clarityStatic: mapClarityStatic,
        bandwidth: mapFinalState.metrics,
        resources: mapResources,
        g2gMs: summarizeMs(mapDragG2G),
        procByComm: mapProc.byComm,
      },
    };

    // =========================================================================
    // 8. Three-Column Resize (480x680 / 760x780 / 1120x860) + Reconnect
    // =========================================================================
    console.log(`[${LABEL}] 8/8 Testing three-column resize & disconnect/reconnect...`);
    await api('POST', '/api/tab', { tab: 'resize' });
    await sleep(500);

    const tiers = [
      { name: 'narrow', w: 480, h: 680 },
      { name: 'medium', w: 760, h: 780 },
      { name: 'wide', w: 1120, h: 860 },
    ];
    const resizeResults = [];
    for (const tier of tiers) {
      // Test A: Dynamic remote resize
      const t0 = Date.now();
      const resizeRes = await api('POST', '/api/resize', { width: tier.w, height: tier.h });
      const actualVp = resizeRes.viewport;
      await page.evaluate(
        ({ w, h, rw, rh }) => {
          window.__v1Viewer.setStageSize(w, h, { threeCol: true, vncResize: false, vncScale: true });
          window.__v1Viewer.setRemoteDimsHint(rw, rh);
        },
        { w: tier.w, h: tier.h, rw: actualVp.width, rh: actualVp.height },
      );
      await sleep(700);
      const st = await api('GET', '/api/state');
      const gt = await getGroundTruthDataUrl();
      const roi = { x: 10, y: 120, w: Math.min(440, actualVp.width - 20), h: 240 };
      const clarity = await page.evaluate(
        ({ ref, r }) => window.__v1Viewer.computePsnrSsimAgainstDataUrl(ref, r),
        { ref: gt.dataUrl, r: roi },
      );
      // Click TL, C, BR targets and measure hit accuracy
      const box = await getCanvasBox(page);
      const beforeHits = st.testState.hits.length;
      for (const tid of ['TL', 'C', 'BR']) {
        const tObj = st.testState.targets.find((x) => x.id === tid);
        if (!tObj) continue;
        const clickPx = box.x + (tObj.cx / actualVp.width) * box.width;
        const clickPy = box.y + (tObj.cy / actualVp.height) * box.height;
        await page.mouse.click(clickPx, clickPy);
        await sleep(160);
      }
      const afterSt = await api('GET', '/api/state');
      const newHits = afterSt.testState.hits.slice(beforeHits);
      const clientShot = await page.evaluate(() => window.__v1Viewer.captureClientPngDataUrl());
      if (clientShot) saveDataUrlPng(clientShot, path.join(shotsDir, `resize-${tier.name}.png`));

      resizeResults.push({
        tier: tier.name,
        requested: `${tier.w}x${tier.h}`,
        remoteResizeSupported: resizeRes.ok,
        remoteResizeDetail: resizeRes.detail || 'ok',
        actualRemoteViewport: `${actualVp.width}x${actualVp.height}`,
        resizeElapsedMs: resizeRes.elapsedMs,
        totalSwitchMs: Date.now() - t0,
        clarity,
        hitsRecorded: newHits,
        hitSuccessRate: `${newHits.length}/3`,
      });
    }

    // Restore 1280x800 and test Reconnect (forced WS drop + closed 5s -> reopen)
    await api('POST', '/api/resize', { width: 1280, height: 800 });
    await page.evaluate(() => {
      window.__v1Viewer.setStageSize(1280, 800, { threeCol: false });
      window.__v1Viewer.setRemoteDimsHint(1280, 800);
    });
    await api('POST', '/api/tab', { tab: 'ime' });
    await sleep(500);
    const stateBeforeDrop = await api('GET', '/api/state');

    // 8a. Forced abrupt drop & reconnect (3 repeats)
    const dropReconnectMs = [];
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__v1Viewer.forceDropConnection());
      await sleep(1000);
      const ms = await page.evaluate(async () => {
        const t0 = performance.now();
        window.__v1Viewer.reconnect();
        await window.__v1Viewer.waitForAnyBeacon(10000);
        return performance.now() - t0;
      });
      dropReconnectMs.push(ms);
    }

    // 8b. Close preview for 5s, check zero bytes during close, then reopen & check page state preserved
    await page.evaluate(() => window.__v1Viewer.setMode('closed'));
    await sleep(300);
    await api('POST', '/api/metrics/reset');
    await sleep(5000);
    const duringCloseMetrics = (await api('GET', '/api/state')).metrics;
    const reopenMs = await page.evaluate(async () => {
      const t0 = performance.now();
      await window.__v1Viewer.setMode('watching');
      await window.__v1Viewer.waitForAnyBeacon(10000);
      return performance.now() - t0;
    });
    const stateAfterReopen = await api('GET', '/api/state');

    report.tests.resizeAndReconnect = {
      threeColumnResize: resizeResults,
      abruptDropReconnectMs: summarizeMs(dropReconnectMs),
      closed5sBytesOut: duringCloseMetrics.bytesOut,
      reopenAfter5sMs: Number(reopenMs.toFixed(1)),
      pageStatePreserved:
        stateAfterReopen.testState.imeTextarea === stateBeforeDrop.testState.imeTextarea &&
        stateAfterReopen.testState.activeTab === 'ime',
    };

    // Final cleanup to closed
    await page.evaluate(() => window.__v1Viewer.setMode('closed'));
  } finally {
    await browser.close();
  }

  report.finishedAt = new Date().toISOString();
  const outFile = path.join(OUT_DIR, `single-${LABEL}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(`[${LABEL}] Saved report -> ${outFile}`);
}

run().catch((err) => {
  console.error(`[${LABEL}] FAILED:`, err);
  process.exit(1);
});
