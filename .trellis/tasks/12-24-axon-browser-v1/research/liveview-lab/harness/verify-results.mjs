import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resultsDir = path.resolve(__dirname, '..', 'results');

if (!fs.existsSync(resultsDir)) {
  console.error('Results directory not found:', resultsDir);
  process.exit(1);
}

const files = fs.readdirSync(resultsDir).filter((f) => f.endsWith('.json')).sort();
if (files.length === 0) {
  console.error('No JSON result files found in', resultsDir);
  process.exit(1);
}

const singles = [];
const concurrencies = [];
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(path.join(resultsDir, f), 'utf8'));
  if (f.startsWith('single-')) singles.push({ file: f, data });
  else if (f.startsWith('concurrency-')) concurrencies.push({ file: f, data });
}

console.log(`=== Verified ${singles.length} single-instance reports & ${concurrencies.length} concurrency reports ===\n`);

for (const { file, data } of singles) {
  const t = data.tests;
  console.log(`[SINGLE] ${data.label} (${file})`);
  console.log(`  Closed: ws=${t.closedState.wsConnected}, outKBps=${t.closedState.bandwidth.avgOutKBps}, cpu=${t.closedState.resources.cpuAvgPct}%, mem=${t.closedState.resources.memAvgMiB}MiB`);
  console.log(`  TTFF (ms): p50=${t.ttff.summary.p50}, p95=${t.ttff.summary.p95}, max=${t.ttff.summary.max}`);
  console.log(`  Watching: staticOutKBps=${t.watchingState.staticBandwidth.avgOutKBps}, cpu=${t.watchingState.staticResources.cpuAvgPct}%, mem=${t.watchingState.staticResources.memAvgMiB}MiB, inputBlocked=${t.watchingState.watchInputBlocked}`);
  console.log(`  Takeover: agentAborted=${t.takeoverAndClickG2G.agentAbortedCleanly}, clickG2G p50=${t.takeoverAndClickG2G.clickG2GMs.p50}ms / p95=${t.takeoverAndClickG2G.clickG2GMs.p95}ms`);
  console.log(`  Clarity: water PSNR=${t.clarityAndQr.waterTable.psnr}dB SSIM=${t.clarityAndQr.waterTable.ssim}, QR exact=${t.clarityAndQr.qrTokenExactMatch}, privacy=${JSON.stringify(t.clarityAndQr.privacyGate)}`);
  console.log(`  Chinese: nativeIME=${t.chineseInput.nativeImeExact} ("${t.chineseInput.actualImeInput}"), paste=${t.chineseInput.pasteExact} ("${t.chineseInput.actualPasteTextarea}"), keyG2G p95=${t.chineseInput.keyG2GMs.p95}ms`);
  console.log(`  Scroll: outKBps=${t.scrollAndMap.scroll.bandwidth.avgOutKBps} (peak ${t.scrollAndMap.scroll.bandwidth.peakOutKBps}), cpu=${t.scrollAndMap.scroll.resources.cpuAvgPct}%, g2g p95=${t.scrollAndMap.scroll.g2gMs.p95}ms`);
  console.log(`  Map (${t.scrollAndMap.map.engine}): moves=${t.scrollAndMap.map.movesAfter - t.scrollAndMap.map.movesBefore}, staticSSIM=${t.scrollAndMap.map.clarityStatic.ssim}, outKBps=${t.scrollAndMap.map.bandwidth.avgOutKBps} (peak ${t.scrollAndMap.map.bandwidth.peakOutKBps}), cpu=${t.scrollAndMap.map.resources.cpuAvgPct}% (peak ${t.scrollAndMap.map.resources.cpuPeakPct}%), mem=${t.scrollAndMap.map.resources.memPeakMiB}MiB, g2g p95=${t.scrollAndMap.map.g2gMs.p95}ms`);
  console.log(`  Resize: ${t.resizeAndReconnect.threeColumnResize.map((r) => `${r.tier}(${r.requested}->${r.actualRemoteViewport}, ok=${r.remoteResizeSupported}, hits=${r.hitSuccessRate}, ssim=${r.clarity.ssim})`).join(' | ')}`);
  console.log(`  Reconnect: abrupt p50=${t.resizeAndReconnect.abruptDropReconnectMs.p50}ms, closed5sBytes=${t.resizeAndReconnect.closed5sBytesOut}, reopen=${t.resizeAndReconnect.reopenAfter5sMs}ms, preserved=${t.resizeAndReconnect.pageStatePreserved}\n`);
}

for (const { file, data } of concurrencies) {
  console.log(`[CONCURRENCY] ${data.label} (${file}) guardTripped=${JSON.stringify(data.guardTrippedAt)}`);
  for (const s of data.steps) {
    console.log(`  N=${s.count}: closed(cpu=${s.allClosed.totalCpuAvgPct}%, mem=${s.allClosed.totalMemAvgMiB}MiB, availMin=${s.allClosed.hostMemAvailMinMiB}MiB) | 1act(cpu=${s.oneActiveRestClosed.totalCpuAvgPct}%, mem=${s.oneActiveRestClosed.totalMemAvgMiB}MiB, ttff=${s.oneActiveRestClosed.ttffMs}ms) | allAct(cpu=${s.allActive.totalCpuAvgPct}%/pk${s.allActive.totalCpuPeakPct}%, mem=${s.allActive.totalMemPeakMiB}MiB, outKBps=${s.allActive.totalOutKBps}, clickP95=${s.allActive.loadedClickG2G.p95}ms)`);
  }
  console.log('');
}
