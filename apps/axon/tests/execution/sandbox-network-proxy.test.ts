import { spawn } from 'node:child_process';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { connect as netConnect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openContainerProxyTunnel, SandboxEgressProxy, type SandboxEgressCheckInput } from '../../src/execution/sandbox-network-proxy.js';
import { ApprovalEngine, SessionApprovalStore, WebHumanReviewer } from '../../src/pi/approval-engine.js';
import { packageContent } from '../../src/skills/package.js';
import { SkillService } from '../../src/skills/service.js';
import { packageMethod } from '../../src/resources/skill-package.js';
import { loadConfig } from '../../src/server/config.js';
import { DockerExecutionService } from '../../src/execution/docker.js';
import { SessionService } from '../../src/session/session-service.js';
import { createApp } from '../../src/server/app.js';
import { fakeRuntime, testConfig } from '../pi/fake-runtime.js';
import type { ConfirmationInteraction } from '../../src/contracts/interactions.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function startLocalUpstream(): Promise<{ port: number }> {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, host: req.headers.host, path: req.url }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port };
}

function proxyGet(socketPath: string, targetUrl: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      socketPath,
      method: 'GET',
      path: targetUrl,
      headers: { Host: new URL(targetUrl).host },
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('skill network frontmatter & config parsing', () => {
  it('parses sandbox network env defaults to enabled + ask_unknown and rejects invalid patterns', () => {
    const cfg = loadConfig({ LAB_AUTH_MODE: 'test', LAB_LISTEN_HOST: '127.0.0.1' });
    expect(cfg.sandboxNetwork).toEqual({
      enabled: true,
      policy: 'ask_unknown',
      allowedDomains: [],
      blockedDomains: [],
      privatePolicy: 'deny',
      allowPrivateTargets: [],
    });
    const custom = loadConfig({
      LAB_AUTH_MODE: 'test',
      LAB_LISTEN_HOST: '127.0.0.1',
      LAB_SANDBOX_ALLOWED_DOMAINS: 'API.Example.com, *.weather.gov.cn ',
    });
    expect(custom.sandboxNetwork?.allowedDomains).toEqual(['api.example.com', '*.weather.gov.cn']);
    expect(() => loadConfig({ LAB_AUTH_MODE: 'test', LAB_LISTEN_HOST: '127.0.0.1', LAB_SANDBOX_ALLOWED_DOMAINS: '*.com' })).toThrow('无效域名');
    expect(() => loadConfig({ LAB_AUTH_MODE: 'test', LAB_LISTEN_HOST: '127.0.0.1', LAB_SANDBOX_ALLOWED_DOMAINS: '127.0.0.1' })).toThrow('无效域名');
  });

  it('rejects malformed private policy and ranges before startup', () => {
    const env = { LAB_AUTH_MODE: 'test', LAB_LISTEN_HOST: '127.0.0.1' };
    expect(() => loadConfig({ ...env, LAB_SANDBOX_PRIVATE_NETWORK_POLICY: 'allow' })).toThrow('PRIVATE_NETWORK_POLICY');
    for (const entry of ['10.0.0.0/33','fd00::/129','10.0.0.0/-1','http://api/path','*',',','http://user:pass@api']) {
      expect(() => loadConfig({ ...env, LAB_SANDBOX_ALLOW_PRIVATE_TARGETS: entry })).toThrow('ALLOW_PRIVATE_TARGETS');
    }
  });

  it('validates SKILL.md network.allowedDomains and folds it into packageDigest without altering plain skills', () => {
    const plainMd = '---\nname: weather-tool\ndescription: 查询天气\n---\n步骤说明\n';
    const withDomainsA = '---\nname: weather-tool\ndescription: 查询天气\nnetwork:\n  allowedDomains:\n    - api.weather.example.com\n    - "*.meteo.example.org"\n---\n步骤说明\n';
    const withDomainsB = '---\nname: weather-tool\ndescription: 查询天气\nnetwork:\n  allowedDomains:\n    - other.weather.example.com\n---\n步骤说明\n';
    const badDomains = '---\nname: weather-tool\ndescription: 查询天气\nnetwork:\n  allowedDomains:\n    - 169.254.169.254\n---\n步骤说明\n';

    const plain = packageContent([{ path: 'SKILL.md', contentBase64: Buffer.from(plainMd).toString('base64') }]);
    expect(plain.validation.valid).toBe(true);
    expect(plain.content.network).toBeUndefined();

    const pkgA = packageContent([{ path: 'SKILL.md', contentBase64: Buffer.from(withDomainsA).toString('base64') }]);
    const pkgB = packageContent([{ path: 'SKILL.md', contentBase64: Buffer.from(withDomainsB).toString('base64') }]);
    expect(pkgA.validation.valid).toBe(true);
    expect(pkgA.validation.extensions).toEqual([]);
    expect(pkgA.content.network).toEqual({ allowedDomains: ['api.weather.example.com', '*.meteo.example.org'] });
    expect(pkgA.packageDigest).not.toBe(plain.packageDigest);
    expect(pkgA.packageDigest).not.toBe(pkgB.packageDigest);

    const invalid = packageContent([{ path: 'SKILL.md', contentBase64: Buffer.from(badDomains).toString('base64') }]);
    expect(invalid.validation.valid).toBe(false);
    expect(invalid.validation.issues.some(i => i.code === 'NETWORK_POLICY_INVALID')).toBe(true);
  });
});

describe('SandboxEgressProxy SSRF, skill whitelist, session trust & disconnect cleanup', () => {
  async function inspect(policy?: string, targets?: string) {
    const config = loadConfig({
      LAB_AUTH_MODE: 'test', LAB_LISTEN_HOST: '127.0.0.1', LAB_SANDBOX_NETWORK_POLICY: 'allow_public',
      LAB_SANDBOX_PRIVATE_NETWORK_POLICY: policy, LAB_SANDBOX_ALLOW_PRIVATE_TARGETS: targets,
      LAB_SANDBOX_ALLOWED_DOMAINS: 'trusted.example.com',
    }).sandboxNetwork!;
    let last: SandboxEgressCheckInput;
    const proxy = await SandboxEgressProxy.start({
      config, defaultExecution: { toolCallId: 'probe', parameters: {} },
      matchActivatedSkillDomain: host => host.startsWith('skill.') ? 'weather' : undefined,
      resolveDns: async host => {
        if (host === 'offline') throw new Error('offline');
        const ips = host === 'mixed' ? ['10.2.0.1','8.8.8.8'] : host === 'split' ? ['10.2.0.1','10.3.0.1']
          : host.endsWith('.public.com') ? ['8.8.8.8'] : ['10.2.0.2','10.2.0.1','10.2.0.2'];
        return ips.map(address => ({ address, family: 4 }));
      },
      authorize: async input => {
        last = input;
        return { allowed: false, reason: 'test stops before dialing' };
      },
    });
    cleanups.push(() => proxy.close());
    return async (host: string) => {
      const result = await proxyGet(proxy.socketPath, 'http://' + host + '/');
      return { ...last, ...result };
    };
  }

  it('limits ask to all resolved addresses, with no automatic rule for private hosts or IP literals', async () => {
    const check = await inspect('ask', '10.2.0.0/16,fd12::/48');
    for (const host of ['10.2.0.1','[fd12::a]','trusted.example.com','skill.example.com','service.internal']) {
      const item = await check(host);
      expect(item.targetKind).toBe('private');
      expect(item.allowRule).toBeUndefined();
      expect(item.denyRule).toBeUndefined();
    }
    expect((await check('service.internal')).resolvedAddresses).toEqual(['10.2.0.1','10.2.0.2']);
    for (const host of ['10.3.0.1','[fd13::a]','mixed','split']) expect((await check(host)).body).toContain('策略已拦截');
    expect((await check('offline')).status).toBe(502);
    expect((await check('skill.public.com')).allowRule?.skillId).toBe('weather');
    expect((await check('api.public.com')).allowRule?.ruleId).toBe('network.public_policy');
    const ip = await check('8.8.8.8');
    expect(ip.targetKind).toBe('public');
    expect(ip.allowRule).toBeUndefined();
  });

  it('keeps CIDRs within the configured IP family and origins bound to their exact host', async () => {
    const ipv6 = await inspect('ask', '::/0');
    expect((await ipv6('[fd12::a]')).targetKind).toBe('private');
    expect((await ipv6('10.2.0.1')).denyRule).toBeDefined();
    const origins = await inspect('ask', 'http://10.2.0.1:8080,http://10.2.0.2:8080');
    expect((await origins('10.2.0.1:8080')).targetKind).toBe('private');
    expect((await origins('service.internal:8080')).denyRule).toBeDefined();
    const ips = await inspect('ask', '10.2.0.1,10.2.0.2');
    expect((await ips('service.internal:8080')).targetKind).toBe('private');
  });

  it('distinguishes opt-in, explicit deny and legacy exceptions, never opening special targets', async () => {
    const ask = await inspect('ask');
    expect((await ask('192.168.1.1')).targetKind).toBe('private');
    const legacy = await inspect(undefined, 'http://service:8080,169.254.169.254,168.63.129.16,fd00:ec2::254');
    expect((await legacy('service:8080')).targetKind).toBe('private');
    expect((await legacy('service:8081')).denyRule).toBeDefined();
    const deny = await inspect('deny', '10.2.0.0/16');
    expect((await deny('10.2.0.1')).denyRule).toBeDefined();
    const broad = await inspect('ask', '0.0.0.0/0,::/0,127.0.0.1');
    for (const check of [ask, legacy, broad]) {
      for (const host of ['127.0.0.1','[::1]','localhost','169.254.169.254','168.63.129.16','[fd00:ec2::254]','[fe80::1]','metadata.google.internal']) {
        expect((await check(host)).denyRule?.ruleId, host).toBe('network.ssrf_blocked');
      }
    }
  });

  it('hard-blocks private/loopback/metadata/DNS-rebinding SSRF before prompting reviewer', async () => {
    let reviewerCalled = 0;
    const records: Array<Record<string, unknown>> = [];
    const store = new SessionApprovalStore();
    const engine = new ApprovalEngine({
      mode: 'auto',
      store,
      authorize: () => {},
      reviewer: new WebHumanReviewer(async item => {
        reviewerCalled++;
        return { ...item, status: 'approved', resolvedAt: new Date().toISOString() };
      }),
    });
    const proxy = await SandboxEgressProxy.start({
      config: { enabled: true, policy: 'ask_unknown', allowedDomains: ['rebind.example.com'], blockedDomains: ['evil.example.com'], allowPrivateTargets: [] },
      defaultExecution: { toolCallId: 'call-1', parameters: { command: 'python fetch.py' } },
      resolveDns: async host => {
        if (host === 'rebind.example.com') return [{ address: '127.0.0.1', family: 4 }];
        if (host === 'meta-alias.example.com') return [{ address: '169.254.169.254', family: 4 }];
        return [{ address: '93.184.216.34', family: 4 }];
      },
      authorize: (input, signal) => engine.evaluateNetworkEgress({
        toolCallId: input.exec.toolCallId,
        parameters: input.exec.parameters,
        host: input.host,
        port: input.port,
        protocol: input.protocol,
        method: input.method,
        targetKind: input.targetKind,
        resolvedAddresses: input.resolvedAddresses,
        denyRule: input.denyRule,
        allowRule: input.allowRule,
      }, {
        workspaceId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(), seatId: 'test-seat',
        origin: { kind: 'main' }, authorize: () => {}, record: data => records.push(data),
      }, signal),
    });
    cleanups.push(() => proxy.close());

    for (const url of [
      'http://127.0.0.1:8080/secret',
      'http://10.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:4310/api/info',
      'http://service.internal/health',
      'http://[::ffff:127.0.0.1]/',
      'http://rebind.example.com/steal',
      'http://meta-alias.example.com/iam',
      'http://evil.example.com/payload',
      'http://public.example.com:22/',
    ]) {
      const res = await proxyGet(proxy.socketPath, url);
      expect(res.status, url).toBe(403);
    }
    expect(reviewerCalled).toBe(0);
    expect(records.every(r => (r.policy as { decision: string }).decision === 'deny')).toBe(true);
  });

  it('prompts even for a skill resolving to legacy loopback, prompts once for unknown domain with session trust, and cancels on client socket close', async () => {
    const upstream = await startLocalUpstream();
    const store = new SessionApprovalStore();
    const pending: Array<{ item: ConfirmationInteraction; resolve: (item: ConfirmationInteraction) => void; aborted: Promise<void> }> = [];
    const engine = new ApprovalEngine({
      mode: 'auto',
      store,
      authorize: () => {},
      reviewer: new WebHumanReviewer((item, signal) => new Promise<ConfirmationInteraction>((resolve, reject) => {
        const aborted = new Promise<void>(onAbort => {
          signal?.addEventListener('abort', () => {
            onAbort();
            reject(new Error('client disconnected'));
          }, { once: true });
        });
        pending.push({ item, resolve, aborted });
      })),
    });
    const proxy = await SandboxEgressProxy.start({
      config: { enabled: true, policy: 'ask_unknown', allowedDomains: [], blockedDomains: [], allowPrivateTargets: ['127.0.0.1'] },
      defaultExecution: { toolCallId: 'call-net', parameters: { command: 'python fetch.py' } },
      matchActivatedSkillDomain: host => host === 'skill-api.example.test' ? 'skill-weather' : undefined,
      resolveDns: async () => [{ address: '127.0.0.1', family: 4 }],
      authorize: (input, signal) => engine.evaluateNetworkEgress({
        toolCallId: input.exec.toolCallId,
        parameters: input.exec.parameters,
        host: input.host,
        port: input.port,
        protocol: input.protocol,
        method: input.method,
        targetKind: input.targetKind,
        resolvedAddresses: input.resolvedAddresses,
        denyRule: input.denyRule,
        allowRule: input.allowRule,
      }, {
        workspaceId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(), seatId: 'test-seat',
        origin: { kind: 'main' }, authorize: () => {}, record: () => {},
      }, signal),
    });
    cleanups.push(() => proxy.close());

    const skillRequest = proxyGet(proxy.socketPath, `http://skill-api.example.test:${upstream.port}/v1`);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    const skill = pending.shift()!;
    expect(skill.item.action.payload).toMatchObject({ targetKind: 'loopback', resolvedAddresses: ['127.0.0.1'] });
    skill.resolve({ ...skill.item, status: 'approved', approvedScope: 'once', resolvedAt: new Date().toISOString() });
    const skillRes = await skillRequest;
    expect(skillRes.status).toBe(200);
    expect(JSON.parse(skillRes.body)).toMatchObject({ ok: true, path: '/v1' });
    expect(pending).toHaveLength(0);

    // 2. Unknown domain prompts; approving for session allows second request without re-prompting
    const firstUnknown = proxyGet(proxy.socketPath, `http://unknown.example.test:${upstream.port}/first`);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].item.action.payload).toMatchObject({ type: 'network', host: 'unknown.example.test', sessionKey: `network:http://unknown.example.test:${upstream.port}` });
    pending[0].resolve({ ...pending[0].item, status: 'approved', approvedScope: 'session', resolvedAt: new Date().toISOString() });
    expect((await firstUnknown).status).toBe(200);

    const secondUnknown = await proxyGet(proxy.socketPath, `http://unknown.example.test:${upstream.port}/second`);
    expect(secondUnknown.status).toBe(200);
    expect(pending).toHaveLength(1);

    // 3. Client disconnecting mid-wait immediately aborts the pending confirmation
    const rawClient = netConnect(proxy.socketPath, () => {
      rawClient.write(`GET http://hang.example.test:${upstream.port}/slow HTTP/1.1\r\nHost: hang.example.test:${upstream.port}\r\n\r\n`);
    });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    rawClient.destroy();
    await pending[1].aborted;

    // 4. Bug #12 regression: CONNECT client abruptly closing mid-authorization must not emit unhandled EPIPE
    const connectClient = netConnect(proxy.socketPath, () => {
      connectClient.write('CONNECT aborted-connect.example.test:443 HTTP/1.1\r\nHost: aborted-connect.example.test:443\r\n\r\n');
    });
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    connectClient.destroy();
    await pending[2].aborted;
    // Wait a tick to ensure any deferred Socket.end write EPIPE error would have fired
    await new Promise(resolve => setTimeout(resolve, 50));
    const afterRes = await proxyGet(proxy.socketPath, `http://unknown.example.test:${upstream.port}/after-epipe`);
    expect(afterRes.status).toBe(200);
  });

  it('checks CONNECT against the configured origin before opening any tunnel', async () => {
    const checks: SandboxEgressCheckInput[] = [];
    const proxy = await SandboxEgressProxy.start({
      config: {
        enabled: true, policy: 'allow_public', allowedDomains: [], blockedDomains: [],
        privatePolicy: 'ask', allowPrivateTargets: ['https://internal-api:8443'],
      },
      defaultExecution: { toolCallId: 'probe', parameters: {} },
      resolveDns: async () => [{ address: '10.1.2.3', family: 4 }],
      authorize: async input => {
        checks.push(input);
        return { allowed: false, reason: '用户拒绝' };
      },
    });
    cleanups.push(() => proxy.close());
    const connect = (target: string) => new Promise<string>((resolve, reject) => {
      const socket = netConnect(proxy.socketPath, () => {
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
      });
      let response = '';
      socket.setEncoding('utf8');
      socket.on('data', chunk => { response += chunk; });
      socket.once('error', reject);
      socket.once('end', () => resolve(response));
    });
    expect(await connect('internal-api:8443')).toContain('用户拒绝');
    expect(checks[0]).toMatchObject({ targetKind: 'private', protocol: 'https', method: 'CONNECT', resolvedAddresses: ['10.1.2.3'] });
    expect(checks[0].allowRule).toBeUndefined();
    expect(await connect('internal-api:443')).toContain('策略已拦截');
    expect(await connect('[::1]:8443')).toContain('回环');
    expect(await connect('127.1:8443')).toContain('回环');
    await connect('0x08080808:443');
    expect(checks.at(-1)).toMatchObject({ host: '8.8.8.8', targetKind: 'public' });
    expect(checks.at(-1)?.allowRule).toBeUndefined();
    expect((await proxyGet(proxy.socketPath, 'http://internal-api:8443/')).body).toContain('策略已拦截');
  });

  it('end-to-end exercises container-proxy-bridge.py stdio mux with real Python urllib SSRF block and domain approval', async () => {
    const upstream = await startLocalUpstream();
    // Reserve a free loopback port for container-proxy-bridge.py
    const probeServer = createNetServer();
    await new Promise<void>(resolve => probeServer.listen(0, '127.0.0.1', resolve));
    const bridgePort = (probeServer.address() as AddressInfo).port;
    await new Promise<void>(resolve => probeServer.close(() => resolve()));

    const store = new SessionApprovalStore();
    const pending: Array<{ item: ConfirmationInteraction; resolve: (item: ConfirmationInteraction) => void }> = [];
    const engine = new ApprovalEngine({
      mode: 'auto',
      store,
      authorize: () => {},
      reviewer: new WebHumanReviewer(item => new Promise<ConfirmationInteraction>(resolve => {
        pending.push({ item, resolve });
      })),
    });
    const proxy = await SandboxEgressProxy.start({
      config: { enabled: true, policy: 'ask_unknown', allowedDomains: [], blockedDomains: [], allowPrivateTargets: ['127.0.0.1'] },
      resolveDns: async host => host === 'ssrf.example.test'
        ? [{ address: '169.254.169.254', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }],
      authorize: (input, signal) => engine.evaluateNetworkEgress({
        toolCallId: input.exec.toolCallId,
        parameters: input.exec.parameters,
        host: input.host,
        port: input.port,
        protocol: input.protocol,
        method: input.method,
        targetKind: input.targetKind,
        resolvedAddresses: input.resolvedAddresses,
        denyRule: input.denyRule,
        allowRule: input.allowRule,
      }, {
        workspaceId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(), seatId: 'test-seat',
        origin: { kind: 'subagent', subagentId: 'sub-1', displayName: '采集专家' }, authorize: () => {}, record: () => {},
      }, signal),
    });
    cleanups.push(() => proxy.close());

    const bridgePath = fileURLToPath(new URL('../../src/execution/container-proxy-bridge.py', import.meta.url));
    const bridgeCode = await readFile(bridgePath, 'utf8');
    const tunnel = await openContainerProxyTunnel('local-python-test', proxy.socketPath, () =>
      spawn('python3', ['-I', '-u', '-c', bridgeCode], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, AXON_BRIDGE_PORT: String(bridgePort) },
      }),
    );
    cleanups.push(() => tunnel.close());

    const token = proxy.beginExecution({ toolCallId: 'bash-sub-1', parameters: { command: 'python3 probe.py' }, subagentId: 'sub-1' });
    // Create a local per-call forwarder matching call-supervisor.py's AXON-TOKEN greeting
    const callForwarder = createNetServer(client => {
      const peer = netConnect({ host: '127.0.0.1', port: bridgePort }, () => {
        peer.write(`AXON-TOKEN ${token}\n`);
        client.pipe(peer);
        peer.pipe(client);
      });
      client.on('error', () => peer.destroy());
      peer.on('error', () => client.destroy());
    });
    await new Promise<void>(resolve => callForwarder.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>(resolve => callForwarder.close(() => resolve())));
    const forwardPort = (callForwarder.address() as AddressInfo).port;

    const pyClientCode = [
      'import json, os, urllib.request, urllib.error',
      'out = {}',
      'for key, url in [("ssrf", "http://ssrf.example.test/iam"), ("ok", f"http://approved.example.test:' + String(upstream.port) + '/data")]:',
      '    try:',
      '        with urllib.request.urlopen(url, timeout=10) as r:',
      '            out[key] = {"status": r.status, "body": json.loads(r.read().decode())}',
      '    except urllib.error.HTTPError as e:',
      '        out[key] = {"status": e.code}',
      'print(json.dumps(out))',
    ].join('\n');

    const pyDone = new Promise<string>((resolve, reject) => {
      const proc = spawn('python3', ['-c', pyClientCode], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          HTTP_PROXY: `http://127.0.0.1:${forwardPort}`,
          http_proxy: `http://127.0.0.1:${forwardPort}`,
        },
      });
      const chunks: Buffer[] = [];
      const errs: Buffer[] = [];
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.stderr.on('data', (c: Buffer) => errs.push(c));
      proc.on('close', code => code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error(Buffer.concat(errs).toString('utf8'))));
    });

    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].item.origin).toMatchObject({ kind: 'subagent', displayName: '采集专家' });
    expect(pending[0].item.action.payload).toMatchObject({ type: 'network', host: 'approved.example.test' });
    pending[0].resolve({ ...pending[0].item, status: 'approved', approvedScope: 'once', resolvedAt: new Date().toISOString() });

    const pyResult = JSON.parse(await pyDone);
    proxy.endExecution(token);
    expect(pyResult).toEqual({
      ssrf: { status: 403 },
      ok: { status: 200, body: { ok: true, host: `approved.example.test:${upstream.port}`, path: '/data' } },
    });
  });
});

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('bridges real --network=none Docker container Python urllib with SSRF block and domain confirmation', async () => {
  const upstream = await startLocalUpstream();
  const dir = await mkdtemp(join(tmpdir(), 'sandbox-net-docker-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const config = {
    ...testConfig(dir, { agentRunTimeoutMs: 30_000 }),
    sandboxNetwork: {
      enabled: true,
      policy: 'ask_unknown' as const,
      allowedDomains: [],
      blockedDomains: [],
      allowPrivateTargets: [`http://127.0.0.1:${upstream.port}`, '127.0.0.1'],
    },
  };
  const scriptName = 'net_probe.py';
  const fake = await fakeRuntime(config, (_ctx, index) => index === 0
    ? { tools: [{ name: 'bash', arguments: { command: `python3 /workspace/${scriptName}` } }] }
    : { text: '网络探针完成' });
  const execution = new DockerExecutionService({ instanceId: randomUUID(), image });
  const lab = await SessionService.create(config, fake.runtime, execution);
  cleanups.push(() => lab.close());
  lab.dnsResolver = async host => {
    if (host === 'ssrf-meta.example.test') return [{ address: '169.254.169.254', family: 4 }];
    if (host === 'weather.example.test') return [{ address: '127.0.0.1', family: 4 }];
    return [{ address: '10.0.0.1', family: 4 }];
  };
  const app = await createApp(lab);
  cleanups.push(() => app.close());
  const session = await lab.createSession();
  const workspaceDir = lab.files.filesDirectory(session.workspaceId);
  await writeFile(join(workspaceDir, scriptName), [
    'import json, urllib.request, urllib.error',
    'results = {}',
    'for label, url in [("ssrf_ip", "http://169.254.169.254/latest"), ("ssrf_dns", "http://ssrf-meta.example.test/iam"), ("public", f"http://weather.example.test:' + String(upstream.port) + '/forecast")]:',
    '    try:',
    '        with urllib.request.urlopen(url, timeout=10) as resp:',
    '            results[label] = {"status": resp.status, "body": json.loads(resp.read().decode())}',
    '    except urllib.error.HTTPError as err:',
    '        results[label] = {"status": err.code}',
    'with open("/workspace/net_result.json", "w") as out:',
    '    json.dump(results, out)',
  ].join('\n'));

  const run = lab.start(session.id, '执行网络测试');
  const done = run.run(() => {});
  await vi.waitFor(() => {
    const pending = lab.get(session.id).interactions?.find(item => item.status === 'pending');
    expect(pending?.kind).toBe('confirmation');
  }, { timeout: 15_000 });
  const pendingItem = lab.get(session.id).interactions!.find(item => item.status === 'pending') as ConfirmationInteraction;
  expect(pendingItem.action.payload).toMatchObject({ type: 'network', host: 'weather.example.test', port: upstream.port });
  const res = await app.inject({
    method: 'POST',
    url: `/api/sessions/${session.id}/interactions/${pendingItem.interactionId}/response`,
    payload: { requestId: run.requestId, kind: 'confirmation', decision: 'approve_session' },
  });
  expect(res.statusCode).toBe(200);
  await done;

  const output = JSON.parse(await readFile(join(workspaceDir, 'net_result.json'), 'utf8'));
  expect(output).toEqual({
    ssrf_ip: { status: 403 },
    ssrf_dns: { status: 403 },
    public: { status: 200, body: { ok: true, host: `weather.example.test:${upstream.port}`, path: '/forecast' } },
  });
  await lab.close();
  const restored = await SessionService.create(config, fake.runtime);
  cleanups.push(() => restored.close());
  expect(restored.get(session.id).recoveryWarning).toBeUndefined();
  expect(restored.get(session.id).interactions).toMatchObject([{ status: 'approved', approvedScope: 'session', execution: 'succeeded' }]);
}, 60_000);

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('enforces subagent seccomp client-only sockets, activated Skill network.allowedDomains, and bubbled confirmation', async () => {
  const upstream = await startLocalUpstream();
  const dir = await mkdtemp(join(tmpdir(), 'sandbox-subagent-net-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const config = {
    ...testConfig(dir, { agentRunTimeoutMs: 30_000 }),
    sandboxNetwork: {
      enabled: true,
      policy: 'ask_unknown' as const,
      allowedDomains: [],
      blockedDomains: [],
      allowPrivateTargets: [`http://127.0.0.1:${upstream.port}`, '127.0.0.1'],
    },
  };
  let skillId = '';
  let skillRoot = '';
  const fake = await fakeRuntime(config, (ctx, index) => {
    if (index === 0) return { tools: [{ name: 'subagent', arguments: { agent: 'net-worker', task: '执行联网技能脚本', skillId } }] };
    if (!ctx.systemPrompt?.includes('你是子 Agent')) return { text: '父任务汇总完成' };
    if (!ctx.messages.some(item => item.role === 'toolResult')) {
      return { tools: [{ name: 'bash', arguments: { command: `python3 ${skillRoot}/scripts/fetch.py` } }] };
    }
    const last = ctx.messages.findLast(item => item.role === 'toolResult');
    const text = last?.role === 'toolResult' && last.content[0]?.type === 'text' ? last.content[0].text : '';
    return { text: `子任务结果：${text}` };
  });
  const execution = new DockerExecutionService({ instanceId: randomUUID(), image });
  const lab = await SessionService.create(config, fake.runtime, execution);
  cleanups.push(() => lab.close());
  lab.dnsResolver = async host => {
    if (host === 'skill-api.example.test' || host === 'sub-ask.example.test') {
      return [{ address: '127.0.0.1', family: 4 }];
    }
    return [{ address: '10.0.0.1', family: 4 }];
  };
  lab.skills.close();
  lab.skills = await SkillService.open(dir);
  const actor = { userId: 'fixture-admin', assertAdministrator() {} };
  const skillMarkdown = [
    '---',
    'name: weather-fetcher',
    'description: 获取外部气象接口数据',
    'network:',
    '  allowedDomains:',
    '    - skill-api.example.test',
    '---',
    '使用 scripts/fetch.py 拉取数据。',
  ].join('\n');
  const fetchScript = [
    'import errno, json, socket, urllib.request',
    'checks = {}',
    's = socket.socket(socket.AF_INET, socket.SOCK_STREAM)',
    'try:',
    '    s.bind(("127.0.0.1", 0))',
    '    checks["bind"] = "allowed"',
    'except OSError as exc:',
    '    checks["bind_errno"] = exc.errno',
    'finally:',
    '    s.close()',
    'try:',
    '    r = socket.socket(socket.AF_INET, socket.SOCK_RAW)',
    '    r.close()',
    '    checks["raw"] = "allowed"',
    'except OSError as exc:',
    '    checks["raw_errno"] = exc.errno',
    `with urllib.request.urlopen("http://skill-api.example.test:${upstream.port}/skill-ok", timeout=10) as resp:`,
    '    checks["skill_approved"] = json.loads(resp.read().decode())["path"]',
    `with urllib.request.urlopen("http://sub-ask.example.test:${upstream.port}/sub-ok", timeout=10) as resp:`,
    '    checks["sub_approved"] = json.loads(resp.read().decode())["path"]',
    'print(json.dumps(checks))',
  ].join('\n');
  const draft = await lab.skills.create(actor, {
    clientActionId: randomUUID(),
    files: [
      { path: 'SKILL.md', contentBase64: Buffer.from(skillMarkdown).toString('base64') },
      { path: 'scripts/fetch.py', contentBase64: Buffer.from(fetchScript).toString('base64') },
    ],
  });
  skillId = draft.skill.skillId;
  await lab.skills.setPolicy(actor, skillId, { expectedRevision: 0, mode: 'all', seatIds: [], clientActionId: randomUUID() });
  const published = await lab.skills.publish(actor, skillId, {
    expectedDraftRevision: draft.draft!.draftRevision,
    expectedCurrentRevisionId: null,
    releaseNotes: '启用受控域名白名单',
    clientActionId: randomUUID(),
  });
  const resolvedMethod = packageMethod(await lab.skills.resolve(published, lab.skillPrincipal('test-seat')));
  skillRoot = resolvedMethod.resourceRoot!;

  const childExpert = await lab.capabilities.registerExpert({
    expertId: 'net-worker',
    name: '联网采集子专家',
    description: '执行联网脚本',
    instructions: '运行激活技能包内的脚本。',
    releaseVersion: '1.0.0',
    system: false,
    selectable: false,
    modes: ['delegated'],
    allowedTools: ['bash', 'read'],
    skills: [],
  });
  const parentTeam = await lab.capabilities.registerExpert({
    expertId: 'net-team',
    name: '联网协调专家',
    description: '协调子专家',
    instructions: '委派子专家执行。',
    releaseVersion: '1.0.0',
    system: false,
    selectable: true,
    modes: ['interactive'],
    allowedTools: ['subagent', 'bash', 'read'],
    skills: [],
    delegateExperts: [{ expertId: childExpert.expertId, revisionId: childExpert.revisionId }],
  });
  const app = await createApp(lab);
  cleanups.push(() => app.close());
  const session = await lab.createSession(undefined, undefined, undefined, undefined, undefined, {
    expertRef: { expertId: parentTeam.expertId, revisionId: parentTeam.revisionId },
    expectedDigest: parentTeam.digest,
    clientActionId: randomUUID(),
  });

  const run = lab.start(session.id, '委派子专家抓取数据');
  const done = run.run(() => {});
  // Both fixtures resolve to loopback. Even an activated Skill must request approval.
  for (const host of ['skill-api.example.test', 'sub-ask.example.test']) {
    await vi.waitFor(() => {
      const pending = lab.get(session.id).interactions?.find(item => item.status === 'pending');
      expect(pending?.kind).toBe('confirmation');
    }, { timeout: 15_000 });
    const pending = lab.get(session.id).interactions!.find(item => item.status === 'pending') as ConfirmationInteraction;
    expect(pending.origin).toMatchObject({ kind: 'subagent', displayName: '联网采集子专家' });
    expect(pending.action.payload).toMatchObject({ type: 'network', host, targetKind: 'loopback', port: upstream.port });
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/interactions/${pending.interactionId}/response`,
      payload: { requestId: run.requestId, kind: 'confirmation', decision: 'approve' },
    });
    expect(approveRes.statusCode).toBe(200);
  }
  await done;

  const finalSnapshot = lab.get(session.id);
  expect(finalSnapshot.lastResult?.status).toBe('succeeded');
  expect(finalSnapshot.subagents?.[0]?.status).toBe('succeeded');
  const childResultText = finalSnapshot.messages.find(m => m.toolName === 'subagent')?.text ?? '';
  expect(childResultText).toContain('"skill_approved": "/skill-ok"');
  expect(childResultText).toContain('"sub_approved": "/sub-ok"');
  // ENOSYS on Linux x86_64/aarch64 is errno 38
  expect(childResultText).toContain('"bind_errno": 38');
  expect(childResultText).toContain('"raw_errno": 38');
}, 60_000);
