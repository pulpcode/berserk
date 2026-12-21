/* global chrome */
const port = chrome.runtime.connect({name:'control-prompt'});
const form = document.querySelector('form');
const inline = parent !== window;
const downloads = document.querySelector('#downloads');
const main = document.querySelector('main');
document.body.classList.toggle('inline', inline);
if (inline) {
  new ResizeObserver(() => {
    if (frameElement) frameElement.style.height = Math.ceil(main.getBoundingClientRect().height) + 'px';
  }).observe(main);
}
port.onDisconnect.addListener(() => inline ? frameElement?.remove() : window.close());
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
    : state === 'stopped' ? '网页操作已停止' : state === 'waiting' ? '正在操作'
    : state === 'connected' ? '已连接' : '正在连接…';
  if (ask) form.querySelector(':checked').focus();
  if (state === 'stopped') {
    document.getElementById('stop').textContent = '关闭';
    window.addEventListener('blur', () => window.close(), {once:true});
  }
  if (!inline && state === 'connecting') window.resizeTo(420, 186);
});
downloads.onclick = async () => {
  const allowed = await chrome.permissions.request({permissions:['downloads']}).catch(() => false);
  downloads.disabled = allowed;
  downloads.textContent = allowed ? '已启用本机下载' : '重新授权本机下载';
};
form.onsubmit = event => {
  event.preventDefault();
  if (form.hidden) return;
  form.hidden = true;
  port.postMessage(new FormData(form).get('duration'));
};
for (const id of ['deny','stop','take','revoke']) {
  document.getElementById(id).onclick = () => port.postMessage(id);
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !form.hidden) port.postMessage('deny');
});
