import { useState, type RefObject } from 'react';
import type { Workspace } from '../../contracts';
import type { AnnotationBinding, AnnotationRef, AnnotationSelection } from '../../contracts/annotations';
import type { ContextCatalog, MapConfig, SituationObject } from '../../contracts/context';
import { useApi } from '../api';
import { useInformationQuery } from '../information-ui';
import { randomUUID } from '../random-uuid';
import { Panel } from '../Resources';
import type { useChat } from '../useChat';
import { refKey } from './evidence';
import { guardMapNavigation } from './popout';

type MapConversationOptions = {
  enabled: boolean;
  active: boolean;
  canCollaborate: boolean;
  view: string;
  busy: boolean;
  chat: ReturnType<typeof useChat>;
  navigationRequestRef: RefObject<number>;
  navigationWorkspaces: Workspace[];
  informationTaskId: string;
  selectSession: (id: string) => void;
  focusComposer: () => void;
  onError: (message: string) => void;
};

export function useSituationConversation({
  enabled, active, canCollaborate, view, busy, chat, navigationRequestRef, navigationWorkspaces,
  informationTaskId, selectSession, focusComposer, onError,
}: MapConversationOptions) {
  const { api } = useApi();
  const mapCatalog = useInformationQuery<ContextCatalog>('/api/context/catalog', active && enabled, 60000);
  const [mapToolbarTarget, setMapToolbarTarget] = useState<HTMLDivElement | null>(null);
  const mapConfig = useInformationQuery<MapConfig>('/api/context/map-config', active && enabled, 60000);
  const [mapObject, setMapObject] = useState<SituationObject>();
  const [mapCreationError, setMapCreationError] = useState('');
  const [mapCreating, setMapCreating] = useState(false);
  const [mapWorkspace, setMapWorkspace] = useState('');
  function referenceError(message: string) {
    onError(message);
    return message;
  }
  function referenceMapObject(item: SituationObject) {
    if (!enabled || !canCollaborate) return '当前账号不能引用地图对象。';
    if (view === 'chat' && busy) {
      return referenceError('正在执行时只能排队文本，请等待回复完成后引用地图对象。');
    }
    if (view === 'chat' && chat.workspaceId) {
      const owner = chat.resolveDraftOwner();
      const refs = chat.composerSelections.current(owner).contextRefs || [];
      if (refs.length >= 20 && !refs.some(ref => refKey(ref) === refKey(item.ref))) {
        return referenceError('每次最多引用 20 个地图对象。');
      }
      chat.composerSelections.setContextRefs(owner, [...refs, item.ref]);
      focusComposer();
      return;
    }
    setMapObject(item);
    setMapCreationError('');
    setMapWorkspace(view === 'task_information' ? navigationWorkspaces.find(w => w.taskSpaceId === informationTaskId)?.id || '' : '');
  }

  async function resolveWorkspace(target: string) {
    if (!target.startsWith('task:')) return target;
    const workspace = await api<Workspace>(`/api/tasks/${encodeURIComponent(target.slice(5))}/workspace`, {});
    await chat.refreshActivity();
    return workspace.id;
  }

  async function prepareMapConversation() {
    if (!mapObject || !mapWorkspace || mapCreating || !canCollaborate || !guardMapNavigation()) return;
    const navigation = navigationRequestRef.current;
    setMapCreating(true); setMapCreationError('');
    try {
      const workspaceId = await resolveWorkspace(mapWorkspace);
      const id = await chat.create(workspaceId, undefined, { useDraft: false, navigate: false, entry: `map:${refKey(mapObject.ref)}` });
      if (!id) throw new Error('创建对话未完成，请核对会话列表后重试。');
      chat.composerSelections.setContextRefs(id, [mapObject.ref]);
      if (navigation === navigationRequestRef.current) { setMapObject(undefined); selectSession(id); }
    } catch (error) {
      if (navigation === navigationRequestRef.current) setMapCreationError(error instanceof Error ? error.message : '创建对话失败，请重试。');
    } finally { setMapCreating(false); }
  }

  function referenceAnnotation(ref: AnnotationSelection) {
    if (!enabled) return '当前账号不能引用标注。';
    if (view === 'chat' && busy) {
      return referenceError('正在执行时只能排队文本，请等待回复完成后引用标注。');
    }
    const expandedSession = view === 'situation' ? new URLSearchParams(location.search).get('sessionId') : null;
    if (!expandedSession && (!chat.workspaceId || view !== 'chat')) {
      return referenceError('请进入对话地图引用，或基于此版本新建会话。');
    }
    const owner = expandedSession || chat.resolveDraftOwner();
    const refs = chat.composerSelections.current(owner).annotationRefs || [];
    if (refs.length >= 20) {
      return referenceError('每次最多引用 20 个标注选择。');
    }
    if (expandedSession && expandedSession !== chat.selected && !guardMapNavigation()) return '已取消切换对话。';
    chat.composerSelections.setAnnotationRefs(owner, [...refs, ref]);
    if (expandedSession) selectSession(expandedSession);
    focusComposer();
  }

  async function deriveAnnotations(taskId: string, ref: AnnotationRef) {
    if (!enabled) throw new Error('当前账号不使用业务标注。');
    const navigation = navigationRequestRef.current;
    const target = navigationWorkspaces.find(workspace => workspace.taskSpaceId === taskId)?.id;
    if (!target) throw new Error('当前任务不可访问。');
    if (!guardMapNavigation()) throw new Error('已取消新建对话。');
    const workspaceId = await resolveWorkspace(target);
    const id = await chat.create(workspaceId, undefined, {useDraft:false, navigate:false, entry:`annotation:${JSON.stringify(ref)}`});
    if (!id) throw new Error('会话准备未完成。');
    const path = `/api/sessions/${encodeURIComponent(id)}/annotation`;
    const binding = await api<AnnotationBinding>(path);
    await api(`${path}/base`, {clientActionId:randomUUID(), expectedBindingRevision:binding.bindingRevision, baseRef:ref}, 'PUT');
    if (navigation === navigationRequestRef.current) selectSession(id);
  }

  const mapConversationPanel = mapObject && <Panel title="引用并提问" close={() => {
    navigationRequestRef.current++;
    setMapObject(undefined);
  }}>
    <p>{mapObject.name} · 发送问题时读取最新状态</p>
    <label>会话保存位置<select value={mapWorkspace} disabled={mapCreating} onChange={event => setMapWorkspace(event.target.value)}>
      <option value="">选择任务空间或个人空间</option>
      {navigationWorkspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
    </select></label>
    {mapCreationError && <p className="resource-error" role="alert">{mapCreationError}</p>}
    <button className="primary-action" disabled={!mapWorkspace || chat.creating || mapCreating} onClick={() => void prepareMapConversation()}>
      {mapCreating ? '正在准备对话…' : '创建对话草稿'}
    </button>
  </Panel>;
  return {mapCatalog, mapConfig, mapToolbarTarget, setMapToolbarTarget, referenceMapObject, referenceAnnotation, deriveAnnotations, mapConversationPanel};
}
