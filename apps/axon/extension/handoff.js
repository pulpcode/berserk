/* global chrome */
(() => {
  const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
  const panel = location.protocol === 'chrome-extension:';

  if (panel) {
    const frame = document.querySelector('iframe');
    let opening = false;
    window.addEventListener('message', async event => {
      const request = event.data;
      if (event.source !== frame.contentWindow || event.origin !== origin ||
          request?.type !== 'axon-expand' || opening || !navigator.userActivation.isActive) return;
      opening = true;
      let status = 'failed';
      try {
        // Opening the workbench can destroy this panel before the new tab is ready.
        const { id: windowId } = await chrome.windows.getCurrent();
        status = await chrome.runtime.sendMessage({ type: 'expand-workbench', windowId, request });
      } catch {
        // The target may have been closed during handoff.
      } finally {
        opening = false;
        frame.contentWindow.postMessage({ type: 'axon-expanded', id: request.id, status }, origin);
      }
    });
  } else if (window === top && location.origin === origin) {
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('background.js') || message.type !== 'axon-handoff') return;
      const { id } = message;
      // Delivery waits for the workbench's browser ping (up to 5s).
      const timeout = setTimeout(() => finish(null), typeof message.draft === 'string' ? 6000 : 700);
      function finish(status) {
        clearTimeout(timeout);
        window.removeEventListener('message', receive);
        respond(status);
      }
      function receive(event) {
        if (event.source === window && event.origin === origin &&
            event.data?.type === 'axon-handoff-result' && event.data.id === id) finish(event.data.status);
      }
      window.addEventListener('message', receive);
      window.postMessage(message, origin);
      return true;
    });
  }
})();
