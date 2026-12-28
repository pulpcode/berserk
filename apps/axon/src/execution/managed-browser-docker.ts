import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect as netConnect, createServer as createNetServer, isIP, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { matchesAnyDomainPattern, type HumanBrowserNetworkConfig, type SandboxNetworkConfig } from '../contracts/network.js';
import type { ManagedBrowserNetworkSummary } from '../contracts/managed-browser.js';
import { RequestError } from '../contracts/errors.js';
import { normalizedIp } from '../network-address.js';
import { dockerClientEnv, logDockerFailure } from './docker-client.js';
import { runDocker, type DockerRunner } from './docker.js';
import type { SandboxEgressCheckInput } from './sandbox-network-proxy.js';
import { matchesExplicitPrivateTarget, sandboxAddressKind } from './sandbox-private-network.js';

const FRAME_READY = 0;
const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_EOF = 3;
const FRAME_CLOSE = 4;
const HEADER_SIZE = 9;

const BROWSER_INSTANCE_LABEL = 'io.axon.browser.instance';
const BROWSER_SESSION_LABEL = 'io.axon.browser.session';
const BROWSER_SEAT_LABEL = 'io.axon.browser.seat';
const BRIDGE_PATH = '/opt/axon-browser/browser-container-bridge.py';
const UNAVAILABLE_MSG = '托管浏览器运行环境不可用，请检查 Docker 与 axon-browser-runtime 镜像；普通对话与本机扩展不受影响。';
const VALID_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;

function packFrame(kind: number, connId: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.allocUnsafe(HEADER_SIZE);
  header.writeUInt8(kind, 0);
  header.writeUInt32BE(connId, 1);
  header.writeUInt32BE(payload.length, 5);
  return payload.length ? Buffer.concat([header, payload]) : header;
}

export interface ManagedBrowserDockerOptions {
  instanceId: string;
  dataDir: string;
  enabled: boolean;
  image: string;
  cpus: number;
  memoryMb: number;
  shmMb: number;
  tmpfsMb: number;
  pidsLimit: number;
  minHostAvailMb: number;
  uid: number;
  gid: number;
  memInfoPath?: string;
}

export interface ManagedBrowserLaunchSpec {
  browserId: string;
  sessionId: string;
  seatId: string;
  proxySocketPath?: string;
  getActiveProxyToken: () => string | undefined;
}

export interface ManagedBrowserRuntimeHandle {
  readonly browserId: string;
  readonly containerName: string;
  readonly cdpEndpoint: string;
  readonly downloadPath?: string;
  readDownload(filename: string, maxBytes: number): Promise<Buffer>;
  unlinkDownload(filename: string): Promise<void>;
  /** Closes active/keep-alive proxy sockets inside the tunnel on token rotation so Chromium never reuses a revoked AXON-EXEC token. */
  resetProxyConnections?(): void;
  onExit(listener: (reason: string) => void): () => void;
  stop(): Promise<void>;
}

function isLoopbackIpOrHost(raw: string): boolean {
  const host = normalizedIp(raw.replace(/\.$/, ''));
  if (host === 'localhost' || host.endsWith('.localhost') || sandboxAddressKind(host) === 'loopback') {
    return true;
  }
  // Node's URL canonicalizes IPv4-mapped IPv6 127.0.0.0/8 (e.g. ::ffff:127.0.0.1) to ::ffff:7fxx:xxxx.
  return /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host);
}

/**
 * Detects any loopback target (host literal, localhost/.localhost, IPv4-mapped IPv6 loopback,
 * targetKind, or resolved address).
 * R3 Managed Browser hard-blocks all loopback traffic for BOTH human takeover and agent turns,
 * including legacy deployments that omit LAB_SANDBOX_PRIVATE_NETWORK_POLICY.
 */
export function isManagedBrowserLoopbackTarget(
  input: Pick<SandboxEgressCheckInput, 'host' | 'targetKind' | 'resolvedAddresses'>,
): boolean {
  if (input.targetKind === 'loopback') return true;
  if (isLoopbackIpOrHost(input.host)) return true;
  return Boolean(input.resolvedAddresses?.some(addr => isLoopbackIpOrHost(addr)));
}

/**
 * Evaluates human-takeover outbound network access strictly against the
 * administrator's deployment policy (PD-1).
 *
 * - Never prompts per-domain.
 * - Never writes to or reads from Agent / bash SessionApprovalStore.
 * - Enforces all hard intercepts (blockedDomains, SSRF, ALL loopback including legacy,
 *   metadata, blocked ports).
 * - Explicit human policy replaces public trust only in this branch. Private targets
 *   require a human grant within the global admission boundary. Legacy deployments
 *   keep using the explicit global list as the human grant.
 */
export function evaluateHumanTakeoverEgress(
  input: SandboxEgressCheckInput,
  config: SandboxNetworkConfig,
  human?: HumanBrowserNetworkConfig,
): { allowed: boolean; statusCode: number; reason: string } {
  if (!config.enabled || human?.policy === 'disabled') {
    return { allowed: false, statusCode: 403, reason: '管理员已禁用人工浏览器联网。' };
  }
  if (input.denyRule) {
    return { allowed: false, statusCode: input.denyRule.ruleId === 'network.dns_failed' ? 502 : 403, reason: input.denyRule.reason };
  }
  if (isManagedBrowserLoopbackTarget(input)) {
    return { allowed: false, statusCode: 403, reason: '托管浏览器安全策略禁止访问任何回环地址（含旧版配置）。' };
  }
  if (matchesAnyDomainPattern(input.host, config.blockedDomains)) {
    return { allowed: false, statusCode: 403, reason: '安全策略禁止访问该域名。' };
  }
  const targetKind = input.targetKind ?? 'public';
  if (targetKind !== 'public') {
    if (targetKind !== 'private' || !input.resolvedAddresses?.length) {
      return { allowed: false, statusCode: 403, reason: '缺少有效内网解析地址，已按安全策略拒绝访问。' };
    }
    if (config.privatePolicy === 'deny') {
      return { allowed: false, statusCode: 403, reason: `管理员网络策略禁止访问内网目标 ${input.host}。` };
    }
    const addresses = input.resolvedAddresses;
    const matches = (allowPrivateTargets: string[]) =>
      matchesExplicitPrivateTarget({ ...config, allowPrivateTargets })(input.host, input.port, input.protocol, addresses);
    const admitted = config.allowPrivateTargets.length ? matches(config.allowPrivateTargets) : config.privatePolicy === 'ask';
    const granted = human ? matches(human.allowPrivateTargets) : config.allowPrivateTargets.length > 0;
    if (admitted && granted) {
      return { allowed: true, statusCode: 200, reason: `人工接管按管理员显式私网许可放行 ${input.host}:${input.port}。` };
    }
    return {
      allowed: false,
      statusCode: 403,
      reason: (human ?? config).allowPrivateTargets.length === 0
        ? `管理员未配置显式私网许可清单，人工接管已拒绝访问内网目标 ${input.host}:${input.port}。`
        : `目标 ${input.host}:${input.port} 未匹配管理员显式允许的内网目标，已拒绝访问。`,
    };
  }
  if (human) {
    if (!isIP(input.host) && (human.policy === 'allow_public' || matchesAnyDomainPattern(input.host, human.allowedDomains))) {
      return { allowed: true, statusCode: 200, reason: '符合人工接管公网访问范围。' };
    }
    return { allowed: false, statusCode: 403, reason: '该目标不在人工浏览范围内，请联系管理员检查允许的域名。' };
  }
  if (input.allowRule?.ruleId === 'network.allowed_domain') {
    return { allowed: true, statusCode: 200, reason: input.allowRule.reason };
  }
  if (config.policy === 'allow_public' && !isIP(input.host)) {
    return { allowed: true, statusCode: 200, reason: '人工接管按管理员公网策略放行普通公网域名。' };
  }
  return {
    allowed: false,
    statusCode: 403,
    reason: `目标 ${input.host}:${input.port} 未在管理员允许的域名范围内，人工接管已按部署策略拒绝访问。`,
  };
}

export function humanNetworkSummary(config: SandboxNetworkConfig, human?: HumanBrowserNetworkConfig): ManagedBrowserNetworkSummary {
  const enabled = config.enabled && human?.policy !== 'disabled';
  const policy = human ?? config;
  const privateEnabled = enabled && config.privatePolicy !== 'deny'
    && (config.privatePolicy === 'ask' || config.allowPrivateTargets.length > 0)
    && policy.allowPrivateTargets.length > 0;
  return {
    publicAccess: !enabled ? 'disabled' : policy.policy === 'allow_public' ? 'allow_public'
      : policy.allowedDomains.length ? 'allowlist_only' : 'disabled',
    privateAccess: privateEnabled ? 'restricted' : 'disabled',
    assistantAccess: config.enabled ? 'approval' : 'disabled',
  };
}

/** Reads MemAvailable in MiB from Linux /proc/meminfo; returns undefined when unavailable (e.g. macOS). */
export function readLinuxMemAvailableMiB(procPath = '/proc/meminfo'): number | undefined {
  try {
    if (!existsSync(procPath)) return undefined;
    const raw = readFileSync(procPath, 'utf8');
    const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(raw);
    if (!match) return undefined;
    return Math.floor(Number(match[1]) / 1024);
  } catch {
    return undefined;
  }
}

export function browserStagingRoot(dataDir: string): string {
  return join(dataDir, 'tmp', 'managed-browser-staging');
}

export type BridgeSpawner = (args: string[]) => ChildProcessByStdio<Writable, Readable, Readable>;

const defaultBridgeSpawner: BridgeSpawner = args => spawn('docker', args, {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: dockerClientEnv(),
});

interface OpenTunnel {
  close(): Promise<void>;
  onExit(listener: (reason: string) => void): () => void;
}

interface OpenProxyTunnel extends OpenTunnel {
  resetConnections(): void;
}

/**
 * Opens host <-> container proxy stdio multiplex bridge.
 * On each FRAME_OPEN from container Chromium, host queries getActiveProxyToken():
 * - undefined => fail-closed 403 immediately (zero host UDS connect)
 * - token => connects to SandboxEgressProxy UDS and injects AXON-EXEC <token>\n
 */
export async function openManagedBrowserProxyTunnel(
  containerName: string,
  proxySocketPath: string,
  getActiveProxyToken: () => string | undefined,
  spawnProcess: BridgeSpawner = defaultBridgeSpawner,
): Promise<OpenProxyTunnel> {
  const child = spawnProcess([
    'exec', '-i', containerName,
    'python3', '-u', BRIDGE_PATH, '--mode', 'proxy',
  ]);
  const sockets = new Map<number, Socket>();
  const exitListeners = new Set<(reason: string) => void>();
  let closed = false;
  let readyResolved = false;
  let buf: Buffer = Buffer.alloc(0);

  const notifyExit = (reason: string) => {
    if (closed) return;
    closed = true;
    for (const sock of sockets.values()) sock.destroy();
    sockets.clear();
    for (const fn of exitListeners) fn(reason);
  };

  const writeFrame = (kind: number, connId: number, payload?: Buffer) => {
    if (closed || child.stdin.destroyed || !child.stdin.writable) return;
    try { child.stdin.write(packFrame(kind, connId, payload)); } catch { /* exited */ }
  };

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('托管浏览器出口代理隧道启动超时。'));
    }, 10_000);

    const handleFrame = (kind: number, connId: number, payload: Buffer) => {
      if (kind === FRAME_READY) {
        if (!readyResolved) {
          readyResolved = true;
          clearTimeout(timer);
          resolve();
        }
        return;
      }
      if (kind === FRAME_OPEN) {
        const token = getActiveProxyToken();
        if (!token) {
          const deny = Buffer.from(
            'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nProxy Denied: 无活跃轮次或人工接管会话。\n',
            'utf8',
          );
          writeFrame(FRAME_DATA, connId, deny);
          writeFrame(FRAME_CLOSE, connId);
          return;
        }
        const upstream = netConnect(proxySocketPath);
        sockets.set(connId, upstream);
        // Queue AXON-EXEC prelude synchronously before any same-chunk FRAME_DATA can write (mirrors sandbox-network-proxy.ts:493).
        upstream.write(`AXON-EXEC ${token}\r\n`);
        upstream.on('data', chunk => writeFrame(FRAME_DATA, connId, chunk));
        upstream.on('end', () => writeFrame(FRAME_EOF, connId));
        upstream.on('error', () => {
          sockets.delete(connId);
          writeFrame(FRAME_CLOSE, connId);
        });
        upstream.on('close', () => {
          if (sockets.delete(connId)) writeFrame(FRAME_CLOSE, connId);
        });
        return;
      }
      const sock = sockets.get(connId);
      if (!sock) return;
      if (kind === FRAME_DATA) sock.write(payload);
      else if (kind === FRAME_EOF) sock.end();
      else if (kind === FRAME_CLOSE) {
        sockets.delete(connId);
        sock.destroy();
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= HEADER_SIZE) {
        const kind = buf.readUInt8(0);
        const connId = buf.readUInt32BE(1);
        const length = buf.readUInt32BE(5);
        if (length > 1024 * 1024) {
          child.kill('SIGKILL');
          notifyExit('出口代理隧道帧长度超限');
          return;
        }
        if (buf.length < HEADER_SIZE + length) break;
        const payload = buf.subarray(HEADER_SIZE, HEADER_SIZE + length);
        buf = buf.subarray(HEADER_SIZE + length);
        handleFrame(kind, connId, payload);
      }
    });
    child.stdin.on('error', () => {});
    child.once('error', error => {
      clearTimeout(timer);
      if (!readyResolved) reject(error);
      notifyExit('出口代理隧道异常退出');
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (!readyResolved) reject(new Error(`托管浏览器出口代理隧道提前退出（code=${code ?? 'signal'}）。`));
      notifyExit(`出口代理隧道断开（code=${code ?? 'signal'}）`);
    });
  });

  return {
    resetConnections() {
      if (closed) return;
      for (const [connId, sock] of sockets) {
        sockets.delete(connId);
        sock.destroy();
        writeFrame(FRAME_CLOSE, connId);
      }
    },
    onExit(listener) {
      exitListeners.add(listener);
      return () => { exitListeners.delete(listener); };
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const sock of sockets.values()) sock.destroy();
      sockets.clear();
      try { child.stdin.end(); } catch { /* ignore */ }
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGTERM');
        await new Promise<void>(resolve => {
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 1500);
          child.once('close', () => { clearTimeout(t); resolve(); });
        });
      }
    },
  };
}

/**
 * Opens host-local 127.0.0.1:<ephemeralPort> -> container 127.0.0.1:9222 CDP stdio tunnel.
 */
export async function openManagedBrowserCdpTunnel(
  containerName: string,
  spawnProcess: BridgeSpawner = defaultBridgeSpawner,
): Promise<OpenTunnel & { localPort: number }> {
  const child = spawnProcess([
    'exec', '-i', containerName,
    'python3', '-u', BRIDGE_PATH, '--mode', 'cdp',
  ]);
  const peers = new Map<number, Socket>();
  const exitListeners = new Set<(reason: string) => void>();
  let nextConnId = 1;
  let closed = false;
  let readyResolved = false;
  let buf: Buffer = Buffer.alloc(0);

  const server = createNetServer(socket => {
    if (closed) { socket.destroy(); return; }
    const connId = nextConnId++;
    peers.set(connId, socket);
    writeFrame(FRAME_OPEN, connId);
    socket.on('data', chunk => writeFrame(FRAME_DATA, connId, chunk));
    socket.on('end', () => writeFrame(FRAME_EOF, connId));
    socket.on('error', () => {
      if (peers.delete(connId)) writeFrame(FRAME_CLOSE, connId);
    });
    socket.on('close', () => {
      if (peers.delete(connId)) writeFrame(FRAME_CLOSE, connId);
    });
  });

  const notifyExit = (reason: string) => {
    if (closed) return;
    closed = true;
    server.close();
    for (const sock of peers.values()) sock.destroy();
    peers.clear();
    for (const fn of exitListeners) fn(reason);
  };

  const writeFrame = (kind: number, connId: number, payload?: Buffer) => {
    if (closed || child.stdin.destroyed || !child.stdin.writable) return;
    try { child.stdin.write(packFrame(kind, connId, payload)); } catch { /* exited */ }
  };

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('托管浏览器 CDP 隧道启动超时。'));
    }, 10_000);

    child.stdout.on('data', (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= HEADER_SIZE) {
        const kind = buf.readUInt8(0);
        const connId = buf.readUInt32BE(1);
        const length = buf.readUInt32BE(5);
        if (length > 1024 * 1024) {
          child.kill('SIGKILL');
          notifyExit('出口代理隧道帧长度超限');
          return;
        }
        if (buf.length < HEADER_SIZE + length) break;
        const payload = buf.subarray(HEADER_SIZE, HEADER_SIZE + length);
        buf = buf.subarray(HEADER_SIZE + length);
        if (kind === FRAME_READY) {
          if (!readyResolved) {
            readyResolved = true;
            clearTimeout(timer);
            resolve();
          }
          continue;
        }
        const sock = peers.get(connId);
        if (!sock) continue;
        if (kind === FRAME_DATA) sock.write(payload);
        else if (kind === FRAME_EOF) sock.end();
        else if (kind === FRAME_CLOSE) {
          peers.delete(connId);
          sock.destroy();
        }
      }
    });
    child.stdin.on('error', () => {});
    child.once('error', error => {
      clearTimeout(timer);
      if (!readyResolved) reject(error);
      notifyExit('CDP 隧道异常退出');
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (!readyResolved) reject(new Error(`托管浏览器 CDP 隧道提前退出（code=${code ?? 'signal'}）。`));
      notifyExit(`CDP 隧道断开（code=${code ?? 'signal'}）`);
    });
  });

  const localPort = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') reject(new Error('CDP 本地回环端口绑定失败。'));
      else resolve(addr.port);
    });
  });

  return {
    localPort,
    onExit(listener) {
      exitListeners.add(listener);
      return () => { exitListeners.delete(listener); };
    },
    async close() {
      if (closed) return;
      closed = true;
      // Destroy active client sockets BEFORE awaiting server.close() so keep-alive/WS peers cannot deadlock teardown.
      for (const sock of peers.values()) sock.destroy();
      peers.clear();
      await new Promise<void>(resolve => server.close(() => resolve()));
      try { child.stdin.end(); } catch { /* ignore */ }
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGTERM');
        await new Promise<void>(resolve => {
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 1500);
          child.once('close', () => { clearTimeout(t); resolve(); });
        });
      }
    },
  };
}

async function fetchCdpWebSocketUrl(localPort: number, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const req = httpRequest({ hostname: '127.0.0.1', port: localPort, path: '/json/version', method: 'GET', timeout: 2000 }, res => {
          const chunks: Buffer[] = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            if (res.statusCode === 200) resolve(Buffer.concat(chunks).toString('utf8'));
            else reject(new Error(`HTTP ${res.statusCode}`));
          });
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.end();
      });
      const parsed = JSON.parse(body) as { webSocketDebuggerUrl?: string };
      if (parsed.webSocketDebuggerUrl) {
        const url = new URL(parsed.webSocketDebuggerUrl);
        url.hostname = '127.0.0.1';
        url.port = String(localPort);
        return url.toString();
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`托管浏览器 CDP 就绪超时：${lastError instanceof Error ? lastError.message : '无响应'}`);
}

export class ManagedBrowserDockerService {
  readonly owner: string;
  private state: { available: boolean; reason?: string } = { available: false, reason: UNAVAILABLE_MSG };
  private readonly activeContainers = new Set<string>();

  constructor(
    readonly options: ManagedBrowserDockerOptions,
    private readonly runner: DockerRunner = runDocker,
    private readonly spawnBridge: BridgeSpawner = defaultBridgeSpawner,
  ) {
    this.owner = createHash('sha256').update(options.instanceId).digest('hex').slice(0, 24);
  }

  status(): { available: boolean; reason?: string } {
    return { ...this.state };
  }

  markUnavailable(reason = '托管浏览器未能确认容器清理完成，托管浏览器已暂停复用。') {
    this.state = { available: false, reason };
  }

  /** Removes orphan host staging directories from prior runs on startup. */
  async cleanupOrphanStaging(): Promise<void> {
    const root = browserStagingRoot(this.options.dataDir);
    try {
      const entries = await readdir(root);
      await Promise.all(entries.map(entry => rm(join(root, entry), { recursive: true, force: true })));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        await rm(root, { recursive: true, force: true }).catch(() => {});
      }
    }
    await mkdir(root, { recursive: true, mode: 0o700 }).catch(() => {});
  }

  async initialize(): Promise<{ available: boolean; reason?: string }> {
    await this.cleanupOrphanStaging();
    if (!this.options.enabled) {
      return this.state = { available: false, reason: '托管浏览器尚未启用。' };
    }
    try {
      const info = await this.runner(['info', '--format', '{{.OSType}}'], { timeoutMs: 15_000 });
      if (info.code || info.stdout.toString().trim() !== 'linux') {
        logDockerFailure('info', info.code, info.stderr.toString());
        throw new Error(UNAVAILABLE_MSG);
      }
      const old = await this.runner(
        ['ps', '-aq', '--filter', `label=${BROWSER_INSTANCE_LABEL}=${this.owner}`],
        { timeoutMs: 15_000 },
      );
      if (old.code) {
        logDockerFailure('list', old.code, old.stderr.toString());
        throw new Error(UNAVAILABLE_MSG);
      }
      for (const id of old.stdout.toString().trim().split(/\s+/).filter(Boolean)) {
        if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error(UNAVAILABLE_MSG);
        await this.remove(id);
      }
      const inspect = await this.runner(['image', 'inspect', this.options.image, '--format', '{{.Id}}'], { timeoutMs: 15_000 });
      if (inspect.code) {
        logDockerFailure('image', inspect.code, inspect.stderr.toString());
        throw new Error(UNAVAILABLE_MSG);
      }
      this.state = { available: true };
    } catch {
      this.state = { available: false, reason: UNAVAILABLE_MSG };
    }
    return this.status();
  }

  checkHostMemory(): void {
    if (this.options.minHostAvailMb <= 0) return;
    const availMb = readLinuxMemAvailableMiB(this.options.memInfoPath);
    if (availMb !== undefined && availMb < this.options.minHostAvailMb) {
      throw new RequestError(
        'HOST_MEMORY_LOW',
        `宿主机可用内存不足（当前 ${availMb} MiB，保护线 ${this.options.minHostAvailMb} MiB），暂不启动新的托管浏览器。`,
        503,
      );
    }
  }

  buildRunArgs(containerName: string, spec: Pick<ManagedBrowserLaunchSpec, 'sessionId' | 'seatId'>): string[] {
    const uid = this.options.uid === 0 ? 1000 : this.options.uid;
    const gid = this.options.gid === 0 ? 1000 : this.options.gid;
    return [
      'run', '--detach', '--pull=never',
      '--name', containerName,
      '--label', `${BROWSER_INSTANCE_LABEL}=${this.owner}`,
      '--label', `${BROWSER_SESSION_LABEL}=${spec.sessionId}`,
      '--label', `${BROWSER_SEAT_LABEL}=${spec.seatId}`,
      '--network=none',
      '--read-only',
      '--init',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--user', `${uid}:${gid}`,
      '--cpus', String(this.options.cpus),
      '--memory', `${this.options.memoryMb}m`,
      '--memory-swap', `${this.options.memoryMb}m`,
      '--shm-size', `${this.options.shmMb}m`,
      '--pids-limit', String(this.options.pidsLimit),
      '--tmpfs', `/tmp:rw,nosuid,nodev,size=${this.options.tmpfsMb}m,mode=1777`,
      '--env', 'HOME=/tmp',
      '--env', 'LANG=zh_CN.UTF-8',
      this.options.image,
    ];
  }

  async launchContainer(spec: ManagedBrowserLaunchSpec): Promise<ManagedBrowserRuntimeHandle> {
    if (!this.state.available) {
      throw new RequestError('BROWSER_UNAVAILABLE', this.state.reason ?? UNAVAILABLE_MSG, 503);
    }
    if (!VALID_ID.test(spec.browserId) || !VALID_ID.test(spec.sessionId) || !VALID_ID.test(spec.seatId)) {
      throw new RequestError('INVALID_INPUT', '托管浏览器会话标识无效。', 400);
    }
    this.checkHostMemory();

    const containerName = `axon-browser-${this.owner}-${spec.browserId}`;
    const args = this.buildRunArgs(containerName, spec);
    const started = await this.runner(args, { timeoutMs: 30_000 });
    if (started.code) {
      logDockerFailure('run', started.code, started.stderr.toString());
      throw new RequestError('BROWSER_UNAVAILABLE', '启动托管浏览器容器失败，请检查容器运行环境。', 503);
    }
    this.activeContainers.add(containerName);

    let proxyTunnel: OpenProxyTunnel | undefined;
    let cdpTunnel: (OpenTunnel & { localPort: number }) | undefined;
    const exitListeners = new Set<(reason: string) => void>();
    let stopped = false;

    const fireExit = (reason: string) => {
      if (stopped) return;
      for (const fn of exitListeners) fn(reason);
    };

    try {
      if (spec.proxySocketPath) {
        proxyTunnel = await openManagedBrowserProxyTunnel(
          containerName,
          spec.proxySocketPath,
          spec.getActiveProxyToken,
          this.spawnBridge,
        );
        proxyTunnel.onExit(reason => fireExit(reason));
      }
      cdpTunnel = await openManagedBrowserCdpTunnel(containerName, this.spawnBridge);
      cdpTunnel.onExit(reason => fireExit(reason));
      const cdpEndpoint = await fetchCdpWebSocketUrl(cdpTunnel.localPort, 15_000);

      return {
        browserId: spec.browserId,
        containerName,
        cdpEndpoint,
        readDownload: async (filename: string, maxBytes: number): Promise<Buffer> => {
          if (stopped) throw new Error('托管浏览器已停止。');
          const res = await this.runner(
            ['exec', containerName, 'python3', '-u', BRIDGE_PATH, '--mode', 'read-download', filename, String(maxBytes)],
            { maxBytes: maxBytes + 1024, timeoutMs: 30_000 },
          );
          if (res.code) throw new Error(res.stderr.toString().trim() || '读取容器下载文件失败。');
          return res.stdout;
        },
        unlinkDownload: async (filename: string): Promise<void> => {
          if (stopped) return;
          await this.runner(
            ['exec', containerName, 'python3', '-u', BRIDGE_PATH, '--mode', 'unlink-download', filename],
            { timeoutMs: 10_000 },
          ).catch(() => {});
        },
        resetProxyConnections: () => {
          if (stopped) return;
          proxyTunnel?.resetConnections();
        },
        onExit(listener) {
          exitListeners.add(listener);
          return () => { exitListeners.delete(listener); };
        },
        stop: async (): Promise<void> => {
          if (stopped) return;
          stopped = true;
          await Promise.allSettled([cdpTunnel?.close(), proxyTunnel?.close()]);
          await this.remove(containerName);
        },
      };
    } catch (error) {
      stopped = true;
      await Promise.allSettled([cdpTunnel?.close(), proxyTunnel?.close()]);
      await this.remove(containerName).catch(() => { this.markUnavailable(); });
      throw error;
    }
  }

  async remove(nameOrId: string): Promise<void> {
    const result = await this.runner(['rm', '--force', nameOrId], { timeoutMs: 30_000 });
    if (result.code) {
      const filter = /^[a-f0-9]{12,64}$/.test(nameOrId) ? `id=${nameOrId}` : `name=^/${nameOrId}$`;
      const remaining = await this.runner(['ps', '-aq', '--no-trunc', '--filter', filter], { timeoutMs: 15_000 });
      if (remaining.code || remaining.stdout.toString().trim()) {
        this.markUnavailable();
        throw new Error('无法确认托管浏览器容器已停止。');
      }
    }
    this.activeContainers.delete(nameOrId);
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled([...this.activeContainers].map(name => this.remove(name)));
    if (results.some(r => r.status === 'rejected')) {
      throw new Error('托管浏览器容器清理失败，请核对残留容器。');
    }
  }
}
