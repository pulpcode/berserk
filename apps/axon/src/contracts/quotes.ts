export interface QuoteReference {
  source: { type: 'message'; role: 'user' | 'assistant'; messageId?: string }
    | { type: 'file'; path: string }
    | { type: 'web'; host: string }
    | { type: 'tool' | 'subagent' | 'result'; title: string };
  text: string;
  comment?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function only(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every(key => keys.includes(key));
}
function visible(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function hasWebQuote(quotes?: QuoteReference[]) {
  return Boolean(quotes?.some(quote => quote.source.type === 'web'));
}

function validSource(source: unknown): source is QuoteReference['source'] {
  if (!record(source)) return false;
  switch (source.type) {
    case 'message':
      return only(source, ['type', 'role', 'messageId']) && (source.role === 'assistant' || source.role === 'user')
        && (source.messageId === undefined || visible(source.messageId));
    case 'web':
      if (!only(source, ['type', 'host']) || !visible(source.host) || source.host.length > 260) return false;
      // Selection offers contain URL.host only, never credentials, path or query.
      try {
        return ['http:', 'https:'].some(protocol => new URL(protocol + '//' + source.host).host === source.host);
      } catch { return false; }
    case 'file':
      return only(source, ['type', 'path']) && visible(source.path) && !/^[a-z]:/i.test(source.path)
        && !source.path.includes('\\') && !source.path.includes(String.fromCharCode(0))
        && source.path.split('/').every(part => part && part !== '.' && part !== '..');
    case 'tool':
    case 'subagent':
    case 'result':
      return only(source, ['type', 'title']) && visible(source.title);
    default:
      return false;
  }
}

export function validQuotes(value: unknown): value is QuoteReference[] {
  return Array.isArray(value) && value.length > 0 && value.every(item =>
    record(item) && only(item, ['source', 'text', 'comment']) && validSource(item.source)
    && visible(item.text) && (item.source.type !== 'web' || item.text.length <= 8000) && (item.comment === undefined || visible(item.comment)));
}

/** The selection record carries the evidence. Only the user prompt carries instructions. */
export function quotePrompt(text: string, quotes?: QuoteReference[]): string {
  const comments = quotes?.flatMap(({ comment }, index) => comment?.trim() ? [{ quote: index + 1, comment: comment.trim() }] : []);
  if (!comments?.length) return text;
  return '用户逐条批注与正文（quote 为本次引文编号）：' + JSON.stringify({ comments, text });
}

// One-based position in the ordered quote list. Metadata has no authority.
export interface QuoteAnchor {
  quote: number;
  block: number;
  start: number;
  end: number;
  digest: string;
  presentationId?: string;
  whole?: true;
}

export function validQuoteAnchors(value: unknown, quotes?: QuoteReference[]): value is QuoteAnchor[] {
  if (!quotes || !Array.isArray(value) || !value.length || value.length > quotes.length) return false;
  const seen = new Set<number>();
  const offset = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return value.every(item => {
    if (!record(item) || !only(item, ['quote','block','start','end','digest','presentationId','whole'])
      || !offset(item.quote) || seen.has(item.quote) || !offset(item.block) || !offset(item.start)
      || !offset(item.end) || item.end <= item.start || typeof item.digest !== 'string'
      || !/^[a-f0-9]{16}$/.test(item.digest)) return false;
    const ref = quotes[item.quote - 1];
    if (!ref || item.whole === undefined && item.end - item.start !== ref.text.length) return false;
    seen.add(item.quote);
    if (ref.source.type === 'file') return item.block === 0 && item.presentationId === undefined && item.whole === undefined;
    return ref.source.type === 'message' && !!ref.source.messageId && ref.source.messageId !== 'sending-user'
      && (item.whole === undefined || item.whole === true && !item.block && !item.start)
      && (item.presentationId === undefined || ref.source.role === 'assistant' && visible(item.presentationId) && item.presentationId.length <= 200);
  });
}
