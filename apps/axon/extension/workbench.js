/* global chrome */
const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
const panel = location.protocol === 'chrome-extension:';
let shownHandle;
let turn;
const client = panel ? document.querySelector('iframe').contentWindow : window;
if (panel || location.origin === origin) window.addEventListener('message', async event => {
  const data = event.data;
  if (event.source !== client || event.origin !== origin || data?.type !== 'axon-browser-request'
      || typeof data.id !== 'string' || !['ping', 'pick', 'read', 'revoke', 'restore', 'bind', 'revoke-control', 'arm', 'control', 'observe', 'disarm'].includes(data.action)) return;
  const { id, action, viewId, sessionId, handle } = data;
  if (['arm', 'control', 'observe', 'disarm'].includes(action)) {
    const key = JSON.stringify([viewId, sessionId, handle, data.browserReadId]);
    const reply = (status, persistent) => client.postMessage({type:'axon-browser-response', id, status, persistent}, origin);
    if (action === 'arm' && handle && typeof data.browserReadId === 'string') {
      turn?.close();
      const port = chrome.runtime.connect({name:'browser-control'});
      let prompt;
      function clearPrompt() {
        if (!prompt) return;
        prompt.remove();
        prompt = undefined;
        if (panel) client.postMessage({type:'axon-control-visible', handle, visible:false}, origin);
      }
      function close() {
        clearPrompt();
        port.disconnect();
        if (turn?.port === port) turn = undefined;
      }
      turn = { key, port, close };
      let armed = false;
      port.onDisconnect.addListener(() => {
        clearPrompt();
        if (!armed) reply('unavailable');
        if (turn?.port === port) turn = undefined;
      });
      port.onMessage.addListener(message => {
        if (turn?.port !== port) return;
        if (message.status === 'revoked') {
          client.postMessage({type:'axon-control-revoked', handle}, origin);
        }
        if (message.status === 'height' && prompt) prompt.style.height = message.height + 'px';
        if (message.status === 'prompt' && !prompt) {
          const host = panel ? document.body : document.querySelector('[data-axon-control="' + CSS.escape(handle) + '"]');
          if (!host || !message.url.startsWith(chrome.runtime.getURL('control.html#'))) {
            // A workbench loaded before an extension update may lack the slot.
            turn.unavailable();
            return close();
          }
          prompt = document.createElement('iframe');
          prompt.id = 'operation';
          prompt.title = '网页操作许可';
          prompt.src = message.url;
          host.append(prompt);
          if (panel) client.postMessage({type:'axon-control-visible', handle, visible:true}, origin);
        }
        if (message.status === 'armed') {
          armed = true;
          reply('ok');
        }
      });
      port.postMessage({ type:'bridge', action, viewId, sessionId, handle, browserReadId:data.browserReadId });
    } else if (key !== turn?.key) reply('unavailable');
    else if (action === 'disarm') {
      turn.close();
      reply('ok');
    } else if (turn.started || document.hidden || (action === 'control' && !navigator.userActivation.isActive)) reply('unavailable');
    else {
      turn.started = true;
      const { port } = turn;
      turn.unavailable = () => reply('unavailable');
      port.onDisconnect.addListener(turn.unavailable);
      port.onMessage.addListener(message => {
        if (message.status === 'connected') reply('ok', message.persistent);
        if (message.status === 'deny' || message.status === 'timeout') reply(message.status);
      });
      port.postMessage({ action:'control', automatic:action === 'observe' });
    }
    return;
  }
  if (action === 'pick' && !panel && !navigator.userActivation.isActive) {
    client.postMessage({ type: 'axon-browser-response', id, status: 'unavailable' }, origin);
    return;
  }
  const url = client === window ? location.href : undefined;
  let result;
  try {
    const request = { type: 'bridge', action, viewId, sessionId, handle, page: data.page };
    result = panel && action === 'bind' ? await window.entryConsent(request, handle) : await chrome.runtime.sendMessage(request);
    if (panel && action === 'pick' && result?.status === 'ok') {
      result = await confirmPage(request, result.label);
    }
  } catch {
    result = undefined;
    // Invalidated extension or background restart. Never replay a request.
  }
  if (sessionId && result?.status === 'ok' && ['pick', 'ping', 'bind', 'revoke'].includes(action)) {
    shownHandle = result.handle;
  }
  if (!url || url === location.href) {
    client.postMessage({ type: 'axon-browser-response', id, ...(result || { status: 'unavailable' }) }, origin);
  }
});

// Chrome and Axon consent stay in the trusted extension, not the remote iframe.
async function confirmPage(request, label) {
  const dialog = document.querySelector('dialog');
  const tabId = Number(new URL(location.href).searchParams.get('tab'));
  const tab = tabId ? await chrome.tabs.get(tabId) :
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (document.querySelector('dialog[open]')) return;
  if (!tab?.active || tab.incognito || tab.pendingUrl || !/^https?:/.test(tab.url || '') ||
      new URL(tab.url).origin === origin || new URL(tab.url).hostname === 'chromewebstore.google.com') {
    document.getElementById('page-error').showModal();
    return;
  }
  const site = new URL(tab.url);
  const title = tab.title?.trim().replace(/https?:\/\/\S+/gi, '[链接]').slice(0, 256) || '未命名网页';
  dialog.querySelector('#target').textContent = title + ' · ' + site.host;
  dialog.querySelector('#receiver').textContent = '共享给 ' + label;
  const selection = dialog.querySelector('#selection');
  const confirm = dialog.querySelector('#confirm');
  const cancel = dialog.querySelector('#cancel');
  const status = dialog.querySelector('[role=status]');
  selection.checked = confirm.disabled = cancel.disabled = false;
  status.textContent = '';
  dialog.showModal();
  return new Promise(resolve => {
    let result = { status: 'cancelled' };
    const invalidate = (id, change) => {
      if (id === tab.id && (change.url || change.status === 'loading')) dialog.close();
    };
    chrome.tabs.onUpdated.addListener(invalidate);
    const timer = setTimeout(() => dialog.close(), 100000);
    dialog.onclose = () => {
      chrome.tabs.onUpdated.removeListener(invalidate);
      clearTimeout(timer);
      resolve(result);
    };
    dialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
    cancel.onclick = () => dialog.close();
    confirm.onclick = async () => {
      confirm.disabled = cancel.disabled = true;
      const page = { tabId: tab.id, url: tab.url, title, scope: selection.checked ? 'selection' : 'document' };
      try {
        const allowed = await chrome.permissions.request({ origins: [site.protocol + '//' + site.hostname + '/*'] });
        if (!dialog.open) return;
        if (!allowed) {
          status.textContent = '未获站点权限，请重试或取消。';
          return;
        }
        const reply = await chrome.runtime.sendMessage({ ...request, action: 'confirm', page });
        if (reply?.status === 'reselect') {
          status.textContent = '请先选择网页文字，或取消勾选。';
          return;
        }
        result = reply;
        dialog.close();
      } catch {
        status.textContent = '无法读取此页面，请检查站点访问权限。';
      } finally {
        confirm.disabled = cancel.disabled = false;
      }
    };
  });
}

if (panel) chrome.storage.session.onChanged.addListener(changes => {
  for (const [key, change] of Object.entries(changes)) {
    const handle = change.oldValue?.handle;
    if (key.startsWith('page:') && handle && shownHandle === handle && change.newValue?.handle !== handle) {
      shownHandle = undefined;
      client.postMessage({ type: 'axon-browser-invalidated', handle }, origin);
    }
  }
});

// Content scripts cannot access storage.session. Only invalidate the displayed handle.
if (!panel && location.origin === origin) chrome.runtime.onMessage.addListener(message => {
  if (message.type !== 'axon-page-removed' || !shownHandle || message.handle !== shownHandle) return;
  client.postMessage({ type: 'axon-browser-invalidated', handle: shownHandle }, origin);
  shownHandle = undefined;
});
