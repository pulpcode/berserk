import { expect, type Page } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function checkControl(work: Page, target: Page, sessionId: string, extension: string) {
  const context = work.context();
  const worker = context.serviceWorkers()[0];
  const meta = await work.evaluate(async () => (await fetch('/api/extensions/chrome/version')).json());
  const response = await context.request.get(new URL(meta.path, work.url()).href, {ignoreHTTPSErrors:true});
  expect(response.status()).toBe(200);
  const zip = unzipSync(await response.body());
  const manifest = JSON.parse(strFromU8(zip['manifest.json']));
  expect(manifest.version).toBe(meta.version);
  expect(manifest.permissions).toContain('debugger');
  expect(manifest.homepage_url).toBe(new URL(work.url()).origin + '/');
  expect(strFromU8(zip['driver.js'])).toBe(await readFile(join(extension, 'driver.js'), 'utf8'));
  const forged = await work.evaluate(async id => {
    const auth = await (await fetch('/api/auth/session')).json();
    return (await fetch('/api/sessions/' + id + '/browser-control', {method:'POST',
      headers:{'content-type':'application/json','x-axon-view':auth.viewId,'x-csrf-token':auth.csrf},
      body:JSON.stringify({phase:'prepare',site:'https://business.example',binding:'a'.repeat(64),browserReadId:crypto.randomUUID()})})).status;
  },sessionId);
  expect(forged).toBe(403);
  const attached = () => worker.evaluate<boolean>(`(async () => {
    const [tab] = await chrome.tabs.query({title:'南桥水情'});
    if (!tab) throw Error('target gone');
    try { await chrome.debugger.sendCommand({tabId:tab.id},'Page.getFrameTree'); return true; }
    catch { return false; }
  })()`);
  const input = work.getByRole('textbox',{name:'发送消息'});
  const stop = work.getByRole('button',{name:'停止回复',exact:true});
  const begin = async () => {
    await work.bringToFront();
    await input.fill('通道验证 ' + crypto.randomUUID());
    await work.getByRole('button',{name:'发送消息',exact:true}).click({timeout:6000});
    await expect(stop).toBeVisible();
    const popup = context.waitForEvent('page',{timeout:8000});
    await work.getByRole('button',{name:'测试操作连接'}).click({timeout:5000});
    return await popup;
  };
  const end = async () => {
    await work.bringToFront();
    await stop.click({timeout:5000});
    await expect(stop).toHaveCount(0);
    await expect.poll(attached).toBe(false);
  };
  if (process.argv.includes('--focus')) {
    const granted = () => worker.evaluate<boolean>("chrome.storage.session.get(null).then(s=>Object.keys(s).some(k=>k.startsWith('control:')))");
    for (const mode of ['other','reuse','direct','focus','close','reuse','focus','focus']) {
      const popup = await begin();
      if(mode!=='reuse') await popup.getByText('允许操作').click({timeout:5000});
      await expect(popup.locator('h1')).toContainText('已连接');
      expect(await granted()).toBe(true);
      expect(await attached()).toBe(true);
      let other;
      if (mode==='focus' || mode==='close') {
        const id=await popup.evaluate<number>('chrome.windows.getCurrent().then(w=>w.id)');
        await worker.evaluate('chrome.windows.update('+id+',{focused:true})');
        await work.waitForTimeout(600);
        await expect(popup.locator('h1')).toHaveText('网页操作已停止');
        expect(await attached()).toBe(false);
        expect(await granted()).toBe(true);
      } else if (mode==='other') {
        other=await worker.evaluate<number>("chrome.windows.create({focused:true}).then(w=>w.id)");
        await expect.poll(attached).toBe(false);
      }
      const closed=popup.isClosed();
      const clicked=mode!=='other' && mode!=='close';
      if(clicked) await popup.getByRole('button',{name:'我来操作',exact:true}).click({timeout:2000});
      if(mode==='close') await popup.getByRole('button',{name:'关闭',exact:true}).click();
      await expect.poll(()=>popup.isClosed()).toBe(true);
      await expect.poll(attached).toBe(false);
      if(other) await worker.evaluate('chrome.windows.remove('+other+')');
      await end();
      const retained=await granted();
      console.log(JSON.stringify({mode,closed,clicked,retained,detached:!await attached()}));
      expect(retained).toBe(mode==='other' || mode==='close');
    }
    return;
  }
  expect(await attached()).toBe(false);
  // Replay the initiating document's full notification in a second Axon tab.
  const second = await context.newPage();
  await second.goto(work.url());
  await work.evaluate(() => window.addEventListener('message', event => {
    if (event.source === window && event.data?.action === 'arm') Reflect.set(window,'armedTurn',event.data);
  }));
  const denied = await begin();
  const notification = await work.evaluate(() => Reflect.get(window,'armedTurn'));
  expect(await second.evaluate(data => new Promise(resolve => {
    window.addEventListener('message', e => {
      if (e.data?.id === data.id && e.data.type === 'axon-browser-response') resolve(e.data.status);
    });
    window.postMessage(data,location.origin);
    setTimeout(() => resolve('timeout'),3000);
  }),notification)).toBe('unavailable');
  await second.close();
  await expect(denied.getByLabel('当前会话')).toBeChecked();
  await expect(denied.locator('#downloads')).toBeHidden();
  await expect(denied.locator('main')).not.toContainText(sessionId.slice(0,8));
  await denied.screenshot({path:'test-results/work-permission.png'});
  await denied.setViewportSize({width:1360,height:800});
  expect((await denied.locator('main').boundingBox())!.width).toBeLessThanOrEqual(440);
  expect((await denied.locator('#allow').boundingBox())!.y).toBeLessThan(400);
  await denied.getByText('拒绝').click();
  await expect.poll(() => denied.isClosed()).toBe(true);
  await end();
  const prompt = await begin();
  await prompt.getByLabel('仅本次').check();
  await prompt.getByText('允许操作').click();
  await expect(prompt.locator('h1')).toContainText('已连接');
  expect(await attached()).toBe(true);
  expect(await target.locator('#level').textContent()).toBe('6.42');
  // A different browser window must interrupt the attachment without a UI stop.
  const other = await worker.evaluate<number>("chrome.windows.create({focused:true}).then(win => win.id)");
  await expect.poll(attached).toBe(false);
  await worker.evaluate('chrome.windows.remove(' + other + ')');
  await end();
  const takeover = await begin();
  await takeover.getByText('允许操作').click();
  await expect(takeover.locator('h1')).toContainText('已连接');
  await takeover.getByText('我来操作').click();
  await expect.poll(attached).toBe(false);
  await end();
  // Simulate Chrome's cancel notification at the extension boundary. The
  // attachment and storage are real. Do not interact with the user's profile.
  await worker.evaluate(`const event = chrome.debugger.onDetach;
    globalThis.originalListen = event.addListener;
    event.addListener = function(listener) {
      globalThis.notifyCancel = listener;
      return globalThis.originalListen.call(this,listener);
    };`);
  const cancelled = await begin();
  await cancelled.getByText('允许操作').click();
  await expect(cancelled.locator('h1')).toContainText('已连接');
  expect(await attached()).toBe(true);
  await worker.evaluate(`(async()=>{
    chrome.debugger.onDetach.addListener = globalThis.originalListen;
    const [tab] = await chrome.tabs.query({title:'南桥水情'});
    globalThis.notifyCancel({tabId:tab.id},'canceled_by_user');
    delete globalThis.notifyCancel;
    delete globalThis.originalListen;
  })()`);
  await expect.poll(attached).toBe(false);
  await end();
  const session = await begin();
  await session.getByText('允许操作').click({timeout:5000});
  console.log('PASS: simulated Chrome cancel event revoked permit and released real attachment');
  await expect(session.locator('h1')).toContainText('已连接');
  await end();
  const reused = await begin();
  await expect(reused.locator('h1')).toContainText('已连接');
  await reused.close();
  await expect.poll(attached).toBe(false);
  await end();
  // Delay only the browser's attach response in this disposable test profile.
  await worker.evaluate(`globalThis.originalAttach = chrome.debugger.attach;
    chrome.debugger.attach = async (...args) => {
      await globalThis.originalAttach(...args);
      await new Promise(resolve => { globalThis.resumeAttach = resolve; });
    };`);
  const late = await begin();
  await expect.poll(() => worker.evaluate('typeof globalThis.resumeAttach')).toBe('function');
  await late.close();
  await worker.evaluate('chrome.debugger.attach = globalThis.originalAttach; globalThis.resumeAttach()');
  await expect.poll(attached).toBe(false);
  await end();
  const interrupted = await begin();
  await expect(interrupted.locator('h1')).toContainText('已连接');
  await worker.evaluate(`globalThis.originalFetch = fetch;
    globalThis.fetch = (url, options) => url.toString().endsWith('/browser-control')
      ? Promise.reject(Error('test disconnect')) : originalFetch(url, options);`);
  await expect.poll(attached).toBe(false);
  await worker.evaluate('globalThis.fetch = globalThis.originalFetch');
  await end();
  await work.getByRole('button',{name:'撤销操作许可'}).click({timeout:5000});
  const revoked = await begin();
  await expect(revoked.getByText('允许操作')).toBeVisible();
  await revoked.getByText('拒绝').click();
  await end();
  const next = context.waitForEvent('page',{timeout:12000});
  await input.fill('观察查询按钮');
  await work.getByRole('button',{name:'发送消息',exact:true}).click({timeout:6000});
  const consent = await next;
  await consent.getByLabel('仅本次').check({timeout:5000});
  await consent.getByText('允许操作').click();
  await expect(work.getByText('已复核查询按钮',{exact:true})).toBeVisible({timeout:12000});
  await expect.poll(attached).toBe(false);
  await work.bringToFront();
  if (process.argv.includes('--actions')) {
    const query = target.getByText('查询水位',{exact:true});
    const save = target.getByText('保存记录',{exact:true});
    for (const step of ['查询','混合查询','拒绝保存','干预保存','接管保存','撤权保存','同意保存','模型超时','模型无响应']) {
      const dialog = ['查询','撤权保存','同意保存'].includes(step) ? context.waitForEvent('page',{timeout:12000}) : undefined;
      await work.bringToFront();
      await input.fill('隔离操作验证 '+step);
      await work.getByRole('button',{name:'发送消息',exact:true}).click({timeout:6000});
      if (dialog) await (await dialog).getByText('允许操作').click({timeout:8000});
      await expect(stop).toBeVisible({timeout:5000});
      if (step==='模型超时' || step==='模型无响应') {
        await expect.poll(attached,{timeout:8000}).toBe(true);
        if (step==='模型无响应') {
          // Stop an unfinished turn without bringing the workbench tab to the front.
          await stop.evaluate(button=>(button as HTMLButtonElement).click());
          await expect.poll(attached).toBe(false);
        }
      }
      if (step.endsWith('保存')) {
        // A historical review also contains the title. Wait for the live approval.
        const decision = work.getByRole('button',{name:step==='拒绝保存'?'拒绝':'确认执行',exact:true});
        await expect(decision).toBeVisible({timeout:12000});
        expect(await save.getAttribute('data-count')).toBeNull();
        if (step==='干预保存') {
          // Same label and element, different business object while approval is outstanding.
          await save.evaluate(node=>node.setAttribute('data-record','user-changed'));
        }
        const interrupt = step==='接管保存' || step==='撤权保存';
        if (interrupt) {
          const prompt = context.pages().find(p=>p.url().startsWith(new URL('control.html',worker.url()).href));
          expect(prompt).toBeTruthy();
          expect(await attached()).toBe(true);
          await prompt!.getByRole('button',{name:step==='接管保存'?'我来操作':'撤销许可',exact:true}).click({timeout:3000});
          await expect.poll(attached).toBe(false);
          await expect.poll(()=>worker.evaluate("chrome.storage.session.get(null).then(s=>Object.keys(s).filter(k=>k.startsWith('control:')).length)")).toBe(0);
          // A late approval must never reach the business page after takeover.
          await work.bringToFront();
        }
        if (!interrupt || await decision.isVisible()) await decision.click({timeout:5000});
      }
      await expect(stop).toHaveCount(0,{timeout:18000});
      await expect.poll(attached).toBe(false);
      expect(await query.getAttribute('data-count')).toBe('1');
      expect(await save.getAttribute('data-count')).toBe(['同意保存','模型超时','模型无响应'].includes(step)?'1':null);
    }
    console.log('PASS: takeover and revocation during approval, zero late save, fresh consent required, provider error and cancellation detached');
    await work.bringToFront();
    await work.getByRole('button',{name:'撤销操作许可'}).click({timeout:5000});
    console.log('PASS: Pi automatic query, mixed batch blocked, rejected save, changed target invalidated, one approved save');
  }
  console.log('PASS: Pi browser_snapshot twice via approved extension, fresh generation, filtered result and release');
  console.log('PASS: cross-document replay rejected and permission revoked without losing reading');
  console.log('PASS: two windows, cancelled late attach and server disconnect');
  console.log('PASS: production ZIP, forged origin rejected, explicit consent, once/session, focus change and disconnect');
}
