// Run after npm run build. Isolated Chromium profile and authenticated Axon server, no personal tabs.
import { browserReply, checkReads } from './browser-read-flow';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { buildCompanion, deploymentOrigin } from '../../scripts/build-companion';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { createApp } from '../../src/server/app';
import { SessionService } from '../../src/session/session-service';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';

const dir = await mkdtemp(join(tmpdir(), 'axon-companion-'));
const live = process.argv.includes('--qwen');
if (live && !['--https','--read','--actions'].every(arg=>process.argv.includes(arg))) throw Error('Use --https --read --actions with --qwen');
const handoff = process.argv.includes('--handoff');
if (handoff && (live || process.argv.includes('--https'))) throw Error('Run --handoff alone with the local HTTP fixture');
const control = handoff || process.argv.includes('--control');
const reads = control || process.argv.includes('--read');
const tls = process.argv.includes('--https');
const port = tls ? 5198 : 5197;
const origin = (tls ? 'https' : 'http') + '://127.0.0.1:' + port;
const password = randomUUID();
const db = await openDatabase(dir);
const store = new AccessStore(db);
await store.saveAccount({ username: 'probe', seatId: 'probe', displayName: '侧栏验证', seatName: '测试席',
  password, createPublicTask: true, manageModelSettings: false });
const task = store.create(store.identityForSeat('probe')!, {
  title: '水情研判', goal: '验证独立对话', visibility: 'private', clientActionId: randomUUID(),
});
const secondTask = store.create(store.identityForSeat('probe')!, {
  title: '新建空间测试', goal: '验证首次进入', visibility: 'private', clientActionId: randomUUID(),
});
db.close();
const config = testConfig(dir, { port, publicOrigin: origin, trustProxy: tls, seatId: 'probe', chatStreamReconnect: !process.argv.includes('--legacy'),
  auth: { secret: randomUUID(), sessionMs: 3600000 } });
let waitForStop = false;
const fake = await fakeRuntime(config, context => {
  if (context.systemPrompt?.startsWith('预测用户')) return { text: 'NONE' };
  if (JSON.stringify(context.messages.at(-1)).includes('通道验证')) return { waitForAbort:true };
  if (JSON.stringify(context.messages.at(-1)).includes('模拟接纳后失败')) return { error: '模型测试失败' };
  const web = browserReply(context);
  if (web) return web;
  return waitForStop ? { waitForAbort: true } : { text: '侧栏验证完成' };
});
if (live) {
  const settings = JSON.parse(await readFile(process.env.AXON_LAB_SETTINGS!, 'utf8'));
  const model = settings.models.find((item:{model:string})=>item.model==='Qwen4-35B-A3B-oQ4e-mtp');
  const platform = settings.platforms.find((item:{id:string})=>item.id===model.platformId);
  if (platform.baseUrl !== 'http://127.0.0.1:8000/v1' || !settings.credentials[platform.credentialRef]) throw Error('Local Qwen settings required');
  Object.assign(config,{provider:platform.provider,model:model.model,baseUrl:platform.baseUrl,apiKey:settings.credentials[platform.credentialRef],
    httpConfirmed:platform.httpConfirmed,authMode:platform.authMode,contextWindow:model.contextWindow,maxOutputTokens:model.maxOutputTokens});
}
const lab = await SessionService.create(config, live ? undefined : fake.runtime);
const workspace = await lab.workspaces.ensureWorkspace(task.id, 'probe', task.title);
const session = await lab.createSession(workspace.id, 'probe');
const app = await createApp(lab, true);
let gateway: ReturnType<typeof createServer> | undefined;
async function run() {
  const upstream = await app.listen({ port: tls ? 0 : port, host: '127.0.0.1' });
  const extension = join(dir, 'extension');
  const args = ['--disable-extensions-except=' + extension, '--load-extension=' + extension];
  if (tls || control) {
    for (const invalid of ['ftp://example.org', 'http://0.0.0.0', 'http://axon.test/', 'http://*.example.org', 'https://*.example.org', 'https://evil@axon.test', 'https://axon.test/path']) {
      expect(() => deploymentOrigin(invalid)).toThrow();
    }
    await buildCompanion(origin, extension);
    const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
    expect(manifest.homepage_url).toBe(origin + '/');
    expect(manifest.host_permissions).toEqual([new URL(origin).protocol + '//127.0.0.1/*']);
    for (const script of manifest.content_scripts ?? []) expect(script.matches).toEqual(manifest.host_permissions);
  } else {
    await cp('extension', extension, { recursive: true });
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.homepage_url = origin + '/';
    await writeFile(manifestPath, JSON.stringify(manifest));
    const shell = join(extension, 'sidepanel.html');
    const html = await readFile(shell, 'utf8');
    await writeFile(shell, html.replace('http://127.0.0.1:4310', origin));
  }
  if (tls) {
    const key = join(dir, 'private.pem'), cert = join(dir, 'server.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'pipe' });
    const pem = await readFile(cert);
    const spki = new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
    // Only the temporary gateway key is trusted by this isolated test profile.
    args.push('--ignore-certificate-errors-spki-list=' + createHash('sha256').update(spki).digest('base64'));
    gateway = createServer({ key: await readFile(key), cert: pem }, (req, res) => {
      const proxy = request(upstream, { method: req.method, path: req.url,
        headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, response => {
        res.writeHead(response.statusCode!, response.headers);
        response.pipe(res);
      });
      res.on('close', () => proxy.destroy());
      proxy.on('error', () => res.destroy());
      req.pipe(proxy);
    });
    await new Promise<void>((resolve, reject) => {
      gateway!.once('error', reject).listen(port, '127.0.0.1', resolve);
    });
  }
  if (handoff) {
    // Use the unmodified package, before the headless fixture grants permissions.
    const { checkHandoff } = await import('./browser-handoff-flow.js');
    await checkHandoff({ extension, origin, password, workspaceId: workspace.id, sessionId: session.id, calls: fake.calls });
    return;
  }
  if (reads) {
    // Headless Chrome cannot click its native context menu. Dispatch its payload
    // in the disposable worker and test native panel activation separately below.
    const selection = join(extension, 'selection.js');
    const script = await readFile(selection, 'utf8');
    await writeFile(selection, script.replace('chrome.sidePanel.open({ tabId: tab.id })', 'info.pageUrl.startsWith("https://water.example/") ? Promise.resolve() : chrome.sidePanel.open({ tabId: tab.id })')
      .replace('item.viewId = account.viewId;', 'item.viewId = account.viewId; globalThis.selectionSeen = item.text;')
      + '\nglobalThis.testSelection = offerSelection;\n');
    // Grant access only in this disposable test copy, never in the shipped manifest.
    const file = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    manifest.permissions = [...new Set([...manifest.permissions, 'tabs'])];
    manifest.optional_permissions = (manifest.optional_permissions || []).filter((v: string) => v !== 'tabs');
    manifest.host_permissions = [...new Set([...manifest.host_permissions, 'http://127.0.0.1/*'])];
    if (live && process.argv.includes('--sites')) {
      const {sitePatterns}=await import('./browser-sites.js');
      manifest.host_permissions.push(...sitePatterns);
    }
    if (process.argv.includes('--transfers')) {
      manifest.permissions.push('downloads');
      manifest.optional_permissions=manifest.optional_permissions.filter((v:string)=>v!=='downloads');
    }
    await writeFile(file, JSON.stringify(manifest));
  }
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: !process.argv.includes('--focus'), downloadsPath:join(dir,'downloads'),
    // Chrome hit-tests out-of-process frames against the initial window size.
    viewport: { width: 1440, height: 960 }, args,
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 10000 });
    const url = new URL('sidepanel.html', worker.url()).href;
    const page = context.pages()[0];
    await page.setViewportSize({width:380, height:780});
    page.on('pageerror', error => console.error(error.message));
    page.on('response', res => { if (res.status() >= 400) console.warn(res.status(), res.url().split('?')[0]); });
    // Keep the initial iframe on about:blank while the extension scripts start.
    const logs = await context.newCDPSession(page);
    const originErrors: string[] = [];
    logs.on('Log.entryAdded', ({ entry }) => {
      if (entry.text.includes('postMessage') && entry.text.includes('target origin')) originErrors.push(entry.text);
    });
    await logs.send('Log.enable');
    await page.route(origin + '/browser-companion', async route => {
      await new Promise(resolve => setTimeout(resolve, 350));
      await route.continue();
    }, { times: 1 });
    await page.goto(url);
    expect(originErrors).toEqual([]);
    console.log('PASS: delayed iframe startup without premature postMessage');
    const frame = page.frameLocator('iframe[title="Axon 对话"]');
    const login = frame.getByRole('button', { name: '登录', exact: true });
    async function signIn() {
      await frame.getByLabel('席位', { exact: true }).selectOption('probe', { timeout: 10000 });
      await frame.getByLabel('密码', { exact: true }).fill(password);
      await login.click();
      await expect(frame.locator('.browser-companion')).toBeVisible();
    }
    await signIn();
    expect((await context.cookies(origin)).find(cookie => cookie.name === 'axon.session'))
      .toMatchObject({ secure: tls, httpOnly: true, sameSite: 'Strict' });
    console.log('Axon probe', context.browser()?.version(), origin);
    if (process.argv.includes('--focus')) {
      await checkReads(context,page,frame,origin,session.id,secondTask.id,fake.calls,workspace.id,extension);
    } else if (live && process.argv.includes('--sites')) {
      const {checkSites}=await import('./browser-sites.js');
      await checkSites(context,origin,async()=>(await lab.createSession(workspace.id,'probe')).id,dir);
    } else if (live && process.argv.includes('--transfers')) {
      const { checkTransfers }=await import('./browser-transfer-flow.js');
      await checkTransfers(context,origin,session.id,workspace.id,lab.files,dir);
    } else if (live) {
      const { checkQueries } = await import('./browser-query-flow.js');
      await checkQueries(context,page,frame,origin,workspace.id,session.id,(await lab.createSession(workspace.id, "probe")).id,dir);
    } else {
    // Invalidate only the disposable test account's server-side session; browser still has the cookie.
    expect(lab.access!.db.prepare('UPDATE auth_sessions SET expires = 0 WHERE user_id IS NOT NULL').run().changes).toBe(1);
    await page.reload();
    await expect(login).toBeVisible();
    await signIn();
    await page.reload();
    const panel = frame.locator('.browser-companion');
    await expect(panel).toBeVisible();
    for (const width of [320, 420, 560]) {
      await page.setViewportSize({ width, height: 780 });
      await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 380, height: 780 });
    const space = frame.getByLabel('工作空间', { exact: true });
    const conversation = frame.getByLabel('对话', { exact: true });
    await expect(space).toHaveValue('');
    await expect(page.getByLabel('允许读取当前网页')).toBeDisabled();
    await page.screenshot({ path: 'test-results/companion-enter.png' });
    await space.selectOption(workspace.id, { timeout: 6000 });
    await conversation.selectOption(session.id, { timeout: 6000 });
    await page.getByRole('button', { name: '进入对话', exact: true }).click({ timeout: 6000 });
    const input = frame.getByRole('textbox', { name: '发送消息', exact: true });
    await expect(input).toBeVisible();
    await page.reload();
    await expect(input).toBeVisible();
    const approval = frame.locator('.composer-toolbar').getByRole('button', { name: '选择审批模式' });
    await expect(approval).toHaveAttribute('title', /自动审批/);
    await page.setViewportSize({ width: 320, height: 780 });
    await approval.click();
    const modes = frame.getByRole('dialog', { name: '选择审批模式' });
    await expect(modes).toBeVisible();
    await expect(frame.locator('.composer-toolbar')).toHaveJSProperty('scrollWidth',
      await frame.locator('.composer-toolbar').evaluate(el => el.clientWidth));
    await page.screenshot({ path: 'test-results/companion-approval.png' });
    await modes.locator('[data-approval-mode-choice=manual]').click();
    await expect(approval).toHaveAttribute('title', /手动确认/);
    await page.reload();
    await expect(approval).toHaveAttribute('data-approval-mode', 'manual');
    for (const mode of ['plan', 'auto']) {
      await approval.click();
      await modes.locator('[data-approval-mode-choice=' + mode + ']').click();
      await expect(approval).toHaveAttribute('data-approval-mode', mode);
    }
    await page.setViewportSize({ width: 380, height: 780 });
    console.log('PASS: compact approval picker, all modes, persistence and 320px toolbar');
    const fresh = await context.newPage();
    await fresh.goto(url);
    await expect(fresh.frameLocator('iframe').getByLabel('工作空间', { exact: true })).toHaveValue('');
    const freshFrame = fresh.frameLocator('iframe');
    const freshSpace = freshFrame.getByLabel('工作空间', { exact: true });
    await freshSpace.selectOption('task:' + secondTask.id, { timeout: 6000 });
    await fresh.getByRole('button', { name: '进入对话' }).click();
    const switcher = freshFrame.getByRole('button', { name: '切换对话' });
    await expect(switcher).toContainText('新建空间测试', { timeout: 8000 });
    await fresh.reload();
    await expect(switcher).toContainText('新建空间测试');
    await freshFrame.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(freshFrame.getByLabel('对话', { exact: true })).toHaveValue('');
    await fresh.getByRole('button', { name: '取消', exact: true }).click();
    await expect(switcher).toBeVisible();
    await fresh.close();
    await page.bringToFront();
    // Restore the original tab after another tab bound a different conversation.
    await page.reload();
    await expect(frame.getByRole('button', { name: '切换对话' })).toContainText('水情研判');
    await expect(input).toBeVisible();
    console.log('PASS: explicit first choice, same tab restored, new tab isolated');
    if (reads) {
      const offer = (text: string, editable = false) => worker.evaluate(`(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        await globalThis.testSelection({ menuItemId: 'axon-ask-selection',
          pageUrl: 'https://water.example/report?private=secret', selectionText: ${JSON.stringify(text)},
          editable: ${editable} }, tab);
      })()`);
      await page.route(origin + '/browser-companion', async route => {
        await offer('加载期间选区');
        await route.continue();
      }, { times: 1 });
      await page.reload();
      await expect(frame.getByText('加载期间选区', { exact: true })).toBeVisible();
      await frame.getByRole('button', { name: '移除引用 1', exact: true }).click();
      expect(originErrors).toEqual([]);
      console.log('PASS: selection queued before iframe loads reaches the restored conversation');
      await input.fill('原有草稿');
      await offer('不应读取', true);
      await expect(frame.locator('.quote-rail .quote-item')).toHaveCount(0);
      await offer('选区内容');
      await expect(frame.getByText('选区内容', { exact: true })).toBeVisible();
      await frame.getByRole('button', { name: '移除引用 1', exact: true }).click();
      await expect(input).toHaveValue('原有草稿');
      await offer('字'.repeat(8001));
      await expect(frame.getByText(/选中文字超过/)).toBeVisible();
      await offer('东港需复核');
      await page.screenshot({ path: 'test-results/companion-quote.png' });
      await expect(input).toHaveValue('原有草稿');
      await expect(frame.locator('.quote-rail .quote-origin')).toHaveText('网页 · water.example');
      await offer('南桥需复核');
      await expect(frame.locator('.quote-rail .quote-item')).toHaveCount(2);
      await page.reload();
      await expect(frame.locator('.quote-rail .quote-snippet')).toHaveText(['东港需复核', '南桥需复核']);
      await frame.getByRole('button', { name: '移除引用 2', exact: true }).click();
      await frame.getByRole('button', { name: '移除引用 1', exact: true }).click();
      expect(JSON.stringify(fake.calls)).not.toContain('东港需复核');
      console.log('PASS: web selection preview, cancellation, length limit, draft only');
      await offer('恢复与清除测试');
      await expect(frame.locator('.quote-rail .quote-snippet')).toHaveText('恢复与清除测试');
      await input.fill('模拟接纳后失败');
      await page.route(/\/api\/sessions\/[^/]+\/(messages|submissions)$/, route => route.fulfill({
        status: 400, json: { error: { code: 'INVALID_INPUT', message: '模拟拒收' } },
      }), { times: 1 });
      await input.press('Enter');
      await expect(frame.getByText('模拟拒收', { exact: false })).toBeVisible();
      await expect(input).toHaveValue('模拟接纳后失败');
      await expect(frame.locator('.quote-rail .quote-snippet')).toHaveText('恢复与清除测试');
      await input.press('Enter');
      await expect.poll(() => lab.get(session.id, 'probe').lastResult?.status, { timeout: 12000 }).toBe('failed');
      await expect(frame.locator('.quote-history')).toHaveCount(1);
      await page.reload();
      await expect(frame.locator('.quote-history')).toHaveCount(1);
      await expect(frame.locator('.quote-rail .quote-item')).toHaveCount(0);
      await expect(input).toHaveValue('');
      console.log('PASS: rejected web quote restored, accepted model failure retained in history only');
    }
    await input.fill('检查侧栏消息', { timeout: 6000 });
    await input.press('Enter');
    await expect(frame.getByText('侧栏验证完成', { exact: true })).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'test-results/browser-companion.png' });
    waitForStop = true;
    await input.fill('验证停止');
    await input.press('Enter');
    await expect.poll(() => fake.calls.some(call => JSON.stringify(call.context).includes('验证停止'))).toBe(true);
    const stop = frame.getByRole('button', { name: '停止回复', exact: true });
    await stop.click({ timeout: 5000 });
    await expect.poll(() => fake.calls.some(call => call.aborted)).toBe(true);

    if (reads) {
      waitForStop = false;
      const second = await lab.createSession(workspace.id, 'probe');
      await checkReads(context, page, frame, origin, session.id, second.id, fake.calls, workspace.id, control ? extension : undefined);
    }
    const other = await lab.createSession(workspace.id, 'probe');
    const unrelated = await context.newPage();
    await unrelated.goto(origin + '/?session=' + other.id);
    const field = (tab: typeof page) => tab.getByRole('textbox', { name: '发送消息', exact: true });
    await field(unrelated).fill('保留其他会话草稿', { timeout: 6000 });
    const business = await context.newPage();
    await business.goto('data:text/html,<input>');
    await business.locator('input').fill('原业务页面未刷新');
    const expand = frame.getByRole('button', { name: '在工作台中继续' });
    await input.fill('侧栏草稿');
    const opened = context.waitForEvent('page', { timeout: 8000 });
    await expand.click({ timeout: 6000 });
    const workbench = await opened;
    await expect(field(workbench)).toHaveValue('侧栏草稿', { timeout: 10000 });
    await expect.poll(() => workbench.evaluate(() => document.visibilityState)).toBe('visible');
    const options = () => worker.evaluate(`(async () => {
      const [tab] = await chrome.tabs.query({active:true, lastFocusedWindow:true});
      return (await chrome.sidePanel.getOptions({tabId:tab.id})).enabled;
    })()`);
    await expect.poll(options).toBe(false);
    await business.bringToFront();
    await expect.poll(options).toBe(true);
    await expect(business.locator('input')).toHaveValue('原业务页面未刷新');
    const count = context.pages().length;
    await expand.click({ timeout: 5000 });
    await expect.poll(() => workbench.evaluate(() => document.visibilityState)).toBe('visible');
    expect(context.pages()).toHaveLength(count);
    await field(workbench).fill('工作台草稿');
    await business.bringToFront();
    await expand.click({ timeout: 5000 });
    await expect(frame.getByText(/工作台已有不同草稿/)).toBeVisible();
    await expect(field(workbench)).toHaveValue('工作台草稿');
    await expect(input).toHaveValue('侧栏草稿');
    await expect(field(unrelated)).toHaveValue('保留其他会话草稿');
    await unrelated.close();
    await business.close();
    await workbench.bringToFront();
    console.log('PASS: new and reused workbench, original tab, panel options, independent drafts');
    await expect(workbench.getByText('侧栏验证完成', { exact: true }).first()).toBeVisible();
    await workbench.setViewportSize({ width: 1440, height: 960 });
    await workbench.getByRole('button', { name: '设置', exact: true }).click({ timeout: 5000 });
    await workbench.getByRole('navigation', { name: '设置分类' })
      .getByRole('button', { name: '账户', exact: true }).click({ timeout: 5000 });
    workbench.once('dialog', dialog => dialog.accept());
    await workbench.getByRole('button', { name: '退出登录', exact: true }).click({ timeout: 5000 });
    await expect(workbench.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    await workbench.close();
    await page.reload();
    await expect(login).toBeVisible();

    await signIn();
    await expect(space).toHaveValue('');
    await space.selectOption(workspace.id);
    await conversation.selectOption(session.id);
    await page.getByRole('button', { name: '进入对话', exact: true }).click();
    const more = frame.getByRole('button', { name: '更多选项', exact: true });
    const logout = frame.getByText('退出登录', { exact: true });
    await more.click({ timeout: 5000 });
    await logout.click({ timeout: 5000 });
    await frame.getByRole('button', { name: '取消', exact: true }).click({ timeout: 5000 });
    if (!await logout.isVisible()) await more.click();
    await logout.click();
    await frame.getByRole('button', { name: '确认退出', exact: true }).click({ timeout: 5000 });
    await expect(login).toBeVisible();

    // Headless Chromium does not expose its native panel as a Playwright Page.
    // Check actual panel activation separately from the same extension document above.
    await page.bringToFront();
    await worker.evaluate(`globalThis.panelEvents = [];
      chrome.sidePanel.onOpened.addListener(() => globalThis.panelEvents.push('opened'));
      chrome.sidePanel.onClosed.addListener(() => globalThis.panelEvents.push('closed'));`);
    const behavior = await page.evaluate(`(async () => {
      const tab = await chrome.tabs.getCurrent();
      await chrome.sidePanel.open({ tabId: tab.id });
      return (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick;
    })()`);
    expect(behavior).toBe(false);
    expect(await worker.evaluate('chrome.action.onClicked.hasListeners()')).toBe(true);
    await expect.poll(() => worker.evaluate(
      "chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']}).then(items => items.map(i => i.documentUrl))"
    )).toEqual(expect.arrayContaining([expect.stringContaining(url)]));
    const events = () => worker.evaluate<string[]>('globalThis.panelEvents');
    await expect.poll(events).toContain('opened');
    // Hiding a tab-specific panel does not emit onClosed. Inspect the real
    // panel document, excluding the test harness page with the same URL.
    const visibility = () => page.evaluate<string | undefined>(`chrome.extension.getViews()
      .find(v => v !== window && v.location.pathname === location.pathname)?.document.visibilityState`);
    await expect.poll(visibility).toBe('visible');
    const loginTab = await context.newPage();
    await loginTab.goto(origin + '/');
    await expect.poll(options).toBe(false);
    await expect.poll(visibility).toBe('hidden');
    await page.bringToFront();
    await expect.poll(visibility).toBe('visible');
    expect(await events()).toEqual(['opened']);
    await page.evaluate(`chrome.tabs.getCurrent().then(tab => chrome.sidePanel.close({tabId: tab.id}))`);
    await expect.poll(events).toContain('closed');
    await loginTab.bringToFront();
    await page.bringToFront();
    expect(await visibility()).not.toBe('visible');
    expect(await events()).toEqual(['opened', 'closed']);
    console.log('PASS: native panel visible → hidden → visible, remains closed after manual close');
    await loginTab.bringToFront();
    await loginTab.goto('data:text/html,<p>external</p>');
    await expect.poll(options).toBe(true);
    await loginTab.close();
    console.log('PASS: panel activation, iframe login, server expiry, reload, widths, chat, cancellation, shared session and logout on reload');
    }
  } finally {
    await context.close();
  }
}

try {
  await run();
} finally {
  gateway?.close();
  await app.close();
  await rm(dir, { recursive: true, force: true });
}
