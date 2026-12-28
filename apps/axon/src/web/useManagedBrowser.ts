import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  LIVEVIEW_FRAME_HEADER_BYTES,
  LIVEVIEW_WS_CLOSE_AUTH_EXPIRED,
  LIVEVIEW_WS_CLOSE_CLOSED,
  LIVEVIEW_WS_CLOSE_REPLACED,
  type ManagedBrowserClientMessage,
  type ManagedBrowserLiveViewTicket,
  type ManagedBrowserNoticeKind,
  type ManagedBrowserNetworkSummary,
  type ManagedBrowserServerMessage,
  type ManagedBrowserStateSnapshot,
  type StagedDownloadInfo,
} from '../contracts/managed-browser';
import { ApiFailure, useApi } from './api';

export type ManagedBrowserConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'replaced'
  | 'conflict'
  | 'auth_expired'
  | 'error';

export interface ManagedBrowserNoticeItem {
  id: string;
  kind: ManagedBrowserNoticeKind;
  message: string;
  download?: StagedDownloadInfo;
  origin?: string;
}

export interface ManagedBrowserStatusInfo {
  enabled: boolean;
  available: boolean;
  reason?: string;
  maxDownloadBytes?: number;
  network?: ManagedBrowserNetworkSummary;
}

export interface UseManagedBrowserOptions {
  sessionId?: string;
  enabled: boolean;
  /** True only when THIS view (inline tab or popout window) owns the active Live View stream. */
  subscribed: boolean;
  /** Auto-start instance when subscribed and no instance exists yet. */
  autoStart?: boolean;
  /** True when explicitly migrating stream (popout, dock, or user clicked transfer). */
  transferOnConnect?: boolean;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  imeProxyRef: RefObject<HTMLTextAreaElement | null>;
  onSavedToWorkspace?: (file: { path: string; filename: string }) => void;
}

function isNetworkNotice(item: Pick<ManagedBrowserNoticeItem, 'kind'>) {
  return item.kind === 'policy_denied' || item.kind === 'network_error';
}

export function useManagedBrowser({
  sessionId,
  enabled,
  subscribed,
  autoStart = true,
  transferOnConnect = false,
  canvasRef,
  imeProxyRef,
  onSavedToWorkspace,
}: UseManagedBrowserOptions) {
  const { api, url } = useApi();
  const [status, setStatus] = useState<ManagedBrowserStatusInfo>({ enabled: false, available: false });
  const [state, setState] = useState<ManagedBrowserStateSnapshot | null>(null);
  const [phase, setPhase] = useState<ManagedBrowserConnectionPhase>('idle');
  const [error, setError] = useState('');
  const [replacePrompt, setReplacePrompt] = useState('');
  const [notices, setNotices] = useState<ManagedBrowserNoticeItem[]>([]);
  const [busyAction, setBusyAction] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttempt = useRef(0);
  const reconnectTimer = useRef<number | undefined>(undefined);
  const transferNext = useRef(transferOnConnect);
  const onSavedRef = useRef(onSavedToWorkspace);

  useEffect(() => {
    onSavedRef.current = onSavedToWorkspace;
  }, [onSavedToWorkspace]);

  useEffect(() => {
    transferNext.current = transferOnConnect;
  }, [transferOnConnect]);

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, [canvasRef]);

  const pushNotice = useCallback((notice: Omit<ManagedBrowserNoticeItem, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setNotices(prev => {
      const other = isNetworkNotice(notice) ? prev.filter(item => !isNetworkNotice(item)) : prev;
      return [...other.slice(-4), { ...notice, id }];
    });
  }, []);

  const dismissNotice = useCallback((id: string) => {
    setNotices(prev => prev.filter(item => item.id !== id));
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled || !sessionId) {
      setState(null);
      return null;
    }
    try {
      const data = await api<{ status: ManagedBrowserStatusInfo; instance: ManagedBrowserStateSnapshot | null }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`,
      );
      setStatus(data.status);
      setState(data.instance);
      return data.instance;
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 401) setPhase('auth_expired');
      return null;
    }
  }, [api, enabled, sessionId]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    let active = true;
    void api<{ status: ManagedBrowserStatusInfo; instance: ManagedBrowserStateSnapshot | null }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`,
    ).then(data => {
      if (!active) return;
      setStatus(data.status);
      setState(data.instance);
    }).catch(err => {
      if (!active) return;
      if (err instanceof ApiFailure && err.status === 401) setPhase('auth_expired');
    });
    return () => { active = false; };
  }, [api, enabled, sessionId]);

  const sendWs = useCallback((msg: ManagedBrowserClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const [connectSeq, setConnectSeq] = useState(0);

  const startInternal = useCallback(async (replaceExisting = false, triggerReconnect = false) => {
    if (!sessionId) return null;
    setBusyAction(true);
    setError('');
    setReplacePrompt('');
    try {
      const next = await api<ManagedBrowserStateSnapshot>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`,
        { replaceExisting },
      );
      setState(next);
      if (triggerReconnect && !wsRef.current) {
        setConnectSeq(n => n + 1);
      }
      return next;
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'USER_BROWSER_LIMIT_REACHED') {
        setReplacePrompt(err.message);
      } else {
        setError(err instanceof Error ? err.message : '启动托管浏览器失败。');
      }
      return null;
    } finally {
      setBusyAction(false);
    }
  }, [api, sessionId]);

  const start = useCallback((replaceExisting = false) => startInternal(replaceExisting, true), [startInternal]);

  const destroy = useCallback(async () => {
    if (!sessionId) return;
    setBusyAction(true);
    try {
      wsRef.current?.close(LIVEVIEW_WS_CLOSE_CLOSED, 'USER_DESTROY');
      wsRef.current = null;
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/managed-browser`, undefined, 'DELETE');
      clearCanvas();
      setState(null);
      setPhase('idle');
      setNotices([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止托管浏览器失败。');
    } finally {
      setBusyAction(false);
    }
  }, [api, clearCanvas, sessionId]);

  const takeover = useCallback(async () => {
    if (!sessionId) return;
    setBusyAction(true);
    setError('');
    try {
      const next = await api<ManagedBrowserStateSnapshot>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/control`,
        { action: 'takeover' },
      );
      setState(next);
      const activeTag = document.activeElement?.tagName;
      if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
        imeProxyRef.current?.focus({ preventScroll: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换人工接管失败。');
    } finally {
      setBusyAction(false);
    }
  }, [api, imeProxyRef, sessionId]);

  const handback = useCallback(async (exitPrivacy = false) => {
    if (!sessionId) return;
    setBusyAction(true);
    setError('');
    try {
      const next = await api<ManagedBrowserStateSnapshot>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/control`,
        { action: 'handback', exitPrivacy },
      );
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : '交还助手失败。');
    } finally {
      setBusyAction(false);
    }
  }, [api, sessionId]);

  const setPrivacy = useCallback(async (paused: boolean) => {
    if (!sessionId) return;
    setBusyAction(true);
    setError('');
    try {
      const next = await api<ManagedBrowserStateSnapshot>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/privacy`,
        { paused },
      );
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换隐私暂停失败。');
    } finally {
      setBusyAction(false);
    }
  }, [api, sessionId]);

  const navigate = useCallback(async (action: 'goto' | 'back' | 'forward' | 'reload', targetUrl?: string) => {
    if (!sessionId) return;
    setBusyAction(true);
    setError('');
    setNotices(prev => prev.filter(item => !isNetworkNotice(item)));
    try {
      const next = await api<ManagedBrowserStateSnapshot>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/navigate`,
        { action, ...(targetUrl !== undefined ? { url: targetUrl } : {}) },
      );
      // The live stream may already include downloads staged after this navigation snapshot.
      // Navigation advances controlEpoch; never roll back an equal or newer streamed state.
      setState(current => current?.browserId === next.browserId && current.controlEpoch < next.controlEpoch
        ? next
        : current);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '页面导航失败。');
      return false;
    } finally {
      setBusyAction(false);
    }
  }, [api, sessionId]);

  const downloadStagedLocal = useCallback((stagingId: string) => {
    if (!sessionId) return;
    const href = url(`/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/downloads/${encodeURIComponent(stagingId)}`);
    const a = document.createElement('a');
    a.href = href;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => { void refresh(); }, 400);
  }, [refresh, sessionId, url]);

  const saveStagedToWorkspace = useCallback(async (stagingId: string) => {
    if (!sessionId) return;
    setBusyAction(true);
    setError('');
    try {
      const saved = await api<{ path: string; filename: string }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/downloads/${encodeURIComponent(stagingId)}/save`,
        {},
      );
      onSavedRef.current?.(saved);
      pushNotice({ kind: 'download_staged', message: `已存入工作区：${saved.path}（可在对话中引用分析）` });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '存入工作区失败。');
    } finally {
      setBusyAction(false);
    }
  }, [api, pushNotice, refresh, sessionId]);

  const discardStaged = useCallback(async (stagingId: string) => {
    if (!sessionId) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/downloads/${encodeURIComponent(stagingId)}`, undefined, 'DELETE');
      await refresh();
    } catch { /* ignore */ }
  }, [api, refresh, sessionId]);

  const transferControl = useCallback(() => {
    transferNext.current = true;
    setConnectSeq(n => n + 1);
  }, []);

  // Main Live View WebSocket subscription lifecycle
  useEffect(() => {
    if (!enabled || !sessionId || !subscribed) {
      window.clearTimeout(reconnectTimer.current);
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        old.close(LIVEVIEW_WS_CLOSE_CLOSED, 'VIEW_CLOSED');
      }
      clearCanvas();
      return;
    }

    let cancelled = false;
    reconnectAttempt.current = 0;

    async function connect(isReconnect: boolean) {
      if (cancelled || !sessionId) return;
      setPhase(isReconnect ? 'reconnecting' : 'connecting');
      setError('');
      try {
        const current = await refresh();
        if (cancelled) return;
        if (!current && autoStart) {
          const created = await startInternal(false, false);
          if (cancelled || !created) {
            if (!cancelled) setPhase('error');
            return;
          }
        } else if (!current) {
          setPhase('idle');
          return;
        }
        const ticket = await api<ManagedBrowserLiveViewTicket>(
          `/api/sessions/${encodeURIComponent(sessionId)}/managed-browser/liveview-ticket`,
          { transfer: transferNext.current },
        );
        transferNext.current = false;
        if (cancelled) return;

        const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const fullWsUrl = `${wsProto}//${location.host}${ticket.wsPath}`;
        const ws = new WebSocket(fullWsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          if (cancelled || wsRef.current !== ws) {
            ws.close(LIVEVIEW_WS_CLOSE_CLOSED, 'STALE');
            return;
          }
          reconnectAttempt.current = 0;
          setPhase('connected');
        };

        ws.onmessage = event => {
          if (cancelled || wsRef.current !== ws) return;
          if (event.data instanceof ArrayBuffer) {
            const buf = event.data;
            if (buf.byteLength < LIVEVIEW_FRAME_HEADER_BYTES) return;
            const view = new DataView(buf);
            const frameSeq = view.getUint32(0, false);
            const width = view.getUint16(12, false);
            const height = view.getUint16(14, false);
            const jpegBlob = new Blob([buf.slice(LIVEVIEW_FRAME_HEADER_BYTES)], { type: 'image/jpeg' });
            void createImageBitmap(jpegBlob).then(bitmap => {
              const canvas = canvasRef.current;
              if (canvas && !cancelled && wsRef.current === ws) {
                if (canvas.width !== width || canvas.height !== height) {
                  canvas.width = width;
                  canvas.height = height;
                }
                const ctx = canvas.getContext('2d');
                ctx?.drawImage(bitmap, 0, 0, width, height);
              }
              bitmap.close();
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'frameAck', frameSeq }));
              }
            }).catch(() => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'frameAck', frameSeq }));
              }
            });
            return;
          }
          if (typeof event.data === 'string') {
            try {
              const msg = JSON.parse(event.data) as ManagedBrowserServerMessage;
              if (msg.type === 'state') {
                setState(msg.state);
              } else if (msg.type === 'network_reset') {
                setNotices(prev => prev.filter(item => !isNetworkNotice(item)));
              } else if (msg.type === 'notice') {
                if (msg.kind === 'control_conflict') {
                  setPhase('conflict');
                }
                pushNotice({ kind: msg.kind, message: msg.message, download: msg.download, origin: msg.origin });
              } else if (msg.type === 'error') {
                setError(msg.message);
              }
            } catch { /* ignore malformed */ }
          }
        };

        ws.onclose = event => {
          if (cancelled || wsRef.current !== ws) return;
          wsRef.current = null;
          if (event.code === LIVEVIEW_WS_CLOSE_REPLACED) {
            clearCanvas();
            setPhase(event.reason === 'CONTROL_LOCKED_IN_OTHER_VIEW' ? 'conflict' : 'replaced');
            return;
          }
          if (event.code === LIVEVIEW_WS_CLOSE_AUTH_EXPIRED) {
            clearCanvas();
            setPhase('auth_expired');
            return;
          }
          if (event.code === LIVEVIEW_WS_CLOSE_CLOSED) {
            setPhase('idle');
            return;
          }
          // Unexpected disconnect: exponential backoff 1s -> 2s -> 4s -> 8s without clearing page
          const delay = Math.min(8000, 1000 * Math.pow(2, reconnectAttempt.current));
          reconnectAttempt.current = Math.min(3, reconnectAttempt.current + 1);
          setPhase('reconnecting');
          reconnectTimer.current = window.setTimeout(() => {
            void connect(true);
          }, delay);
        };
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiFailure && err.status === 401) {
          setPhase('auth_expired');
          return;
        }
        const delay = Math.min(8000, 1000 * Math.pow(2, reconnectAttempt.current));
        reconnectAttempt.current = Math.min(3, reconnectAttempt.current + 1);
        setPhase('reconnecting');
        reconnectTimer.current = window.setTimeout(() => {
          void connect(true);
        }, delay);
      }
    }

    void connect(false);
    return () => {
      cancelled = true;
      window.clearTimeout(reconnectTimer.current);
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        old.close(LIVEVIEW_WS_CLOSE_CLOSED, 'UNMOUNT');
      }
    };
  }, [api, autoStart, canvasRef, clearCanvas, connectSeq, enabled, pushNotice, refresh, sessionId, startInternal, subscribed]);

  const effectiveState = enabled && sessionId ? state : null;
  const effectivePhase: ManagedBrowserConnectionPhase = enabled && sessionId && subscribed ? phase : 'idle';

  return {
    status,
    state: effectiveState,
    phase: effectivePhase,
    error,
    replacePrompt,
    notices,
    busyAction,
    clearError: () => setError(''),
    dismissNotice,
    refresh,
    start,
    destroy,
    takeover,
    handback,
    setPrivacy,
    navigate,
    downloadStagedLocal,
    saveStagedToWorkspace,
    discardStaged,
    transferControl,
    sendWs,
  };
}
