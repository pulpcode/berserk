import { randomBytes, randomUUID } from 'node:crypto';
import { RequestError } from '../contracts/errors.js';
import type {
  ManagedBrowserClientMessage,
  ManagedBrowserLiveViewTicket,
  ManagedBrowserServerMessage,
  ManagedBrowserStateSnapshot,
} from '../contracts/managed-browser.js';
import {
  LIVEVIEW_WS_CLOSE_AUTH_EXPIRED,
  LIVEVIEW_WS_CLOSE_CLOSED,
  LIVEVIEW_WS_CLOSE_REPLACED,
} from '../contracts/managed-browser.js';
import type { SandboxNetworkConfig } from '../contracts/network.js';
import {
  evaluateHumanTakeoverEgress,
  humanNetworkSummary,
  isManagedBrowserLoopbackTarget,
  ManagedBrowserDockerService,
  type ManagedBrowserLaunchSpec,
  type ManagedBrowserRuntimeHandle,
} from '../execution/managed-browser-docker.js';
import {
  SandboxEgressProxy,
  type DnsResolver,
  type SandboxEgressCheckInput,
  type SandboxEgressDecision,
} from '../execution/sandbox-network-proxy.js';
import type { FileService } from '../files/service.js';
import type { ManagedBrowserConfig } from '../server/config.js';
import {
  ManagedBrowserAdapter,
  type ManagedBrowserOwnerBinding,
  type ManagedBrowserTurnHook,
} from './managed-browser-adapter.js';
import type { LiveViewFrameSink } from './cdp-liveview-stream.js';

export interface LiveViewClientHandle extends LiveViewFrameSink {
  readonly connectionId: string;
  readonly viewId?: string;
  readonly isPopoutTransfer?: boolean;
  sendJson(msg: ManagedBrowserServerMessage): void;
  close(code: number, reason: string): void;
}

export interface AgentNetworkAuthorizer {
  authorize(
    input: SandboxEgressCheckInput,
    signal: AbortSignal,
  ): Promise<SandboxEgressDecision>;
}

interface ManagedBrowserEntry {
  binding: ManagedBrowserOwnerBinding;
  adapter: ManagedBrowserAdapter;
  activeClient?: LiveViewClientHandle;
  activeExecId?: string;
  activeExecToken?: string;
  activeExecOwner?: 'agent' | 'human';
  agentAuthorizer?: AgentNetworkAuthorizer;
  idleTimer?: NodeJS.Timeout;
  idleWarnTimer?: NodeJS.Timeout;
}

interface PendingTicket {
  ticket: string;
  sessionId: string;
  browserId: string;
  actorUserId: string;
  seatId: string;
  viewId?: string;
  sessionCookieId?: string;
  transfer?: boolean;
  expiresAt: number;
}

export type RuntimeLauncher = (spec: ManagedBrowserLaunchSpec) => Promise<ManagedBrowserRuntimeHandle>;

export interface ManagedBrowserManagerOptions {
  instanceId: string;
  dataDir: string;
  config: ManagedBrowserConfig;
  sandboxNetwork: SandboxNetworkConfig;
  files: FileService;
  docker?: ManagedBrowserDockerService;
  /** Optional controlled launcher override for isolated tests without Docker. */
  launcher?: RuntimeLauncher;
  /** Optional DNS resolver override for deterministic Docker-free proxy tests. */
  resolveDns?: DnsResolver;
  /** Optional override for idle timeout testing (ms). */
  idleTimeoutMs?: number;
}

export class ManagedBrowserManager {
  readonly docker: ManagedBrowserDockerService;
  private proxy?: SandboxEgressProxy;
  private readonly entries = new Map<string, ManagedBrowserEntry>(); // keyed by sessionId
  private readonly creating = new Map<string, Promise<ManagedBrowserEntry>>(); // deduplicates concurrent launches (PD-2)
  private readonly tickets = new Map<string, PendingTicket>();
  private readonly tokenToSession = new Map<string, { sessionId: string; kind: 'agent' | 'human' }>();
  private available = false;
  private unavailableReason = '托管浏览器尚未初始化。';
  private ticketSweepTimer?: NodeJS.Timeout;

  constructor(private readonly options: ManagedBrowserManagerOptions) {
    this.docker = options.docker ?? new ManagedBrowserDockerService({
      instanceId: options.instanceId,
      dataDir: options.dataDir,
      enabled: options.config.enabled,
      image: options.config.image,
      cpus: options.config.cpus,
      memoryMb: options.config.memoryMb,
      shmMb: options.config.shmMb,
      tmpfsMb: options.config.tmpfsMb,
      pidsLimit: options.config.pidsLimit,
      minHostAvailMb: options.config.minHostAvailMb,
      uid: options.config.uid,
      gid: options.config.gid,
    });
  }

  status(): { network: ReturnType<typeof humanNetworkSummary>; enabled: boolean; available: boolean; reason?: string; activeCount: number; maxTotal: number; maxPerUser: number; maxDownloadBytes: number } {
    return {
      enabled: this.options.config.enabled,
      network: humanNetworkSummary(this.options.sandboxNetwork, this.options.config.humanNetwork),
      available: this.available,
      ...(this.available ? {} : { reason: this.unavailableReason }),
      activeCount: this.entries.size,
      maxTotal: this.options.config.maxTotal,
      maxPerUser: this.options.config.maxPerUser,
      maxDownloadBytes: this.options.config.maxDownloadBytes,
    };
  }

  /** Number of active execId -> session mappings retained for proxy authorization (for lifecycle/leak checks). */
  activeProxyExecutionCount(): number {
    return this.tokenToSession.size;
  }

  async initialize(): Promise<{ available: boolean; reason?: string }> {
    await this.docker.cleanupOrphanStaging();
    if (!this.options.config.enabled) {
      this.available = false;
      this.unavailableReason = '托管浏览器尚未启用。';
      return { available: false, reason: this.unavailableReason };
    }
    if (this.options.launcher) {
      this.available = true;
      this.unavailableReason = '';
    } else {
      const dockerStatus = await this.docker.initialize();
      this.available = dockerStatus.available;
      this.unavailableReason = dockerStatus.reason ?? '';
    }
    if (this.available && !this.proxy) {
      this.proxy = await SandboxEgressProxy.start({
        config: this.options.sandboxNetwork,
        ...(this.options.resolveDns ? { resolveDns: this.options.resolveDns } : {}),
        authorize: (req, signal) => this.authorizeProxyRequest(req, signal),
      });
    }
    if (!this.ticketSweepTimer) {
      this.ticketSweepTimer = setInterval(() => {
        const now = Date.now();
        for (const [k, t] of this.tickets) if (t.expiresAt <= now) this.tickets.delete(k);
      }, 30_000);
      this.ticketSweepTimer.unref();
    }
    return { available: this.available, ...(this.available ? {} : { reason: this.unavailableReason }) };
  }

  private async authorizeProxyRequest(
    req: SandboxEgressCheckInput,
    signal: AbortSignal,
  ): Promise<SandboxEgressDecision> {
    const token = req.exec.toolCallId;
    const meta = this.tokenToSession.get(token);
    if (!meta) {
      return { allowed: false, statusCode: 403, reason: '无活跃轮次或人工接管会话。' };
    }
    const entry = this.entries.get(meta.sessionId);
    if (!entry) {
      return { allowed: false, statusCode: 403, reason: '托管浏览器会话已关闭。' };
    }
    if (meta.kind === 'human') {
      if (entry.adapter.currentControlOwner !== 'human' || entry.adapter.currentViewState !== 'open') {
        return { allowed: false, statusCode: 403, reason: '当前未处于可见人工接管状态，已拒绝出网连接。' };
      }
      const decision = evaluateHumanTakeoverEgress(req, this.options.sandboxNetwork, this.options.config.humanNetwork);
      if (!decision.allowed) {
        const host = req.host.includes(':') ? `[${req.host}]` : req.host;
        entry.adapter.reportNetworkFailure(new URL(`${req.protocol}://${host}:${req.port}`).origin, decision);
      }
      return decision;
    }
    if (isManagedBrowserLoopbackTarget(req)) {
      return { allowed: false, statusCode: 403, reason: '托管浏览器安全策略禁止访问任何回环地址（含旧版配置）。' };
    }
    // Agent scope: delegate strictly to the active Pi turn's ApprovalEngine (isolated from bash & human)
    if (entry.adapter.currentControlOwner !== 'agent' || !entry.agentAuthorizer) {
      return { allowed: false, statusCode: 403, reason: '无活跃助手执行轮次，已拒绝出网连接。' };
    }
    return entry.agentAuthorizer.authorize(req, signal);
  }

  private rotateProxyExecution(entry: ManagedBrowserEntry, nextKind: 'agent' | 'human' | null): void {
    if (entry.activeExecId) {
      this.tokenToSession.delete(entry.activeExecId);
      entry.activeExecId = undefined;
    }
    if (entry.activeExecToken) {
      this.proxy?.endExecution(entry.activeExecToken);
      // Close pooled HTTP/1.1 keep-alive sockets in Chromium so the next turn/mode never reuses a revoked AXON-EXEC token.
      entry.adapter.resetProxyConnections();
      entry.activeExecToken = undefined;
      entry.activeExecOwner = undefined;
    }
    if (!nextKind || !this.proxy) return;
    if (nextKind === 'human' && (entry.adapter.currentControlOwner !== 'human' || entry.adapter.currentViewState !== 'open')) {
      return;
    }
    if (nextKind === 'agent' && (entry.adapter.currentControlOwner !== 'agent' || !entry.agentAuthorizer)) {
      return;
    }
    const execId = randomUUID();
    const token = this.proxy.beginExecution({
      toolCallId: execId,
      parameters: {
        source: 'managed_browser',
        sessionId: entry.binding.sessionId,
        seatId: entry.binding.seatId,
        kind: nextKind,
      },
    });
    this.tokenToSession.set(execId, { sessionId: entry.binding.sessionId, kind: nextKind });
    entry.activeExecId = execId;
    entry.activeExecToken = token;
    entry.activeExecOwner = nextKind;
  }

  getSnapshot(sessionId: string, actorUserId: string, seatId: string): ManagedBrowserStateSnapshot | null {
    const entry = this.entries.get(sessionId);
    if (!entry) return null;
    this.assertOwnership(entry, actorUserId, seatId);
    return entry.adapter.snapshot();
  }

  getAdapter(sessionId: string, actorUserId: string, seatId: string): ManagedBrowserAdapter | undefined {
    const entry = this.entries.get(sessionId);
    if (!entry) return undefined;
    this.assertOwnership(entry, actorUserId, seatId);
    return entry.adapter;
  }

  private assertOwnership(entry: ManagedBrowserEntry, actorUserId: string, seatId: string): void {
    if (entry.binding.actorUserId !== actorUserId || entry.binding.seatId !== seatId) {
      throw new RequestError('FORBIDDEN', '无权访问其他用户或席位的托管浏览器。', 403);
    }
  }

  /**
   * Ensures a single managed browser instance for the session, deduplicating concurrent
   * user-open and agent-on-demand launches (PD-2).
   */
  async ensureInstance(
    binding: Omit<ManagedBrowserOwnerBinding, 'browserId'>,
    options: { replaceExisting?: boolean; initiatedBy: 'user' | 'agent' } = { initiatedBy: 'user' },
  ): Promise<ManagedBrowserStateSnapshot> {
    if (!this.options.config.enabled || !this.available) {
      throw new RequestError('BROWSER_UNAVAILABLE', this.unavailableReason || '托管浏览器当前不可用。', 503);
    }
    const existing = this.entries.get(binding.sessionId);
    if (existing) {
      this.assertOwnership(existing, binding.actorUserId, binding.seatId);
      if (existing.adapter.currentStatus === 'crashed' || existing.adapter.currentStatus === 'stopped') {
        await this.destroySession(binding.sessionId);
      } else {
        return existing.adapter.snapshot();
      }
    }

    // Deduplicate concurrent launches for the exact same session (PD-2)
    const inflight = this.creating.get(binding.sessionId);
    if (inflight) {
      const entry = await inflight;
      this.assertOwnership(entry, binding.actorUserId, binding.seatId);
      return entry.adapter.snapshot();
    }

    // Per-user quota check
    const userEntries = [...this.entries.values()].filter(e => e.binding.actorUserId === binding.actorUserId);
    if (userEntries.length >= this.options.config.maxPerUser) {
      if (options.replaceExisting && options.initiatedBy === 'user') {
        for (const old of userEntries) {
          await this.destroySession(old.binding.sessionId);
        }
      } else {
        const other = userEntries[0];
        throw new RequestError(
          'USER_BROWSER_LIMIT_REACHED',
          `当前账号最多同时运行 ${this.options.config.maxPerUser} 个托管浏览器（已在会话 ${other.binding.sessionId} 中运行），请先关闭旧会话浏览器或选择替换启动。`,
          409,
        );
      }
    }

    // Global host capacity check
    if (this.entries.size + this.creating.size >= this.options.config.maxTotal) {
      throw new RequestError(
        'BROWSER_CAPACITY_FULL',
        `当前宿主机托管浏览器已达总并发上限（${this.options.config.maxTotal}），请稍后重试。`,
        503,
      );
    }

    const createPromise = this.launchEntry(binding);
    this.creating.set(binding.sessionId, createPromise);
    try {
      const entry = await createPromise;
      return entry.adapter.snapshot();
    } finally {
      this.creating.delete(binding.sessionId);
    }
  }

  private async launchEntry(bindingWithoutId: Omit<ManagedBrowserOwnerBinding, 'browserId'>): Promise<ManagedBrowserEntry> {
    const browserId = randomUUID().replace(/-/g, '').slice(0, 16);
    const binding: ManagedBrowserOwnerBinding = { ...bindingWithoutId, browserId };
    const entryBox: { current?: ManagedBrowserEntry } = {};

    const launchSpec: ManagedBrowserLaunchSpec = {
      browserId,
      sessionId: binding.sessionId,
      seatId: binding.seatId,
      proxySocketPath: this.proxy?.socketPath,
      getActiveProxyToken: () => entryBox.current?.activeExecToken,
    };

    const runtime = this.options.launcher
      ? await this.options.launcher(launchSpec)
      : await this.docker.launchContainer(launchSpec);

    const adapter = new ManagedBrowserAdapter({
      binding,
      dataDir: this.options.dataDir,
      maxDownloadBytes: this.options.config.maxDownloadBytes,
      humanNetworkDisabled: !this.options.sandboxNetwork.enabled || this.options.config.humanNetwork?.policy === 'disabled',
      files: this.options.files,
      runtime,
      onNetworkReset: () => entryBox.current?.activeClient?.sendJson({ type: 'network_reset' }),
      onProxyTransition: reason => {
        const current = entryBox.current;
        if (!current) return;
        if (reason === 'control_to_human' || reason === 'human_view_open' || reason === 'privacy_enabled' || reason === 'privacy_disabled') {
          this.rotateProxyExecution(current, current.adapter.currentViewState === 'open' ? 'human' : null);
        } else if (reason === 'control_to_agent') {
          this.rotateProxyExecution(current, current.agentAuthorizer ? 'agent' : null);
        } else {
          this.rotateProxyExecution(current, null);
        }
      },
      onCrash: () => {
        const current = entryBox.current;
        if (!current) return;
        this.clearIdleTimers(current);
        this.rotateProxyExecution(current, null);
        void runtime.stop().catch(() => { this.docker.markUnavailable(); });
      },
      onStateChange: state => {
        entryBox.current?.activeClient?.sendJson({ type: 'state', state });
      },
      onNotice: notice => {
        entryBox.current?.activeClient?.sendJson(notice);
      },
    });

    const entry: ManagedBrowserEntry = { binding, adapter };
    entryBox.current = entry;
    try {
      await adapter.connect();
      this.entries.set(binding.sessionId, entry);
      this.refreshIdleTimer(entry);
      return entry;
    } catch (error) {
      this.rotateProxyExecution(entry, null);
      await adapter.destroy().catch(() => {});
      throw error;
    }
  }

  /** Attaches an active Pi turn's tools & isolated Agent network authorizer to this session's managed browser. */
  attachAgentTurn(
    sessionId: string,
    actorUserId: string,
    seatId: string,
    hook: ManagedBrowserTurnHook,
    agentAuthorizer: AgentNetworkAuthorizer,
  ): () => void {
    const entry = this.entries.get(sessionId);
    if (!entry) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    this.assertOwnership(entry, actorUserId, seatId);
    entry.agentAuthorizer = agentAuthorizer;
    this.clearIdleTimers(entry);
    this.rotateProxyExecution(entry, 'agent');
    const detachAdapter = entry.adapter.attachAgentTurn(hook);
    return () => {
      detachAdapter();
      if (entry.agentAuthorizer === agentAuthorizer) {
        entry.agentAuthorizer = undefined;
        if (entry.activeExecOwner === 'agent') {
          this.rotateProxyExecution(entry, null);
        }
      }
      this.refreshIdleTimer(entry);
    };
  }

  /** Immediately tears down active proxy tunnels whenever approvalMode changes (e.g. entering plan mode). */
  onApprovalModeChange(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    if (entry.activeExecOwner === 'agent') {
      this.rotateProxyExecution(entry, entry.agentAuthorizer ? 'agent' : null);
    }
  }

  // ---- Single-use 15s Live View tickets & single-stream WS slot management ----

  issueLiveViewTicket(params: {
    sessionId: string;
    actorUserId: string;
    seatId: string;
    viewId?: string;
    sessionCookieId?: string;
    transfer?: boolean;
  }): ManagedBrowserLiveViewTicket {
    const entry = this.entries.get(params.sessionId);
    if (!entry) throw new RequestError('BROWSER_UNAVAILABLE', '当前会话尚未启动托管浏览器。', 404);
    this.assertOwnership(entry, params.actorUserId, params.seatId);
    const ticket = randomBytes(24).toString('hex');
    const expiresAt = Date.now() + 15_000;
    this.tickets.set(ticket, {
      ticket,
      sessionId: params.sessionId,
      browserId: entry.binding.browserId,
      actorUserId: params.actorUserId,
      seatId: params.seatId,
      viewId: params.viewId,
      sessionCookieId: params.sessionCookieId,
      transfer: params.transfer === true,
      expiresAt,
    });
    return {
      ticket,
      expiresAt: new Date(expiresAt).toISOString(),
      browserId: entry.binding.browserId,
      wsPath: `/api/sessions/${encodeURIComponent(params.sessionId)}/managed-browser/ws?ticket=${encodeURIComponent(ticket)}`,
    };
  }

  consumeLiveViewTicket(ticket: string, sessionId: string, sessionCookieId?: string): PendingTicket {
    const found = this.tickets.get(ticket);
    if (!found) throw new RequestError('AUTH_REQUIRED', 'Live View 票据无效或已消费。', 401);
    this.tickets.delete(ticket); // atomic single-use consumption
    if (found.expiresAt <= Date.now()) {
      throw new RequestError('AUTH_REQUIRED', 'Live View 票据已过期，请重试。', 401);
    }
    if (found.sessionId !== sessionId) {
      throw new RequestError('FORBIDDEN', 'Live View 票据与目标会话不匹配。', 403);
    }
    if (found.sessionCookieId && found.sessionCookieId !== sessionCookieId) {
      throw new RequestError('AUTH_REQUIRED', '登录会话与票据绑定不一致。', 401);
    }
    return found;
  }

  /**
   * Attaches a Live View WS client enforcing single-stream & anti-hijack rules:
   * - controlOwner === 'agent': new connection atomically replaces old WS (4001)
   * - controlOwner === 'human' || privacyPaused: refuses silent hijack unless transfer===true (explicit transfer or PD-4 popout/dock)
   */
  async attachLiveViewClient(
    sessionId: string,
    actorUserId: string,
    seatId: string,
    client: LiveViewClientHandle,
    transfer = false,
  ): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) {
      client.close(LIVEVIEW_WS_CLOSE_CLOSED, '托管浏览器未运行');
      return;
    }
    this.assertOwnership(entry, actorUserId, seatId);

    const prev = entry.activeClient;
    if (prev && prev.connectionId !== client.connectionId) {
      const locked = entry.adapter.currentControlOwner === 'human' || entry.adapter.isPrivacyPaused;
      if (locked && !transfer) {
        client.sendJson({
          type: 'notice',
          kind: 'control_conflict',
          message: '当前正在另一窗口人工接管或隐私登录中；点击「转移到当前窗口接管」以切换显示与控制入口。',
        });
        client.sendJson({ type: 'state', state: entry.adapter.snapshot() });
        client.close(LIVEVIEW_WS_CLOSE_REPLACED, 'CONTROL_LOCKED_IN_OTHER_VIEW');
        return;
      }
      entry.activeClient = client;
      prev.close(LIVEVIEW_WS_CLOSE_REPLACED, 'REPLACED_BY_NEW_VIEW');
    } else {
      entry.activeClient = client;
    }

    this.clearIdleTimers(entry);
    await entry.adapter.openView(client);
    client.sendJson({ type: 'state', state: entry.adapter.snapshot() });
  }

  async detachLiveViewClient(sessionId: string, connectionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    // Ignore late close events from a replaced old connection so they NEVER stop the new stream (PD-4)!
    if (entry.activeClient?.connectionId !== connectionId) return;
    entry.activeClient = undefined;
    await entry.adapter.closeView();
    this.refreshIdleTimer(entry);
  }

  async handleLiveViewMessage(sessionId: string, connectionId: string, msg: ManagedBrowserClientMessage): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.activeClient?.connectionId !== connectionId) return;
    await entry.adapter.handleClientMessage(msg);
  }

  // ---- Lifecycle & Idle Reclamation ----

  private clearIdleTimers(entry: ManagedBrowserEntry): void {
    if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = undefined; }
    if (entry.idleWarnTimer) { clearTimeout(entry.idleWarnTimer); entry.idleWarnTimer = undefined; }
    entry.adapter.setIdleExpiresAt(undefined);
  }

  private refreshIdleTimer(entry: ManagedBrowserEntry): void {
    this.clearIdleTimers(entry);
    if (entry.adapter.currentViewState === 'open' || entry.adapter.hasActiveTurn) return;
    const timeoutMs = this.options.idleTimeoutMs ?? (this.options.config.idleMinutes * 60_000);
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
    entry.adapter.setIdleExpiresAt(expiresAt);
    if (timeoutMs > 120_000) {
      entry.idleWarnTimer = setTimeout(() => {
        entry.activeClient?.sendJson({
          type: 'notice',
          kind: 'idle_warning',
          message: '托管浏览器闲置即将到期，2 分钟后将自动回收释放内存。',
        });
      }, timeoutMs - 120_000);
      entry.idleWarnTimer.unref();
    }
    entry.idleTimer = setTimeout(() => {
      void this.destroySession(entry.binding.sessionId);
    }, timeoutMs);
    entry.idleTimer.unref();
  }

  async destroySession(sessionId: string, closeCode = LIVEVIEW_WS_CLOSE_CLOSED): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    this.entries.delete(sessionId);
    this.clearIdleTimers(entry);
    this.rotateProxyExecution(entry, null);
    if (entry.activeClient) {
      const client = entry.activeClient;
      entry.activeClient = undefined;
      client.close(closeCode, 'BROWSER_STOPPED');
    }
    for (const [k, t] of this.tickets) {
      if (t.sessionId === sessionId) this.tickets.delete(k);
    }
    await entry.adapter.destroy();
  }

  async destroyByUser(actorUserId: string): Promise<void> {
    const targets = [...this.entries.values()]
      .filter(entry => entry.binding.actorUserId === actorUserId)
      .map(entry => entry.binding.sessionId);
    await Promise.allSettled(targets.map(id => this.destroySession(id, LIVEVIEW_WS_CLOSE_AUTH_EXPIRED)));
  }

  async close(): Promise<void> {
    if (this.ticketSweepTimer) { clearInterval(this.ticketSweepTimer); this.ticketSweepTimer = undefined; }
    this.tickets.clear();
    const ids = [...this.entries.keys()];
    await Promise.allSettled(ids.map(id => this.destroySession(id)));
    this.tokenToSession.clear();
    await this.proxy?.close().catch(() => {});
    this.proxy = undefined;
    await this.docker.close().catch(() => {});
  }
}
