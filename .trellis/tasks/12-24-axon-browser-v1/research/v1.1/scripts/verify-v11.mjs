import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTargetSeqReached, summarizeStepResults } from '../lib/metrics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.resolve(__dirname, '..', 'results');

function loadJson(name) {
  const full = path.join(resultsDir, name);
  assert.ok(fs.existsSync(full), `Missing result file: ${full}`);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function verifyStepwiseAndRecompute(label, summary, steps, timeoutMs = 2500) {
  assert.ok(Array.isArray(steps) && steps.length > 0, `${label}: steps[] must be non-empty`);
  assert.equal(steps.length, summary.totalSteps, `${label}: steps.length !== totalSteps`);

  for (const s of steps) {
    assert.equal(typeof s.step, 'number', `${label}: missing step`);
    assert.equal(typeof s.seqBefore, 'number', `${label}: missing seqBefore`);
    assert.equal(typeof s.targetSeq, 'number', `${label}: missing targetSeq`);
    assert.equal(typeof s.sentAt, 'number', `${label}: missing sentAt`);
    assert.equal(typeof s.timedOut, 'boolean', `${label}: missing timedOut`);
    assert.ok(['completed', 'timeout', 'target_seq_unchanged'].includes(s.status), `${label}: invalid status ${s.status}`);
    assert.ok('paintTs' in s && 'paintedSeq' in s, `${label}: missing paintTs/paintedSeq fields`);

    if (s.seqBefore === s.targetSeq) {
      assert.equal(s.status, 'target_seq_unchanged', `${label} step ${s.step}: unchanged targetSeq must be marked target_seq_unchanged`);
      assert.equal(s.timedOut, true, `${label} step ${s.step}: unchanged targetSeq must count as timedOut`);
      assert.equal(s.latencyMs, null, `${label} step ${s.step}: unchanged targetSeq must have latencyMs=null`);
    } else if (s.status === 'completed') {
      assert.equal(s.timedOut, false, `${label} step ${s.step}: completed must have timedOut=false`);
      assert.equal(typeof s.paintTs, 'number', `${label} step ${s.step}: completed must have numeric paintTs`);
      assert.equal(typeof s.paintedSeq, 'number', `${label} step ${s.step}: completed must have numeric paintedSeq`);
      assert.ok(s.paintTs >= s.sentAt, `${label} step ${s.step}: paintTs < sentAt`);
      assert.ok(
        isTargetSeqReached(s.paintedSeq, s.targetSeq, s.seqBefore),
        `${label} step ${s.step}: paintedSeq=${s.paintedSeq} did not reach targetSeq=${s.targetSeq} from seqBefore=${s.seqBefore}`,
      );
      const diff = Number((s.paintTs - s.sentAt).toFixed(1));
      assert.ok(
        Math.abs(diff - s.latencyMs) <= 0.2,
        `${label} step ${s.step}: latencyMs=${s.latencyMs} does not match paintTs-sentAt=${diff}`,
      );
      assert.ok(s.latencyMs <= timeoutMs, `${label} step ${s.step}: completed latencyMs > timeoutMs`);
    } else {
      assert.equal(s.timedOut, true, `${label} step ${s.step}: timeout status must have timedOut=true`);
      assert.equal(s.latencyMs, null, `${label} step ${s.step}: timeout status must have latencyMs=null`);
    }
  }

  const recomputed = summarizeStepResults(steps, timeoutMs);
  assert.deepEqual(recomputed, summary, `${label}: recomputed summary from steps[] does not match stored summary`);
  return recomputed;
}

console.log('=== Axon Browser V1.1 Results Verification ===\n');

// 1a. Verify preserved Round-1 Exp 1
const exp1R1 = loadJson('exp1-cdp-optimization.json');
assert.equal(exp1R1.experiment, 'V1.1-Exp1-CDP-Baseline-vs-Optimized');
const q80Audit = exp1R1.v1RawDataAudit.v1MapTimeoutAudit.find((x) => x.label === 'cdp-jpeg80');
const q90Audit = exp1R1.v1RawDataAudit.v1MapTimeoutAudit.find((x) => x.label === 'cdp-jpeg90');
assert.equal(q80Audit.recordedSamples, 27);
assert.equal(q80Audit.silentlyDroppedTimeouts, 3);
assert.equal(q90Audit.recordedSamples, 25);
assert.equal(q90Audit.silentlyDroppedTimeouts, 5);

// 1b. Verify Round-2 Stepwise Exp 1 with independent recomputation from raw steps[]
const exp1Sw = loadJson('exp1-cdp-optimization-stepwise.json');
assert.equal(exp1Sw.experiment, 'V1.1-Exp1-CDP-Baseline-vs-Optimized');

const proofRecomp = verifyStepwiseAndRecompute(
  'exp1-stepwise/loopbackProof',
  exp1Sw.v1LoopbackAttributionProof.v11TrueTargetSeqClientPaintMs,
  exp1Sw.v1LoopbackAttributionProof.v11TrueTargetSeqSteps,
);
assert.ok(proofRecomp.completedOnlyMs.p50 > exp1Sw.v1LoopbackAttributionProof.v1NextWsFrameMs.p50);

console.log('[Exp1] V1 Audit & Stepwise Recomputation Verified (Round-1 preserved + Round-2 stepwise):');
console.log(`  V1 Map q80: ${q80Audit.recordedSamples}/${q80Audit.totalDragSteps} (${q80Audit.silentlyDroppedTimeouts} silent timeouts -> corrected P95 ${q80Audit.correctedP95LowerBoundMs})`);
console.log(`  V1 Map q90: ${q90Audit.recordedSamples}/${q90Audit.totalDragSteps} (${q90Audit.silentlyDroppedTimeouts} silent timeouts -> corrected P95 ${q90Audit.correctedP95LowerBoundMs})`);
console.log(`  Loopback Map (stepwise): V1 next-WS-frame P50=${exp1Sw.v1LoopbackAttributionProof.v1NextWsFrameMs.p50}ms vs V1.1 true targetSeq P50=${proofRecomp.completedOnlyMs.p50}ms / P95=${proofRecomp.completedOnlyMs.p95}ms (unchanged=${proofRecomp.targetSeqUnchangedCount})\n`);

let totalVerifiedSteps = exp1Sw.v1LoopbackAttributionProof.v11TrueTargetSeqSteps.length;
let totalUnchangedSteps = proofRecomp.targetSeqUnchangedCount;

for (const net of ['loopback', '3mbps', '10mbps', '100mbps']) {
  const b = exp1Sw.matrix.baseline[net];
  const o = exp1Sw.matrix.optimized[net];
  assert.ok(b && o, `Missing network profile ${net}`);

  for (const [polName, rec] of [['baseline', b], ['optimized', o]]) {
    for (const wl of ['scroll', 'map', 'partialRefresh']) {
      const r = verifyStepwiseAndRecompute(`exp1-stepwise/${polName}/${net}/${wl}`, rec[wl].latency, rec[wl].steps);
      totalVerifiedSteps += rec[wl].steps.length;
      totalUnchangedSteps += r.targetSeqUnchangedCount;
    }
  }

  assert.equal(o.scroll.hdRecovery.triggered, true, `Optimized scroll HD recovery must trigger on ${net}`);
  assert.equal(o.map.hdRecovery.triggered, true, `Optimized map HD recovery must trigger on ${net}`);
  assert.ok(o.scroll.hdRecovery.postHdClarity.ssim > o.scroll.clarityAtMotionEnd.ssim, `Scroll HD SSIM should improve on ${net}`);
  assert.ok(o.map.hdRecovery.postHdClarity.ssim > o.map.clarityAtMotionEnd.ssim, `Map HD SSIM should improve on ${net}`);
  console.log(
    `  [${net.padEnd(8)}] Scroll: base P95=${b.scroll.latency.allWithTimeoutCapMs.p95}ms(to=${b.scroll.latency.timeoutCount}/${b.scroll.latency.totalSteps},unchg=${b.scroll.latency.targetSeqUnchangedCount}) ${b.scroll.avgOutKBps}KB/s | opt P95=${o.scroll.latency.allWithTimeoutCapMs.p95}ms(to=${o.scroll.latency.timeoutCount}/${o.scroll.latency.totalSteps},unchg=${o.scroll.latency.targetSeqUnchangedCount}) ${o.scroll.avgOutKBps}KB/s HD=${o.scroll.hdRecovery.recoveryMs}ms (${o.scroll.clarityAtMotionEnd.ssim}->${o.scroll.hdRecovery.postHdClarity.ssim})`,
  );
  console.log(
    `             Map:    base P95=${b.map.latency.allWithTimeoutCapMs.p95}ms(to=${b.map.latency.timeoutCount}/${b.map.latency.totalSteps},unchg=${b.map.latency.targetSeqUnchangedCount}) ${b.map.avgOutKBps}KB/s | opt P95=${o.map.latency.allWithTimeoutCapMs.p95}ms(to=${o.map.latency.timeoutCount}/${o.map.latency.totalSteps},unchg=${o.map.latency.targetSeqUnchangedCount}) ${o.map.avgOutKBps}KB/s HD=${o.map.hdRecovery.recoveryMs}ms (${o.map.clarityAtMotionEnd.ssim}->${o.map.hdRecovery.postHdClarity.ssim})`,
  );
  console.log(
    `             Partial: base ${b.partialRefresh.avgOutKBps}KB/s (P95=${b.partialRefresh.latency.allWithTimeoutCapMs.p95}ms,to=${b.partialRefresh.latency.timeoutCount}) | opt ${o.partialRefresh.avgOutKBps}KB/s (P95=${o.partialRefresh.latency.allWithTimeoutCapMs.p95}ms,to=${o.partialRefresh.latency.timeoutCount})`,
  );
}
console.log(`  Recomputed & matched ${totalVerifiedSteps} raw step records (total targetSeqUnchanged=${totalUnchangedSteps}).`);
assert.equal(exp1Sw.matrix.optimized['3mbps'].scroll.latency.timeoutCount, 0);
assert.equal(exp1Sw.matrix.optimized['3mbps'].map.latency.timeoutCount, 0);
assert.ok(exp1Sw.matrix.optimized['3mbps'].map.latency.allWithTimeoutCapMs.p95 < exp1Sw.matrix.baseline['3mbps'].map.latency.allWithTimeoutCapMs.p95);
assert.ok(exp1Sw.matrix.optimized['10mbps'].map.latency.allWithTimeoutCapMs.p95 < exp1Sw.matrix.baseline['10mbps'].map.latency.allWithTimeoutCapMs.p95);

// 2. Verify Exp 2
const exp2 = loadJson('exp2-takeover-privacy-lifecycle.json');
assert.equal(exp2.allPassed, true, 'Exp2 must pass all lifecycle cases');
assert.ok(exp2.cases.case23_disconnectAndReconnect.reconnectMs > 0, 'Exp2 reconnectMs must be positive');
console.log('\n[Exp2] Takeover, Privacy & Lifecycle: ALL PASSED');
console.log(`  2.1 Takeover abort + old approval invalidation: commitCount=${exp2.cases.case21_takeoverAndOldApprovalInvalidation.commitCountAfterStale}, humanClicks=${exp2.cases.case21_takeoverAndOldApprovalInvalidation.humanClicksRecorded}`);
console.log(`  2.2 Privacy block + late results rejected: lateReadStatus=${exp2.cases.case22_privacyBlocksAndRejectsLateResults.lateReadStatus}, lateSnapAccepted=${exp2.cases.case22_privacyBlocksAndRejectsLateResults.lateSnapAccepted}, shotStatus=${exp2.cases.case22_privacyBlocksAndRejectsLateResults.steadyScreenshotStatus}`);
console.log(`  2.3 Disconnect/reconnect: reconnectMs=${exp2.cases.case23_disconnectAndReconnect.reconnectMs}ms, privacyPreserved=${exp2.cases.case23_disconnectAndReconnect.privacyPreservedWhileDropped}, domPreserved=${exp2.cases.case23_disconnectAndReconnect.domStatePreserved}`);
console.log(`  2.4 Handback mandatory re-observation: blockedBefore=${exp2.cases.case24_handbackMandatoryReobservation.blockedWithoutReobservation.block}, postActionDispatch=${exp2.cases.case24_handbackMandatoryReobservation.routineExecDetails.dispatch}`);

// 3. Verify Exp 3
const exp3 = loadJson('exp3-r2-tools-managed-browser.json');
assert.equal(exp3.allPassed, true, 'Exp3 must pass all R2 closed-loop checks');
console.log('\n[Exp3] R2 Browser Tools on Managed Browser: ALL PASSED');
console.log(`  water-ops loop: rows=${exp3.results.waterOpsLoop.readBeforeRows}, updated683=${exp3.results.waterOpsLoop.levelUpdatedTo683}, nextPage=${exp3.results.waterOpsLoop.paginatedNextPage}, page2Tail=${exp3.results.waterOpsLoop.page2TailFound}`);
console.log(`  business loop: routineAutoAllow=${exp3.results.businessQueryAndCommitLoop.routineFilterAutoAllowed && exp3.results.businessQueryAndCommitLoop.routineQueryAutoAllowed}, commitRule=${exp3.results.businessQueryAndCommitLoop.commitRuleId}, auditMasked=${exp3.results.businessQueryAndCommitLoop.textInputMaskedInAudit}, liveFrames=${exp3.results.liveViewCoexistence.liveFramesDeliveredDuringR2Loop}`);

// 4. Verify Exp 4 & Exp 4b (standalone inline PDF download & visible render check)
const exp4 = loadJson('exp4-chromium-vs-headless-shell.json');
assert.ok(exp4.engines.full && exp4.engines['headless-shell']);
const exp4b = loadJson('exp4b-inline-pdf-check.json');
assert.equal(exp4b.engines.full.directNavigation.gotoOk, true);
assert.equal(exp4b.engines.full.directNavigation.download.downloadCaptured, false);
assert.equal(exp4b.engines.full.directNavigation.visual.playwrightScreenshot.visiblePdfContentConfirmed, true);
assert.equal(exp4b.engines.full.directNavigation.visual.cdpScreenshot.visiblePdfContentConfirmed, true);
assert.equal(exp4b.engines.full.iframeEmbed.screenshot.visiblePdfContentConfirmed, true);
assert.equal(exp4b.engines['headless-shell'].directNavigation.gotoOk, false);
assert.equal(exp4b.engines['headless-shell'].directNavigation.download.downloadCaptured, true);
assert.equal(exp4b.engines['headless-shell'].directNavigation.download.sha256Match, true);
assert.equal(exp4b.engines['headless-shell'].iframeEmbed.download.downloadCaptured, true);
assert.equal(exp4b.engines['headless-shell'].iframeEmbed.download.sha256Match, true);
assert.equal(exp4b.engines['headless-shell'].iframeEmbed.screenshot.visiblePdfContentConfirmed, false);

console.log('\n[Exp4 & Exp4b] Full Chromium vs chromium-headless-shell + Standalone Inline PDF Verification:');
for (const eng of ['full', 'headless-shell']) {
  const e = exp4.engines[eng];
  assert.equal(e.compatibility.chineseInputAndEditing.realOsSystemIme.status, 'unverified_in_headless_automation');
  console.log(`  [${eng}] Single idle RSS=${e.singleLoad.idle.rssAvgMiB}MiB | scroll RSS=${e.singleLoad.scroll.resources.rssAvgMiB}MiB CPU=${e.singleLoad.scroll.resources.cpuAvgPct}% | map(${e.singleLoad.map.mapEngine}) RSS=${e.singleLoad.map.resources.rssAvgMiB}MiB CPU=${e.singleLoad.map.resources.cpuAvgPct}%`);
  console.log(`         Concurrency: ${e.concurrency.map((c) => `N=${c.count}:idle=${c.allClosed.rssAvgMiB}MiB/act=${c.allActive.rssPeakMiB}MiB(CPU=${c.allActive.cpuAvgPct}%,clickP95=${c.allActive.inst1ClickG2G.allWithTimeoutCapMs.p95}ms)`).join(' | ')}`);
}
console.log(`  [Exp4b PDF] Full direct: visible=${exp4b.engines.full.directNavigation.visual.playwrightScreenshot.visiblePdfContentConfirmed}, qrMatch=${exp4b.engines.full.directNavigation.visual.playwrightScreenshot.qrExactMatch}, redPx=${exp4b.engines.full.directNavigation.visual.playwrightScreenshot.redPixels}, bluePx=${exp4b.engines.full.directNavigation.visual.playwrightScreenshot.bluePixels}, dl=${exp4b.engines.full.directNavigation.download.downloadCaptured}`);
console.log(`  [Exp4b PDF] Full iframe: visible=${exp4b.engines.full.iframeEmbed.screenshot.visiblePdfContentConfirmed}, qrMatch=${exp4b.engines.full.iframeEmbed.screenshot.qrExactMatch}, dl=${exp4b.engines.full.iframeEmbed.download.downloadCaptured}`);
console.log(`  [Exp4b PDF] Shell direct: gotoOk=${exp4b.engines['headless-shell'].directNavigation.gotoOk}, dl=${exp4b.engines['headless-shell'].directNavigation.download.downloadCaptured}, bytes=${exp4b.engines['headless-shell'].directNavigation.download.savedBytes}, sha256Match=${exp4b.engines['headless-shell'].directNavigation.download.sha256Match}`);
console.log(`  [Exp4b PDF] Shell iframe: dl=${exp4b.engines['headless-shell'].iframeEmbed.download.downloadCaptured}, sha256Match=${exp4b.engines['headless-shell'].iframeEmbed.download.sha256Match}, iframeVisible=${exp4b.engines['headless-shell'].iframeEmbed.screenshot.visiblePdfContentConfirmed}`);

console.log('\nALL V1.1 ASSERTIONS & STEPWISE RECOMPUTATIONS PASSED.');
