import { randomUUID } from '../random-uuid';
import { EditGate, matches, popupUrl, sameOwner, type Action, type Address, type Binding, type MapSelection, type Snapshot } from './popout-protocol';

export interface Scene {
  bindingId: string;
  binding: Binding;
  snapshot: Snapshot;
}
export interface Peer {
  id: string;
  gate: EditGate;
  current: () => Scene | undefined;
  receive: (scene: Scene, address: Address) => void;
  freeze: (locked: boolean) => void;
  finish: () => void;
}
type State = { phase: 'inline' | 'opening' | 'external' | 'docking' | 'reconnecting'; notice?: string };
export type HostOptions = {
  identityKey?: string;
  seatId?: string;
  inChat?: boolean;
  loading?: boolean;
  binding: Binding;
  action: (action: Action) => Promise<void>;
  restore: (snapshot: Snapshot) => void;
};
declare global {
  interface Window { axonMapHost?: MapHost }
}
export function guardMapNavigation(seatChange = false) {
  return window.axonMapHost?.prepare(seatChange) ?? true;
}

function remember(key: string, value?: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* Current window still works without reload recovery. */ }
}

export class MapHost {
  private listeners = new Set<() => void>();
  private state: State = { phase: 'inline' };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  read = () => this.state;
  private change(phase: State['phase'], notice?: string) {
    this.state = { phase, notice };
    this.listeners.forEach(listener => listener());
  }
  private options!: HostOptions;
  private local = new EditGate();
  private snapshot: Snapshot = {};
  update = (patch: Partial<Snapshot>) => { this.snapshot = { ...this.snapshot, ...patch }; };
  edit = (dirty: boolean, pending: boolean) => this.local.edit(dirty, pending);
  inlineReady = () => {
    if (this.state.phase !== 'docking') return;
    if (!this.approved()) {
      this.cancelDock();
      return;
    }
    this.reset();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.situation-side-panel [aria-label="独立窗口打开"]')?.focus());
  };
  private cancelDock() {
    this.prepared = undefined;
    this.peer?.freeze(false);
    this.change('external', '主屏地图未就绪，已保留独立地图，请重试。');
  }
  replaceSnapshot(snapshot: Snapshot) { this.snapshot = snapshot; }
  configure(options: HostOptions) {
    this.options = options;
    this.sync();
  }
  private hostId = randomUUID();
  private channel = '';
  private bus?: BroadcastChannel;
  private popup?: Window;
  private peer?: Peer;
  private scene?: Scene;
  private token = 0;
  private queuedFocus?: MapSelection;
  private revision = 0;
  private prepared?: { peer: Peer; version: number };
  private timeout?: number;
  private get key() { return 'axon.map-popout.' + this.options.identityKey; }
  private address(): Address {
    return { hostId: this.hostId, popupId: this.peer!.id, bindingId: this.scene!.bindingId };
  }

  attach() {
    window.axonMapHost = this;
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(this.key); } catch { /* Storage disabled. */ }
    // A duplicated tab may inherit storage but cannot inherit the original opener relationship.
    if (saved && performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload')) {
      this.listen(saved);
      this.change('reconnecting');
    } else remember(this.key);
    const check = window.setInterval(() => {
      if (this.popup?.closed) this.closed();
    }, 400);
    return () => {
      window.clearInterval(check);
      window.clearTimeout(this.timeout);
      this.bus?.close();
      if (window.axonMapHost === this) delete window.axonMapHost;
    };
  }
  private listen(channel: string) {
    this.channel = channel;
    this.bus = new BroadcastChannel('axon-map-popout:' + channel);
    this.bus.onmessage = ({ data }) => {
      if (!this.peer || !this.scene || !matches(data, this.address())) return;
      if (data.type === 'snapshot' && data.revision > this.revision) {
        this.revision = data.revision;
        this.scene.snapshot = data.snapshot;
      }
    };
  }
  open = () => {
    if (this.channel || !this.local.approve()) return;
    const channel = randomUUID();
    const popup = window.open(popupUrl(channel, this.options.seatId), 'axon-situation-popout-' + channel, 'popup=yes,width=1280,height=860');
    if (!popup) {
      this.change('inline', '浏览器拦截了独立地图窗口，请允许本站弹出窗口后重试。');
      return;
    }
    this.popup = popup;
    this.scene = { bindingId: randomUUID(), binding: this.options.binding, snapshot: this.snapshot };
    this.listen(channel);
    this.change('opening');
    this.timeout = window.setTimeout(() => {
      if (this.state.phase === 'opening') this.reset('地图加载超时，请重试。');
    }, 15000);
  };

  // Only the same-origin child can register. Calling directly through its opener
  // also restores the WindowProxy after a host reload without trusting a copied URL.
  connect(child: Window, channel: string, identity: string, peer: Peer) {
    if (!channel || channel !== this.channel || identity !== this.options.identityKey ||
        child.opener !== window || (this.popup && child !== this.popup)) return false;
    if (this.peer === peer) return true;
    const existing = peer.current();
    if (!this.scene && !existing) {
      if (!this.options.inChat || this.options.loading) return false;
      this.scene = { bindingId: randomUUID(), binding: this.options.binding, snapshot: {} };
      this.change('reconnecting', '两个窗口均已刷新，正在重新加载已保存的地图数据。');
    }
    this.popup = child;
    this.peer = peer;
    this.prepared = undefined;
    this.revision = 0;
    this.scene ??= structuredClone(existing!);
    peer.receive(structuredClone(this.scene), this.address());
    if (existing && existing.bindingId === this.scene.bindingId) this.ready(peer);
    return true;
  }
  ready(peer: Peer) {
    if (this.peer !== peer || !this.scene) return;
    window.clearTimeout(this.timeout);
    remember(this.key, this.channel);
    this.change('external');
    peer.freeze(false);
    this.sync();
    if (this.queuedFocus) {
      const selection = this.queuedFocus;
      this.queuedFocus = undefined;
      this.focus(selection);
    }
  }
  leaving(peer: Peer) {
    if (this.peer !== peer || !this.scene) return;
    this.scene.snapshot = structuredClone(peer.current()?.snapshot ?? this.scene.snapshot);
    this.peer = undefined;
    this.prepared = undefined;
    if (this.state.phase !== 'opening') this.change('reconnecting');
  }
  sync() {
    const { binding, inChat, loading } = this.options;
    if (!this.scene || !this.peer || !inChat || loading || this.state.phase !== 'external') return;
    if (this.scene.binding.workspaceId && !binding.workspaceId) return;
    if (!sameOwner(this.scene.binding, binding)) {
      if (!this.approved() && !this.peer.gate.approve(window)) return;
      this.queuedFocus = undefined;
      this.prepared = undefined;
      this.scene = { bindingId: randomUUID(), binding, snapshot: {} };
      this.revision = 0;
    } else {
      const before = this.scene.binding;
      if (before.readOnly === binding.readOnly && before.task?.archived === binding.task?.archived &&
          before.task?.taskTitle === binding.task?.taskTitle && before.task?.refreshKey === binding.task?.refreshKey &&
          before.task?.taskContext === binding.task?.taskContext) return;
      this.scene.binding = binding;
    }
    this.peer.receive(structuredClone(this.scene), this.address());
  }
  private approved() {
    return this.prepared && this.prepared.peer === this.peer && this.peer.gate.version === this.prepared.version;
  }
  prepare(seatChange: boolean) {
    if (!this.channel) return true;
    if (this.popup?.closed) { this.closed(); return true; }
    if (!this.peer || this.state.phase !== 'external') return false;
    if (!this.approved() && !this.peer.gate.approve(window)) return false;
    this.prepared = { peer: this.peer, version: this.peer.gate.version };
    if (seatChange) this.dock(true);
    else {
      const approval = this.prepared;
      window.setTimeout(() => { if (this.prepared === approval) this.prepared = undefined; }, 3000);
    }
    return true;
  }
  focus(selection: MapSelection) {
    if (!this.channel) return false;
    if (this.peer && this.scene && this.state.phase === 'external') {
      if (this.options.inChat && !sameOwner(this.scene.binding, this.options.binding)) return true;
      this.bus?.postMessage({ ...this.address(), type: 'focus', token: ++this.token, selection });
      this.popup?.focus();
    } else if (this.state.phase !== 'docking') this.queuedFocus = selection;
    return true;
  }
  async act(peer: Peer, bindingId: string, action: Action) {
    if (peer !== this.peer || this.state.phase !== 'external' || this.scene?.bindingId !== bindingId)
      throw new Error('地图连接已变化，请重新连接。');
    if (action.kind === 'dock') { this.dock(); return; }
    const target = this.options.binding;
    const original = this.scene.binding;
    if (original.workspaceId !== target.workspaceId || original.sessionId !== target.sessionId ||
        (!original.sessionId && original.draftKey !== target.draftKey) ||
        (this.options.inChat && !sameOwner(original, target)))
      throw new Error('当前对话已变化，请重新定位。');
    await this.options.action(structuredClone(action));
    window.focus();
  }
  dock = (immediate = false) => {
    if (!this.peer || !this.scene || this.state.phase !== 'external') return;
    if (!this.approved() && !this.peer.gate.approve(window)) return;
    const snapshot = structuredClone(this.peer.current()?.snapshot ?? this.scene.snapshot);
    if (immediate || !this.options.inChat) {
      this.options.restore(snapshot);
      this.reset();
      return;
    }
    this.prepared = { peer: this.peer, version: this.peer.gate.version };
    this.peer.freeze(true);
    this.change('docking');
    this.options.restore(snapshot);
    this.timeout = window.setTimeout(() => {
      if (this.state.phase === 'docking') this.cancelDock();
    }, 15000);
  };
  retry = () => {
    if (this.popup?.closed) this.closed();
    else this.bus?.postMessage({ type: 'reconnect' });
  };
  recover = () => {
    if (this.state.phase !== 'reconnecting' || !window.confirm('在主屏恢复最近视图？未同步的修改无法恢复。')) return;
    this.options.restore(this.scene?.snapshot ?? {});
    this.reset(undefined, false);
  };
  private closed() {
    if (this.scene && this.state.phase !== 'opening') this.options.restore(this.scene.snapshot);
    this.reset();
  }
  private reset(notice?: string, close = true) {
    window.clearTimeout(this.timeout);
    remember(this.key);
    this.bus?.close();
    if (close && this.popup && !this.popup.closed) {
      this.peer?.finish();
      this.popup.close();
    }
    this.peer = undefined;
    this.popup = undefined;
    this.channel = '';
    this.scene = undefined;
    this.queuedFocus = undefined;
    this.prepared = undefined;
    if (this.state.phase !== 'opening') this.local = new EditGate();
    this.change('inline', notice);
  }
}
