/* global chrome */
// Track exactly one main-frame navigation. No URL leaves this attachment.
const networkUrl = url => url.split('#')[0];
export function pathGuard(site, frameId, interrupt) {
  let path;
  function check(url) {
    const target = new URL(url);
    if (target.origin !== site || !/^https?:$/.test(target.protocol) ||
        target.username || target.password) throw Error();
  }
  function event(method, data) {
    try {
      if (method === 'Network.loadingFailed' && path?.id && path.id === data.requestId) throw Error();
      if (method === 'Network.requestWillBeSent' && data.type === 'Document' && data.frameId === frameId) {
        const { request, requestId, loaderId, redirectResponse } = data;
        check(request.url);
        if (!path || path.done || !loaderId || !requestId || request.method !== 'GET') throw Error();
        if (path.id) {
          if (path.id !== requestId || path.loader !== loaderId ||
              redirectResponse?.url !== path.last) throw Error();
        } else if (redirectResponse || networkUrl(path.expected) !== request.url) throw Error();
        Object.assign(path,{id:requestId,loader:loaderId,last:request.url});
      }
      if (method === 'Page.frameRequestedNavigation' && data.frameId === frameId) {
        if (!path || path.done || path.expected !== data.url) throw Error();
        path.requested = true;
      }
      if (method === 'Page.frameNavigated' && !data.frame.parentId) {
        const frame = data.frame;
        if (!path?.id || path.done || frame.id !== frameId || frame.loaderId !== path.loader ||
            frame.unreachableUrl || frame.url !== path.last) throw Error();
        path.done = frame.url + (frame.urlFragment || '');
      }
      if (method === 'Page.navigatedWithinDocument' && data.frameId === frameId) {
        if (!path || path.id || path.done || path.expected !== data.url) throw Error();
        path.done = data.url;
      }
    } catch { path = undefined; interrupt(); }
  }
  return {
    event,
    begin(expected) {
      check(expected);
      if (path) throw Error();
      path = {expected};
    },
    prevented() {
      // A matching SPA navigation or a started request takes precedence.
      // Later unexpected navigation is still intercepted by the attachment.
      if (path && !path.requested && !path.id && !path.done) path = undefined;
    },
    get active() { return Boolean(path); },
    get destination() { return path?.done; },
    finish() { path = undefined; },
  };
}

export async function navigation(tabId, site, listen, signal, interrupt, renew) {
  const send = method => chrome.debugger.sendCommand({tabId},method);
  await send('Network.enable');
  await send('Page.enable');
  const {frameTree} = await send('Page.getFrameTree');
  signal.throwIfAborted();
  const guard = pathGuard(site,frameTree.frame.id,interrupt);
  listen(chrome.debugger.onEvent,(source,method,data)=>{
    if (source.tabId === tabId && !source.sessionId) guard.event(method,data);
  });
  return {
    get active() { return guard.active; },
    interrupt,
    begin: guard.begin,
    prevented: guard.prevented,
    async settle() {
      const deadline = Date.now()+5000;
      while (Date.now()<deadline) {
        await new Promise(resolve=>setTimeout(resolve,60));
        signal.throwIfAborted();
        const url = guard.destination;
        if (!url) continue;
        const tab = await chrome.tabs.get(tabId);
        if (tab.pendingUrl || tab.status !== 'complete' || tab.url !== url) continue;
        await renew(url);
        signal.throwIfAborted();
        guard.finish();
        return;
      }
      throw Error('未确认目标页面');
    },
  };
}
