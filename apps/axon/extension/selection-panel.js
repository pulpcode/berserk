/* global chrome */
// Register before the iframe is created. Only Axon can announce its readiness.
(() => {
  const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
  let scope, viewId, win;
  window.addEventListener('message', event => {
    if (event.origin !== origin || event.source !== document.querySelector('iframe')?.contentWindow) return;
    if (event.data?.type === 'axon-entry-choice') {
      // No composer is mounted while choosing a conversation. Leave the quote pending.
      scope = viewId = undefined;
      return;
    }
    if (event.data?.type !== 'axon-selection-listen') return;
    scope = event.data.scope;
    viewId = event.data.viewId;
    void deliver();
  });
  async function deliver() {
    // Hidden tab-specific panels share this window and also receive runtime messages.
    if (win === undefined || !scope || document.visibilityState !== 'visible') return;
    const target = scope;
    const item = await chrome.runtime.sendMessage({ type: 'axon-selection-take', windowId: win, viewId });
    if (!item || target !== scope || document.visibilityState !== 'visible') return;
    document.querySelector('iframe')?.contentWindow?.postMessage({
      type: 'axon-web-selection', scope, domain: item.domain, text: item.text,
    }, origin);
  }
  document.addEventListener('visibilitychange', () => { void deliver(); });
  chrome.runtime.onMessage.addListener(message => {
    if (message.type === 'axon-selection-ready' && message.windowId === win) void deliver();
  });
  chrome.windows.getCurrent().then(current => {
    win = current.id;
    void deliver();
  });
})();
