import { currentFileUrl, fileKind, fileSize, PreviewBody, useFilePreview } from './FilePreview';
import { ConversationFiles, FileMenu, outputRef, useChatFiles } from './ChatFiles';
export { fileSize, currentFileUrl } from './FilePreview';
import { useQuoteFile } from './QuoteReferences';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Download, Folder, Maximize2, Paperclip, RefreshCw, Search, Upload, X } from 'lucide-react';
import type { FileEntry, FileList, FileOutput, FileRef, FileStatus, Upload as UploadRecord } from '../contracts/files';
import { useApi, checkResponse } from './api';
import { Panel } from './Resources';
import { randomUUID } from './random-uuid';

const uploadEndpoint = (workspaceId: string, uploadId?: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/uploads${uploadId ? `/${encodeURIComponent(uploadId)}` : ''}`;

export function HistoricalFile({ file, workspaceId }: { file: FileRef; workspaceId: string }) {
  const { url, request: fetchScoped } = useApi();
  const [status, setStatus] = useState<FileStatus>();
  const [loading, setLoading] = useState(false); const [error, setError] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  async function inspect() {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(''); setStatus(undefined);
    try {
      const response = await checkResponse(await fetchScoped(url(`/api/workspaces/${encodeURIComponent(workspaceId)}/files/status?${new URLSearchParams({ path: file.path, hash: file.hash })}`), { cache: 'no-store', signal: controller.signal }));
      const result = await response.json() as FileStatus;
      if (!controller.signal.aborted) setStatus(result);
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '文件状态读取失败，请重试。'); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  return <li className="historical-file"><button onClick={() => void inspect()} disabled={loading} aria-label={`查看引用文件 ${file.name}`}><Paperclip size={14} aria-hidden="true" />{file.name}</button><small>引用路径：{file.path}</small>{loading && <small role="status">正在核对文件…</small>}{error && <small className="resource-error" role="alert">{error}</small>}{status && <><small role="status">{status.state === 'missing' ? '此路径的文件已不可用，请重新选择文件。' : status.state === 'changed' ? '文件已修改，下面链接为当前文件。' : '核对时文件与发送时一致。'}</small>{status.state !== 'missing' && <a href={url(currentFileUrl(workspaceId, file.path))} download={file.name}>下载当前文件</a>}</>}</li>;
}

export function FileOutputCard({ file }: { file: FileOutput }) {
  const { url } = useApi();
  const kind = fileKind(file.name);
  return <div className="file-output" aria-label={`可下载文件：${file.name}`}><span className="file-output-icon" aria-hidden="true"><kind.Icon size={20} /></span><div className="file-output-text"><strong>{file.name}</strong><small>{kind.label} · {fileSize(file.size)}</small></div><FileMenu file={outputRef(file)}/><a className="file-output-download" href={url(`/api/workspaces/${encodeURIComponent(file.workspaceId)}/downloads/${encodeURIComponent(file.downloadId)}`)} download={file.name} aria-label={`下载 ${file.name}`} title={`下载 ${file.name}`}><Download size={17} aria-hidden="true" /></a></div>;
}

/** Adjacent same-request deliveries; the collapse choice is local and survives later streamed files. */
export function FileOutputGroup({ files }: { files: FileOutput[] }) {
  const [expanded, setExpanded] = useState(false);
  const gridId = useId();
  const collapsible = files.length > 4;
  const visible = collapsible && !expanded ? files.slice(0, 4) : files;
  return <div className={`file-output-group${files.length === 1 ? ' single' : ''}`}><div className="file-output-grid" id={gridId}>{visible.map(file => <FileOutputCard key={file.downloadId} file={file} />)}</div>{collapsible && <button type="button" className="file-output-toggle" aria-expanded={expanded} aria-controls={gridId} onClick={() => setExpanded(value => !value)}>{expanded ? '收起文件列表' : `展开其余 ${files.length - 4} 个文件`}<ChevronDown size={14} aria-hidden="true" /></button>}</div>;
}

type WorkspaceUploadItem = {
  workspaceId: string;
  id: string;
  name: string;
  originalName?: string;
  size: number;
  path?: string;
  uploadId?: string;
  status: 'uploading' | 'completed' | 'failed';
  progress: number;
  error?: string;
};

const uploadErrorMessage = (error: unknown) => error instanceof Error ? error.message : '上传失败，请核对状态后重试。';
function parentDirectory(filePath: string) {
  const index = filePath.lastIndexOf('/');
  return index < 0 ? '' : filePath.slice(0, index);
}

export function useWorkspaceUploads(workspaceId: string | undefined, canUpload: boolean, maxFileBytes: number) {
  const { api, url, headers, request } = useApi();
  const [uploads, setUploads] = useState<WorkspaceUploadItem[]>([]);
  const localFiles = useRef(new Map<string, File>());
  const transfers = useRef(new Map<string, { cancelled: boolean; xhr?: XMLHttpRequest }>());

  useEffect(() => {
    const activeTransfers = transfers.current;
    return () => {
      for (const transfer of activeTransfers.values()) {
        transfer.cancelled = true;
        transfer.xhr?.abort();
      }
    };
  }, []);

  const patchUpload = useCallback((itemId: string, change: Partial<WorkspaceUploadItem>) => {
    setUploads(current => current.map(item => item.id === itemId ? { ...item, ...change } : item));
  }, []);

  const transferUpload = useCallback(async (item: WorkspaceUploadItem) => {
    const { workspaceId } = item;
    if (transfers.current.has(item.id)) return;
    const control: { cancelled: boolean; xhr?: XMLHttpRequest } = { cancelled: false };
    transfers.current.set(item.id, control);
    let uploadId = item.uploadId;
    patchUpload(item.id, { status: 'uploading', error: undefined, progress: 0 });
    try {
      let record: UploadRecord | undefined;
      if (uploadId) record = await api<UploadRecord>(uploadEndpoint(workspaceId, uploadId));
      if (record?.status === 'uploading') throw new Error('服务端仍在处理该上传，请稍后核对状态，不会重复传输。');
      if (record?.status !== 'completed') {
        const file = localFiles.current.get(item.id);
        if (!file) throw new Error('请先核对工作区文件，再重新选择本地文件。');
        if (control.cancelled) return;
        if (!record || record.status === 'failed' || record.status === 'cancelled') {
          record = await api<UploadRecord>(uploadEndpoint(workspaceId), { name: file.name, size: file.size });
          uploadId = record.uploadId;
          patchUpload(item.id, { uploadId });
        }
        if (control.cancelled) {
          await checkResponse(await request(url(uploadEndpoint(workspaceId, uploadId)), { method: 'DELETE' }));
          return;
        }
        record = await new Promise<UploadRecord>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          control.xhr = xhr;
          xhr.open('PUT', `${url(uploadEndpoint(workspaceId, uploadId))}/content`);
          xhr.setRequestHeader('Content-Type', 'application/octet-stream');
          for (const [headerName, value] of Object.entries(headers)) xhr.setRequestHeader(headerName, value);
          xhr.upload.onprogress = event => { if (event.lengthComputable) patchUpload(item.id, { progress: Math.round(event.loaded / event.total * 100) }); };
          xhr.onload = () => {
            try {
              const body = JSON.parse(xhr.responseText);
              if (xhr.status >= 200 && xhr.status < 300) resolve(body as UploadRecord);
              else reject(new Error(body?.error?.message || '上传未完成，请核对状态后重试。'));
            } catch { reject(new Error('上传结果不明确，请核对状态后重试。')); }
          };
          xhr.onerror = () => reject(new Error('上传连接中断，请核对状态后重试。'));
          xhr.onabort = () => reject(new Error('上传已停止。'));
          xhr.send(file);
        });
      }
      if (record.status !== 'completed' || !record.path) throw new Error('文件尚未保存完成，请核对上传状态。');
      patchUpload(item.id, { status: 'completed', name: record.name || item.name, originalName: record.originalName, path: record.path, uploadId: record.uploadId, progress: 100, error: undefined });
      localFiles.current.delete(item.id);
    } catch (reason) {
      if (!control.cancelled) patchUpload(item.id, { status: 'failed', error: uploadErrorMessage(reason) });
    } finally {
      transfers.current.delete(item.id);
    }
  }, [api, headers, patchUpload, request, url]);

  const startWorkspaceUploads = useCallback((files: File[]) => {
    if (!workspaceId || !canUpload || !files.length) return;

    const items: WorkspaceUploadItem[] = files.map(file => ({
      id: randomUUID(), workspaceId,
      name: file.name,
      size: file.size,
      status: maxFileBytes > 0 && file.size > maxFileBytes ? 'failed' : 'uploading',
      progress: 0,
      ...(maxFileBytes > 0 && file.size > maxFileBytes ? { error: `文件超过 ${(maxFileBytes / 1024 / 1024).toFixed(0)} MiB 上限，请移除并选择较小文件。` } : {}),
    }));
    setUploads(current => [...items, ...current]);
    items.forEach((item, index) => {
      if (item.status !== 'failed') {
        localFiles.current.set(item.id, files[index]!);
        void transferUpload(item);
      }
    });
  }, [workspaceId, canUpload, maxFileBytes, transferUpload]);

  const dismissUpload = useCallback(async (item: WorkspaceUploadItem) => {
    const control = transfers.current.get(item.id);
    if (control) { control.cancelled = true; control.xhr?.abort(); }
    try {
      if (item.uploadId && item.status !== 'completed') {
        await checkResponse(await request(url(uploadEndpoint(item.workspaceId, item.uploadId)), { method: 'DELETE' }));
      }
      localFiles.current.delete(item.id);
      setUploads(current => current.filter(value => value.id !== item.id));
    } catch (reason) {
      patchUpload(item.id, { status: 'failed', error: `取消结果未确认：${uploadErrorMessage(reason)} 请核对后再移除。` });
    }
  }, [patchUpload, request, url]);

  const clearCompleted = useCallback(() => {
    if (!workspaceId) return;
    setUploads(current => current.filter(item => !(item.workspaceId === workspaceId && item.status === 'completed')));
  }, [workspaceId]);

  const scoped = uploads.filter(item => item.workspaceId === workspaceId);
  return { uploads: scoped, startWorkspaceUploads, transferUpload, dismissUpload, clearCompleted };
}

export function FilesPanel({ id, workspaceId, name, close, canUpload, canReference, queue, referencedPaths, reference, unreference, refreshKey, executionAvailable }: {
  id: string;
  workspaceId: string;
  name: string;
  close: () => void;
  canUpload: boolean;
  canReference: boolean;
  queue: ReturnType<typeof useWorkspaceUploads>;
  referencedPaths: Set<string>;
  reference: (file: FileEntry) => boolean;
  unreference?: (path: string) => void;
  refreshKey?: string;
  executionAvailable: boolean;
}) {
  const { url, request } = useApi();
  const chat = useChatFiles();
  const [project, setProject] = useState(!chat?.sessionId);
  const { uploads, transferUpload, dismissUpload, clearCompleted } = queue;
  function startWorkspaceUploads(files: File[]) {
    setNotice('');
    queue.startWorkspaceUploads(files);
  }
  const drawerRef = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [listState, setListState] = useState<{ key: string; listing?: FileList; error?: string }>();
  const [preview, setPreview] = useState<FileEntry>();
  const target = useQuoteFile();
  const [loadingTarget, setLoadingTarget] = useState<typeof target>();
  useEffect(() => {
    setLoadingTarget(target);
    if (!target) return;
    setProject(true);
    const path = target.path;
    setPreview({ path, name: path.split('/').pop()!, kind: 'file' });
    setReload(n => n + 1);
  }, [target]);
  const locating = chat?.locating;
  const located = chat?.located;
  useEffect(() => {
    if (!locating) return;
    setProject(true);
    setPreview({ ...locating, kind: 'file' });
    setReload(n => n + 1);
    located?.();
  }, [locating, located]);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [copiedPath, setCopiedPath] = useState('');
  useEffect(() => {
    if (!target && !loadingTarget && !document.activeElement?.closest('.quote-editor')) drawerRef.current?.focus();
  }, [preview, target, loadingTarget]);

  useEffect(() => {
    if (!searchInput || searchInput === search) return;
    const timer = window.setTimeout(() => { setSearch(searchInput); setOffset(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  const listKey = JSON.stringify([workspaceId, chat?.saved, path, search, offset, reload, uploads.filter(item => item.status === 'completed').map(item => item.id), refreshKey || '']);
  const listing = listState?.listing;
  const error = listState?.error || '';
  const loading = listState?.key !== listKey;

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await checkResponse(await request(url(`/api/workspaces/${encodeURIComponent(workspaceId)}/files?${new URLSearchParams({ path, search, offset: String(offset), limit: '50' })}`), { signal: controller.signal, cache: 'no-store' }));
        const result = await response.json() as FileList;
        if (!controller.signal.aborted) setListState({ key: listKey, listing: result, error: '' });
      } catch (reason) {
        if (!controller.signal.aborted) setListState(current => ({ key: listKey, listing: current?.listing, error: reason instanceof Error ? reason.message : '文件列表读取失败。' }));
      }
    })();
    return () => controller.abort();
  }, [workspaceId, path, search, offset, listKey, url, request]);

  const refresh = () => { setReload(value => value + 1); };
  const navigate = (next: string) => {
    setPath(next);
    setSearchInput('');
    setSearch('');
    setOffset(0);
    setPreview(undefined);
    setZoomOpen(false);
    setListState(undefined);
  };

  const toggleReference = (entry: FileEntry) => {
    if (!canReference) return;
    setNotice('');
    if (referencedPaths.has(entry.path)) {
      unreference?.(entry.path);
    } else if (!reference(entry)) {
      setNotice('无法继续引用该文件，请检查当前消息附件数量上限。');
    }
  };

  const copyPath = (filePath: string) => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(filePath).then(() => {
      setCopiedPath(filePath);
      window.setTimeout(() => setCopiedPath(current => current === filePath ? '' : current), 1500);
    }).catch(() => {});
  };

  const previewData = useFilePreview(preview?.name || '', preview ? currentFileUrl(workspaceId, preview.path) : undefined, undefined, false, reload);
  useEffect(() => {
    if (target && target === loadingTarget && preview?.path === target.path && !previewData.loading) target.ready();
  }, [target, loadingTarget, preview, previewData.loading]);
  const pathSegments = path ? path.split('/').filter(Boolean) : [];

  return <>
    <aside
      ref={drawerRef}
      id={id}
      tabIndex={-1}
      className={`chat-right-drawer files-drawer${preview ? ' is-previewing' : ''}${dragging ? ' file-dragging' : ''}`}
      aria-label="文件"
      onKeyDown={event => {
        if (event.key === 'Escape' && !zoomOpen) {
          event.stopPropagation();
          close();
        }
      }}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (project && canUpload) setDragging(true);
        else event.dataTransfer.dropEffect = 'none';
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        if (project && canUpload) startWorkspaceUploads(Array.from(event.dataTransfer.files));
      }}
    >
      <header className="chat-drawer-header">
        <div className="chat-drawer-heading">
          <h2>文件</h2>
          <p className="chat-drawer-subtitle" title={name}>{name}</p>
        </div>
        <button type="button" className="icon-button" aria-label="关闭文件" title="关闭文件" onClick={close}><X size={18} aria-hidden="true" /></button>
      </header>

      <div className="chat-file-tabs" role="tablist" aria-label="文件范围">
        <button type="button" role="tab" aria-selected={!project} disabled={!chat?.sessionId} onClick={() => { setProject(false); setDragging(false); setPreview(undefined); }}>当前对话<span aria-hidden="true">{chat?.files.length}</span></button>
        <button type="button" role="tab" aria-selected={project} onClick={() => setProject(true)}>项目文件{listing && !path && !search && <span aria-hidden="true">{listing.total}</span>}</button>
      </div>
      {!project ? <ConversationFiles/> : preview ? <div className="files-preview-shell">
        <div className="files-preview-bar">
          <button type="button" className="files-back-button" onClick={() => { setPreview(undefined); setZoomOpen(false); }}><ArrowLeft size={16} aria-hidden="true" />返回列表</button>
          <div className="files-preview-actions">
            <button type="button" className="icon-button" onClick={() => copyPath(preview.path)} aria-label={`复制路径 ${preview.name}`} title={copiedPath === preview.path ? '已复制路径' : `复制路径：${preview.path}`}>{copiedPath === preview.path ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}</button>
            <button type="button" className={`icon-button${referencedPaths.has(preview.path) ? ' is-referenced' : ''}`} disabled={!canReference} aria-pressed={referencedPaths.has(preview.path)} aria-label={referencedPaths.has(preview.path) ? `取消引用 ${preview.name}` : `引用 ${preview.name}`} title={referencedPaths.has(preview.path) ? '已引用到当前消息（点击取消）' : '引用到当前消息'} onClick={() => toggleReference(preview)}>{referencedPaths.has(preview.path) ? <Check size={16} aria-hidden="true" /> : <Paperclip size={16} aria-hidden="true" />}</button>
            <a className="icon-button" href={url(currentFileUrl(workspaceId, preview.path))} download={preview.name} aria-label={`下载当前文件 ${preview.name}`} title={`下载 ${preview.name}`}><Download size={16} aria-hidden="true" /></a>
            <button type="button" className="icon-button" onClick={() => setZoomOpen(true)} aria-label={`放大查看 ${preview.name}`} title="放大查看"><Maximize2 size={16} aria-hidden="true" /></button>
          </div>
        </div>
        <div className="chat-drawer-body">
          {notice && <p className="attachment-notice" role="status">{notice}</p>}
          <section className="file-preview file-preview-subview" aria-label={`${preview.name} 预览`}>
            <div className="file-preview-meta">
              <h3>{preview.name}</h3>
              <div className="file-preview-facts">
                <code className="file-preview-path" title={preview.path}>{preview.path}</code>
                <span>{fileKind(preview.name).label}{preview.size !== undefined && ' · ' + fileSize(preview.size)}</span>
              </div>
            </div>
            <PreviewBody entry={preview} loading={previewData.loading} content={previewData.content} error={previewData.error} />
          </section>
        </div>
      </div> : <div className="chat-drawer-body">
        <div className="files-controls">
          <div className="files-toolbar">
            <button type="button" className="files-upload-button" disabled={!canUpload} onClick={() => input.current?.click()} title={canUpload ? '上传或拖入文件到项目' : '当前空间不可上传文件'}><Upload size={15} aria-hidden="true" />上传到项目</button>
            <button type="button" className="icon-button" onClick={refresh} disabled={loading} aria-label="刷新文件列表" title="刷新文件列表"><RefreshCw size={16} aria-hidden="true" /></button>
            {listing && <span className="files-count" aria-live="polite">{listing.total} 项</span>}
            <input ref={input} className="visually-hidden" tabIndex={-1} type="file" multiple aria-label="上传项目文件" disabled={!canUpload} onChange={event => { startWorkspaceUploads(Array.from(event.target.files || [])); event.target.value = ''; }} />
          </div>
          <label className="file-search">
            <span className="visually-hidden">搜索当前目录</span>
            <Search size={15} className="file-search-icon" aria-hidden="true" />
            <input type="search" value={searchInput} onChange={event => { const next = event.target.value; setSearchInput(next); if (!next) setSearch(''); setOffset(0); }} placeholder="按文件名搜索…" />
            {loading && listing && <span className="file-search-busy" aria-hidden="true">更新中</span>}
          </label>
        </div>
        {!canUpload && <p className="files-inline-hint">当前空间为只读或已归档，仅可浏览、预览与下载。</p>}
        {!executionAvailable && <p className="files-inline-hint" role="status">可以上传和查看文件；处理环境尚未就绪。</p>}
        {dragging && <p className="files-drop-banner" role="status">松开鼠标，上传到项目</p>}
        {notice && <p className="attachment-notice" role="status">{notice}</p>}
        {uploads.length > 0 && <div className="files-upload-section">
          <div className="files-upload-header">
            <span>上传任务（{uploads.length}）</span>
            {uploads.some(item => item.status === 'completed') && <button type="button" className="files-clear-completed" onClick={() => { clearCompleted(); drawerRef.current?.focus(); }}>清空已完成</button>}
          </div>
          <ul className="files-upload-queue" aria-label="工作区上传任务">{uploads.map(item => {
            const itemReferenced = Boolean(item.path && referencedPaths.has(item.path));
            const itemDir = item.path ? parentDirectory(item.path) : '';
            return <li key={item.id} className={`files-upload-item ${item.status}`}>
              <div className="files-upload-detail">
                <strong>{item.name}</strong>
                <small>{fileSize(item.size)} · {item.status === 'completed' ? `已保存${item.path && item.path !== item.name ? `：${item.path}` : '到工作区'}` : item.status === 'failed' ? '未完成' : item.progress === 100 ? '正在保存…' : `上传中 ${item.progress}%`}</small>
                {item.status === 'uploading' && <progress aria-label={`${item.name} 上传进度`} value={item.progress} max={100} />}
                {item.error && <p className="resource-error" role="alert">{item.error}</p>}
              </div>
              <div className="files-upload-actions">
                {item.status === 'completed' && item.path && <>
                  <button type="button" disabled={!canReference} onClick={() => toggleReference({ name: item.name, path: item.path!, kind: 'file', size: item.size })}>{itemReferenced ? '已引用' : '引用'}</button>
                  {itemDir !== path && <button type="button" onClick={() => navigate(itemDir)}>所在目录</button>}
                </>}
                {item.status === 'failed' && <button type="button" disabled={!canUpload} onClick={() => void transferUpload(item)}>核对并重试</button>}
                <button type="button" className="icon-button" aria-label={`${item.status === 'uploading' ? '取消上传' : '关闭提示'} ${item.name}`} onClick={() => { void dismissUpload(item); drawerRef.current?.focus(); }}><X size={15} aria-hidden="true" /></button>
              </div>
            </li>;
          })}</ul>
        </div>}

        <nav className="file-breadcrumb" aria-label="目录导航">
          <button type="button" className="icon-button" disabled={!path} onClick={() => navigate(pathSegments.slice(0, -1).join('/'))} aria-label="上级目录" title="上级目录"><ArrowLeft size={16} aria-hidden="true" /></button>
          <div className="file-breadcrumb-trail">
            <button type="button" className={`breadcrumb-segment${!path ? ' is-current' : ''}`} aria-current={!path ? 'location' : undefined} onClick={() => { if (path) navigate(''); }}>根目录</button>
            {pathSegments.map((segment, index) => {
              const targetPath = pathSegments.slice(0, index + 1).join('/');
              const isLast = index === pathSegments.length - 1;
              return <span key={targetPath} className="breadcrumb-part">
                <ChevronRight size={13} aria-hidden="true" />
                <button type="button" className={`breadcrumb-segment${isLast ? ' is-current' : ''}`} aria-current={isLast ? 'location' : undefined} onClick={() => { if (!isLast) navigate(targetPath); }}>{segment}</button>
              </span>;
            })}
          </div>
        </nav>

        {error && <p className="resource-error" role="alert">{error}</p>}
        {loading && !listing ? <p className="files-loading-status" role="status">正在读取文件列表…</p> : <ul className="file-list" aria-label="项目文件列表" aria-busy={loading || undefined}>
          {listing?.entries.map(entry => {
            if (entry.kind === 'directory') {
              return <li key={entry.path}>
                <button type="button" className="file-name" onClick={() => navigate(entry.path)}>
                  <span className="file-row-icon tone-folder" aria-hidden="true"><Folder size={16} /></span>
                  <span className="file-row-text"><strong>{entry.name}</strong><small>文件夹</small></span>
                </button>
              </li>;
            }
            const kind = fileKind(entry.name);
            const isReferenced = referencedPaths.has(entry.path);
            return <li key={entry.path} className={isReferenced ? 'is-referenced' : undefined}>
              <button type="button" className="file-name" onClick={() => setPreview(entry)} aria-label={`预览 ${entry.name}`}>
                <span className={`file-row-icon tone-${kind.tone}`} aria-hidden="true"><kind.Icon size={16} /></span>
                <span className="file-row-text"><strong>{entry.name}</strong><small>{kind.label} · {fileSize(entry.size || 0)}{isReferenced && <em className="file-referenced-badge">已引用</em>}</small></span>
              </button>
              <div className="file-row-actions">
                <button type="button" className={`icon-button${isReferenced ? ' is-referenced' : ''}`} disabled={!canReference} aria-pressed={isReferenced} onClick={() => toggleReference(entry)} aria-label={isReferenced ? `取消引用 ${entry.name}` : `引用 ${entry.name}`} title={isReferenced ? '已引用到当前消息（点击取消）' : '引用到当前消息'}>{isReferenced ? <Check size={16} aria-hidden="true" /> : <Paperclip size={16} aria-hidden="true" />}</button>
                <a className="icon-button" href={url(currentFileUrl(workspaceId, entry.path))} download={entry.name} aria-label={`下载当前文件 ${entry.name}`} title={`下载 ${entry.name}`}><Download size={16} aria-hidden="true" /></a>
              </div>
            </li>;
          })}
          {listing?.entries.length === 0 && <li className="file-empty">{search ? '没有匹配的文件。' : '保存到项目后，可在本项目的其他对话中使用。'}</li>}
        </ul>}
        {listing && listing.total > listing.limit && <div className="file-pagination">
          <button type="button" disabled={offset === 0 || loading} onClick={() => setOffset(value => Math.max(0, value - 50))}>上一页</button>
          <span>{offset + 1}–{Math.min(offset + listing.limit, listing.total)} / {listing.total}</span>
          <button type="button" disabled={offset + listing.limit >= listing.total || loading} onClick={() => setOffset(value => value + 50)}>下一页</button>
        </div>}
      </div>}
    </aside>
    {preview && zoomOpen && <Panel title={preview.name} subtitle={`${preview.path} · ${fileSize(preview.size || 0)}`} close={() => setZoomOpen(false)} dismissOnBackdrop className="file-preview-modal">
      <div className="file-preview file-preview-modal-body">
        <PreviewBody entry={preview} loading={previewData.loading} content={previewData.content} error={previewData.error} />
      </div>
    </Panel>}
  </>;
}
