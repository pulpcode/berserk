/* global chrome */
const port = chrome.runtime.connect({name:'control-prompt'});
const form = document.querySelector('form');
port.onDisconnect.addListener(() => window.close());
port.onMessage.addListener(({site, page, receiver, state}) => {
  document.querySelector('strong').textContent = site;
  document.querySelector('#page').textContent = page;
  document.querySelector('#receiver').textContent = receiver;
  document.querySelector('p').textContent = '仅限此标签页的上述网站，可观察、点击、输入及滚动。同源查询跳转后可继续读取和操作，手动换页请重新关联。控件信息可能发送给模型，提交和不明操作仍需逐次审批。Chrome 将显示调试提示。';
  const downloads = document.querySelector('#downloads');
  downloads.hidden = false;
  downloads.onclick = async () => {
    const allowed = await chrome.permissions.request({permissions:['downloads']});
    downloads.textContent = allowed ? '本机下载已启用，仍需逐次确认' : '未授权本机下载';
  };
  if (state === 'stopped') {
    document.querySelector('h1').textContent = '网页操作已停止';
    document.querySelector('p').textContent = '点击「我来操作」可撤销操作许可并返回网页。关闭窗口会保留已有的会话许可。';
    downloads.hidden = true;
    document.getElementById('stop').textContent = '关闭';
    window.addEventListener('blur', () => window.close(), {once:true});
    return;
  }
  form.hidden = state !== 'ask';
  document.querySelector('#controls').style.display = form.hidden ? 'flex' : 'none';
  document.querySelector('h1').textContent = state === 'ask' ? '允许 Axon 操作此网站？'
    : state === 'waiting' ? '正在操作，等待网页结果…' : state === 'connected' ? '已连接 · 网页操作' : '正在连接…';
});
form.onsubmit = event => {
  event.preventDefault();
  form.hidden = true;
  port.postMessage(new FormData(form).get('duration'));
};
for (const id of ['deny','stop','take','revoke']) {
  document.getElementById(id).onclick = () => port.postMessage(id);
}
