import { useEffect, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { SquareArrowDownLeft } from 'lucide-react';
import AnnotationWorkspace from '../annotations/AnnotationWorkspace';
import { randomUUID } from '../random-uuid';
import SituationView from './SituationView';
import { MapTransferContext, type MapSnapshot } from './map-transfer';
import { EditGate, matches, type Action, type Address, type MapSelection } from './popout-protocol';
import type { MapHost, Peer, Scene } from './popout';

class Popup implements Peer {
  id = randomUUID();
  gate = new EditGate();
  private channel = new URLSearchParams(location.search).get('channel')!;
  private bus?: BroadcastChannel;
  private host?: MapHost;
  private address?: Address;
  private token = 0;
  private revision = 0;
  private queued = false;
  private scene?: Scene;
  private initialized = false;
  private listeners = new Set<() => void>();
  private state: { scene?: Scene; locked: boolean; offline: boolean; notice?: string; selection: MapSelection } =
    { locked: true, offline: false, selection: {} };
  read = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private change(patch: Partial<typeof this.state>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }
  current = () => this.scene;
  freeze = (locked: boolean) => this.change({ locked });
  finish = () => {
    this.host = undefined;
    flushSync(() => this.change({ scene: undefined }));
  };
  constructor(private identity: string) {}
  connect = () => {
    try {
      const opener = window.opener as Window | null;
      const host = opener && !opener.closed ? opener.axonMapHost : undefined;
      if (host && host.connect(window, this.channel, this.identity, this)) {
        this.host = host;
        if (this.state.offline) this.change({ offline: false });
        return;
      }
    } catch { /* The opener may be navigating or no longer same-origin. */ }
    this.host = undefined;
    if (!this.state.offline) this.change({ offline: true });
  };
  attach() {
    this.bus = new BroadcastChannel('axon-map-popout:' + this.channel);
    this.bus.onmessage = ({ data }) => {
      if (data?.type === 'reconnect') { this.connect(); return; }
      if (this.state.offline || !this.address || !matches(data, this.address) ||
          data.type !== 'focus' || data.token <= this.token) return;
      this.token = data.token;
      const change = data.selection;
      const selection = { ...this.state.selection, ...change };
      if ('source' in change) selection.sourceFocusRequest = (this.state.selection.sourceFocusRequest ?? 0) + 1;
      if ('annotation' in change) selection.annotationFocusRequest = (this.state.selection.annotationFocusRequest ?? 0) + 1;
      if (change.analysis) selection.analysis = { ...change.analysis, focusRequest: (this.state.selection.analysis?.focusRequest ?? 0) + 1 };
      this.change({ selection, notice: undefined });
      this.update({});
    };
    this.connect();
    const check = window.setInterval(this.connect, 600);
    const leave = () => this.host?.leaving(this);
    window.addEventListener('pagehide', leave);
    return () => {
      leave();
      window.removeEventListener('pagehide', leave);
      window.clearInterval(check);
      this.bus?.close();
      this.bus = undefined;
    };
  }
  receive = (next: Scene, address: Address) => {
    if (this.address?.hostId !== address.hostId) this.token = 0;
    this.address = address;
    if (next.bindingId !== this.scene?.bindingId) {
      this.gate = new EditGate();
      this.initialized = false;
      this.scene = next;
      const url = new URL(location.href);
      for (const [key, value] of Object.entries({ taskId: next.binding.task?.taskId, sessionId: next.binding.sessionId })) {
        if (value) url.searchParams.set(key, value);
        else url.searchParams.delete(key);
      }
      history.replaceState(null, '', url);
      this.change({ scene: next, selection: { analysis: next.snapshot.analysis }, notice: undefined, locked: true });
    } else {
      this.scene = { ...this.scene, binding: next.binding };
      this.change({ scene: this.scene });
    }
  };
  ready = () => {
    if (this.initialized) return;
    this.initialized = true;
    this.host?.ready(this);
    this.update({});
  };
  update = (patch: Partial<MapSnapshot>) => {
    if (!this.scene || !this.address) return;
    const snapshot = { ...this.scene.snapshot, ...patch, analysis: this.state.selection.analysis };
    this.scene = { ...this.scene, snapshot };
    if (!this.initialized || this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (!this.initialized || !this.scene || !this.address || !this.host) return;
      this.bus?.postMessage({ ...this.address, type: 'snapshot', revision: ++this.revision, snapshot: this.scene.snapshot });
    });
  };
  analysis(change?: Partial<NonNullable<MapSelection['analysis']>>) {
    const selection = this.state.selection;
    this.change({ selection: { ...selection, analysis: change && selection.analysis ? { ...selection.analysis, ...change } : undefined } });
    this.update({});
  }
  private inFlight = new Set<Action['kind']>();
  async act(action: Action) {
    const scene = this.scene;
    this.connect();
    if (!this.host || !scene || this.state.offline || this.inFlight.has(action.kind)) return;
    this.inFlight.add(action.kind);
    try {
      await this.host.act(this, scene.bindingId, action);
      if (scene.bindingId === this.scene?.bindingId && (action.kind === 'source' || action.kind === 'annotation'))
        this.change({ notice: '已引用到对话' });
    } catch (error) {
      if (scene.bindingId === this.scene?.bindingId)
        this.change({ notice: (error as Error).message || '操作失败，请重试。' });
    } finally {
      this.inFlight.delete(action.kind);
    }
  }
}

export default function SituationPopoutPage({ identityKey }: { identityKey: string; seatId?: string }) {
  const [popup] = useState(() => new Popup(identityKey));
  const { scene, locked, offline, notice, selection } = useSyncExternalStore(popup.subscribe, popup.read);
  useEffect(() => popup.attach(), [popup]);
  const controls = <div className="map-workspace-controls" role="group" aria-label="地图窗口控制">
    <button type="button" className="map-dock-button" data-map-layout-control title="收回地图"
      onClick={() => void popup.act({ kind: 'dock' })}><SquareArrowDownLeft size={16} aria-hidden="true"/>收回地图</button>
  </div>;
  const layer = selection.analysis;
  const shared = {
    workspaceControls: controls,
    analysis: layer && { ...layer, toggle: () => popup.analysis({ visible: !layer.visible }), clear: () => popup.analysis(),
      pick: (selected?: string) => popup.analysis({ selected }),
      locate: (focusItem?: string) => popup.analysis({ visible: true, selected: focusItem, focusItem, focusRequest: layer.focusRequest + 1 }) },
  };
  const task = scene?.binding.task;
  return <main className="map-popout">
    {!offline && !scene && <div role="status">正在连接地图…</div>}
    {offline ? <div role="status">主工作区连接已中断，已暂停编辑。<button data-map-layout-control onClick={popup.connect}>重试连接</button></div> :
      notice && <div role="status">{notice}</div>}
    {scene && <div key={scene.bindingId} className="situation-side-panel" inert={locked || offline}>
      <MapTransferContext.Provider value={{ initial: scene.snapshot, update: popup.update, edit: popup.gate.edit, ready: popup.ready }}>
        {task ? <AnnotationWorkspace {...task} {...shared} initial={selection.annotation} focusRequest={selection.annotationFocusRequest}
          sourceInitial={selection.source} sourceFocusRequest={selection.sourceFocusRequest}
          sourceReference={item => void popup.act({ kind: 'source', item })}
          reference={selection => void popup.act({ kind: 'annotation', selection })}
          openSession={id => void popup.act({ kind: 'session', id })}
          openTask={() => void popup.act({ kind: 'task', taskId: task.taskId })}
          derive={(taskId, ref) => popup.act({ kind: 'derive', taskId, ref })}/>
          : <SituationView {...shared} readOnly={scene.binding.readOnly} initial={selection.source} focusRequest={selection.sourceFocusRequest}
              reference={item => void popup.act({ kind: 'source', item })}/>}
      </MapTransferContext.Provider>
    </div>}
  </main>;
}
