/* global chrome */
(() => {
  const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
  const panel = location.protocol === 'chrome-extension:';
  const uuid = /^[a-f0-9-]{36}$/;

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
        status = await expand(request);
      } catch {
        // The target may have been closed during handoff.
      } finally {
        opening = false;
        frame.contentWindow.postMessage({ type: 'axon-expanded', id: request.id, status }, origin);
      }
    });
  } else if (window === top && location.origin === origin) {
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (sender.url?.replace(/\?tab=\d+$/, '') !== chrome.runtime.getURL('sidepanel.html') || message.type !== 'axon-handoff') return;
      const id = crypto.randomUUID();
      const timeout = setTimeout(() => finish(null), 700);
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
      window.postMessage({ ...message, id }, origin);
      return true;
    });
  }

  async function expand({ sessionId, workspaceId, viewId, draft }) {
    if ((sessionId && !uuid.test(sessionId)) || typeof workspaceId !== 'string' ||
        typeof draft !== 'string' || draft.length > 16000 || !viewId) return 'failed';
    const win = await chrome.windows.getCurrent();
    const url = new URL(origin);
    if (sessionId) url.searchParams.set('session', sessionId);
    else {
      url.searchParams.set('new', '');
      url.searchParams.set('workspace', workspaceId);
    }
    const probe = (tab, text) => chrome.tabs.sendMessage(tab.id, {
      type: 'axon-handoff', sessionId, workspaceId, viewId, draft: text,
    }, {frameId: 0}).catch(() => null);
    let target;
    if (sessionId) {
      const tabs = (await chrome.tabs.query({ url: url.protocol + '//' + url.hostname + '/*' }))
        .filter(tab => tab.url && new URL(tab.url).origin === origin && !tab.incognito && !tab.discarded)
        .sort((a, b) => Number(b.windowId === win.id) - Number(a.windowId === win.id));
      const results = await Promise.all(tabs.map(tab => probe(tab)));
      target = tabs.find((_, i) => results[i] === 'ready');
    }
    if (!target) {
      target = await chrome.tabs.create({ windowId: win.id, url: url.href, active: false });
      const deadline = Date.now() + 8000;
      while (await probe(target) !== 'ready') {
        if (Date.now() >= deadline) return 'failed';
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    const status = await probe(target, draft);
    if (status !== 'ready') return status || 'failed';
    await chrome.tabs.update(target.id, {active: true});
    if (target.windowId !== win.id) await chrome.windows.update(target.windowId, {focused: true});
    return 'ok';
  }
})();
