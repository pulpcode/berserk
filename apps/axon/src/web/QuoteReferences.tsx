import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Ellipsis, MessageSquareText, Pencil, Quote, Trash2, X } from 'lucide-react';
import { capture, excluded, locate, reveal, sourceSelector, type Position } from './quoteAnchors';
import { QuoteMarkers } from './QuoteMarkers';
import type { QuoteReference, QuoteAnchor } from '../contracts/index';
import './quote-references.css';

type Source = QuoteReference['source'];
type ProviderProps = {
  scope: string;
  enabled: boolean;
  quotes?: QuoteReference[];
  anchors?: QuoteAnchor[];
  openFile?: () => void;
  setQuotes: (quotes: QuoteReference[], anchors?: QuoteAnchor[]) => void;
  focusInput: () => void;
  children: ReactNode;
};
type Editor = { quote: QuoteReference; trigger: HTMLElement; fresh: boolean; range?: Range; ranges?: Range[]; anchor?: Position; history?: (reason: string) => void; restore?: () => void; review?: () => void };
type SelectionTarget = { quote: QuoteReference; element: HTMLElement; rect: DOMRect; range: Range; anchor?: Position };
type Draft = Omit<ProviderProps, 'children' | 'quotes' | 'setQuotes'> & {
  file?: {path:string; scope:string; ready:()=>void};
  setQuotes: (next: QuoteReference[], added?: Position) => void;
  quotes: QuoteReference[];
  edit: (entry: Editor) => void;
};
const DraftContext = createContext<Draft | null>(null);
export function quoteSource(source: Source) {
  return { 'data-quote-source': JSON.stringify(source) };
}

function label(source: Source) {
  if (source.type === 'file') return source.path;
  if (source.type === 'message') return source.role === 'assistant' ? '助手回复' : '用户消息';
  return source.title;
}

function selectionTarget(scope: string): SelectionTarget | undefined {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const parent = (node: Node) => node instanceof Element ? node : node.parentElement;
  const start = parent(range.startContainer);
  const end = parent(range.endContainer);
  const element = start?.closest<HTMLElement>(sourceSelector);
  if (!element || element.closest<HTMLElement>('[data-quote-scope]')?.dataset.quoteScope !== scope) return;
  // The history excerpt itself doubles as a jump target and remains selectable.
  const blocked = (node: Element) => {
    const control = node.closest(excluded);
    return control && !(control === element && element.matches('.quote-history .quote-jump'));
  };
  if (!start || end?.closest(sourceSelector) !== element || blocked(start) || blocked(end)) return;
  // A selection with valid endpoints may still span a control or another source.
  for (const node of element.querySelectorAll(excluded + ',' + sourceSelector)) {
    if (range.intersectsNode(node)) return;
  }
  const text = selection.toString();
  if (!text.trim()) return;
  const rect = Array.from(range.getClientRects()).find(r => r.width && r.bottom > 0 && r.top < window.innerHeight);
  const quote = { source: JSON.parse(element.dataset.quoteSource!), text };
  if (rect) return { element, rect, range: range.cloneRange(), quote, anchor:capture(element, quote, range) };
}

function finish(trigger: HTMLElement, focusInput: () => void) {
  const dialog = trigger.closest('dialog[open]');
  if (!dialog) return focusInput();
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  requestAnimationFrame(focusInput);
}

function position(panel: HTMLElement, rect: DOMRect) {
  const { offsetWidth: width, offsetHeight: height } = panel;
  const left = rect.left + (rect.width - width) / 2;
  const above = rect.top - height - (panel.classList.contains('quote-inline') ? 20 : 8);
  panel.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + 'px';
  panel.style.top = Math.max(8, above >= 8 ? above : Math.min(rect.bottom + 8, window.innerHeight - height - 8)) + 'px';
}

function SelectionMenu({ target, dismiss }: { target: SelectionTarget; dismiss: () => void }) {
  const draft = useContext(DraftContext)!;
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    position(menu.current!, target.rect);
    const check = () => {
      const selection = window.getSelection();
      if (!target.element.isConnected || !selection?.rangeCount ||
        !target.element.contains(selection.getRangeAt(0).commonAncestorContainer) ||
        selection.toString() !== target.quote.text) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener('selectionchange', check);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      observer.disconnect();
      document.removeEventListener('selectionchange', check);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [target, dismiss]);
  function choose(comment: boolean) {
    dismiss();
    window.getSelection()?.removeAllRanges();
    if (comment) draft.edit({ quote: target.quote, trigger: target.element, fresh: true, range: target.range, anchor:target.anchor });
    else {
      draft.setQuotes([...draft.quotes, target.quote], target.anchor);
      finish(target.element, draft.focusInput);
    }
  }
  return createPortal(<div className="quote-float quote-menu" role="group" aria-label="选区操作" ref={menu}
    onMouseDown={e => e.preventDefault()}>
    <button type="button" onClick={() => choose(false)}><Quote size={14} />引用</button>
    <button type="button" onClick={() => choose(true)}><MessageSquareText size={14} />批注</button>
  </div>, target.element.closest('dialog[open]') || document.body);
}

function QuoteEditor({ entry, close }: { entry: Editor; close: () => void }) {
  const { quotes, setQuotes, focusInput } = useContext(DraftContext)!;
  const { quote, trigger, fresh, range, history } = entry;
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (fresh || !input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = input.current.scrollHeight + 2 + 'px';
  });
  const [comment, setComment] = useState(quote.comment || '');
  const panel = useRef<HTMLDivElement>(null);
  const valid = !fresh || !!comment.trim();
  function cancel() {
    close();
    if (history) return entry.restore?.();
    if (entry.review) {
      if (quote.source.type === 'file') focusInput();
      entry.review();
      return;
    }
    if (!fresh && quote.source.type === 'file' && !trigger.closest('.quote-marker')) return focusInput();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    else focusInput();
  }
  function save() {
    if (!valid || history) return;
    const updated = { source: quote.source, text: quote.text, ...(comment.trim() && { comment: comment.trim() }) };
    setQuotes(fresh ? [...quotes, updated] : quotes.map(item => item === quote ? updated : item), entry.anchor);
    close();
    if (!fresh && quote.source.type === 'file' && !trigger.closest('.quote-marker')) return focusInput();
    if (trigger.isConnected && (!fresh || !trigger.closest('dialog[open]'))) trigger.focus({ preventScroll: true });
    else finish(trigger, focusInput);
  }
  useLayoutEffect(() => {
    const node = panel.current!;
    const place = () => {
      const anchor = range && range.commonAncestorContainer.isConnected
        ? Array.from(range.getClientRects()).find(r => r.width && r.bottom > 0 && r.top < window.innerHeight)
        : trigger.getBoundingClientRect();
      if (anchor) position(node, anchor);
    };
    if (range && CSS.highlights) CSS.highlights.set('axon-quote', new Highlight(...(entry.ranges || [range])));
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      if (range) CSS.highlights?.delete('axon-quote');
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [range, trigger, entry.ranges]);
  return createPortal(<div ref={panel} role={history ? 'group' : 'dialog'} aria-label={history ? '原文定位' : '引用批注'} className={'quote-float quote-editor' + (history ? ' quote-return' : fresh ? ' quote-quick' : range ? ' quote-inline' : '')}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    }}>
    {!fresh && !range && <>
      <header><Quote size={15} /><span>{label(quote.source)}</span></header>
      {!range && <small>{!entry.anchor ? '仅保留引用快照' : quote.source.type === 'file' ? '文件已变化或无法打开，显示引用快照' : '无法确定具体位置，显示引用快照'}</small>}
      <div className="quote-excerpt">{quote.text}</div>
    </>}
    {history ? <>
      {comment && <div className="quote-history-note">{comment}</div>}
      <button autoFocus type="button" aria-label="返回原位置" onClick={cancel}>返回</button>
    </> : <>
    <textarea ref={input} autoFocus rows={1} aria-label="批注" placeholder={fresh ? '添加批注…' : '针对这段内容写批注…'}
      value={comment} onChange={e => setComment(e.target.value)} />
    {fresh ? <button type="button" className="quote-confirm" aria-label="添加批注"
      title="添加批注（⌘ / Ctrl + Enter）" disabled={!valid} onClick={save}><Check size={17} /></button>
      : <footer><button className="quote-delete" type="button" aria-label="删除引用" onClick={() => {
          setQuotes(quotes.filter(q => q !== quote)); close(); focusInput();
        }}><Trash2 size={16} /></button><button type="button" onClick={cancel}>取消</button>
        <button type="button" className="primary-action" onClick={save}>保存</button></footer>}</>}
  </div>, trigger.closest('dialog[open]') || document.body);
}

function SelectionActions() {
  const draft = useContext(DraftContext)!;
  const [target, setTarget] = useState<SelectionTarget>();
  const dismiss = useCallback(() => setTarget(undefined), []);
  useEffect(() => {
    const down = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest('.quote-menu'))) setTarget(undefined);
    };
    const up = (event: MouseEvent) => {
      if (event.button === 0 && event.target instanceof Element && event.target.closest(sourceSelector)) setTarget(selectionTarget(draft.scope));
    };
    const key = (event: KeyboardEvent) => {
      if (event.shiftKey && event.key.startsWith('Arrow')) setTarget(selectionTarget(draft.scope));
    };
    document.addEventListener('pointerdown', down);
    document.addEventListener('mouseup', up);
    document.addEventListener('keyup', key);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('keyup', key);
    };
  }, [draft.scope]);
  return target && draft.enabled ? <SelectionMenu target={target} dismiss={dismiss} /> : null;
}

export function useQuoteFile() {
  return useContext(DraftContext)?.file;
}

export function QuoteProvider({ children, quotes = [], anchors, setQuotes, ...props }: ProviderProps) {
  const [editor, edit] = useState<Editor & { scope: string }>();
  const [file, setFile] = useState<Draft['file']>();
  const editing = editor && editor.scope === props.scope && props.enabled && (editor.fresh || editor.history || quotes.includes(editor.quote));
  if (editor && !editing) edit(undefined);
  if (file && (file.scope !== props.scope || !props.enabled)) setFile(undefined);
  const close = useCallback(() => { edit(undefined); setFile(undefined); }, []);
  useEffect(() => {
    if (!editing && !file) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.quote-editor')) close();
    };
    const cancel = (event: KeyboardEvent) => { if (file && event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', cancel);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', cancel);
    };
  }, [editing, file, close]);

  function change(next: QuoteReference[], added?: Position) {
    // Preserve object identity across deletions. An in-place edit keeps the same slot.
    const positions = next.flatMap((item, i) => {
      const old = quotes.indexOf(item);
      const position = old < 0 && next.length > quotes.length ? added
        : anchors?.find(a => a.quote === (old < 0 ? i : old) + 1);
      return position ? [{ ...position, quote: i + 1 }] : [];
    });
    setQuotes(next, positions);
  }
  function open(entry: Editor) {
    const { scope } = props;
    const { quote, trigger } = entry;
    const anchor = entry.anchor ?? anchors?.find(a => a.quote === quotes.indexOf(quote) + 1);
    const root = trigger.closest('[data-quote-scope]') || document.querySelector('[data-quote-scope="' + CSS.escape(scope) + '"]');
    const scroll = root?.querySelector('.conversation-scroll');
    const top = scroll?.scrollTop ?? 0;
    const restore = () => {
      if (quote.source.type === 'file') props.focusInput();
      if (scroll?.isConnected) scroll.scrollTop = top;
      trigger.focus({preventScroll:true});
    };
    const show = () => {
      if (!root?.isConnected || root.getAttribute('data-quote-scope') !== scope) return;
      const hit = !entry.fresh && anchor ? locate(root, quote, anchor) : undefined;
      if (entry.history && !hit) {
        restore();
        entry.history(quote.source.type === 'file' ? '文件已变化或无法打开' : '无法确定原文位置');
        return;
      }
      if (hit) reveal(hit);
      edit({ ...entry, scope, anchor, restore, ...(hit && {range:hit.ranges[0], ranges:hit.ranges}) });
    };
    if (anchor && !entry.fresh && quote.source.type === 'file' && props.openFile && !trigger.closest('dialog[open], .quote-marker')) {
      props.openFile();
      setFile({path:quote.source.path, scope, ready: () => { setFile(undefined); show(); }});
    } else show();
  }
  return <DraftContext.Provider value={{ ...props, quotes, setQuotes:change, edit:open,
    file: file?.scope === props.scope && props.enabled ? file : undefined }}>
    {children}
    {props.enabled && !editing && <SelectionActions key={props.scope} />}
    {props.enabled && anchors?.length ? <QuoteMarkers scope={props.scope} quotes={quotes} anchors={anchors}
      open={(index,trigger) => open({quote:quotes[index]!, trigger, fresh:false})} /> : null}
    {editing && <QuoteEditor entry={editor} close={close} />}
  </DraftContext.Provider>;
}

export function QuoteMessageButton({ source }: { source: Extract<Source, { type: 'message' }> }) {
  const draft = useContext(DraftContext);
  if (!draft?.enabled) return null;
  return <button type="button" className="quote-message-button" aria-label="引用整条消息" title="引用整条消息"
    onClick={event => {
      // One assistant message may be split by thinking blocks. Collect only the
      // rendered body of each part, excluding history quotes and control labels.
      const list = event.currentTarget.closest('.chat-presentation');
      if (!list || !source.messageId) return;
      const bodies = list.querySelectorAll<HTMLElement>(
        'article[data-work-message-id="' + CSS.escape(source.messageId) + '"] > .message-content > [data-quote-source]',
      );
      const text = Array.from(bodies, body => body.innerText).join('\n');
      if (!text.trim()) return;
      const quote = { source, text };
      draft.setQuotes([...draft.quotes, quote], bodies[0] && capture(bodies[0], quote));
      draft.focusInput();
    }}>
    <Quote size={14} />
  </button>;
}

type ListProps = { clearResources: () => void; resourceCount: number; renderResources: (limit: number) => ReactNode };
export function QuoteReferenceList(props: ListProps) {
  const draft = useContext(DraftContext)!;
  if (!draft.quotes.length && !props.resourceCount) return <>{props.renderResources(Infinity)}</>;
  return <ReferenceItems key={draft.scope} {...props} />;
}

function ReferenceItems({ resourceCount, renderResources, clearResources }: ListProps) {
  const draft = useContext(DraftContext)!;
  const [expanded, setExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { quotes } = draft;
  const total = resourceCount + quotes.length;
  const hidden = Math.max(0, total - 2);
  const summary = total + ' 项引用 · ' + quotes.filter(q => q.comment).length + ' 条批注';
  const close = useCallback(() => {
    setExpanded(false);
    setConfirmClear(false);
  }, []);

  useLayoutEffect(() => {
    if (!expanded) return;
    const node = panel.current!;
    const fit = () => {
      const top = root.current!.getBoundingClientRect().top;
      node.style.maxHeight = Math.max(120, top - 18) + 'px';
    };
    fit();
    node.focus({ preventScroll: true });
    const resize = new ResizeObserver(fit);
    resize.observe(root.current!.closest('.composer') ?? root.current!);
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && !root.current?.contains(target) && !target.closest('.quote-editor')) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', fit);
    return () => {
      resize.disconnect();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', fit);
    };
  }, [expanded, close]);

  function item(quote: QuoteReference, index: number, full: boolean) {
    const name = label(quote.source);
    return <div className={quote.comment ? 'quote-item quote-comment' : 'quote-item'} key={index}>
      <button type="button" aria-label={'编辑引用 ' + (index + 1)} className="quote-open" title={name + ' · ' + quote.text}
        disabled={!draft.enabled} onClick={e => {
          if (full) close();
          draft.edit({quote, trigger: full ? toggle.current! : e.currentTarget, fresh:false,
            review: full ? () => setExpanded(true) : undefined});
        }}>
        {full ? <Pencil size={15} /> : quote.comment ? <MessageSquareText size={15} /> : <Quote size={15} />}
        <span className="quote-copy">
          {full && <span className="quote-origin">{index + 1}. {name}</span>}
          {!full && quote.comment && <span className="quote-opinion">{quote.comment}</span>}
          <span className="quote-snippet">{quote.text}</span>
          {full && quote.comment && <span className="quote-opinion">{quote.comment}</span>}
        </span>
      </button>
      <button type="button" className="quote-remove" disabled={!draft.enabled} aria-label={'移除引用 ' + (index + 1)}
        onClick={() => {
          draft.setQuotes(quotes.filter((_, i) => i !== index));
          if (total === 1) draft.focusInput();
          else (full ? panel : toggle).current?.focus({ preventScroll: true });
        }}>{full ? <Trash2 size={15} /> : <X size={14} />}</button>
    </div>;
  }
  const first = Math.max(0, quotes.length - 2);
  const slots = Math.max(0, 2 - quotes.length);
  return <div className="quote-list" ref={root}>
    <div className="quote-items quote-rail" data-single={total === 1 && quotes.length === 1 || undefined} inert={expanded} aria-hidden={expanded}>
      {quotes.slice(first).map((quote, i) => item(quote, first + i, false))}
      {slots > 0 && (expanded && resourceCount ? <span className="quote-placeholder">{resourceCount} 项资料</span> : renderResources(slots))}
    </div>
    <button type="button" ref={toggle} aria-expanded={expanded} className="quote-summary"
      aria-label={(expanded ? '收起' : '查看全部') + ' · ' + summary} title={summary}
      onClick={() => expanded ? close() : setExpanded(true)}>
      {hidden ? '+' + hidden : <Ellipsis size={17} />}
    </button>
    {expanded && <div className="quote-review" role="dialog" aria-label="审阅引用" ref={panel} tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          toggle.current?.focus();
        }
      }}>
      <header>{summary}<button type="button" aria-label="关闭审阅" onClick={() => { close(); toggle.current?.focus(); }}><X size={16} /></button></header>
      <div className="quote-items quote-details">
        {quotes.map((quote, i) => item(quote, i, true))}
        {renderResources(Infinity)}
      </div>
      <footer>
        {confirmClear && <button type="button" onClick={() => setConfirmClear(false)}>取消</button>}
        <button type="button" disabled={!draft.enabled} onClick={() => {
          if (!confirmClear) return setConfirmClear(true);
          draft.setQuotes([]);
          clearResources();
          close();
          draft.focusInput();
        }}>{confirmClear ? '确认移除全部引用' : '全部移除'}</button>
      </footer>
    </div>}
  </div>;
}

export function QuoteHistory({ quotes, resourceCount, children, anchors }: {
  anchors?: QuoteAnchor[];
  quotes?: QuoteReference[]; resourceCount: number; children: ReactNode;
}) {
  const draft = useContext(DraftContext);
  const [failure, setFailure] = useState<{quote:QuoteReference; reason:string}>();
  if (!quotes?.length) return <>{children}</>;
  const count = quotes.length + resourceCount;
  const comments = quotes.filter(q => q.comment);
  const preview = comments.at(-1)?.comment || quotes.at(-1)!.text;
  const summary = count + ' 项引用' + (comments.length ? ' · ' + comments.length + ' 条批注' : '');
  return <details className="quote-history">
    <summary aria-label={summary}>
      {comments.length ? <MessageSquareText size={14} /> : <Quote size={14} />}
      <span className="history-preview">{preview}</span>
      {count > 1 && <span className="history-count">{count} 项引用</span>}
      <span className="history-caption">{summary}</span>
      <ChevronDown className="history-chevron" size={15} />
    </summary>
    {quotes.map((quote, index) => {
      const anchor = anchors?.find(a => a.quote === index + 1);
      const sourceName = label(quote.source);
      return <div key={index} className="history-entry">
        {quote.source.type !== 'message' && <small>{sourceName}</small>}
        {draft?.enabled && anchor ?
          <div className="quote-excerpt quote-jump" {...quoteSource(quote.source)} role="button" tabIndex={0}
            aria-label={'查看历史引用 ' + (index+1)} title={'定位原文 · ' + sourceName}
            onKeyDown={e => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              if (!e.repeat) e.currentTarget.click();
            }}
            onClick={e => {
              const selection = window.getSelection();
              if (e.detail && selection && !selection.isCollapsed && selection.containsNode(e.currentTarget, true)) return;
              setFailure(undefined);
              draft.edit({quote, trigger:e.currentTarget, fresh:false, anchor,
                history:reason => setFailure({quote, reason})});
            }}>{quote.text}</div>
          : <div className="quote-excerpt" title={sourceName} {...quoteSource(quote.source)}>{quote.text}</div>}
        {failure?.quote === quote && <small role="status">{failure.reason}</small>}
        {quote.comment && <div className="history-comment" {...quoteSource({ type: 'message', role: 'user' })}>{quote.comment}</div>}
      </div>;
    })}
    {children}
  </details>;
}
