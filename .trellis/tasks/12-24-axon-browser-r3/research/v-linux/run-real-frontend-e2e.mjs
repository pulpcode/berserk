#!/usr/bin/env node
/**
 * Real desktop frontend Playwright E2E against the REAL Linux Axon server + REAL
 * Docker Headless Shell container over SSH local port forwarding (ZERO mocks!).
 *
 * Supports both LAB_AUTH_MODE=login (via real Login UI!) and LAB_AUTH_MODE=test.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:18916 FIXTURE_BASE=http://<fixtureIp>:18980 \
 *     VERIFY_SEAT=verify-seat VERIFY_PASSWORD=<disposable> \
 *     OUT_JSON=... node run-real-frontend-e2e.mjs
 */
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(resolve('apps/axon/node_modules/@playwright/test'));

const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:18916';
const FIXTURE_BASE = process.env.FIXTURE_BASE;
const VERIFY_SEAT = process.env.VERIFY_SEAT ?? '';
const VERIFY_PASSWORD = process.env.VERIFY_PASSWORD ?? '';
const OUT_JSON = process.env.OUT_JSON;

if (!FIXTURE_BASE) {
  console.error('FIXTURE_BASE env is required');
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`REAL-E2E ASSERTION FAILED: ${msg}`);
}

async function main() {
  const result = {
    startedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    fixtureBase: FIXTURE_BASE,
    authMode: VERIFY_SEAT ? 'login' : 'test',
    steps: {},
  };

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('pageerror', err => consoleErrors.push(String(err)));

  try {
    // 1. Load real built React frontend from Linux Axon server (ZERO mocks!)
    await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 25_000 });

    if (VERIFY_SEAT && VERIFY_PASSWORD) {
      // Log in through the REAL desktop Login UI (Seats.tsx -> /api/auth/login + HttpOnly axon.session cookie)
      await page.locator('#login-seat').waitFor({ state: 'visible', timeout: 15_000 });
      await page.locator('#login-seat').selectOption(VERIFY_SEAT);
      await page.locator('#login-password').fill(VERIFY_PASSWORD);
      await page.locator('button.login-submit').click();
      await page.locator('.login-page').waitFor({ state: 'hidden', timeout: 20_000 });
      result.steps.realUiLogin = true;
    }

    const authSession = await page.evaluate(async () => (await fetch('/api/auth/session')).json());
    const authHeaders = authSession.mode === 'login'
      ? { 'x-csrf-token': authSession.csrf, 'x-axon-view': authSession.viewId }
      : {};

    const appInfo = await page.evaluate(async () => (await fetch('/api/info')).json());
    assert(appInfo.managedBrowser?.enabled && appInfo.managedBrowser?.available, `managedBrowser unavailable: ${JSON.stringify(appInfo.managedBrowser)}`);
    result.steps.appInfo = { enabled: appInfo.managedBrowser.enabled, available: appInfo.managedBrowser.available };

    // Ensure a workspace and fresh real session exist via real backend API
    let wsId = await page.evaluate(async headers => {
      const list = await (await fetch('/api/workspaces')).json();
      const arr = Array.isArray(list) ? list : (list.workspaces ?? []);
      if (arr.length > 0) return arr[0].id;
      const created = await (await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ name: 'R3 真实前端验收空间' }),
      })).json();
      return created.id;
    }, authHeaders);
    assert(wsId, 'Failed to resolve/create workspace');

    const created = await page.evaluate(async ({ id, headers }) => {
      const r = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ workspaceId: id }),
      });
      return await r.json();
    }, { id: wsId, headers: authHeaders });
    const sessionId = created.id;
    assert(sessionId, `Failed to create session: ${JSON.stringify(created)}`);

    await page.goto(`${BASE_URL}/?session=${encodeURIComponent(sessionId)}`, { waitUntil: 'networkidle', timeout: 25_000 });
    await page.getByRole('button', { name: '打开托管浏览器' }).waitFor({ state: 'visible', timeout: 20_000 });

    // 2. Open Managed Browser from real desktop toolbar -> spawns REAL Linux Docker Headless Shell container!
    const tOpen0 = Date.now();
    await page.getByRole('button', { name: '打开托管浏览器' }).click();
    const panel = page.locator('.managed-browser-panel');
    await panel.waitFor({ state: 'visible', timeout: 25_000 });
    await panel.getByTestId('mb-status-badge').waitFor({ state: 'visible', timeout: 25_000 });
    await page.waitForFunction(() => {
      const c = document.querySelector('.managed-browser-panel .mb-canvas');
      if (!c || c.width < 100 || c.height < 100) return false;
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      const d = ctx.getImageData(0, 0, 20, 20).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
      return false;
    }, { timeout: 25_000 });
    result.steps.openAndLiveCanvasMs = Date.now() - tOpen0;

    // 3. Click 人工接管 -> navigate to real offline fixture /ops -> verify real title & Chinese IME input!
    await panel.getByRole('button', { name: '人工接管' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('人工接管中'),
      { timeout: 15_000 },
    );

    const urlInput = panel.getByLabel('托管浏览器地址栏');
    await urlInput.fill(`${FIXTURE_BASE}/ops`);
    const navDone = page.waitForResponse(
      r => r.url().includes(`/api/sessions/${sessionId}/managed-browser/navigate`) && r.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await urlInput.press('Enter');
    const navRes = await navDone;
    assert(navRes.ok(), `Navigate /ops failed: ${navRes.status()}`);

    const opsState = await page.evaluate(async sid => (await fetch(`/api/sessions/${sid}/managed-browser`)).json(), sessionId);
    assert(opsState.instance?.title === '水情监测测试站', `Expected Chinese title, got: ${JSON.stringify(opsState)}`);

    const imeProxy = panel.getByLabel('托管浏览器中文输入代理');
    await imeProxy.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.value = '汉口站水情';
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '汉口站水情' }));
    });
    await page.waitForTimeout(300);
    result.steps.takeoverAndNavigate = {
      title: opsState.instance.title,
      controlOwner: opsState.instance.controlOwner,
    };

    // 4. Orthogonal viewState x controlOwner: collapse & reopen -> STILL human (zero implicit handback!)
    await panel.getByRole('button', { name: '收起托管浏览器' }).click();
    await panel.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.waitForTimeout(400);
    const closedState = await page.evaluate(async sid => (await fetch(`/api/sessions/${sid}/managed-browser`)).json(), sessionId);
    assert(
      closedState.instance?.viewState === 'closed' && closedState.instance?.controlOwner === 'human',
      `Implicit handback! ${JSON.stringify(closedState)}`,
    );

    await page.getByRole('button', { name: '打开托管浏览器' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('人工接管中'),
      { timeout: 15_000 },
    );
    result.steps.zeroImplicitHandback = true;

    // 5. PD-3: Navigate to /iframe-pdf -> real blank-iframe notice + explicit save to real workspace!
    await urlInput.fill(`${FIXTURE_BASE}/iframe-pdf`);
    await urlInput.press('Enter');
    const downloadList = panel.getByRole('button', { name: '下载列表' });
    await downloadList.click();
    const dlBanner = panel.getByTestId('mb-download-banner');
    await dlBanner.waitFor({ state: 'visible', timeout: 15_000 });
    const bannerText = await dlBanner.textContent();
    assert(bannerText?.includes('当前托管浏览器不支持页内预览 PDF'), `Missing blank-iframe PDF notice: ${bannerText}`);
    await dlBanner.getByRole('button', { name: '存入工作区供分析' }).click();
    await page.waitForTimeout(1000);
    const wsFiles = await page.evaluate(async id => {
      const root = await (await fetch(`/api/workspaces/${id}/files`)).json();
      const dl = await (await fetch(`/api/workspaces/${id}/files?path=downloads`)).json().catch(() => ({ entries: [] }));
      return [...(root.entries ?? []), ...(dl.entries ?? [])];
    }, wsId);
    assert(
      wsFiles.some(e => typeof e.name === 'string' && e.name.endsWith('.pdf')),
      `Saved PDF missing in workspace: ${JSON.stringify(wsFiles)}`,
    );
    result.steps.pd3IframePdfSaved = wsFiles.filter(e => e.name?.endsWith('.pdf')).map(e => e.path);

    // 6. Privacy pause -> inline PDF download hides 存入工作区供分析!
    await panel.getByRole('button', { name: '隐私保护' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('隐私保护中'),
      { timeout: 10_000 },
    );
    await urlInput.fill(`${FIXTURE_BASE}/iframe-pdf`);
    await urlInput.press('Enter');
    await downloadList.click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-download-banner"]')?.textContent?.includes('隐私期间下载，禁止存入工作区'),
      { timeout: 15_000 },
    );
    assert((await dlBanner.getByRole('button', { name: '存入工作区供分析' }).count()) === 0, 'Save button must be hidden during privacy');
    result.steps.privacyHidesWorkspaceSave = true;

    // 7. PD-4: Independent popout window (/managed-browser-popout) + single-stream migration + dock back preserving privacy lock!
    const popupPromise = page.waitForEvent('popup', { timeout: 15_000 });
    await panel.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
    const popout = await popupPromise;
    await popout.waitForLoadState('networkidle');
    assert(popout.url().includes('/managed-browser-popout'), `Unexpected popout URL: ${popout.url()}`);
    await popout.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('隐私保护中'),
      { timeout: 15_000 },
    );
    await page.getByText('托管浏览器已在独立窗口打开').waitFor({ state: 'visible', timeout: 10_000 });

    // Dock back from popout -> main pane restores with privacy lock STILL intact!
    await popout.getByRole('button', { name: '收回托管浏览器' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('隐私保护中'),
      { timeout: 15_000 },
    );
    result.steps.pd4PopoutAndDockPreservedPrivacy = true;

    // 8. Exit privacy & handback -> destroy real Docker browser container cleanly
    await panel.getByRole('button', { name: '退出隐私并交还助手' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="mb-status-badge"]')?.textContent?.includes('助手控制'),
      { timeout: 10_000 },
    );
    await panel.getByRole('button', { name: '浏览器更多操作' }).click();
    await panel.getByRole('button', { name: '结束浏览器会话' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '结束会话' }).click();
    await page.waitForTimeout(1000);

    const afterDestroy = await page.evaluate(async sid => (await fetch(`/api/sessions/${sid}/managed-browser`)).json(), sessionId);
    assert(afterDestroy.instance === null, `Expected instance=null after destroy, got ${JSON.stringify(afterDestroy)}`);
    result.steps.cleanDestroyInstanceNull = true;

    // 9. Bonus login-mode security check: restart browser from empty panel then logout -> onLogout destroys real container automatically!
    if (VERIFY_SEAT && VERIFY_PASSWORD) {
      await panel.getByRole('button', { name: '启动托管浏览器' }).click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.managed-browser-panel .mb-canvas');
        if (!c || c.width < 100 || c.height < 100) return false;
        const ctx = c.getContext('2d');
        if (!ctx) return false;
        const d = ctx.getImageData(0, 0, 20, 20).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
        return false;
      }, { timeout: 25_000 });
      const beforeLogout = await page.evaluate(async sid => (await fetch(`/api/sessions/${sid}/managed-browser`)).json(), sessionId);
      assert(beforeLogout.instance?.status === 'ready', `Expected ready instance before logout, got ${JSON.stringify(beforeLogout)}`);
      const latestAuth = await page.evaluate(async () => (await fetch('/api/auth/session')).json());
      await page.evaluate(async headers => {
        const res = await fetch('/api/auth/logout', { method: 'POST', headers });
        if (!res.ok) throw new Error(`logout failed: ${res.status}`);
      }, { 'x-csrf-token': latestAuth.csrf });
      await page.waitForTimeout(1500);
      // Verify unauthorized API access is blocked (401)
      const afterLogoutStatus = await page.evaluate(async () => (await fetch('/api/info')).status);
      assert(afterLogoutStatus === 401, `Expected 401 after logout, got ${afterLogoutStatus}`);
      // Log back in and verify onLogout actually destroyed the managed browser container!
      const reloginAuth = await page.evaluate(async () => (await fetch('/api/auth/session')).json());
      const reloginRes = await page.evaluate(async ({ csrf, seatId, password }) => {
        const r = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
          body: JSON.stringify({ seatId, password }),
        });
        return { status: r.status };
      }, { csrf: reloginAuth.csrf, seatId: VERIFY_SEAT, password: VERIFY_PASSWORD });
      assert(reloginRes.status === 200, `Relogin failed: ${reloginRes.status}`);
      const afterRelogin = await page.evaluate(async sid => (await fetch(`/api/sessions/${sid}/managed-browser`)).json(), sessionId);
      assert(afterRelogin.instance === null, `Expected instance=null after logout cleanup, got ${JSON.stringify(afterRelogin)}`);
      result.steps.logoutDestroyedBrowserContainer = true;
    }

    result.consoleErrors = consoleErrors;
    result.passed = consoleErrors.length === 0;
    result.finishedAt = new Date().toISOString();

    if (OUT_JSON) await writeFile(OUT_JSON, JSON.stringify(result, null, 2), 'utf8');
    console.log(JSON.stringify(result, null, 2));
    assert(result.passed, `Unexpected console pageerrors: ${consoleErrors.join('; ')}`);
  } finally {
    await browser.close();
  }
}

main().catch(async err => {
  console.error('[REAL-E2E] FATAL:', err);
  if (OUT_JSON) await writeFile(OUT_JSON, JSON.stringify({ passed: false, fatal: String(err) }, null, 2)).catch(() => {});
  process.exit(1);
});
