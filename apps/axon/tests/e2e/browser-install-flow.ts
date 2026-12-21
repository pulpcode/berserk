import { expect, type Page } from '@playwright/test';

export async function checkInstallation(work:Page) {
  await work.bringToFront();
  const button=(name:string)=>work.getByRole('button',{name,exact:true});
  const draft=work.getByRole('textbox',{name:'发送消息'});
  const guide=work.locator('.browser-install');
  const start=work.url();
  await draft.fill('保留这个草稿');
  await button('设置').click({timeout:6000});
  await button('浏览器扩展').click({timeout:6000});
  await expect(guide).toContainText('已连接');
  await expect(guide.locator('a')).toHaveAttribute('href',/\/api\/extensions\/chrome\/axon-[.0-9]+\.zip/);
  await button('重新检测').click();
  await expect(guide).toContainText('已连接');
  await button('关闭面板').click();
  // Only suppress extension replies in this document, simulating a new install.
  await work.addInitScript(()=>{
    if(sessionStorage.getItem('simulateDisconnect')==='1') window.addEventListener('message',e=>{
      if(e.data?.type==='axon-browser-response' && sessionStorage.getItem('simulateDisconnect')==='1') e.stopImmediatePropagation();
    },true);
  });
  await work.evaluate(()=>sessionStorage.setItem('simulateDisconnect','1'));
  await work.reload();
  await expect(draft).toHaveValue('保留这个草稿');
  const open=async()=>{
    await button('添加文件或能力').click({timeout:6000});
    await work.locator('.reference-menu').getByText('引用网页').click({timeout:5000});
    await expect(guide).toBeVisible();
  };
  await open();
  await expect(guide).toContainText('未连接');
  await button('关闭面板').click();
  await expect(draft).toHaveValue('保留这个草稿');
  await open();
  // Headless persistent contexts keep this page visible. Simulate the return
  // event only. The extension and its handshake are real.
  await work.evaluate(()=>{
    sessionStorage.removeItem('simulateDisconnect');
    window.dispatchEvent(new Event('focus'));
  });
  await expect(guide).toContainText('已连接');
  await expect(button('选择网页')).toBeVisible();
  // Change only the handshake received by this disposable document. Keep
  // Chrome's actual policies and the installed extension unchanged.
  await work.evaluate(()=>{
    window.addEventListener('message',event=>{
      if(event.data?.type!=='axon-browser-response' || !event.data.capabilities) return;
      const mode=sessionStorage.getItem('testCapabilities');
      if(mode==='old') event.data.version='0.0.1';
      if(mode==='limited') event.data.capabilities.act=false;
    },true);
  });
  for(const [mode,label] of [['old','版本不匹配，请更新'],['limited','已连接，操作能力受限'],['current','已连接v']]){
    await work.evaluate(value=>sessionStorage.setItem('testCapabilities',value),mode);
    await button('重新检测').click();
    await expect(guide.getByRole('status')).toContainText(label);
    await expect(button('选择网页')).toHaveCount(mode==='old'?0:1);
    await expect(draft).toHaveValue('保留这个草稿');
  }
  await expect(guide).toContainText('若策略禁止，请联系管理员');
  await work.evaluate(()=>sessionStorage.removeItem('testCapabilities'));
  console.log('PASS: outdated and limited handshakes, update recovery and policy guidance');
  await button('刷新工作台').click();
  await expect(guide).toHaveCount(0);
  await expect(work.locator('.browser-reference')).toHaveCount(0);
  await expect(draft).toHaveValue('保留这个草稿');
  expect(work.url()).toBe(start);
  await expect(button('断开网页授权')).toHaveCount(0);
  console.log('PASS: settings and composer install, retry, cancel, focus, refresh, draft and no implicit grant');
}
