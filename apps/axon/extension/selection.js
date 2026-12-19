/* global chrome */
import { selectionButton } from './selection-button.js';
const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
const menu = 'axon-ask-selection';
const pending = new Map();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: menu, title: '询问 Axon', contexts: ['selection'],
    documentUrlPatterns: ['https://*/*', 'http://*/*'],
  });
});

// Only a transient handoff while the panel loads. Never persist or broadcast text.
export async function offerSelection(info, tab) {
  if (info.menuItemId !== menu || info.editable || info.frameId || tab?.incognito ||
      !tab?.active || !/^https?:/.test(info.pageUrl || '')) return;
  const page = new URL(info.pageUrl);
  if (page.origin === origin) return;
  const text = info.selectionText?.trim();
  if (!text) return;
  const item = { tabId: tab.id, domain: page.host, text: text.length <= 8000 ? text : '' };
  const win = tab.windowId;
  pending.set(win, item);
  const expire = () => { if (pending.get(win) === item) pending.delete(win); };
  setTimeout(expire, 30000);
  try {
    // Chrome requires open() directly within the menu's user gesture.
    const opening = chrome.sidePanel.open({ tabId: tab.id });
    const auth = fetch(origin + '/api/auth/session', {
      credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
    }).then(r => r.json());
    const [, account] = await Promise.all([opening, auth]);
    if (!account.identity || !account.viewId) return expire();
    item.viewId = account.viewId;
    await chrome.runtime.sendMessage({ type: 'axon-selection-ready', windowId: win }).catch(() => {});
  } catch { expire(); }
}
chrome.contextMenus.onClicked.addListener(offerSelection);
chrome.tabs.onActivated.addListener(({ windowId, tabId }) => {
  if (pending.get(windowId)?.tabId !== tabId) pending.delete(windowId);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.url || change.status === 'loading') {
    for (const [win, item] of pending) if (item.tabId === id) pending.delete(win);
  }
});
chrome.tabs.onRemoved.addListener((id, { windowId }) => {
  if (pending.get(windowId)?.tabId === id) pending.delete(windowId);
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'axon-selection-pending' && sender.url?.replace(/\?tab=\d+$/, '') === chrome.runtime.getURL('sidepanel.html')) {
    respond(pending.get(message.windowId)?.tabId === message.tabId);
    return;
  }
  if (message.type !== 'axon-selection-take' || sender.url?.replace(/\?tab=\d+$/, '') !== chrome.runtime.getURL('sidepanel.html')) return;
  const win = message.windowId;
  const item = pending.get(win);
  const panelTab = Number(new URL(sender.url).searchParams.get('tab'));
  if (panelTab && panelTab !== item?.tabId) return respond(null);
  if (!item?.viewId || message.viewId !== item.viewId) return respond(null);
  chrome.tabs.get(item.tabId).then(tab => {
    if (!tab.active || tab.windowId !== win || pending.get(win) !== item) return respond(null);
    pending.delete(win);
    respond(item);
  }, () => respond(null));
  return true;
});

// Several sessions may independently authorize the same document.
chrome.storage.session.onChanged.addListener(async changes => {
  const documents = new Map();
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith('page:')) continue;
    for (const grant of [change.oldValue, change.newValue]) {
      if (grant?.scope === 'document') documents.set(grant.documentId, grant.tabId);
    }
  }
  if (!documents.size) return;
  const entries = Object.entries(await chrome.storage.session.get(null));
  for (const [id, tabId] of documents) {
    const enabled = entries.some(([key, grant]) => key.startsWith('page:') &&
      grant.scope === 'document' && grant.documentId === id);
    await chrome.scripting.executeScript({
      target: { tabId, documentIds: [id] }, func: selectionButton, args: [enabled],
    }).catch(() => {}); // Navigation or revoked host permission. Right-click remains available.
  }
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type !== 'axon-selection-click' || sender.frameId !== 0 ||
      typeof message.text !== 'string' || !sender.tab || sender.url !== sender.tab.url) return;
  void offerSelection({ menuItemId: menu, pageUrl: sender.url, selectionText: message.text }, sender.tab);
});
