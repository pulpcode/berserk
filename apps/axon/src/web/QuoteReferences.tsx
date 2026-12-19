import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Ellipsis, MessageSquareText, Pencil, Quote, Trash2, X } from 'lucide-react';
import type { QuoteReference } from '../contracts/index';
import './quote-references.css';

type Source = QuoteReference['source'];
type ProviderProps = {
  scope: string;
  enabled: boolean;
  quotes?: QuoteReference[];
  setQuotes: (quotes: QuoteReference[]) => void;
  focusInput: () => void;
  children: ReactNode;
};
type Editor = { quote: QuoteReference; trigger: HTMLElement; fresh: boolean; range?: Range };
type SelectionTarget = { quote: QuoteReference; element: HTMLElement; rect: DOMRect; range: Range };
type Draft = Omit<ProviderProps, 'children' | 'quotes'> & {
  quotes: QuoteReference[];
  edit: (entry: Editor) => void;
};
const DraftContext = createContext<Draft | null>(null);
const sourceSelector = '[data-quote-source]';
const excluded = 'button,input,textarea,select,summary,[role="button"],[contenteditable],[hidden],[aria-hidden="true"],[data-quote-exclude]';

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
  if (end?.closest(sourceSelector) !== element || start?.closest(excluded) || end.closest(excluded)) return;
  // A selection with valid endpoints may still span a control or another source.
  for (const node of element.querySelectorAll(excluded + ',' + sourceSelector)) {
    if (range.intersectsNode(node)) return;
  }
  const text = selection.toString();
  if (!text.trim()) return;
  const rect = Array.from(range.getClientRects()).find(r => r.width && r.bottom > 0 && r.top < window.innerHeight);
  if (rect) return { element, rect, range: range.cloneRange(), quote: { source: JSON.parse(element.dataset.quoteSource!), text } };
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
  const above = rect.top - height - 8;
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
    if (comment) draft.edit({ quote: target.quote, trigger: target.element, fresh: true, range: target.range });
    else {
      draft.setQuotes([...draft.quotes, target.quote]);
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
  const { quote, trigger, fresh, range } = entry;
  const [comment, setComment] = useState(quote.comment || '');
  const panel = useRef<HTMLDivElement>(null);
  const valid = !fresh || !!comment.trim();
  function cancel() {
    close();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    else focusInput();
  }
  function save() {
    if (!valid) return;
    const updated = { source: quote.source, text: quote.text, ...(comment.trim() && { comment: comment.trim() }) };
    setQuotes(fresh ? [...quotes, updated] : quotes.map(item => item === quote ? updated : item));
    close();
    if (trigger.isConnected && (!fresh || !trigger.closest('dialog[open]'))) trigger.focus({ preventScroll: true });
    else finish(trigger, focusInput);
  }
  useLayoutEffect(() => {
    const node = panel.current!;
    const place = () => {
      const anchor = range && trigger.contains(range.commonAncestorContainer)
        ? Array.from(range.getClientRects()).find(r => r.width && r.bottom > 0 && r.top < window.innerHeight)
        : trigger.getBoundingClientRect();
      if (anchor) position(node, anchor);
    };
    if (range && CSS.highlights) CSS.highlights.set('axon-quote', new Highlight(range));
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
  }, [range, trigger]);
  return createPortal(<div ref={panel} role="dialog" aria-label="引用批注" className={'quote-float quote-editor' + (fresh ? ' quote-quick' : '')}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    }}>
    {!fresh && <>
      <header><Quote size={15} /><span>{label(quote.source)}</span></header>
      <div className="quote-excerpt">{quote.text}</div>
    </>}
    <textarea autoFocus rows={fresh ? 1 : 3} aria-label="批注" placeholder={fresh ? '添加批注…' : '针对这段内容写批注…'}
      value={comment} onChange={e => setComment(e.target.value)} />
    {fresh ? <button type="button" className="quote-confirm" aria-label="添加批注"
      title="添加批注（⌘ / Ctrl + Enter）" disabled={!valid} onClick={save}><Check size={17} /></button>
      : <footer><button type="button" onClick={cancel}>取消</button>
        <button type="button" className="primary-action" onClick={save}>保存</button></footer>}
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

export function QuoteProvider({ children, quotes = [], ...props }: ProviderProps) {
  const [editor, edit] = useState<Editor & { scope: string }>();
  const editing = editor && editor.scope === props.scope && props.enabled && (editor.fresh || quotes.includes(editor.quote));
  if (editor && !editing) edit(undefined);
  useEffect(() => {
    if (!editing) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.quote-editor')) edit(undefined);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [editing]);
  return <DraftContext.Provider value={{ ...props, quotes, edit: entry => edit({ ...entry, scope: props.scope }) }}>
    {children}
    {props.enabled && !editing && <SelectionActions key={props.scope} />}
    {editing && <QuoteEditor entry={editor} close={() => edit(undefined)} />}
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
      draft.setQuotes([...draft.quotes, { source, text }]);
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
        disabled={!draft.enabled} onClick={e => draft.edit({ quote, trigger: e.currentTarget, fresh: false })}>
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

export function QuoteHistory({ quotes, resourceCount, children }: {
  quotes?: QuoteReference[]; resourceCount: number; children: ReactNode;
}) {
  if (!quotes?.length) return <>{children}</>;
  return <details className="quote-history">
    <summary>{quotes.length + resourceCount} 项引用 · {quotes.filter(q => q.comment).length} 条批注</summary>
    {quotes.map((quote, index) => <div key={index}>
      <small>{label(quote.source)}</small>
      <div className="quote-excerpt" {...quoteSource(quote.source)}>{quote.text}</div>
      {quote.comment && <div {...quoteSource({ type: 'message', role: 'user' })}>{quote.comment}</div>}
    </div>)}
    {children}
  </details>;
}
