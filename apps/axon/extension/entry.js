/* global chrome */
// Only the extension sees the tab before consent. The iframe chooses a conversation.
window.entryConsent = (() => {
  const source = new URL(chrome.runtime.getManifest().homepage_url).origin;
  const frame = document.querySelector('iframe');
  const tabId = Number(new URL(location.href).searchParams.get('tab'));
  const root = document.querySelector('#entry');
  const check = root.querySelector('input');
  const enter = document.querySelector('#enter-chat');
  const cancel = document.querySelector('#cancel-entry');
  const recipient = document.querySelector('#recipient');
  const note = document.querySelector('#scope-note');
  let choice, page, pending, targetTab = tabId, revision = 0;
  async function selectionPending(tab) {
    return chrome.runtime.sendMessage({ type: 'axon-selection-pending', tabId: tab.id, windowId: tab.windowId });
  }
  chrome.runtime.onMessage.addListener(message => {
    if (message.type !== 'axon-selection-ready' || !page || pending) return;
    const target = page;
    void selectionPending({ id: target.tabId, windowId: message.windowId }).then(found => {
      if (found && page === target && !pending) {
        check.checked = false;
        render();
      }
    });
  });
  function render() {
    const read = check.checked && page;
    check.disabled = !page || !!pending;
    enter.disabled = !choice?.valid || !!pending || !choice.loaded || (!!read && !choice.label);
    cancel.disabled = !!pending;
    enter.textContent = pending ? '正在进入…' : read ? '授权并进入对话' : '进入对话';
    recipient.textContent = read && choice?.label ? '共享给 ' + choice.label : '';
    note.textContent = read ? '此对话可按需读取正文和表格，内容可能发送给模型并存入历史。可随时断开。'
      : '仅聊天。选中文字后，可通过右键菜单「询问 Axon」单独引用。';
  }
  function invalidate(message = '当前页面不可用，可先进入对话', loading = false) {
    if (pending) pending.page = undefined;
    page = undefined;
    if (!loading) check.checked = false;
    document.querySelector('#web-title').textContent = message;
    document.querySelector('#web-host').textContent = '';
    render();
  }
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (!choice || targetTab !== id) return;
    if (change.url || change.status === 'loading') {
      revision++;
      if (change.url && change.url !== page?.url) check.checked = false;
      invalidate('正在重新识别网页…', true);
    }
    if (!pending && (change.status === 'complete' || (change.url && !change.status))) {
      void prepare(choice);
    }
  });
  async function prepare(current) {
    const attempt = ++revision;
    const tab = await (tabId ? chrome.tabs.get(tabId) :
      chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0])).catch(() => null);
    if (choice !== current || attempt !== revision) return;
    if (tab) targetTab = tab.id;
    if (tab && await selectionPending(tab)) {
      if (choice !== current || attempt !== revision) return;
      check.checked = false;
    }
    if (choice !== current || attempt !== revision) return;
    current.loaded = true;
    if (tab?.active && tab.status === 'loading') {
      invalidate('正在重新识别网页…', true);
      return;
    }
    if (tab?.active && !tab.incognito && !tab.url) {
      invalidate('请在网页上点击工具栏的 Axon 图标重新打开侧栏');
      return;
    }
    if (!tab?.active || tab.incognito || tab.pendingUrl || !/^https?:/.test(tab.url || '') ||
        new URL(tab.url).origin === source || new URL(tab.url).hostname === 'chromewebstore.google.com') {
      invalidate();
      return;
    }
    const title = tab.title?.trim().replace(/https?:\/\/\S+/gi, '[链接]').slice(0, 256) || '未命名网页';
    page = { tabId: tab.id, url: tab.url, title, scope: 'document' };
    document.querySelector('#web-title').textContent = title;
    document.querySelector('#web-host').textContent = new URL(tab.url).host;
    render();
    if (!current.valid) return;
    const reply = await chrome.runtime.sendMessage({ ...current, type: 'bridge', action: 'preview' }).catch(() => null);
    if (choice !== current || attempt !== revision) return;
    current.label = reply?.label;
    current.existing = reply?.existing;
    render();
    if (!current.label && check.checked) note.textContent = '无法核对接收对话，可取消勾选后进入。';
  }
  function send(action, token) {
    frame.contentWindow.postMessage({ type: 'axon-entry-action', action, id: choice.id, token }, source);
  }
  check.onchange = render;
  cancel.onclick = () => send('cancel');
  enter.onclick = async event => {
    if (!event.isTrusted || pending || enter.disabled) return;
    const current = pending = { ...choice, token: crypto.randomUUID(), page: check.checked ? page : undefined };
    render();
    if (current.page) {
      try {
        const site = new URL(current.page.url);
        const allowed = await chrome.permissions.request({ origins: [site.protocol + '//' + site.hostname + '/*'] });
        if (pending !== current) return;
        if (!allowed || !current.page) throw Error();
        const [probe] = await chrome.scripting.executeScript({
          target: { tabId: current.page.tabId }, func: () => location.href,
        });
        if (!probe?.documentId || probe.result !== current.page?.url) throw Error();
        current.page.documentId = probe.documentId;
      } catch {
        if (pending !== current) return;
        pending = undefined;
        if (!current.page && choice) {
          void prepare(choice);
          return;
        }
        check.checked = false;
        render();
        note.textContent = '未获得网页读取权限，可直接进入对话或重新勾选。';
        return;
      }
    }
    if (pending === current) send('enter', current.token);
  };
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.origin !== source || event.source !== frame.contentWindow) return;
    if (data?.type === 'axon-theme') {
      window.axonApplyTheme?.(data.preference);
      return;
    }
    if (data?.type === 'axon-entry-hide') {
      choice = page = pending = undefined;
      root.hidden = true;
      return;
    }
    if (data?.type !== 'axon-entry-choice') return;
    choice = { id: data.id, space: data.space, sessionId: data.sessionId, viewId: data.viewId, valid: data.valid };
    pending = undefined;
    if (root.hidden) check.checked = true;
    root.hidden = false;
    cancel.hidden = !data.active;
    render();
    void prepare(choice);
  });
  return async (request, token) => {
    const item = pending;
    if (!item || !token || token !== item.token || request.viewId !== item.viewId ||
        (item.sessionId && request.sessionId !== item.sessionId)) return;
    if (!item.sessionId && item.page && (!item.existing || item.existing.includes(request.sessionId))) return;
    // Each user click allows only one binding, including after an async creation.
    item.token = undefined;
    const result = await chrome.runtime.sendMessage({ ...request, space: item.space });
    if (choice?.id !== item.id || result?.status !== 'ok' || !item.page || page !== item.page) return result;
    return chrome.runtime.sendMessage({ ...request, action: 'confirm', space: item.space, page: item.page });
  };
})();
