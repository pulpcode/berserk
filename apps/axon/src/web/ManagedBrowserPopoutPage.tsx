import { useEffect, useState } from 'react';
import { ManagedBrowserPanel } from './ManagedBrowserPanel';
import { randomUUID } from './random-uuid';
import type { ManagedBrowserPopoutHost, ManagedBrowserPopoutPeer } from './managed-browser-popout';

export default function ManagedBrowserPopoutPage({ identityKey }: { identityKey: string; seatId?: string }) {
  const params = new URLSearchParams(location.search);
  const channel = params.get('channel') ?? '';
  const sessionId = params.get('sessionId') ?? '';
  const [connected, setConnected] = useState(false);
  const [revokedReason, setRevokedReason] = useState('');
  const [hostRef, setHostRef] = useState<ManagedBrowserPopoutHost | undefined>();

  useEffect(() => {
    const peer: ManagedBrowserPopoutPeer = {
      id: randomUUID(),
      revoke(reason: string) {
        setConnected(false);
        setRevokedReason(reason);
      },
    };
    const tryConnect = () => {
      try {
        const opener = window.opener as Window | null;
        const host = opener && !opener.closed ? opener.axonManagedBrowserHost : undefined;
        if (host && host.connect(window, channel, identityKey, sessionId, peer)) {
          setHostRef(host);
          setConnected(true);
          setRevokedReason('');
          return;
        }
      } catch {
        /* Opener no longer same-origin or closed */
      }
      setConnected(false);
      setRevokedReason('主工作台连接已中断、身份已变化或会话已切换，已停止托管浏览器预览。');
    };
    tryConnect();
    const timer = window.setInterval(() => {
      try {
        const opener = window.opener as Window | null;
        if (!opener || opener.closed) {
          setConnected(false);
          setRevokedReason('主工作台已关闭，独立窗口预览已停止。');
        }
      } catch {
        setConnected(false);
        setRevokedReason('主工作台连接已失效，独立窗口预览已停止。');
      }
    }, 600);
    return () => window.clearInterval(timer);
  }, [channel, identityKey, sessionId]);

  if (!connected) {
    return (
      <main className="mb-popout-shell">
        <div className="mb-overlay" role="alert">
          <strong>{revokedReason || '正在核验主工作台身份并连接托管浏览器…'}</strong>
        </div>
      </main>
    );
  }

  return (
    <main className="mb-popout-shell">
      <ManagedBrowserPanel
        sessionId={sessionId}
        enabled
        subscribed={connected}
        mode="popout"
        transferOnConnect
        onDock={() => hostRef?.dock()}
      />
    </main>
  );
}
