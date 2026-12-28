import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  ArrowRight, ChevronLeft, ChevronRight, Download, Ellipsis, ExternalLink, FileText,
  FolderPlus, Globe, LockKeyhole, RefreshCw, SquareArrowDownLeft, Trash2, X,
} from 'lucide-react';
import { ConfirmDialog, type ConfirmRequest } from './annotations/ConfirmDialog';
import type { ManagedBrowserPanelProps } from './ManagedBrowserPanel';
import type { useManagedBrowser } from './useManagedBrowser';

type ToolbarProps = Pick<ManagedBrowserPanelProps, 'mode' | 'onPopout' | 'onDock' | 'onClose'> & {
  mb: ReturnType<typeof useManagedBrowser>;
  interactive: boolean;
  address: RefObject<HTMLInputElement | null>;
};

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MiB`;
}

function navigationTarget(input: string) {
  // Only unescape dots in the hostname, never in a path or query.
  const match = /^(https?:\/\/)?((?:[\p{L}\p{N}-]+\\?\.)+[\p{L}\p{N}-]+)(?=(?::\d+)?(?:[/?#]|$))/iu.exec(input);
  if (!match) return input;
  const [, scheme, host] = match;
  return (scheme ?? 'https://') + host.replaceAll('\\.', '.') + input.slice(match[0].length);
}

function siteLabel(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host : parsed.origin === 'null' ? url : parsed.origin;
  } catch { return url; }
}

export function ManagedBrowserToolbar({ mb, interactive, address, mode, onPopout, onDock, onClose }: ToolbarProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [panel, setPanel] = useState<'downloads' | 'more' | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest>();
  const downloads = mb.state?.stagedDownloads ?? [];
  const network = mb.status.network;
  const url = mb.state?.url === 'about:blank' ? '' : mb.state?.url ?? '';
  const [failedTarget, setFailedTarget] = useState('');
  const retry = interactive && mb.error ? failedTarget : '';
  const editing = draft !== null;
  const showGo = interactive && (editing ? !!draft.trim() && (draft.trim() !== url || !!retry) : !!retry);
  const actions = useRef<HTMLDivElement>(null);
  const flyout = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const latest = downloads.at(-1);
  const saved = mb.notices.filter(item => item.kind === 'download_staged' && !item.download).at(-1);

  useLayoutEffect(() => {
    if (editing) address.current?.select();
  }, [editing, address]);

  useEffect(() => {
    if (!panel) return;
    flyout.current?.focus();
    const dismiss = (e: Event) => {
      if (!actions.current?.contains(e.target as Node)) setPanel(null);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [panel]);

  function closePanel() {
    setPanel(null);
    trigger.current?.focus();
  }

  function endSession() {
    closePanel();
    setConfirm({
      title: '结束浏览器会话？',
      message: '当前网页、登录状态和未保存的下载将被清除。如需保留，取消后可以收起浏览器或关闭独立窗口。',
      confirmLabel: '结束会话',
      danger: true,
      onConfirm: () => void mb.destroy(),
    });
  }

  return (
    <header className="mb-header">
      <div className="mb-nav-row">
        <button type="button" aria-label="后退" title="后退" disabled={!interactive || !mb.state?.canGoBack || mb.busyAction} onClick={() => void mb.navigate('back')}><ChevronLeft /></button>
        <button type="button" aria-label="前进" title="前进" disabled={!interactive || !mb.state?.canGoForward || mb.busyAction} onClick={() => void mb.navigate('forward')}><ChevronRight /></button>
      </div>
      <form className="mb-url-form" onSubmit={event => {
        event.preventDefault();
        const target = (draft ?? (retry || url)).trim();
        if (!interactive || mb.busyAction || !target) return;
        address.current?.blur();
        setDraft(null);
        setFailedTarget('');
        void mb.navigate('goto', navigationTarget(target)).then(ok => { if (!ok) setFailedTarget(target); });
      }}>
        <Globe aria-hidden="true" size={15} />
        <input ref={address} className="mb-url-input" aria-label="托管浏览器地址栏" type="text"
          autoComplete="off" spellCheck={false} readOnly={!interactive}
          title={interactive ? retry || url : '接管后可以输入网址'}
          value={draft ?? (retry || siteLabel(url))} placeholder={interactive ? '输入网址' : '接管后输入网址'}
          onFocus={() => setDraft(retry || url)}
          onBlur={() => setDraft(null)}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.blur(); }}
        />
        {showGo ? (
          <button key="go" type="submit" aria-label="前往" title="前往" disabled={mb.busyAction}
            onMouseDown={event => event.preventDefault()}><ArrowRight /></button>
        ) : (
          <button key="reload" type="button" aria-label="刷新" title="刷新" disabled={!interactive || mb.busyAction} onClick={() => void mb.navigate('reload')}><RefreshCw /></button>
        )}
      </form>
      <div className="mb-actions" ref={actions} onKeyDown={event => {
        if (panel && event.key === 'Escape') { event.stopPropagation(); closePanel(); }
      }}>
        <button type="button" className="mb-download-trigger" aria-label="下载列表" title="下载列表"
          aria-expanded={panel === 'downloads'} aria-controls={panel === 'downloads' ? panelId : undefined}
          onClick={event => { trigger.current = event.currentTarget; setPanel(panel === 'downloads' ? null : 'downloads'); }}>
          <Download />
          {downloads.length > 0 && <span aria-live="polite">{downloads.length}</span>}
        </button>
        {mode === 'inline' && onPopout && (
          <button type="button" title="在独立窗口打开" aria-label="独立窗口打开托管浏览器" onClick={onPopout}><ExternalLink /></button>
        )}
        {mode === 'popout' && onDock && (
          <button type="button" title="收回主窗" aria-label="收回托管浏览器" onClick={onDock}><SquareArrowDownLeft /></button>
        )}
        <button type="button" aria-label="浏览器更多操作" title="更多操作" aria-expanded={panel === 'more'}
          aria-controls={panel === 'more' ? panelId : undefined}
          onClick={event => { trigger.current = event.currentTarget; setPanel(panel === 'more' ? null : 'more'); }}>
          <Ellipsis />
        </button>
        {mode === 'inline' && onClose && (
          <button type="button" title="收起并保留网页" aria-label="收起托管浏览器" onClick={onClose}><X /></button>
        )}
        {panel && (
          <div className="mb-flyout" id={panelId} ref={flyout} tabIndex={-1} role="region" aria-label={panel === 'downloads' ? '暂存下载' : '浏览器选项'}>
            <div className="mb-flyout-heading">
              <strong>{panel === 'downloads' ? '暂存下载' : '浏览器选项'}</strong>
              <button type="button" aria-label="关闭浮层" onClick={closePanel}><X size={16} /></button>
            </div>
            {panel === 'downloads' ? (
              <>
                {mb.error && <p role="alert" className="mb-danger">{mb.error}</p>}
                {saved && <p role="status">{saved.message}</p>}
                {!downloads.length && !saved && <p>暂无待处理的下载</p>}
                {downloads.map(dl => (
                  <article className="mb-download" key={dl.stagingId} data-testid="mb-download-banner">
                    <strong><FileText size={16} />{dl.filename}</strong>
                    <p>{formatBytes(dl.size)} · {dl.origin}</p>
                    {dl.inIframe && dl.isPdf && <p>当前托管浏览器不支持页内预览 PDF，原嵌入区空白属正常现象。</p>}
                    <p>{dl.privacyTainted || mb.state?.privacyPaused ? '隐私期间下载，禁止存入工作区' : '仅你可见，存入工作区后助手可读取。'}</p>
                    <div className="mb-banner-actions">
                      <button type="button" onClick={() => mb.downloadStagedLocal(dl.stagingId)}><Download />下载到本机</button>
                      {!dl.privacyTainted && !mb.state?.privacyPaused && (
                        <button type="button" disabled={mb.busyAction} onClick={() => void mb.saveStagedToWorkspace(dl.stagingId)}><FolderPlus />存入工作区供分析</button>
                      )}
                      <button type="button" className="mb-danger" onClick={() => void mb.discardStaged(dl.stagingId)}>丢弃</button>
                    </div>
                  </article>
                ))}
              </>
            ) : (
              <>
                {network && <section className="mb-network" aria-label="网络访问">
                  <strong><Globe size={15} />网络访问</strong>
                  <dl>
                    <dt>人工访问公网</dt>
                    <dd>{{ allow_public: '普通域名可访问', allowlist_only: '仅指定域名', disabled: '已禁用' }[network.publicAccess]}</dd>
                    <dt>人工访问内网</dt><dd>{network.privateAccess === 'restricted' ? '仅指定目标' : '已禁用'}</dd>
                    <dt>助手联网</dt><dd>{network.assistantAccess === 'approval' ? '按会话模式审批' : '已禁用'}</dd>
                  </dl>
                  <p>你访问过的网站不会自动授权给助手。</p>
                </section>}
                <p><LockKeyhole size={14} /> 网页在云端隔离环境中打开。开启隐私保护后，助手不能读取页面、快照或截图，下载也不能存入工作区。</p>
                <p>在网页内按 <kbd>Shift + Esc</kbd> 返回地址栏。</p>
                {mb.state && <button type="button" className="mb-danger" disabled={mb.busyAction} onClick={endSession}>
                  <Trash2 size={15} />结束浏览器会话…
                </button>}
              </>
            )}
          </div>
        )}
      </div>
      {latest && (
        <div key={latest.stagingId} className="mb-download-hint" role="status" aria-hidden={panel === 'downloads'}>
          <Download size={15} />
          {latest.isPdf && latest.inIframe ? '此处无法预览 PDF，已暂存到下载列表' : '文件已暂存，可在下载列表中查看'}
        </div>
      )}
      <ConfirmDialog request={confirm} onCancel={() => setConfirm(undefined)} />
    </header>
  );
}
