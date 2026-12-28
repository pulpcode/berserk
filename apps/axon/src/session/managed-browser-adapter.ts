import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import puppeteer, { type Browser, type CDPSession, type Page } from 'puppeteer-core';
import { RequestError } from '../contracts/errors.js';
import type {
  ManagedBrowserClientMessage,
  ManagedBrowserControlOwner,
  ManagedBrowserServerMessage,
  ManagedBrowserStateSnapshot,
  ManagedBrowserStatus,
  ManagedBrowserViewState,
  StagedDownloadInfo,
} from '../contracts/managed-browser.js';
import { browserStagingRoot, type ManagedBrowserRuntimeHandle } from '../execution/managed-browser-docker.js';
import { extractPage } from '../../extension/extract.js';
import { snapshots } from '../../extension/snapshot.js';
import { browserActions } from '../../extension/actions.js';
import { observationDriver } from '../../scripts/companion-observe.js';
import { inputDriver } from '../../scripts/companion-input.js';
import { BrowserFiles } from '../pi/browser-files.js';
import type { BrowserRead } from '../pi/browser-read.js';
import type { BrowserSnapshot } from '../pi/browser-snapshot.js';
import type { FileService } from '../files/service.js';
import { CdpLiveViewStream, type LiveViewFrameSink, type LiveViewStreamStats } from './cdp-liveview-stream.js';

const MAX_CONCURRENT_DOWNLOADS = 2;
const MAX_STAGED_ITEMS = 5;
const MAX_STAGED_TOTAL_BYTES = 50 * 1024 * 1024;
const STAGED_TTL_MS = 10 * 60 * 1000;
const MIN_VIEWPORT_W = 360;
const MAX_VIEWPORT_W = 2560;
const MIN_VIEWPORT_H = 320;
const MAX_VIEWPORT_H = 1600;

interface ActiveDownloadRecord {
  guid: string;
  filename: string;
  sourceUrl: string;
  origin: string;
  mimeType: string;
  inIframe: boolean;
  isPdf: boolean;
  startEpoch: number;
  startOwner: ManagedBrowserControlOwner;
  startPrivacy: boolean;
  totalBytes: number;
  receivedBytes: number;
  cancelled: boolean;
}

interface StagedDownloadEntry {
  info: StagedDownloadInfo;
  hostPath: string;
  timer: NodeJS.Timeout;
}

export interface ManagedBrowserOwnerBinding {
  browserId: string;
  sessionId: string;
  workspaceId: string;
  seatId: string;
  actorUserId: string;
}

export interface ManagedBrowserTurnHook {
  requestId: string;
  turnEpoch: number;
  browserRead: BrowserRead;
  browserSnapshot: BrowserSnapshot;
  signal: AbortSignal;
  abortTurn: (reason: string) => void;
}

export interface ManagedBrowserAdapterOptions {
  binding: ManagedBrowserOwnerBinding;
  dataDir: string;
  maxDownloadBytes: number;
  files: FileService;
  runtime: ManagedBrowserRuntimeHandle;
  humanNetworkDisabled?: boolean;
  onNetworkReset?: () => void;
  onProxyTransition: (reason: string) => void;
  onCrash: (reason: string) => void;
  onStateChange?: (state: ManagedBrowserStateSnapshot) => void;
  onNotice?: (notice: Extract<ManagedBrowserServerMessage, { type: 'notice' }>) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function safeOriginOf(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

export function navigationFailure(error: unknown, decision?: RequestError): RequestError {
  const message = error instanceof Error ? error.message : String(error);
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_ACCESS_DENIED/i.test(message) && decision) return decision;
  if (/ERR_NAME_NOT_RESOLVED|ERR_DNS/i.test(message)) {
    return new RequestError('BROWSER_DNS_FAILED', '无法解析网站域名，请检查网址或网络。', 502);
  }
  if (/timed.out|timeout|ERR_TIMED_OUT/i.test(message)) {
    return new RequestError('BROWSER_TIMEOUT', '网站连接超时，请稍后重试。', 504);
  }
  if (/ERR_PROXY|ERR_TUNNEL/i.test(message)) {
    return new RequestError('BROWSER_PROXY_FAILED', '浏览器代理连接失败，请检查网络或稍后重试。', 502);
  }
  return new RequestError('BROWSER_UNAVAILABLE', '网页连接失败，请检查网址或稍后重试。', 502);
}

function sanitizeSuggestedFilename(raw: string, isPdf: boolean): string {
  const base = raw.replace(/[/\\:\0]/g, '_').replace(/^\.+/, '').trim() || (isPdf ? 'document.pdf' : 'download.bin');
  if (isPdf && !/\.pdf$/i.test(base)) return `${base}.pdf`;
  return base.slice(0, 180);
}

/**
 * Owns one live managed browser session:
 * - Orthogonal state model: viewState ('closed'|'open') x controlOwner ('agent'|'human') x privacyPaused + monotonic controlEpoch
 * - Zero implicit handback on collapse/map-switch/disconnect
 * - In-process R2 BrowserRead / BrowserSnapshot / browserActionTools pump via puppeteer-core
 * - Privacy & cross-epoch late-result hard blocking (observation + download workspace side-channel)
 * - Isolated host 0700 download quarantine (PD-3) with strict per-file/concurrent/queue/TTL limits
 */
export class ManagedBrowserAdapter {
  private status: ManagedBrowserStatus = 'starting';
  private viewState: ManagedBrowserViewState = 'closed';
  private controlOwner: ManagedBrowserControlOwner = 'agent';
  private privacyPaused = false;
  private controlEpoch = 1;
  private url = 'about:blank';
  private title = '';
  private canGoBack = false;
  private canGoForward = false;
  private viewport = { width: 1280, height: 800 };
  private passwordPromptHint = false;
  private errorMessage?: string;
  private idleExpiresAt?: string;

  private browser?: Browser;
  private page?: Page;
  private cdp?: CDPSession;
  private browserCdp?: CDPSession;
  private stream?: CdpLiveViewStream;
  private mainFrameId = '';
  // Only origins and proxy decisions for the current human navigation. Never retain request URLs here.
  private documentOrigin = '';
  private documentFailure?: RequestError;
  private readonly failedResources = new Set<string>();
  private navigating = false;
  private activeTurn?: ManagedBrowserTurnHook;
  private turnLoopActive = false;
  private detachRuntimeExit?: () => void;
  private closed = false;

  private readonly stagingDir: string;
  private readonly activeDownloads = new Map<string, ActiveDownloadRecord>();
  private readonly staged = new Map<string, StagedDownloadEntry>();
  private readonly recentIframePdfUrls = new Map<string, number>();
  private readonly pendingMainDocRequests = new Map<string, string>();
  private lastCommittedOrigin?: string;
  private lastNavFailure?: { url: string; errorText: string };

  constructor(private readonly options: ManagedBrowserAdapterOptions) {
    this.stagingDir = join(browserStagingRoot(options.dataDir), options.binding.browserId);
  }

  get binding(): ManagedBrowserOwnerBinding {
    return this.options.binding;
  }

  get currentEpoch(): number { return this.controlEpoch; }
  get currentControlOwner(): ManagedBrowserControlOwner { return this.controlOwner; }
  get currentViewState(): ManagedBrowserViewState { return this.viewState; }
  get isPrivacyPaused(): boolean { return this.privacyPaused; }
  get currentStatus(): ManagedBrowserStatus { return this.status; }
  get currentOrigin(): string | undefined {
    const origin = safeOriginOf(this.url);
    return origin || undefined;
  }
  /** Retains the last committed HTTP(S) origin even if a navigation later lands on chrome-error://, preventing cross-origin escape while allowing same-origin recovery. */
  get lockedOrigin(): string | undefined {
    return this.currentOrigin ?? this.lastCommittedOrigin;
  }
  get hasActiveTurn(): boolean { return Boolean(this.activeTurn && !this.activeTurn.signal.aborted); }

  streamStats(): LiveViewStreamStats | undefined {
    return this.stream?.stats();
  }

  snapshot(): ManagedBrowserStateSnapshot {
    return {
      browserId: this.options.binding.browserId,
      sessionId: this.options.binding.sessionId,
      status: this.status,
      viewState: this.viewState,
      controlOwner: this.controlOwner,
      privacyPaused: this.privacyPaused,
      controlEpoch: this.controlEpoch,
      url: this.url,
      title: this.title,
      canGoBack: this.canGoBack,
      canGoForward: this.canGoForward,
      viewport: { ...this.viewport },
      passwordPromptHint: this.passwordPromptHint,
      stagedDownloads: [...this.staged.values()].map(entry => ({ ...entry.info })),
      ...(this.idleExpiresAt ? { idleExpiresAt: this.idleExpiresAt } : {}),
      ...(this.errorMessage ? { error: this.errorMessage } : {}),
    };
  }

  setIdleExpiresAt(iso?: string): void {
    this.idleExpiresAt = iso;
  }

  private beginDocument(origin: string): void {
    if (this.failedResources.size || this.documentFailure) this.options.onNetworkReset?.();
    this.documentOrigin = origin;
    this.documentFailure = undefined;
    this.failedResources.clear();
  }

  reportNetworkFailure(origin: string, decision: { statusCode: number; reason: string }): void {
    const dns = decision.statusCode === 502;
    const failure = new RequestError(dns ? 'BROWSER_DNS_FAILED' : 'FORBIDDEN',
      `${origin} · ${decision.reason}`, decision.statusCode);
    if (this.documentOrigin === origin) {
      if (this.documentFailure) return;
      this.documentFailure = failure;
      // Address bar operations surface the failure through their HTTP response.
      if (!this.navigating) this.emitNotice({ type: 'notice', kind: dns ? 'network_error' : 'policy_denied', message: failure.message, origin });
      return;
    }
    if (this.failedResources.has(origin) || this.failedResources.size >= 5) return;
    this.failedResources.add(origin);
    this.emitNotice({ type: 'notice', kind: dns ? 'network_error' : 'policy_denied', origin,
      message: `部分网页资源未能加载（${dns ? '域名解析失败' : '访问受限'}）· ${[...this.failedResources].join('、')}` });
  }

  resetProxyConnections(): void {
    this.beginDocument('');
    this.options.runtime.resetProxyConnections?.();
  }

  async connect(): Promise<void> {
    await mkdir(this.stagingDir, { recursive: true, mode: 0o700 });
    this.detachRuntimeExit = this.options.runtime.onExit(reason => {
      void this.handleCrash(reason);
    });
    const browser = await puppeteer.connect({
      browserWSEndpoint: this.options.runtime.cdpEndpoint,
      defaultViewport: null,
    });
    this.browser = browser;
    browser.on('disconnected', () => {
      if (!this.closed) void this.handleCrash('托管浏览器连接意外断开');
    });

    const pages = await browser.pages();
    const page = pages[0] ?? await browser.newPage();
    this.page = page;
    page.on('error', err => {
      if (!this.closed) {
        void this.handleCrash(`托管浏览器页面渲染进程异常退出（可能触发容器内存上限）：${err.message || 'Target crashed'}`);
      }
    });
    await page.setViewport(this.viewport);

    const cdp = await page.createCDPSession();
    this.cdp = cdp;
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    const frameTree = await cdp.send('Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } };
    this.mainFrameId = frameTree.frameTree?.frame?.id ?? '';

    const browserCdp = await browser.target().createCDPSession();
    this.browserCdp = browserCdp;
    await browserCdp.send('Browser.setDownloadBehavior', {
      behavior: 'allowAndName',
      downloadPath: this.options.runtime.downloadPath ?? '/tmp/downloads',
      eventsEnabled: true,
    });

    this.bindCdpEvents(cdp, browserCdp, page);
    this.stream = new CdpLiveViewStream(cdp as unknown as ConstructorParameters<typeof CdpLiveViewStream>[0]);
    this.status = 'ready';
    await this.refreshPageMetadata();
    this.emitState();
  }

  private bindCdpEvents(cdp: CDPSession, browserCdp: CDPSession, page: Page): void {
    cdp.on('Network.requestWillBeSent', (event: {
      requestId?: string;
      frameId?: string;
      type?: string;
      request?: { url?: string };
    }) => {
      if (event.requestId && event.frameId === this.mainFrameId && event.type === 'Document' && event.request?.url) {
        if (this.controlOwner === 'human') this.beginDocument(safeOriginOf(event.request.url));
        if (this.pendingMainDocRequests.size >= 16) {
          const oldest = this.pendingMainDocRequests.keys().next().value;
          if (oldest) this.pendingMainDocRequests.delete(oldest);
        }
        this.pendingMainDocRequests.set(event.requestId, event.request.url);
      }
    });

    cdp.on('Network.loadingFinished', (event: { requestId?: string }) => {
      if (event.requestId) this.pendingMainDocRequests.delete(event.requestId);
    });

    cdp.on('Network.loadingFailed', (event: {
      requestId?: string;
      errorText?: string;
    }) => {
      if (!event.requestId) return;
      const failedUrl = this.pendingMainDocRequests.get(event.requestId);
      if (!failedUrl) return;
      this.pendingMainDocRequests.delete(event.requestId);
      if (event.errorText && event.errorText !== 'net::ERR_ABORTED') {
        this.lastNavFailure = { url: failedUrl, errorText: event.errorText };
      }
    });

    cdp.on('Network.responseReceived', (event: {
      frameId?: string;
      response?: { url?: string; mimeType?: string };
    }) => {
      const mime = (event.response?.mimeType ?? '').toLowerCase();
      const url = event.response?.url ?? '';
      if (mime.includes('application/pdf') && event.frameId && event.frameId !== this.mainFrameId) {
        const now = Date.now();
        this.recentIframePdfUrls.set(url, now);
        for (const [key, ts] of this.recentIframePdfUrls) {
          if (now - ts > 15_000) this.recentIframePdfUrls.delete(key);
        }
      }
    });

    browserCdp.on('Browser.downloadWillBegin', (event: {
      guid: string;
      url?: string;
      suggestedFilename?: string;
    }) => {
      const url = event.url ?? '';
      const now = Date.now();
      let inIframe = false;
      const iframeTs = this.recentIframePdfUrls.get(url);
      if (iframeTs && now - iframeTs <= 15_000) {
        inIframe = true;
      } else {
        for (const ts of this.recentIframePdfUrls.values()) {
          if (now - ts <= 3_000) { inIframe = true; break; }
        }
      }
      const suggested = event.suggestedFilename ?? '';
      const isPdf = inIframe || /\.pdf$/i.test(suggested) || /\.pdf(?:$|\?)/i.test(url);
      const record: ActiveDownloadRecord = {
        guid: event.guid,
        filename: sanitizeSuggestedFilename(suggested, isPdf),
        sourceUrl: url,
        origin: safeOriginOf(url) || safeOriginOf(this.url) || 'unknown',
        mimeType: isPdf ? 'application/pdf' : 'application/octet-stream',
        inIframe,
        isPdf,
        startEpoch: this.controlEpoch,
        startOwner: this.controlOwner,
        startPrivacy: this.privacyPaused,
        totalBytes: 0,
        receivedBytes: 0,
        cancelled: false,
      };

      // Enforce concurrent active downloads and quarantine queue limits
      if (this.activeDownloads.size >= MAX_CONCURRENT_DOWNLOADS || this.staged.size >= MAX_STAGED_ITEMS) {
        record.cancelled = true;
        void browserCdp.send('Browser.cancelDownload', { guid: event.guid }).catch(() => {});
        void this.options.runtime.unlinkDownload(event.guid);
        this.emitNotice({
          type: 'notice',
          kind: 'download_blocked',
          message: '检测到页面连续自动下载或暂存区已满（最多保留 5 个待处理文件），已拦截多余下载。',
        });
        return;
      }
      this.activeDownloads.set(event.guid, record);
    });

    browserCdp.on('Browser.downloadProgress', (event: {
      guid: string;
      totalBytes?: number;
      receivedBytes?: number;
      state: 'inProgress' | 'completed' | 'canceled';
    }) => {
      const record = this.activeDownloads.get(event.guid);
      if (!record) return;
      record.totalBytes = Number(event.totalBytes ?? record.totalBytes);
      record.receivedBytes = Number(event.receivedBytes ?? record.receivedBytes);

      const maxBytes = this.options.maxDownloadBytes;
      const totalStagedBytes = [...this.staged.values()].reduce((sum, entry) => sum + entry.info.size, 0);
      if (!record.cancelled && (
        record.totalBytes > maxBytes
        || record.receivedBytes > maxBytes
        || totalStagedBytes + Math.max(record.totalBytes, record.receivedBytes) > MAX_STAGED_TOTAL_BYTES
      )) {
        record.cancelled = true;
        this.activeDownloads.delete(event.guid);
        void browserCdp.send('Browser.cancelDownload', { guid: event.guid }).catch(() => {});
        void this.options.runtime.unlinkDownload(event.guid);
        this.emitNotice({
          type: 'notice',
          kind: 'download_blocked',
          message: `下载文件「${record.filename}」超出单文件（${Math.round(maxBytes / (1024 * 1024))} MiB）或暂存总配额（50 MiB），已自动取消并清理。`,
        });
        return;
      }

      if (event.state === 'canceled') {
        this.activeDownloads.delete(event.guid);
        void this.options.runtime.unlinkDownload(event.guid);
        return;
      }
      if (event.state === 'completed') {
        this.activeDownloads.delete(event.guid);
        if (record.cancelled) {
          void this.options.runtime.unlinkDownload(event.guid);
          return;
        }
        void this.handleCompletedDownload(record);
      }
    });

    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      const nextUrl = frame.url();
      if (nextUrl !== this.url) {
        const prevOrigin = safeOriginOf(this.url);
        const nextOrigin = safeOriginOf(nextUrl);
        this.url = nextUrl;
        if (nextOrigin) {
          this.lastCommittedOrigin = nextOrigin;
          this.lastNavFailure = undefined;
        }
        // Only increment controlEpoch on human-controlled navigation or unexpected cross-origin shift;
        // agent-initiated same-origin link clicks / form submits must NOT invalidate the active turn!
        if (this.controlOwner !== 'agent' || (prevOrigin && nextOrigin && prevOrigin !== nextOrigin)) {
          this.controlEpoch++;
        }
        void this.refreshPageMetadata();
      }
    });
  }

  private async handleCompletedDownload(record: ActiveDownloadRecord): Promise<void> {
    try {
      const bytes = await this.options.runtime.readDownload(record.guid, this.options.maxDownloadBytes);
      await this.options.runtime.unlinkDownload(record.guid);

      // Cross-epoch late non-browser_download after handback to agent: discard immediately
      const crossEpoch = record.startEpoch !== this.controlEpoch;
      const privacyTainted = record.startPrivacy || this.privacyPaused;
      if (crossEpoch && !privacyTainted && this.controlOwner === 'agent') {
        return;
      }

      const totalStagedBytes = [...this.staged.values()].reduce((sum, entry) => sum + entry.info.size, 0);
      if (this.staged.size >= MAX_STAGED_ITEMS || totalStagedBytes + bytes.length > MAX_STAGED_TOTAL_BYTES) {
        this.emitNotice({
          type: 'notice',
          kind: 'download_blocked',
          message: `暂存区已满，已丢弃页面下载「${record.filename}」。`,
        });
        return;
      }

      const stagingId = randomUUID();
      const hostPath = join(this.stagingDir, stagingId);
      await mkdir(this.stagingDir, { recursive: true, mode: 0o700 });
      await writeFile(hostPath, bytes, { mode: 0o600 });

      const now = Date.now();
      const info: StagedDownloadInfo = {
        stagingId,
        filename: record.filename,
        size: bytes.length,
        mimeType: record.mimeType,
        origin: record.origin,
        inIframe: record.inIframe,
        isPdf: record.isPdf,
        privacyTainted,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + STAGED_TTL_MS).toISOString(),
      };
      const timer = setTimeout(() => {
        void this.discardStagedDownload(stagingId);
      }, STAGED_TTL_MS);
      timer.unref();
      this.staged.set(stagingId, { info, hostPath, timer });

      // Never expose privacy-tainted or unattributed downloads to Pi/model; only notify human UI.
      const iframeHint = record.inIframe && record.isPdf
        ? '当前托管浏览器不支持页内预览 PDF，原嵌入框空白属正常现象，文件已安全暂存。'
        : record.isPdf
          ? '当前托管浏览器不支持页内预览 PDF，文件已安全暂存。'
          : '检测到页面下载，已放入隔离暂存区（助手不可见）。';
      const privacyHint = privacyTainted ? '（隐私暂停期间下载，仅允许下载到本机或丢弃，禁止存入工作区）' : '';
      this.emitNotice({
        type: 'notice',
        kind: 'download_staged',
        message: `${iframeHint}${privacyHint}`,
        download: info,
      });
      this.emitState();
    } catch {
      await this.options.runtime.unlinkDownload(record.guid).catch(() => {});
    }
  }

  /** Streams a staged download directly to the human user's browser (never touches workspace) and deletes staging file. */
  async readStagedForLocalDownload(stagingId: string): Promise<{ filename: string; mimeType: string; bytes: Buffer }> {
    const entry = this.staged.get(stagingId);
    if (!entry) throw new RequestError('STAGING_NOT_FOUND', '暂存下载不存在或已过期清理。', 404);
    const bytes = await readFile(entry.hostPath);
    await this.discardStagedDownload(stagingId);
    return { filename: entry.info.filename, mimeType: entry.info.mimeType, bytes };
  }

  /** Explicitly commits a non-privacy staged download into the current workspace after human confirmation (PD-3). */
  async saveStagedToWorkspace(stagingId: string, signal?: AbortSignal): Promise<{ path: string; filename: string }> {
    const entry = this.staged.get(stagingId);
    if (!entry) throw new RequestError('STAGING_NOT_FOUND', '暂存下载不存在或已过期清理。', 404);
    if (entry.info.privacyTainted || this.privacyPaused) {
      throw new RequestError(
        'PRIVACY_DOWNLOAD_FORBIDDEN',
        '隐私暂停期间发起或完成的下载禁止存入工作区，请直接下载到本机核对。',
        403,
      );
    }
    const bytes = await readFile(entry.hostPath);
    const files = new BrowserFiles(
      this.options.files,
      this.options.binding.workspaceId,
      this.options.binding.seatId,
      false,
      this.options.maxDownloadBytes,
    );
    let savedPath: string;
    try {
      savedPath = await files.saveBytes(entry.info.filename, bytes, signal);
    } catch (error) {
      throw new RequestError('INVALID_INPUT', error instanceof Error ? error.message : '文件校验未通过，未写入工作区。', 400);
    }
    await this.discardStagedDownload(stagingId);
    return { path: savedPath, filename: entry.info.filename };
  }

  async discardStagedDownload(stagingId: string): Promise<void> {
    const entry = this.staged.get(stagingId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.staged.delete(stagingId);
    await rm(entry.hostPath, { force: true }).catch(() => {});
    this.emitState();
  }

  async purgePrivacyDownloads(): Promise<void> {
    const taintedIds = [...this.staged.values()]
      .filter(entry => entry.info.privacyTainted)
      .map(entry => entry.info.stagingId);
    for (const id of taintedIds) {
      await this.discardStagedDownload(id);
    }
  }

  async purgeAllStagedDownloads(): Promise<void> {
    for (const entry of this.staged.values()) clearTimeout(entry.timer);
    this.staged.clear();
    await rm(this.stagingDir, { recursive: true, force: true }).catch(() => {});
  }

  private async refreshPageMetadata(): Promise<void> {
    if (!this.page || !this.cdp || this.closed) return;
    try {
      this.url = this.page.url();
      this.title = await this.page.title().catch(() => '');
      const history = await this.cdp.send('Page.getNavigationHistory') as { currentIndex?: number; entries?: unknown[] };
      const idx = history.currentIndex ?? 0;
      const len = history.entries?.length ?? 0;
      this.canGoBack = idx > 0;
      this.canGoForward = idx >= 0 && idx < len - 1;
      const hasPassword = await this.page.evaluate(() => Boolean(document.querySelector('input[type="password"]'))).catch(() => false);
      const prevHint = this.passwordPromptHint;
      this.passwordPromptHint = hasPassword;
      if (hasPassword && !prevHint && !this.privacyPaused) {
        this.emitNotice({
          type: 'notice',
          kind: 'privacy_hint',
          message: '检测到登录/密码表单，建议开启「隐私暂停」后再人工输入凭据。',
        });
      }
      this.emitState();
    } catch {
      /* Page mid-navigation */
    }
  }

  /**
   * Hard invariant: every model observation, snapshot, screenshot or read path MUST call this.
   */
  assertModelObservationAllowed(expectedEpoch?: number): void {
    if (this.closed || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器当前不可用。', 503);
    }
    if (this.privacyPaused) {
      throw new RequestError('OBSERVATION_PAUSED', '当前处于登录隐私暂停模式，已阻断模型读取或观察网页。', 403);
    }
    if (this.controlOwner !== 'agent') {
      throw new RequestError('TAKEOVER_ACTIVE', '当前处于人工接管模式，已停止助手读取或操作网页，请等待用户交还。', 403);
    }
    if (expectedEpoch !== undefined && expectedEpoch !== this.controlEpoch) {
      throw new RequestError('TAKEOVER_ACTIVE', '页面控制代次已变化，旧请求结果已作废。', 409);
    }
  }

  checkAgentControlDenialReason(): string | undefined {
    try {
      this.assertModelObservationAllowed();
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : '托管浏览器当前不允许助手控制。';
    }
  }

  // ---- View subscription (orthogonal to controlOwner & privacyPaused!) ----

  async openView(sink: LiveViewFrameSink): Promise<void> {
    if (this.closed || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器尚未就绪或已退出。', 503);
    }
    this.viewState = 'open';
    this.idleExpiresAt = undefined;
    if (this.controlOwner === 'human') {
      this.options.onProxyTransition('human_view_open');
    }
    await this.stream?.start(sink, this.controlOwner, this.viewport);
    this.emitState();
  }

  async closeView(): Promise<void> {
    if (this.viewState === 'closed') return;
    this.viewState = 'closed';
    await this.stream?.stop();
    if (this.controlOwner === 'human') {
      // Tear down human proxy tunnels while keeping controlOwner='human' and privacyPaused unchanged!
      this.options.onProxyTransition('human_view_closed');
    }
    this.emitState();
  }

  // ---- Control ownership & privacy transitions ----

  async takeover(): Promise<ManagedBrowserStateSnapshot> {
    if (this.closed || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器当前不可用。', 503);
    }
    if (this.controlOwner !== 'human') {
      this.controlOwner = 'human';
      this.controlEpoch++;
      this.interruptActiveAgentTurn('TAKEOVER_ACTIVE');
      this.options.onProxyTransition('control_to_human');
      await this.stream?.setControlOwner('human');
      this.emitState();
    }
    return this.snapshot();
  }

  async setPrivacyPaused(paused: boolean): Promise<ManagedBrowserStateSnapshot> {
    if (this.closed || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器当前不可用。', 503);
    }
    if (paused) {
      this.controlOwner = 'human';
      this.privacyPaused = true;
      this.controlEpoch++;
      this.interruptActiveAgentTurn('OBSERVATION_PAUSED');
      this.options.onProxyTransition('privacy_enabled');
      await this.stream?.setControlOwner('human');
      this.emitState();
    } else if (this.privacyPaused) {
      this.privacyPaused = false;
      this.controlEpoch++;
      await this.purgePrivacyDownloads();
      this.options.onProxyTransition('privacy_disabled');
      this.emitState();
    }
    return this.snapshot();
  }

  async handback(exitPrivacy = false): Promise<ManagedBrowserStateSnapshot> {
    if (this.closed || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器当前不可用。', 503);
    }
    if (this.privacyPaused && !exitPrivacy) {
      throw new RequestError('OBSERVATION_PAUSED', '当前处于登录隐私模式，请先退出隐私模式或选择「退出隐私并交还助手」。', 409);
    }
    if (this.privacyPaused) {
      this.privacyPaused = false;
      await this.purgePrivacyDownloads();
    }
    if (this.controlOwner !== 'agent') {
      this.controlOwner = 'agent';
      this.controlEpoch++;
      this.options.onProxyTransition('control_to_agent');
      await this.stream?.setControlOwner('agent');
      await this.refreshPageMetadata();
      this.emitState();
    }
    return this.snapshot();
  }

  // ---- Human Live View input & navigation ----

  async handleClientMessage(msg: ManagedBrowserClientMessage): Promise<void> {
    if (this.closed || !this.cdp || !this.page) return;
    if (msg.type === 'frameAck') {
      this.stream?.onFrameAck(msg.frameSeq);
      return;
    }
    if (msg.type === 'resize') {
      const width = clamp(msg.width, MIN_VIEWPORT_W, MAX_VIEWPORT_W);
      const height = clamp(msg.height, MIN_VIEWPORT_H, MAX_VIEWPORT_H);
      if (width !== this.viewport.width || height !== this.viewport.height) {
        this.viewport = { width, height };
        await this.page.setViewport(this.viewport).catch(() => {});
        await this.stream?.updateViewport(this.viewport).catch(() => {});
        this.emitState();
      }
      return;
    }
    // Hard reject all input unless human owns control AND view is open
    if (this.controlOwner !== 'human' || this.viewState !== 'open') return;

    if (msg.type === 'mouse') {
      const type = msg.action === 'down' ? 'mousePressed' : msg.action === 'up' ? 'mouseReleased' : 'mouseMoved';
      if (msg.action === 'move' && (msg.buttons ?? 0) !== 0) {
        this.stream?.notifyMotion();
      }
      await this.cdp.send('Input.dispatchMouseEvent', {
        type,
        x: Math.round(msg.x),
        y: Math.round(msg.y),
        button: msg.button ?? 'left',
        buttons: msg.buttons ?? (msg.action === 'down' ? 1 : 0),
        clickCount: msg.clickCount ?? (msg.action === 'down' || msg.action === 'up' ? 1 : 0),
      }).catch(() => {});
      return;
    }
    if (msg.type === 'wheel') {
      this.stream?.notifyMotion();
      await this.cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(msg.x),
        y: Math.round(msg.y),
        deltaX: msg.deltaX,
        deltaY: msg.deltaY,
      }).catch(() => {});
      return;
    }
    if (msg.type === 'insertText') {
      if (msg.text) {
        await this.cdp.send('Input.insertText', { text: msg.text }).catch(() => {});
      }
      return;
    }
    if (msg.type === 'key') {
      await this.cdp.send('Input.dispatchKeyEvent', {
        type: msg.action === 'down' ? 'keyDown' : 'keyUp',
        key: msg.key,
        code: msg.code ?? '',
        windowsVirtualKeyCode: msg.windowsVirtualKeyCode ?? 0,
        modifiers: msg.modifiers ?? 0,
      }).catch(() => {});
    }
  }

  async humanNavigate(action: 'goto' | 'back' | 'forward' | 'reload', rawUrl?: string): Promise<ManagedBrowserStateSnapshot> {
    if (this.closed || !this.page || this.status !== 'ready') {
      throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器当前不可用。', 503);
    }
    if (this.controlOwner !== 'human') {
      throw new RequestError('TAKEOVER_ACTIVE', '请先点击「人工接管」后再操作地址栏或导航按钮。', 409);
    }
    if (this.viewState !== 'open' || this.options.humanNetworkDisabled) {
      throw new RequestError('FORBIDDEN', this.viewState !== 'open' ? '请先展开浏览器。' : '管理员已禁用人工浏览器联网。', 403);
    }
    if (this.navigating) throw new RequestError('SESSION_BUSY', '请等待当前导航完成。', 409);
    let target: URL | undefined;
    if (action === 'goto') {
      try {
        target = new URL((rawUrl ?? '').trim());
      } catch {
        throw new RequestError('INVALID_INPUT', '请输入合法的 HTTP 或 HTTPS 网址。', 400);
      }
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
        throw new RequestError('INVALID_INPUT', '仅允许访问不含账号密码的 HTTP 或 HTTPS 网址。', 400);
      }
    }
    this.beginDocument(target?.origin ?? (action === 'reload' ? safeOriginOf(this.url) : ''));
    this.navigating = true;
    try {
      const opts = { waitUntil: 'domcontentloaded' as const, timeout: 25_000 };
      const response = target ? await this.page.goto(target.href, opts)
        : action === 'back' ? await this.page.goBack(opts)
        : action === 'forward' ? await this.page.goForward(opts)
        : await this.page.reload(opts);
      // HTTP proxy rejections produce a response. Preserve a site's own 403.
      if (response && this.documentFailure && response.status() === this.documentFailure.statusCode
        && safeOriginOf(response.url()) === this.documentOrigin) throw this.documentFailure;
    } catch (error) {
      if (error instanceof RequestError) throw error;
      // Chromium aborts a document navigation when it switches to a download.
      if (!(error instanceof Error && /ERR_ABORTED/i.test(error.message))) {
        throw navigationFailure(error, this.documentFailure);
      }
    } finally {
      this.navigating = false;
      this.documentOrigin = '';
      this.documentFailure = undefined;
    }
    this.controlEpoch++;
    await this.refreshPageMetadata();
    return this.snapshot();
  }

  private unavailablePageMessage(): string {
    if (this.url.startsWith('chrome-error://')) {
      const err = this.lastNavFailure?.errorText ?? '';
      const cause = /ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|ERR_ACCESS_DENIED/i.test(err)
        ? '代理连接失败或目标未获授权'
        : err
          ? `网络错误 ${err}`
          : '页面连接中断';
      return `托管浏览器当前页面加载失败（${cause}），未能进入目标页面。托管浏览器仍在线，可调用 browser_open 重新打开同源页面，或请用户人工接管检查。`;
    }
    return '托管浏览器当前尚未打开任何 HTTP(S) 网页（about:blank），请先调用 browser_open 打开目标网页。';
  }

  /** Agent on-demand initial/same-origin navigation (PD-2: browser_open). */
  async agentNavigate(url: string, signal?: AbortSignal): Promise<{ url: string; title: string; origin: string }> {
    const startEpoch = this.controlEpoch;
    this.assertModelObservationAllowed(startEpoch);
    signal?.throwIfAborted();
    if (!this.page) throw new RequestError('BROWSER_UNAVAILABLE', '托管浏览器尚未就绪。', 503);
    const parsed = new URL(url);
    const currentOrigin = this.lockedOrigin;
    if (currentOrigin && currentOrigin !== parsed.origin) {
      throw new RequestError('FORBIDDEN', `当前页面位于 ${currentOrigin}，跨来源访问 ${parsed.origin} 需用户人工接管打开。`, 403);
    }
    try {
      await this.page.goto(parsed.toString(), { waitUntil: 'domcontentloaded', timeout: 25_000 });
    } catch (error) {
      const msg = error instanceof Error ? error.message : '页面加载失败';
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|ERR_ACCESS_DENIED/i.test(msg)) {
        throw new Error(`无法连接 ${parsed.origin}，请检查网络服务及会话授权（规划模式不支持 HTTPS CONNECT）。`);
      }
      throw new Error(`托管浏览器无法打开 ${parsed.origin}：${msg}`);
    }
    signal?.throwIfAborted();
    // Re-check control & privacy after navigation completes!
    if (this.privacyPaused || this.controlOwner !== 'agent') {
      throw new RequestError('TAKEOVER_ACTIVE', '页面加载期间已切换为人工接管或隐私模式，已中止助手继续操作。', 403);
    }
    await this.refreshPageMetadata();
    return { url: this.url, title: this.title, origin: safeOriginOf(this.url) || parsed.origin };
  }

  // ---- In-process R2 BrowserRead + BrowserSnapshot + browserActionTools pump ----

  attachAgentTurn(hook: ManagedBrowserTurnHook): () => void {
    this.assertModelObservationAllowed(hook.turnEpoch);
    this.activeTurn = hook;
    const onAbort = () => {
      if (this.activeTurn === hook) this.activeTurn = undefined;
    };
    hook.signal.addEventListener('abort', onAbort, { once: true });
    void this.runTurnPump(hook);
    return () => {
      hook.signal.removeEventListener('abort', onAbort);
      if (this.activeTurn === hook) this.activeTurn = undefined;
    };
  }

  private interruptActiveAgentTurn(reason: string): void {
    const turn = this.activeTurn;
    this.activeTurn = undefined;
    if (!turn) return;
    turn.browserRead.invalidate(true);
    turn.browserSnapshot.close('stopped');
    turn.abortTurn(reason);
  }

  private async runTurnPump(hook: ManagedBrowserTurnHook): Promise<void> {
    if (this.turnLoopActive || !this.page) return;
    this.turnLoopActive = true;
    const page = this.page;
    const cdpSession = this.cdp;
    const mainFrameId = this.mainFrameId;
    const turnSignal = hook.signal;
    const foreground = async () => {
      this.assertModelObservationAllowed();
      turnSignal.throwIfAborted();
    };
    const obsDriver = observationDriver(page, turnSignal);
    const observer = snapshots(obsDriver, turnSignal);
    const rawInDriver = inputDriver(page, turnSignal, { allowSameOriginNewTab: true });

    const isNavContextError = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err);
      return /Execution context was destroyed|Cannot find context|Frame was detached|Target closed/i.test(msg);
    };

    const waitDocumentSettled = async (): Promise<void> => {
      turnSignal.throwIfAborted();
      await page.waitForFunction(
        () => document.readyState === 'interactive' || document.readyState === 'complete',
        { timeout: 6_000 },
      ).catch(() => {});
      await this.refreshPageMetadata();
    };

    let navActive = false;
    let navDone: Promise<void> | undefined;
    const navTracker = {
      get active() { return navActive; },
      begin: (expected: string) => {
        const target = new URL(expected);
        const origin = this.currentOrigin;
        if ((target.protocol !== 'http:' && target.protocol !== 'https:')
          || target.username || target.password
          || (origin && target.origin !== origin)) {
          throw new Error('不允许跨来源自动导航');
        }
        navActive = true;
        navDone = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8_000 })
          .then(() => undefined)
          .catch(() => undefined);
      },
      prevented: () => {
        navActive = false;
        navDone = undefined;
      },
      interrupt: () => {
        navActive = false;
        navDone = undefined;
      },
      settle: async () => {
        try {
          if (navDone) await navDone;
          await waitDocumentSettled();
        } finally {
          navActive = false;
          navDone = undefined;
        }
      },
    };

    const inDriver = {
      ...rawInDriver,
      async dispatch(
        key: number,
        command: Record<string, unknown>,
        plan: Record<string, unknown>,
        guard: () => Promise<void>,
        upload: unknown,
        navigation: unknown,
        scrolled: boolean,
      ) {
        const beforeUrl = page.url();
        let navigated = false;
        let navStarted = false;
        const onNav = (frame: unknown) => {
          if (frame === page.mainFrame()) navigated = true;
        };
        const onDocReq = (event: { frameId?: string; type?: string }) => {
          if (event.frameId === mainFrameId && event.type === 'Document') navStarted = true;
        };
        const onFrameLoading = (event: { frameId?: string }) => {
          if (event.frameId === mainFrameId) navStarted = true;
        };
        page.on('framenavigated', onNav);
        cdpSession?.on('Network.requestWillBeSent', onDocReq);
        cdpSession?.on('Page.frameStartedLoading', onFrameLoading);
        try {
          const res = await rawInDriver.dispatch(key, command, plan, guard, upload, navigation, scrolled);
          if (!navTracker.active && (command.kind === 'click' || command.kind === 'press')) {
            // Wait briefly to catch form-submit / JS-triggered navigation starts right after click/press
            if (!navigated && !navStarted) {
              await new Promise(resolve => setTimeout(resolve, 200));
            }
            if (navStarted && !navigated) {
              await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8_000 }).catch(() => undefined);
            }
            if (navigated || navStarted || page.url() !== beforeUrl) {
              await waitDocumentSettled();
            }
          }
          return res;
        } catch (error) {
          if (isNavContextError(error) && (navigated || navStarted || navTracker.active || page.url() !== beforeUrl)) {
            await waitDocumentSettled();
            return undefined;
          }
          throw error;
        } finally {
          page.off('framenavigated', onNav);
          cdpSession?.off('Network.requestWillBeSent', onDocReq);
          cdpSession?.off('Page.frameStartedLoading', onFrameLoading);
        }
      },
      async waitForResult() {
        try {
          return await rawInDriver.waitForResult();
        } catch (error) {
          if (isNavContextError(error)) {
            await waitDocumentSettled();
            return await rawInDriver.waitForResult().catch(() => true);
          }
          throw error;
        }
      },
    };

    const actions = browserActions(observer, inDriver, foreground, turnSignal, navTracker, {
      allowed: async () => false,
      deniedReason: '托管浏览器不支持助手直接保存到本机目录，请默认导入工作区或由用户在浏览器顶栏下载本机。',
      save: async () => { throw new Error('托管浏览器不支持直接本机下载'); },
    });

    try {
      while (!this.closed && !turnSignal.aborted && this.activeTurn === hook) {
        // 1. Poll BrowserRead rendezvous in-process
        try {
          const poll = hook.browserRead.exchange({ browserReadId: hook.browserRead.id });
          if (poll.state === 'read') {
            const readEpoch = this.controlEpoch;
            this.assertModelObservationAllowed(readEpoch);
            if (!this.currentOrigin) {
              hook.browserRead.exchange({
                browserReadId: hook.browserRead.id,
                error: 'unavailable',
                errorMessage: this.unavailablePageMessage(),
              });
            } else {
              const extracted = await page.evaluate(extractPage, { scope: 'document' as const, page: poll.page ?? 1 });
              // Double-check after async DOM extraction so late results NEVER leak!
              if (turnSignal.aborted || this.privacyPaused || this.controlOwner !== 'agent' || this.controlEpoch !== readEpoch) {
                return;
              }
              try {
                hook.browserRead.exchange({ browserReadId: hook.browserRead.id, result: extracted });
              } catch {
                /* Already invalidated (409) */
              }
            }
          }
        } catch {
          /* BrowserRead invalidated or aborted */
        }

        // 2. Poll BrowserSnapshot / browserActionTools in-process
        const job = hook.browserSnapshot.take();
        if (job) {
          const jobEpoch = this.controlEpoch;
          try {
            this.assertModelObservationAllowed(jobEpoch);
            if (!this.currentOrigin) {
              const msg = this.unavailablePageMessage();
              if (!job.operation) {
                hook.browserSnapshot.complete(job.id, msg);
              } else if (job.operation.phase === 'prepare') {
                hook.browserSnapshot.complete(job.id, JSON.stringify({ blocked: msg }));
              } else if (job.operation.phase === 'execute') {
                hook.browserSnapshot.complete(job.id, JSON.stringify({
                  dispatch: 'not_sent',
                  effect: 'unverified',
                  postcondition: 'not_checked',
                  evidence: msg,
                }));
              } else {
                hook.browserSnapshot.close('stopped');
              }
              continue;
            }
            let text: string;
            if (!job.operation) {
              try {
                text = await observer.observe(job.scope);
              } catch (obsError) {
                const msg = obsError instanceof Error ? obsError.message : '';
                if (turnSignal.aborted || this.privacyPaused || this.controlOwner !== 'agent' || this.controlEpoch !== jobEpoch) {
                  throw obsError;
                }
                // Match R2 extension/control.js:203-204: stale scope / transient observe failure is recoverable without closing channel.
                text = msg === 'stale_ref' ? '区域引用已失效，请重新观察概览。' : '采集失败，当前网页控件未知。';
              }
            } else if (job.operation.phase === 'prepare') {
              const plan = await actions.prepare(job.operation.command as Record<string, unknown>);
              text = JSON.stringify(plan);
            } else if (job.operation.phase === 'execute') {
              const receipt = await actions.execute(
                String(job.operation.token),
                job.operation.upload as { name: string; data: string } | undefined,
              );
              text = JSON.stringify(receipt);
            } else {
              hook.browserSnapshot.close('stopped');
              continue;
            }
            // Double-check after async CDP observe/action so late results NEVER leak!
            if (turnSignal.aborted || this.privacyPaused || this.controlOwner !== 'agent' || this.controlEpoch !== jobEpoch) {
              hook.browserSnapshot.close('stopped');
              return;
            }
            hook.browserSnapshot.complete(job.id, text);
          } catch {
            if (!turnSignal.aborted) {
              hook.browserSnapshot.close('stopped');
            }
          }
        }

        await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally {
      observer.clear();
      this.turnLoopActive = false;
    }
  }

  private async handleCrash(reason: string): Promise<void> {
    if (this.closed || this.status === 'crashed') return;
    this.status = 'crashed';
    this.errorMessage = reason;
    this.viewState = 'closed';
    this.interruptActiveAgentTurn('BROWSER_CRASHED');
    this.options.onProxyTransition('browser_crashed');
    this.stream?.dispose();
    this.emitNotice({ type: 'notice', kind: 'crashed', message: `托管浏览器已意外退出（${reason}），请点击重新启动。` });
    this.emitState();
    this.options.onCrash(reason);
  }

  private emitState(): void {
    this.options.onStateChange?.(this.snapshot());
  }

  private emitNotice(notice: Extract<ManagedBrowserServerMessage, { type: 'notice' }>): void {
    this.options.onNotice?.(notice);
  }

  async destroy(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.status = 'stopped';
    this.viewState = 'closed';
    this.detachRuntimeExit?.();
    this.interruptActiveAgentTurn('BROWSER_DESTROYED');
    this.options.onProxyTransition('browser_destroyed');
    this.stream?.dispose();
    await this.purgeAllStagedDownloads();
    try { await this.browserCdp?.detach(); } catch { /* ignore */ }
    try { await this.cdp?.detach(); } catch { /* ignore */ }
    try { await this.browser?.disconnect(); } catch { /* ignore */ }
    await this.options.runtime.stop();
  }
}
