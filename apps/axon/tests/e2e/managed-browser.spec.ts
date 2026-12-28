import { expect, test, type Page } from '@playwright/test';
import { basemapFixture } from './basemap-fixtures';

const SESSION_ID = '00000000-0000-4000-8000-000000000011';
const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';

// Minimal valid 1x1 JPEG bytes for Live View binary frame rendering
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

function buildBinaryFrame(seq: number, width = 800, height = 600, flags = 0, quality = 85): Buffer {
  const header = Buffer.alloc(18);
  header.writeUInt32BE(seq, 0);
  header.writeDoubleBE(Date.now(), 4);
  header.writeUInt16BE(width, 12);
  header.writeUInt16BE(height, 14);
  header.writeUInt8(flags, 16);
  header.writeUInt8(quality, 17);
  return Buffer.concat([header, TINY_JPEG]);
}

async function setupManagedBrowserMocks(page: Page) {
  let state = {
    browserId: 'mb-e2e-1',
    sessionId: SESSION_ID,
    status: 'ready' as const,
    viewState: 'closed' as 'closed' | 'open',
    controlOwner: 'agent' as 'agent' | 'human',
    privacyPaused: false,
    controlEpoch: 1,
    url: 'http://127.0.0.1:9999/ops',
    title: '水情监测测试站',
    canGoBack: false,
    canGoForward: false,
    viewport: { width: 800, height: 600 },
    passwordPromptHint: false,
    stagedDownloads: [] as Array<{
      stagingId: string;
      filename: string;
      size: number;
      mimeType: string;
      origin: string;
      inIframe: boolean;
      isPdf: boolean;
      privacyTainted: boolean;
      createdAt: string;
      expiresAt: string;
    }>,
  };

  let activeWsCount = 0;
  let ticketCounter = 0;
  let deleteCount = 0;
  let deleted = false;
  const receivedClientMessages: Array<Record<string, unknown>> = [];
  const savedToWorkspaceIds: string[] = [];
  let currentServerWs: { send: (data: string | Buffer) => void; close: (opts?: { code?: number; reason?: string }) => void } | undefined;

  const ctx = page.context();
  await ctx.route('**/test-tiles/**', route => route.fulfill({ path: 'tests/fixtures/basemap-raster.png' }));

  await ctx.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === '/api/auth/session') {
      return route.fulfill({ json: { mode: 'test' } });
    }
    if (path === '/api/info') {
      return route.fulfill({
        json: {
          model: 'deepseek-flash',
          configured: true,
          contextReady: true,
          files: { enabled: true, maxFileBytes: 100 * 1024 * 1024, maxAttachments: 20, executionAvailable: true },
          managedBrowser: { enabled: true, available: true, maxDownloadBytes: 20 * 1024 * 1024 },
          limits: { agentRunTimeoutMs: null, httpIdleTimeoutMs: 300000, llmRequestTimeoutMs: null, maxOutputTokens: 393216 },
        },
      });
    }
    if (path === '/api/models') {
      return route.fulfill({
        json: {
          defaultModelId: 'default',
          models: [{ id: 'default', displayName: 'DeepSeek', provider: 'deepseek', model: 'deepseek-flash', configured: true, contextReady: true, enabled: true, usageConfirmed: true }],
        },
      });
    }
    if (path === '/api/workspaces') {
      return route.fulfill({ json: [{ id: WORKSPACE_ID, name: '水情研判空间', createdAt: new Date().toISOString() }] });
    }
    if (path === '/api/activity') {
      return route.fulfill({
        json: {
          workspaces: [{ id: WORKSPACE_ID, name: '水情研判空间', createdAt: new Date().toISOString() }],
          sessions: [{ id: SESSION_ID, workspaceId: WORKSPACE_ID, title: '托管浏览器联调', updatedAt: new Date().toISOString(), active: null, lastResult: null, statusUpdatedAt: new Date().toISOString() }],
        },
      });
    }
    if (path === `/api/sessions/${SESSION_ID}`) {
      return route.fulfill({
        json: {
          id: SESSION_ID,
          workspaceId: WORKSPACE_ID,
          title: '托管浏览器联调',
          updatedAt: new Date().toISOString(),
          approvalMode: 'auto',
          messages: [],
          interactions: [],
          active: null,
          lastResult: null,
        },
      });
    }
    if (path.endsWith('/resources') || path.endsWith('/agents') || path.endsWith('/delegatable-agents') || path.endsWith('/catalog') || path.endsWith('/skills') || path.endsWith('/experts') || path.endsWith('/connectors')) {
      if (path.endsWith('/resources')) return route.fulfill({ json: { instructions: [], sources: [], skills: [] } });
      if (path.endsWith('/catalog')) return route.fulfill({ json: { systems: [] } });
      return route.fulfill({ json: [] });
    }
    if (path.endsWith('/capabilities/access')) {
      return route.fulfill({ json: { administrator: false } });
    }
    if (path.endsWith('/context/map-config')) return route.fulfill({ json: basemapFixture(url.origin) });
    if (path.endsWith('/annotations')) {
      return route.fulfill({ json: { scenarioControlEnabled: false, drafts: [], publications: [] } });
    }

    // Managed browser endpoints
    if (path === `/api/sessions/${SESSION_ID}/managed-browser` && method === 'GET') {
      return route.fulfill({ json: { status: {
        enabled: true, available: true, maxDownloadBytes: 20 * 1024 * 1024,
        network: { publicAccess: 'allow_public', privateAccess: 'disabled', assistantAccess: 'approval' },
      }, instance: deleted ? null : state } });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser` && method === 'POST') {
      deleted = false;
      return route.fulfill({ json: state });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser` && method === 'DELETE') {
      deleteCount++;
      deleted = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser/navigate` && method === 'POST') {
      const body = req.postDataJSON() as { action: string; url?: string };
      if (body.action === 'goto' && body.url) state = { ...state, controlEpoch: state.controlEpoch + 1, url: body.url, canGoBack: true };
      return route.fulfill({ json: state });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser/control` && method === 'POST') {
      const body = req.postDataJSON() as { action: 'takeover' | 'handback'; exitPrivacy?: boolean };
      if (body.action === 'takeover') {
        state = { ...state, controlOwner: 'human', controlEpoch: state.controlEpoch + 1 };
      } else {
        state = { ...state, controlOwner: 'agent', privacyPaused: body.exitPrivacy ? false : state.privacyPaused, controlEpoch: state.controlEpoch + 1 };
      }
      currentServerWs?.send(JSON.stringify({ type: 'state', state }));
      return route.fulfill({ json: state });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser/privacy` && method === 'POST') {
      const body = req.postDataJSON() as { paused: boolean };
      state = {
        ...state,
        controlOwner: body.paused ? 'human' : state.controlOwner,
        privacyPaused: body.paused,
        controlEpoch: state.controlEpoch + 1,
        stagedDownloads: body.paused ? state.stagedDownloads : state.stagedDownloads.filter(d => !d.privacyTainted),
      };
      currentServerWs?.send(JSON.stringify({ type: 'state', state }));
      return route.fulfill({ json: state });
    }
    if (path === `/api/sessions/${SESSION_ID}/managed-browser/liveview-ticket` && method === 'POST') {
      const id = `tk-${++ticketCounter}`;
      return route.fulfill({
        json: {
          ticket: id,
          expiresAt: new Date(Date.now() + 15000).toISOString(),
          browserId: state.browserId,
          wsPath: `/api/sessions/${SESSION_ID}/managed-browser/ws?ticket=${id}`,
        },
      });
    }
    if (path.startsWith(`/api/sessions/${SESSION_ID}/managed-browser/downloads/`) && path.endsWith('/save') && method === 'POST') {
      const stagingId = path.split('/').at(-2)!;
      const dl = state.stagedDownloads.find(d => d.stagingId === stagingId);
      if (dl?.privacyTainted || state.privacyPaused) {
        return route.fulfill({ status: 403, json: { error: { code: 'PRIVACY_DOWNLOAD_FORBIDDEN', message: '隐私期间下载禁止存入工作区' } } });
      }
      savedToWorkspaceIds.push(stagingId);
      state = { ...state, stagedDownloads: state.stagedDownloads.filter(d => d.stagingId !== stagingId) };
      return route.fulfill({ json: { path: `downloads/${dl?.filename || 'report.pdf'}`, filename: dl?.filename || 'report.pdf' } });
    }
    return route.fulfill({ json: {} });
  });

  await ctx.routeWebSocket(`**/api/sessions/${SESSION_ID}/managed-browser/ws*`, ws => {
    // Atomic single-stream replacement: close previous WS with 4001!
    if (currentServerWs) {
      const prev = currentServerWs;
      currentServerWs = undefined;
      prev.close({ code: 4001, reason: 'REPLACED_BY_NEW_VIEW' });
    }
    activeWsCount++;
    const handle = {
      send: (data: string | Buffer) => ws.send(data),
      close: (opts?: { code?: number; reason?: string }) => ws.close(opts),
    };
    currentServerWs = handle;
    state = { ...state, viewState: 'open' };
    ws.send(JSON.stringify({ type: 'state', state }));
    ws.send(buildBinaryFrame(1));

    ws.onMessage(msg => {
      if (typeof msg === 'string') {
        try {
          receivedClientMessages.push(JSON.parse(msg) as Record<string, unknown>);
        } catch { /* ignore */ }
      }
    });
    ws.onClose(() => {
      activeWsCount = Math.max(0, activeWsCount - 1);
      if (currentServerWs === handle) {
        currentServerWs = undefined;
        // Closing view ONLY stops stream; NEVER changes controlOwner or privacyPaused!
        state = { ...state, viewState: 'closed' };
      }
    });
  });

  return {
    getState: () => state,
    pushBlocked: (message: string) => currentServerWs?.send(JSON.stringify({ type: 'notice', kind: 'policy_denied', message })),
    pushNavigation: (url: string) => {
      state = { ...state, controlEpoch: state.controlEpoch + 1, url, canGoBack: true };
      currentServerWs?.send(JSON.stringify({ type: 'state', state }));
      return state;
    },
    getActiveWsCount: () => activeWsCount,
    getTicketCount: () => ticketCounter,
    getDeleteCount: () => deleteCount,
    getReceivedMessages: () => receivedClientMessages,
    getSavedIds: () => savedToWorkspaceIds,
    pushStagedDownload: (dl: typeof state.stagedDownloads[number]) => {
      state = { ...state, stagedDownloads: [...state.stagedDownloads, dl] };
      currentServerWs?.send(JSON.stringify({ type: 'state', state }));
    },
  };
}

test('桌面工作台托管浏览器：接管收起再展开不隐式交还、IME 输入、PDF 暂存与隐私限制、独立窗口弹出与收回（AC2/AC3/AC4/AC7）', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);

  // 1. Top toolbar shows Managed Browser trigger and opens inline split pane
  const openBtn = page.getByRole('button', { name: '打开托管浏览器' });
  await expect(openBtn).toBeVisible();
  await openBtn.click();

  await expect(page.getByTestId('mb-status-badge')).toContainText('助手控制');
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);

  // 2. Click 人工接管 -> verify human control, test Chinese IME composition + paste via imeProxy
  await page.getByRole('button', { name: '人工接管' }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');

  const imeProxy = page.getByLabel('托管浏览器中文输入代理');
  await imeProxy.evaluate(el => {
    const ta = el as HTMLTextAreaElement;
    ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    ta.value = '汉口站水情';
    ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '汉口站水情' }));
  });
  await expect.poll(() => mock.getReceivedMessages().some(m => m.type === 'insertText' && m.text === '汉口站水情')).toBe(true);

  // 3. Collapse panel (收起) while in human takeover (privacyPaused=false) -> stream stops, reopen STILL human (NO implicit handback!)
  await page.locator('.managed-browser-panel').getByRole('button', { name: '收起托管浏览器' }).click();
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);
  expect(mock.getState().controlOwner).toBe('human');

  await page.getByRole('button', { name: '打开托管浏览器' }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');
  expect(mock.getState().controlOwner).toBe('human');

  // 4. Staged <iframe src="*.pdf"> download banner shows blank-iframe notice + explicit save to workspace
  mock.pushStagedDownload({
    stagingId: '00000000-0000-4000-8000-000000000099',
    filename: 'report.pdf',
    size: 4096,
    mimeType: 'application/pdf',
    origin: 'http://127.0.0.1:9999',
    inIframe: true,
    isPdf: true,
    privacyTainted: false,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  const downloadList = page.getByRole('button', { name: '下载列表' });
  await expect(downloadList).toHaveText('1');
  await downloadList.click();
  const dlBanner = page.getByTestId('mb-download-banner');
  await expect(dlBanner).toContainText('当前托管浏览器不支持页内预览 PDF，原嵌入区空白属正常现象');
  await dlBanner.getByRole('button', { name: '存入工作区供分析' }).click();
  await expect.poll(() => mock.getSavedIds()).toEqual(['00000000-0000-4000-8000-000000000099']);

  // 5. Privacy pause hides 存入工作区供分析 on privacy-tainted download
  await page.getByRole('button', { name: '隐私保护' }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  mock.pushStagedDownload({
    stagingId: '00000000-0000-4000-8000-0000000000aa',
    filename: 'secret.pdf',
    size: 2048,
    mimeType: 'application/pdf',
    origin: 'http://127.0.0.1:9999',
    inIframe: false,
    isPdf: true,
    privacyTainted: true,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  });
  await expect(downloadList).toHaveText('1');
  await downloadList.click();
  await expect(page.getByTestId('mb-download-banner')).toContainText('隐私期间下载，禁止存入工作区');
  await expect(page.getByTestId('mb-download-banner').getByRole('button', { name: '存入工作区供分析' })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(downloadList).toBeFocused();

  // 6. AC7: Popup blocked fallback keeps inline panel usable
  await page.evaluate(() => {
    const orig = window.open;
    window.open = () => { window.open = orig; return null; };
  });
  await page.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
  await expect(page.getByText('浏览器拦截了托管浏览器独立窗口')).toBeVisible();
  await expect(page.locator('.mb-canvas')).toBeVisible();

  // 7. AC7: Popout succeeds -> single active WS moves to popup, main shows 定位窗口/收回主窗, privacy lock preserved -> dock restores inline!
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
  const popup = await popupPromise;
  await expect(popup.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  await expect(page.getByText('托管浏览器已在独立窗口打开')).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);

  // Dock from popup returns single stream inline while keeping privacyPaused=true & controlOwner='human'
  await popup.getByRole('button', { name: '收回托管浏览器' }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);

  // Bug #6 & #8 regression: 销毁托管浏览器 sends real DELETE (not GET) and 启动托管浏览器 reconnects Live View WS
  const more = page.getByRole('button', { name: '浏览器更多操作' });
  await more.click();
  await page.getByRole('button', { name: '结束浏览器会话' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  expect(mock.getDeleteCount()).toBe(0);
  expect(mock.getActiveWsCount()).toBe(1);
  await more.click();
  await page.getByRole('button', { name: '结束浏览器会话' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '结束会话' }).click();
  await expect.poll(() => mock.getDeleteCount()).toBe(1);
  await expect(page.getByRole('button', { name: '启动托管浏览器' })).toBeVisible();
  await page.getByRole('button', { name: '启动托管浏览器' }).click();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
});

test('直接关闭独立窗口后停流，手动重新打开才恢复订阅并保留人工接管和隐私锁', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  const open = page.getByRole('button', { name: '打开托管浏览器', exact: true });
  await open.click();
  await page.getByRole('button', { name: '人工接管' }).click();
  await page.getByRole('button', { name: '隐私保护' }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  const { controlEpoch } = mock.getState();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
  const popup = await popupPromise;
  await expect(popup.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  const tickets = mock.getTicketCount();

  await popup.close();
  await expect(page.getByText('托管浏览器已在独立窗口打开')).toHaveCount(0);
  await expect(open).toBeVisible();
  await expect(page.locator('.mb-canvas')).toHaveCount(0);
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);
  expect(mock.getTicketCount()).toBe(tickets);
  expect(mock.getState()).toMatchObject({ viewState: 'closed', controlOwner: 'human', privacyPaused: true, controlEpoch });

  await open.click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  expect(mock.getTicketCount()).toBe(tickets + 1);
  expect(mock.getState()).toMatchObject({ viewState: 'open', controlOwner: 'human', privacyPaused: true, controlEpoch });
});

test('网络范围在两种窗口保持一致，资源提示去重且失败地址可以直接更正', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto('/?session=' + SESSION_ID);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  const checkNetwork = async (view: typeof page) => {
    await view.getByRole('button', { name: '浏览器更多操作' }).click();
    const summary = view.getByRole('region', { name: '网络访问' });
    await expect(summary).toContainText('普通域名可访问');
    await expect(summary).toContainText('已禁用');
    await expect(summary).toContainText('按会话模式审批');
    await view.getByRole('button', { name: '关闭浮层' }).click();
  };
  await checkNetwork(page);
  await page.getByRole('button', { name: '人工接管' }).click();
  await expect.poll(mock.getActiveWsCount).toBe(1);
  mock.pushBlocked('部分网页资源未能加载 · a.example.com');
  mock.pushBlocked('部分网页资源未能加载 · a.example.com、b.example.com');
  await expect(page.getByText(/部分网页资源/)).toHaveCount(1);
  await expect(page.getByText(/部分网页资源/)).toContainText('b.example.com');
  await page.route('**/managed-browser/navigate', route => route.fulfill({
    status: 403, json: { error: { code: 'FORBIDDEN', message: '目标不在人工浏览范围内' } },
  }), { times: 1 });
  const input = page.getByLabel('托管浏览器地址栏');
  await input.fill('denied.example.com');
  await input.press('Enter');
  await expect(page.getByText('目标不在人工浏览范围内')).toBeVisible();
  await expect(page.getByText(/部分网页资源/)).toHaveCount(0);
  await expect(input).toHaveValue('denied.example.com');
  await input.fill('ok.example.com');
  await input.press('Enter');
  await expect(input).toHaveValue('ok.example.com');
  await expect(page.getByText('目标不在人工浏览范围内')).toHaveCount(0);
  const pending = page.waitForEvent('popup');
  await page.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
  await checkNetwork(await pending);
});

test('地址栏为裸域名补全 HTTPS，只还原主机名中的转义点', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto('/?session=' + SESSION_ID);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  await page.getByRole('button', { name: '人工接管' }).click();
  const input = page.getByLabel('托管浏览器地址栏');
  await input.fill('www.baidu.com');
  await input.press('Enter');
  await expect.poll(() => mock.getState().url).toBe('https://www.baidu.com');
  await expect(input).toHaveValue('www.baidu.com');
  await expect(page.locator('.mb-url-form').getByRole('button', { name: '刷新' })).toBeEnabled();
  await input.fill('www\\.baidu.com:8443/path?q=a\\.b#part');
  await page.getByRole('button', { name: '前往', exact: true }).click();
  await expect.poll(() => mock.getState().url).toBe('https://www.baidu.com:8443/path?q=a\\.b#part');
  await expect(input).toHaveValue('www.baidu.com:8443');
  await expect(page.locator('.mb-url-form').getByRole('button', { name: '刷新' })).toBeEnabled();
  await input.fill('http://example.com/path');
  await input.press('Enter');
  await expect.poll(() => mock.getState().url).toBe('http://example.com/path');
});

test('接管后能从网页返回地址栏，保留远端按键、完整网址和两种导航方式', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  const input = page.getByLabel('托管浏览器地址栏');
  await expect(input).toHaveValue('http://127.0.0.1:9999');
  await expect(input).not.toBeEditable();
  await page.getByRole('button', { name: '人工接管' }).click();
  const canvas = page.locator('.mb-canvas');
  await canvas.click();
  const ime = page.getByLabel('托管浏览器中文输入代理');
  await expect(ime).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect.poll(() => mock.getReceivedMessages().filter(m => m.type === 'key' && m.action === 'down').map(m => m.key)).toEqual(['Tab', 'Escape']);
  await page.keyboard.press('Shift+Escape');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('http://127.0.0.1:9999/ops');
  await canvas.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '隐私保护', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(canvas).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ime).toBeFocused();
  await page.keyboard.press('Shift+Escape');
  await expect(input).toBeFocused();
  await input.fill('https://water.example/level?q=river');
  await page.getByRole('button', { name: '前往', exact: true }).click();
  await expect(input).toHaveValue('water.example');
  expect(mock.getState().url).toBe('https://water.example/level?q=river');
  await input.fill('https://reports.example/station');
  await input.press('Enter');
  await expect(input).toHaveValue('reports.example');
  await input.focus();
  await expect(input).toHaveValue('https://reports.example/station');
  await input.fill('https://discard.example/');
  await input.press('Escape');
  await expect(input).toHaveValue('reports.example');
  await page.getByRole('button', { name: '隐私保护', exact: true }).click();
  await page.getByRole('button', { name: '退出隐私', exact: true }).click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');
  expect(mock.getState()).toMatchObject({ controlOwner: 'human', privacyPaused: false });
  await page.getByRole('button', { name: '交还助手', exact: true }).click();
  await expect(input).not.toBeEditable();
});

test('420px 桌面分栏下，多份下载和隐私状态不挤压画面，暗色浮层可关闭', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  await page.getByRole('separator', { name: '调整对话与右侧工作区宽度' }).press('End');
  const panel = page.locator('.managed-browser-panel');
  const canvas = panel.locator('.mb-canvas');
  await expect.poll(() => panel.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(420);
  const height = await canvas.evaluate(el => el.clientHeight);
  expect(height).toBeGreaterThan(480);
  await panel.getByRole('button', { name: '人工接管' }).click();
  await panel.getByRole('button', { name: '隐私保护', exact: true }).click();
  await expect(panel.getByTestId('mb-status-badge')).toContainText('隐私保护中');
  for (let i = 0; i < 3; i++) {
    mock.pushStagedDownload({
      stagingId: `00000000-0000-4000-8000-00000000001${i}`, filename: `水情报告-${i}.pdf`,
      size: 4800, origin: 'https://water.example', mimeType: 'application/pdf', isPdf: true,
      privacyTainted: true, inIframe: false, createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    });
  }
  const downloads = panel.getByRole('button', { name: '下载列表' });
  await expect(downloads).toHaveText('3');
  await expect(panel.getByTestId('mb-download-banner')).toHaveCount(0);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await downloads.click();
  await expect(panel.getByTestId('mb-download-banner')).toHaveCount(3);
  await expect(panel.getByRole('button', { name: '存入工作区供分析' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '下载到本机' })).toHaveCount(3);
  for (const selector of ['.mb-header', '.mb-controls', '.mb-flyout']) {
    expect(await panel.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  expect(await canvas.evaluate(el => el.clientHeight)).toBe(height);
  await page.keyboard.press('Escape');
  await expect(downloads).toBeFocused();
  await panel.getByRole('button', { name: '退出隐私并交还助手' }).click();
  await expect(panel.getByTestId('mb-status-badge')).toContainText('助手控制');
  expect(mock.getState()).toMatchObject({ controlOwner: 'agent', privacyPaused: false });
});

test('主操作在明暗主题及悬停时均可读，切换地图仅停止订阅', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  const takeover = page.getByRole('button', { name: '人工接管' });
  await expect(takeover).toBeEnabled();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const hover of [false, true]) {
      if (hover) await takeover.hover();
      else await page.mouse.move(1, 1);
      const contrast = await takeover.evaluate(async button => {
        const luminance = (rgb: string) => {
          const [r, g, b] = rgb.match(/\d+/g)!.map(Number).map(v => v / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        await Promise.all(button.getAnimations().map(animation => animation.finished));
        const style = getComputedStyle(button);
        const a = luminance(style.color);
        const b = luminance(style.backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
  }
  await takeover.click();
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');
  const { controlEpoch } = mock.getState();
  const tabs = page.getByRole('tablist', { name: '右侧分栏切换' });
  await expect(tabs).toHaveCount(0);
  await page.getByRole('button', { name: '打开态势地图' }).click();
  await expect(tabs.getByRole('tab', { name: '态势地图' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);
  await page.getByRole('tab', { name: /托管浏览器/ }).click();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');
  expect(mock.getState()).toMatchObject({ controlOwner: 'human', privacyPaused: false, controlEpoch });
  await tabs.getByRole('tab', { name: '态势地图' }).click();
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);
  await page.getByRole('button', { name: '收起态势地图' }).click();
  await expect(tabs).toHaveCount(0);
  await expect(page.getByTestId('mb-status-badge')).toContainText('人工接管中');
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  await expect(page.locator('.open-managed-browser')).toHaveAttribute('aria-expanded', 'true');
  expect(mock.getState()).toMatchObject({ controlOwner: 'human', privacyPaused: false, controlEpoch });
});

test('先打开地图再打开浏览器，仅在两者都内嵌时显示标签栏，支持分别弹出、收回与关闭', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  const tabs = page.getByRole('tablist', { name: '右侧分栏切换' });
  const open = page.getByRole('button', { name: '打开托管浏览器', exact: true });
  const map = page.getByRole('complementary', { name: '地图工作区' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '打开态势地图' }).click();
  await expect(map.locator('.maplibregl-canvas')).toBeVisible();
  await expect(tabs).toHaveCount(0);
  expect(mock.getTicketCount()).toBe(0);

  await open.click();
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(tabs.getByRole('tab', { name: /托管浏览器/ })).toHaveAttribute('aria-selected', 'true');
  await page.locator('.managed-browser-panel').getByRole('button', { name: '收起托管浏览器' }).click();
  await expect(tabs).toHaveCount(0);
  await expect(map).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);

  await open.click();
  await expect(tabs).toBeVisible();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '独立窗口打开托管浏览器' }).click();
  const popup = await popupPromise;
  await expect(popup.getByTestId('mb-status-badge')).toContainText('助手控制');
  await expect(tabs).toHaveCount(0);
  await expect(map.locator('.maplibregl-canvas')).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  await popup.getByRole('button', { name: '收回托管浏览器' }).click();
  await expect(tabs.getByRole('tab', { name: /托管浏览器/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.mb-canvas')).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);

  await tabs.getByRole('tab', { name: '态势地图' }).click();
  await expect(map.locator('.maplibregl-canvas')).toBeVisible();
  const mapPopupPromise = page.waitForEvent('popup');
  await map.getByRole('button', { name: '独立窗口打开', exact: true }).click();
  const mapPopup = await mapPopupPromise;
  await expect(mapPopup.locator('.maplibregl-canvas')).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await expect(page.locator('.mb-canvas')).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  await mapPopup.getByRole('button', { name: '收回地图' }).click();
  await expect(tabs.getByRole('tab', { name: '态势地图' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => mock.getActiveWsCount()).toBe(0);
  await map.getByRole('button', { name: '关闭态势地图' }).click();
  await expect(tabs).toHaveCount(0);
  await expect(page.locator('.mb-canvas')).toBeVisible();
  await expect.poll(() => mock.getActiveWsCount()).toBe(1);
  expect(errors).toEqual([]);
});

test('PDF 暂存推送先到时，稍后返回的导航响应不能清空下载列表', async ({ page }) => {
  const mock = await setupManagedBrowserMocks(page);
  await page.goto(`/?session=${SESSION_ID}`);
  await page.getByRole('button', { name: '打开托管浏览器', exact: true }).click();
  await page.getByRole('button', { name: '人工接管' }).click();
  const input = page.getByLabel('托管浏览器地址栏');
  const downloads = page.getByRole('button', { name: '下载列表' });
  const target = 'https://water.example/iframe-pdf';
  await page.route('**/managed-browser/navigate', async route => {
    const snapshot = mock.pushNavigation(target);
    mock.pushStagedDownload({
      stagingId: '00000000-0000-4000-8000-000000000021', filename: 'report.pdf',
      size: 218, mimeType: 'application/pdf', origin: 'https://water.example',
      inIframe: true, isPdf: true, privacyTainted: false,
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600000).toISOString(),
    });
    await expect(downloads).toHaveText('1');
    await route.fulfill({ json: snapshot });
  });
  await input.fill(target);
  const response = page.waitForResponse('**/managed-browser/navigate');
  await input.press('Enter');
  await response;
  await expect(page.locator('.mb-header').getByRole('button', { name: '刷新' })).toBeEnabled();
  await expect(downloads).toHaveText('1');
  await downloads.click();
  await expect(page.getByTestId('mb-download-banner')).toContainText('report.pdf');
});
