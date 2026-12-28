import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Download, Ellipsis, Eye, FolderPlus, Paperclip } from 'lucide-react';
import type { FileRef, FileOutput } from '../contracts/files';
import type { SessionSnapshot } from '../contracts/index';
import type { DraftAttachment } from './useAttachments';
import { useApi } from './api';
import { currentFileUrl, fileKind, fileSize, PreviewBody, useFilePreview, type PreviewPayload } from './FilePreview';
import { Panel } from './Resources';
import './chat-files.css';

export type Attachment = FileRef | DraftAttachment;
export function outputRef(file: FileOutput): FileRef {
  return { ...file, path: file.downloadId + '/' + file.name, source: 'output', inputId: file.downloadId };
}
export function sourceLabel(file: Attachment) {
  if (file.source === 'input') return '我发送的';
  if (file.source === 'output') return 'Agent 交付';
  return file.path ? '来自项目' : '当前草稿';
}
const identity = (file: FileRef) => file.inputId ? file.source + ':' + file.inputId : 'project:' + file.path;

export function conversationFiles(snapshot?: SessionSnapshot) {
  const messages = snapshot?.messages || [];
  const outputs = snapshot?.fileOutputs || [];
  const files = new Map<string, FileRef>();
  const put = (file: FileRef) => {
    const id = identity(file);
    files.delete(id);
    files.set(id, file);
  };
  const deliveries = new Map<string, FileOutput[]>();
  for (const output of outputs) {
    const group = deliveries.get(output.requestId);
    if (group) group.push(output);
    else deliveries.set(output.requestId, [output]);
  }
  const requests = new Set(messages.filter(item => item.role === 'user').map(item => item.requestId));
  for (const output of outputs) if (!requests.has(output.requestId)) put(outputRef(output));
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const file of message.attachments || []) put(file);
    if (message.requestId) {
      for (const output of deliveries.get(message.requestId) || []) put(outputRef(output));
      deliveries.delete(message.requestId);
    }
  }
  return Array.from(files.values()).reverse();
}

interface Scope { workspaceId: string; sessionId: string }
export function contentUrl(scope: Scope, file: Attachment) {
  const base = '/api/workspaces/' + encodeURIComponent(scope.workspaceId);
  if ('purpose' in file && file.purpose === 'chat') {
    return file.uploadId && file.status === 'ready' ? base + '/uploads/' + encodeURIComponent(file.uploadId) + '/content' : undefined;
  }
  if (file.inputId && file.source === 'input') return '/api/sessions/' + encodeURIComponent(scope.sessionId) + '/inputs/' + encodeURIComponent(file.inputId) + '/content';
  if (file.inputId && file.source === 'output') return base + '/downloads/' + encodeURIComponent(file.inputId);
  if (file.path) return currentFileUrl(scope.workspaceId, file.path) + (file.hash ? '&hash=' + encodeURIComponent(file.hash) : '');
}
interface ChatFileProps extends Scope {
  canWrite: boolean;
  reference: (file: FileRef) => boolean;
  showProject: () => void;
  snapshot?: SessionSnapshot;
  submitting?: DraftAttachment[];
  receiptRequestId?: string;
}
type SaveResult = FileRef & { state: 'current' | 'missing' | 'changed' };
interface ChatFiles extends ChatFileProps {
  files: FileRef[];
  thumbnails: Map<string, PreviewPayload>;
  preview: (items: Attachment[], index: number) => void;
  save: (file: FileRef, asCopy?: boolean) => void;
  saved: Record<string, SaveResult>;
  locating?: FileRef;
  located: () => void;
}
const Context = createContext<ChatFiles | undefined>(undefined);
export const useChatFiles = () => useContext(Context);

type Gallery = { session: string; items: Attachment[]; index: number };
type Notice = { session: string; message: string; result?: SaveResult; retry?: () => void };

export function ChatFilesProvider({ children, ...props }: ChatFileProps & { children: ReactNode }) {
  const { api } = useApi();
  const { sessionId: session, snapshot } = props;
  const files = useMemo(() => conversationFiles(snapshot), [snapshot]);
  // Mounted cards only. Keep the same registry when the first send creates a session.
  const [thumbnails] = useState(() => new Map<string, PreviewPayload>());
  const [gallery, setGallery] = useState<Gallery>();
  const [notice, setNotice] = useState<Notice>();
  const [stored, setStored] = useState<Record<string, Record<string, SaveResult>>>({});
  const [locate, setLocate] = useState<{ session: string; file: FileRef }>();
  const pending = useRef(new Set<string>());
  const active = useRef(session);
  useEffect(() => { active.current = session; }, [session]);
  if (notice && notice.session !== session) setNotice(undefined);
  if (gallery && gallery.session !== session) setGallery(undefined);
  if (locate && locate.session !== session) setLocate(undefined);
  useEffect(() => {
    if (!notice || notice.retry) return;
    const timer = window.setTimeout(() => setNotice(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function save(file: FileRef, asCopy = false) {
    const key = session + ':' + identity(file);
    if (!props.canWrite || !file.inputId || pending.current.has(key)) return;
    pending.current.add(key);
    try {
      const result = await api<SaveResult>('/api/sessions/' + encodeURIComponent(session) + '/save-to-project', {
        ...(file.source === 'output' ? { downloadId: file.inputId } : { inputId: file.inputId }), asCopy,
      });
      setStored(current => ({ ...current, [session]: { ...current[session], [identity(file)]: result } }));
      if (active.current !== session) return;
      if (result.state === 'current') setNotice({ session, result, message: '已保存到项目 · ' + result.name });
      else setNotice({ session, result, message: result.state === 'missing' ? '项目副本已移除' : '项目副本已修改', retry: () => void save(file, true) });
    } catch (error) {
      if (active.current === session) setNotice({ session, message: error instanceof Error ? error.message : '保存失败', retry: () => void save(file, asCopy) });
    } finally { pending.current.delete(key); }
  }

  const toast = notice?.session === session && <div className="chat-file-notice" role="status">
    <span>{notice.message}</span>
    {notice.retry ? <button type="button" onClick={notice.retry}>{notice.result ? '另存一份' : '重试'}</button>
      : notice.result && <button type="button" onClick={() => {
        setLocate({ session, file: notice.result! }); setGallery(undefined); setNotice(undefined); props.showProject();
      }}>查看</button>}
    {notice.retry && <button type="button" onClick={() => setNotice(undefined)}>关闭</button>}
  </div>;
  return <Context.Provider value={{
    ...props, files, thumbnails, saved: stored[session] || {}, save,
    locating: locate?.session === session ? locate.file : undefined, located: () => setLocate(undefined),
    preview: (items, index) => setGallery({ items, index, session }),
  }}>
    {children}
    {gallery?.session === session ? <FileGallery {...gallery} close={() => setGallery(undefined)} select={index => setGallery({ ...gallery, index })}>{toast}</FileGallery> : toast}
  </Context.Provider>;
}

function FileActions({ file, dismiss, preview, added }: { file: FileRef; dismiss?: () => void; preview?: () => void; added?: () => void }) {
  const context = useChatFiles();
  const { url } = useApi();
  if (!context) return null;
  const download = contentUrl(context, file);
  const disabled = !context.canWrite;
  const title = disabled ? '当前空间为只读或已归档' : undefined;
  return <>
    {preview && <button type="button" onClick={() => { dismiss?.(); preview(); }}><Eye size={15}/>预览</button>}
    <button type="button" disabled={disabled} title={title} onClick={() => { dismiss?.(); if (context.reference(file)) added?.(); }}><Paperclip size={15}/>添加到聊天</button>
    {file.inputId && <button type="button" disabled={disabled} title={title} onClick={() => { dismiss?.(); context.save(file); }}><FolderPlus size={15}/>保存到当前项目</button>}
    {download && <a href={url(download)} download={file.name} onClick={dismiss}><Download size={15}/>{file.inputId ? '下载' : '下载当前文件'}</a>}
  </>;
}

export function FileMenu({ file, preview }: { file: FileRef; preview?: () => void }) {
  const context = useChatFiles();
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  if (!context) return null;
  return <>
    <button className="icon-button chat-file-more" type="button" aria-label={file.name + ' 更多操作'} popoverTarget={id} onClick={event => {
      const target = popover.current;
      if (!target) return;
      const rect = event.currentTarget.getBoundingClientRect();
      target.style.left = Math.max(8, Math.min(window.innerWidth - 190, rect.right - 180)) + 'px';
      target.style.top = rect.bottom + 180 < window.innerHeight ? rect.bottom + 4 + 'px' : 'auto';
      target.style.bottom = rect.bottom + 180 < window.innerHeight ? 'auto' : window.innerHeight - rect.top + 4 + 'px';
    }}><Ellipsis size={16} aria-hidden="true" /></button>
    <div popover="auto" id={id} ref={popover} className="chat-file-actions chat-file-popover">
      <FileActions file={file} dismiss={() => popover.current?.hidePopover()} preview={preview || (() => context.preview([file], 0))}/>
    </div>
  </>;
}

function FileGallery({ items, index, select, close, children }: Gallery & { select: (index: number) => void; close: () => void; children: ReactNode }) {
  const context = useChatFiles()!;
  const file = items[index]!;
  const local = 'local' in file ? file.local : undefined;
  const data = useFilePreview(file.name, local ? undefined : contentUrl(context, file), local);
  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (event.key === 'ArrowRight' && index < items.length - 1) select(index + 1);
      if (event.key === 'ArrowLeft' && index > 0) select(index - 1);
    }
    window.addEventListener('keydown', navigate);
    return () => window.removeEventListener('keydown', navigate);
  }, [index, items.length, select]);
  const subtitle = [sourceLabel(file), fileKind(file.name).label, fileSize(file.size), /\.pdf$/i.test(file.name) && '首页预览'].filter(Boolean).join(' · ');
  return <Panel title={file.name} subtitle={subtitle} close={close} className="chat-file-gallery" dismissOnBackdrop>
    <div className="file-preview" key={index}><PreviewBody entry={{ name: file.name }} {...data}/></div>
    <div className="chat-file-actions">
      {items.length > 1 && <>
        <button type="button" disabled={!index} onClick={() => select(index - 1)} aria-label="上一个附件"><ChevronLeft size={16}/></button>
        <span>{index + 1} / {items.length}</span>
        <button type="button" disabled={index + 1 === items.length} onClick={() => select(index + 1)} aria-label="下一个附件"><ChevronRight size={16}/></button>
      </>}
      {!('status' in file) && <FileActions file={file} added={close}/>}
    </div>
    {children}
  </Panel>;
}

export function ConversationFiles() {
  const { files, preview, saved, snapshot } = useChatFiles()!;
  return <div className="chat-drawer-body">
    {snapshot?.isolatedFiles === false && <p className="files-inline-hint">此对话沿用共享项目目录。</p>}
    {!files.length && <p className="files-inline-hint">发送的附件和 Agent 交付的文件会出现在这里</p>}
    <ul className="file-list" aria-label="当前对话文件列表">{files.map((file, index) => {
      const kind = fileKind(file.name);
      const open = () => preview(files, index);
      return <li key={identity(file)}>
        <button type="button" className="file-name" onClick={open} aria-label={'预览 ' + file.name}>
          <span className={'file-row-icon tone-' + kind.tone} aria-hidden="true"><kind.Icon size={16}/></span>
          <span className="file-row-text"><strong>{file.name}</strong><small>{sourceLabel(file)} · {fileSize(file.size)}{saved[identity(file)]?.state === 'current' && <em className="file-referenced-badge">已保存</em>}</small></span>
        </button>
        <FileMenu file={file} preview={open}/>
      </li>;
    })}</ul>
  </div>;
}
