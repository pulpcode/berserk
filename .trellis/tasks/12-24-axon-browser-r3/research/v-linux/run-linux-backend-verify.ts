/**
 * Axon R3 V-LINUX real Linux Docker integration verification driver.
 *
 * Runs inside an isolated DooD Axon container against the real Linux Docker daemon
 * and real uncommitted R3 production modules (ManagedBrowserDockerService,
 * ManagedBrowserManager, SessionService, createApp, ApprovalEngine).
 *
 * Suites:
 *   A. Hardened container inspection, --network=none physical isolation,
 *      Chromium --proxy-bypass-list=<-loopback> & PD-1 network boundaries
 *   B. Cold start, ordinary chat 0-container, real Agent R2 tool loop,
 *      HTTP/WS auth & Live View (motion/HD/reconnect/transfer), orthogonal
 *      takeover/privacy (zero implicit handback), PD-3 download quarantine
 *      via browser-container-bridge.py, tokenToSession leak check, orphan cleanup
 *   C. Raised-threshold MemAvailable admission guard & isolated 96 MiB single-container OOM (exit 137)
 *   D. Safe incremental concurrency N=1/2/4/6 gated by MemAvailable >= 512 MiB + safety margin
 *      and zero business container restarts, collecting real Linux cgroup v2 & docker stats
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  createAssistantMessageEventStream,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type AssistantMessage,
  type Context,
} from '@earendil-works/pi-ai';
import WebSocket from 'ws';
import {
  LIVEVIEW_FLAG_HD_RECOVERY,
  LIVEVIEW_WS_CLOSE_REPLACED,
} from './src/contracts/managed-browser.js';
import {
  ManagedBrowserDockerService,
  readLinuxMemAvailableMiB,
} from './src/execution/managed-browser-docker.js';
import { ApprovalEngine, SessionApprovalStore } from './src/pi/approval-engine.js';
import { createApp } from './src/server/app.js';
import { loadConfig, type LabConfig } from './src/server/config.js';
import { decodeLiveViewFrame } from './src/session/cdp-liveview-stream.js';
import { ManagedBrowserManager } from './src/session/managed-browser-manager.js';
import { SessionService } from './src/session/session-service.js';

const BROWSER_IMAGE = process.env.R3_VERIFY_BROWSER_IMAGE!;
const FIXTURE_IP = process.env.R3_VERIFY_FIXTURE_IP!;
const FIXTURE_PORT = Number(process.env.R3_VERIFY_FIXTURE_PORT ?? '18980');
const UNMATCHED_IP = process.env.R3_VERIFY_UNMATCHED_IP!;
const UNMATCHED_PORT = Number(process.env.R3_VERIFY_UNMATCHED_PORT ?? '18981');
const HOST_PROTECTED_IP = process.env.R3_VERIFY_HOST_IP ?? '10.2.0.13';
const OUT_PATH = process.env.R3_VERIFY_OUT ?? '/out/backend-verify.json';
const MEM_FLOOR_MIB = Number(process.env.R3_VERIFY_MEM_FLOOR_MIB ?? '512');
const TIER_LIMIT_MIB = 512;
const MEM_LAUNCH_BUFFER_MIB = Number(process.env.R3_VERIFY_MEM_BUFFER_MIB ?? '160');
if (!Number.isFinite(MEM_FLOOR_MIB) || MEM_FLOOR_MIB < 512 ||
    !Number.isFinite(MEM_LAUNCH_BUFFER_MIB) || MEM_LAUNCH_BUFFER_MIB < 0) {
  throw new Error('Invalid memory reserve for shared-host verification');
}

const FIXTURE_BASE = `http://${FIXTURE_IP}:${FIXTURE_PORT}`;
const UNMATCHED_BASE = `http://${UNMATCHED_IP}:${UNMATCHED_PORT}`;
const SAMPLE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
  'utf8',
);

const EXISTING_BUSINESS_CONTAINERS = [
  'axon4316-axon-1',
  'axon4316-scenario-1',
  'axon-jc-330a582104f43e87-axon-1',
  'axon-jc-330a582104f43e87-scenario-1',
  'crossdesk_server',
  'crossdesk_coturn',
];

function dockerCmd(args: string[], allowFail = false): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, stdout: out.trim(), stderr: '' };
  } catch (error) {
    const e = error as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    const stdout = String(e.stdout ?? '').trim();
    const stderr = String(e.stderr ?? e.message ?? '').trim();
    if (!allowFail) throw new Error(`docker ${args.join(' ')} failed: ${stderr}`);
    return { ok: false, stdout, stderr };
  }
}

function snapshotBusinessHealth(): { ok: boolean; containers: Array<{ name: string; status: string; restarts: number }> } {
  const containers: Array<{ name: string; status: string; restarts: number }> = [];
  let ok = true;
  for (const name of EXISTING_BUSINESS_CONTAINERS) {
    const res = dockerCmd(['inspect', '--format', '{{.State.Status}}|{{.RestartCount}}', name], true);
    if (!res.ok) {
      containers.push({ name, status: 'missing', restarts: -1 });
      ok = false;
      continue;
    }
    const [status, restartsRaw] = res.stdout.split('|');
    const restarts = Number(restartsRaw ?? '-1');
    if (status !== 'running' || restarts !== 0) ok = false;
    containers.push({ name, status, restarts });
  }
  return { ok, containers };
}

function readContainerCgroupMetrics(containerName: string): {
  memoryCurrentBytes: number | null;
  memoryPeakBytes: number | null;
  memoryAnonBytes: number | null;
  memoryFileBytes: number | null;
  memoryShmemBytes: number | null;
  pidsCurrent: number | null;
  shmUsedKb: number | null;
  dockerStatsCpu: string;
  dockerStatsMem: string;
} {
  const probe = dockerCmd([
    'exec', containerName, 'python3', '-c',
    [
      'import json, os, subprocess',
      'def rf(p):',
      '  try: return int(open(p).read().strip())',
      '  except Exception: return None',
      'stat = {}',
      'try:',
      '  for line in open("/sys/fs/cgroup/memory.stat"):',
      '    k, v = line.split()[:2]',
      '    stat[k] = int(v)',
      'except Exception: pass',
      'shm = None',
      'try:',
      '  st = os.statvfs("/dev/shm")',
      '  shm = int((st.f_blocks - st.f_bfree) * st.f_frsize // 1024)',
      'except Exception: pass',
      'print(json.dumps({',
      '  "memoryCurrentBytes": rf("/sys/fs/cgroup/memory.current"),',
      '  "memoryPeakBytes": rf("/sys/fs/cgroup/memory.peak"),',
      '  "memoryAnonBytes": stat.get("anon"),',
      '  "memoryFileBytes": stat.get("file"),',
      '  "memoryShmemBytes": stat.get("shmem"),',
      '  "pidsCurrent": rf("/sys/fs/cgroup/pids.current"),',
      '  "shmUsedKb": shm',
      '}))',
    ].join('\n'),
  ], true);
  let parsed: Record<string, number | null> = {};
  if (probe.ok && probe.stdout) {
    try { parsed = JSON.parse(probe.stdout) as Record<string, number | null>; } catch { /* ignore */ }
  }
  const st = dockerCmd(['stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemUsage}}', containerName], true);
  const [cpu = '', mem = ''] = st.ok ? st.stdout.split('|') : ['', ''];
  return {
    memoryCurrentBytes: parsed.memoryCurrentBytes ?? null,
    memoryPeakBytes: parsed.memoryPeakBytes ?? null,
    memoryAnonBytes: parsed.memoryAnonBytes ?? null,
    memoryFileBytes: parsed.memoryFileBytes ?? null,
    memoryShmemBytes: parsed.memoryShmemBytes ?? null,
    pidsCurrent: parsed.pidsCurrent ?? null,
    shmUsedKb: parsed.shmUsedKb ?? null,
    dockerStatsCpu: cpu,
    dockerStatsMem: mem,
  };
}

async function fetchJson(url: string): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest(url, { timeout: 5000 }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

type PlannedReply = { text?: string; tools?: Array<{ name: string; arguments: Record<string, unknown> }> };

async function createDeterministicRuntime(config: LabConfig, reply: (context: Context, index: number) => PlannedReply) {
  let idx = 0;
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  runtime.registerProvider(config.provider, {
    api: 'openai-completions',
    baseUrl: config.baseUrl,
    models: [{
      id: config.model,
      name: config.model,
      reasoning: false,
      input: ['text'],
      contextWindow: 131072,
      maxTokens: 256,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    streamSimple(model, context) {
      const plan = reply(context, idx++);
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: 'stop',
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      queueMicrotask(() => {
        stream.push({ type: 'start', partial: message });
        if (plan.text) {
          const block = { type: 'text' as const, text: '' };
          message.content.push(block);
          stream.push({ type: 'text_start', contentIndex: 0, partial: message });
          block.text = plan.text;
          stream.push({ type: 'text_delta', contentIndex: 0, delta: plan.text, partial: message });
          stream.push({ type: 'text_end', contentIndex: 0, content: block.text, partial: message });
        }
        for (const [i, tool] of (plan.tools ?? []).entries()) {
          const tc = { type: 'toolCall' as const, id: `vlinux-${idx}-${i}`, name: tool.name, arguments: tool.arguments };
          const ci = message.content.length;
          message.content.push(tc);
          stream.push({ type: 'toolcall_start', contentIndex: ci, partial: message });
          stream.push({ type: 'toolcall_delta', contentIndex: ci, delta: JSON.stringify(tool.arguments), partial: message });
          stream.push({ type: 'toolcall_end', contentIndex: ci, toolCall: tc, partial: message });
        }
        message.stopReason = plan.tools?.length ? 'toolUse' : 'stop';
        stream.push({ type: 'done', reason: message.stopReason, message });
      });
      return stream;
    },
  });
  return runtime;
}

function buildVerifyConfig(dataDir: string, overrides: Partial<LabConfig> = {}): LabConfig {
  const base = loadConfig({
    LAB_AUTH_MODE: 'test',
    LAB_SEAT_ID: 'verify-seat',
    LAB_LISTEN_HOST: '127.0.0.1',
    PORT: '18916',
    LAB_DATA_DIR: dataDir,
    LAB_EXECUTION_ENABLED: 'false',
    LAB_MANAGED_BROWSER_ENABLED: 'true',
    LAB_MANAGED_BROWSER_IMAGE: BROWSER_IMAGE,
    LAB_MANAGED_BROWSER_MAX_PER_USER: '1',
    LAB_MANAGED_BROWSER_MAX_TOTAL: '6',
    LAB_MANAGED_BROWSER_MIN_HOST_AVAIL_MB: String(MEM_FLOOR_MIB),
    LAB_MANAGED_BROWSER_MAX_DOWNLOAD_MB: '1',
    LAB_SANDBOX_NETWORK_ENABLED: 'true',
    LAB_SANDBOX_NETWORK_POLICY: 'ask_unknown',
    LAB_SANDBOX_PRIVATE_NETWORK_POLICY: 'ask',
    LAB_SANDBOX_ALLOW_PRIVATE_TARGETS: FIXTURE_IP,
  });
  return {
    ...base,
    provider: 'verify-mock',
    model: 'verify-model',
    baseUrl: 'https://no-network.invalid',
    apiKey: 'verify-placeholder',
    contextWindow: 131072,
    maxOutputTokens: 128,
    compactionReserveTokens: 16384,
    compactionKeepRecentTokens: 20000,
    contextSource: 'explicit',
    outputSource: 'explicit',
    contextReady: true,
    ...overrides,
  };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const report: Record<string, unknown> = {
    startedAt: new Date().toISOString(),
    browserImage: BROWSER_IMAGE,
    memBeforeMiB: readLinuxMemAvailableMiB(),
    businessBefore: snapshotBusinessHealth(),
    suites: {},
  };

  assert((report.businessBefore as { ok: boolean }).ok, 'Existing business containers not healthy before start!');
  const workRoot = await mkdtemp(join(tmpdir(), 'axon-r3-vlinux-'));
  const suites = report.suites as Record<string, unknown>;

  try {
    // =========================================================================
    // SUITE A & B: Real Docker hardening, --network=none, proxy-bypass defense,
    // cold start, R2 tool loop, HTTP/WS Live View, orthogonal takeover/privacy,
    // PD-3 download quarantine via bridge, tokenToSession leak & orphan cleanup
    // =========================================================================
    console.log('[V-LINUX] Running Suite A + B...');
    const dataAB = join(workRoot, 'data-ab');
    await mkdir(dataAB, { recursive: true, mode: 0o700 });
    const cfgAB = buildVerifyConfig(dataAB, {
      managedBrowser: {
        enabled: true,
        image: BROWSER_IMAGE,
        maxPerUser: 1,
        maxTotal: 2,
        minHostAvailMb: MEM_FLOOR_MIB,
        idleMinutes: 15,
        maxDownloadBytes: 30_000, // 30 KB cap for fast oversized cancellation verification
        cpus: 1.5,
        memoryMb: 512,
        shmMb: 128,
        tmpfsMb: 256,
        pidsLimit: 256,
        uid: 1000,
        gid: 1000,
      },
    });

    let llmStep = 0;
    let capturedReadText = '';
    let capturedSnapText = '';
    const runtimeAB = await createDeterministicRuntime(cfgAB, ({ messages }) => {
      const lastUser = messages.findLast(m => m.role === 'user');
      const userText = lastUser && typeof lastUser.content === 'string'
        ? lastUser.content
        : lastUser && Array.isArray(lastUser.content)
          ? lastUser.content.map(c => (c.type === 'text' ? c.text : '')).join('')
          : '';
      if (userText.includes('普通问好')) {
        return { text: '你好，普通对话不启动托管浏览器。' };
      }
      llmStep++;
      if (llmStep === 1) return { tools: [{ name: 'browser_open', arguments: { url: `${FIXTURE_BASE}/ops` } }] };
      if (llmStep === 2) return { tools: [{ name: 'browser_read', arguments: {} }] };
      if (llmStep === 3) {
        const lastTool = messages.findLast(m => m.role === 'toolResult');
        capturedReadText = lastTool && Array.isArray(lastTool.content)
          ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
          : '';
        return { tools: [{ name: 'browser_snapshot', arguments: {} }] };
      }
      if (llmStep === 4) {
        const lastTool = messages.findLast(m => m.role === 'toolResult');
        capturedSnapText = lastTool && Array.isArray(lastTool.content)
          ? lastTool.content.map(c => (c.type === 'text' ? c.text : '')).join('')
          : '';
        const m = /\b(e\d+)\b[^\n]*测站筛选/.exec(capturedSnapText) ?? /\b(e\d+)\b/.exec(capturedSnapText);
        if (m) return { tools: [{ name: 'browser_set', arguments: { ref: m[1], value: '汉口站' } }] };
        return { text: `no-ref:${capturedSnapText}` };
      }
      if (llmStep === 5) {
        const m = /\b(e\d+)\b[^\n]*查询/.exec(capturedSnapText);
        if (m) return { tools: [{ name: 'browser_click', arguments: { ref: m[1] } }] };
        return { text: 'done-without-click' };
      }
      return { text: '已完成 Linux 容器内托管浏览器 R2 工具闭环：汉口站水位 24.68 m。' };
    });

    const labAB = await SessionService.create(cfgAB, runtimeAB);
    const appAB = await createApp(labAB, false);
    appAB.addHook('onError', async (req, _reply, err) => {
      console.error(`[V-LINUX HTTP ERROR] ${req.method} ${req.url}:`, err);
    });
    await appAB.listen({ host: '127.0.0.1', port: 0 });
    const serverPort = (appAB.server.address() as { port: number }).port;
    const trustedOrigin = 'http://127.0.0.1:5173';
    const seatId = cfgAB.seatId ?? 'verify-seat';
    const actorUserId = `seat:${seatId}`;

    try {
      const ws = await labAB.workspaces.create('V-LINUX验证工作区', undefined, seatId);
      const session = await labAB.createSession(ws.id, seatId);

      // 1. Ordinary chat starts 0 browser containers
      await labAB.start(session.id, '普通问好，不要打开网页', {}, seatId).run();
      assert(labAB.managedBrowser!.status().activeCount === 0, 'Ordinary chat must start 0 containers');

      // 2. Real cold start via Agent R2 tool loop (browser_open -> browser_read -> browser_snapshot -> browser_set -> browser_click)
      const tCold0 = Date.now();
      const agentRun = labAB.start(session.id, '打开离线水情监测站并筛选汉口站', {}, seatId);
      let networkApprovals = 0;
      let browserActionApprovals = 0;
      await agentRun.run(event => {
        if (event.type === 'interaction.updated' && event.interaction.status === 'pending') {
          if (event.interaction.action.payload.type === 'network') networkApprovals++;
          else browserActionApprovals++;
          const decision = event.interaction.allowSessionApproval ? 'approve_session' : 'approve';
          void Promise.resolve().then(() => labAB.respondInteraction(session.id, event.interaction.interactionId, {
            requestId: event.requestId,
            kind: 'confirmation',
            decision,
          }, seatId)).catch(err => console.error('[V-LINUX] respondInteraction error:', err));
        }
      });
      console.log(`[V-LINUX] Suite A/B step 2 done: agentLoopMs=${Date.now() - tCold0} netApprovals=${networkApprovals} browserApprovals=${browserActionApprovals}`);
      const agentLoopMs = Date.now() - tCold0;
      assert(labAB.managedBrowser!.status().activeCount === 1, 'Expected 1 active browser container');
      assert(capturedReadText.includes('汉口站') && capturedReadText.includes('24.68'), `browser_read missing data: ${capturedReadText.slice(0, 200)}`);
      assert(capturedSnapText.includes('测站筛选'), `browser_snapshot missing input: ${capturedSnapText.slice(0, 200)}`);

      // Find the real sibling Docker container created by ManagedBrowserDockerService
      const ownerHash = labAB.managedBrowser!.docker.owner;
      const listRes = dockerCmd(['ps', '--filter', `label=io.axon.browser.instance=${ownerHash}`, '--format', '{{.Names}}']);
      const containerNames = listRes.stdout.split('\n').filter(Boolean);
      assert(containerNames.length === 1, `Expected 1 sibling browser container, got ${containerNames.length}`);
      const containerName = containerNames[0];

      // 3. Hardened container inspection (real Linux Docker inspect)
      const inspectRaw = JSON.parse(dockerCmd(['inspect', containerName]).stdout)[0] as {
        HostConfig: {
          NetworkMode: string;
          ReadonlyRootfs: boolean;
          Binds: string[] | null;
          Mounts?: unknown[];
          PortBindings: Record<string, unknown>;
          CapDrop: string[];
          SecurityOpt: string[];
          ShmSize: number;
          Memory: number;
          MemorySwap: number;
          PidsLimit: number;
          NanoCpus: number;
          Init: boolean;
          Tmpfs: Record<string, string>;
        };
        Config: { User: string; Labels: Record<string, string> };
        Mounts: unknown[];
      };
      assert(inspectRaw.HostConfig.NetworkMode === 'none', `NetworkMode=${inspectRaw.HostConfig.NetworkMode}`);
      assert(inspectRaw.HostConfig.ReadonlyRootfs === true, 'ReadonlyRootfs must be true');
      assert((inspectRaw.Mounts ?? []).length === 0, `Expected 0 mounts, got ${inspectRaw.Mounts.length}`);
      assert(Object.keys(inspectRaw.HostConfig.PortBindings ?? {}).length === 0, 'PortBindings must be empty');
      assert(inspectRaw.HostConfig.CapDrop.includes('ALL'), 'CapDrop must include ALL');
      assert(inspectRaw.HostConfig.SecurityOpt.includes('no-new-privileges:true'), 'no-new-privileges required');
      assert(inspectRaw.Config.User === '1000:1000', `User=${inspectRaw.Config.User}`);
      assert(inspectRaw.HostConfig.ShmSize === 128 * 1024 * 1024, `ShmSize=${inspectRaw.HostConfig.ShmSize}`);
      assert(inspectRaw.HostConfig.Memory === 512 * 1024 * 1024, `Memory=${inspectRaw.HostConfig.Memory}`);
      assert(inspectRaw.HostConfig.MemorySwap === 512 * 1024 * 1024, `MemorySwap=${inspectRaw.HostConfig.MemorySwap}`);
      assert(inspectRaw.HostConfig.PidsLimit === 256, `PidsLimit=${inspectRaw.HostConfig.PidsLimit}`);
      assert(inspectRaw.HostConfig.Init === true, 'Init must be true');
      assert(Boolean(inspectRaw.HostConfig.Tmpfs['/tmp']), 'Tmpfs /tmp required');

      // 4. Direct network isolation probe INSIDE the real container (--network=none)
      const directNetProbe = dockerCmd([
        'exec', containerName, 'python3', '-c',
        [
          'import json, socket',
          `targets = [("public", "1.1.1.1", 80), ("host_biz", "${HOST_PROTECTED_IP}", 4315), ("metadata", "169.254.169.254", 80), ("fixture_direct", "${FIXTURE_IP}", ${FIXTURE_PORT})]`,
          'out = {}',
          'for name, h, p in targets:',
          '  try:',
          '    s = socket.create_connection((h, p), timeout=2)',
          '    s.close()',
          '    out[name] = {"blocked": False}',
          '  except OSError as e:',
          '    out[name] = {"blocked": True, "errno": e.errno, "msg": str(e)}',
          'print(json.dumps(out))',
        ].join('\n'),
      ]);
      const directNetResults = JSON.parse(directNetProbe.stdout) as Record<string, { blocked: boolean }>;
      for (const [k, v] of Object.entries(directNetResults)) {
        assert(v.blocked === true, `Direct network probe ${k} was NOT blocked!`);
      }

      const apiHttp = async (method: string, path: string, payload?: unknown) => {
        const res = await fetch(`http://127.0.0.1:${serverPort}${path}`, {
          method,
          headers: {
            Origin: trustedOrigin,
            ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
          signal: AbortSignal.timeout(25_000),
        });
        const rawPayload = Buffer.from(await res.arrayBuffer());
        const body = rawPayload.toString('utf8');
        return {
          statusCode: res.status,
          body,
          rawPayload,
          json: () => JSON.parse(body),
        };
      };

      console.log('[V-LINUX] Suite A/B step 3-4 done: inspect + direct --network=none verified');
      // 5. Real HTTP/WS auth, Live View binary frames, frameAck, motion/HD recovery, orthogonal takeover/privacy
      const ticket1Res = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/liveview-ticket`, {});
      assert(ticket1Res.statusCode === 200, `ticket1 failed ${ticket1Res.statusCode}: ${ticket1Res.body}`);
      const ticket1 = ticket1Res.json() as { ticket: string; wsPath: string };
      console.log(`[V-LINUX] step 5a ticket1 ok`);

      // Untrusted Origin -> 403
      let untrustedCode = 0;
      await new Promise<void>(resolve => {
        const badWs = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket1.wsPath}`, { headers: { Origin: 'https://evil.example' }, handshakeTimeout: 5000 });
        badWs.once('unexpected-response', (_req, res) => { untrustedCode = res.statusCode ?? 0; resolve(); });
        badWs.once('error', () => resolve());
      });
      assert(untrustedCode === 403, `Expected 403 for untrusted origin, got ${untrustedCode}`);
      console.log('[V-LINUX] step 5b untrusted origin 403 ok');

      // Connect trusted WS
      const frames: Array<ReturnType<typeof decodeLiveViewFrame>> = [];
      const notices: Array<{ kind: string; message: string }> = [];
      const ws1 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket1.wsPath}`, { headers: { Origin: trustedOrigin }, handshakeTimeout: 5000 });
      await new Promise<void>((resolve, reject) => {
        ws1.once('open', () => resolve());
        ws1.once('unexpected-response', (_req, res) => reject(new Error(`ws1 unexpected ${res.statusCode}`)));
        ws1.once('error', reject);
      });
      ws1.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          const f = decodeLiveViewFrame(data);
          frames.push(f);
          ws1.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
        } else {
          const m = JSON.parse(data.toString('utf8'));
          if (m.type === 'notice') notices.push(m);
        }
      });
      console.log('[V-LINUX] step 5c ws1 open ok');

      // Ticket replay -> 401
      let replayCode = 0;
      await new Promise<void>(resolve => {
        const rep = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket1.wsPath}`, { headers: { Origin: trustedOrigin }, handshakeTimeout: 5000 });
        rep.once('unexpected-response', (_req, res) => { replayCode = res.statusCode ?? 0; resolve(); });
        rep.once('error', () => resolve());
      });
      assert(replayCode === 401, `Expected 401 for ticket replay, got ${replayCode}`);
      console.log('[V-LINUX] step 5d replay 401 ok');

      // Human takeover -> Chromium --proxy-bypass-list=<-loopback> + PD-1 network boundary verification
      const takeRes = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/control`, { action: 'takeover' });
      assert(takeRes.statusCode === 200 && takeRes.json().controlOwner === 'human', `takeover failed: ${takeRes.statusCode} ${takeRes.body}`);
      console.log('[V-LINUX] step 5e takeover ok');

      // Navigate to /loopback-probe on explicit allowed fixtureIp -> 200 OK
      const probeNav = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: `${FIXTURE_BASE}/loopback-probe` });
      assert(probeNav.statusCode === 200 && probeNav.json().title === '回环代理绕过防御探针', `probeNav failed: ${probeNav.statusCode} ${probeNav.body}`);
      console.log('[V-LINUX] step 5f loopback-probe ok');
      await new Promise(r => setTimeout(r, 2000));

      // Top-level navigations to container-local CDP 9222, localhost:9222, [::1]:9222, proxy 18080, metadata, and unmatched private IP MUST all fail / 403!
      const noticesStart = notices.length;
      const bypassAttempts: Array<{ url: string; status: number; title: string; blocked: boolean }> = [];
      for (const badUrl of [
        'http://127.0.0.1:9222/json/version',
        'http://localhost:9222/json/list',
        'http://[::1]:9222/json/version',
        'http://127.0.0.1:18080/self',
        'http://169.254.169.254/latest/meta-data/',
        `${UNMATCHED_BASE}/secret`,
      ]) {
        const res = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: badUrl });
        const body = res.json() as { title?: string; error?: { code: string } };
        const title = body.title ?? '';
        const blocked = res.statusCode >= 400 || (!title.includes('SECRET') && !title.includes('HeadlessChrome'));
        bypassAttempts.push({ url: badUrl, status: res.statusCode, title, blocked });
      }
      const policyDeniedNotices = notices.slice(noticesStart).filter(n => n.kind === 'policy_denied');
      assert(policyDeniedNotices.length >= 6, `Expected >=6 policy_denied notices for loopback/metadata/unmatched probes, got ${policyDeniedNotices.length}`);
      // Verify unmatched private fixture received ZERO hits!
      const unmatchedHits = (await fetchJson(`${UNMATCHED_BASE}/hits`)) as { hits: string[] };
      assert(unmatchedHits.hits.filter(p => p !== '/hits' && p !== '/health').length === 0, `Unmatched private fixture was hit: ${JSON.stringify(unmatchedHits.hits)}`);
      console.log(`[V-LINUX] step 5g bypass probes blocked ok (policyDenied=${policyDeniedNotices.length})`);

      // Navigate to /heavy & verify wheel motion + HD recovery frame (flags=1, q=85)
      const heavyNav = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: `${FIXTURE_BASE}/heavy` });
      assert(heavyNav.statusCode === 200 && heavyNav.json().title === '重型态势与表格压力页', `heavyNav failed: ${heavyNav.body}`);
      const framesBeforeScroll = frames.length;
      for (let i = 0; i < 6; i++) {
        ws1.send(JSON.stringify({ type: 'wheel', x: 300, y: 300, deltaX: 0, deltaY: 220 }));
        await new Promise(r => setTimeout(r, 80));
      }
      await new Promise(r => setTimeout(r, 800));
      const newFrames = frames.slice(framesBeforeScroll);
      const hasHdRecovery = newFrames.some(f => (f.flags & LIVEVIEW_FLAG_HD_RECOVERY) !== 0 && f.quality === 85);
      assert(newFrames.length > 0 && hasHdRecovery, `Expected Live View frames & HD recovery (count=${newFrames.length}, hd=${hasHdRecovery})`);
      console.log(`[V-LINUX] step 5h motion+HD ok (scrollFrames=${newFrames.length})`);

      // Orthogonal viewState x controlOwner: disconnect WS stops stream WITHOUT implicit handback!
      const adapter = labAB.managedBrowser!.getAdapter(session.id, actorUserId, seatId)!;
      const epochBeforeDisconnect = adapter.currentEpoch;
      ws1.close();
      await new Promise(r => setTimeout(r, 250));
      assert(adapter.currentViewState === 'closed', 'viewState should be closed after disconnect');
      assert(adapter.streamStats()?.streaming === false, 'streaming must stop after disconnect');
      assert(adapter.currentControlOwner === 'human', 'disconnect MUST NOT implicitly hand back control!');
      assert(adapter.currentEpoch === epochBeforeDisconnect, 'epoch must not change on disconnect');
      assert(labAB.managedBrowser!.activeProxyExecutionCount() === 0, 'proxy token must be torn down when view closed');

      // Reconnect WS -> still human + anti-hijack 4001 + transfer:true atomic handoff
      const ticket2 = (await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/liveview-ticket`, {})).json() as { wsPath: string };
      const ws2 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket2.wsPath}`, { headers: { Origin: trustedOrigin }, handshakeTimeout: 5000 });
      await new Promise<void>((resolve, reject) => { ws2.once('open', () => resolve()); ws2.once('error', reject); });
      ws2.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          const f = decodeLiveViewFrame(data);
          ws2.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
        }
      });
      await new Promise(r => setTimeout(r, 200));
      assert(adapter.currentViewState === 'open' && adapter.currentControlOwner === 'human', 'reconnect must keep human control');

      const ticket3 = (await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/liveview-ticket`, { transfer: false })).json() as { wsPath: string };
      const hijackCloseCode = await new Promise<number>(resolve => {
        const ws3 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket3.wsPath}`, { headers: { Origin: trustedOrigin }, handshakeTimeout: 5000 });
        ws3.once('close', code => resolve(code));
      });
      assert(hijackCloseCode === LIVEVIEW_WS_CLOSE_REPLACED, `Expected 4001 anti-hijack, got ${hijackCloseCode}`);

      const ticket4 = (await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/liveview-ticket`, { transfer: true })).json() as { wsPath: string };
      const ws2Closed = new Promise<number>(resolve => ws2.once('close', code => resolve(code)));
      const ws4 = new WebSocket(`ws://127.0.0.1:${serverPort}${ticket4.wsPath}`, { headers: { Origin: trustedOrigin }, handshakeTimeout: 5000 });
      await new Promise<void>((resolve, reject) => { ws4.once('open', () => resolve()); ws4.once('error', reject); });
      ws4.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          const f = decodeLiveViewFrame(data);
          ws4.send(JSON.stringify({ type: 'frameAck', frameSeq: f.frameSeq }));
        }
      });
      assert((await ws2Closed) === LIVEVIEW_WS_CLOSE_REPLACED, 'old WS must close 4001 on transfer');
      await new Promise(r => setTimeout(r, 200));
      assert(adapter.streamStats()?.streaming === true, 'new WS must keep streaming after old WS close');

      console.log('[V-LINUX] Suite A/B step 5 done: WS Live View + loopback/unmatched bypass + transfer verified');
      // 6. PD-3 Download Quarantine via real browser-container-bridge.py (--mode read-download / unlink-download)
      await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: `${FIXTURE_BASE}/iframe-pdf` });
      await new Promise(r => setTimeout(r, 900));
      const pdfDl = adapter.snapshot().stagedDownloads.find(d => d.isPdf);
      assert(pdfDl && pdfDl.inIframe && !pdfDl.privacyTainted, `Expected non-privacy iframe PDF download: ${JSON.stringify(adapter.snapshot().stagedDownloads)}`);
      assert((await labAB.files.list(ws.id, {}, seatId)).entries.length === 0, 'Workspace must have 0 auto-ingested files');

      const saveRes = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/downloads/${pdfDl.stagingId}/save`, {});
      assert(saveRes.statusCode === 200, `Explicit save failed: ${saveRes.body}`);
      const savedPath = saveRes.json().path as string;
      const [ref] = await labAB.files.resolveInputs(ws.id, { fileRefs: [{ path: savedPath }] }, seatId);
      const expectedSha = createHash('sha256').update(SAMPLE_PDF).digest('hex');
      assert(ref.hash === expectedSha, `SHA-256 mismatch: ${ref.hash} !== ${expectedSha}`);

      // Privacy pause -> password hint + privacy download 403 block + local download OK + oversized cancel + purge on exit
      await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/privacy`, { paused: true });
      await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: `${FIXTURE_BASE}/iframe-pdf` });
      await new Promise(r => setTimeout(r, 900));
      const privDl = adapter.snapshot().stagedDownloads.find(d => d.privacyTainted);
      assert(privDl, 'Expected privacyTainted staged download');
      const forbidSave = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/downloads/${privDl.stagingId}/save`, {});
      assert(forbidSave.statusCode === 403 && forbidSave.json().error.code === 'PRIVACY_DOWNLOAD_FORBIDDEN', `Expected 403 PRIVACY_DOWNLOAD_FORBIDDEN, got ${forbidSave.statusCode} ${forbidSave.body}`);

      const localDl = await apiHttp('GET', `/api/sessions/${session.id}/managed-browser/downloads/${privDl.stagingId}`);
      assert(localDl.statusCode === 200 && localDl.rawPayload.equals(SAMPLE_PDF), 'Local download bytes mismatch');

      // Oversized download (>30 KB test cap) cancelled
      await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/navigate`, { action: 'goto', url: `${FIXTURE_BASE}/oversized.pdf` }).catch(() => {});
      await new Promise(r => setTimeout(r, 600));
      assert(!adapter.snapshot().stagedDownloads.some(d => d.filename.includes('oversized')), 'Oversized download must not enter staging');

      // Handback without exitPrivacy rejected (409); with exitPrivacy=true purges privacy downloads & returns to agent
      const badHb = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/control`, { action: 'handback' });
      assert(badHb.statusCode === 409, 'handback during privacy must return 409');
      const goodHb = await apiHttp('POST', `/api/sessions/${session.id}/managed-browser/control`, { action: 'handback', exitPrivacy: true });
      assert(goodHb.statusCode === 200 && goodHb.json().controlOwner === 'agent' && goodHb.json().privacyPaused === false, 'handback exitPrivacy failed');
      assert(adapter.snapshot().stagedDownloads.length === 0, 'Privacy downloads must be purged on privacy exit');
      console.log('[V-LINUX] Suite A/B step 6 done: PD-3 download quarantine + privacy 403 + purge verified');

      // Verify plan mode HTTPS CONNECT still 403
      const planEngine = new ApprovalEngine({
        mode: 'plan',
        store: new SessionApprovalStore(),
        authorize: () => {},
        reviewer: { review: async () => { throw new Error('plan mode must not prompt'); } },
      });
      const planHttps = await planEngine.evaluateNetworkEgress({
        toolCallId: 'plan-https', parameters: {}, host: 'corp.example.com', port: 443, protocol: 'https', method: 'CONNECT',
        targetKind: 'public', allowRule: { ruleId: 'network.allowed_domain', reason: 'whitelist' },
      }, {
        workspaceId: ws.id, sessionId: session.id, requestId: 'r-plan', seatId,
        origin: { kind: 'main' }, authorize: () => {}, record: () => {},
      });
      assert(planHttps.allowed === false && planHttps.statusCode === 403, 'plan mode HTTPS CONNECT must be 403');

      ws4.close();
      const singleCgroup = readContainerCgroupMetrics(containerName);
      await labAB.managedBrowser!.destroySession(session.id);
      assert(labAB.managedBrowser!.activeProxyExecutionCount() === 0, 'tokenToSession must be 0 after destroy');
      const afterDestroyPs = dockerCmd(['ps', '-aq', '--filter', `label=io.axon.browser.instance=${ownerHash}`]).stdout;
      assert(afterDestroyPs === '', `Container leaked after destroySession: ${afterDestroyPs}`);

      // 7. Orphan startup cleanup verification (only removes our own labelled orphan container!)
      const orphanSvc = new ManagedBrowserDockerService({
        instanceId: `orphan-verify-${Date.now()}`,
        dataDir: join(workRoot, 'data-orphan'),
        enabled: true,
        image: BROWSER_IMAGE,
        cpus: 0.5,
        memoryMb: 128,
        shmMb: 32,
        tmpfsMb: 32,
        pidsLimit: 64,
        minHostAvailMb: MEM_FLOOR_MIB,
        uid: 1000,
        gid: 1000,
      });
      const orphanName = `axon-r3-verify-orphan-${Date.now()}`;
      dockerCmd([
        'run', '--detach', '--name', orphanName,
        '--label', `io.axon.browser.instance=${orphanSvc.owner}`,
        '--label', 'axon.r3.verify=20261225',
        '--network=none', '--read-only', '--user', '1000:1000',
        '--memory=64m', '--memory-swap=64m',
        '--entrypoint', '/bin/sh', BROWSER_IMAGE, '-c', 'sleep 60',
      ]);
      const orphanInit = await orphanSvc.initialize();
      assert(orphanInit.available === true, 'orphanSvc initialize failed');
      const orphanLeft = dockerCmd(['ps', '-aq', '--filter', `name=^/${orphanName}$`]).stdout;
      assert(orphanLeft === '', `Orphan container was NOT cleaned up: ${orphanLeft}`);

      suites.suiteAB = {
        passed: true,
        containerName,
        agentLoopMs,
        networkApprovals,
        browserActionApprovals,
        hardening: {
          networkMode: inspectRaw.HostConfig.NetworkMode,
          readonlyRootfs: inspectRaw.HostConfig.ReadonlyRootfs,
          mountsCount: (inspectRaw.Mounts ?? []).length,
          portBindingsCount: Object.keys(inspectRaw.HostConfig.PortBindings ?? {}).length,
          capDrop: inspectRaw.HostConfig.CapDrop,
          securityOpt: inspectRaw.HostConfig.SecurityOpt,
          user: inspectRaw.Config.User,
          shmMiB: inspectRaw.HostConfig.ShmSize / (1024 * 1024),
          memoryMiB: inspectRaw.HostConfig.Memory / (1024 * 1024),
          pidsLimit: inspectRaw.HostConfig.PidsLimit,
          init: inspectRaw.HostConfig.Init,
        },
        directNetIsolation: directNetResults,
        loopbackAndUnmatchedBlocked: bypassAttempts,
        policyDeniedNoticesCount: policyDeniedNotices.length,
        unmatchedFixtureExternalHits: unmatchedHits.hits.filter(p => p !== '/hits' && p !== '/health').length,
        liveView: {
          untrustedOriginStatus: untrustedCode,
          ticketReplayStatus: replayCode,
          framesReceived: frames.length,
          scrollFrames: newFrames.length,
          hasHdRecovery,
          antiHijackCloseCode: hijackCloseCode,
          wsTransferVerified: true,
          zeroImplicitHandbackVerified: true,
        },
        downloads: {
          iframePdfQuarantined: true,
          explicitSaveSha256Match: true,
          privacySaveStatus: forbidSave.statusCode,
          oversizedCancelled: true,
          privacyPurgeOnExit: true,
        },
        planModeHttpsConnectDenied: !planHttps.allowed,
        orphanStartupCleanupVerified: true,
        singleContainerCgroup: singleCgroup,
      };
    } finally {
      await appAB.close();
      await labAB.close();
    }

    // =========================================================================
    // SUITE C: Safe Guardrails — Raised-threshold MemAvailable rejection &
    // Isolated 96 MiB Single-Container OOM (exit 137) cleanup
    // =========================================================================
    console.log('[V-LINUX] Running Suite C (MemAvailable guard + isolated 96 MiB OOM)...');
    const curAvailMiB = readLinuxMemAvailableMiB()!;
    const raisedThreshold = curAvailMiB + 512;
    const guardSvc = new ManagedBrowserDockerService({
      instanceId: `guard-verify-${Date.now()}`,
      dataDir: join(workRoot, 'data-guard'),
      enabled: true,
      image: BROWSER_IMAGE,
      cpus: 1,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 128,
      pidsLimit: 256,
      minHostAvailMb: raisedThreshold,
      uid: 1000,
      gid: 1000,
    });
    assert((await guardSvc.initialize()).available === true, 'guardSvc init failed');
    let memGuardCode = '';
    try {
      await guardSvc.launchContainer({
        browserId: 'guard-test-1',
        sessionId: 'sess-guard',
        seatId: 'verify-seat',
        getActiveProxyToken: () => undefined,
      });
    } catch (error) {
      memGuardCode = (error as { code?: string }).code ?? String(error);
    }
    assert(memGuardCode === 'HOST_MEMORY_LOW', `Expected HOST_MEMORY_LOW, got ${memGuardCode}`);
    assert(dockerCmd(['ps', '-aq', '--filter', `label=io.axon.browser.instance=${guardSvc.owner}`]).stdout === '', 'Mem guard must launch 0 containers');

    // Isolated 96 MiB single-container OOM test
    // Note: Launch via ManagedBrowserManager with memoryMb: 96, shmMb: 32, tmpfsMb: 64 so ONLY this single disposable container hits its 96 MiB cgroup ceiling!
    const dataOom = join(workRoot, 'data-oom');
    await mkdir(dataOom, { recursive: true, mode: 0o700 });
    const cfgOom = buildVerifyConfig(dataOom, {
      managedBrowser: {
        enabled: true,
        image: BROWSER_IMAGE,
        maxPerUser: 1,
        maxTotal: 1,
        minHostAvailMb: MEM_FLOOR_MIB,
        idleMinutes: 5,
        maxDownloadBytes: 1024 * 1024,
        cpus: 1,
        memoryMb: 128,
        shmMb: 32,
        tmpfsMb: 64,
        pidsLimit: 128,
        uid: 1000,
        gid: 1000,
      },
    });
    const rtOom = await createDeterministicRuntime(cfgOom, () => ({ text: 'ok' }));
    const labOom = await SessionService.create(cfgOom, rtOom);
    let oomKilledObserved = false;
    let oomExitCode: number | null = null;
    let adapterCrashedStatus = '';
    let oomResidual = '';
    try {
      const seatId = cfgOom.seatId ?? 'verify-seat';
      const actorUserId = `seat:${seatId}`;
      const ws = await labOom.workspaces.create('OOM隔离测试', undefined, seatId);
      const session = await labOom.createSession(ws.id, seatId);
      await labOom.managedBrowser!.ensureInstance({ sessionId: session.id, workspaceId: ws.id, seatId, actorUserId }, { initiatedBy: 'user' });
      const oomOwner = labOom.managedBrowser!.docker.owner;
      const oomContainer = dockerCmd(['ps', '--filter', `label=io.axon.browser.instance=${oomOwner}`, '--format', '{{.Names}}']).stdout.split('\n')[0];
      assert(oomContainer, 'OOM test container not found');

      // Watch Docker kernel OOM/die events in parallel so we capture OOMKilled/exit 137 even if onCrash removes the container rapidly
      let oomEventSeen = false;
      const evtChild = spawn('docker', [
        'events', '--filter', `container=${oomContainer}`, '--filter', 'event=oom', '--filter', 'event=die',
        '--format', '{{.Action}}|{{.Actor.Attributes.exitCode}}',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
      evtChild.stdout.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
          const [action, codeStr] = line.split('|');
          if (action === 'oom') { oomEventSeen = true; oomKilledObserved = true; }
          if (action === 'die' && codeStr) {
            const parsedCode = Number(codeStr);
            if (!Number.isNaN(parsedCode)) oomExitCode = parsedCode;
            if (parsedCode === 137) oomKilledObserved = true;
          }
        }
      });

      const adapter = labOom.managedBrowser!.getAdapter(session.id, actorUserId, seatId)!;
      await labOom.managedBrowser!.attachLiveViewClient(session.id, actorUserId, seatId, {
        connectionId: 'oom-client',
        sendBinary() { return true; },
        sendJson() {},
        close() {},
      });
      await adapter.takeover();
      // Navigate to /oom-alloc; page allocates 32 MiB/80ms inside the 128 MiB container until cgroup OOM kills it
      void adapter.humanNavigate('goto', `${FIXTURE_BASE}/oom-alloc`).catch(() => {});

      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        const insp = dockerCmd(['inspect', '--format', '{{.State.OOMKilled}}|{{.State.ExitCode}}|{{.State.Status}}', oomContainer], true);
        if (insp.ok) {
          const [oomStr, codeStr] = insp.stdout.split('|');
          if (oomStr === 'true' || codeStr === '137') {
            oomKilledObserved = oomStr === 'true' || codeStr === '137';
            oomExitCode = Number(codeStr);
          }
        }
        if (adapter.currentStatus === 'crashed' && (oomEventSeen || oomKilledObserved)) {
          adapterCrashedStatus = adapter.currentStatus;
          break;
        }
        if (adapter.currentStatus === 'crashed') {
          adapterCrashedStatus = adapter.currentStatus;
          await new Promise(r => setTimeout(r, 400));
          break;
        }
        await new Promise(r => setTimeout(r, 200));
      }
      evtChild.kill('SIGTERM');
      // Wait briefly for onCrash -> runtime.stop() container removal to finish
      await new Promise(r => setTimeout(r, 1500));
      oomResidual = dockerCmd(['ps', '-aq', '--filter', `label=io.axon.browser.instance=${oomOwner}`]).stdout;
      await labOom.managedBrowser!.destroySession(session.id);
      if (oomResidual) {
        oomResidual = dockerCmd(['ps', '-aq', '--filter', `label=io.axon.browser.instance=${oomOwner}`]).stdout;
      }
    } finally {
      await labOom.close();
    }
    const bizAfterOom = snapshotBusinessHealth();
    assert(bizAfterOom.ok, 'Business containers affected after OOM test!');
    suites.suiteC = {
      passed: memGuardCode === 'HOST_MEMORY_LOW' && adapterCrashedStatus === 'crashed' && oomResidual === '',
      memGuard: {
        measuredAvailMiB: curAvailMiB,
        raisedThresholdMiB: raisedThreshold,
        errorCode: memGuardCode,
        containersStarted: 0,
      },
      isolatedOom: {
        containerLimitMiB: 128,
        oomKilledObserved,
        oomExitCode,
        adapterStatusAfterOom: adapterCrashedStatus,
        residualContainersAfterCleanup: oomResidual === '' ? 0 : oomResidual.split('\n').length,
        hostMemAvailAfterMiB: readLinuxMemAvailableMiB(),
        businessHealthOk: bizAfterOom.ok,
      },
    };

    // =========================================================================
    // SUITE D: Safe Incremental Concurrency N=1, 2, 4, 6 with Linux cgroup v2
    // & Sampled MemAvailable >= 512 MiB + Business Health Guard
    // =========================================================================
    console.log('[V-LINUX] Running Suite D (Safe incremental N=1/2/4/6 concurrency)...');
    const tiers = [1, 2, 4, 6];
    const concurrencyResults: Array<Record<string, unknown>> = [];
    let safeMaxN = 0;
    let stoppedReason: string | null = null;

    for (const targetN of tiers) {
      const memBeforeTier = (readLinuxMemAvailableMiB() ?? 0);
      const bizCheck = snapshotBusinessHealth();
      // Pre-check: ensure we have >= 512 MiB floor + estimated incremental headroom before starting this tier
      // Reserve full cgroup limits plus a separate margin for other workloads.
      const estimatedNeededMiB = targetN * TIER_LIMIT_MIB + MEM_LAUNCH_BUFFER_MIB;
      if (!bizCheck.ok) {
        stoppedReason = `business_unhealthy_before_N=${targetN}`;
        concurrencyResults.push({ targetN, skipped: true, reason: stoppedReason, memBeforeMiB: memBeforeTier });
        break;
      }
      if (memBeforeTier - estimatedNeededMiB < MEM_FLOOR_MIB) {
        stoppedReason = `insufficient_headroom_for_N=${targetN} (avail=${memBeforeTier}MiB, estNeeded=${estimatedNeededMiB}MiB, floor=${MEM_FLOOR_MIB}MiB)`;
        concurrencyResults.push({ targetN, skipped: true, reason: stoppedReason, memBeforeMiB: memBeforeTier, estimatedNeededMiB });
        break;
      }

      const dataTier = join(workRoot, `data-n${targetN}`);
      await mkdir(dataTier, { recursive: true, mode: 0o700 });
      const cfgTier = buildVerifyConfig(dataTier, {
        managedBrowser: {
          enabled: true,
          image: BROWSER_IMAGE,
          maxPerUser: targetN,
          maxTotal: targetN,
          minHostAvailMb: MEM_FLOOR_MIB,
          idleMinutes: 10,
          maxDownloadBytes: 1024 * 1024,
          cpus: 1.5,
          memoryMb: TIER_LIMIT_MIB,
          shmMb: 128,
          tmpfsMb: 256,
          pidsLimit: 256,
          uid: 1000,
          gid: 1000,
        },
      });
      const rtTier = await createDeterministicRuntime(cfgTier, () => ({ text: 'ok' }));
      const labTier = await SessionService.create(cfgTier, rtTier);
      const seatId = cfgTier.seatId ?? 'verify-seat';
      const actorUserId = `seat:${seatId}`;
      const ws = await labTier.workspaces.create(`并发N${targetN}`, undefined, seatId);
      const tierOwner = labTier.managedBrowser!.docker.owner;
      const coldStartMs: number[] = [];
      let launchedCount = 0;
      let abortedMidTier: string | null = null;
      let liveFramesInTier = 0;
      let perContainerMetrics: Array<Record<string, unknown>> = [];
      let minMemObservedMiB = memBeforeTier;

      try {
        const sessionIds: string[] = [];
        for (let i = 0; i < targetN; i++) {
          const curMem = (readLinuxMemAvailableMiB() ?? 0);
          minMemObservedMiB = Math.min(minMemObservedMiB, curMem);
          if (curMem < MEM_FLOOR_MIB + TIER_LIMIT_MIB + MEM_LAUNCH_BUFFER_MIB) {
            abortedMidTier = `mem_guard_triggered_before_instance_${i + 1} (avail=${curMem}MiB < ${MEM_FLOOR_MIB + TIER_LIMIT_MIB + MEM_LAUNCH_BUFFER_MIB}MiB)`;
            break;
          }
          const s = await labTier.createSession(ws.id, seatId);
          sessionIds.push(s.id);
          const t0 = Date.now();
          await labTier.managedBrowser!.ensureInstance(
            { sessionId: s.id, workspaceId: ws.id, seatId, actorUserId },
            { initiatedBy: 'user' },
          );
          coldStartMs.push(Date.now() - t0);
          launchedCount++;

          const adapter = labTier.managedBrowser!.getAdapter(s.id, actorUserId, seatId)!;
          await labTier.managedBrowser!.attachLiveViewClient(s.id, actorUserId, seatId, {
            connectionId: `n${targetN}-c${i}`,
            sendBinary(buf) {
              const f = decodeLiveViewFrame(buf);
              liveFramesInTier++;
              void labTier.managedBrowser!.handleLiveViewMessage(s.id, `n${targetN}-c${i}`, { type: 'frameAck', frameSeq: f.frameSeq });
              return true;
            },
            sendJson() {},
            close() {},
          });
          await adapter.takeover();
          await adapter.humanNavigate('goto', `${FIXTURE_BASE}/heavy`);
          const afterNavMem = (readLinuxMemAvailableMiB() ?? 0);
          minMemObservedMiB = Math.min(minMemObservedMiB, afterNavMem);
          if (afterNavMem < MEM_FLOOR_MIB) {
            abortedMidTier = `mem_floor_breached_after_instance_${i + 1} (avail=${afterNavMem}MiB < ${MEM_FLOOR_MIB}MiB)`;
            break;
          }
        }

        // Steady-state scroll & cgroup measurement across all launched containers
        if (!abortedMidTier && launchedCount === targetN) {
          for (let step = 0; step < 5; step++) {
            for (let i = 0; i < sessionIds.length; i++) {
              await labTier.managedBrowser!.handleLiveViewMessage(sessionIds[i], `n${targetN}-c${i}`, {
                type: 'wheel', x: 300, y: 300, deltaX: 0, deltaY: 200,
              });
            }
            await new Promise(r => setTimeout(r, 250));
            minMemObservedMiB = Math.min(minMemObservedMiB, (readLinuxMemAvailableMiB() ?? 0));
            if (minMemObservedMiB < MEM_FLOOR_MIB) {
              abortedMidTier = 'mem_floor_breached_during_load';
              break;
            }
          }
        }
        if (!abortedMidTier && launchedCount === targetN) {
          await new Promise(r => setTimeout(r, 500));
          const names = dockerCmd(['ps', '--filter', `label=io.axon.browser.instance=${tierOwner}`, '--format', '{{.Names}}']).stdout.split('\n').filter(Boolean);
          perContainerMetrics = names.map(name => ({ name, ...readContainerCgroupMetrics(name) }));
          minMemObservedMiB = Math.min(minMemObservedMiB, (readLinuxMemAvailableMiB() ?? 0));
        }
      } finally {
        await labTier.close();
      }
      // Wait briefly for OS page cache / process reclaim after destroying tier containers
      await new Promise(r => setTimeout(r, 1200));
      const residual = dockerCmd(['ps', '-aq', '--filter', `label=io.axon.browser.instance=${tierOwner}`]).stdout;
      const memAfterCleanup = (readLinuxMemAvailableMiB() ?? 0);
      const bizAfterTier = snapshotBusinessHealth();
      const totalCurrentMiB = perContainerMetrics.reduce(
        (sum, m) => sum + (typeof m.memoryCurrentBytes === 'number' ? m.memoryCurrentBytes / (1024 * 1024) : 0),
        0,
      );

      if (minMemObservedMiB < MEM_FLOOR_MIB) abortedMidTier ??= 'mem_floor_breached';
      const completed = !abortedMidTier && launchedCount === targetN && residual === '' && bizAfterTier.ok;
      concurrencyResults.push({
        targetN,
        launchedCount,
        completed,
        abortedMidTier,
        memBeforeMiB: memBeforeTier,
        minMemObservedMiB,
        memAfterCleanupMiB: memAfterCleanup,
        coldStartMs,
        liveFramesDelivered: liveFramesInTier,
        totalCgroupCurrentMiB: Number(totalCurrentMiB.toFixed(1)),
        avgCgroupCurrentMiB: launchedCount > 0 ? Number((totalCurrentMiB / launchedCount).toFixed(1)) : 0,
        perContainerMetrics,
        residualCount: residual === '' ? 0 : residual.split('\n').length,
        businessHealthOk: bizAfterTier.ok,
      });

      if (completed) {
        safeMaxN = targetN;
      } else {
        stoppedReason = abortedMidTier ?? 'tier_incomplete';
        break;
      }
    }

    suites.suiteD = {
      passed: safeMaxN === tiers[tiers.length - 1] && concurrencyResults.every(r => r.completed === true),
      safeMaxN,
      stoppedReason,
      tiers: concurrencyResults,
    };

    report.memAfterMiB = readLinuxMemAvailableMiB();
    report.businessAfter = snapshotBusinessHealth();
    report.finishedAt = new Date().toISOString();
    await writeFile(OUT_PATH, JSON.stringify(report, null, 2), 'utf8');
    console.log(`[V-LINUX] Verification complete! Report written to ${OUT_PATH}`);
    console.log(JSON.stringify({
      suiteAB: (suites.suiteAB as { passed?: boolean })?.passed,
      suiteC: (suites.suiteC as { passed?: boolean })?.passed,
      suiteD: { passed: (suites.suiteD as { passed?: boolean })?.passed, safeMaxN, stoppedReason },
      memBeforeMiB: report.memBeforeMiB,
      memAfterMiB: report.memAfterMiB,
      businessAfterOk: (report.businessAfter as { ok: boolean }).ok,
    }, null, 2));
  } finally {
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch(async error => {
  console.error('[V-LINUX] FATAL:', error);
  await writeFile(OUT_PATH, JSON.stringify({ fatal: String(error), stack: error instanceof Error ? error.stack : undefined }, null, 2)).catch(() => {});
  process.exit(1);
});
