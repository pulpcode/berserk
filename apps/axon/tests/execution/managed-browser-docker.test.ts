import type { ChildProcessByStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { expect, test } from 'vitest';
import type { SandboxNetworkConfig } from '../../src/contracts/network.js';
import {
  browserStagingRoot,
  evaluateHumanTakeoverEgress,
  isManagedBrowserLoopbackTarget,
  ManagedBrowserDockerService,
  openManagedBrowserProxyTunnel,
  readLinuxMemAvailableMiB,
  type BridgeSpawner,
} from '../../src/execution/managed-browser-docker.js';
import { SandboxEgressProxy, type SandboxEgressCheckInput } from '../../src/execution/sandbox-network-proxy.js';
import { privateTargetPolicy } from '../../src/execution/sandbox-private-network.js';
import type { DockerRunner } from '../../src/execution/docker.js';
import { ApprovalEngine, SessionApprovalStore } from '../../src/pi/approval-engine.js';

test('ManagedBrowserDockerService builds hardened --network=none run args and enforces MemAvailable guard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-mb-docker-'));
  const memPath = join(root, 'meminfo');
  const calls: string[][] = [];
  const runner: DockerRunner = async args => {
    calls.push(args);
    if (args[0] === 'info') return { code: 0, stdout: Buffer.from('linux\n'), stderr: Buffer.alloc(0) };
    if (args[0] === 'ps') return { code: 0, stdout: Buffer.from(''), stderr: Buffer.alloc(0) };
    if (args[0] === 'image') return { code: 0, stdout: Buffer.from('sha256:abc\n'), stderr: Buffer.alloc(0) };
    return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  try {
    await writeFile(memPath, 'MemTotal:        4096000 kB\nMemAvailable:     262144 kB\n');
    expect(readLinuxMemAvailableMiB(memPath)).toBe(256);

    const svc = new ManagedBrowserDockerService({
      instanceId: 'test-instance',
      dataDir: root,
      enabled: true,
      image: 'axon-browser-runtime:headless-shell-1',
      cpus: 1.5,
      memoryMb: 512,
      shmMb: 128,
      tmpfsMb: 256,
      pidsLimit: 256,
      minHostAvailMb: 512,
      uid: 1000,
      gid: 1000,
      memInfoPath: memPath,
    }, runner);

    // Seed an orphan staging dir to verify initialize() cleans it
    const orphanDir = join(browserStagingRoot(root), 'old-browser-id');
    await mkdir(orphanDir, { recursive: true });
    await writeFile(join(orphanDir, 'stale.pdf'), '%PDF-1.4\n%%EOF');

    const status = await svc.initialize();
    expect(status.available).toBe(true);
    await expect(stat(orphanDir)).rejects.toMatchObject({ code: 'ENOENT' });

    // Hardened container arguments: zero host mounts, zero published ports, non-root, read-only, network=none
    const runArgs = svc.buildRunArgs('axon-browser-test-1', { sessionId: 'sess-1', seatId: 'seat-a' });
    expect(runArgs).toContain('--network=none');
    expect(runArgs).toContain('--read-only');
    expect(runArgs).toContain('--init');
    expect(runArgs).toContain('--cap-drop=ALL');
    expect(runArgs).toContain('--security-opt=no-new-privileges:true');
    expect(runArgs).toContain('--pull=never');
    expect(runArgs).toContain('1000:1000');
    expect(runArgs).toContain('512m');
    expect(runArgs).toContain('128m');
    expect(runArgs).toContain('256');
    expect(runArgs).not.toContain('--mount');
    expect(runArgs).not.toContain('-v');
    expect(runArgs).not.toContain('-p');
    expect(runArgs).not.toContain('--privileged');

    // Low Linux MemAvailable fails closed before launching container
    expect(() => svc.checkHostMemory()).toThrow('宿主机可用内存不足');

    await writeFile(memPath, 'MemTotal:        4096000 kB\nMemAvailable:    1048576 kB\n');
    expect(readLinuxMemAvailableMiB(memPath)).toBe(1024);
    expect(() => svc.checkHostMemory()).not.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('ManagedBrowserDockerService cleans orphan containers on startup and marks unavailable if cleanup unverified', async () => {
  const root = await mkdtemp(join(tmpdir(), 'axon-mb-orphan-'));
  const removed: string[] = [];
  const runner: DockerRunner = async args => {
    if (args[0] === 'info') return { code: 0, stdout: Buffer.from('linux\n'), stderr: Buffer.alloc(0) };
    if (args[0] === 'ps' && args.includes('--filter')) {
      const f = args[args.length - 1];
      if (f.startsWith('label=')) return { code: 0, stdout: Buffer.from('abcdef012345\n'), stderr: Buffer.alloc(0) };
      // Simulate lingering container when verifying failed rm
      if (f.includes('stubborn')) return { code: 0, stdout: Buffer.from('deadbeef1234\n'), stderr: Buffer.alloc(0) };
      return { code: 0, stdout: Buffer.from(''), stderr: Buffer.alloc(0) };
    }
    if (args[0] === 'rm') {
      if (args[2] === 'stubborn') return { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('rm failed') };
      removed.push(args[2]);
      return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    if (args[0] === 'image') return { code: 0, stdout: Buffer.from('sha256:123\n'), stderr: Buffer.alloc(0) };
    return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  };
  try {
    const svc = new ManagedBrowserDockerService({
      instanceId: 'orphan-owner',
      dataDir: root,
      enabled: true,
      image: 'axon-browser-runtime:1',
      cpus: 1.5, memoryMb: 512, shmMb: 128, tmpfsMb: 256, pidsLimit: 256, minHostAvailMb: 0, uid: 1000, gid: 1000,
    }, runner);
    expect((await svc.initialize()).available).toBe(true);
    expect(removed).toEqual(['abcdef012345']);

    // Unconfirmed removal must throw and mark service unavailable (never claim stopped)
    await expect(svc.remove('stubborn')).rejects.toThrow('无法确认托管浏览器容器已停止');
    expect(svc.status().available).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PD-1 evaluateHumanTakeoverEgress restricts private networks to explicit admin targets and hard-blocks all loopback (preserving ordinary Bash policy)', () => {
  const publicOpen: SandboxNetworkConfig = {
    enabled: true,
    policy: 'allow_public',
    allowedDomains: ['corp.example.com'],
    blockedDomains: ['evil.example.com'],
    privatePolicy: 'deny',
    allowPrivateTargets: [],
  };
  const askEmptyTargets: SandboxNetworkConfig = {
    enabled: true,
    policy: 'ask_unknown',
    allowedDomains: [],
    blockedDomains: [],
    privatePolicy: 'ask',
    allowPrivateTargets: [],
  };
  const restricted: SandboxNetworkConfig = {
    enabled: true,
    policy: 'ask_unknown',
    allowedDomains: ['intranet.example.com'],
    blockedDomains: ['evil.example.com'],
    privatePolicy: 'ask',
    allowPrivateTargets: ['10.0.0.0/8', 'https://ops.intranet:8443'],
  };
  const legacyWithLoopback: SandboxNetworkConfig = {
    enabled: true,
    policy: 'ask_unknown',
    allowedDomains: [],
    blockedDomains: [],
    privatePolicy: undefined,
    allowPrivateTargets: ['127.0.0.1', '::1', '10.1.2.3'],
  };
  const exec = { toolCallId: 't1', parameters: {} };

  // Hard denyRule always rejected
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'evil.example.com', port: 443, protocol: 'https', method: 'CONNECT',
    denyRule: { ruleId: 'network.blocked_domain', reason: '黑名单拦截' },
  }, publicOpen)).toMatchObject({ allowed: false, statusCode: 403 });

  // allow_public permits ordinary public domains directly (no popup), denies public IP literals
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'sso.partner.org', port: 443, protocol: 'https', method: 'CONNECT', targetKind: 'public',
  }, publicOpen)).toMatchObject({ allowed: true, statusCode: 200 });
  expect(evaluateHumanTakeoverEgress({
    exec, host: '1.1.1.1', port: 443, protocol: 'https', method: 'CONNECT', targetKind: 'public',
  }, publicOpen)).toMatchObject({ allowed: false, statusCode: 403 });

  // Restricted deployment (ask_unknown): allowlisted domain passes, unknown public domain fails 403 (no popup)
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'intranet.example.com', port: 443, protocol: 'https', method: 'CONNECT', targetKind: 'public',
    allowRule: { ruleId: 'network.allowed_domain', reason: '全局白名单' },
  }, restricted)).toMatchObject({ allowed: true, statusCode: 200 });
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'random-site.org', port: 443, protocol: 'https', method: 'CONNECT', targetKind: 'public',
  }, restricted)).toMatchObject({ allowed: false, statusCode: 403 });

  // PD-1 STRICT: privatePolicy='ask' with EMPTY allowPrivateTargets MUST REJECT (not auto-allow all RFC1918!)
  expect(evaluateHumanTakeoverEgress({
    exec, host: '10.1.2.3', port: 8080, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['10.1.2.3'],
  }, askEmptyTargets)).toMatchObject({ allowed: false, statusCode: 403 });

  // PD-1 STRICT: explicitly matched CIDR/origin passes; unmatched private target / mismatched origin port or scheme REJECTED
  expect(evaluateHumanTakeoverEgress({
    exec, host: '10.1.2.3', port: 8080, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['10.1.2.3'],
  }, restricted)).toMatchObject({ allowed: true, statusCode: 200 });
  expect(evaluateHumanTakeoverEgress({
    exec, host: '192.168.1.10', port: 80, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['192.168.1.10'],
  }, restricted)).toMatchObject({ allowed: false, statusCode: 403 });
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'ops.intranet', port: 8443, protocol: 'https', method: 'CONNECT', targetKind: 'private', resolvedAddresses: ['172.16.0.5'],
  }, restricted)).toMatchObject({ allowed: true, statusCode: 200 });
  expect(evaluateHumanTakeoverEgress({
    exec, host: 'ops.intranet', port: 80, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['172.16.0.5'],
  }, restricted)).toMatchObject({ allowed: false, statusCode: 403 });

  // privatePolicy='deny' rejects even if listed
  expect(evaluateHumanTakeoverEgress({
    exec, host: '10.1.2.3', port: 8080, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['10.1.2.3'],
  }, { ...restricted, privatePolicy: 'deny' })).toMatchObject({ allowed: false, statusCode: 403 });

  // R3 LOOPBACK HARD BLOCK: rejects ALL loopback including legacy deployments with 127.0.0.1/::1 listed
  expect(evaluateHumanTakeoverEgress({
    exec, host: '10.1.2.3', port: 80, protocol: 'http', method: 'GET', targetKind: 'private', resolvedAddresses: ['10.1.2.3'],
  }, legacyWithLoopback)).toMatchObject({ allowed: true, statusCode: 200 });
  for (const loopbackInput of [
    { host: '127.0.0.1', targetKind: 'loopback' as const, resolvedAddresses: ['127.0.0.1'] },
    { host: '127.0.0.2', targetKind: 'loopback' as const, resolvedAddresses: ['127.0.0.2'] },
    { host: '::1', targetKind: 'loopback' as const, resolvedAddresses: ['::1'] },
    { host: 'localhost', targetKind: 'loopback' as const, resolvedAddresses: ['127.0.0.1'] },
    { host: 'alias.example.com', targetKind: 'private' as const, resolvedAddresses: ['::ffff:127.0.0.1'] },
  ]) {
    expect(isManagedBrowserLoopbackTarget(loopbackInput), loopbackInput.host).toBe(true);
    expect(evaluateHumanTakeoverEgress({
      exec, port: 9222, protocol: 'http', method: 'GET', ...loopbackInput,
    }, legacyWithLoopback), loopbackInput.host).toMatchObject({ allowed: false, statusCode: 403 });
  }

  // Ordinary Bash sandbox policy in sandbox-private-network.ts stays preserved (ask+empty askable, legacy loopback askable)
  expect(privateTargetPolicy(askEmptyTargets)('private', '10.1.2.3', 80, 'http', ['10.1.2.3'])).toBe(true);
  expect(privateTargetPolicy(legacyWithLoopback)('loopback', '127.0.0.1', 8080, 'http', ['127.0.0.1'])).toBe(true);
});

test('openManagedBrowserProxyTunnel queues AXON-EXEC synchronously before same-batch FRAME_OPEN + FRAME_DATA over real UDS', async () => {
  const packFrame = (kind: number, connId: number, payload: Buffer = Buffer.alloc(0)) => {
    const h = Buffer.allocUnsafe(9);
    h.writeUInt8(kind, 0);
    h.writeUInt32BE(connId, 1);
    h.writeUInt32BE(payload.length, 5);
    return payload.length ? Buffer.concat([h, payload]) : h;
  };

  // Start real local HTTP upstream + real host UDS SandboxEgressProxy
  const upstream = createHttpServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = (upstream.address() as AddressInfo).port;

  const authorizedCalls: SandboxEgressCheckInput[] = [];
  const proxy = await SandboxEgressProxy.start({
    config: {
      enabled: true,
      policy: 'allow_public',
      allowedDomains: [],
      blockedDomains: [],
      privatePolicy: undefined,
      allowPrivateTargets: ['127.0.0.1'],
    },
    resolveDns: async () => [{ address: '127.0.0.1', family: 4 }],
    authorize: async input => {
      authorizedCalls.push(input);
      return { allowed: true, statusCode: 200, reason: 'ok' };
    },
  });

  const token = proxy.beginExecution({ toolCallId: 'exec-same-batch', parameters: { source: 'test' } });
  let activeToken: string | undefined = token;

  // Build an in-process synthetic bridge process (no Docker) so we can emit FRAME_OPEN + FRAME_DATA in ONE chunk
  const childEmitter = new EventEmitter() as EventEmitter & {
    stdin: Writable;
    stdout: Readable;
    stderr: Readable;
    exitCode: number | null;
    killed: boolean;
    kill: (sig?: string) => boolean;
  };
  const stdinStream = new PassThrough();
  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  childEmitter.stdin = stdinStream;
  childEmitter.stdout = stdoutStream;
  childEmitter.stderr = stderrStream;
  childEmitter.exitCode = null;
  childEmitter.killed = false;
  childEmitter.kill = () => {
    childEmitter.killed = true;
    childEmitter.exitCode = 0;
    childEmitter.emit('close', 0);
    return true;
  };
  const fakeSpawn: BridgeSpawner = () => childEmitter as unknown as ChildProcessByStdio<Writable, Readable, Readable>;

  const tunnelPromise = openManagedBrowserProxyTunnel('fake-browser', proxy.socketPath, () => activeToken, fakeSpawn);
  stdoutStream.write(packFrame(0, 0)); // FRAME_READY
  const tunnel = await tunnelPromise;

  const collected = new Map<number, Buffer[]>();
  const closedConns = new Map<number, () => void>();
  let rxBuf: Buffer = Buffer.alloc(0);
  stdinStream.on('data', (chunk: Buffer) => {
    rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
    while (rxBuf.length >= 9) {
      const kind = rxBuf.readUInt8(0);
      const connId = rxBuf.readUInt32BE(1);
      const len = rxBuf.readUInt32BE(5);
      if (rxBuf.length < 9 + len) break;
      const payload = rxBuf.subarray(9, 9 + len);
      rxBuf = rxBuf.subarray(9 + len);
      if (kind === 2) {
        const list = collected.get(connId) ?? [];
        list.push(Buffer.from(payload));
        collected.set(connId, list);
      } else if (kind === 3 || kind === 4) {
        closedConns.get(connId)?.();
      }
    }
  });

  try {
    // Emit FRAME_OPEN + FRAME_DATA in ONE SINGLE BUFFER (same tick, before UDS 'connect' fires!).
    // Note: keep write-half open until server replies (Connection: close), just like Chromium HTTP/1.1 proxy clients.
    const done1 = new Promise<void>(resolve => closedConns.set(1, resolve));
    const httpReq = Buffer.from(
      `GET http://batch.example.test:${upstreamPort}/same-tick HTTP/1.1\r\nHost: batch.example.test:${upstreamPort}\r\nConnection: close\r\n\r\n`,
      'utf8',
    );
    stdoutStream.write(Buffer.concat([
      packFrame(1, 1),
      packFrame(2, 1, httpReq),
    ]));
    await done1;

    const reply1 = Buffer.concat(collected.get(1) ?? []).toString('utf8');
    expect(reply1).toContain('HTTP/1.1 200 OK');
    expect(reply1).toContain('"path":"/same-tick"');
    expect(authorizedCalls).toHaveLength(1);
    expect(authorizedCalls[0].exec.toolCallId).toBe('exec-same-batch');

    // When getActiveProxyToken() returns undefined, same-batch OPEN+DATA fails closed with 403 without hitting authorize
    activeToken = undefined;
    const done2 = new Promise<void>(resolve => closedConns.set(2, resolve));
    stdoutStream.write(Buffer.concat([
      packFrame(1, 2),
      packFrame(2, 2, httpReq),
    ]));
    await done2;
    const reply2 = Buffer.concat(collected.get(2) ?? []).toString('utf8');
    expect(reply2).toContain('HTTP/1.1 403 Forbidden');
    expect(authorizedCalls).toHaveLength(1);

    // Bug #9 regression: resetConnections() tears down pooled keep-alive proxy sockets with FRAME_CLOSE
    activeToken = token;
    const done3 = new Promise<void>(resolve => closedConns.set(3, resolve));
    stdoutStream.write(packFrame(1, 3)); // open idle keep-alive socket connId=3
    await new Promise(resolve => setTimeout(resolve, 20));
    tunnel.resetConnections();
    await done3;
  } finally {
    await tunnel.close();
    await proxy.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test('plan mode whitelist GET/HEAD does NOT cover HTTPS CONNECT (approval-engine.ts:101)', async () => {
  const store = new SessionApprovalStore();
  const records: unknown[] = [];
  const engine = new ApprovalEngine({
    mode: 'plan',
    store,
    authorize: () => {},
    reviewer: { review: async () => { throw new Error('plan mode must not prompt'); } },
  });
  const invocation = {
    workspaceId: 'ws-1', sessionId: 's-1', requestId: 'r-1', seatId: 'seat-a',
    origin: { kind: 'main' as const },
    authorize: () => {},
    record: (entry: unknown) => { records.push(entry); },
  };

  // Whitelisted plain HTTP GET is allowed in plan mode
  const httpGet = await engine.evaluateNetworkEgress({
    toolCallId: 'c1', parameters: {}, host: 'water.example.com', port: 80, protocol: 'http', method: 'GET',
    targetKind: 'public', allowRule: { ruleId: 'network.allowed_domain', reason: '全局白名单' },
  }, invocation);
  expect(httpGet.allowed).toBe(true);

  // Whitelisted HTTPS CONNECT MUST be denied in plan mode (403 mode.plan)
  const httpsConnect = await engine.evaluateNetworkEgress({
    toolCallId: 'c2', parameters: {}, host: 'water.example.com', port: 443, protocol: 'https', method: 'CONNECT',
    targetKind: 'public', allowRule: { ruleId: 'network.allowed_domain', reason: '全局白名单' },
  }, invocation);
  expect(httpsConnect.allowed).toBe(false);
  expect(httpsConnect.statusCode).toBe(403);
});
