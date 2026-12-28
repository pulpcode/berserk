import { randomUUID } from './random-uuid';

export type ManagedBrowserPopoutPhase = 'inline' | 'opening' | 'external';

export interface ManagedBrowserPopoutState {
  phase: ManagedBrowserPopoutPhase;
  sessionId?: string;
  notice?: string;
}

export interface ManagedBrowserPopoutPeer {
  readonly id: string;
  revoke(reason: string): void;
}

declare global {
  interface Window {
    axonManagedBrowserHost?: ManagedBrowserPopoutHost;
  }
}

export function isManagedBrowserPopout(): boolean {
  return location.pathname === '/managed-browser-popout';
}

export function managedBrowserPopoutUrl(channel: string, sessionId: string, seatId?: string): string {
  const params = new URLSearchParams({ channel, sessionId });
  if (seatId) params.set('seatId', seatId);
  return `/managed-browser-popout?${params.toString()}`;
}

/**
 * Owns the single-stream popout window lifecycle for the Managed Browser (PD-4):
 * - Synchronous window.open on user click; if blocked, stays inline with clear notice.
 * - Same-origin opener verification + identityKey + sessionId check.
 * - Never puts liveview tickets in URLs; popup requests its own single-use transfer ticket.
 * - Leaves controlOwner and privacyPaused strictly untouched across popout, dock, or close.
 * - Revokes and clears popup on session switch, seat change, or logout.
 */
export class ManagedBrowserPopoutHost {
  private listeners = new Set<() => void>();
  private state: ManagedBrowserPopoutState = { phase: 'inline' };
  private channel = '';
  private sessionId = '';
  private identityKey = '';
  private popup?: Window;
  private peer?: ManagedBrowserPopoutPeer;
  private openTimer?: number;
  private pollTimer?: number;
  private onPopupClosed?: () => void;
  private onDockCallback?: (sessionId: string) => void;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  read = () => this.state;

  private change(next: ManagedBrowserPopoutState) {
    this.state = next;
    this.listeners.forEach(fn => fn());
  }

  configure(options: { identityKey: string; sessionId?: string; onPopupClosed?: () => void; onDock?: (sessionId: string) => void }) {
    const prevIdentity = this.identityKey;
    const prevSession = this.sessionId;
    this.identityKey = options.identityKey;
    this.onPopupClosed = options.onPopupClosed;
    this.onDockCallback = options.onDock;
    if (this.state.phase !== 'inline') {
      if (prevIdentity && prevIdentity !== options.identityKey) {
        this.revoke('登录身份或席位已切换，已断开独立浏览器窗口。');
        return;
      }
      if (prevSession && options.sessionId && prevSession !== options.sessionId) {
        this.revoke('主窗口已切换会话，已关闭原独立浏览器窗口。');
      }
    }
  }

  attach() {
    window.axonManagedBrowserHost = this;
    this.pollTimer = window.setInterval(() => {
      if (this.popup?.closed && this.state.phase !== 'inline') {
        this.handlePopupClosed();
      }
    }, 400);
    return () => {
      window.clearInterval(this.pollTimer);
      window.clearTimeout(this.openTimer);
      if (this.state.phase !== 'inline') this.revoke('主工作台已离开当前页面。');
      if (window.axonManagedBrowserHost === this) delete window.axonManagedBrowserHost;
    };
  }

  open(sessionId: string, seatId?: string): boolean {
    if (!sessionId) return false;
    if (this.state.phase !== 'inline' && this.sessionId === sessionId) {
      this.focus();
      return true;
    }
    if (this.state.phase !== 'inline') {
      this.revoke('正在切换到新会话的托管浏览器窗口。');
    }
    const channel = randomUUID();
    const url = managedBrowserPopoutUrl(channel, sessionId, seatId);
    const popup = window.open(url, `axon-managed-browser-${channel}`, 'popup=yes,width=1280,height=860');
    if (!popup) {
      this.change({
        phase: 'inline',
        notice: '浏览器拦截了托管浏览器独立窗口，请允许本站弹出窗口后重试；当前内嵌画面仍可正常使用。',
      });
      return false;
    }
    this.channel = channel;
    this.sessionId = sessionId;
    this.popup = popup;
    this.peer = undefined;
    this.change({ phase: 'opening', sessionId });
    this.openTimer = window.setTimeout(() => {
      if (this.state.phase === 'opening') {
        this.revoke('独立浏览器窗口握手超时，已保留内嵌视图，请重试。');
      }
    }, 15_000);
    return true;
  }

  connect(child: Window, channel: string, identityKey: string, sessionId: string, peer: ManagedBrowserPopoutPeer): boolean {
    if (!channel || channel !== this.channel || !identityKey || identityKey !== this.identityKey
      || !sessionId || sessionId !== this.sessionId
      || child.opener !== window || (this.popup && child !== this.popup)) {
      return false;
    }
    window.clearTimeout(this.openTimer);
    this.popup = child;
    this.peer = peer;
    this.change({ phase: 'external', sessionId });
    return true;
  }

  focus(): void {
    if (this.popup && !this.popup.closed) {
      this.popup.focus();
    } else if (this.state.phase !== 'inline') {
      this.handlePopupClosed();
    }
  }

  dock(): void {
    const targetSession = this.sessionId;
    this.cleanupPopup('已收回主窗口显示。');
    if (targetSession) this.onDockCallback?.(targetSession);
  }

  revoke(reason: string): void {
    this.cleanupPopup(reason, reason);
  }

  private handlePopupClosed(): void {
    window.clearTimeout(this.openTimer);
    this.popup = undefined;
    this.peer = undefined;
    this.channel = '';
    this.sessionId = '';
    this.onPopupClosed?.();
    this.change({ phase: 'inline' });
  }

  private cleanupPopup(peerReason: string, hostNotice?: string): void {
    window.clearTimeout(this.openTimer);
    const peer = this.peer;
    const popup = this.popup;
    this.peer = undefined;
    this.popup = undefined;
    this.channel = '';
    this.sessionId = '';
    try { peer?.revoke(peerReason); } catch { /* ignore */ }
    try { if (popup && !popup.closed) popup.close(); } catch { /* ignore */ }
    this.change({ phase: 'inline', ...(hostNotice ? { notice: hostNotice } : {}) });
  }
}
