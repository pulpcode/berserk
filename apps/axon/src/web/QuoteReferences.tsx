import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronUp, CornerUpLeft, MessageSquareText, Pencil, Quote, Trash2, X } from 'lucide-react';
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
type UndoEntry = { scope: string; quote: QuoteReference; index: number; anchor?: Position };
type Draft = Omit<ProviderProps, 'children' | 'quotes' | 'setQuotes'> & {
  file?: { path: string; scope: string; ready: () => void };
  pendingFile?: string;
  setQuotes: (next: QuoteReference[], added?: Position) => void;
  removeQuote: (index: number) => void;
  undo?: UndoEntry;
  restoreRemoved: () => void;
  dismissUndo: () => void;
  quotes: QuoteReference[];
  edit: (entry: Editor) => void;
};
const DraftContext = createContext<Draft | null>(null);
const platform = typeof navigator !== 'undefined'
  ? (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent
  : '';
const shortcutHint = /Mac|iPhone|iPad|iOS/i.test(platform) ? '⌘↵' : 'Ctrl↵';

export function quoteSource(source: Source) {
  return { 'data-quote-source': JSON.stringify(source) };
}

function label(source: Source) {
  if (source.type === 'web') return '网页 · ' + source.host;
  if (source.type === 'file') return source.path;
  if (source.type === 'message') return source.role === 'assistant' ? '助手回复' : '用户消息';
  return source.title;
}

function compactText(text: string) {
  return text.trim().replace(/\s*\r?\n\s*/g, ' · ').replace(/\s+/g, ' ');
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
  if (rect) return { element, rect, range: range.cloneRange(), quote, anchor: capture(element, quote, range) };
}

function finish(trigger: HTMLElement, focusInput: () => void) {
  const dialog = trigger.closest('dialog[open]');
  if (!dialog) return focusInput();
  dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  requestAnimationFrame(focusInput);
}

function paneBounds(element?: Element | null): DOMRect | undefined {
  return element?.closest('.conversation-scroll, .chat-drawer-body, .file-preview-modal-body, dialog[open]')?.getBoundingClientRect();
}

function position(panel: HTMLElement, rect: DOMRect, bounds?: DOMRect) {
  const { offsetWidth: width, offsetHeight: height } = panel;
  const rawLeft = rect.left + (rect.width - width) / 2;
  const minLeft = bounds ? Math.max(8, bounds.left + 8) : 8;
  const maxRight = bounds ? Math.min(window.innerWidth - 8, bounds.right - 8) : window.innerWidth - 8;
  const left = maxRight - minLeft >= width
    ? Math.max(minLeft, Math.min(rawLeft, maxRight - width))
    : Math.max(8, Math.min(rawLeft, window.innerWidth - width - 8));

  const minTop = bounds ? Math.max(8, bounds.top + 8) : 8;
  const maxBottom = bounds ? Math.min(window.innerHeight - 8, bounds.bottom - 8) : window.innerHeight - 8;
  const gap = panel.classList.contains('quote-inline') ? 16 : 8;
  const above = rect.top - height - gap;
  const below = rect.bottom + 8;
  const top = above >= minTop
    ? above
    : below + height <= maxBottom
      ? below
      : Math.max(minTop, Math.min(below, window.innerHeight - height - 8));

  panel.style.left = left + 'px';
  panel.style.top = top + 'px';
}

function SelectionMenu({ target, dismiss }: { target: SelectionTarget; dismiss: () => void }) {
  const draft = useContext(DraftContext)!;
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    position(menu.current!, target.rect, paneBounds(target.element));
    const check = () => {
      if (document.activeElement && menu.current?.contains(document.activeElement)) return;
      const selection = window.getSelection();
      if (!target.element.isConnected || !selection?.rangeCount ||
        !target.element.contains(selection.getRangeAt(0).commonAncestorContainer) ||
        selection.toString() !== target.quote.text) dismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        return;
      }
      const node = menu.current;
      if (!node) return;
      const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if (!buttons.length) return;
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Tab' && current < 0) {
        event.preventDefault();
        buttons[0]!.focus({ preventScroll: true });
        return;
      }
      if (current >= 0) {
        if (event.key === 'ArrowRight' || (event.key === 'Tab' && !event.shiftKey && current < buttons.length - 1)) {
          event.preventDefault();
          buttons[(current + 1) % buttons.length]!.focus({ preventScroll: true });
        } else if (event.key === 'ArrowLeft' || (event.key === 'Tab' && event.shiftKey && current > 0)) {
          event.preventDefault();
          buttons[(current - 1 + buttons.length) % buttons.length]!.focus({ preventScroll: true });
        } else if (event.key === 'Tab') {
          dismiss();
        }
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener('selectionchange', check);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      observer.disconnect();
      document.removeEventListener('selectionchange', check);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [target, dismiss]);
  function choose(comment: boolean) {
    dismiss();
    window.getSelection()?.removeAllRanges();
    if (comment) draft.edit({ quote: target.quote, trigger: target.element, fresh: true, range: target.range, anchor: target.anchor });
    else {
      draft.setQuotes([...draft.quotes, target.quote], target.anchor);
      finish(target.element, draft.focusInput);
    }
  }
  return createPortal(<div className="quote-float quote-menu" role="group" aria-label="选区操作" ref={menu}
    onMouseDown={e => e.preventDefault()}>
    <button type="button" onClick={() => choose(false)}><Quote size={14} aria-hidden="true" />引用</button>
    <button type="button" onClick={() => choose(true)}><MessageSquareText size={14} aria-hidden="true" />批注</button>
  </div>, target.element.closest('dialog[open]') || document.body);
}

function QuoteEditor({ entry, close, registerOutside }: {
  entry: Editor;
  close: () => void;
  registerOutside: (fn: (() => void) | null) => void;
}) {
  const { quotes, setQuotes, removeQuote, focusInput } = useContext(DraftContext)!;
  const { quote, trigger, fresh, range, history } = entry;
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (fresh || !input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = input.current.scrollHeight + 2 + 'px';
  });
  const [comment, setComment] = useState(quote.comment || '');
  const panel = useRef<HTMLDivElement>(null);
  const returnBtn = useRef<HTMLButtonElement>(null);
  const valid = !fresh || !!comment.trim();
  const plainReturn = Boolean(history && !comment);

  useLayoutEffect(() => {
    if (!history) return;
    if (trigger.matches(':focus-visible')) returnBtn.current?.focus({ preventScroll: true });
    else panel.current?.focus({ preventScroll: true });
  }, [history, trigger]);

  const cancel = useCallback((fromExplicit = true) => {
    close();
    if (history) return entry.restore?.();
    if (fromExplicit && entry.review) {
      if (quote.source.type === 'file') focusInput();
      entry.review();
      return;
    }
    if (!fromExplicit) return;
    if (!fresh && quote.source.type === 'file' && !trigger.closest('.quote-marker')) return focusInput();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    else focusInput();
  }, [close, entry, focusInput, fresh, history, quote.source.type, trigger]);

  const save = useCallback((fromOutside = false) => {
    if (!valid || history) return;
    const updated = { source: quote.source, text: quote.text, ...(comment.trim() && { comment: comment.trim() }) };
    setQuotes(fresh ? [...quotes, updated] : quotes.map(item => item === quote ? updated : item), entry.anchor);
    close();
    if (fromOutside) return;
    if (!fresh && quote.source.type === 'file' && !trigger.closest('.quote-marker')) return focusInput();
    if (trigger.isConnected && (!fresh || !trigger.closest('dialog[open]'))) trigger.focus({ preventScroll: true });
    else finish(trigger, focusInput);
  }, [close, comment, entry.anchor, focusInput, fresh, history, quote, quotes, setQuotes, trigger, valid]);

  useEffect(() => {
    registerOutside(() => {
      if (history) return cancel(true);
      const trimmed = comment.trim();
      const original = (quote.comment || '').trim();
      if (fresh) {
        if (trimmed) save(true);
        else cancel(false);
        return;
      }
      if (trimmed !== original) save(true);
      else cancel(false);
    });
    return () => registerOutside(null);
  }, [cancel, comment, fresh, history, quote.comment, registerOutside, save]);

  useLayoutEffect(() => {
    const node = panel.current!;
    const place = () => {
      const rangeConnected = range && range.commonAncestorContainer.isConnected;
      const anchor = rangeConnected
        ? Array.from(range.getClientRects()).find(r => r.width && r.bottom > 0 && r.top < window.innerHeight)
        : trigger.getBoundingClientRect();
      const rangeHost = rangeConnected
        ? (range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement)
        : trigger;
      if (anchor) position(node, anchor, paneBounds(rangeHost));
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

  return createPortal(<div ref={panel} tabIndex={history ? -1 : undefined} role={history ? 'group' : 'dialog'} aria-label={history ? '原文定位' : '引用批注'} className={'quote-float quote-editor' + (history ? (plainReturn ? ' quote-return quote-return-plain' : ' quote-return') : fresh ? ' quote-quick' : range ? ' quote-inline' : '')}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(true); return; }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); return; }
      if (e.key === 'Tab' && !history && panel.current) {
        const focusables = Array.from(panel.current.querySelectorAll<HTMLElement>('textarea:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])'));
        if (focusables.length < 2) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }}>
    {!fresh && !range && <>
      <header><Quote size={14} aria-hidden="true" /><span>{label(quote.source)}</span></header>
      <small>{!entry.anchor ? '仅保留引用时的原文，可继续编辑批注或发送' : quote.source.type === 'file' ? '文件已变化或无法打开，下方为引用时的原文' : '无法确定具体位置，下方为引用时的原文'}</small>
      <div className="quote-excerpt">{quote.text}</div>
    </>}
    {history ? <>
      {comment && <><div className="quote-history-note">{comment}</div><span className="quote-return-divider" aria-hidden="true" /></>}
      <button ref={returnBtn} type="button" aria-label="返回原位置" onClick={() => cancel(true)}><CornerUpLeft size={13} aria-hidden="true" />返回消息</button>
    </> : <>
      <textarea ref={input} autoFocus rows={1} aria-label="批注" placeholder={fresh ? `添加批注（${shortcutHint} 确认）…` : '针对这段内容写批注…'}
        value={comment} onChange={e => setComment(e.target.value)} />
      {fresh ? <button type="button" className="quote-confirm" aria-label="添加批注"
        title={`添加批注（${shortcutHint}）`} disabled={!valid} onClick={() => save()}><Check size={16} aria-hidden="true" /></button>
        : <footer><button className="quote-delete" type="button" aria-label="移除引用" title="移除引用" onClick={() => {
          const idx = quotes.indexOf(quote);
          if (idx >= 0) removeQuote(idx);
          close();
          focusInput();
        }}><Trash2 size={16} aria-hidden="true" /></button><button type="button" onClick={() => cancel(true)}>取消</button>
          <button type="button" className="primary-action" title={`保存（${shortcutHint}）`} onClick={() => save()}>保存<kbd className="quote-shortcut-hint" aria-hidden="true">{shortcutHint}</kbd></button></footer>}</>}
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
  const [undo, setUndo] = useState<UndoEntry>();
  const outsideDismissRef = useRef<(() => void) | null>(null);
  const editing = editor && editor.scope === props.scope && props.enabled && (editor.fresh || editor.history || quotes.includes(editor.quote));
  if (editor && !editing) edit(undefined);
  if (file && (file.scope !== props.scope || !props.enabled)) setFile(undefined);
  if (undo && (undo.scope !== props.scope || !props.enabled)) setUndo(undefined);
  const close = useCallback(() => { edit(undefined); setFile(undefined); }, []);
  const registerOutside = useCallback((fn: (() => void) | null) => { outsideDismissRef.current = fn; }, []);

  useEffect(() => {
    if (!editing && !file) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.quote-editor')) {
        if (editing && outsideDismissRef.current) outsideDismissRef.current();
        else close();
      }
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
    if (next.length >= quotes.length || next.length === 0) setUndo(undefined);
    setQuotes(next, positions);
  }

  function removeQuote(index: number) {
    const removed = quotes[index];
    if (!removed) return;
    const anchor = anchors?.find(a => a.quote === index + 1);
    const next = quotes.filter((_, i) => i !== index);
    const positions = next.flatMap((item, i) => {
      const old = quotes.indexOf(item);
      const pos = anchors?.find(a => a.quote === (old < 0 ? i : old) + 1);
      return pos ? [{ ...pos, quote: i + 1 }] : [];
    });
    setQuotes(next, positions);
    setUndo(removed.comment ? { scope: props.scope, quote: removed, index, anchor } : undefined);
  }

  function restoreRemoved() {
    if (!undo || undo.scope !== props.scope) return;
    const insertAt = Math.min(undo.index, quotes.length);
    const next = [...quotes.slice(0, insertAt), undo.quote, ...quotes.slice(insertAt)];
    const positions = next.flatMap((item, i) => {
      if (item === undo.quote) return undo.anchor ? [{ ...undo.anchor, quote: i + 1 }] : [];
      const old = quotes.indexOf(item);
      const pos = anchors?.find(a => a.quote === old + 1);
      return pos ? [{ ...pos, quote: i + 1 }] : [];
    });
    setQuotes(next, positions);
    setUndo(undefined);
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
      trigger.focus({ preventScroll: true });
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
      edit({ ...entry, scope, anchor, restore, ...(hit && { range: hit.ranges[0], ranges: hit.ranges }) });
    };
    if (anchor && !entry.fresh && quote.source.type === 'file' && props.openFile && !trigger.closest('dialog[open], .quote-marker')) {
      if (file?.scope === scope && file.path === quote.source.path) return;
      props.openFile();
      setFile({ path: quote.source.path, scope, ready: () => { setFile(undefined); show(); } });
    } else show();
  }

  const activeFile = file?.scope === props.scope && props.enabled ? file : undefined;
  const activeUndo = undo?.scope === props.scope && props.enabled ? undo : undefined;

  return <DraftContext.Provider value={{
    ...props,
    quotes,
    setQuotes: change,
    removeQuote,
    undo: activeUndo,
    restoreRemoved,
    dismissUndo: () => setUndo(undefined),
    edit: open,
    file: activeFile,
    pendingFile: activeFile?.path,
  }}>
    {children}
    {props.enabled && !editing && <SelectionActions key={props.scope} />}
    {props.enabled && anchors?.length ? <QuoteMarkers scope={props.scope} quotes={quotes} anchors={anchors}
      open={(index, trigger) => open({ quote: quotes[index]!, trigger, fresh: false })} /> : null}
    {editing && <QuoteEditor entry={editor} close={close} registerOutside={registerOutside} />}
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
    <Quote size={13} aria-hidden="true" /><span>引用</span>
  </button>;
}

function QuoteUndoBar() {
  const draft = useContext(DraftContext);
  if (!draft?.undo) return null;
  return <div className="quote-undo" role="status">
    <span>已移除 1 条批注</span>
    <button type="button" className="quote-undo-action" onClick={draft.restoreRemoved}>撤销</button>
    <button type="button" className="quote-undo-dismiss" aria-label="关闭移除提示" onClick={draft.dismissUndo}><X size={14} aria-hidden="true" /></button>
  </div>;
}

type ListProps = { clearResources: () => void; resourceCount: number; renderResources: (limit: number) => ReactNode };
export function QuoteReferenceList(props: ListProps) {
  const draft = useContext(DraftContext)!;
  if (!draft.quotes.length && !props.resourceCount) {
    return <>
      <QuoteUndoBar />
      {props.renderResources(Infinity)}
    </>;
  }
  return <>
    <QuoteUndoBar />
    <ReferenceItems key={draft.scope} {...props} />
  </>;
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
  const commentCount = quotes.filter(q => q.comment).length;
  const summary = total + ' 项引用' + (commentCount ? ' · ' + commentCount + ' 条批注' : '');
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
    const pending = quote.source.type === 'file' && draft.pendingFile === quote.source.path;
    const isComment = Boolean(quote.comment);
    return <div className={isComment ? 'quote-item quote-comment' : 'quote-item'} key={index} data-quote-pending={pending || undefined}>
      <button type="button" aria-label={'编辑引用 ' + (index + 1)} aria-busy={pending || undefined} className="quote-open" title={name + ' · ' + quote.text}
        disabled={!draft.enabled} onClick={e => {
          if (full) close();
          draft.edit({
            quote, trigger: full ? toggle.current! : e.currentTarget, fresh: false,
            review: full ? () => setExpanded(true) : undefined,
          });
        }}>
        <span className={isComment ? 'quote-index is-comment' : 'quote-index'} aria-hidden="true">{index + 1}</span>
        <span className="quote-copy">
          {full && <span className="quote-origin">{name}</span>}
          {!full && !isComment && <span className="quote-origin">{name}</span>}
          {isComment && <span className="quote-opinion">{full ? quote.comment : compactText(quote.comment!)}</span>}
          <span className="quote-snippet">{full ? quote.text : compactText(quote.text)}</span>
        </span>
        {full && <Pencil size={14} className="quote-edit-icon" aria-hidden="true" />}
      </button>
      <button type="button" className="quote-remove" disabled={!draft.enabled} aria-label={'移除引用 ' + (index + 1)} title="移除引用"
        onClick={() => {
          draft.removeQuote(index);
          if (total === 1) draft.focusInput();
          else (full ? panel : toggle).current?.focus({ preventScroll: true });
        }}>{full ? <Trash2 size={14} aria-hidden="true" /> : <X size={13} aria-hidden="true" />}</button>
    </div>;
  }
  const slots = Math.max(0, 2 - quotes.length);
  return <div className="quote-list" ref={root}>
    <div className="quote-items quote-rail" data-single={total === 1 && quotes.length === 1 || undefined} inert={expanded} aria-hidden={expanded}>
      {quotes.slice(0, 2).map((quote, i) => item(quote, i, false))}
      {slots > 0 && (expanded && resourceCount ? <span className="quote-placeholder">{resourceCount} 项资料</span> : renderResources(slots))}
    </div>
    <button type="button" ref={toggle} aria-expanded={expanded} className={hidden ? 'quote-summary has-hidden' : 'quote-summary'}
      aria-label={(expanded ? '收起' : '查看全部') + ' · ' + summary} title={summary}
      onClick={() => expanded ? close() : setExpanded(true)}>
      <span>{hidden ? '+' + hidden : total + ' 项'}</span>
      <ChevronUp size={13} className="quote-summary-chevron" aria-hidden="true" />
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
      <header>{summary}<button type="button" aria-label="关闭审阅" onClick={() => { close(); toggle.current?.focus(); }}><X size={16} aria-hidden="true" /></button></header>
      <div className="quote-items quote-details">
        {quotes.map((quote, i) => item(quote, i, true))}
        {renderResources(Infinity)}
      </div>
      <footer>
        {confirmClear && <button type="button" onClick={() => setConfirmClear(false)}>取消</button>}
        <button type="button" className={confirmClear ? 'danger-action' : 'quote-clear'} disabled={!draft.enabled} onClick={() => {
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
  const [failure, setFailure] = useState<{ quote: QuoteReference; reason: string }>();
  if (!quotes?.length) return <>{children}</>;
  const count = quotes.length + resourceCount;
  const comments = quotes.filter(q => q.comment);
  const preview = comments.at(-1)?.comment || quotes.at(-1)!.text;
  const summary = count + ' 项引用' + (comments.length ? ' · ' + comments.length + ' 条批注' : '');
  return <details className="quote-history">
    <summary aria-label={summary}>
      {comments.length ? <MessageSquareText size={14} aria-hidden="true" /> : <Quote size={14} aria-hidden="true" />}
      <span className="history-preview">{preview}</span>
      {count > 1 && <span className="history-count">{count} 项引用</span>}
      <span className="history-caption">{summary}</span>
      <ChevronDown className="history-chevron" size={14} aria-hidden="true" />
    </summary>
    {quotes.map((quote, index) => {
      const anchor = anchors?.find(a => a.quote === index + 1);
      const sourceName = label(quote.source);
      const pending = quote.source.type === 'file' && draft?.pendingFile === quote.source.path;
      return <div key={index} className="history-entry" data-quote-pending={pending || undefined}>
        {quote.source.type !== 'message' && <small>{sourceName}</small>}
        {draft?.enabled && anchor ?
          <div className="quote-excerpt quote-jump" {...quoteSource(quote.source)} role="button" tabIndex={0}
            aria-busy={pending || undefined}
            aria-label={'查看历史引用 ' + (index + 1)} title={'定位原文 · ' + sourceName}
            onKeyDown={e => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              if (!e.repeat) e.currentTarget.click();
            }}
            onClick={e => {
              const selection = window.getSelection();
              if (e.detail && selection && !selection.isCollapsed && selection.containsNode(e.currentTarget, true)) return;
              setFailure(undefined);
              draft.edit({
                quote, trigger: e.currentTarget, fresh: false, anchor,
                history: reason => setFailure({ quote, reason }),
              });
            }}>{quote.text}</div>
          : <div className="quote-excerpt" title={sourceName} {...quoteSource(quote.source)}>{quote.text}</div>}
        {failure?.quote === quote && <small role="status">{failure.reason}</small>}
        {quote.comment && <div className="history-comment" {...quoteSource({ type: 'message', role: 'user' })}>{quote.comment}</div>}
      </div>;
    })}
    {children}
  </details>;
}
