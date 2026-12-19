import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ChevronDown, Ellipsis, SquarePen } from 'lucide-react';
import { randomUUID } from './random-uuid';
import type { Workspace } from '../contracts/index';
import { companionSession } from './BrowserReference';
import { useApi } from './api';
import type { useChat } from './useChat';
import { ExpandWorkbench } from './WorkbenchHandoff';
import { SessionExpertIdentity } from './CapabilityCenter';

type Chat = ReturnType<typeof useChat>;
type Binding = { id: string };

// Keep the chat hidden until the extension has identified this tab's conversation.
export function useCompanionSession(enabled: boolean, chat: Chat) {
  const { headers, api } = useApi();
  const viewId = headers['x-axon-view'];
  const [binding, setBinding] = useState<Binding>();
  const [mode, setMode] = useState<'restore' | 'choose' | 'new' | 'chat'>('restore');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const restoring = mode === 'restore' && enabled && !chat.loading;
  const restored = useEffectEvent((sessionId?: string) => {
    if (sessionId && chat.activities.some(item => item.id === sessionId)) {
      chat.select(sessionId);
      setBinding({ id: sessionId });
      setMode('chat');
    } else setMode('choose');
  });
  useEffect(() => {
    if (!restoring) return;
    let current = true;
    void companionSession('restore', viewId).then(reply => {
      if (current) restored(reply.status === 'ok' ? reply.sessionId : undefined);
    });
    return () => { current = false; };
  }, [restoring, viewId]);

  const active = Boolean(binding && binding.id === chat.selected);
  const visible = active && mode === 'chat';
  const processed = useRef<Binding | undefined>(undefined);
  const sync = useEffectEvent((request: Binding) => {
    if (processed.current === request) return;
    processed.current = request;
    void chat.browser.refresh();
  });
  useEffect(() => {
    if (visible && binding) sync(binding);
  }, [visible, binding]);

  async function enter(space: string, existing: string, token: string) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      let id = existing;
      if (!id) {
        let workspaceId = space;
        if (space.startsWith('task:')) {
          const created = await api<Workspace>('/api/tasks/' + encodeURIComponent(space.slice(5)) + '/workspace', {});
          workspaceId = created.id;
          await chat.refreshActivity();
        }
        const created = await chat.create(workspaceId, undefined, { navigate: false, useDraft: false, entry: 'companion' });
        if (!created) throw Error('无法创建对话，请稍后重试。');
        id = created;
      }
      const reply = await companionSession('bind', viewId, id, token);
      if (reply.status !== 'ok') throw Error('未能关联对话，请检查登录和扩展状态后重试。');
      chat.select(id);
      setBinding({ id });
      setMode('chat');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '关联失败，请重试。');
    } finally { setSaving(false); }
  }
  return { mode, visible, active, enter, saving, error,
    show: (next: 'choose' | 'new' | 'chat') => { setError(''); setMode(next); } };
}

type Panel = ReturnType<typeof useCompanionSession>;
export function CompanionChooser({ panel, chat, spaces, isPrivate, createSpace }: {
  panel: Panel; chat: Chat; spaces: Workspace[]; isPrivate: (id: string) => boolean; createSpace: () => void;
}) {
  const [space, setSpace] = useState(panel.active ? chat.workspaceId : '');
  const [session, setSession] = useState(panel.active && panel.mode !== 'new' ? chat.selected : '');
  const viewId = useApi().headers['x-axon-view'];
  const available = spaces.some(item => item.id === space);
  const sessions = chat.activities.filter(item => item.workspaceId === space);
  const valid = available && (!session || sessions.some(item => item.id === session));
  const choose = useEffectEvent((action: string, token: string) => {
    if (panel.saving) return;
    if (action === 'cancel' && panel.active) panel.show('chat');
    if (action === 'enter' && valid && !chat.loading) void panel.enter(space, session, token);
  });
  const restoring = panel.mode === 'restore';
  const ready = valid && !chat.loading;
  useEffect(() => {
    const origin = location.ancestorOrigins?.[0];
    if (restoring || panel.saving || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) return;
    const id = randomUUID();
    function receive(event: MessageEvent) {
      if (event.origin === origin && event.source === parent &&
          event.data?.type === 'axon-entry-action' && event.data.id === id) {
        choose(event.data.action, event.data.token);
      }
    }
    window.addEventListener('message', receive);
    parent.postMessage({ type: 'axon-entry-choice', id, viewId, space, sessionId: session,
      valid: ready, active: panel.active }, origin);
    return () => {
      window.removeEventListener('message', receive);
    };
  }, [restoring, viewId, space, session, ready, panel.active, panel.saving]);
  useEffect(() => () => {
    const origin = location.ancestorOrigins?.[0];
    if (origin) parent.postMessage({ type: 'axon-entry-hide' }, origin);
  }, []);
  if (panel.mode === 'restore') return <p className="companion-wait" role="status">正在查找此标签页的对话…</p>;
  return <section className="companion-chooser">
    <h1>{panel.mode === 'new' ? '新建对话' : panel.active ? '切换对话' : '开始对话'}</h1>
    <p>再次打开此标签页的侧栏时，将继续所选对话。</p>
    <div>
      <fieldset disabled={panel.saving || chat.loading}>
        <label>工作空间
          <select aria-label="工作空间" value={available ? space : ''} required onChange={event => {
            setSpace(event.target.value); setSession('');
          }}>
            <option value="" disabled>请选择工作空间</option>
            {[false, true].map(personal => {
              const group = spaces.filter(item => isPrivate(item.id) === personal);
              return group.length > 0 && <optgroup key={String(personal)} label={personal ? '个人空间' : '任务空间'}>
                {group.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </optgroup>;
            })}
          </select>
        </label>
        {!spaces.length && <button type="button" className="companion-link" onClick={createSpace}>新建个人空间</button>}
        <label>对话
          <select aria-label="对话" value={session} disabled={!available} onChange={event => setSession(event.target.value)}>
            <option value="">＋ 新建对话</option>
            {sessions.map(item => <option key={item.id} value={item.id}>{item.title || '新对话'} · {item.id.slice(0, 6)}</option>)}
          </select>
        </label>
      </fieldset>
      {panel.error && <p role="alert">{panel.error}</p>}
    </div>
  </section>;
}

export function CompanionHeader({ panel, chat, seat, logout }: {
  panel: Panel; chat: Chat; seat?: string; logout?: () => void;
}) {
  const [more, setMore] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const snapshot = chat.snapshots[chat.selected];
  useEffect(() => {
    if (!more) return;
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setMore(false);
    }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') setMore(false); }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [more]);
  const blocked = chat.loading || chat.browser.picking || chat.browser.reading || !snapshot;
  return <div className="companion-context">
    {panel.visible ? <>
      <button className="companion-title" aria-label="切换对话" title="切换对话" disabled={chat.browser.reading || chat.browser.picking} onClick={() => panel.show('choose')}>
        <span><small>{chat.workspace?.name}</small><strong>{snapshot?.title || '新对话'}</strong></span>
        <ChevronDown size={14} />
      </button>
      <button className="icon-button" title="新建对话" aria-label="新建对话" disabled={chat.browser.reading || chat.browser.picking} onClick={() => panel.show('new')}><SquarePen size={17} /></button>
      <ExpandWorkbench sessionId={chat.selected} workspaceId={chat.workspaceId} draft={chat.draft} blocked={blocked} />
    </> : null}
    <div ref={menu}>
      <button type="button" className="icon-button" aria-label="更多选项" title="更多选项" aria-expanded={more} onClick={() => setMore(!more)}><Ellipsis size={18} /></button>
      {more && <div className="companion-menu">
        <small>{seat}</small>
        {panel.visible && snapshot?.expert && <SessionExpertIdentity expert={snapshot.expert} source={snapshot.expertDefaultSource} />}
        {logout && <button type="button" onClick={() => { setMore(false); logout(); }}>退出登录</button>}
      </div>}
    </div>
  </div>;
}
