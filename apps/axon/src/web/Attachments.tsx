import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { PublicMessage } from '../contracts';
import { contentUrl, FileMenu, sourceLabel, useChatFiles, type Attachment } from './ChatFiles';
import { fileKind, fileSize, PreviewBody, useFilePreview } from './FilePreview';
import type { DraftAttachment } from './useAttachments';

type DraftControls = { remove: (item: DraftAttachment) => void; retry: (item: DraftAttachment) => void };
type StripProps = ({ items: DraftAttachment[] } & DraftControls) | { items: Attachment[] };

function Name({ value }: { value: string }) {
  const dot = value.lastIndexOf('.');
  const split = dot <= 0 ? value.length : dot;
  const tail = split > 12 ? split - 3 : split;
  return <span className="chat-file-name"><span>{value.slice(0, tail)}</span>{value.slice(tail)}</span>;
}

function Thumbnail({ file, controls, open }: { file: Attachment; controls?: DraftControls; open: () => void }) {
  const context = useChatFiles();
  const draft = controls && 'status' in file ? file : undefined;
  const target = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '120px' });
    observer.observe(target.current!);
    return () => observer.disconnect();
  }, []);
  const local = visible && 'status' in file ? file.local : undefined;
  const url = visible && !local && context ? contentUrl(context, file) : undefined;
  const thumbnails = context?.thumbnails;
  // Draft upload IDs become immutable input IDs on send. Never reuse by name or project path.
  const input = 'status' in file && file.purpose === 'chat' ? file.uploadId : file.source === 'input' ? file.inputId : undefined;
  const id = input && context ? context.workspaceId + ':' + input : undefined;
  const [carried] = useState(() => id ? thumbnails?.get(id) : undefined);
  const data = useFilePreview(file.name, carried ? undefined : url, carried ? undefined : local, true);
  const content = carried || data.content;
  useLayoutEffect(() => {
    if (!id || !thumbnails || !content) return;
    const release = content.retain?.();
    thumbnails.set(id, content);
    return () => {
      if (thumbnails.get(id) === content) thumbnails.delete(id);
      // The new card acquires the URL during this same layout commit, after the old card unmounts.
      if (release) queueMicrotask(release);
    };
  }, [thumbnails, id, content]);
  const mini = useMemo(() => content && <PreviewBody entry={{ name: file.name }} loading={false} error="" content={content} mini/>, [content, file.name]);
  const full = Boolean(content?.image && !/\.pdf$/i.test(file.name));
  const meta = fileKind(file.name);
  const title = [file.name, meta.label, fileSize(file.size), sourceLabel(file)].join(' · ');
  const disabled = 'status' in file && (!controls || file.status !== 'ready');
  return <li ref={target} className="chat-file-tile">
    <div className={'chat-file-cover' + (full ? ' chat-image' : '')}>
      <button className="chat-file-open" type="button" disabled={disabled} onClick={open} title={title} aria-label={'预览 ' + file.name}/>
      <div className="chat-file-mini" aria-hidden="true" inert>
        {mini || <meta.Icon size={29} strokeWidth={1.35}/>}
      </div>
      {!full && <div className="chat-file-caption" aria-hidden="true"><meta.Icon size={14}/><Name value={file.name}/></div>}
      {draft?.status === 'ready' && <span className="visually-hidden">已就绪</span>}
      {draft?.status === 'uploading' && <div className="chat-file-progress">
        {draft.checking || draft.progress === 100 || draft.path ? '处理中' : '上传中 ' + draft.progress + '%'}
        <progress aria-label={file.name + ' 上传进度'} value={draft.progress} max={100}/>
      </div>}
      {draft?.status === 'removing' && <div className="chat-file-progress">正在移除…</div>}
      {draft?.status === 'failed' && <div className="chat-file-progress is-error">{draft.removeFailed ? '移除未确认' : '未就绪'}</div>}
    </div>
    {'status' in file ? controls && <button type="button" className="chat-file-remove icon-button" aria-label={'移除 ' + file.name} disabled={file.status === 'removing'} onClick={() => {
      const card = target.current!;
      const next = card.nextElementSibling || card.previousElementSibling;
      const focus = next?.querySelector<HTMLButtonElement>('button:not(:disabled)') || card.closest('form')?.querySelector('textarea');
      controls?.remove(file); focus?.focus();
    }}><X size={14} aria-hidden="true"/></button> : <FileMenu file={file} preview={open}/>}
    {draft?.status === 'ready' && draft.source && <span className="chat-file-origin">{draft.source === 'project' ? '来自项目' : '来自对话'}</span>}
    {draft?.status === 'failed' && <div className="chat-file-problem" role="alert">
      {draft.error}
      {draft.removeFailed ? <button type="button" onClick={() => controls?.remove(draft)}>重新核对</button>
        : (draft.uploadId || draft.path || draft.local) && !draft.retryDisabled && <button type="button" onClick={() => controls?.retry(draft)}>重试</button>}
    </div>}
  </li>;
}

// Optimistic rows and the initial live checkpoint can both precede resources.loaded.
// Keep unconfirmed drafts out of history, the Files panel and the save menu.
export function MessageAttachments({ message }: { message: PublicMessage }) {
  if (message.attachments?.length) return <Attachments items={message.attachments}/>;
  if (message.id === 'sending-user') return <SubmittingAttachments/>;
  if (message.requestId && message.id === message.requestId + ':user') return <SubmittingAttachments requestId={message.requestId}/>;
  return null;
}

function SubmittingAttachments({ requestId }: { requestId?: string }) {
  const context = useChatFiles();
  if (requestId && requestId !== context?.receiptRequestId) return null;
  return context?.submitting?.length ? <Attachments items={context.submitting}/> : null;
}

export function Attachments(props: StripProps) {
  const context = useChatFiles();
  const { items } = props;
  const draft = 'remove' in props;
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(510);
  const count = items.length;
  const [view, setView] = useState({ count: draft && props.items.some(file => file.local) ? 0 : count, expanded: false });
  const required = Math.min(count, 4) * 130 - 10 + (count > 4 ? 54 : 0);
  const allFit = count <= 4 && count * 98 - 10 <= width;
  if (count !== view.count || allFit && view.expanded) {
    setView({ count, expanded: !allFit && (view.expanded || draft && count > view.count) });
  }
  const expanded = view.expanded;
  const capacity = allFit ? count : Math.max(1, Math.min(4, Math.floor((width - 44) / 98)));
  const columns = Math.max(1, expanded ? Math.min(4, Math.floor((width + 10) / 98)) : capacity);
  const size = Math.min(120, Math.max(88, Math.floor((width - (!expanded && !allFit ? 54 : 0) + 10) / columns) - 10));
  useLayoutEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.floor(entry.contentRect.width)); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (draft && expanded && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [draft, expanded, count]);
  const shown = expanded ? items : items.slice(0, capacity);
  const failures = items.slice(shown.length).filter(item => 'status' in item && item.status === 'failed').length;
  return <div className={'chat-file-strip' + (draft ? ' is-draft' : '')} ref={ref} style={{ width: draft ? '100%' : required }}>
    <ul aria-label={draft ? '消息附件' : '本条消息引用的文件'} className="chat-file-tiles" style={{ '--cover-size': size + 'px' } as React.CSSProperties}>
      {shown.map((item, index) => <Thumbnail file={item} key={'id' in item ? item.id : [item.inputId || item.path, item.hash, index].join(':')}
        controls={draft ? props : undefined} open={() => context?.preview(items, index)}/>)}
      {!allFit && <li className="chat-file-overflow"><button type="button" onClick={() => setView({ count, expanded: !expanded })} aria-expanded={expanded}>
        {expanded ? '收起' : '+' + (count - shown.length)}{failures > 0 && <small>{failures} 项失败</small>}
      </button></li>}
    </ul>
  </div>;
}
