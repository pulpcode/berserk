/* global chrome */
const select = id => document.getElementById(id);
const search = select('search');
const status = document.querySelector('[role=status]');
const options = select('options');
const allow = select('allow');
const origin = new URL(chrome.runtime.getManifest().homepage_url).origin;
const id = location.hash.slice(1);
const info = () => chrome.runtime.sendMessage({ type: 'picker-info', id });
let candidates = [];
let selected;

async function finish(page) {
  const ok = await chrome.runtime.sendMessage({ type: 'picked', id, page });
  if (ok === true) window.close();
  else if (ok === 'reselect') status.textContent = '请先在目标页面选择不超过 32768 字符的文字。';
  else status.textContent = '请求已失效，请回工作台重新选择。';
}

function safeTitle(tab) {
  return tab.title?.trim().replace(/https?:\/\/\S+/gi, '[链接]').slice(0, 256) || '未命名网页';
}

function eligible(tab) {
  if (!tab?.url || !/^https?:/.test(tab.url) || tab.incognito || tab.pendingUrl) return false;
  const url = new URL(tab.url);
  return url.origin !== origin && url.hostname !== 'chromewebstore.google.com';
}

function choose(tab) {
  selected = tab;
  select('summary').textContent = safeTitle(tab) + ' · ' + new URL(tab.url).host
    + ' · 窗口 ' + tab.windowId + ' / 标签 ' + (tab.index + 1);
  search.hidden = options.hidden = allow.hidden = true;
  select('selection').checked = false;
  select('scope').hidden = select('back').hidden = select('confirm').hidden = false;
  select('confirm').focus();
}

function render() {
  const query = search.value.trim().toLowerCase();
  options.replaceChildren();
  for (const tab of candidates) {
    if (!eligible(tab)) continue;
    const domain = new URL(tab.url).host;
    const title = safeTitle(tab);
    if (!(title + ' ' + domain).toLowerCase().includes(query)) continue;
    const button = document.createElement('button');
    const detail = document.createElement('small');
    detail.textContent = domain + ' · 窗口 ' + tab.windowId + ' / 标签 ' + (tab.index + 1);
    button.append(title, detail);
    button.onclick = () => choose(tab);
    options.append(button);
  }
  status.textContent = options.childElementCount ? '' : '没有匹配的网页';
}

async function load() {
  selected = undefined;
  status.textContent = '';
  select('scope').hidden = true;
  const granted = await chrome.permissions.contains({ permissions: ['tabs'] });
  allow.hidden = granted;
  if (!granted) {
    candidates = [];
    options.replaceChildren();
    select('summary').textContent = '';
    search.hidden = select('back').hidden = select('confirm').hidden = true;
    return;
  }
  candidates = await chrome.tabs.query({ windowType: 'normal' });
  search.hidden = options.hidden = false;
  select('summary').textContent = '';
  select('back').hidden = select('confirm').hidden = true;
  render();
  search.focus();
}

allow.onclick = async () => {
  if (await chrome.permissions.request({ permissions: ['tabs'] })) await load();
  else status.textContent = '未获标签页访问许可。可取消并返回工作台。';
};
chrome.permissions.onRemoved.addListener(() => { void load(); });
search.oninput = render;
select('cancel').onclick = () => finish();
select('back').onclick = load;
select('confirm').onclick = async () => {
  const target = selected;
  if (!target) return;
  const url = new URL(target.url);
  const permission = { origins: [url.protocol + '//' + url.hostname + '/*'] };
  if (!await chrome.permissions.request(permission).catch(() => false)) {
    status.textContent = '未获站点访问许可，请重试或取消。';
    return;
  }
  const tab = await chrome.tabs.get(target.id).catch(() => null);
  if (target !== selected || !tab?.url || tab.pendingUrl || tab.url !== selected.url || tab.title !== selected.title) {
    select('confirm').hidden = true;
    status.textContent = '页面已关闭或变化，请重新选择。';
    return;
  }
  await finish({
    title: safeTitle(tab), tabId: tab.id, url: tab.url,
    scope: select('selection').checked ? 'selection' : 'document',
  });
};

const receiver = await info();
if (!receiver) window.close();
else {
  select('receiver').textContent = '共享给 ' + receiver.label;
  const current = receiver.current && await chrome.tabs.get(receiver.current).catch(() => null);
  if (eligible(current)) choose(current);
  else await load();
  // Keep the MV3 worker's pending response alive only while confirming.
  setInterval(async () => { if (!await info()) window.close(); }, 20000);
}
