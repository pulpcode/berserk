import { useEffect, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { useApi } from './api';
import { randomUUID } from './random-uuid';

interface Conversation { sessionId: string; workspaceId: string; draft: string }

export function useHandoffTarget({ enabled, sessionId, workspaceId, draft, setDraft }:
  Conversation & { enabled: boolean; setDraft: (text: string) => void }) {
  const viewId = useApi().headers['x-axon-view'];
  useEffect(() => {
    if (!enabled || !viewId || window !== window.top) return;
    function receive(event: MessageEvent) {
      const data = event.data;
      if (event.source !== window || event.origin !== location.origin || data?.type !== 'axon-handoff') return;
      const matches = data.viewId === viewId && data.sessionId === sessionId && data.workspaceId === workspaceId;
      let status = matches ? 'ready' : 'other';
      if (matches && typeof data.draft === 'string' && data.draft) {
        if (draft && draft !== data.draft) status = 'conflict';
        else if (!draft) setDraft(data.draft);
      }
      window.postMessage({ type: 'axon-handoff-result', id: data.id, status }, location.origin);
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [enabled, viewId, sessionId, workspaceId, draft, setDraft]);
}

export function ExpandWorkbench({ sessionId, workspaceId, draft, blocked }: Conversation & { blocked: boolean }) {
  const viewId = useApi().headers['x-axon-view'];
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const origin = location.ancestorOrigins?.[0];
  useEffect(() => {
    if (!pending) return;
    function finish(status: string) {
      setPending('');
      setError(status === 'ok' ? '' : status === 'conflict'
        ? '工作台已有不同草稿，请先处理。两处草稿均已保留。'
        : '工作台未就绪，请检查登录状态或重新加载扩展。');
    }
    function receive(event: MessageEvent) {
      if (event.source === parent && event.origin === origin && event.data?.type === 'axon-expanded' &&
          event.data.id === pending) finish(event.data.status);
    }
    const timer = window.setTimeout(() => finish('failed'), 12000);
    window.addEventListener('message', receive);
    return () => { clearTimeout(timer); window.removeEventListener('message', receive); };
  }, [pending, origin]);
  function expand() {
    if (parent === window || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')) {
      window.open(sessionId ? '/?session=' + encodeURIComponent(sessionId) : '/', '_blank', 'noopener,noreferrer');
      return;
    }
    const id = randomUUID();
    setError('');
    setPending(id);
    parent.postMessage({ type: 'axon-expand', id, sessionId, workspaceId, viewId, draft }, origin);
  }
  return <>
    <button type="button" className="icon-button expand-workbench" aria-label="在工作台中继续"
      title={blocked ? '请等会话或网页读取就绪' : '在工作台中继续'} disabled={blocked || !!pending} onClick={expand}>
      <Maximize2 size={16} aria-hidden="true" />
    </button>
    {error && <span role="alert" className="expand-error">{error}</span>}
  </>;
}
