/* global chrome */
import { navigation } from './navigation.js';
import { browserActions } from './actions.js';
import { snapshots } from './snapshot.js';
import { attach, supported } from './driver.js';

const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
export const handshake = {
  version: chrome.runtime.getManifest().version,
  capabilities: { read: true, connect: supported, snapshot: supported, act: supported },
};

// One active attachment. A permission may survive the turn, a ticket never does.
let current;
const permissionKey = handle => 'control:' + handle;
export async function permitted(handle, key) {
  const name = permissionKey(handle);
  const permission = (await chrome.storage.session.get(name))[name];
  return key ? permission === key : Boolean(permission);
}
export function navigating(tabId) {
  return current?.tabId === tabId && current.navigation?.active && !current.signal.aborted ? current.handle : undefined;
}
export function controlling(handle) {
  return current?.handle === handle && current.claimed && !current.signal.aborted;
}
export function forget(handle) {
  if (current?.handle === handle) current.stop();
  return chrome.storage.session.remove(permissionKey(handle));
}

function consent(run, details, reuse, panelPort, bounds) {
  return new Promise((resolve, reject) => {
    const url = chrome.runtime.getURL('control.html#' + crypto.randomUUID());
    const listen = port => {
      if (port.name !== 'control-prompt' || port.sender?.url !== url || run.signal.aborted) return;
      chrome.runtime.onConnect.removeListener(listen);
      port.onDisconnect.addListener(run.stop);
      run.show = (state, page = details.page) => {
        if (!run.signal.aborted || state === 'stopped') port.postMessage({ ...details, page, state });
      };
      if (panelPort) run.signal.addEventListener('abort', () => port.disconnect(), {once:true});
      let pending = !reuse;
      port.onMessage.addListener(value => {
        if (run.signal.aborted && !run.focusedPrompt) return;
        if (pending && !run.signal.aborted && ['once', 'session'].includes(value)) {
          pending = false;
          run.show('connecting');
          resolve(value);
        } else {
          if (pending && value === 'deny' && !run.signal.aborted) run.end = 'deny';
          if (value === 'revoke' || value === 'take') run.revoke();
          if (value === 'take') void chrome.tabs.update(details.tabId,{active:true}).catch(()=>{});
          run.stop();
          port.disconnect();
        }
      });
      run.show(reuse ? 'connecting' : 'ask');
      if (reuse) resolve('session');
    };
    chrome.runtime.onConnect.addListener(listen);
    run.signal.addEventListener('abort', () => {
      chrome.runtime.onConnect.removeListener(listen);
      reject(run.signal.reason);
    }, { once: true });
    if (panelPort) {
      // Only the authenticated extension document gets this one-use prompt URL.
      panelPort.postMessage({status:'prompt', url});
      return;
    }
    const width = Math.min(420, bounds.width);
    const height = Math.min(reuse ? 186 : 420, bounds.height);
    const left = bounds.left + Math.round((bounds.width - width) / 2);
    const top = bounds.top + Math.round((bounds.height - height) / 3);
    chrome.windows.create({ url, type: 'popup', width, height, left, top }).then(win => {

      run.promptId = win.id;
      const close = () => {
        // Stop the driver immediately, but leave the focused prompt available for revocation.
        if (run.focusedPrompt) run.show('stopped');
        else void chrome.windows.remove(win.id).catch(() => {});
      };
      if (run.signal.aborted) close();
      else run.signal.addEventListener('abort', close, {once:true});
    }, reject);
  });
}

async function exchange(request, binding, site) {
  const { sessionId, viewId, browserReadId } = request;
  const options = { credentials: 'include', cache: 'no-store', redirect: 'error' };
  const auth = await fetch(origin + '/api/auth/session', { ...options, signal: AbortSignal.timeout(3000) });
  if (!auth.ok) throw Error();
  const account = await auth.json();
  if (!account.csrf || account.viewId !== viewId) throw Error();
  let ticket;
  return async (phase, payload) => {
    const response = await fetch(origin + '/api/sessions/' + sessionId + '/browser-control', {
      ...options, method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { 'content-type': 'application/json', 'x-axon-view': viewId, 'x-csrf-token': account.csrf },
      body: JSON.stringify({ phase, binding, site, browserReadId, ticket, automatic:request.automatic, ...payload }),
    });
    if (!response.ok) throw Error();
    const result = await response.json();
    if (phase === 'prepare') ticket = result.ticket;
    return result;
  };
}

export async function connect(request, sender, grant, validate, digest, verify, port, renew, invalidate, panel) {
  if (!supported || current || grant.scope !== 'document' || !sender.documentId) throw Error();
  const { tabId, handle, documentId } = grant;
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const run = current = { handle, tabId, signal, stop };
  let invalidation;
  const discard = () => invalidation ??= invalidate();
  run.revoke = () => {
    // Update the originating panel even if the permission outlived this turn.
    if (panel) {
      try { port.postMessage({status:'revoked'}); } catch { /* Panel closed. */ }
    }
    void forget(handle);
    if (grant.renewed) void discard();
  };
  let once = false;
  port.onDisconnect.addListener(stop);
  let release, post, timer, watching = false;
  const deadline = setTimeout(() => { run.end = 'timeout'; stop(); }, 120000);
  const listen = (event, callback) => {
    event.addListener(callback);
    signal.addEventListener('abort', () => event.removeListener(callback), { once:true });
  };
  try {
    listen(chrome.tabs.onRemoved, id => { if (id === tabId) forget(handle); });
    listen(chrome.tabs.onUpdated, (id, change) => {
      if (id === tabId && !navigating(id) && (change.url || change.status === 'loading')) stop();
    });
    listen(chrome.debugger.onDetach, (source, reason) => {
      if (source.tabId !== tabId) return;
      if (reason === 'canceled_by_user') run.revoke();
      stop();
    });
    const receiver = await verify(request, false, true);
    const tab = await chrome.tabs.get(tabId);
    const target = new URL(tab.url);
    const site = target.origin;
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password ||
        site === origin || tab.incognito) throw Error();
    await validate();
    signal.throwIfAborted();
    const binding = await digest(JSON.stringify([sender.documentId, handle, tabId, documentId, site, crypto.randomUUID()]));
    post = await exchange(request, binding, site);
    const info = await post('prepare');
    if (info.actionOrigin !== site) throw Error();
    const scope = identity => JSON.stringify([request.viewId, request.sessionId, identity.actor,
      identity.seatId, identity.workspaceId, identity.taskSpaceId, tabId, site, identity.actionOrigin, handshake.version]);
    const key = scope(info);
    const confirm = async (phase, payload) => {
      const latest = await post(phase,payload);
      if (latest.requestId !== info.requestId || scope(latest) !== key) throw Error();
      return latest.observation;
    };
    signal.throwIfAborted();
    let observer, actions, reviewToken;
    // Only the initiating workbench tab may receive a pending review. The
    // originating port closes on navigation. Other tab switches always stop.
    const workTab = sender.origin===origin && sender.tab?.windowId===tab.windowId ? sender.tab.id : undefined;
    const heartbeat = async () => {
      try {
        const job = await confirm('check',{ready:Boolean(observer)});
        if (job && observer) {
          if (reviewToken) {
            const [currentTab]=await chrome.tabs.query({active:true,windowId:tab.windowId});
            if (currentTab?.id===workTab && workTab) {
              if (job.operation?.token!==reviewToken || !(await chrome.windows.get(tab.windowId)).focused) throw Error();
              await validate();
              signal.throwIfAborted();
              await chrome.tabs.update(tabId,{active:true});
            }
            reviewToken=undefined;
          }
          await foreground();
          let text;
          try {
            const op = job.operation;
            if (!op) text = await observer.observe(job.scope);
            else if (!actions) text = JSON.stringify({blocked:'网页操作尚未就绪'});
            else if (op.phase === 'prepare') {
              const plan=await actions.prepare(op.command);
              if (workTab && plan.token && !plan.met && (op.manual || plan.risk!=='routine')) reviewToken=plan.token;
              text=JSON.stringify(plan);
            }
            else if (op.phase === 'execute') {
              run.show('waiting',grant.title);
              text = JSON.stringify(await actions.execute(op.token,op.upload));
              run.show('connected',grant.title);
            }
            else throw Error();
          }
          catch (error) {
            if (job.operation) throw error;
            text = error.message === 'stale_ref' ? '区域引用已失效，请重新观察概览。' : '采集失败，当前网页控件未知。';
          }
          await foreground();
          await confirm('check',{observationId:job.id,text});
          if (reviewToken && workTab && !signal.aborted) await chrome.tabs.update(workTab,{active:true});
        }
        if (!signal.aborted) timer = setTimeout(heartbeat, 800);
      } catch { stop(); }
    };
    timer = setTimeout(heartbeat, 800);
    const reuse = await permitted(handle, key);
    signal.throwIfAborted();
    const localDownload = info.localDownload === true && !await chrome.permissions.contains({permissions:['downloads']});
    const bounds = panel ? undefined : await chrome.windows.get(tab.windowId);
    signal.throwIfAborted();
    const duration = await consent(run, {
      site, tabId, page: grant.title, receiver: receiver.replace(/ \/ [0-9a-f]{8}$/, ''), localDownload,
    }, reuse && !localDownload, panel ? port : undefined, bounds);
    signal.throwIfAborted();
    await validate();
    signal.throwIfAborted();
    once = duration === 'once';
    if (once && reuse) {
      await chrome.storage.session.remove(permissionKey(handle));
      if (panel) port.postMessage({status:'revoked'});
    }
    signal.throwIfAborted();
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    listen(chrome.tabs.onActivated, event => {
      if (event.windowId === tab.windowId && event.tabId !== tabId && !(reviewToken && event.tabId===workTab)) stop();
    });
    listen(chrome.windows.onFocusChanged, id => {
      if (!watching || id === tab.windowId) return;
      run.focusedPrompt = id === run.promptId;
      stop();
    });
    async function foreground() {
      await validate();
      const active = await chrome.tabs.get(tabId);
      if (!active.active || active.windowId !== tab.windowId ||
          !(await chrome.windows.get(tab.windowId)).focused) throw Error();
      signal.throwIfAborted();
    };
    await foreground();
    watching = true;
    await confirm('claim');
    run.claimed = true;
    await foreground();
    if (duration === 'session' && !reuse) {
      await chrome.storage.session.set({ [permissionKey(handle)]: key });
      if (signal.aborted) forget(handle);
      signal.throwIfAborted();
    }
    const driver = await attach(tabId, signal);
    release = driver.release;
    await foreground();
    await confirm('check');
    await foreground();
    run.navigation = await navigation(tabId,site,listen,signal,() => {
      stop();
      void discard();
    },async url => {
      await confirm('check');
      signal.throwIfAborted();
      await renew(url,signal);
      await foreground();
    });
    await foreground();
    observer = snapshots(driver,signal);
    actions = browserActions(observer,driver,async () => {
      await confirm('check');
      await foreground();
    },signal,run.navigation);
    clearTimeout(deadline);
    run.show('connected');
    port.postMessage({ status: 'connected', persistent: duration === 'session' });
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
  } finally {
    stop();
    clearTimeout(timer);
    clearTimeout(deadline);
    port.onDisconnect.removeListener(stop);
    try {
      if (release) await release();
    } finally {
      if (post && run.end) {
        try {
          await post(run.end);
          port.postMessage({status:run.end});
        } catch { /* Disconnection falls back to unavailable. */ }
      } else if (post) void post('release').catch(() => {});
      try {
        if (run.navigation?.active || (once && grant.renewed)) discard();
        await invalidation;
      } finally { current = undefined; }
    }
  }
}
