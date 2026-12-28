import { useEffect, useRef } from 'react';
import { Globe, Hand, LockKeyhole, ShieldCheck, Sparkles, Unlock } from 'lucide-react';
import { ManagedBrowserToolbar } from './ManagedBrowserToolbar';
import type { ManagedBrowserStateSnapshot } from '../contracts/managed-browser';
import { useManagedBrowser } from './useManagedBrowser';
import './managed-browser.css';

export interface ManagedBrowserPanelProps {
  sessionId?: string;
  enabled: boolean;
  subscribed: boolean;
  mode: 'inline' | 'popout';
  transferOnConnect?: boolean;
  onPopout?: () => void;
  onDock?: () => void;
  onClose?: () => void;
  onSavedToWorkspace?: (file: { path: string; filename: string }) => void;
  onStateSync?: (state: ManagedBrowserStateSnapshot | null) => void;
}

export function ManagedBrowserPanel({
  sessionId,
  enabled,
  subscribed,
  mode,
  transferOnConnect = false,
  onPopout,
  onDock,
  onClose,
  onSavedToWorkspace,
  onStateSync,
}: ManagedBrowserPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeProxyRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const mb = useManagedBrowser({
    sessionId,
    enabled,
    subscribed,
    autoStart: mode === 'inline',
    transferOnConnect,
    canvasRef,
    imeProxyRef,
    onSavedToWorkspace,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const address = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onStateSync?.(mb.state);
  }, [mb.state, onStateSync]);

  const { sendWs } = mb;

  // 150ms debounced ResizeObserver for 1:1 viewport fidelity
  useEffect(() => {
    const el = stageRef.current;
    if (!el || mb.phase !== 'connected') return;
    let timer: number | undefined;
    const sendResize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 360 && rect.height >= 320) {
        sendWs({ type: 'resize', width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(sendResize, 150);
    });
    observer.observe(el);
    sendResize();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [mb.phase, sendWs]);

  const isHuman = mb.state?.controlOwner === 'human';
  const isPrivacy = mb.state?.privacyPaused === true;
  const ready = mb.state?.status === 'ready' && mb.phase === 'connected';
  const interactive = isHuman && ready;
  const blank = ready && mb.state?.url === 'about:blank';

  const mapCoords = (event: React.MouseEvent<HTMLCanvasElement> | React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.round((event.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.round((event.clientY - rect.top) * scaleY)),
    };
  };

  const mouseButtonName = (btn: number): 'left' | 'middle' | 'right' | 'none' =>
    btn === 0 ? 'left' : btn === 1 ? 'middle' : btn === 2 ? 'right' : 'none';

  const notices = mb.notices.filter(n => n.kind !== 'download_staged' && !(isPrivacy && n.kind === 'privacy_hint')).slice(-2);

  return (
    <section className="managed-browser-panel" aria-label="工作台托管浏览器" data-mb-mode={mode}>
      <ManagedBrowserToolbar mb={mb} interactive={interactive} address={address} mode={mode}
        onPopout={onPopout} onDock={onDock} onClose={onClose} />
      <div className="mb-notices">
        {mb.replacePrompt && (
          <div className="mb-banner is-warning" role="alert">
            <span>{mb.replacePrompt}</span>
            <div className="mb-banner-actions">
              <button type="button" onClick={() => void mb.start(true)}>关闭旧会话浏览器并在此打开</button>
            </div>
          </div>
        )}

        {mb.error && (
          <div className="mb-banner is-warning" role="alert">
            <span>{mb.error}</span>
            <button type="button" onClick={mb.clearError}>关闭</button>
          </div>
        )}

        {notices.map(notice => (
          <div key={notice.id} className={`mb-banner ${notice.kind === 'privacy_hint' || notice.kind === 'policy_denied' || notice.kind === 'network_error' || notice.kind === 'download_blocked' ? 'is-warning' : ''}`} role="status">
            <span>{notice.kind === 'privacy_hint' ? '检测到登录表单，建议先开启隐私保护再输入密码。' : notice.message}</span>
            <div className="mb-banner-actions">
              {notice.kind === 'privacy_hint' && !isPrivacy && (
                <button type="button" onClick={() => void mb.setPrivacy(true)}>开启隐私保护</button>
              )}
              <button type="button" onClick={() => mb.dismissNotice(notice.id)}>知道了</button>
            </div>
          </div>
        ))}
      </div>
      <div className="mb-viewport-stage" ref={stageRef}>
        {blank && (
          <div className="mb-start">
            <div className="mb-orbit" aria-hidden="true"><Globe strokeWidth={1.35} /><Sparkles /></div>
            <strong>{isHuman ? '打开网页' : '浏览器已就绪'}</strong>
            <span>{isHuman ? '在地址栏输入网址，按回车打开。' : '在对话中告诉助手要访问的网站，或接管后自己浏览。'}</span>
            {isHuman && <button type="button" onClick={() => address.current?.focus()}>输入网址</button>}
          </div>
        )}
        {mb.phase === 'connecting' && <div className="mb-overlay" role="status">正在连接浏览器…</div>}
        <canvas
          ref={canvasRef}
          className={`mb-canvas${interactive ? ' is-human' : ''}`}
          aria-label="托管浏览器实时画面"
          aria-description={interactive ? '按回车操作网页，按 Shift 加 Escape 返回地址栏' : undefined}
          tabIndex={interactive && !blank ? 0 : -1}
          onKeyDown={event => {
            if (interactive && event.key === 'Enter') {
              event.preventDefault();
              imeProxyRef.current?.focus({ preventScroll: true });
            }
          }}
          onMouseDown={event => {
            if (!interactive) return;
            // Prevent the canvas default mousedown from blurring the keyboard proxy.
            event.preventDefault();
            imeProxyRef.current?.focus({ preventScroll: true });
            const { x, y } = mapCoords(event);
            sendWs({ type: 'mouse', action: 'down', x, y, button: mouseButtonName(event.button), buttons: event.buttons, clickCount: event.detail || 1 });
          }}
          onMouseUp={event => {
            if (!interactive) return;
            const { x, y } = mapCoords(event);
            sendWs({ type: 'mouse', action: 'up', x, y, button: mouseButtonName(event.button), buttons: event.buttons, clickCount: event.detail || 1 });
          }}
          onMouseMove={event => {
            if (!interactive) return;
            const { x, y } = mapCoords(event);
            sendWs({ type: 'mouse', action: 'move', x, y, button: 'none', buttons: event.buttons });
          }}
          onWheel={event => {
            if (!interactive) return;
            event.preventDefault();
            const { x, y } = mapCoords(event);
            sendWs({ type: 'wheel', x, y, deltaX: event.deltaX, deltaY: event.deltaY });
          }}
        />

        <textarea
          ref={imeProxyRef}
          className="mb-ime-proxy"
          aria-label="托管浏览器中文输入代理"
          aria-description="按 Shift 加 Escape 返回地址栏"
          aria-keyshortcuts="Shift+Escape"
          tabIndex={-1}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={event => {
            composingRef.current = false;
            const text = event.currentTarget.value;
            event.currentTarget.value = '';
            if (interactive && text) sendWs({ type: 'insertText', text });
          }}
          onInput={event => {
            if (composingRef.current) return;
            const text = event.currentTarget.value;
            event.currentTarget.value = '';
            if (interactive && text) sendWs({ type: 'insertText', text });
          }}
          onPaste={event => {
            event.preventDefault();
            const text = event.clipboardData.getData('text/plain');
            if (interactive && text) sendWs({ type: 'insertText', text });
          }}
          onKeyDown={event => {
            if (!interactive || composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.shiftKey && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              address.current?.focus({ preventScroll: true });
              return;
            }
            const special = ['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
            const modifiers = (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
            if (special.includes(event.key) || (modifiers & 6) !== 0) {
              if (event.key !== 'v' && event.key !== 'V') event.preventDefault();
              sendWs({ type: 'key', action: 'down', key: event.key, code: event.code, windowsVirtualKeyCode: event.keyCode, modifiers });
            }
          }}
          onKeyUp={event => {
            if (!interactive || composingRef.current || event.nativeEvent.isComposing) return;
            const special = ['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
            if (special.includes(event.key)) {
              sendWs({ type: 'key', action: 'up', key: event.key, code: event.code, windowsVirtualKeyCode: event.keyCode });
            }
          }}
        />

        {mb.phase === 'reconnecting' && (
          <div className="mb-overlay" role="status">
            <strong>连接已断开，正在重连…</strong>
            <span>页面状态与当前控制/隐私锁已保留</span>
          </div>
        )}
        {mb.phase === 'conflict' && (
          <div className="mb-overlay" role="status">
            <strong>当前正在另一窗口人工接管或隐私登录中</strong>
            <button type="button" onClick={mb.transferControl}>转移到当前窗口接管</button>
          </div>
        )}
        {mb.phase === 'replaced' && (
          <div className="mb-overlay" role="status">
            <strong>已在其他窗口打开预览</strong>
            <button type="button" onClick={mb.transferControl}>切回当前窗口</button>
          </div>
        )}
        {mb.phase === 'auth_expired' && (
          <div className="mb-overlay" role="alert">
            <strong>登录身份已过期或已切换</strong>
            <span>原预览已清屏停止，请重新登录后打开。</span>
          </div>
        )}
        {mb.state?.status === 'crashed' && (
          <div className="mb-overlay" role="alert">
            <strong>托管浏览器已意外退出</strong>
            <span>{mb.state.error || '容器已清理，点击下方重新启动。'}</span>
            <button type="button" onClick={() => void mb.start(false)}>重新启动</button>
          </div>
        )}
        {!mb.state && (mb.phase === 'idle' || mb.phase === 'error') && !mb.replacePrompt && (
          <div className="mb-overlay" role="status">
            <strong>当前会话尚未启动托管浏览器</strong>
            <button type="button" disabled={mb.busyAction} onClick={() => void mb.start(false)}>启动托管浏览器</button>
          </div>
        )}
      </div>
      <footer className="mb-controls" data-owner={isPrivacy ? 'privacy' : isHuman ? 'human' : 'agent'}>
        <div className="mb-identity-badge" role="status" data-testid="mb-status-badge">
          {isPrivacy ? <LockKeyhole /> : isHuman ? <Hand /> : <Sparkles />}
          <strong>{isPrivacy ? '隐私保护中' : isHuman ? '人工接管中' : ready ? '助手控制' : '托管浏览器'}</strong>
          <span className="mb-detail">
            {isPrivacy ? '助手无法查看页面' : isHuman ? 'Shift + Esc 返回地址栏' : ready ? '接管后可操作网页' : ''}
          </span>
        </div>
        {ready && (isHuman ? (
          <div className="mb-control-actions">
            <button type="button" className="mb-secondary" disabled={mb.busyAction} onClick={() => void mb.setPrivacy(!isPrivacy)}>
              {isPrivacy ? <Unlock /> : <ShieldCheck />}{isPrivacy ? '退出隐私' : '隐私保护'}
            </button>
            <button type="button" className="is-primary" disabled={mb.busyAction} onClick={() => void mb.handback(isPrivacy)}>
              {isPrivacy ? '退出隐私并交还助手' : '交还助手'}
            </button>
          </div>
        ) : (
          <button type="button" className="is-primary" disabled={mb.busyAction} onClick={() => void mb.takeover()}>
            <Hand />人工接管
          </button>
        ))}
      </footer>
    </section>
  );
}
