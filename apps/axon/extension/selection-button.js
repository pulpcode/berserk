/* global chrome */
// Runs in the extension's isolated world, only in the granted top-level document.
export function selectionButton(enabled) {
  const key = Symbol.for('axon.selection.dispose');
  globalThis[key]?.();
  if (!enabled) return;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483647!important;';
  const button = document.createElement('button');
  host.dataset.axonSelection = '';
  button.textContent = '询问 Axon';
  button.style.cssText = 'display:block;white-space:nowrap;border:1px solid #ffffff55;border-radius:18px;background:#0e7490;color:white;font:600 14px/20px system-ui,-apple-system,sans-serif;padding:6px 14px;cursor:pointer;box-shadow:0 3px 12px rgb(15 23 42 / .22)';
  host.attachShadow({ mode: 'closed' }).append(button);
  const hide = () => host.remove();
  globalThis[key] = () => {
    hide();
    controller.abort();
    delete globalThis[key];
  };
  function selection() {
    const s = getSelection();
    if (!s || s.isCollapsed || s.rangeCount !== 1 || document.designMode === 'on') return;
    const blocked = 'input,textarea,select,[contenteditable],[role=textbox],[inert]';
    if (document.activeElement?.closest(blocked)) return;
    const range = s.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const parent = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!parent || parent.closest(blocked)) return;
    for (const el of parent.querySelectorAll(blocked)) if (range.intersectsNode(el)) return;
    return range;
  }
  function show() {
    hide();
    const range = selection();
    if (!range) return;
    const rect = range.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    document.documentElement.append(host);
    const beside = rect.right + host.offsetWidth + 16 <= innerWidth;
    const x = beside ? rect.right + 8 : Math.max(6, Math.min(innerWidth - host.offsetWidth - 6, rect.right - host.offsetWidth));
    const y = rect.top > host.offsetHeight + 12 ? rect.top - host.offsetHeight - 7 : rect.bottom + 7;
    host.style.setProperty('left', x + 'px', 'important');
    const top = beside ? rect.top + (rect.height - host.offsetHeight) / 2 : y;
    host.style.setProperty('top', Math.max(6, Math.min(top, innerHeight - host.offsetHeight - 6)) + 'px', 'important');
  }
  button.onmousedown = event => event.preventDefault();
  button.onclick = event => {
    if (!event.isTrusted || !chrome.runtime?.id) return;
    const text = selection()?.toString().trim();
    hide();
    if (text) void chrome.runtime.sendMessage({ type: 'axon-selection-click', text: text.slice(0, 8001) });
  };
  document.addEventListener('mouseup', event => {
    if (event.isTrusted && event.button === 0 && event.target !== host) show();
  }, options);
  document.addEventListener('keyup', event => {
    if (event.isTrusted && event.key === 'Shift') show();
  }, options);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, options);
  document.addEventListener('selectionchange', () => { if (getSelection()?.isCollapsed) hide(); }, options);
  window.addEventListener('pagehide', globalThis[key], options);
  for (const name of ['scroll', 'resize', 'contextmenu']) window.addEventListener(name, hide, options);
}
