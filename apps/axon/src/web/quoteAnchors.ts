import type { QuoteAnchor, QuoteReference } from '../contracts/index';

export const sourceSelector = '[data-quote-source]';
export const excluded = 'button,input,textarea,select,summary,[role="button"],[contenteditable],[hidden],[aria-hidden="true"],[data-quote-exclude]';
export type Position = Omit<QuoteAnchor, 'quote'>;
export type Hit = { element: HTMLElement; ranges: Range[] };

// A change detector only. Always verify the actual selected text as well.
export function fingerprint(text: string) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return [a,b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

function blockText(element: HTMLElement) {
  return JSON.stringify([element.dataset.quoteBlock, element.dataset.fileDigest, element.textContent]);
}

function bodies(root: Element, quote: QuoteReference, presentationId?: string) {
  const source = quote.source;
  const selector = source.type === 'message' && source.messageId
    ? 'article[data-work-message-id="' + CSS.escape(source.messageId) + '"] > .message-content > ' + sourceSelector
      + (presentationId ? ', [data-presentation-id="' + CSS.escape(presentationId) + '"]' + sourceSelector : '')
    : '.file-preview ' + sourceSelector;
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(node => {
    if (node.closest('.quote-history')) return false;
    const item = JSON.parse(node.dataset.quoteSource!) as QuoteReference['source'];
    if (source.type === 'file') return item.type === 'file' && item.path === source.path &&
      (!root.querySelector('dialog[open] .file-preview') || !!node.closest('dialog[open]'));
    if (item.type !== 'message' || source.type !== 'message' || item.role !== source.role || !source.messageId) return false;
    if (!presentationId) return source.messageId === item.messageId;
    return presentationId === node.dataset.presentationId &&
      (source.messageId === presentationId || source.messageId === item.messageId);
  });
}

function rangeAt(element: HTMLElement, start: number, end: number) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.textContent!.length;
    if (start >= offset && start < next) range.setStart(node, start - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      if (Array.from(element.querySelectorAll(excluded + ',' + sourceSelector)).some(el => range.intersectsNode(el))) return;
      return range;
    }
    offset = next;
  }
}

export function capture(element: HTMLElement, quote: QuoteReference, range?: Range): Position | undefined {
  const root = element.closest('dialog[open], [data-quote-scope]');
  if (!root || element.closest('.quote-history')) return;
  const { source, text } = quote;
  if (source.type !== 'file' && (source.type !== 'message' || !source.messageId || source.messageId === 'sending-user')) return;
  const presentationId = element.dataset.presentationId;
  const list = bodies(root, quote, presentationId);
  const block = list.indexOf(element);
  if (block < 0 || new Set(list.map(node => node.dataset.quoteBlock)).size !== list.length) return;
  const id = presentationId ? { presentationId } : {};
  if (!range) return { ...id, block: 0, start: 0, end: text.length, whole: true, digest: fingerprint(text) };
  const prefix = document.createRange();
  prefix.selectNodeContents(element);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  const end = start + text.length;
  // Selection.toString() can omit the final newline of a rendered code block.
  const raw = range.toString();
  if (!raw.startsWith(text) || raw.slice(text.length).trim() || rangeAt(element, start, end)?.toString() !== text) return;
  return { ...id, block, start, end, digest: fingerprint(blockText(element)) };
}

export function locate(root: Element, quote: QuoteReference, anchor: Position): Hit | undefined {
  const list = bodies(root, quote, anchor.presentationId);
  // Multiple rendered copies cannot establish a unique owner.
  if (new Set(list.map(node => node.dataset.quoteBlock)).size !== list.length) return;
  const element = list[anchor.block];
  if (!element) return;
  if (anchor.whole) {
    const text = list.map(node => node.innerText).join('\n');
    if (text !== quote.text || fingerprint(text) !== anchor.digest || anchor.end !== text.length) return;
    const ranges = list.map(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range;
    });
    return { element, ranges };
  }
  if (fingerprint(blockText(element)) !== anchor.digest) return;
  const range = rangeAt(element, anchor.start, anchor.end);
  if (range?.toString() === quote.text) return { element, ranges: [range] };
}

export const scrollSelector = '.conversation-scroll, .chat-drawer-body, .file-preview-modal-body';

export function reveal(hit: Hit) {
  const group = hit.element.closest<HTMLElement>('[data-turn-process-request]');
  if (group?.hidden) {
    const turn = CSS.escape(group.dataset.turnProcessRequest!);
    group.closest('.chat-presentation')?.querySelector<HTMLButtonElement>('[data-turn-control="' + turn + '"]')?.click();
  }
  const details = hit.element.closest('details.process-group');
  if (details && !details.hasAttribute('open')) details.querySelector('summary')?.click();
  const scroller = hit.element.closest(scrollSelector);
  hit.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const rect = hit.ranges[0]?.getBoundingClientRect();
  if (rect && scroller) {
    const box = scroller.getBoundingClientRect();
    scroller.scrollTop += rect.top - box.top - box.height / 2 + Math.min(rect.height, box.height / 2) / 2;
  }
}
