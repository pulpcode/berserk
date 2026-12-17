import type { TaskContext } from '../../contracts/access';
import type { AnnotationRef, AnnotationSelection } from '../../contracts/annotations';
import type { SituationObject } from '../../contracts/context';
import type { SpatialResult } from '../../contracts/spatial';
import type { MapReference } from './evidence';
import type { MapSnapshot } from './map-transfer';

export type MapSelection = {
  analysis?: { result: SpatialResult; visible: boolean; selected?: string; focusItem?: string; focusRequest: number };
  source?: MapReference;
  annotation?: AnnotationSelection;
  sourceFocusRequest?: number;
  annotationFocusRequest?: number;
};
export type Snapshot = MapSnapshot & Pick<MapSelection, 'analysis'>;
export interface Binding {
  workspaceId?: string;
  sessionId?: string;
  draftKey?: string;
  readOnly: boolean;
  task?: {
    taskId: string;
    taskTitle?: string;
    taskContext?: TaskContext;
    archived?: boolean;
    refreshKey?: string;
    sessionId?: string;
  };
}
export type Action =
  | { kind: 'source'; item: SituationObject }
  | { kind: 'annotation'; selection: AnnotationSelection }
  | { kind: 'derive'; taskId: string; ref: AnnotationRef }
  | { kind: 'session'; id: string }
  | { kind: 'task'; taskId?: string }
  | { kind: 'dock' };

export type Address = { bindingId: string; popupId: string; hostId: string };
export type Message = Address & (
  | { type: 'snapshot'; revision: number; snapshot: Snapshot }
  | { type: 'focus'; token: number; selection: MapSelection }
);
export function matches(message: unknown, current: Address): message is Message {
  if (!message || typeof message !== 'object') return false;
  const value = message as Message;
  if (value.bindingId !== current.bindingId || value.hostId !== current.hostId || value.popupId !== current.popupId) return false;
  if (value.type === 'snapshot') return Number.isSafeInteger(value.revision) && !!value.snapshot && typeof value.snapshot === 'object';
  return value.type === 'focus' && Number.isSafeInteger(value.token) && !!value.selection && typeof value.selection === 'object';
}
export function sameOwner(a: Binding, b: Binding) {
  return a.workspaceId === b.workspaceId && a.sessionId === b.sessionId &&
    (!!a.sessionId || a.draftKey === b.draftKey) && a.task?.taskId === b.task?.taskId;
}
export function popupUrl(channel: string, seatId?: string) {
  const params = new URLSearchParams({ popout: '1', channel });
  if (seatId) params.set('seatId', seatId);
  return '/situation?' + params;
}
export function isMapPopout() {
  const params = new URLSearchParams(location.search);
  return location.pathname === '/situation' && params.get('popout') === '1' && !!params.get('channel');
}

export class EditGate {
  dirty = false;
  pending = false;
  version = 0;
  edit = (dirty: boolean, pending: boolean) => {
    this.dirty = dirty;
    this.pending = pending;
    this.version++;
  };
  approve(dialog: Window = window) {
    if (this.pending) {
      dialog.alert('地图正在保存，请等待保存完成后重试。');
      return false;
    }
    const version = this.version;
    if (this.dirty && !dialog.confirm('地图有未保存的标绘修改，放弃修改并继续吗？')) return false;
    return version === this.version && !this.pending;
  }
}
