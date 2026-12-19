// Serialized by chrome.scripting.executeScript. Keep every dependency in this function.
// The caller owns browser permissions, document identity and session authorization.
export function extractPage({ scope, expectedSelection, page = 1 } = {}) {
  if (scope !== 'document' && scope !== 'selection') return { error: 'INVALID_SCOPE' };
  if (!Number.isInteger(page) || page < 1 || page > 8 || (scope === 'selection' && page !== 1)) {
    return { error: 'INVALID_PAGE' };
  }
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(JSON.stringify(value)).byteLength;
  const limit = 32 * 1024;
  const source = {
    title: document.title.trim().replace(/https?:\/\/\S+/gi, '[链接]').slice(0, 256),
    host: location.hostname,
    capturedAt: new Date().toISOString(),
  };
  const blocks = [];
  const coverage = { rowsRead: 0, partial: false, reason: '' };
  const result = { source, scope, blocks, coverage };
  // Reserve space for the final coverage message and row count.
  const budget = limit - bytes(result) - 512;
  let remaining = budget;
  let current = 1;
  let stopped = false;
  // Walk the same boundaries on demand. No other segment leaves the document.
  function advance() {
    if (current === page) {
      if (scope === 'document' && page < 8) {
        coverage.nextPage = page + 1;
        notes.add('可继续读取');
      } else notes.add('已达读取上限');
      stopped = true;
      return false;
    }
    current++;
    blocks.length = 0;
    coverage.rowsRead = 0;
    remaining = budget;
    return true;
  }
  const notes = new Set();
  const excluded = 'script,style,template,noscript,svg,canvas,iframe,object,embed,input,textarea,select,button,[contenteditable],[role="textbox"]';
  const visibility = new WeakMap();
  function visibleElement(el) {
    const style = getComputedStyle(el);
    return !el.matches('[hidden],[inert],[aria-hidden="true"]') && style.display !== 'none' && style.visibility === 'visible'
      && style.opacity !== '0' && style.contentVisibility !== 'hidden'
      && !(el.parentElement?.matches('details:not([open])') && el.tagName !== 'SUMMARY')
      && readable(el.parentElement);
  }
  function readable(el) {
    if (!el) return true;
    if (visibility.has(el)) return visibility.get(el);
    const visible = visibleElement(el);
    if (visible && scope === 'document' && el.tagName === 'CANVAS'
        && el.offsetWidth && el.offsetHeight) {
      notes.add('画布内容未读取');
    }
    const ok = visible && !el.matches(excluded);
    visibility.set(el, ok);
    return ok;
  }
  // Text directly inside a collapsed details inherits its visible parent style.
  function readableText(node) {
    return !node.parentElement.matches('details:not([open])') && readable(node.parentElement);
  }
  function addText(text, type = 'paragraph', level) {
    text = text.trim();
    if (!text || stopped) return;
    const block = { type, text: '' };
    if (level) block.level = level;
    const overhead = bytes(block) + 1;
    if (text.length <= remaining) {
      const cost = bytes({ ...block, text }) + 1;
      if (cost <= remaining) {
        blocks.push({ ...block, text });
        remaining -= cost;
        return;
      }
    }
    // Split on code point boundaries, counting JSON escaping as well as UTF-8.
    for (const char of text) {
      const code = char.codePointAt(0);
      const size = code < 32 || (code >= 0xd800 && code <= 0xdfff) ? bytes(char) - 2
        : code === 34 || code === 92 ? 2 : code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      if (remaining < size + (block.text ? 0 : overhead)) {
        if (block.text) blocks.push({ ...block });
        notes.add('正文超过字节限制');
        if (!advance()) return;
        block.text = '';
      }
      if (!block.text) remaining -= overhead;
      block.text += char;
      remaining -= size;
    }
    if (block.text) blocks.push(block);
  }

  if (scope === 'selection') {
    const selection = document.getSelection();
    if (!expectedSelection || selection?.rangeCount !== 1 || selection.isCollapsed
        || selection.toString() !== expectedSelection || !readable(document.activeElement)) {
      return { error: 'RESELECT_TEXT' };
    }
    const range = selection.getRangeAt(0);
    const root = range.commonAncestorContainer;
    const element = root.nodeType === Node.TEXT_NODE ? root.parentElement : root;
    if (!(element instanceof Element) || !readable(element)) return { error: 'RESELECT_TEXT' };
    for (const child of element.querySelectorAll('*')) {
      if (range.intersectsNode(child) && !readable(child)) return { error: 'RESELECT_TEXT' };
    }
    addText(expectedSelection);
  } else {
    function cellText(cell) {
      const walker = cell.ownerDocument.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) {
        if (readableText(walker.currentNode)) parts.push(walker.currentNode.textContent);
      }
      return parts.join('').trim();
    }

    function readTable(table) {
      if (table.hasAttribute('aria-rowcount') || table.querySelector('[aria-rowindex]')) notes.add('仅含已加载行');
      const incomplete = () => notes.add('复杂表格未完整提取');
      const rows = Array.from(table.rows);
      const headers = [];
      const spans = [];
      let width;
      let body = false;
      let block;
      let overhead;
      let group;
      for (const [i, row] of rows.entries()) {
        if (stopped) return;
        if (group !== row.parentElement) {
          spans.length = 0;
          group = row.parentElement;
        }
        if (!readable(row)) continue;
        const cells = Array.from(row.cells);
        const heading = group.tagName === 'THEAD' ||
          (!body && cells.length && cells.every(cell => cell.tagName === 'TH' && cell.scope !== 'row'));
        if (heading && body) return incomplete();
        // Reserve occupied columns for spanning cells. Bound expansion on untrusted markup.
        const grid = spans.map(span => span?.end > i ? span : undefined);
        let col = 0;
        for (const cell of cells) {
          if (cell.querySelector('table,iframe,canvas')) return incomplete();
          while (grid[col]) col++;
          const end = col + cell.colSpan;
          if (end > 256) return incomplete();
          const span = { text: cellText(cell), start: i, end: cell.rowSpan ? i + cell.rowSpan : Infinity };
          for (; col < end; col++) {
            if (grid[col]) return incomplete();
            grid[col] = spans[col] = span;
          }
        }
        while (grid.length && !grid.at(-1)) grid.pop();
        if (!grid.length) continue;
        width ??= grid.length;
        if (width !== grid.length) return incomplete();
        const values = [];
        let size = 0;
        for (let j = 0; j < width; j++) {
          const span = grid[j];
          if (!span) return incomplete();
          size += span.text.length;
          if (size > budget) break;
          values.push(span.text);
          if (heading && span.start === i) {
            headers[j] = [headers[j], span.text].filter(Boolean).join(' / ');
          }
        }
        if (heading) {
          if (size > budget || bytes(headers) > budget) return notes.add('表头超过字节限制');
          continue;
        }
        body = true;
        overhead ??= bytes({type:'table', headers, rows:[]}) + 1;
        if (overhead > budget) return notes.add('表头超过字节限制');
        const cost = size > budget ? Infinity : bytes(values) + 1;
        if (cost + overhead > budget) {
          notes.add('超限行已跳过');
          continue;
        }
        if (cost + (block ? 0 : overhead) > remaining) {
          if (!advance()) return;
          block = undefined;
        }
        if (!block) {
          block = {type:'table', headers, rows:[]};
          blocks.push(block);
          remaining -= overhead;
        }
        block.rows.push(values);
        coverage.rowsRead++;
        remaining -= cost;
      }
    }

    let frames = 0;
    function visit(doc, depth) {
      const main = Array.from(doc.querySelectorAll('main,article')).find(readable) || doc.body;
      if (!main || !readable(main)) return false;
      const walker = doc.createTreeWalker(main, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (stopped) return NodeFilter.FILTER_REJECT;
          if (node.nodeType === Node.TEXT_NODE) {
            return readableText(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          }
          if (node.tagName === 'IFRAME') {
            if (!visibleElement(node) || !node.offsetWidth || !node.offsetHeight) {
              return NodeFilter.FILTER_REJECT;
            }
            flush();
            // contentDocument enforces the browser's origin boundary, including sandboxed frames.
            if (stopped) return NodeFilter.FILTER_REJECT;
            const child = node.contentDocument;
            if (!child?.body || child.readyState === 'loading' || depth >= 3 || ++frames > 16) {
              notes.add('嵌入页面未读取');
            } else {
              addText('【嵌入页面开始】');
              if (!visit(child, depth + 1)) notes.add('嵌入页面未读取');
              addText('【嵌入页面结束】');
            }
            return NodeFilter.FILTER_REJECT;
          }
          if (!readable(node)) return NodeFilter.FILTER_REJECT;
          if (node.tagName === 'BR') pending += '\n';
          if (node.tagName === 'TABLE') {
            flush();
            readTable(node);
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        },
      });
      let group;
      let pending = '';
      function flush() {
        const level = /^H[1-6]$/.test(group?.tagName) ? Number(group.tagName[1]) : undefined;
        addText(pending, level ? 'heading' : group?.tagName === 'LI' ? 'item' : 'paragraph', level);
        pending = '';
      }
      while (!stopped && walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement.closest('h1,h2,h3,h4,h5,h6,p,li,div,section,article,main,pre,blockquote');
        if (parent !== group) flush();
        group = parent;
        pending += node.textContent;
      }
      flush();
      return true;
    }
    if (!visit(document, 0) || current !== page) return { error: 'NO_READABLE_CONTENT' };
    if (page > 1) {
      coverage.page = page;
      notes.add('续读段，未包含前文');
    }
  }
  coverage.partial = notes.size > 0;
  coverage.reason = [...notes].join('；');
  if (!blocks.length && !coverage.partial) return { error: 'NO_READABLE_CONTENT' };
  return result;
}
