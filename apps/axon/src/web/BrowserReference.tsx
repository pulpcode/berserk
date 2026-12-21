import { BrowserInstall } from './BrowserInstall';
import { Panel } from './Resources';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Globe2, TextQuote, X } from 'lucide-react';
import './browser-reference.css';
import { checkResponse, useApi } from './api';
import { randomUUID } from './random-uuid';

interface Grant { persistent?: boolean; scope?: 'selection' | 'document'; handle: string; title: string; domain: string }
interface Reply extends Partial<Grant> {
  capabilities?: { connect?: boolean; snapshot?: boolean };
  sessionId?: string;
  status: 'ok' | 'cancelled' | 'unavailable' | 'deny' | 'timeout';
  result?: { source: { title: string; host: string; capturedAt: string }; coverage: { nextPage?: number; partial: boolean; reason: string } };
}
interface Scope { browserReadId?: string; page?: number; sessionId: string; viewId: string }
type Action = 'observe' | 'revoke-control' | 'control' | 'arm' | 'disarm' | 'ping' | 'pick' | 'read' | 'revoke' | 'restore' | 'bind';

function bridge(scope: Scope, action: Action, signal: AbortSignal, handle?: string, label = ''): Promise<Reply> {
  const target = window.parent;
  const origin = target === window ? location.origin : location.ancestorOrigins?.[0];
  if (signal.aborted || (target !== window && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || ''))) {
    return Promise.resolve({ status: 'unavailable' });
  }
  const id = randomUUID();
  return new Promise(resolve => {
    const timeout = window.setTimeout(cancel, action === 'pick' || action === 'observe' || action === 'control' ? 125000 : action === 'ping' ? 5000 : 15000);
    function finish(reply: Reply) {
      window.clearTimeout(timeout);
      window.removeEventListener('message', receive);
      signal.removeEventListener('abort', cancel);
      resolve(reply);
    }
    function cancel() { finish({ status: 'unavailable' }); }
    function receive(event: MessageEvent) {
      if (event.source === target && event.origin === origin && event.data?.type === 'axon-browser-response' && event.data.id === id) finish(event.data);
    }
    window.addEventListener('message', receive);
    signal.addEventListener('abort', cancel, { once: true });
    target.postMessage({ type: 'axon-browser-request', id, action, ...scope, handle, label }, origin);
  });
}

function grantOf(reply: Reply): Grant | undefined {
  const { handle, domain, title } = reply;
  if (reply.status === 'ok' && typeof handle === 'string' && typeof domain === 'string') {
    return { handle, domain, persistent: reply.persistent, scope: reply.scope, title: typeof title === 'string' ? title : '' };
  }
}

export function companionSession(action: 'restore' | 'bind', viewId: string, sessionId = '', token?: string) {
  return bridge({ sessionId, viewId }, action, new AbortController().signal, token);
}

export function useBrowserReference(sessionId: string, draft = '') {
  const companion = location.pathname === '/browser-companion' && parent !== window;
  const { headers, request, url } = useApi();
  const viewId = headers['x-axon-view'];
  const [owner, setOwner] = useState<{ sessionId: string; lifetime: AbortSignal }>();
  const available = owner?.sessionId === sessionId && !owner.lifetime.aborted;
  const [installFor,setInstallFor] = useState('');
  const [canConnect, setCanConnect] = useState(false);
  const [connection, setConnection] = useState<{ id: string; handle: string; signal: AbortSignal }>();
  const [grant, setGrant] = useState<Grant>();
  // Legacy drafts written before structured webpage quotes remain text-only.
  const paused = /^网页摘录（.+）$/m.test(draft);
  const attached = Boolean(grant && !paused);
  const [picking, setPicking] = useState(false);
  const [readSignal, setReadSignal] = useState<AbortSignal>();
  const [notice, setNotice] = useState('');
  const [inlineHandle, setInlineHandle] = useState<string>();
  const operation = useRef<AbortController | undefined>(undefined);

  const reset = useCallback(() => {
    operation.current?.abort();
    operation.current = new AbortController();
    return operation.current.signal;
  }, []);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const refresh = useCallback(async () => {
    const current = lifetime.current;
    if (!current || current.signal.aborted || !viewId || !sessionId) return;
    const signal = reset();
    const reply = await bridge({ sessionId, viewId }, 'ping', signal);
    if (signal.aborted) return;
    setOwner(reply.status === 'ok' ? { sessionId, lifetime: current.signal } : undefined);
    setCanConnect(reply.capabilities?.snapshot === true);
    setGrant(grantOf(reply));
    setPicking(false);
    setNotice('');
  }, [sessionId, viewId, reset]);
  useEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    void refresh();
    return () => {
      current.abort();
      operation.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    if (!grant) return;
    const origin = companion ? location.ancestorOrigins[0] : location.origin;
    function invalidate(event: MessageEvent) {
      if (event.source !== parent || event.origin !== origin ||
          event.data?.handle !== grant?.handle) return;
      if (companion && event.data.type === 'axon-control-visible') {
        setInlineHandle(event.data.visible ? grant?.handle : undefined);
        return;
      }
      if (companion && event.data.type === 'axon-control-revoked') {
        setGrant(old => old?.handle === grant?.handle && old ? { ...old, persistent:false } : old);
        return;
      }
      if (event.data.type !== 'axon-browser-invalidated') return;
      setGrant(undefined);
      setNotice(companion ? '' : '网页关联已失效，请重新关联。');
    }
    window.addEventListener('message', invalidate);
    return () => window.removeEventListener('message', invalidate);
  }, [companion, grant]);

  async function choose(action: 'pick' | 'revoke', label: string) {
    const signal = reset();
    setPicking(true);
    setNotice('');
    const reply = await bridge({ sessionId, viewId }, action, signal, grant?.handle, label);
    if (signal.aborted) return;
    setPicking(false);
    if (action==='pick' && reply.status==='ok' && lifetime.current && !lifetime.current.signal.aborted) {
      setOwner({ sessionId, lifetime: lifetime.current.signal });
      setCanConnect(reply.capabilities?.snapshot===true);
    }
    if (companion && lifetime.current && !lifetime.current.signal.aborted) {
      setOwner({ sessionId, lifetime: lifetime.current.signal });
    }
    if (reply.status === 'cancelled') return;
    const next = grantOf(reply);
    if (action === 'revoke' && reply.status !== 'ok') {
      setNotice('未能确认断开，请重试。');
      return;
    }
    if (action === 'revoke') setNotice('');
    setGrant(next);
    if (action === 'pick' && !next) setNotice('无法引用，请检查网页和扩展权限。');
  }

  const stop = useCallback(() => {
    reset();
    setNotice('');
    setPicking(false);
  }, [reset]);

  const begin = useCallback((running: () => boolean) => {
    if (!owner || owner.sessionId !== sessionId || owner.lifetime.aborted) return;
    if (!attached || !grant || !sessionId || !viewId) {
      // A previous turn's status must not describe this ordinary follow-up.
      reset();
      setNotice('');
      return;
    }
    const browserReadId = randomUUID();
    const signal = reset();
    const browserSnapshot = canConnect && grant.scope === 'document';
    if (browserSnapshot) {
      const scope = { sessionId, viewId, browserReadId };
      void bridge(scope, 'arm', signal, grant.handle).then(reply => {
        if (reply.status === 'ok' && !signal.aborted) setConnection({ id: browserReadId, handle: grant.handle, signal });
      });
      signal.addEventListener('abort', () => {
        void bridge(scope, 'disarm', new AbortController().signal, grant.handle);
      }, { once: true });
    }
    setNotice('');
    const post = async (payload = {}) => {
      const response = await checkResponse(await request(url('/api/sessions/' + encodeURIComponent(sessionId) + '/browser-read'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ browserReadId, ...payload }), signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      }));
      return await response.json() as { page?: number; state: 'waiting' | 'read' | 'observe' | 'done' };
    };
    async function poll(handle: string) {
      let received = false, notified = false;
      const deadline = Date.now() + 120000;
      while (!signal.aborted && (Date.now() < deadline || (browserSnapshot && running()))) {
        const { state, page } = await post();
        if (signal.aborted) return;
        if (state === 'done' || !running()) {

          return;
        }
        if (state === 'observe' && !notified) {
          notified = true;
          setConnection(undefined);
          const reply = await bridge({sessionId, viewId, browserReadId}, 'observe', signal, handle);
          if (signal.aborted) return;
          if (reply.persistent) setGrant(old => old?.handle === handle ? {...old,persistent:true} : old);
          if (reply.status === 'unavailable') await post({error:'observation_unavailable'});
          received = true;
          setNotice(reply.status === 'unavailable' ? '未建立观察连接' : '');
        }
        if (state === 'read') {
          const reply = await bridge({ sessionId, viewId, page }, 'read', signal, handle);
          if (signal.aborted) return;
          if (!running()) {
            setNotice('本轮已结束，未发送网页内容。');
            return;
          }
          const result = reply.status === 'ok' ? reply.result : undefined;
          await post(result ? { result } : { error: 'unavailable' });
          if (signal.aborted) return;
          if (!result) {
            setGrant(undefined);
            setNotice('网页不可用，请重新选择。');
            return;
          }
          received = true;
          if (!browserSnapshot && !result.coverage.nextPage) return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 800));
      }
      if (!signal.aborted && !received) setNotice('等待网页读取超时，请重试。');
    }
    setReadSignal(signal);
    void poll(grant.handle).catch(() => {
      if (!signal.aborted) setNotice('网页读取连接中断，请重试。');
    }).finally(() => { if (!signal.aborted) setReadSignal(undefined); });
    return { browserReadId, ...(browserSnapshot ? {browserSnapshot:true} : {}) };
  }, [canConnect, owner, attached, grant, sessionId, viewId, request, url, reset]);

  const probe = connection && !connection.signal.aborted && grant?.handle === connection.handle ? async () => {
    setConnection(undefined);
    const reply = await bridge({ sessionId, viewId, browserReadId: connection.id }, 'control', connection.signal, connection.handle);
    if (reply.persistent) setGrant(old => old?.handle === connection.handle ? { ...old, persistent: true } : old);
    if (!connection.signal.aborted && reply.status !== 'ok') setNotice('未建立操作连接，仍可读取网页。');
  } : undefined;
  const revokeControl = grant?.persistent ? async () => {
    const reply = await bridge({ sessionId, viewId }, 'revoke-control', new AbortController().signal, grant.handle);
    if (reply.status === 'ok') setGrant(old => old?.handle === grant.handle ? { ...old, persistent: false } : old);
    else setNotice('未确认撤销，请重试。');
  } : undefined;
  const openBrowser = companion ? (available && !picking && !grant ? () => void choose('pick','') : undefined) : sessionId && viewId && ['http:', 'https:'].includes(location.protocol) ?
    () => available ? void choose('pick','') : setInstallFor(sessionId) : undefined;
  return { inline: Boolean(grant && inlineHandle === grant.handle), openBrowser, installing: Boolean(sessionId && installFor===sessionId), closeInstall:()=>setInstallFor(''), refresh, probe, revokeControl, reading: Boolean(readSignal && !readSignal.aborted), available, grant, attached: available && attached, picking: available && picking, notice, begin, stop, choose };
}

export function BrowserReference({ browser, companion, busy, label }: {
  browser: ReturnType<typeof useBrowserReference>; companion: boolean; busy: boolean; label: string;
}) {
  const { grant, attached, picking, notice } = browser;
  const Icon = grant?.scope === 'selection' ? TextQuote : Globe2;
  if (browser.installing && !busy) return <Panel title="引用网页" close={browser.closeInstall}>
    <BrowserInstall select={()=>{browser.closeInstall();void browser.choose('pick',label);}}/>
  </Panel>;
  if (!browser.available) return null;
  const name = grant && [grant.scope === 'selection' ? '选区' : '网页', grant.title, grant.domain].filter(Boolean).join(' · ');
  const probe = <>
    {busy && browser.probe && <button type="button" onClick={browser.probe}>测试操作连接</button>}
    {browser.revokeControl && <button type="button" onClick={browser.revokeControl}>撤销操作许可</button>}
  </>;
  if (companion) {
    if (browser.inline) return null;
    if (!grant) return notice ? <span className="attachment-notice" role="status">{notice}</span> : null;
    return <div className="companion-source">
      <details onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      }}>
        <summary aria-label="网页权限" title={name}>
          <Icon size={14} aria-hidden="true" /><span>{grant.title || grant.domain}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </summary>
        <div className="source-options">
          <strong dir="auto">{grant.title || grant.domain}</strong>
          <span dir="ltr">{grant.domain}</span>
          <span>{!attached ? '本轮暂停' : grant.scope === 'selection' ? '仅选中文字' : grant.persistent ? '允许读取和操作' : '允许读取'}</span>
          {browser.revokeControl && <button type="button" onClick={browser.revokeControl}>撤销操作许可</button>}
          <button type="button" disabled={picking} onClick={() => void browser.choose('revoke',label)}>断开网页授权</button>
        </div>
      </details>
      {notice && <span role="status" title={notice}>{notice}</span>}
    </div>;
  }
  return <div className="browser-reference">
    {probe}
    {!grant ? <button type="button" className="page-pick" disabled={busy || picking}
      aria-label="@网页" title="选择要引用的网页" onClick={() => void browser.choose('pick', label)}>
      <Globe2 size={14} aria-hidden="true" />引用网页
    </button> : <div className="page-chip">
      <button type="button" className="page-change" disabled={busy || picking}
        aria-label="更换网页" title={name + ' · 点击更换网页'}
        onClick={() => void browser.choose('pick', label)}>
        <Icon size={14} aria-hidden="true" />
        <span className="page-name">{grant.title || grant.domain}</span>
        {!attached ? <span>本轮暂停</span> : grant.scope === 'selection' && <span>仅选区</span>}
      </button>
      <button type="button" className="page-disconnect" aria-label="断开网页授权" title="断开网页授权"
        disabled={picking} onClick={() => void browser.choose('revoke', label)}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>}
    {(picking || notice) && <span role="status">{picking ? '等待扩展确认…' : notice}</span>}
  </div>;
}
