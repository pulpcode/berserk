/* global chrome */
// Isolated world, granted document only. The business page never gets a
// permission prompt or an API to start, confirm or resume an action.
function showControls(name) {
  const port = chrome.runtime.connect({name});
  const host = document.createElement('div');
  host.dataset.axonRun = '';
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', 'Axon 网页操作');
  host.style.cssText = 'all:initial!important;position:fixed!important;top:12px!important;right:12px!important;z-index:2147483647!important;';
  const shadow = host.attachShadow({mode:'closed'});
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;align-items:center;gap:8px;background:#153d37;color:white;font:550 13px/20px system-ui,sans-serif;padding:5px 5px 5px 12px;border-radius:12px;white-space:nowrap;box-shadow:0 2px 12px #0003';
  bar.textContent = 'Axon';
  for (const [action, label] of [['stop','停止'],['take','我来操作']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'border:0;background:#fff;color:#153d37;border-radius:8px;font:inherit;padding:5px 9px;cursor:pointer';
    button.onclick = event => {
      event.stopPropagation();
      if (event.isTrusted) port.postMessage(action);
    };
    bar.append(button);
  }
  shadow.append(bar);
  port.onDisconnect.addListener(() => host.remove());
  port.onMessage.addListener(() => document.documentElement.append(host));
}

export function targetControls(run, grant, listen) {
  const name = 'axon-interrupt:' + crypto.randomUUID();
  listen(chrome.runtime.onConnect, port => {
    const sender = port.sender;
    if (port.name !== name || sender?.id !== chrome.runtime.id || sender.tab?.id !== grant.tabId ||
        sender.documentId !== grant.documentId || sender.frameId !== 0) return;
    const close = () => port.disconnect();
    run.signal.addEventListener('abort', close, {once:true});
    port.onDisconnect.addListener(() => run.signal.removeEventListener('abort', close));
    port.onMessage.addListener(action => {
      if (run.signal.aborted || sender.documentId !== grant.documentId) return;
      if (action === 'stop') run.stop();
      if (action === 'take') run.revoke();
    });
    port.postMessage('show');
  });
  let mounted;
  return async () => {
    run.signal.throwIfAborted();
    if (mounted === grant.documentId) return;
    await chrome.scripting.executeScript({
      target: {tabId:grant.tabId, documentIds:[grant.documentId]}, func:showControls, args:[name],
    });
    mounted = grant.documentId;
  };
}
