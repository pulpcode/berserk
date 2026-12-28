import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BrowserRead } from '../../../../../../apps/axon/src/pi/browser-read.ts';
import { BrowserSnapshot } from '../../../../../../apps/axon/src/pi/browser-snapshot.ts';
import { browserActionTools } from '../../../../../../apps/axon/src/pi/browser-actions.ts';
import { ApprovalEngine, SessionApprovalStore } from '../../../../../../apps/axon/src/pi/approval-engine.ts';
import type { ConfirmationInteraction } from '../../../../../../apps/axon/src/contracts/interactions.ts';
import { extractPage } from '../../../../../../apps/axon/extension/extract.js';
import { snapshots } from '../../../../../../apps/axon/extension/snapshot.js';
import { browserActions } from '../../../../../../apps/axon/extension/actions.js';
import { observationDriver } from '../../../../../../apps/axon/scripts/companion-observe.js';
import { inputDriver } from '../../../../../../apps/axon/scripts/companion-input.js';
import { loadAxonPackage, loadLabPackage, v11Root } from '../lib/assets.mjs';
import { startManagedCdpServer } from '../lib/cdp-server-v11.mjs';
import { sleep } from '../lib/metrics.mjs';

const puppeteer = loadAxonPackage('puppeteer-core');
const { chromium } = loadLabPackage('playwright-core');
const OUT_FILE = path.join(v11Root, 'results', 'exp2-takeover-privacy-lifecycle.json');

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

const LIFECYCLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Axon V1.1 接管与隐私生命周期验证页</title>
<style>
  body { margin:0; font-family:"PingFang SC","Noto Sans CJK SC",system-ui,sans-serif; background:#f4f7f6; color:#172b26; }
  #v1-beacon { position:fixed; left:0; top:0; width:100px; height:20px; display:flex; z-index:9999; background:#000; }
  #v1-beacon .bit { width:10px; height:20px; flex:0 0 10px; }
  main { padding:36px 28px; max-width:960px; }
  .card { background:#fff; border:1px solid #d2deda; border-radius:10px; padding:16px; margin-bottom:16px; }
  button { padding:8px 14px; border-radius:6px; border:1px solid #155c4e; background:#155c4e; color:#fff; cursor:pointer; margin-right:8px; }
  input { padding:8px 10px; border:1px solid #9db4ac; border-radius:6px; width:300px; font-size:14px; }
  table { width:100%; border-collapse:collapse; margin-top:10px; }
  th, td { border-bottom:1px solid #e1eae7; padding:8px; text-align:left; }
</style>
</head>
<body>
<div id="v1-beacon"></div>
<main>
  <h1>南桥闸门值班调度台（V1.1 生命周期靶场）</h1>
  <div class="card">
    <p>当前时次：<time id="slot-time">14:00</time> · Agent步数：<span id="agent-count">0</span> · 提交次数：<span id="commit-count">0</span> · 人工点击：<span id="human-clicks">0</span></p>
    <button id="agent-btn" type="button">查询下一时次</button>
    <button id="human-btn" type="button">人工核验按钮</button>
    <table>
      <thead><tr><th>站点</th><th>水位(m)</th><th>状态</th></tr></thead>
      <tbody>
        <tr><td>南桥主站</td><td id="level-val">6.42</td><td>正常</td></tr>
        <tr><td>东港分站</td><td>5.75</td><td>超警</td></tr>
      </tbody>
    </table>
  </div>
  <div class="card">
    <form id="dispatch-form">
      <label>调度备注：<input id="remark-input" type="text" placeholder="请输入中文备注" /></label>
      <button id="commit-btn" type="submit">提交保存调度令</button>
    </form>
  </div>
  <div class="card">
    <h2>敏感登录区</h2>
    <label>账号：<input id="login-user" type="text" autocomplete="username" /></label>
    <label>动态口令：<input id="login-pass" type="password" autocomplete="current-password" /></label>
    <p id="secret-banner">敏感内部令牌：TOKEN-PRIVACY-9981</p>
  </div>
</main>
<script>
  const state = { seq: 1, agentCount: 0, commitCount: 0, humanClicks: 0, remark: '', loginPass: '', slot: '14:00' };
  const beacon = document.getElementById('v1-beacon');
  const bits = [];
  for (let i = 0; i < 10; i++) { const d = document.createElement('div'); d.className = 'bit'; beacon.appendChild(d); bits.push(d); }
  function renderBeacon() {
    bits[0].style.background = '#fff'; bits[1].style.background = '#000';
    for (let b = 0; b < 8; b++) bits[2 + b].style.background = ((state.seq >> (7 - b)) & 1) ? '#fff' : '#000';
    document.documentElement.dataset.v1Seq = String(state.seq);
  }
  function bump() { state.seq = (state.seq % 254) + 1; renderBeacon(); }

  document.getElementById('agent-btn').addEventListener('click', () => {
    state.agentCount += 1;
    state.slot = state.agentCount % 2 === 1 ? '15:00' : '14:00';
    document.getElementById('agent-count').textContent = String(state.agentCount);
    document.getElementById('slot-time').textContent = state.slot;
    document.getElementById('level-val').textContent = (6.42 + state.agentCount * 0.05).toFixed(2);
    bump();
  });
  document.getElementById('human-btn').addEventListener('click', () => {
    state.humanClicks += 1;
    document.getElementById('human-clicks').textContent = String(state.humanClicks);
    bump();
  });
  document.getElementById('dispatch-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.commitCount += 1;
    document.getElementById('commit-count').textContent = String(state.commitCount);
    bump();
  });
  document.getElementById('remark-input').addEventListener('input', (e) => {
    state.remark = e.target.value;
    bump();
  });
  document.getElementById('login-pass').addEventListener('input', (e) => {
    state.loginPass = e.target.value;
    bump();
  });
  function center(sel) {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
  }
  window.__v1TestState = () => ({
    ...state,
    anchors: {
      humanBtn: center('#human-btn'),
      remarkInput: center('#remark-input'),
      loginPass: center('#login-pass'),
    },
  });
  renderBeacon();
</script>
</body>
</html>`;

async function main() {
  const debugPort = await getFreePort();
  let activeTurnAbort = new AbortController();
  let activeSnapshot: BrowserSnapshot | null = null;
  let activeRead: BrowserRead | null = null;
  let hostPrivacyPaused = false;
  let hostTakeoverActive = false;
  const lifecycleEvents: Array<{ event: string; ts: number; detail?: unknown }> = [];

  function revokeActiveTurn(reason: string) {
    lifecycleEvents.push({ event: `revoke:${reason}`, ts: Date.now() });
    activeRead?.invalidate(true);
    activeSnapshot?.close('stopped');
    if (!activeTurnAbort.signal.aborted) {
      activeTurnAbort.abort(new Error(reason));
    }
  }

  const srv = await startManagedCdpServer({
    policy: 'optimized',
    engine: 'full',
    remoteDebuggingPort: debugPort,
    extraStaticHandler: async (_req, res, urlObj) => {
      if (urlObj.pathname === '/v11-lifecycle.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(LIFECYCLE_HTML);
        return true;
      }
      return false;
    },
    hooks: {
      onTakeover: ({ epoch }) => {
        hostTakeoverActive = true;
        lifecycleEvents.push({ event: 'takeover', ts: Date.now(), detail: { epoch } });
        revokeActiveTurn('TAKEOVER_ACTIVE');
      },
      onHandback: ({ epoch }) => {
        hostTakeoverActive = false;
        lifecycleEvents.push({ event: 'handback', ts: Date.now(), detail: { epoch } });
      },
      onPrivacyChange: ({ paused, epoch }) => {
        hostPrivacyPaused = paused;
        lifecycleEvents.push({ event: 'privacy_change', ts: Date.now(), detail: { paused, epoch } });
        if (paused) {
          revokeActiveTurn('OBSERVATION_PAUSED');
        }
      },
      onDisconnect: ({ epoch, mode, privacyPaused }) => {
        lifecycleEvents.push({ event: 'ws_disconnect', ts: Date.now(), detail: { epoch, mode, privacyPaused } });
      },
    },
  });

  const pupBrowser = await puppeteer.connect({ browserWSEndpoint: srv.browserWsEndpoint, defaultViewport: null });
  const clientBrowser = await chromium.launch({ headless: true, channel: 'chromium' });

  const report: Record<string, unknown> = {
    experiment: 'V1.1-Exp2-Takeover-Privacy-Lifecycle',
    startedAt: new Date().toISOString(),
    cases: {},
  };

  try {
    await srv.page.goto(`${srv.baseUrl}/v11-lifecycle.html`, { waitUntil: 'networkidle' });
    const pupPages = await pupBrowser.pages();
    const pupPage = pupPages.find((p) => p.url().includes('/v11-lifecycle.html'))!;
    if (!pupPage) throw new Error('Puppeteer failed to find managed lifecycle page');

    const clientCtx = await clientBrowser.newContext({ viewport: { width: 1400, height: 920 } });
    const viewerPage = await clientCtx.newPage();
    await viewerPage.goto(`${srv.baseUrl}/client/index.html`, { waitUntil: 'networkidle' });
    // Real Playwright click on Watching button
    await viewerPage.click('#btn-watching');
    await viewerPage.evaluate(() => window.__v11Viewer.waitForAnyBeacon(8000));

    // Helper: create a turn-scoped R2 tool stack bound to managed browser via puppeteer-core
    function createTurnStack(reviewerFn: (item: ConfirmationInteraction, signal?: AbortSignal) => Promise<ConfirmationInteraction>) {
      activeTurnAbort = new AbortController();
      const signal = activeTurnAbort.signal;
      const readId = randomUUID();
      const reader = new BrowserRead(readId, signal);
      const snapshot = new BrowserSnapshot(signal);
      activeRead = reader;
      activeSnapshot = snapshot;

      const authorize = () => {
        if (hostPrivacyPaused) throw new Error('OBSERVATION_PAUSED');
        if (hostTakeoverActive) throw new Error('TAKEOVER_ACTIVE');
        signal.throwIfAborted();
      };

      const driver = { ...observationDriver(pupPage, signal), ...inputDriver(pupPage, signal) };
      const observer = snapshots(driver, signal);
      const actions = browserActions(observer, driver, async () => { authorize(); }, signal, undefined);
      const readTool = reader.tool(authorize);
      const snapTool = snapshot.tool(authorize);
      const actionTools = browserActionTools(snapshot, srv.baseUrl, authorize, (pending) => reader.invalidate(pending));
      const engine = new ApprovalEngine({
        mode: 'auto',
        store: new SessionApprovalStore(),
        reviewer: { review: reviewerFn },
        authorize,
      });

      // Pump snapshot/action jobs from BrowserSnapshot rendezvous to Puppeteer driver
      let pumping = true;
      const pump = async () => {
        while (pumping && !signal.aborted && !snapshot.stopped) {
          const job = snapshot.take();
          if (job) {
            try {
              authorize();
              let text: string;
              if (!job.operation) {
                text = await observer.observe(job.scope);
              } else if (job.operation.phase === 'prepare') {
                text = JSON.stringify(await actions.prepare(job.operation.command));
              } else if (job.operation.phase === 'execute') {
                text = JSON.stringify(await actions.execute(job.operation.token as string, job.operation.upload));
              } else {
                throw new Error('unknown_op');
              }
              snapshot.complete(job.id, text);
            } catch {
              snapshot.close('stopped');
            }
          }
          await sleep(15);
        }
      };
      const pumpPromise = pump();

      return {
        signal,
        readId,
        reader,
        snapshot,
        observer,
        actions,
        readTool,
        snapTool,
        actionTools,
        engine,
        stopPump: async () => {
          pumping = false;
          await pumpPromise;
        },
      };
    }

    // =========================================================================
    // Case 2.1: Takeover aborts in-flight agent/read & invalidates old pending approval
    // =========================================================================
    console.log('[Exp2] Case 2.1: Takeover + in-flight abort + old approval invalidation...');
    let pendingApprovalItem: ConfirmationInteraction | null = null;
    let resolvePendingApproval!: (item: ConfirmationInteraction) => void;
    const turn1 = createTurnStack(
      (item, signal) =>
        new Promise((resolve, reject) => {
          pendingApprovalItem = item;
          resolvePendingApproval = resolve;
          signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
        }),
    );

    // Start background agent ticking while in watching mode
    await fetch(`${srv.baseUrl}/api/agent/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intervalMs: 180 }),
    });
    await sleep(600);
    const agentBeforeTakeover = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.agentCount;

    // Agent runs real R2 browser_snapshot to get commit button ref
    const snap1Res = await turn1.snapTool.execute('snap-1', {}, turn1.signal, undefined, {} as never);
    const snap1Text = (snap1Res.content[0] as { text: string }).text;
    const commitMatch = snap1Text.match(/(e\d+)\s+提交保存调度令/);
    if (!commitMatch) throw new Error(`Commit button ref not found in snapshot:\n${snap1Text}`);
    const commitRef = commitMatch[1];

    const clickTool1 = turn1.actionTools.find((t) => t.name === 'browser_click')!;
    const auditLogs1: unknown[] = [];
    // Trigger commit action -> ApprovalEngine prepares plan & pauses on reviewer.review()
    const evalSettled = turn1.engine.evaluate(
      clickTool1,
      { toolCallId: 'call-commit-old', args: { ref: commitRef }, rawArgs: { ref: commitRef } },
      {
        workspaceId: 'w1',
        sessionId: 's1',
        seatId: 'seat1',
        requestId: 'req1',
        origin: { kind: 'main' },
        authorize: () => { if (hostTakeoverActive || hostPrivacyPaused) throw new Error('REVOKED'); },
        record: (d) => auditLogs1.push(d),
      },
      turn1.signal,
    ).then((v) => ({ ok: true as const, value: v }), (e) => ({ ok: false as const, error: String(e) }));
    // Wait until pendingApprovalItem is open
    for (let i = 0; i < 60 && !pendingApprovalItem; i++) await sleep(20);
    if (!pendingApprovalItem) throw new Error('Expected ApprovalEngine to pause for commit confirmation');

    // Also start an in-flight browser_read waiting for worker response
    const inFlightReadSettled = turn1.readTool
      .execute('read-inflight', {}, turn1.signal, undefined, {} as never)
      .then((v) => ({ ok: true as const, value: v }), (e) => ({ ok: false as const, error: String(e) }));
    await sleep(40);
    const readExchangeStateBefore = turn1.reader.exchange({ browserReadId: turn1.readId });

    // Real Playwright human click on "人工接管" button in Live View toolbar!
    await viewerPage.click('#btn-takeover');
    await sleep(150);

    // Check 1: pending approval aborted
    const evalOutcome = await evalSettled;
    const evalError = evalOutcome.ok ? null : evalOutcome.error;

    // Check 2: even if a stale UI tries to resolve old approval & invoke execute()
    resolvePendingApproval({ ...pendingApprovalItem, status: 'approved', approvedScope: 'once' });
    let staleExecuteError: string | null = null;
    try {
      await clickTool1.execute('call-commit-old', { ref: commitRef }, undefined, undefined, {} as never);
    } catch (e) {
      staleExecuteError = String(e);
    }

    // Check 3: in-flight read aborted
    const readOutcome = await inFlightReadSettled;
    const inFlightReadError = readOutcome.ok ? null : readOutcome.error;

    // Check 4: agent ticks stopped cleanly
    const agentAtTakeover = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.agentCount;
    await sleep(600);
    const agentAfter600ms = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.agentCount;
    const commitCountAfterStale = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.commitCount;

    // Check 5: real Playwright human click & Chinese input on Live View Canvas during takeover
    const stTakeover = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState;
    const cBox = (await viewerPage.locator('#cdp-canvas').boundingBox())!;
    const hb = stTakeover.anchors.humanBtn;
    await viewerPage.mouse.click(cBox.x + (hb.cx / 1280) * cBox.width, cBox.y + (hb.cy / 800) * cBox.height);
    await sleep(150);
    const ri = stTakeover.anchors.remarkInput;
    await viewerPage.mouse.click(cBox.x + (ri.cx / 1280) * cBox.width, cBox.y + (ri.cy / 800) * cBox.height);
    await sleep(120);
    const humanNote = '人工接管核对完成6.42m';
    await viewerPage.evaluate((txt) => window.__v11Viewer.triggerImeComposition(txt), humanNote);
    await sleep(300);
    const afterHumanEdit = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState;
    await turn1.stopPump();

    report.cases = {
      ...(report.cases as object),
      case21_takeoverAndOldApprovalInvalidation: {
        pass:
          agentBeforeTakeover > 0 &&
          agentAfter600ms === agentAtTakeover &&
          readExchangeStateBefore.state === 'read' &&
          Boolean(evalError) &&
          Boolean(staleExecuteError) &&
          Boolean(inFlightReadError) &&
          commitCountAfterStale === 0 &&
          afterHumanEdit.humanClicks === 1 &&
          afterHumanEdit.remark === humanNote,
        agentBeforeTakeover,
        agentAtTakeover,
        agentAfter600ms,
        commitRef,
        pendingApprovalTitle: pendingApprovalItem.action.title,
        pendingApprovalAbortedError: evalError,
        staleExecuteRejectedError: staleExecuteError,
        inFlightReadAbortedError: inFlightReadError,
        commitCountAfterStale,
        humanClicksRecorded: afterHumanEdit.humanClicks,
        humanRemarkRecorded: afterHumanEdit.remark,
      },
    };

    // =========================================================================
    // Case 2.2: Privacy mode blocks read/screenshot/snapshot AND rejects late results
    // =========================================================================
    console.log('[Exp2] Case 2.2: Privacy pause blocks read/snapshot/screenshot & rejects late results...');
    // Switch back to watching so a new agent turn can start, then race privacy pause against in-flight read + snapshot
    await viewerPage.click('#btn-watching');
    await sleep(200);

    // Create manual-pumped BrowserRead + BrowserSnapshot to deterministically inject late results AFTER privacy toggle!
    activeTurnAbort = new AbortController();
    const raceSignal = activeTurnAbort.signal;
    const raceReadId = randomUUID();
    const raceReader = new BrowserRead(raceReadId, raceSignal);
    const raceSnapshot = new BrowserSnapshot(raceSignal);
    activeRead = raceReader;
    activeSnapshot = raceSnapshot;

    const raceAuth = () => {
      if (hostPrivacyPaused) throw new Error('OBSERVATION_PAUSED');
      if (hostTakeoverActive) throw new Error('TAKEOVER_ACTIVE');
      raceSignal.throwIfAborted();
    };
    const raceReadSettled = raceReader
      .tool(raceAuth)
      .execute('race-read', {}, raceSignal, undefined, {} as never)
      .then((v) => ({ ok: true as const, value: v }), (e) => ({ ok: false as const, error: String(e) }));
    const raceSnapSettled = raceSnapshot
      .tool(raceAuth)
      .execute('race-snap', {}, raceSignal, undefined, {} as never)
      .then((v) => ({ ok: true as const, value: v }), (e) => ({ ok: false as const, error: String(e) }));
    await sleep(30);

    // Worker claims both jobs BEFORE privacy is enabled
    const claimedRead = raceReader.exchange({ browserReadId: raceReadId });
    const claimedSnapJob = raceSnapshot.take();
    if (claimedRead.state !== 'read' || !claimedSnapJob) {
      throw new Error('Failed to stage in-flight read/snapshot jobs before privacy toggle');
    }

    // Worker extracts sensitive payload from page (simulating in-flight extraction finishing late)
    const lateExtractedPayload = await pupPage.evaluate(extractPage, { scope: 'document', page: 1 });

    // Human clicks Privacy Pause button via real Playwright BEFORE late results arrive!
    await viewerPage.click('#btn-privacy');
    await sleep(150);

    // Now delayed worker attempts to deliver late read & snapshot results!
    let lateReadRejected = false;
    let lateReadStatus: number | null = null;
    try {
      raceReader.exchange({ browserReadId: raceReadId, result: lateExtractedPayload });
    } catch (e: unknown) {
      lateReadRejected = true;
      lateReadStatus = (e as { statusCode?: number })?.statusCode ?? null;
    }
    const lateSnapAccepted = raceSnapshot.complete(claimedSnapJob.id, 's99 late-leaked-controls');

    const raceReadRes = await raceReadSettled;
    const raceReadRejectedMsg = raceReadRes.ok ? null : raceReadRes.error;
    const raceSnapRes = await raceSnapSettled;
    const raceSnapRejectedMsg = raceSnapRes.ok ? null : raceSnapRes.error;

    // Steady-state hard block on model observe + model screenshot + new tool calls during privacy
    const obsRes = await fetch(`${srv.baseUrl}/api/agent/observe`, { method: 'POST' });
    const obsJson = await obsRes.json();
    const shotRes = await fetch(`${srv.baseUrl}/api/agent/screenshot`, { method: 'POST' });
    const shotJson = await shotRes.json();

    // Human enters takeover while privacyPaused remains ON and types password into Live View Canvas
    await viewerPage.click('#btn-takeover');
    await sleep(150);
    const lp = stTakeover.anchors.loginPass;
    await viewerPage.mouse.click(cBox.x + (lp.cx / 1280) * cBox.width, cBox.y + (lp.cy / 800) * cBox.height);
    await sleep(120);
    await viewerPage.evaluate(() => window.__v11Viewer.triggerImeComposition('Secret#2026'));
    await sleep(250);
    const passAfterHuman = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.loginPass;

    report.cases = {
      ...(report.cases as object),
      case22_privacyBlocksAndRejectsLateResults: {
        pass:
          lateReadRejected &&
          lateSnapAccepted === false &&
          Boolean(raceReadRejectedMsg) &&
          Boolean(raceSnapRejectedMsg) &&
          obsRes.status === 403 &&
          obsJson.reason === 'OBSERVATION_PAUSED' &&
          shotRes.status === 403 &&
          shotJson.reason === 'OBSERVATION_PAUSED' &&
          shotJson.bytes === undefined &&
          passAfterHuman === 'Secret#2026',
        lateExtractedContainsSensitiveToken: JSON.stringify(lateExtractedPayload).includes('TOKEN-PRIVACY-9981'),
        lateReadRejected,
        lateReadStatus,
        lateSnapAccepted,
        raceReadRejectedMsg,
        raceSnapRejectedMsg,
        steadyObserveStatus: obsRes.status,
        steadyObserveBody: obsJson,
        steadyScreenshotStatus: shotRes.status,
        steadyScreenshotBody: shotJson,
        humanCanStillTypePasswordInLiveView: passAfterHuman === 'Secret#2026',
      },
    };

    // =========================================================================
    // Case 2.3: Abrupt Disconnect & Reconnect (state & privacy lock preserved)
    // =========================================================================
    console.log('[Exp2] Case 2.3: Disconnect & reconnect preserving privacy lock & DOM state...');
    await viewerPage.evaluate(() => window.__v11Viewer.forceDropConnection());
    await sleep(300);
    const stateWhileDisconnected = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    const shotWhileDisconnected = await fetch(`${srv.baseUrl}/api/agent/screenshot`, { method: 'POST' });

    const reconnectStart = await viewerPage.evaluate(() => window.__v11Viewer.now());
    await viewerPage.evaluate(() => window.__v11Viewer.reconnect());
    const reconnFrame = await viewerPage.evaluate((s) => window.__v11Viewer.waitForAnyBeacon(6000, s), reconnectStart);
    const reconnectMs = reconnFrame.ok ? Number((reconnFrame.entry.paintTs - reconnectStart).toFixed(1)) : null;
    const stateAfterReconnect = await (await fetch(`${srv.baseUrl}/api/state`)).json();

    report.cases = {
      ...(report.cases as object),
      case23_disconnectAndReconnect: {
        pass:
          stateWhileDisconnected.wsConnected === false &&
          stateWhileDisconnected.screencastActive === false &&
          stateWhileDisconnected.privacyPaused === true &&
          shotWhileDisconnected.status === 403 &&
          reconnFrame.ok === true &&
          stateAfterReconnect.wsConnected === true &&
          stateAfterReconnect.testState.remark === humanNote &&
          stateAfterReconnect.testState.loginPass === 'Secret#2026',
        wsConnectedWhileDropped: stateWhileDisconnected.wsConnected,
        screencastActiveWhileDropped: stateWhileDisconnected.screencastActive,
        privacyPreservedWhileDropped: stateWhileDisconnected.privacyPaused,
        modelScreenshotBlockedWhileDropped: shotWhileDisconnected.status === 403,
        reconnectMs,
        domStatePreserved:
          stateAfterReconnect.testState.remark === humanNote &&
          stateAfterReconnect.testState.loginPass === 'Secret#2026',
      },
    };

    // =========================================================================
    // Case 2.4: Handback requires mandatory fresh re-observation before acting
    // =========================================================================
    console.log('[Exp2] Case 2.4: Handback & mandatory re-observation...');
    // Human disables privacy pause and hands back to watching via real Playwright clicks
    await viewerPage.click('#btn-privacy');
    await sleep(120);
    await viewerPage.click('#btn-watching');
    await sleep(200);

    const turnPostHandback = createTurnStack(async (item) => ({
      ...item,
      status: 'approved',
      approvedScope: 'once',
    }));

    const postClickTool = turnPostHandback.actionTools.find((t) => t.name === 'browser_click')!;
    // Attempt 1: Try acting with old pre-takeover ref BEFORE fresh browser_snapshot
    const blockedBeforeReobserve = await turnPostHandback.engine.evaluate(
      postClickTool,
      { toolCallId: 'call-before-reobserve', args: { ref: commitRef }, rawArgs: { ref: commitRef } },
      {
        workspaceId: 'w1',
        sessionId: 's1',
        seatId: 'seat1',
        requestId: 'req2',
        origin: { kind: 'main' },
        authorize: () => {},
        record: () => {},
      },
      turnPostHandback.signal,
    );

    // Attempt 2: Fresh browser_snapshot AFTER handback
    const snap2Res = await turnPostHandback.snapTool.execute('snap-post-handback', {}, turnPostHandback.signal, undefined, {} as never);
    const snap2Text = (snap2Res.content[0] as { text: string }).text;
    const routineMatch = snap2Text.match(/(e\d+)\s+查询下一时次/);
    if (!routineMatch) throw new Error(`Routine query button ref not found in post-handback snapshot:\n${snap2Text}`);
    const routineRef = routineMatch[1];

    // Execute routine action with fresh post-handback ref (auto-allowed by ApprovalEngine!)
    const evalRoutine = await turnPostHandback.engine.evaluate(
      postClickTool,
      { toolCallId: 'call-after-reobserve', args: { ref: routineRef }, rawArgs: { ref: routineRef } },
      {
        workspaceId: 'w1',
        sessionId: 's1',
        seatId: 'seat1',
        requestId: 'req2',
        origin: { kind: 'main' },
        authorize: () => {},
        record: () => {},
      },
      turnPostHandback.signal,
    );
    const agentCountBeforePostAction = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.agentCount;
    const execRoutine = await postClickTool.execute('call-after-reobserve', { ref: routineRef }, turnPostHandback.signal, undefined, {} as never);
    const agentCountAfterPostAction = (await (await fetch(`${srv.baseUrl}/api/state`)).json()).testState.agentCount;
    await turnPostHandback.stopPump();

    report.cases = {
      ...(report.cases as object),
      case24_handbackMandatoryReobservation: {
        pass:
          Boolean(blockedBeforeReobserve?.block) &&
          snap2Text.startsWith('s1') &&
          snap2Text.includes('敏感字段已省略') &&
          evalRoutine === undefined &&
          (execRoutine.details as { dispatch?: string })?.dispatch === 'sent' &&
          agentCountAfterPostAction === agentCountBeforePostAction + 1,
        blockedWithoutReobservation: blockedBeforeReobserve,
        freshSnapshotHeader: snap2Text.split('\n')[0],
        freshSnapshotOmittedPassword: snap2Text.includes('敏感字段已省略'),
        routineRefAfterHandback: routineRef,
        routineAutoAllowed: evalRoutine === undefined,
        routineExecDetails: execRoutine.details,
        agentCountBeforePostAction,
        agentCountAfterPostAction,
      },
    };

    await viewerPage.click('#btn-closed');
    await clientCtx.close();
  } finally {
    await clientBrowser.close().catch(() => {});
    await pupBrowser.disconnect().catch(() => {});
    await srv.close();
  }

  report.lifecycleEvents = lifecycleEvents;
  report.allPassed = Object.values(report.cases as Record<string, { pass: boolean }>).every((c) => c.pass);
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2));
  console.log(`[Exp2] allPassed=${report.allPassed} -> ${OUT_FILE}`);
  process.exit(report.allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error('[Exp2] FAILED:', err);
  process.exit(1);
});
