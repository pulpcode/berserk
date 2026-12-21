import { checkControl } from './browser-control-flow';
import type { BrowserContext, FrameLocator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import type { Context } from '@earendil-works/pi-ai';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { CapturedCall, Reply } from '../pi/fake-runtime';

// Only the provider is simulated. The second model turn must see the real tool result.
export function browserReply(context: Context): Reply | undefined {
  const last = context.messages.at(-1);
  const request = JSON.stringify(context.messages.findLast(m=>m.role==='user')?.content || '');
  if (request.includes('隔离操作验证')) {
    if (last?.role==='user') return {tools:[{name:'browser_snapshot',arguments:{}}]};
    if (last?.role==='toolResult' && last.toolName==='browser_snapshot') {
      if (request.includes('模型超时')) return {error:'Test provider deadline exceeded',delayMs:600};
      if (request.includes('模型无响应')) return {waitForAbort:true};
      const target = request.includes('查询') ? '查询水位' : '保存记录';
      const ref = JSON.stringify(last.content).match(new RegExp('(e[0-9]+) '+target+' button'))?.[1];
      if (!ref) return {text:'没有找到控件'};
      const click = {name:'browser_click',arguments:{ref}};
      return {tools:request.includes('混合') ? [click,{name:'browser_read',arguments:{}}] : [click]};
    }
    if (last?.role==='toolResult') return {text:'隔离回执 '+(JSON.stringify(last.content).includes('sent /') ? '派发' : '阻止')};
  }
  if (last?.role === 'user' && JSON.stringify(last.content).includes('观察查询按钮')) {
    return { tools: [{ name: 'browser_snapshot', arguments: {} }] };
  }
  if (last?.role === 'toolResult' && last.toolName === 'browser_snapshot') {
    const value = JSON.stringify(last.content);
    if (value.includes(blocked) || value.includes('backendNodeId') || !value.includes('查询水位 button')) return {text:'观察失败'};
    if (value.includes('s1')) return { tools: [{ name:'browser_snapshot',arguments:{} }] };
    return { text: value.includes('s2') ? '已复核查询按钮' : '缺少新一代观察' };
  }
  if (last?.role === 'toolResult' && last.toolName === 'browser_read') {
    const payload = last.content.map(c => c.type === 'text' ? c.text : '').join('');
    if (payload.includes('长文起点')) return {tools:[{name:'browser_read',arguments:{page:2}}]};
    if (payload.includes('末段校验完成')) return {text:'已核对末段'};
    const level = payload.match(/6\.(42|68)/)?.[0];
    if (payload.includes('南桥') && level) return { text: '南桥水位 ' + level + ' 米' };
    if (payload.includes('已核对选区')) return { text: '收到所选段落' };
    return { text: '未取得页面数据' };
  }
  if (last?.role === 'user' && JSON.stringify(last.content).includes('普通追问')) return { text: '仅参考历史' };
  if (last?.role === 'user' && /读取最新水情|读取选区/.test(JSON.stringify(last.content))) {
    return { tools: [{ name: 'browser_read', arguments: {} }] };
  }
}

const privateMarker = 'UNSELECTED-' + randomUUID();
const blocked = 'HIDDEN-' + randomUUID();
const linkToken = 'URL-' + randomUUID();

async function mockSite() {
  const server = createServer((req, res) => {
    const name = req.url?.startsWith('/private') ? privateMarker : '南桥水情';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>${name}</title><main>
      <h1>水情监测</h1><button onclick="this.dataset.count=Number(this.dataset.count||0)+1">查询水位</button>
      <button onclick="this.dataset.count=Number(this.dataset.count||0)+1">保存记录</button><p>已核对选区</p>
      <input type="password" value="${blocked}"><div hidden>${blocked}</div>
      <table><tr><th>站点</th><th>水位(m)</th></tr>
      <tr><td>南桥</td><td id="level">6.42</td></tr></table></main>`);
  });
  await new Promise<void>(resolve => server.listen(process.argv.includes('--actions') ? 4319 : 0, '127.0.0.1', resolve));
  return { server, site: 'http://127.0.0.1:' + (server.address() as AddressInfo).port };
}

export async function checkReads(context: BrowserContext, panel: Page, frame: FrameLocator,
  origin: string, sessionId: string, anotherSession: string, calls: CapturedCall[], workspaceId: string, extension?: string) {
  const { server, site } = await mockSite();
  const messages: string[] = [];
  const bodies: string[] = [];
  const work = await context.newPage();
  const target = await context.newPage();
  const hidden = await context.newPage();
  context.on('request', req => {
    if (req.url().startsWith(origin + '/api/')) {
      messages.push(req.url(), req.postData() || '');
      if (req.url().endsWith('/browser-read') && req.postDataJSON()?.result) bodies.push(req.postData()!);
    }
  });
  try {
    await target.goto(site + '/water?secret=' + linkToken);
    await hidden.goto(site + '/private');
    await work.setViewportSize({ width: 1440, height: 960 });
    await work.goto(origin + '/?session=' + sessionId);
    work.on('pageerror', error => console.error(error.message));
    const button = (host: Page | FrameLocator, name: string) => host.getByRole('button', { name, exact: true });
    const input = (host: Page | FrameLocator) => host.getByRole('textbox', { name: '发送消息', exact: true });
    // Challenge the bridge directly, including a valid handle in the wrong session.
    const challenge = (host: Page | FrameLocator, session: string, handle?: string) =>
      input(host).evaluate(async (_, args) => {
        const { viewId } = await (await fetch('/api/auth/session')).json();
        const id = crypto.randomUUID();
        const origin = parent === window ? location.origin : location.ancestorOrigins[0];
        return new Promise<{status: string; handle?: string; result?: unknown}>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Bridge timeout')), 5000);
          const controller = new AbortController();
          window.addEventListener('message', event => {
            if (event.source !== parent || event.origin !== origin ||
                event.data?.type !== 'axon-browser-response' || event.data.id !== id) return;
            clearTimeout(timer);
            controller.abort();
            resolve(event.data);
          }, { signal: controller.signal });
          parent.postMessage({ type: 'axon-browser-request', id, viewId,
            action: args.handle ? 'read' : 'ping', ...args }, origin);
        });
      }, { sessionId: session, handle });
    const open = async () => {
      await work.bringToFront();
      const next = context.waitForEvent('page', { timeout: 8000 });
      await button(work, '@网页').click({ timeout: 6000 });
      const picker = await next;
      await expect(picker.getByRole('button', { name: /南桥水情/ })).toBeVisible();
      return picker;
    };
    const choose = async (picker: Page) => {
      await picker.getByRole('button', { name: /南桥水情/ }).click();
      await button(picker, '确认选择').click();
    };
    if (extension && process.argv.includes('--focus')) {
      await choose(await open());
      await expect(button(work, '更换网页')).toBeVisible();
      return await checkControl(work,target,sessionId,extension);
    }
    if (extension) await (await import('./browser-install-flow.js')).checkInstallation(work);
    await input(work).fill('读取最新水情');
    const first = await open();
    await expect(first.locator('#receiver')).toContainText(sessionId.slice(0, 8));
    await expect(first.getByText(privateMarker, { exact: false })).toBeVisible();
    await button(first, '取消').click();
    await expect(input(work)).toHaveValue('读取最新水情');
    await expect(button(work, '更换网页')).toHaveCount(0);
    await choose(await open());
    await expect(button(work, '更换网页')).toBeVisible();
    if (extension) {
      await checkControl(work, target, sessionId, extension);
      await input(work).fill('读取最新水情');
    }
    const composer = work.locator('form.composer');
    await composer.screenshot({ path: 'test-results/work-reference.png' });
    await expect(button(work, '断开网页授权')).toBeVisible();
    const replacement = context.waitForEvent('page', { timeout: 8000 });
    await button(work, '更换网页').click();
    await button(await replacement, '取消').click();
    await work.bringToFront();
    await expect(button(work, '更换网页')).toBeEnabled();
    expect(bodies).toHaveLength(0);
    const grant = await challenge(work, sessionId);
    expect(grant.handle).toBeTruthy();
    expect(await challenge(work, anotherSession, grant.handle)).toMatchObject({ status: 'unavailable' });
    await input(work).press('Enter');
    await expect(work.getByText('南桥水位 6.42 米', { exact: true })).toBeVisible({ timeout: 18000 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('水位(m)');
    await expect(work.getByText(/已读取 南桥水情/)).toBeVisible();
    expect(messages.join('')).not.toContain(grant.handle!);
    expect(JSON.stringify(calls)).not.toContain(grant.handle!);
    console.log('PASS: workbench consent, tool call, table and grounded answer');

    await target.locator('#level').evaluate(el => { el.textContent = '6.68'; });
    await input(work).fill('普通追问');
    await input(work).press('Enter');
    await expect(work.getByText('仅参考历史', { exact: true })).toBeVisible();
    expect(bodies).toHaveLength(1);
    await expect(work.getByText('本轮未读取网页')).toBeVisible({ timeout: 6000 });
    await input(work).fill('读取最新水情');
    await input(work).press('Enter');
    await expect(work.getByText('南桥水位 6.68 米', { exact: true })).toBeVisible({ timeout: 18000 });
    expect(bodies).toHaveLength(2);
    await button(work, '断开网页授权').click();
    await expect(button(work, '@网页')).toBeVisible();
    expect(await challenge(work, sessionId, grant.handle)).toMatchObject({ status: 'unavailable' });
    await input(work).fill('普通追问');
    await input(work).press('Enter');
    await expect(work.getByText('仅参考历史', { exact: true })).toHaveCount(2);
    expect(bodies).toHaveLength(2);
    await choose(await open());
    await expect(button(work, '更换网页')).toBeVisible();
    await target.reload();
    await expect(button(work, '@网页')).toBeVisible();
    await target.locator('#level').evaluate(el => { el.textContent = '6.68'; });
    await choose(await open());
    await expect(button(work, '更换网页')).toBeVisible();
    console.log('PASS: workbench retains grant across turns, cancel replacement, revoke and navigation');
    await work.close();
    await panel.bringToFront();
    await panel.reload();
    const switchTo = async (id: string, allow = false) => {
      await target.bringToFront();
      await button(frame, '切换对话').click({ timeout: 5000 });
      await frame.getByLabel('工作空间', {exact:true}).selectOption(workspaceId);
      await frame.getByLabel('对话', {exact:true}).selectOption(id);
      const read = panel.getByLabel('允许读取当前网页');
      await expect(read).toBeChecked();
      if (!allow) await read.uncheck();
      await expect(panel.locator('#enter-chat')).toBeEnabled();
      if (allow) {
        await expect(panel.locator('#recipient')).toContainText(id.slice(0, 8));
        await panel.screenshot({ path: 'test-results/companion-consent.png' });
      }
      await button(panel, allow ? '授权并进入对话' : '进入对话').click({ timeout: 5000 });
      await expect(panel.locator('#entry')).toBeHidden();
      await expect(panel.getByRole('dialog')).toHaveCount(0);
      await panel.bringToFront();
    };
    const link = button(frame, '关联当前网页');
    const unlink = button(frame, '断开网页授权');
    const dialog = panel.getByRole('dialog');
    const confirm = async (selection = false) => {
      await expect(dialog).toContainText('南桥水情');
      if (selection) await dialog.getByRole('checkbox', { name: /选中/ }).check();
      await button(panel, '确认关联').click({timeout:5000});
      await panel.bringToFront();
      await expect(unlink).toBeVisible();
    };
    await expect(link).toBeVisible();
    // A workbench-only grant never opts a panel into continuous reading.
    expect((await challenge(frame, sessionId)).handle).toBeUndefined();
    await switchTo(anotherSession);
    await expect(link).toBeVisible();
    await target.bringToFront();
    await button(frame, '切换对话').click();
    await expect(panel.getByLabel('允许读取当前网页')).toBeChecked();
    await button(panel, '取消').click();
    await expect(link).toBeVisible();
    await switchTo(sessionId, true);
    await expect(unlink).toBeVisible();
    await expect(frame.getByText('南桥水位 6.42 米', { exact: true })).toBeVisible();
    const panelGrant = await challenge(frame, sessionId);
    expect(panelGrant.handle).toBeTruthy();
    await panel.reload();
    await expect(unlink).toBeVisible();
    console.log('PASS: inline consent, cancellation, explicit panel access, reload');
    const worker = context.serviceWorkers()[0];
    await target.bringToFront();
    const floating = target.locator('[data-axon-selection]');
    const selectText = async () => {
      await target.locator("h1").click();
      const box = (await target.locator('p').boundingBox())!;
      await target.mouse.move(box.x + 1, box.y + box.height / 2);
      await target.mouse.down();
      await target.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 10 });
      await target.mouse.up();
    };
    const beforeSelection = await worker.evaluate('globalThis.selectionSeen');
    await selectText();
    await expect(floating).toBeVisible();
    expect(await worker.evaluate('globalThis.selectionSeen')).toBe(beforeSelection);
    await target.keyboard.press('Escape');
    await expect(floating).toHaveCount(0);
    await selectText();
    await expect(floating).toBeVisible();
    await target.screenshot({ path: 'test-results/axon-selection.png' });
    await floating.click({ timeout: 4000 });
    await expect.poll(() => worker.evaluate('globalThis.selectionSeen')).toBe('已核对选区');
    await worker.evaluate(`(async () => {
      const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
      await chrome.sidePanel.close({tabId:tab.id});
    })()`);
    console.log('PASS: floating selection, Escape, native opening and selected text');
    await panel.bringToFront();
    await worker.evaluate(`(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await globalThis.testSelection({menuItemId:'axon-ask-selection',
        pageUrl:'https://water.example/report',selectionText:'仅引用这一句'}, tab);
    })()`);
    await expect(frame.locator('.web-selection')).toBeVisible();
    await expect(frame.locator('.companion-source')).toBeHidden();
    await panel.screenshot({ path: 'test-results/companion-quote.png' });
    await expect(frame.getByText('随本条发送')).toBeVisible();
    await input(frame).fill('普通追问');
    await input(frame).press('Enter');
    await expect(frame.getByText('仅参考历史', { exact: true })).toHaveCount(3);
    await expect(frame.locator('.web-selection')).toHaveCount(0);
    await expect(input(frame)).toHaveValue('');
    const sent = calls.filter(c => JSON.stringify(c.context.messages.at(-1)).includes('普通追问')).at(-1);
    expect(JSON.stringify(sent?.context.messages.at(-1))).toContain('仅引用这一句');
    expect(bodies).toHaveLength(2);
    expect(calls.filter(c => JSON.stringify(c.context.messages.at(-1)).includes('普通追问')).at(-1)?.context.tools?.some(t => t.name === 'browser_read')).not.toBe(true);
    await expect(frame.getByText('已关联', {exact:true})).toBeVisible();
    await input(frame).fill('读取最新水情');
    await input(frame).press('Enter');
    await expect(frame.getByText('南桥水位 6.68 米', { exact: true })).toHaveCount(2, { timeout: 18000 });
    const following = calls.slice().reverse().find(c => c.context.messages.at(-1)?.role === 'user' &&
      JSON.stringify(c.context.messages.at(-1)).includes('读取最新水情'));
    expect(following).toBeDefined();
    expect(JSON.stringify(following?.context.messages.at(-1))).not.toContain('仅引用这一句');
    console.log('PASS: visible quote sent once and consumed, next turn restores page access');
    expect(bodies).toHaveLength(3);
    await panel.screenshot({ path: 'test-results/companion-read.png' });
    await target.locator('#level').evaluate(el => { el.textContent = '6.42'; });
    await input(frame).fill('读取最新水情');
    await input(frame).press('Enter');
    await expect(frame.getByText('南桥水位 6.42 米', {exact:true})).toHaveCount(2, {timeout:18000});
    expect(bodies).toHaveLength(4);
    console.log('PASS: panel reads changed page twice without another attachment');
    // A second tab can choose the same conversation but cannot borrow its live page.
    await hidden.bringToFront();
    const otherId = await worker.evaluate<number>('chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(t => t[0].id)');
    const other = await context.newPage();
    await other.goto(panel.url() + '?tab=' + otherId);
    const otherFrame = other.frameLocator('iframe');
    await otherFrame.getByLabel('工作空间', { exact: true }).selectOption(workspaceId);
    await otherFrame.getByLabel('对话', { exact: true }).selectOption(sessionId);
    await button(other, '进入对话').click();
    await expect(button(otherFrame, '关联当前网页')).toBeVisible();
    expect((await challenge(otherFrame, sessionId)).handle).toBeUndefined();
    expect(await challenge(otherFrame, sessionId, panelGrant.handle)).toMatchObject({ status: 'unavailable' });
    expect((await challenge(frame, sessionId)).handle).toBe(panelGrant.handle);
    await other.close();
    await panel.bringToFront();
    console.log('PASS: same conversation in tab B cannot borrow tab A grant');
    await unlink.click();
    await expect(link).toBeVisible();
    expect(await challenge(frame, sessionId, panelGrant.handle)).toMatchObject({ status: 'unavailable' });
    await target.bringToFront();
    await selectText();
    await expect(floating).toHaveCount(0);
    await target.locator('p').evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(range);
    });
    // Keep the synthetic business tab active, as it would be beside the native panel.
    await target.bringToFront();
    await link.click();
    await confirm(true);
    await input(frame).fill('读取选区');
    await input(frame).press('Enter');
    await expect(frame.getByText('收到所选段落', { exact: true })).toBeVisible({ timeout: 18000 });
    expect(bodies).toHaveLength(5);
    expect(bodies[4]).not.toContain('6.42');
    expect(bodies[4]).toContain('已核对选区');
    const selection = await challenge(frame, sessionId);
    expect(selection.handle).toBeTruthy();
    await target.reload();
    expect(await challenge(frame, sessionId, selection.handle)).toMatchObject({ status: 'unavailable' });
    await expect(link).toBeVisible();
    expect(bodies).toHaveLength(5);
    console.log('PASS: wrong session, revoked handle and replaced document rejected');
    await target.bringToFront();
    await link.click();
    await confirm();
    const spa = await challenge(frame, sessionId);
    expect(spa.handle).toBeTruthy();
    await target.evaluate(() => {
      const previous = location.href;
      history.pushState(null, '', '/changed');
      history.replaceState(null, '', previous);
    });
    await expect.poll(async () => (await challenge(frame, sessionId)).handle).toBeUndefined();
    expect(await challenge(frame, sessionId, spa.handle)).toMatchObject({ status: 'unavailable' });
    console.log('PASS: same-document route change invalidates authorization even after URL restoration');
    for (const secret of [blocked, privateMarker, linkToken]) {
      expect(messages.join('')).not.toContain(secret);
      expect(JSON.stringify(calls)).not.toContain(secret);
    }
    console.log('PASS: independent companion, refresh, selection-only, revoke and privacy');
    await target.bringToFront();
    await button(frame, '新建对话').click();
    await expect(panel.getByLabel('允许读取当前网页')).toBeChecked();
    await expect(panel.locator('#recipient')).toContainText('新对话');
    await panel.screenshot({ path: 'test-results/companion-new.png' });
    await button(panel, '授权并进入对话').click({ timeout: 5000 });
    await expect(unlink).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await target.evaluate(() => {
      const paragraph = document.createElement('p');
      paragraph.textContent = '长文起点' + '水'.repeat(12000);
      const report = document.createElement('iframe');
      report.srcdoc = '<p>末段校验完成</p>';
      document.querySelector('main')!.append(paragraph,report);
    });
    await input(frame).fill('读取最新水情');
    await input(frame).press('Enter');
    await expect(frame.getByText('已核对末段',{exact:true})).toBeVisible({timeout:18000});
    expect(bodies.at(-2)).toContain('"nextPage":2');
    expect(bodies.at(-1)).toContain('"page":2');
    console.log('PASS: same-turn continuation reaches the embedded report');
    await unlink.click();
    await expect(link).toBeVisible();
    await switchTo(sessionId);
    await expect(input(frame)).toBeVisible();
    console.log('PASS: new conversation with one-click page consent');
    await target.bringToFront();
    await button(frame, '切换对话').click();
    await expect(panel.locator('#web-title')).toContainText('南桥水情');
    await worker.evaluate(`(async () => {
      const [tab] = await chrome.tabs.query({ active:true, lastFocusedWindow:true });
      await globalThis.testSelection({menuItemId:'axon-ask-selection',
        pageUrl:'https://water.example/report',selectionText:'仅限选区'}, tab);
    })()`);
    await expect(panel.getByLabel('允许读取当前网页')).not.toBeChecked();
    await button(panel, '取消').click();
    await panel.bringToFront();
    console.log('PASS: pending quote does not opt into full-page access');
  } finally {
    await Promise.all([target, hidden, work].map(p => p.close()));
    server.close();
  }
}
