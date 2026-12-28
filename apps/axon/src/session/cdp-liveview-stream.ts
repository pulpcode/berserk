import { createHash } from 'node:crypto';
import {
  LIVEVIEW_FLAG_HD_RECOVERY,
  LIVEVIEW_FRAME_HEADER_BYTES,
  type ManagedBrowserControlOwner,
} from '../contracts/managed-browser.js';

export interface CdpScreencastSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (params: Record<string, unknown>) => void): void;
  off?(event: string, listener: (params: Record<string, unknown>) => void): void;
  removeListener?(event: string, listener: (params: Record<string, unknown>) => void): void;
}

export interface LiveViewFrameSink {
  sendBinary(frame: Buffer): boolean;
}

export interface LiveViewStreamStats {
  streaming: boolean;
  framesSent: number;
  bytesSent: number;
  droppedFrames: number;
  dedupSkipped: number;
  hdRecoveries: number;
  ewmaFrameRttMs: number;
  currentQuality: number;
  currentMinIntervalMs: number;
}

export function encodeLiveViewFrame(params: {
  frameSeq: number;
  serverTs: number;
  width: number;
  height: number;
  flags: number;
  quality: number;
  jpeg: Buffer;
}): Buffer {
  const out = Buffer.allocUnsafe(LIVEVIEW_FRAME_HEADER_BYTES + params.jpeg.length);
  out.writeUInt32BE(params.frameSeq >>> 0, 0);
  out.writeDoubleBE(params.serverTs, 4);
  out.writeUInt16BE(Math.min(65535, Math.max(0, Math.round(params.width))), 12);
  out.writeUInt16BE(Math.min(65535, Math.max(0, Math.round(params.height))), 14);
  out.writeUInt8(params.flags & 0xff, 16);
  out.writeUInt8(params.quality & 0xff, 17);
  params.jpeg.copy(out, LIVEVIEW_FRAME_HEADER_BYTES);
  return out;
}

export function decodeLiveViewFrame(buf: Buffer): {
  frameSeq: number;
  serverTs: number;
  width: number;
  height: number;
  flags: number;
  quality: number;
  jpeg: Buffer;
} {
  if (buf.length < LIVEVIEW_FRAME_HEADER_BYTES) {
    throw new Error('Live View frame truncated');
  }
  return {
    frameSeq: buf.readUInt32BE(0),
    serverTs: buf.readDoubleBE(4),
    width: buf.readUInt16BE(12),
    height: buf.readUInt16BE(14),
    flags: buf.readUInt8(16),
    quality: buf.readUInt8(17),
    jpeg: buf.subarray(LIVEVIEW_FRAME_HEADER_BYTES),
  };
}

interface PendingFrame {
  jpeg: Buffer;
  width: number;
  height: number;
  quality: number;
  flags: number;
}

/**
 * Optimized CDP Screencast transport verified in V1.1:
 * - Immediate Page.stopScreencast() when closed (strict 0 B/s)
 * - 1-in-flight frameAck backpressure with single latest-frame slot (preserving HD recovery frames)
 * - Control-owner tiered quality & EWMA RTT adaptive FPS (6-15 fps in motion, ~3 fps watching + SHA-1 dedup)
 * - 300 ms post-motion q=85 HD recovery screenshot
 */
export class CdpLiveViewStream {
  private streaming = false;
  private controlOwner: ManagedBrowserControlOwner = 'agent';
  private inMotion = false;
  private sink?: LiveViewFrameSink;
  private viewport = { width: 1280, height: 800 };

  private frameSeq = 0;
  private inFlightSeq: number | null = null;
  private inFlightSentAt = 0;
  private inFlightSafetyTimer?: NodeJS.Timeout;
  private pendingLatest?: PendingFrame;
  private lastSendAt = 0;
  private lastStaticHash = '';
  private ewmaFrameRttMs = 40;
  private currentQuality = 70;
  private motionIdleTimer?: NodeJS.Timeout;
  private paceTimer?: NodeJS.Timeout;
  private screencastChain: Promise<void> = Promise.resolve();
  private screencastGen = 0;

  private framesSent = 0;
  private bytesSent = 0;
  private droppedFrames = 0;
  private dedupSkipped = 0;
  private hdRecoveries = 0;

  private readonly onScreencastFrame = (event: Record<string, unknown>) => {
    const sessionId = Number(event.sessionId ?? 0);
    if (sessionId) {
      void this.cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    }
    if (!this.streaming || !this.sink) return;
    const data = typeof event.data === 'string' ? event.data : '';
    if (!data) return;
    const jpeg = Buffer.from(data, 'base64');
    const metadata = (event.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
    const width = Number(metadata.deviceWidth) || this.viewport.width;
    const height = Number(metadata.deviceHeight) || this.viewport.height;

    if (this.controlOwner === 'agent' && !this.inMotion) {
      const hash = createHash('sha1').update(jpeg).digest('hex');
      if (hash === this.lastStaticHash) {
        this.dedupSkipped++;
        return;
      }
      this.lastStaticHash = hash;
    } else {
      this.lastStaticHash = '';
    }

    this.enqueueFrame({
      jpeg,
      width,
      height,
      quality: this.currentQuality,
      flags: 0,
    });
  };

  constructor(
    private readonly cdp: CdpScreencastSession,
    private readonly options: {
      inFlightTimeoutMs?: number;
      hdRecoveryDelayMs?: number;
    } = {},
  ) {
    this.cdp.on('Page.screencastFrame', this.onScreencastFrame);
  }

  stats(): LiveViewStreamStats {
    return {
      streaming: this.streaming,
      framesSent: this.framesSent,
      bytesSent: this.bytesSent,
      droppedFrames: this.droppedFrames,
      dedupSkipped: this.dedupSkipped,
      hdRecoveries: this.hdRecoveries,
      ewmaFrameRttMs: Math.round(this.ewmaFrameRttMs * 10) / 10,
      currentQuality: this.currentQuality,
      currentMinIntervalMs: this.minIntervalMs(),
    };
  }

  private minIntervalMs(): number {
    if (this.controlOwner === 'agent') return 333; // ~3 fps watching
    if (!this.inMotion) return 150;
    // Adaptive FPS in motion based on observed EWMA frameAck RTT
    if (this.ewmaFrameRttMs < 70) return 66;  // 15 fps LAN
    if (this.ewmaFrameRttMs < 160) return 100; // 10 fps 10 Mbps
    return 145; // ~7 fps narrow link
  }

  private targetQuality(): number {
    if (this.controlOwner === 'agent') return 70;
    return this.inMotion ? 55 : 85;
  }

  async start(sink: LiveViewFrameSink, controlOwner: ManagedBrowserControlOwner, viewport: { width: number; height: number }): Promise<void> {
    this.sink = sink;
    this.controlOwner = controlOwner;
    this.viewport = { ...viewport };
    this.inMotion = false;
    this.lastStaticHash = '';
    this.inFlightSeq = null;
    this.pendingLatest = undefined;
    this.clearTimers();
    this.streaming = true;
    await this.restartScreencast(this.targetQuality());
    // Push an immediate crisp initial frame so first paint is never blank on static pages
    await this.captureAndEnqueue(this.targetQuality(), 0);
  }

  async stop(): Promise<void> {
    const wasStreaming = this.streaming;
    this.streaming = false;
    this.sink = undefined;
    this.inMotion = false;
    this.inFlightSeq = null;
    this.pendingLatest = undefined;
    this.clearTimers();
    this.screencastGen++;
    if (wasStreaming) {
      const op = this.screencastChain.catch(() => {}).then(async () => {
        await Promise.race([
          this.cdp.send('Page.stopScreencast').catch(() => {}),
          new Promise<void>(resolve => setTimeout(resolve, 2000)),
        ]);
      });
      this.screencastChain = op;
      await op;
    }
  }

  async setControlOwner(owner: ManagedBrowserControlOwner): Promise<void> {
    if (this.controlOwner === owner) return;
    this.controlOwner = owner;
    this.inMotion = false;
    this.lastStaticHash = '';
    if (this.motionIdleTimer) {
      clearTimeout(this.motionIdleTimer);
      this.motionIdleTimer = undefined;
    }
    if (this.streaming) {
      await this.restartScreencast(this.targetQuality());
    }
  }

  async updateViewport(viewport: { width: number; height: number }): Promise<void> {
    this.viewport = { ...viewport };
    this.lastStaticHash = '';
    if (this.streaming) {
      await this.restartScreencast(this.targetQuality());
      await this.captureAndEnqueue(this.targetQuality(), 0);
    }
  }

  /** Called when human performs wheel scroll or drag motion. Non-blocking for input dispatch. */
  notifyMotion(): void {
    if (!this.streaming || this.controlOwner !== 'human') return;
    if (!this.inMotion) {
      this.inMotion = true;
      void this.restartScreencast(55).catch(() => {});
    }
    if (this.motionIdleTimer) clearTimeout(this.motionIdleTimer);
    const delay = this.options.hdRecoveryDelayMs ?? 300;
    this.motionIdleTimer = setTimeout(() => {
      this.motionIdleTimer = undefined;
      if (!this.streaming || this.controlOwner !== 'human') return;
      this.inMotion = false;
      void this.triggerHdRecovery();
    }, delay);
  }

  onFrameAck(frameSeq: number): void {
    if (this.inFlightSeq === null || frameSeq < this.inFlightSeq) return;
    const rtt = Math.max(1, Date.now() - this.inFlightSentAt);
    this.ewmaFrameRttMs = this.ewmaFrameRttMs * 0.7 + rtt * 0.3;
    this.inFlightSeq = null;
    if (this.inFlightSafetyTimer) {
      clearTimeout(this.inFlightSafetyTimer);
      this.inFlightSafetyTimer = undefined;
    }
    this.flushPending();
  }

  dispose(): void {
    void this.stop();
    if (this.cdp.off) this.cdp.off('Page.screencastFrame', this.onScreencastFrame);
    else this.cdp.removeListener?.('Page.screencastFrame', this.onScreencastFrame);
  }

  private clearTimers(): void {
    if (this.inFlightSafetyTimer) { clearTimeout(this.inFlightSafetyTimer); this.inFlightSafetyTimer = undefined; }
    if (this.motionIdleTimer) { clearTimeout(this.motionIdleTimer); this.motionIdleTimer = undefined; }
    if (this.paceTimer) { clearTimeout(this.paceTimer); this.paceTimer = undefined; }
  }

  private async restartScreencast(quality: number): Promise<void> {
    this.currentQuality = quality;
    const gen = ++this.screencastGen;
    const op = this.screencastChain.catch(() => {}).then(async () => {
      if (!this.streaming || gen !== this.screencastGen) return;
      await Promise.race([
        (async () => {
          await this.cdp.send('Page.stopScreencast').catch(() => {});
          if (!this.streaming || gen !== this.screencastGen) return;
          const params = {
            format: 'jpeg',
            quality,
            maxWidth: this.viewport.width,
            maxHeight: this.viewport.height,
            everyNthFrame: 1,
          };
          try {
            await this.cdp.send('Page.startScreencast', params);
          } catch {
            if (!this.streaming || gen !== this.screencastGen) return;
            await this.cdp.send('Page.stopScreencast').catch(() => {});
            if (!this.streaming || gen !== this.screencastGen) return;
            await this.cdp.send('Page.startScreencast', params).catch(() => {});
          }
        })(),
        new Promise<void>(resolve => setTimeout(resolve, 2500)),
      ]);
    });
    this.screencastChain = op;
    await op;
  }

  private async triggerHdRecovery(): Promise<void> {
    if (!this.streaming) return;
    await this.restartScreencast(85).catch(() => {});
    if (!this.streaming || this.inMotion) return;
    await this.captureAndEnqueue(85, LIVEVIEW_FLAG_HD_RECOVERY);
  }

  private async captureAndEnqueue(quality: number, flags: number): Promise<void> {
    if (!this.streaming || !this.sink) return;
    try {
      const res = await Promise.race([
        this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality }) as Promise<{ data?: string }>,
        new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 2500)),
      ]);
      if (!this.streaming || !this.sink || !res?.data) return;
      if (flags === LIVEVIEW_FLAG_HD_RECOVERY && this.inMotion) return;
      this.enqueueFrame({
        jpeg: Buffer.from(res.data, 'base64'),
        width: this.viewport.width,
        height: this.viewport.height,
        quality,
        flags,
      });
    } catch {
      /* Page may be mid-navigation or closed */
    }
  }

  private enqueueFrame(frame: PendingFrame): void {
    if (!this.streaming || !this.sink) return;
    if (this.pendingLatest) {
      // Protect a pending HD recovery frame from being overwritten by a regular lower-quality frame
      if ((this.pendingLatest.flags & LIVEVIEW_FLAG_HD_RECOVERY) !== 0 && (frame.flags & LIVEVIEW_FLAG_HD_RECOVERY) === 0 && !this.inMotion) {
        this.droppedFrames++;
        return;
      }
      this.droppedFrames++;
    }
    this.pendingLatest = frame;
    this.flushPending();
  }

  private flushPending(): void {
    if (!this.streaming || !this.sink || !this.pendingLatest) return;
    if (this.inFlightSeq !== null) return;

    const now = Date.now();
    const isHd = (this.pendingLatest.flags & LIVEVIEW_FLAG_HD_RECOVERY) !== 0;
    const waitMs = isHd ? 0 : Math.max(0, this.minIntervalMs() - (now - this.lastSendAt));
    if (waitMs > 0) {
      if (!this.paceTimer) {
        this.paceTimer = setTimeout(() => {
          this.paceTimer = undefined;
          this.flushPending();
        }, waitMs);
      }
      return;
    }

    const next = this.pendingLatest;
    this.pendingLatest = undefined;
    const seq = ++this.frameSeq;
    const packet = encodeLiveViewFrame({
      frameSeq: seq,
      serverTs: now,
      width: next.width,
      height: next.height,
      flags: next.flags,
      quality: next.quality,
      jpeg: next.jpeg,
    });
    const ok = this.sink.sendBinary(packet);
    if (!ok) return;

    this.lastSendAt = now;
    this.framesSent++;
    this.bytesSent += packet.length;
    if (isHd) this.hdRecoveries++;
    this.inFlightSeq = seq;
    this.inFlightSentAt = now;

    const safetyTimeout = this.options.inFlightTimeoutMs ?? 4000;
    if (this.inFlightSafetyTimer) clearTimeout(this.inFlightSafetyTimer);
    this.inFlightSafetyTimer = setTimeout(() => {
      if (this.inFlightSeq === seq) {
        this.inFlightSeq = null;
        this.inFlightSafetyTimer = undefined;
        this.flushPending();
      }
    }, safetyTimeout);
  }
}
