/* global chrome */
// Match patterns omit ports, so check the exact embedding origin as well.
const ancestors = location.ancestorOrigins;
const panel = ancestors[0] === location.origin;
if (ancestors.length === 1 && (panel || ancestors[0] === new URL(chrome.runtime.getManifest().homepage_url).origin)) {
  mount();
}

function mount() {
  const port = chrome.runtime.connect({name:'control-prompt'});
  const form = document.querySelector('form');
  const downloads = document.querySelector('#downloads');
  const main = document.querySelector('main');
  document.body.classList.toggle('panel', panel);
  const resize = new ResizeObserver(() => {
    port.postMessage({height: Math.ceil(main.getBoundingClientRect().height)});
  });
  port.onDisconnect.addListener(() => {
    resize.disconnect();
    main.hidden = true;
  });
  port.onMessage.addListener(({site, page, receiver, state, localDownload}) => {
    const ask = state === 'ask';
    for (const [selector, value] of [['strong',site],['#page',page],['#receiver',receiver]]) {
      const el = document.querySelector(selector);
      el.textContent = el.title = value;
    }
    form.hidden = !ask;
    downloads.hidden = !ask || !localDownload;
    document.getElementById('controls').hidden = ask;
    document.body.classList.toggle('running', !ask);
    document.querySelector('h1').textContent = ask ? '允许 Axon 操作此网站？'
      : state === 'review' ? '等待确认' : state === 'waiting' ? '正在操作' : state === 'connected' ? '已连接' : '正在连接…';
    resize.observe(main);
    if (ask) form.querySelector(':checked').focus({preventScroll:true});
  });
  downloads.onclick = async event => {
    if (!event.isTrusted) return;
    const allowed = await chrome.permissions.request({permissions:['downloads']}).catch(() => false);
    downloads.disabled = allowed;
    downloads.textContent = allowed ? '已启用本机下载' : '重新授权本机下载';
  };
  form.onsubmit = event => event.preventDefault();
  document.getElementById('allow').onclick = event => {
    if (!event.isTrusted || form.hidden) return;
    form.hidden = true;
    port.postMessage(new FormData(form).get('duration'));
  };
  for (const id of ['deny','stop','take','revoke']) {
    document.getElementById(id).onclick = event => {
      if (event.isTrusted) port.postMessage(id);
    };
  }
  document.addEventListener('keydown', event => {
    if (event.isTrusted && event.key === 'Escape' && !form.hidden) port.postMessage('deny');
  });
}
