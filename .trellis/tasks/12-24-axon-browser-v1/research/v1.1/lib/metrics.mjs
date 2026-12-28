import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return Number(s[idx].toFixed(1));
}

export function summarizeNumbers(arr) {
  if (!arr.length) return { count: 0, min: null, p50: null, p95: null, max: null, avg: null };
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

/**
 * Summarize step latencies WITHOUT silently dropping timeouts or unchanged targetSeq steps.
 * Reports both completed-only stats and timeout-penalized stats (counting timeouts & unchanged steps at timeoutMs).
 */
export function summarizeStepResults(steps, timeoutMs) {
  const completed = steps
    .filter((s) => s.status === 'completed' && !s.timedOut && typeof s.latencyMs === 'number')
    .map((s) => s.latencyMs);
  const targetSeqUnchangedCount = steps.filter((s) => s.status === 'target_seq_unchanged').length;
  const timeoutCount = steps.length - completed.length;
  const allPenalized = steps.map((s) =>
    s.status === 'completed' && !s.timedOut && typeof s.latencyMs === 'number' ? s.latencyMs : timeoutMs,
  );
  return {
    totalSteps: steps.length,
    completedCount: completed.length,
    timeoutCount,
    targetSeqUnchangedCount,
    timeoutRatePct: steps.length ? Number(((timeoutCount / steps.length) * 100).toFixed(1)) : 0,
    timeoutThresholdMs: timeoutMs,
    completedOnlyMs: summarizeNumbers(completed),
    allWithTimeoutCapMs: summarizeNumbers(allPenalized),
  };
}

/**
 * Beacon sequence values cycle 1..254 (mod 254).
 * Returns forward circular distance from `a` to `b` in [0..253].
 */
export function seqForwardDist(a, b) {
  if (a == null || b == null) return -1;
  return (b - a + 254) % 254;
}

/**
 * Returns true if `paintedSeq` has reached or passed `targetSeq`,
 * given that the step started from `seqBefore` (all in 1..254).
 */
export function isTargetSeqReached(paintedSeq, targetSeq, seqBefore) {
  if (paintedSeq == null || targetSeq == null || seqBefore == null) return false;
  const need = seqForwardDist(seqBefore, targetSeq);
  if (need === 0) return paintedSeq === targetSeq;
  const got = seqForwardDist(seqBefore, paintedSeq);
  // Allow reasonable forward progress window (< 180) so stale older frames before seqBefore don't wrap-match
  return got >= need && got < 180;
}

/**
 * Collect RSS (MiB) and CPU (%) for a set of root PIDs and ALL their descendant processes.
 * Works on macOS (BSD ps) and Linux (procps).
 */
export async function sampleProcessTrees(rootPids) {
  const roots = new Set(rootPids.filter((p) => Number.isInteger(p) && p > 0));
  if (roots.size === 0) {
    return { totalRssMiB: 0, totalCpuPct: 0, processCount: 0, byComm: {}, pids: [] };
  }
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,rss=,pcpu=,comm=']);
  const rows = [];
  const childrenMap = new Map();
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\d+)\s+(\d+)\s+(\d+)\s+([0-9.]+)\s+(.+)$/);
    if (!m) continue;
    const row = {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssKiB: Number(m[3]),
      cpuPct: Number(m[4]),
      comm: m[5].split('/').pop(),
    };
    rows.push(row);
    if (!childrenMap.has(row.ppid)) childrenMap.set(row.ppid, []);
    childrenMap.get(row.ppid).push(row.pid);
  }

  const included = new Set();
  const stack = [...roots];
  while (stack.length) {
    const pid = stack.pop();
    if (included.has(pid)) continue;
    included.add(pid);
    for (const child of childrenMap.get(pid) || []) {
      stack.push(child);
    }
  }

  let totalRssKiB = 0;
  let totalCpuPct = 0;
  const byComm = {};
  const matchedPids = [];
  for (const r of rows) {
    if (!included.has(r.pid)) continue;
    matchedPids.push(r.pid);
    totalRssKiB += r.rssKiB;
    totalCpuPct += r.cpuPct;
    byComm[r.comm] = Number(((byComm[r.comm] || 0) + r.rssKiB / 1024).toFixed(2));
  }

  return {
    totalRssMiB: Number((totalRssKiB / 1024).toFixed(2)),
    totalCpuPct: Number(totalCpuPct.toFixed(2)),
    processCount: matchedPids.length,
    byComm,
    pids: matchedPids,
  };
}

export async function findPidByArgToken(token) {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,args=']);
  const matches = [];
  for (const line of stdout.split('\n')) {
    if (!line.includes(token)) continue;
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    matches.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  if (!matches.length) return null;
  const pidSet = new Set(matches.map((m) => m.pid));
  const root = matches.find((m) => !pidSet.has(m.ppid)) || matches[0];
  return root.pid;
}

export async function sampleProcessTreesOverWindow(rootPids, durationMs, intervalMs = 500) {
  const samples = [];
  const deadline = Date.now() + durationMs;
  while (Date.now() < deadline) {
    samples.push(await sampleProcessTrees(rootPids));
    const left = deadline - Date.now();
    if (left > 0) await sleep(Math.min(intervalMs, left));
  }
  const rss = samples.map((s) => s.totalRssMiB);
  const cpu = samples.map((s) => s.totalCpuPct);
  const last = samples[samples.length - 1] || { processCount: 0, byComm: {} };
  return {
    sampleCount: samples.length,
    rssAvgMiB: rss.length ? Number((rss.reduce((a, b) => a + b, 0) / rss.length).toFixed(2)) : 0,
    rssPeakMiB: rss.length ? Number(Math.max(...rss).toFixed(2)) : 0,
    cpuAvgPct: cpu.length ? Number((cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(2)) : 0,
    cpuPeakPct: cpu.length ? Number(Math.max(...cpu).toFixed(2)) : 0,
    processCount: last.processCount,
    lastByComm: last.byComm,
  };
}
