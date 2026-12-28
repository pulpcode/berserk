import { dockerClientEnv, logDockerFailure } from './docker-client.js';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect as netConnect, createServer as createNetServer, isIP, type LookupFunction, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { NetworkTargetKind } from '../contracts/interactions.js';
import { normalizedIp } from '../network-address.js';
import { privateTargetPolicy, sandboxAddressKind } from './sandbox-private-network.js';
import { matchesAnyDomainPattern, normalizeDomainHost, type SandboxNetworkConfig } from '../contracts/network.js';

const bridgeScript = readFileSync(new URL('./container-proxy-bridge.py', import.meta.url), 'utf8');
const BLOCKED_PORTS = new Set([22, 23, 25, 110, 135, 139, 143, 445, 465, 587, 3306, 5432, 6379, 27017]);
const RESERVED_HOSTS = new Set(['localhost', 'ip6-localhost', 'ip6-loopback', 'metadata.google.internal']);
const RESERVED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export interface SandboxNetworkCallContext {
  toolCallId: string;
  parameters: Record<string, unknown>;
  subagentId?: string;
}

export interface SandboxEgressCheckInput {
  exec: SandboxNetworkCallContext;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  method: string;
  targetKind?: NetworkTargetKind;
  resolvedAddresses?: string[];
  denyRule?: { ruleId: string; reason: string };
  allowRule?: { ruleId: string; reason: string; skillId?: string };
}

export interface SandboxEgressDecision {
  allowed: boolean;
  statusCode?: number;
  reason: string;
}

export type DnsResolver = (hostname: string, options: { all: true; verbatim: true }) => Promise<Array<{ address: string; family: number }>>;

export interface SandboxEgressProxyOptions {
  config: SandboxNetworkConfig;
  /** Returns the ID of an activated published skill that allowlists this host, if any. */
  matchActivatedSkillDomain?: (host: string) => string | undefined;
  authorize: (input: SandboxEgressCheckInput, signal: AbortSignal) => Promise<SandboxEgressDecision>;
  resolveDns?: DnsResolver;
  /** Optional fallback context for standalone UDS unit tests without an AXON-EXEC prelude. */
  defaultExecution?: SandboxNetworkCallContext;
  idleTimeoutMs?: number;
}

interface TaggedSocket extends Socket {
  axonExecToken?: string;
}

function parseConnectAuthority(rawUrl: string | undefined): { host: string; port: number } | undefined {
  if (!rawUrl) return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s/@?#'"%\\]/.test(trimmed) || trimmed.endsWith(':')) return undefined;
  try {
    // Use the same host canonicalization as HTTP, including numeric IPv4 aliases.
    const url = new URL(`https://${trimmed}`);
    const host = normalizedIp(normalizeDomainHost(url.hostname));
    const port = Number(url.port || 443);
    return host && port > 0 ? { host, port } : undefined;
  } catch {
    return undefined;
  }
}

async function resolvePinnedTarget(
  host: string,
  port: number,
  protocol: 'http' | 'https',
  canRequest: ReturnType<typeof privateTargetPolicy>,
  resolveDns: DnsResolver,
): Promise<{ ok: true; targetKind: NetworkTargetKind; resolvedAddresses?: string[]; lookup: LookupFunction } | { ok: false; ruleId: string; reason: string }> {
  if (!host || host.length > 253 || /[\s/\\@?#]/.test(host)) {
    return { ok: false, ruleId: 'network.invalid_target', reason: '目标主机名格式无效。' };
  }
  if (BLOCKED_PORTS.has(port)) {
    return { ok: false, ruleId: 'network.blocked_port', reason: `禁止访问非 Web 受限端口 ${port}。` };
  }
  const family = isIP(host);
  const blocked = (reason: string) => ({ ok: false as const, ruleId: 'network.ssrf_blocked', reason: '沙箱网络策略已拦截：' + reason });
  if (RESERVED_HOSTS.has(host) || host.endsWith('.localhost')) return blocked('禁止访问本地或元数据主机。');
  let answers: Array<{ address: string; family: number }>;
  try {
    answers = family ? [{ address: host, family }] : await resolveDns(host, { all: true, verbatim: true });
  } catch {
    return { ok: false, ruleId: 'network.dns_failed', reason: `无法解析目标域名 ${host}。` };
  }
  if (!answers.length) return { ok: false, ruleId: 'network.dns_failed', reason: `目标域名 ${host} 无可用解析记录。` };
  const frozen = answers.map(({address, family}) => ({ address: normalizedIp(address), family }));
  const addresses = [...new Set(frozen.map(entry => entry.address))].sort();
  const targetKind = sandboxAddressKind(addresses[0]);
  if (targetKind === 'special' || frozen.some(entry => isIP(entry.address) !== entry.family || sandboxAddressKind(entry.address) !== targetKind)) {
    return blocked('禁止访问特殊地址或混合网络类型的解析结果。');
  }
  if (targetKind === 'public') {
    if (RESERVED_SUFFIXES.some(suffix => host.endsWith(suffix))) return blocked('保留主机名不能指向公网。');
  } else if (!canRequest(targetKind, host, port, protocol, addresses)) {
    return blocked(targetKind === 'loopback' ? '禁止访问代理所在环境的回环地址。' : '目标不在部署允许审批的内网范围内。');
  }
  return {
    ok: true,
    targetKind,
    resolvedAddresses: targetKind === 'public' ? undefined : addresses,
    lookup: (_hostname, options, callback) => {
      const selected = frozen.find(item => !options.family || item.family === options.family);
      if (!selected) {
        callback(new Error('No pinned address for requested family'), '', 4);
        return;
      }
      if (options.all) callback(null, frozen);
      else callback(null, selected.address, selected.family);
    },
  };
}

export class SandboxEgressProxy {
  readonly socketDir: string;
  readonly socketPath: string;
  private readonly executions = new Map<string, { context: SandboxNetworkCallContext; controllers: Set<AbortController> }>();
  private readonly sockets = new Set<Socket>();
  private closed = false;
  private readonly canRequest: ReturnType<typeof privateTargetPolicy>;

  private constructor(
    socketDir: string,
    socketPath: string,
    private readonly netServer: NetServer,
    private readonly options: SandboxEgressProxyOptions,
  ) {
    this.canRequest = privateTargetPolicy(options.config);
    this.socketDir = socketDir;
    this.socketPath = socketPath;
  }

  static async start(options: SandboxEgressProxyOptions): Promise<SandboxEgressProxy> {
    const socketDir = await mkdtemp(join(tmpdir(), 'axn-'));
    await chmod(socketDir, 0o700);
    const socketPath = join(socketDir, 'egress.sock');
    const httpServer = createHttpServer();
    const netServer = createNetServer();
    const proxy = new SandboxEgressProxy(socketDir, socketPath, netServer, options);
    proxy.bindHandlers(netServer, httpServer);
    try {
      await new Promise<void>((resolve, reject) => {
        netServer.once('error', reject);
        netServer.listen(socketPath, () => {
          netServer.off('error', reject);
          resolve();
        });
      });
      await chmod(socketPath, 0o600);
      return proxy;
    } catch (error) {
      await rm(socketDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  beginExecution(context: SandboxNetworkCallContext): string {
    const token = randomUUID();
    this.executions.set(token, { context, controllers: new Set() });
    return token;
  }

  endExecution(token: string): void {
    const entry = this.executions.get(token);
    if (!entry) return;
    this.executions.delete(token);
    for (const controller of entry.controllers) controller.abort();
    entry.controllers.clear();
  }

  private resolveExecution(socket: TaggedSocket): { context: SandboxNetworkCallContext; controllers?: Set<AbortController> } | undefined {
    if (socket.axonExecToken) {
      const found = this.executions.get(socket.axonExecToken);
      return found ? { context: found.context, controllers: found.controllers } : undefined;
    }
    if (this.options.defaultExecution) return { context: this.options.defaultExecution };
    return undefined;
  }

  private bindHandlers(netServer: NetServer, httpServer: ReturnType<typeof createHttpServer>): void {
    const idleTimeout = this.options.idleTimeoutMs ?? 30_000;
    netServer.on('connection', (socket: TaggedSocket) => {
      if (this.closed) { socket.destroy(); return; }
      socket.on('error', () => {
        if (!socket.destroyed) socket.destroy();
      });
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      let prelude: Buffer = Buffer.alloc(0);
      const onReadable = () => {
        const chunk = socket.read() as Buffer | null;
        if (!chunk) return;
        prelude = prelude.length ? Buffer.concat([prelude, chunk]) : chunk;
        const prefix = 'AXON-EXEC ';
        const compareLen = Math.min(prelude.length, prefix.length);
        if (prelude.subarray(0, compareLen).toString('ascii') !== prefix.slice(0, compareLen)) {
          socket.off('readable', onReadable);
          socket.unshift(prelude);
          httpServer.emit('connection', socket);
          return;
        }
        const newline = prelude.indexOf(0x0a);
        if (newline < 0) {
          if (prelude.length > 256) socket.destroy();
          return;
        }
        socket.off('readable', onReadable);
        const line = prelude.subarray(0, newline).toString('ascii').trim();
        socket.axonExecToken = line.slice(prefix.length).trim();
        const rest = prelude.subarray(newline + 1);
        if (rest.length) socket.unshift(rest);
        httpServer.emit('connection', socket);
      };
      socket.on('readable', onReadable);
    });

    httpServer.on('request', (req: IncomingMessage, res: ServerResponse) => {
      void this.handleHttp(req, res, idleTimeout);
    });

    httpServer.on('connect', (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
      void this.handleConnect(req, clientSocket as TaggedSocket, head, idleTimeout);
    });
  }

  private async evaluateTarget(
    socket: TaggedSocket,
    host: string,
    port: number,
    protocol: 'http' | 'https',
    method: string,
  ): Promise<{ allowed: true; lookup: LookupFunction; signal: AbortSignal; cleanup: () => void } | { allowed: false; statusCode: number; reason: string }> {
    if (this.closed || !this.options.config.enabled) {
      return { allowed: false, statusCode: 403, reason: '沙盒网络访问已禁用。' };
    }
    const owner = this.resolveExecution(socket);
    if (!owner) {
      return { allowed: false, statusCode: 403, reason: '未关联有效的沙盒命令执行上下文。' };
    }
    const controller = new AbortController();
    owner.controllers?.add(controller);
    const onClose = () => controller.abort();
    socket.once('close', onClose);
    const cleanup = () => {
      socket.off('close', onClose);
      owner.controllers?.delete(controller);
    };

    try {
      const normalizedHost = normalizedIp(normalizeDomainHost(host));
      let targetKind: NetworkTargetKind | undefined;
      let resolvedAddresses: string[] | undefined;
      let denyRule: { ruleId: string; reason: string } | undefined;
      let pinnedLookup: LookupFunction | undefined;

      if (matchesAnyDomainPattern(normalizedHost, this.options.config.blockedDomains)) {
        denyRule = { ruleId: 'network.blocked_domain', reason: `目标域名 ${normalizedHost} 已被沙盒网络黑名单拦截。` };
      } else {
        const resolved = await resolvePinnedTarget(
          normalizedHost,
          port,
          protocol,
          this.canRequest,
          this.options.resolveDns ?? ((hostname, opts) => dnsLookup(hostname, opts)),
        );
        if (!resolved.ok) denyRule = { ruleId: resolved.ruleId, reason: resolved.reason };
        else {
          pinnedLookup = resolved.lookup;
          targetKind = resolved.targetKind;
          resolvedAddresses = resolved.resolvedAddresses;
        }
      }

      if (controller.signal.aborted) {
        cleanup();
        return { allowed: false, statusCode: 499, reason: '客户端连接已关闭。' };
      }

      let allowRule: { ruleId: string; reason: string; skillId?: string } | undefined;
      if (targetKind === 'public' && !isIP(normalizedHost)) {
        if (matchesAnyDomainPattern(normalizedHost, this.options.config.allowedDomains)) {
          allowRule = { ruleId: 'network.allowed_domain', reason: `目标域名 ${normalizedHost} 属于全局授信白名单。` };
        } else {
          const skillId = this.options.matchActivatedSkillDomain?.(normalizedHost);
          if (skillId) {
            allowRule = { ruleId: 'network.skill_domain', reason: `目标域名 ${normalizedHost} 已由当前请求激活的发布态技能（${skillId}）放行。`, skillId };
          } else if (this.options.config.policy === 'allow_public') {
            allowRule = { ruleId: 'network.public_policy', reason: '沙盒出网策略允许访问公网域名。' };
          }
        }
      }

      const decision = await this.options.authorize({
        exec: owner.context,
        host: normalizedHost,
        port,
        protocol,
        method,
        targetKind,
        resolvedAddresses,
        ...(denyRule ? { denyRule } : {}),
        ...(allowRule ? { allowRule } : {}),
      }, controller.signal);

      if (!decision.allowed || !pinnedLookup) {
        cleanup();
        return { allowed: false, statusCode: denyRule?.ruleId === 'network.dns_failed' ? 502 : decision.statusCode ?? 403, reason: denyRule?.reason ?? decision.reason };
      }
      return { allowed: true, lookup: pinnedLookup, signal: controller.signal, cleanup };
    } catch {
      cleanup();
      return { allowed: false, statusCode: 403, reason: '沙盒网络审批已取消或不可用。' };
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse, idleTimeout: number): Promise<void> {
    const socket = req.socket as TaggedSocket;
    let parsed: URL;
    try {
      parsed = new URL(req.url ?? '');
      if (parsed.protocol !== 'http:' || parsed.username || parsed.password) throw new Error('invalid url');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Proxy Error: Invalid HTTP proxy target URL.\n');
      return;
    }
    const host = normalizedIp(normalizeDomainHost(parsed.hostname));
    const port = parsed.port ? Number(parsed.port) : 80;
    const method = (req.method ?? 'GET').toUpperCase();
    const gate = await this.evaluateTarget(socket, host, port, 'http', method);
    if (!gate.allowed) {
      if (!res.writableEnded && !socket.destroyed && socket.writable) {
        res.writeHead(gate.statusCode, gate.statusCode === 403 ? 'Sandbox network policy denied' : 'Proxy error', { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
        res.end(`Proxy Denied: ${gate.reason}\n`);
      }
      return;
    }
    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!value || key.toLowerCase().startsWith('proxy-')) continue;
      headers[key] = value;
    }
    headers.host = parsed.host;
    headers.connection = 'close';

    const upstream = httpRequest({
      hostname: host,
      port,
      method,
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      lookup: gate.lookup,
      agent: false,
      timeout: idleTimeout,
    }, upstreamRes => {
      if (res.writableEnded || socket.destroyed) { upstreamRes.destroy(); return; }
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });

    const abortUpstream = () => upstream.destroy();
    gate.signal.addEventListener('abort', abortUpstream, { once: true });
    upstream.once('timeout', () => upstream.destroy(new Error('Upstream timeout')));
    upstream.once('error', () => {
      if (!res.headersSent && !res.writableEnded && !socket.destroyed) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
        res.end('Proxy Error: Upstream connection failed.\n');
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
    res.once('close', () => {
      gate.signal.removeEventListener('abort', abortUpstream);
      gate.cleanup();
      upstream.destroy();
    });
    req.pipe(upstream);
  }

  private async handleConnect(req: IncomingMessage, clientSocket: TaggedSocket, head: Buffer, idleTimeout: number): Promise<void> {
    const target = parseConnectAuthority(req.url);
    if (!target) {
      if (!clientSocket.destroyed && clientSocket.writable) {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nInvalid CONNECT authority.\n');
      }
      return;
    }
    const gate = await this.evaluateTarget(clientSocket, target.host, target.port, 'https', 'CONNECT');
    if (!gate.allowed) {
      if (!clientSocket.destroyed && clientSocket.writable) {
        const body = `Proxy Denied: ${gate.reason}\n`;
        clientSocket.end(`HTTP/1.1 ${gate.statusCode} ${gate.statusCode === 403 ? 'Sandbox network policy denied' : 'Proxy error'}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      }
      return;
    }
    const upstream = netConnect({ host: target.host, port: target.port, lookup: gate.lookup });
    upstream.setTimeout(idleTimeout, () => upstream.destroy());
    const tearDown = () => {
      gate.cleanup();
      if (!upstream.destroyed) upstream.destroy();
      if (!clientSocket.destroyed) clientSocket.destroy();
    };
    gate.signal.addEventListener('abort', tearDown, { once: true });
    upstream.once('error', () => {
      if (!clientSocket.destroyed && !upstream.connecting) tearDown();
      else if (!clientSocket.destroyed && clientSocket.writable) {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        tearDown();
      } else {
        tearDown();
      }
    });
    clientSocket.once('error', tearDown);
    clientSocket.once('close', tearDown);
    upstream.once('close', tearDown);
    upstream.once('connect', () => {
      if (clientSocket.destroyed || !clientSocket.writable || gate.signal.aborted) { tearDown(); return; }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const token of [...this.executions.keys()]) this.endExecution(token);
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>(resolve => this.netServer.close(() => resolve()));
    await rm(this.socketDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface ContainerProxyTunnel {
  close(): Promise<void>;
}

const FRAME_READY = 0;
const FRAME_OPEN = 1;
const FRAME_DATA = 2;
const FRAME_EOF = 3;
const FRAME_CLOSE = 4;
const HEADER_SIZE = 9;

export async function openContainerProxyTunnel(
  containerName: string,
  socketPath: string,
  spawnProcess = (args: string[]): ChildProcessByStdio<Writable, Readable, Readable> =>
    spawn('docker', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: dockerClientEnv(),
    }),
): Promise<ContainerProxyTunnel> {
  const child = spawnProcess(['exec', '-i', containerName, 'python', '-I', '-u', '-c', bridgeScript]);
  const peers = new Map<number, Socket>();
  let buffer: Buffer = Buffer.alloc(0);
  let closed = false;

  const writeFrame = (kind: number, connId: number, payload?: Buffer) => {
    if (closed || child.stdin.destroyed) return;
    const body = payload ?? Buffer.alloc(0);
    const header = Buffer.allocUnsafe(HEADER_SIZE);
    header.writeUInt8(kind, 0);
    header.writeUInt32BE(connId, 1);
    header.writeUInt32BE(body.length, 5);
    const ok = child.stdin.write(body.length ? Buffer.concat([header, body]) : header);
    if (!ok) {
      for (const sock of peers.values()) sock.pause();
      child.stdin.once('drain', () => { for (const sock of peers.values()) sock.resume(); });
    }
  };

  let onReady!: () => void;
  let onFail!: (error: Error) => void;
  let ready = false;
  const readyPromise = new Promise<void>((resolve, reject) => {
    onReady = () => { ready = true; resolve(); };
    onFail = reject;
  });

  const openHostPeer = (connId: number, token: string) => {
    const peer = netConnect(socketPath);
    peers.set(connId, peer);
    peer.write(`AXON-EXEC ${token}\r\n`);
    peer.on('data', (chunk: Buffer) => {
      for (let offset = 0; offset < chunk.length; offset += 32768) {
        writeFrame(FRAME_DATA, connId, chunk.subarray(offset, offset + 32768));
      }
    });
    peer.once('end', () => writeFrame(FRAME_EOF, connId));
    peer.once('error', () => {
      if (peers.delete(connId)) writeFrame(FRAME_CLOSE, connId);
    });
    peer.once('close', () => {
      if (peers.delete(connId)) writeFrame(FRAME_CLOSE, connId);
    });
  };

  child.stdout.on('data', (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (buffer.length >= HEADER_SIZE) {
      const kind = buffer.readUInt8(0);
      const connId = buffer.readUInt32BE(1);
      const length = buffer.readUInt32BE(5);
      if (length > 1024 * 1024) { child.kill('SIGKILL'); return; }
      if (buffer.length < HEADER_SIZE + length) break;
      const payload = buffer.subarray(HEADER_SIZE, HEADER_SIZE + length);
      buffer = buffer.subarray(HEADER_SIZE + length);
      if (kind === FRAME_READY) {
        if (!ready) onReady();
      } else if (kind === FRAME_OPEN) {
        openHostPeer(connId, payload.toString('ascii'));
      } else if (kind === FRAME_DATA) {
        peers.get(connId)?.write(payload);
      } else if (kind === FRAME_EOF) {
        peers.get(connId)?.end();
      } else if (kind === FRAME_CLOSE) {
        const peer = peers.get(connId);
        peers.delete(connId);
        peer?.destroy();
      }
    }
  });

  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    if (!ready && stderr.length < 4096) stderr += chunk.subarray(0, 4096 - stderr.length).toString();
  });
  child.once('error', error => { if (!ready) onFail(error); });
  child.once('close', () => {
    closed = true;
    for (const peer of peers.values()) peer.destroy();
    peers.clear();
    if (!ready) onFail(new Error('无法启动容器网络代理桥接进程。'));
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    if (!ready) {
      timedOut = true;
      child.kill('SIGKILL');
      onFail(new Error('容器网络代理桥接启动超时。'));
    }
  }, 10_000);

  try {
    await readyPromise;
    stderr = '';
  } catch (error) {
    logDockerFailure('bridge', child.exitCode, stderr, timedOut ? 'timeout' : child.pid ? 'failed' : 'spawn');
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return {
    async close() {
      if (closed) return;
      closed = true;
      for (const peer of peers.values()) peer.destroy();
      peers.clear();
      try { child.stdin.end(); } catch { /* ignore */ }
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await new Promise<void>(resolve => child.once('close', () => resolve()));
      }
    },
  };
}
