import './selection.js';
import { connect, controlling, navigating, forget, handshake, permitted } from './control.js';
/* global chrome */
import { extractPage } from './extract.js';

// Chrome's automatic panel opening can skip the activeTab grant.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
chrome.action.onClicked.addListener(tab => {
  if (tab.id == null || tab.incognito || tab.url?.startsWith(origin + '/')) return;
  void chrome.sidePanel.open({ tabId: tab.id }).catch(() => {
    // The tab may have closed or become ineligible during activation.
  });
});
const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
const panelUrl = chrome.runtime.getURL('sidepanel.html');
const pending = new Map();
const unavailable = { status: 'unavailable' };
const key = ({ viewId, sessionId }) => 'page:' + viewId + ':' + sessionId;
const publicGrant = ({ title, domain, handle, scope }) => ({ title, domain, handle, scope, status: 'ok' });
async function grantFor(request) {
  const grant = (await chrome.storage.session.get(key(request)))[key(request)];
  if (request.bindingKey) {
    const binding = await bindingFor(request);
    if (binding?.sessionId !== request.sessionId || binding.handle !== grant?.handle ||
        (request.panelTab && grant?.tabId !== request.panelTab)) return;
  }
  if (!grant) return;
  const name = 'landing:' + grant.handle;
  const landing = (await chrome.storage.session.get(name))[name];
  if (!landing) return grant;
  if (controlling(grant.handle) || await permitted(grant.handle)) return {...grant,...landing};
}

// A landing never overwrites the original selection. Replacing or revoking
// that selection makes even a late write to this handle unreachable.
async function renewGrant(request, grant, url, signal) {
  const [probe] = await chrome.scripting.executeScript({
    target: {tabId:grant.tabId,frameIds:[0]}, func:documentProbe, args:['document'],
  });
  if (!probe?.documentId || probe.result?.url !== url) throw Error();
  const landing = {renewed:true,documentId:probe.documentId,urlHash:await digest(url),
    title:probe.result.title};
  await activeDocument({...grant,...landing});
  if ((await grantFor(request))?.handle !== grant.handle) throw Error();
  signal.throwIfAborted();
  await chrome.storage.session.set({['landing:' + grant.handle]:landing});
  Object.assign(grant,landing);
}

async function bindingFor({ bindingKey }) {
  return (await chrome.storage.session.get(bindingKey))[bindingKey];
}

async function verify(request, chatOnly = false, showWorkspace = false) {
  const { viewId, sessionId } = request;
  const creating = request.action === 'preview' && sessionId === '';
  if (!/^[a-f0-9]{48}$/.test(viewId) || (!creating && !/^[a-f0-9-]{36}$/.test(sessionId))) throw Error();
  const get = async path => {
    const response = await fetch(origin + '/api/' + path, {
      cache: 'no-store', credentials: 'include', redirect: 'error',
      headers: { 'x-axon-view': viewId }, signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error();
    return response.json();
  };
  const auth = await get('auth/session');
  if (auth.viewId !== viewId || !auth.identity) throw Error();
  const seat = auth.identity.seatName || auth.identity.displayName;
  if (creating) {
    const space = request.space;
    const name = space.startsWith('task:')
      ? (await get('tasks/' + encodeURIComponent(space.slice(5)))).title
      : (await get('workspaces')).workspaces.find(item => item.id === space)?.name;
    if (!name) throw Error();
    const existing = (await get('activity')).sessions.map(item => item.id);
    return { label: [seat, name, '新对话'].filter(Boolean).join(' / '), existing };
  }
  const session = await get('sessions/' + sessionId);
  if (request.space) {
    const match = request.space.startsWith('task:')
      ? (await get('workspaces')).workspaces.some(item =>
        item.id === session.workspaceId && item.taskSpaceId === request.space.slice(5))
      : session.workspaceId === request.space;
    if (!match) throw Error();
  }
  if (session.id !== sessionId || (!chatOnly && session.browserReadDisabled)) throw Error();
  const workspace = showWorkspace && session.workspaceId
    ? (await get('workspaces')).workspaces.find(item => item.id === session.workspaceId)?.name : '';
  return [seat, workspace, session.title || '新对话', sessionId.slice(0, 8)]
    .filter(Boolean).join(' / ');
}

// Keep raw URLs and selected text out of the extension session store.
async function digest(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function documentProbe(scope) {
  return {
    url: location.href, title: document.title.slice(0,160),
    selection: scope === 'selection' ? document.getSelection()?.toString().slice(0, 32769) : '',
  };
}

async function activeDocument(grant) {
  const tab = await chrome.tabs.get(grant.tabId);
  if (!tab.url || tab.pendingUrl || tab.incognito || await digest(tab.url) !== grant.urlHash) throw Error();
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, documentIds: [grant.documentId] }, func: documentProbe, args: [grant.scope],
  });
  if (probe?.result?.url !== tab.url || (grant.scope === 'selection' &&
      await digest(probe.result.selection) !== grant.selectionHash)) throw Error();
  return probe.result.selection;
}

async function read(request, grant) {
  await verify(request);
  if (navigating(grant.tabId)) return unavailable;
  const expectedSelection = await activeDocument(grant);
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: grant.tabId, documentIds: [grant.documentId] },
    func: extractPage, args: [{ scope: grant.scope, expectedSelection, page: request.page ?? 1 }],
  });
  if (!entry?.result?.blocks?.length) return unavailable;
  await verify(request);
  await activeDocument(grant);
  const latest = await grantFor(request);
  if (navigating(grant.tabId) || latest?.handle !== grant.handle ||
      latest.documentId !== grant.documentId || latest.urlHash !== grant.urlHash) return unavailable;
  return { status: 'ok', result: entry.result };
}

function finish(id, result) {
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  clearTimeout(item.timer);
  item.resolve(result);
}

async function forgetTab(tabId, closed = false, keep) {
  const entries = await chrome.storage.session.get(null);
  const keys = Object.keys(entries).filter(k => (k.startsWith('page:') && entries[k].tabId === tabId && entries[k].handle !== keep) ||
    (closed && k.startsWith('panel:') && k.endsWith(':' + tabId)));
  if (keys.length) await chrome.storage.session.remove(keys);
}
chrome.tabs.onRemoved.addListener(tabId => forgetTab(tabId, true));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  // Invalidate even on SPA navigation back to the original URL.
  if (change.url || change.status === 'loading') void forgetTab(tabId,false,navigating(tabId));
});

chrome.windows.onRemoved.addListener(windowId => {
  for (const [id, item] of pending) {
    if (item.windowId === windowId) finish(id, { status: 'cancelled' });
  }
});

async function pick(request) {
  const label = await verify(request, false, true);
  const id = crypto.randomUUID();
  const popup = await chrome.windows.create({
    type: 'popup', width: 480, height: 580, url: chrome.runtime.getURL('picker.html#' + id),
  });
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(id, unavailable), 120000);
    pending.set(id, { resolve, timer, windowId: popup.id, request, label });
  });
}

async function picker(message, sender, navigated) {
  const item = pending.get(message.id);
  if (!item || !sender.tab || sender.tab.windowId !== item.windowId ||
      sender.url !== chrome.runtime.getURL('picker.html#' + message.id)) return null;
  if (message.type === 'picker-info') return { label: item.label };
  const selected = message.page;
  if (!selected) {
    finish(message.id, { status: 'cancelled' });
    return true;
  }
  const { request } = item;
  const grant = await prepareGrant(request, selected);
  if (!grant) return 'reselect';
  if (pending.get(message.id) !== item || navigated()) return null;
  await chrome.storage.session.set({ [key(request)]: grant });
  finish(message.id, publicGrant(grant));
  return true;
}

async function prepareGrant(request, selected) {
  await verify(request);
  const tab = await chrome.tabs.get(selected.tabId);
  if (!tab.url || tab.url !== selected.url || tab.incognito || tab.pendingUrl ||
      !/^https?:/.test(tab.url) || new URL(tab.url).origin === origin) throw Error();
  const scope = selected.scope === 'selection' ? 'selection' : 'document';
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, args: [scope],
    func: documentProbe,
  });
  if (!probe?.documentId || probe.result?.url !== selected.url ||
      (selected.documentId && selected.documentId !== probe.documentId)) throw Error();
  if (scope === 'selection' && (!probe.result.selection || probe.result.selection.length > 32768)) return;
  return {
    title: selected.title, domain: new URL(tab.url).host, handle: crypto.randomUUID(),
    scope, tabId: tab.id, urlHash: await digest(tab.url), documentId: probe.documentId,
    ...(scope === 'selection' && { selectionHash: await digest(probe.result.selection) }),
  };
}

async function dispatch(request, sender) {
  if (!(request.action === 'confirm' || request.type === 'picked') || !request.page) {
    return handleRequest(request, sender);
  }
  // A same-URL reload during async verification must not authorize the new document.
  let navigated = false;
  const invalidate = (id, change) => {
    if (id === request.page.tabId && (change.url || change.status === 'loading')) navigated = true;
  };
  chrome.tabs.onUpdated.addListener(invalidate);
  try {
    return await handleRequest(request, sender, () => navigated);
  } finally {
    chrome.tabs.onUpdated.removeListener(invalidate);
  }
}

// The extension document is tied to its tab by configureTab(). A standalone
// extension page (integration probe) binds to the sender's tab instead.
async function handleRequest(request, sender, navigated, port, lifetime) {
  if (request.type === 'picker-info' || request.type === 'picked') return picker(request, sender, navigated);
  const panel = sender.url?.replace(/\?tab=\d+$/, '') === panelUrl;
  if (request.type !== 'bridge' || (!panel && (sender.frameId !== 0 || sender.origin !== origin))) return unavailable;
  if (typeof request.sessionId !== 'string' || !/^[a-f0-9]{48}$/.test(request.viewId)) return unavailable;
  if (panel) {
    const tabId = Number(new URL(sender.url).searchParams.get('tab')) || sender.tab?.id;
    if (!tabId || (await chrome.tabs.get(tabId)).incognito) return unavailable;
    request.panelTab = sender.url === panelUrl ? undefined : tabId;
    request.bindingKey = 'panel:' + request.viewId + ':' + tabId;
    const binding = await bindingFor(request);
    if (request.action === 'preview') {
      const preview = await verify(request, false, true);
      return { status: 'ok', ...(request.sessionId ? { label: preview } : preview) };
    }
    if (request.action === 'restore') {
      if (!binding) return { status: 'ok' };
      await verify({ ...request, sessionId: binding.sessionId }, true);
      return { status: 'ok', sessionId: binding.sessionId };
    }
    if (request.action === 'bind') {
      await verify(request, true);
      await chrome.storage.session.set({ [request.bindingKey]: { sessionId: request.sessionId } });
      return { status: 'ok' };
    }
    if (request.action === 'pick' || request.action === 'confirm') {
      if (binding?.sessionId !== request.sessionId) return unavailable;
      if (request.action === 'pick') return { status: 'ok', label: await verify(request, false, true) };
      const selected = request.page;
      if (request.panelTab && selected.tabId !== request.panelTab) return unavailable;
      const grant = await prepareGrant(request, selected);
      if (!grant) return { status: 'reselect' };
      if ((await bindingFor(request))?.sessionId !== request.sessionId || navigated()) return unavailable;
      await chrome.storage.session.set({
        [key(request)]: grant,
        [request.bindingKey]: { sessionId: request.sessionId, handle: grant.handle },
      });
      return publicGrant(grant);
    }
  } else if (request.action === 'pick') return pick(request);
  const grant = await grantFor(request);
  if (request.action === 'ping') {
    if (!grant) return { status: 'ok' };
    await verify(request);
    try {
      await activeDocument(grant);
      return { ...publicGrant(grant), persistent: await permitted(grant.handle) };
    } catch {
      // A stale reference should not disable the page picker.
      return { status: 'ok' };
    }
  }
  if (!grant || request.handle !== grant.handle) return unavailable;
  if (request.action === 'control' && port) {
    lifetime.throwIfAborted();
    return connect(request, sender, grant, async () => {
      if ((await grantFor(request))?.handle !== grant.handle) throw Error();
      await activeDocument(grant);
    }, digest, verify, port, (url,signal)=>renewGrant(request,grant,url,signal), async ()=>{
      const name = key(request);
      if ((await chrome.storage.session.get(name))[name]?.handle === grant.handle) {
        await chrome.storage.session.remove(name);
      }
    }, panel);
  }
  if (request.action === 'revoke-control') {
    await forget(grant.handle);
    if (grant.renewed) await chrome.storage.session.remove(key(request));
    return { status: 'ok' };
  }
  if (request.action === 'revoke') {
    await forget(grant.handle);
    await chrome.storage.session.remove(key(request));
    return { status: 'ok' };
  }
  if (request.action === 'read') return read(request, grant);
  return unavailable;
}

async function expandWorkbench(windowId, { sessionId, workspaceId, viewId, draft }) {
  const uuid = /^[a-f0-9-]{36}$/;
  if ((sessionId && !uuid.test(sessionId)) || typeof workspaceId !== 'string' ||
      typeof draft !== 'string' || draft.length > 16000 || !viewId) return 'failed';
  const url = new URL(origin);
  if (sessionId) url.searchParams.set('session', sessionId);
  else {
    url.searchParams.set('new', '');
    url.searchParams.set('workspace', workspaceId);
  }
  const probe = (tab, text) => chrome.tabs.sendMessage(tab.id, {
    type: 'axon-handoff', id: crypto.randomUUID(), sessionId, workspaceId, viewId, draft: text,
  }, {frameId: 0}).catch(() => null);
  let target;
  if (sessionId) {
    const tabs = (await chrome.tabs.query({ url: url.protocol + '//' + url.hostname + '/*' }))
      .filter(tab => tab.url && new URL(tab.url).origin === origin && !tab.incognito && !tab.discarded)
      .sort((a, b) => Number(b.windowId === windowId) - Number(a.windowId === windowId));
    const results = await Promise.all(tabs.map(tab => probe(tab)));
    target = tabs.find((_, i) => results[i] === 'ready');
  }
  if (!target) {
    target = await chrome.tabs.create({ windowId, url: url.href, active: false });
    const deadline = Date.now() + 8000;
    while (await probe(target) !== 'ready') {
      if (Date.now() >= deadline) return 'failed';
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  const status = await probe(target, draft);
  if (status !== 'ready') return status || 'failed';
  await chrome.tabs.update(target.id, {active: true});
  if (target.windowId !== windowId) await chrome.windows.update(target.windowId, {focused: true});
  return 'ok';
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'expand-workbench') {
    if (sender.id !== chrome.runtime.id || sender.url?.replace(/\?tab=\d+$/, '') !== panelUrl) return;
    expandWorkbench(message.windowId, message.request).then(respond, () => respond('failed'));
    return true;
  }
  if (!['bridge', 'picker-info', 'picked'].includes(message.type)) return;
  dispatch(message, sender).then(result => respond(['ping','pick'].includes(message.action) && result?.status === 'ok'
    ? { ...result, ...handshake } : result), () => respond(message.type === 'bridge' ? unavailable : null));
  return true;
});


// Chrome may omit documentId on native side-panel ports. Resolve it only
// from Chrome's own registry, never from a field supplied by the bridge.
async function controlSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return;
  if (sender.documentId) return sender;
  if (sender.tab || sender.origin !== location.origin ||
      !sender.url?.startsWith(panelUrl) || !/^\?tab=[1-9]\d*$/.test(sender.url.slice(panelUrl.length))) return;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['SIDE_PANEL'], documentUrls: [sender.url], incognito: false,
  });
  if (contexts.length !== 1 || !contexts[0].documentId) return;
  return { ...sender, documentId: contexts[0].documentId };
}

// Only the document that opened the port at submission may request the connection.
const owners = new Map();
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'browser-control') return;
  let turn, sender;
  let started = false;
  const lifetime = new AbortController();
  port.onDisconnect.addListener(() => {
    lifetime.abort();
    if (turn && owners.get(turn.browserReadId) === port) owners.delete(turn.browserReadId);
  });
  let resolving = false;
  port.onMessage.addListener(async message => {
    if (!turn) {
      if (resolving || message.action !== 'arm') {
        port.disconnect();
        return;
      }
      resolving = true;
      sender = await controlSender(port.sender).catch(() => undefined);
      if (lifetime.signal.aborted) return;
      if (!sender ||
          typeof message.browserReadId !== 'string' || owners.has(message.browserReadId)) {
        port.disconnect();
        return;
      }
      turn = message;
      owners.set(turn.browserReadId, port);
      port.postMessage({ status: 'armed' });
      return;
    }
    if (started || message.action !== 'control') return;
    started = true;
    void handleRequest({ ...turn, action: 'control', automatic: message.automatic === true }, sender, undefined, port, lifetime.signal)
      .catch(() => {})
      .finally(() => {
        if (owners.get(turn.browserReadId) === port) owners.delete(turn.browserReadId);
        if (!lifetime.signal.aborted) port.disconnect();
      });
  });
});

// Use tab-specific panels. A global panel remains visible when another
// tab has enabled:false in Chrome 153. Never open a panel on activation.
async function configureTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const enabled = !tab.incognito && !tab.url?.startsWith(origin + '/');
    await chrome.sidePanel.setOptions({ tabId, enabled, path: 'sidepanel.html?tab=' + tabId });
  } catch {
    // Tab may have been closed between notification and get().
  }
}
async function configureWindows() {
  for (const tab of await chrome.tabs.query({ windowType: 'normal' })) void configureTab(tab.id);
}
chrome.runtime.onInstalled.addListener(configureWindows);
chrome.runtime.onStartup.addListener(configureWindows);
chrome.tabs.onCreated.addListener(tab => { void configureTab(tab.id); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url) void configureTab(tabId);
});

// Notify open workbenches when a page is replaced, revoked or navigated away.
chrome.storage.session.onChanged.addListener(async changes => {
  const removed = Object.entries(changes).filter(([key, change]) =>
    key.startsWith('page:') && change.oldValue?.handle && change.oldValue.handle !== change.newValue?.handle);
  if (!removed.length) return;
  for (const [, change] of removed) {
    forget(change.oldValue.handle);
    void chrome.storage.session.remove('landing:' + change.oldValue.handle);
  }
  const site = new URL(origin);
  const tabs = await chrome.tabs.query({ url: site.protocol + '//' + site.hostname + '/*' });
  for (const tab of tabs) {
    if (!tab.url?.startsWith(origin + '/') || tab.incognito) continue;
    for (const [, change] of removed) {
      void chrome.tabs.sendMessage(tab.id, { type: 'axon-page-removed', handle: change.oldValue.handle },
        { frameId: 0 }).catch(() => {}); // Closed or not yet loaded.
    }
  }
});
