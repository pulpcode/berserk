import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page, type Route } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { migrateAdministratorAccounts } from '../../src/access/administrator-schema';
import { AccessStore } from '../../src/access/store';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';
import type { SessionSnapshot } from '../../src/contracts/index';
import type { WorkPrepareInput } from '../../src/contracts/collaboration';

const password = 'test-password-123';
const selector = (page: Page) => page.getByRole('button', { name: '选择模型', exact: true });
const picker = (page: Page) => page.getByRole('dialog', { name: '选择模型', exact: true });
const option = (page: Page, id: string) => picker(page).locator(`[data-model-choice="${id}"]`);
async function chooseModel(page: Page, id: string) {
  if (!await picker(page).isVisible()) await selector(page).click();
  await option(page, id).click();
}
const composer = (page: Page) => page.getByRole('textbox', { name: '发送消息', exact: true });

// Real local API, Pi and persistence; only the provider and explicit failure/latency cases are simulated.
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-model-selection-'));
  const db = await openDatabase(dir);
  const access = new AccessStore(db);
  const coordinatorId = await access.saveAccount({ username: 'coordinator', displayName: '总体用户', seatId: 'coordinator', seatName: '总体席', password, createPublicTask: true, manageModelSettings: true });
  await access.saveAccount({ username: 'member', displayName: '普通用户', seatId: 'member', seatName: '普通席位', password, createPublicTask: false, manageModelSettings: false });
  migrateAdministratorAccounts(db);
  const administratorId = await access.saveAdministratorAccount({ username: 'system-admin', displayName: '系统管理员', password });
  const tasks = ['模型项目 A', '模型项目 B'].map(title => access.create(access.identity(coordinatorId)!, { title, goal: '验证会话模型选择', visibility: 'public', clientActionId: randomUUID() }));
  db.close();
  const config = testConfig(dir, { seatId: 'coordinator', auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28800000 } });
  const fake = await fakeRuntime(config, () => ({ text: '默认模型测试完成', delayMs: 1200 }));
  const lab = await SessionService.create(config, fake.runtime);
  const sessions: Record<string, SessionSnapshot[]> = {};
  for (const seat of ['coordinator', 'member']) {
    sessions[seat] = [];
    for (const task of tasks) {
      const workspace = await lab.workspaces.ensureWorkspace(task.id, seat, task.title);
      sessions[seat].push(await lab.createSession(workspace.id, seat));
    }
  }
  const app = await createApp(lab);
  const pages: Page[] = [];
  const prepareReply = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const response = await app.inject({ method: request.method() as 'GET' | 'POST' | 'PUT' | 'DELETE', url: url.pathname + url.search, headers: { ...await request.allHeaders(), host: '127.0.0.1', origin: 'http://localhost:4310' }, ...(request.postDataBuffer() ? { payload: request.postDataBuffer()! } : {}) });
    return () => route.fulfill({ status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])), body: response.rawPayload });
  };
  return {
    lab, fake, sessions, prepareReply, administratorId,
    attach: async (page: Page) => { pages.push(page); await page.route('**/api/**', async route => { await (await prepareReply(route))(); }); },
    close: async () => { for (const page of pages) if (!page.isClosed()) { await page.goto('about:blank'); await page.unrouteAll({ behavior: 'wait' }); } await app.close(); await rm(dir, { recursive: true, force: true }); },
  };
}
async function signIn(page: Page, choice: string) {
  await page.goto('/');
  await page.getByLabel('席位', { exact: true }).selectOption(choice);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toHaveCount(0);
}
async function login(page: Page, seat: string) {
  await signIn(page, seat);
  await enter(page, 'A');
  await expect(selector(page)).toBeEnabled();
}
async function loginAdministrator(page: Page, accountId: string) {
  await signIn(page, 'account:' + accountId);
  await expect(page).toHaveURL(/\/capabilities$/);
}
async function openModelManagement(page: Page) {
  await page.getByRole('button', { name: '模型管理', exact: true }).click();
  await expect(page).toHaveURL(/\/models$/);
  await expect(page.getByRole('heading', { name: '模型管理', exact: true })).toBeVisible();
}
async function addPlatform(page: Page, name = '测试平台', provider = 'test-local', url = 'https://no-network.invalid', modelsPath?: string) {
  await page.getByRole('button', { name: '添加平台', exact: true }).click();
  const subview = page.getByRole('region', { name: '添加平台', exact: true });
  await expect(subview).toBeVisible();
  await expect(page.locator('.model-drawer-backdrop')).toHaveCount(0);
  await subview.getByRole('button', { name: /自定义配置/ }).click();
  await subview.getByLabel('平台名称', { exact: true }).fill(name);
  await subview.getByLabel('API Key', { exact: true }).fill('test-catalog-key-not-a-real-secret');
  await subview.getByLabel('API 地址', { exact: true }).fill(url);
  await subview.getByLabel('服务商标识', { exact: true }).fill(provider);
  if (modelsPath) {
    await subview.getByText('高级连接设置', { exact: true }).click();
    await subview.getByLabel('模型目录路径', { exact: true }).fill(modelsPath);
  }
  await subview.getByRole('button', { name: '保存连接', exact: true }).click();
  await expect(subview).toBeHidden();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
async function editDefaultModel(page: Page) {
  await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button', { name: /默认/ }).click();
  await page.getByRole('listitem').filter({ has: page.getByText('系统默认', { exact: true }) })
    .getByRole('button', { name: /^编辑模型 / }).click();
}
async function addModel(page: Page, lab: SessionService) {
  await openModelManagement(page);
  await addPlatform(page);
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  const subview = page.getByRole('region', { name: /手动添加模型/ });
  // Conservative defaults are prefilled while manual input stays fully editable.
  await expect(subview.getByLabel('上下文容量（token）', { exact: true })).toHaveValue('131072');
  await expect(subview.getByLabel('最大输出能力（token）', { exact: true })).toHaveValue('8192');
  await expect(subview.getByLabel('已确认该凭证可用于本系统的使用方式', { exact: true })).toHaveCount(0);
  await subview.getByLabel('模型 ID', { exact: true }).fill('deterministic-alternative');
  await subview.getByLabel('上下文容量（token）', { exact: true }).fill('32768');
  await subview.getByLabel('最大输出能力（token）', { exact: true }).fill('2048');
  await subview.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(subview).toBeHidden();
  await expect(page.getByRole('button', { name: '编辑模型 deterministic-alternative', exact: true })).toBeEnabled();
  return lab.modelCatalog().models.find(model => model.model === 'deterministic-alternative')!.id;
}
async function enter(page: Page, name: 'A' | 'B') {
  await page.getByRole('button', { name: `进入项目：模型项目 ${name}`, exact: true }).click();
  // The project title opens task details; explicitly enter its existing conversation.
  await page.getByRole('region', { name: `模型项目 ${name}`, exact: true }).getByRole('button', { name: '新会话', exact: true }).click();
  await expect(page.locator('.workspace-header .workspace-name')).toHaveText(`模型项目 ${name}`);
  await expect(composer(page)).toBeEnabled();
}

test('thinking settings preserve legacy until an explicit supported mode is saved, without model calls', async ({ page }) => {
  const extensionPath = process.env.B3_ZOOM_EXTENSION;
  const zoomContext = extensionPath ? await chromium.launchPersistentContext('', { channel: 'chromium', headless: false, ignoreDefaultArgs: ['--disable-extensions'], viewport: { width: 1440, height: 960 }, args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] }) : undefined;
  if (zoomContext) page = await zoomContext.newPage();
  const env = await setup(); await env.attach(page);
  try {
    await loginAdministrator(page, env.administratorId);
    await openModelManagement(page);
    await editDefaultModel(page);
    const editSubview = page.getByRole('region', { name: '编辑模型', exact: true });
    await expect(editSubview.getByLabel('推理模式', { exact: true })).toHaveValue('legacy');
    await editSubview.getByLabel('上下文容量（token）', { exact: true }).fill('65536');
    await editSubview.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(editSubview).toBeHidden();
    await expect(page.getByText('模型配置已保存，下次发送消息时生效。', { exact: true })).toBeVisible();
    expect(env.lab.modelSettings().thinkingExplicit).toBe(false);
    await addPlatform(page, '方舟测试', 'ark-browser-check', 'https://ark.cn-beijing.volces.com/api/plan/v3');
    await editDefaultModel(page);
    await editSubview.getByLabel('所属平台', { exact: true }).selectOption({ label: '方舟测试' });
    await editSubview.getByLabel('模型 ID', { exact: true }).fill('deepseek-v4.1-flash');
    await editSubview.getByLabel('上下文容量（token）', { exact: true }).fill('65536');
    await editSubview.getByLabel('最大输出能力（token）', { exact: true }).fill('8192');
    const thinking = editSubview.getByLabel('推理模式', { exact: true });
    await thinking.focus(); await thinking.selectOption('high');
    await editSubview.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(editSubview).toBeHidden();
    await expect(page.getByText('模型配置已保存，下次发送消息时生效。', { exact: true })).toBeVisible();
    expect(env.lab.modelSettings()).toMatchObject({ thinkingExplicit: true, thinkingMode: 'high', thinkingSupported: true });
    await page.getByRole('listitem').filter({ has: page.getByText('系统默认', { exact: true }) })
      .getByRole('button', { name: /^编辑模型 / }).click();
    await expect(thinking).toHaveValue('high');
    await thinking.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('model-thinking-settings-1440.png') });
    if (process.env.B3_VERIFY_BROWSER_ZOOM === 'true') {
      const before = await page.evaluate(() => ({ ratio: devicePixelRatio, width: innerWidth }));
      let nativeFactor: number | undefined;
      if (zoomContext) {
        const worker = zoomContext.serviceWorkers()[0] ?? await zoomContext.waitForEvent('serviceworker');
        nativeFactor = await worker.evaluate(async url => {
          const chrome = (globalThis as unknown as { chrome: { tabs: { query: (query: object) => Promise<Array<{ id: number; url?: string }>>; setZoom: (id: number, factor: number) => Promise<void>; getZoom: (id: number) => Promise<number> } } }).chrome;
          const tab = (await chrome.tabs.query({})).find(tab => tab.url === url)!;
          await chrome.tabs.setZoom(tab.id, 1.25); return chrome.tabs.getZoom(tab.id);
        }, page.url());
        expect(nativeFactor).toBe(1.25);
      } else await page.keyboard.press('Meta+-');
      await page.waitForTimeout(500);
      const after = await page.evaluate(() => ({ ratio: devicePixelRatio, width: innerWidth }));
      await test.info().attach('native-browser-zoom-attempt', { body: JSON.stringify({ before, after, nativeFactor }), contentType: 'application/json' });
      await page.screenshot({ path: test.info().outputPath('model-settings-native-zoom-attempt.png') });
      expect(after.ratio).not.toBe(before.ratio);
    }
    expect(env.fake.calls).toHaveLength(0);
  } finally { await env.close(); await zoomContext?.close(); }
});

test('administrators maintain the model catalog while ordinary seats select models per conversation', async ({ page, browser }) => {
  test.setTimeout(60000);
  const env = await setup();
  const context = await browser.newContext();
  const member = await context.newPage();
  await env.attach(page); await env.attach(member);
  const forbiddenSettingsReads: string[] = [];
  member.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/settings/model')) forbiddenSettingsReads.push(request.url()); });
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settingNav = page.getByRole('navigation', { name: '设置分类' });
    await expect(settingNav.getByRole('button')).toHaveText(['账户', '个人偏好', '后台作业']);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '编辑模型 deterministic-alternative', exact: true }).click();
    const editSubview = page.getByRole('region', { name: '编辑模型', exact: true });
    await editSubview.getByLabel('模型 ID', { exact: true }).fill('deterministic-reviewed');
    await editSubview.getByLabel('显示名称', { exact: true }).fill('deterministic-reviewed');
    // Editing model identity preserves filled capacity values without requiring a per-model usage-confirmation checkbox.
    await expect(editSubview.getByLabel('上下文容量（token）', { exact: true })).toHaveValue('32768');
    await expect(editSubview.getByLabel('最大输出能力（token）', { exact: true })).toHaveValue('2048');
    await expect(editSubview.getByLabel('已确认该凭证可用于本系统的使用方式', { exact: true })).toHaveCount(0);
    await editSubview.getByRole('group', { name: '上下文容量快捷档位', exact: true }).getByRole('button', { name: '64K', exact: true }).click();
    await editSubview.getByRole('group', { name: '最大输出快捷档位', exact: true }).getByRole('button', { name: '4K', exact: true }).click();
    await expect(editSubview.getByLabel('上下文容量（token）', { exact: true })).toHaveValue('65536');
    await expect(editSubview.getByLabel('最大输出能力（token）', { exact: true })).toHaveValue('4096');
    // Sidebar navigation guard protects unsaved edits in the in-page subview.
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: '能力中心', exact: true }).click();
    await expect(editSubview).toBeVisible();
    page.once('dialog', dialog => dialog.dismiss());
    await editSubview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editSubview.getByLabel('模型 ID', { exact: true })).toHaveValue('deterministic-reviewed');
    await editSubview.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(editSubview).toBeHidden();
    await expect(page.getByRole('button', { name: '编辑模型 deterministic-reviewed', exact: true })).toBeVisible();

    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '账户', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await login(page, 'coordinator');
    await selector(page).click();
    await expect(option(page, modelId)).toContainText('deterministic-reviewed');
    await page.keyboard.press('Escape');
    await expect(selector(page)).toBeFocused();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(page.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    const choicesResponse = member.waitForResponse(response => new URL(response.url()).pathname === '/api/models');
    await login(member, 'member');
    const choices = await (await choicesResponse).json();
    expect(JSON.stringify(choices)).not.toContain('no-network.invalid');
    expect(JSON.stringify(choices)).not.toContain('test-catalog-key-not-a-real-secret');
    await member.getByRole('button', { name: '设置', exact: true }).click();
    await expect(member.getByRole('button', { name: '账户', exact: true })).toBeVisible();
    await expect(member.getByRole('navigation', { name: '设置分类' }).getByRole('button')).toHaveText(['账户', '个人偏好']);
    await expect(member.getByRole('button', { name: '手动添加', exact: true })).toHaveCount(0);
    await member.getByRole('dialog', { name: '设置', exact: true }).screenshot({ path: test.info().outputPath('seat-settings-desktop.png') });
    await member.keyboard.press('Escape');
    await enter(member, 'A');
    await composer(member).fill('A 独立草稿');
    await chooseModel(member, modelId);
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await expect(composer(member)).toHaveValue('A 独立草稿');
    await enter(member, 'B');
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await composer(member).fill('B 独立草稿');
    await enter(member, 'A');
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await expect(composer(member)).toHaveValue('A 独立草稿');
    await member.reload();
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await expect(composer(member)).toHaveValue('A 独立草稿');
    await enter(member, 'B');
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(composer(member)).toHaveValue('B 独立草稿');
    await member.route('**/api/models', route => route.fulfill({ json: { ...choices, models: [...choices.models,
      { id: 'unconfigured', provider: 'test', model: '未配置密钥', configured: false, contextReady: true, contextWindow: 32768, maxOutputTokens: 2048 },
      { id: 'incomplete', provider: 'test', model: '参数未填写', configured: true, contextReady: false, contextWindow: null, maxOutputTokens: null },
      { id: 'disabled-a', provider: 'test', model: '停用模型一', configured: true, contextReady: true, available: false, contextWindow: 32768, maxOutputTokens: 2048 },
      { id: 'disabled-b', provider: 'test', model: '停用模型二', configured: true, contextReady: true, available: false, contextWindow: 32768, maxOutputTokens: 2048 },
    ] } }));
    await member.reload();
    await member.setViewportSize({ width: 1060, height: 800 });
    await selector(member).click();
    await expect(option(member, 'unconfigured')).toBeDisabled();
    await expect(option(member, 'incomplete')).toBeDisabled();
    await expect(picker(member)).toBeInViewport();
    const search = picker(member).getByRole('searchbox', { name: '搜索模型', exact: true });
    await expect(search).toBeFocused();
    await search.fill('DETERMINISTIC-REVIEWED');
    await expect(picker(member).locator('[data-model-choice]')).toHaveCount(1);
    await search.press('ArrowDown');
    await expect(option(member, modelId)).toBeFocused();
    await member.keyboard.press('Escape');
    await expect(selector(member)).toBeFocused();
    expect(forbiddenSettingsReads).toHaveLength(0);
    expect(env.lab.get(env.sessions.member[0]!.id, 'member').modelId).toBe(modelId);
    expect(env.lab.get(env.sessions.member[1]!.id, 'member').modelId).toBe('default');
    expect(env.fake.calls).toHaveLength(0);
  } finally { await env.close(); await context.close(); }
});

test('failed and delayed model selection stays with its conversation; busy and queued sessions cannot switch', async ({ page, browser }) => {
  test.setTimeout(60000);
  const env = await setup();
  const context = await browser.newContext();
  const member = await context.newPage();
  await env.attach(page); await env.attach(member);
  let release: (() => Promise<void>) | undefined;
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    await page.keyboard.press('Escape');
    await login(member, 'member');
    await enter(member, 'A');
    await composer(member).fill('模型变更保留草稿');
    const modelUrl = `**/api/sessions/${env.sessions.member[0]!.id}/model`;
    await member.route(modelUrl, route => route.fulfill({ status: 503, json: { error: { code: 'TEMPORARILY_UNAVAILABLE', message: '模型选择暂时失败，请重试' } } }), { times: 1 });
    await chooseModel(member, modelId);
    await expect(member.getByRole('alert')).toContainText('模型选择暂时失败，请重试');
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(composer(member)).toHaveValue('模型变更保留草稿');

    await member.route(modelUrl, async route => { release = await env.prepareReply(route); }, { times: 1 });
    await chooseModel(member, modelId);
    await expect.poll(() => Boolean(release)).toBe(true);
    await enter(member, 'B');
    await composer(member).fill('等待其他会话时的 B 草稿');
    await release!(); release = undefined;
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(composer(member)).toHaveValue('等待其他会话时的 B 草稿');
    await enter(member, 'A');
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await expect(composer(member)).toHaveValue('模型变更保留草稿');

    await member.route(modelUrl, route => { release = () => route.fulfill({ status: 503, json: { error: { code: 'TEMPORARILY_UNAVAILABLE', message: '来自 A 的迟到模型错误' } } }); }, { times: 1 });
    await chooseModel(member, 'default');
    await expect.poll(() => Boolean(release)).toBe(true);
    await enter(member, 'B');
    await release!(); release = undefined;
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(member.getByText(/来自 A 的迟到模型错误/)).toHaveCount(0);
    await expect(composer(member)).toHaveValue('等待其他会话时的 B 草稿');

    await member.setViewportSize({ width: 1060, height: 800 });
    await expect(selector(member)).toBeInViewport();
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await composer(member).fill('使用默认测试模型运行');
    await member.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(selector(member)).toBeDisabled();
    await expect(member.getByText('默认模型测试完成', { exact: true })).toBeVisible();
    await expect(selector(member)).toBeEnabled();
    // This assertion counts Agent execution; input prediction is an independent no-tool call.
    expect(env.fake.calls.filter(call => Boolean(call.context.tools?.length))).toHaveLength(1);

    await member.setViewportSize({ width: 1440, height: 960 });
    const reserved = { ...env.lab.get(env.sessions.member[0]!.id, 'member'), backgroundJob: { id: randomUUID(), status: 'queued', revision: 1 } };
    await member.route(`**/api/sessions/${env.sessions.member[0]!.id}`, route => route.fulfill({ json: reserved }));
    await enter(member, 'A');
    await expect(selector(member)).toBeDisabled();
    await expect(composer(member)).toHaveValue('模型变更保留草稿');
  } finally { await release?.(); await env.close(); await context.close(); }
});

test('an administrator can prepare disabled Kimi entries without a key while a legacy model manager has no configuration entry', async ({page,browser}) => {
  const env = await setup(), context = await browser.newContext(), legacy = await context.newPage();
  await env.attach(page); await env.attach(legacy);
  try {
    await loginAdministrator(page, env.administratorId);
    await openModelManagement(page);
    await page.getByRole('button', { name: '添加平台', exact: true }).click();
    const addSubview = page.getByRole('region', { name: '添加平台', exact: true });
    for (const presetName of ['DeepSeek 官方', 'Kimi Code', '火山引擎方舟', '自定义配置']) {
      await expect(addSubview.getByRole('button', { name: new RegExp(presetName) })).toBeVisible();
    }
    await expect(addSubview.getByLabel('API 地址', { exact: true })).toHaveCount(0);
    await addSubview.getByRole('button', { name: /Kimi Code/ }).click();
    await expect(addSubview.getByText('https://api.kimi.com/coding', { exact: true })).toBeVisible();
    await expect(addSubview.getByLabel('API Key', { exact: true })).toBeVisible();
    await expect(addSubview.getByLabel('密钥环境变量', { exact: true })).toHaveCount(0);
    await expect(addSubview.getByLabel('启用平台', { exact: true })).toBeChecked();
    await addSubview.getByLabel('启用平台', { exact: true }).uncheck();
    await addSubview.getByText('高级连接设置', { exact: true }).click();
    await expect(addSubview.getByLabel('API 地址', { exact: true })).toHaveValue('https://api.kimi.com/coding');
    await expect(addSubview.getByLabel('API 协议', { exact: true })).toHaveValue('anthropic-messages');
    await addSubview.getByRole('button', { name: '保存连接', exact: true }).click();
    await expect(addSubview).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Kimi Code', exact: true })).toBeVisible();

    await page.getByRole('button', { name: '选择内置模型', exact: true }).first().click();
    const importSubview = page.getByRole('region', { name: /导入模型/ });
    await importSubview.getByRole('checkbox', { name: /Kimi K2.8 Preview/ }).check();
    // Compact import settings expand once selected; disable before import to test toggling later.
    await expect(importSubview.getByRole('region', { name: '导入设置', exact: true })).toBeVisible();
    await importSubview.getByLabel('导入后立即启用', { exact: true }).uncheck();
    await importSubview.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click();
    await expect(importSubview).toBeHidden();

    await page.getByRole('button', { name: '编辑模型 Kimi K2.8 Preview', exact: true }).click();
    const editSubview = page.getByRole('region', { name: '编辑模型', exact: true });
    await expect(editSubview.getByLabel('模型 ID', { exact: true })).toHaveValue('kimi-for-coding');
    await expect(editSubview.getByLabel('上下文容量（token）', { exact: true })).toHaveValue('262144');
    await expect(editSubview.getByLabel('最大输出能力（token）', { exact: true })).toHaveValue('32768');
    await expect(editSubview.getByLabel('启用模型', { exact: true })).not.toBeChecked();
    await editSubview.getByText('模型能力与兼容参数', { exact: true }).click();
    await expect(editSubview.getByRole('radio', { name: '支持思考（可关闭）', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(editSubview.getByLabel('默认思考档位', { exact: true })).toHaveValue('low');
    // Anthropic platform hides OpenAI-specific thinking parameter format and nests raw JSON by default.
    await expect(editSubview.getByLabel('思考参数格式', { exact: true })).toHaveCount(0);
    await expect(editSubview.getByLabel('思考档位映射（JSON）', { exact: true })).toBeHidden();
    // Regression guard: capability checkboxes must remain compact and arranged horizontally without inheriting full-width text-input styles.
    const textCheckboxBox = await editSubview.getByRole('checkbox', { name: '文本', exact: true }).boundingBox();
    const imageCheckboxBox = await editSubview.getByRole('checkbox', { name: '图片', exact: true }).boundingBox();
    expect(textCheckboxBox).not.toBeNull();
    expect(imageCheckboxBox).not.toBeNull();
    expect(textCheckboxBox!.width).toBeLessThanOrEqual(24);
    expect(textCheckboxBox!.height).toBeLessThanOrEqual(24);
    expect(Math.abs(textCheckboxBox!.y - imageCheckboxBox!.y)).toBeLessThanOrEqual(4);
    await editSubview.getByRole('checkbox', { name: 'low', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('model-capabilities-advanced-desktop.png') });
    expect(env.lab.modelCatalog().models.find(model => model.model === 'kimi-for-coding')).toMatchObject({ available: false, enabled: false, contextWindow: 262144, maxOutputTokens: 32768, defaultThinkingLevel: 'low' });
    await editSubview.getByRole('button', { name: 'Kimi Code', exact: true }).click();
    await expect(editSubview).toBeHidden();

    await page.setViewportSize({ width: 1060, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('kimi-model-settings-desktop.png') });

    const kimiPlatform = env.lab.modelCatalog().platforms!.find(platform => platform.provider === 'kimi-coding')!;
    await page.getByRole('button', { name: '编辑连接', exact: true }).click();
    const editPlatformSubview = page.getByRole('region', { name: /编辑连接/ });
    await editPlatformSubview.getByLabel('API Key', { exact: true }).fill('kimi-test-saved-key');
    await editPlatformSubview.getByLabel('启用平台', { exact: true }).check();
    await editPlatformSubview.getByRole('button', { name: '保存连接', exact: true }).click();
    await expect(editPlatformSubview).toBeHidden();
    await expect(page.getByText('平台连接配置已保存。', { exact: true })).toBeVisible();

    // Since Kimi preset already carries verified capacity, toggling its inline switch enables it in one click!
    await page.getByRole('switch', { name: '启用或停用模型 Kimi K2.8 Preview', exact: true }).click();
    const kimiRow = page.getByRole('listitem').filter({ hasText: 'Kimi K2.8 Preview' });
    await expect(kimiRow).toContainText('可用');
    // Regression guard (#1): at 1060px desktop width, container queries must keep model titles wide and readable (never crushed vertically).
    const kimiTitleBox = await kimiRow.locator('strong').boundingBox();
    expect(kimiTitleBox).not.toBeNull();
    expect(kimiTitleBox!.width).toBeGreaterThanOrEqual(110);
    expect(kimiTitleBox!.height).toBeLessThanOrEqual(32);
    await page.screenshot({ path: test.info().outputPath('admin-platform-detail-desktop.png') });

    // Registry aliases also trigger credential rebinding with proactive inline warning before submit.
    await page.getByRole('button', { name: '编辑连接', exact: true }).click();
    await expect(editPlatformSubview.getByLabel('API Key', { exact: true })).toHaveValue('');
    await editPlatformSubview.getByLabel('服务商标识', { exact: true }).fill('kimi-official-alias');
    await expect(editPlatformSubview.getByText(/保存时须重新填写对应的 API Key/)).toBeVisible();
    await editPlatformSubview.getByRole('button', { name: '保存连接', exact: true }).click();
    await expect(editPlatformSubview.locator('#platform-key-error')).toContainText('重新填写');
    await editPlatformSubview.getByLabel('API Key', { exact: true }).fill('kimi-test-replacement-key');
    await editPlatformSubview.getByRole('button', { name: '保存连接', exact: true }).click();
    await expect(editPlatformSubview).toBeHidden();
    await expect.poll(() => env.lab.modelCatalog().platforms!.find(platform => platform.id === kimiPlatform.id)?.provider).toBe('kimi-official-alias');
    await page.getByRole('button', { name: '编辑连接', exact: true }).click();
    await expect(editPlatformSubview.getByLabel('API Key', { exact: true })).toHaveValue('');
    await editPlatformSubview.getByRole('button', { name: '取消', exact: true }).click();
    const storage = await page.evaluate(() => JSON.stringify({ session: { ...sessionStorage }, local: { ...localStorage } }));
    expect(storage).not.toContain('kimi-test-replacement-key');

    await login(legacy, 'coordinator');
    await expect(legacy.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await legacy.getByRole('button', { name: '设置', exact: true }).click();
    await expect(legacy.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await expect(legacy.getByRole('button', { name: '账户', exact: true })).toBeVisible();
    expect(env.fake.calls).toHaveLength(0);
  } finally {await env.close();await context.close();}
});

test('HTTP risk stays with the saved target and an unauthenticated directory works without user warnings', async ({ page, browser }) => {
  const env = await setup();
  const member = await browser.newPage();
  await env.attach(page); await env.attach(member);
  const requests: string[] = [];
  let listAvailable = true;
  const service = createServer((req, res) => {
    requests.push(req.headers.authorization || req.headers['x-api-key'] ? 'unexpected credential' : req.url!);
    res.writeHead(listAvailable ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'local-test-model' }] }));
  });
  try {
    await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
    const address = service.address();
    if (!address || typeof address === 'string') throw new Error('Missing test service port');
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    await loginAdministrator(page, env.administratorId);
    await openModelManagement(page);
    await page.getByRole('button', { name: '添加平台', exact: true }).click();
    await page.getByRole('button', { name: /自定义配置/ }).click();
    const name = page.getByLabel('平台名称', { exact: true });
    const url = page.getByLabel('API 地址', { exact: true });
    const auth = page.getByLabel('认证方式', { exact: true });
    const risk = page.getByRole('checkbox', { name: /HTTP 连接风险/ });
    const save = page.getByRole('button', { name: '保存连接', exact: true });
    const key = page.getByLabel('API Key', { exact: true });
    await name.fill('本机平台');
    await url.fill('http://ollama:11434/v1');
    await page.getByLabel('服务商标识', { exact: true }).fill('local-platform');
    await expect(auth).toHaveValue('apiKey');
    await key.fill('test-only-key');
    await expect(page.getByText(/API Key 也会通过此连接发送/)).toBeVisible();
    await expect(save).toBeDisabled();
    await risk.check();
    await url.fill(baseUrl);
    await expect(risk).not.toBeChecked();
    await expect(page.getByText(/Axon 服务所在的环境/)).toBeVisible();
    await risk.check();
    await auth.selectOption('none');
    await expect(key).toHaveCount(0);
    await expect(risk).not.toBeChecked();
    await expect(save).toBeDisabled();
    await risk.check();
    const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/settings/platforms'));
    await save.click();
    expect((await submitted).postDataJSON()).not.toHaveProperty('apiKey');
    await expect(page.getByText('无需认证', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '立即获取模型', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.locator('.model-test-result.is-ok')).toContainText('/v1/models');
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await page.getByRole('checkbox', { name: /local-test-model/ }).check();
    await page.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click();
    await expect(page.getByRole('button', { name: '编辑模型 local-test-model', exact: true })).toBeVisible();
    expect(requests).toEqual(['/v1/models', '/v1/models']);
    const model = env.lab.modelCatalog().models.find(item => item.model === 'local-test-model')!;
    await login(member, 'member');
    await selector(member).click();
    await expect(option(member, model.id)).not.toContainText(/HTTP|未加密/i);
    await chooseModel(member, model.id);
    await expect(selector(member)).toHaveAttribute('data-model-id', model.id);
    await expect(member.getByText(/HTTP 连接风险/)).toHaveCount(0);

    const toggle = page.getByRole('switch', { name: '启用或停用平台 本机平台', exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: '编辑连接', exact: true }).click();
    await expect(auth).toHaveValue('none');
    await expect(risk).toBeChecked();
    await name.fill('本机平台更名');
    await expect(risk).toBeChecked();
    await page.route('**/api/settings/platforms/*', route => route.fulfill({
      status: 409, json: { error: { code: 'MODEL_SETTINGS_CONFLICT', message: '平台已被修改。' } },
    }), { times: 1 });
    await save.click();
    await page.getByRole('button', { name: '查看最新配置', exact: true }).click();
    await expect(risk).not.toBeChecked();
    await expect(save).toBeDisabled();
    await risk.check();
    await save.click();
    await expect(page.getByRole('heading', { name: '本机平台更名' })).toBeVisible();
    listAvailable = false;
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('404');
    await page.getByRole('button', { name: '改为手动填写', exact: true }).click();
    await expect(page.getByLabel('模型 ID', { exact: true })).toBeVisible();
  } finally {
    service.close();
    await member.close();
    await env.close();
  }
});

test('directory candidates can be saved selectively with optional one-step readiness and failures preserve manual entry', async ({ page }) => {
  const env = await setup(); await env.attach(page);
  try {
    await loginAdministrator(page, env.administratorId);
    await openModelManagement(page);
    // Custom platform WITHOUT manual modelsPath omits the default directory fact and still supports Option A auto-probing.
    await addPlatform(page, '目录平台', 'custom-directory', 'https://directory.invalid/v1');
    await expect(page.getByText('自动探测（默认）', { exact: true })).toHaveCount(0);
    const platform = env.lab.modelCatalog().platforms!.find(item => item.provider === 'custom-directory')!;
    const directory = `**/api/settings/platforms/${platform.id}/models`;
    let fail = false;
    await page.route(directory, route => route.request().method() !== 'GET' ? route.fallback() : fail
      ? route.fulfill({ status: 502, json: { error: { code: 'MODEL_DISCOVERY_FAILED', message: '无法读取平台目录，请手动填写模型 ID。' } } })
      : route.fulfill({ json: {
        version: env.lab.modelCatalog().version,
        resolvedPath: '/v1/models',
        models: [
          { id: 'candidate-a', contextWindow: 200000, maxOutputTokens: 16384, specSource: 'directory' },
          { id: 'candidate-b' },
        ],
      } }));

    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    const importSubview = page.getByRole('region', { name: /导入模型/ });
    await expect(importSubview.getByRole('button', { name: '重新获取', exact: true })).toHaveAttribute('title', /\/v1\/models/);
    await importSubview.getByRole('checkbox', { name: /candidate-a/ }).check();
    // Compact import settings expand immediately; uncheck enable to verify importing a disabled model with directory-reported capacity.
    await importSubview.getByLabel('导入后立即启用', { exact: true }).uncheck();
    await importSubview.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click();
    await expect(importSubview).toBeHidden();
    expect(env.lab.modelCatalog().models.filter(model => model.platformId === platform.id)).toMatchObject([
      { model: 'candidate-a', enabled: false, usageConfirmed: true, contextWindow: 200000, maxOutputTokens: 16384, available: false },
    ]);

    // Second import demonstrates existing deduplication + default enable + collapsible uniform capacity override.
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(importSubview.getByText('candidate-a（已添加）', { exact: true })).toBeVisible();
    await importSubview.getByRole('checkbox', { name: /candidate-b/ }).check();
    await expect(importSubview.getByLabel('导入后立即启用', { exact: true })).toBeChecked();
    await importSubview.getByText('统一覆盖导入容量（可选）', { exact: true }).click();
    await importSubview.getByLabel('统一上下文容量（可选覆盖）', { exact: true }).fill('65536');
    await importSubview.getByLabel('统一最大输出（可选覆盖）', { exact: true }).fill('8192');
    await importSubview.getByRole('button', { name: '添加所选模型 (1)', exact: true }).click();
    await expect(importSubview).toBeHidden();
    await expect(page.getByRole('listitem').filter({ hasText: 'candidate-b' })).toContainText('可用');
    expect(env.lab.modelCatalog().models.find(model => model.model === 'candidate-b')).toMatchObject({
      enabled: true, usageConfirmed: true, contextWindow: 65536, maxOutputTokens: 8192, available: true,
    });

    // In-page model subview offers quick switching between models on the same platform with dirty guard.
    await page.getByRole('button', { name: '编辑模型 candidate-a', exact: true }).click();
    const editSubview = page.getByRole('region', { name: '编辑模型', exact: true });
    await expect(editSubview.getByLabel('模型 ID', { exact: true })).toHaveValue('candidate-a');
    const switcher = editSubview.getByRole('combobox', { name: '切换编辑模型', exact: true });
    const candidateBId = env.lab.modelCatalog().models.find(model => model.model === 'candidate-b')!.id;
    await switcher.selectOption(candidateBId);
    await expect(editSubview.getByLabel('模型 ID', { exact: true })).toHaveValue('candidate-b');
    await page.keyboard.press('Escape');
    await expect(editSubview).toBeHidden();

    fail = true;
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await expect(importSubview.getByRole('alert')).toContainText('请手动填写模型 ID');
    await importSubview.getByRole('button', { name: '改为手动填写', exact: true }).first().click();
    const manualSubview = page.getByRole('region', { name: /手动添加模型/ });
    const field = manualSubview.getByLabel('模型 ID', { exact: true });
    await field.fill('manual-model');
    await manualSubview.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(manualSubview).toBeHidden();
    await expect.poll(() => env.lab.modelCatalog().models.filter(model => model.platformId === platform.id).map(model => model.model)).toEqual(['candidate-a', 'candidate-b', 'manual-model']);
  } finally { await env.close(); }
});

test('a previously selected model becoming unavailable disables sending and preserves the draft until another model is selected', async ({page,browser}) => {
  const env = await setup(), context = await browser.newContext(), member = await context.newPage();
  await env.attach(page); await env.attach(member);
  try {
    await loginAdministrator(page, env.administratorId); const modelId = await addModel(page, env.lab);
    await page.keyboard.press('Escape');
    await login(member,'member');
    await chooseModel(member, modelId); await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await composer(member).fill('停用期间仍保留的草稿');
    const current = env.lab.modelCatalog().models.find(model=>model.id===modelId)!;
    await env.lab.updateModelProfile({platformId:current.platformId,model:current.model,enabled:false,expectedVersion:current.version},modelId);
    const refreshed = member.waitForResponse(response=>new URL(response.url()).pathname==='/api/models');
    await member.evaluate(()=>window.dispatchEvent(new Event('focus'))); await refreshed;
    await expect(member.getByText('当前模型已停用或尚未开放，请在下方改选其他可用模型。草稿会保留。',{exact:true})).toBeVisible();
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await selector(member).click();
    await expect(option(member, modelId)).toBeDisabled();
    await member.keyboard.press('Escape');
    await expect(member.getByRole('button',{name:'发送消息',exact:true})).toBeDisabled();
    await expect(composer(member)).toHaveValue('停用期间仍保留的草稿');
    await member.getByRole('button', { name: '改用默认模型', exact: true }).click();
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(member.getByRole('button',{name:'发送消息',exact:true})).toBeEnabled();
    await expect(composer(member)).toHaveValue('停用期间仍保留的草稿');
    expect(env.fake.calls).toHaveLength(0);
  } finally {await env.close();await context.close();}
});

test('deleting a platform removes its choices and preserves affected conversations', async ({ page, browser }) => {
  const env = await setup(), context = await browser.newContext(), member = await context.newPage();
  await env.attach(page); await env.attach(member);
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    await login(member, 'member');
    await composer(member).fill('这段会话历史需要保留');
    await member.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(member.getByText('默认模型测试完成', { exact: true })).toBeVisible();
    await chooseModel(member, modelId);
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await composer(member).fill('删除配置后保留草稿');
    const remove = page.getByRole('button', { name: '删除平台', exact: true });
    page.once('dialog', async dialog => {
      await dialog.dismiss();
      expect(dialog.message()).toContain('1 个模型');
    });
    await remove.click();
    await expect(page.getByRole('heading', { name: '测试平台', exact: true })).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await remove.click();
    await expect(page.getByText('平台配置已删除。', { exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button', { name: /测试平台/ })).toHaveCount(0);
    await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button', { name: /默认/ }).click();
    await expect(page.getByRole('button', { name: '删除平台', exact: true })).toBeDisabled();

    await member.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(member.getByText('当前模型已删除，请在下方改选其他可用模型。草稿会保留。', { exact: true })).toBeVisible();
    await expect(member.getByRole('article', { name: '你的消息' }).getByText('这段会话历史需要保留', { exact: true })).toBeVisible();
    await expect(member.getByText('默认模型测试完成', { exact: true })).toBeVisible();
    await expect(composer(member)).toHaveValue('删除配置后保留草稿');
    await expect(member.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
    await selector(member).click();
    await expect(option(member, modelId)).toHaveCount(0);
    await member.keyboard.press('Escape');
    await member.getByRole('button', { name: '改用默认模型', exact: true }).click();
    await expect(member.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
    await expect(composer(member)).toHaveValue('删除配置后保留草稿');
  } finally { await env.close(); await context.close(); }
});

test('personal defaults synchronize across settings and tabs while system changes apply to new conversations', async ({ page, browser }) => {
  const env = await setup(), context = await browser.newContext();
  const member = await context.newPage(), otherTab = await context.newPage();
  await env.attach(page); await env.attach(member); await env.attach(otherTab);
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    await login(member, 'member');
    await selector(member).click();
    const setPersonal = picker(member).getByRole('button', { name: /设为默认.*deterministic-alternative/ });
    await setPersonal.click();
    await expect(picker(member).getByText('我的默认', { exact: true })).toBeVisible();
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await member.keyboard.press('Escape');
    await expect(selector(member)).toBeFocused();
    await member.getByRole('button', { name: '设置', exact: true }).click();
    await member.getByRole('button', { name: '个人偏好', exact: true }).click();
    const preferences = member.getByRole('region', { name: '个人默认模型', exact: true });
    await expect(preferences.getByRole('combobox', { name: '默认模型', exact: true })).toHaveValue(modelId);
    await member.keyboard.press('Escape');

    await otherTab.goto(member.url());
    await otherTab.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(selector(otherTab)).toHaveAttribute('data-model-id', modelId);
    await member.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await member.getByRole('button', { name: '设置', exact: true }).click();
    await member.getByRole('button', { name: '个人偏好', exact: true }).click();
    await preferences.getByRole('combobox', { name: '默认模型', exact: true }).selectOption('');
    await preferences.getByRole('button', { name: '保存默认模型', exact: true }).click();
    await expect(preferences.getByText(/个人默认模型已保存/)).toBeVisible();
    await member.keyboard.press('Escape');
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await otherTab.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(selector(otherTab)).toHaveAttribute('data-model-id', 'default');

    await page.getByRole('button', { name: '设为默认', exact: true }).click();
    await expect(page.getByText('系统默认模型已更新。', { exact: true })).toBeVisible();
    expect(env.lab.modelChoices().defaultModelId).toBe(modelId);
    await otherTab.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(selector(otherTab)).toHaveAttribute('data-model-id', modelId);
    await enter(otherTab, 'A');
    await expect(selector(otherTab)).toHaveAttribute('data-model-id', 'default');
    const oldPlatformId = env.lab.modelCatalog().models.find(model => model.id === 'default')!.platformId;
    const oldPlatform = env.lab.modelCatalog().platforms!.find(platform => platform.id === oldPlatformId)!;
    await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button').filter({ hasText: oldPlatform.name }).click();
    await expect(page.getByRole('button', { name: '删除平台', exact: true })).toBeEnabled();
  } finally { await env.close(); await context.close(); }
});

test('work conversations resolve their own default and leave the workspace model and text draft intact', async ({ page, browser }) => {
  const env = await setup(), context = await browser.newContext(), member = await context.newPage();
  await env.attach(page); await env.attach(member);
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    const owner = env.lab.workspaces.get(env.sessions.coordinator[0].workspaceId, 'coordinator');
    const service = env.lab.collaboration!;
    async function act(seatId: string, input: WorkPrepareInput) {
      const action = await service.prepare({ seatId }, input, { source: 'page', clientActionId: randomUUID() });
      return service.commitPage({ seatId }, action.operationId);
    }
    const assigned = await act('coordinator', { kind: 'assign', taskSpaceId: owner.taskSpaceId, payload: {
      workspaceId: owner.id, assigneeSeatId: 'member', title: '验证独立办理模型', goal: '保留原对话草稿。', inputPaths: [],
    } });
    await act('member', { kind: 'claim', workItemId: assigned.workItemId, expectedRevision: assigned.revision, payload: {} });
    await login(member, 'member');
    const workspaceId = env.sessions.member[0].workspaceId;
    await member.goto(`/?new&workspace=${workspaceId}`);
    await chooseModel(member, modelId);
    await composer(member).fill('无关的聊天草稿');
    await member.getByRole('button', { name: '工作待办', exact: true }).click();
    await member.getByRole('button', { name: /验证独立办理模型/ }).click();
    await member.getByRole('button', { name: '新建对话办理', exact: true }).click();
    await expect(member.getByRole('button', { name: '查看关联工作' })).toBeVisible();
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');
    await expect(composer(member)).toHaveValue('');
    const [workSession] = service.read({ seatId: 'member' }, assigned.workItemId).sessionIds;
    expect(env.lab.get(workSession, 'member').modelId).toBe('default');
    await member.goto(`/?new&workspace=${workspaceId}`);
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
    await expect(composer(member)).toHaveValue('无关的聊天草稿');
  } finally { await env.close(); await context.close(); }
});

test('a fresh draft explains personal and system default fallback before sending', async ({ page, browser }) => {
  const env = await setup(), context = await browser.newContext(), member = await context.newPage();
  await env.attach(page); await env.attach(member);
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    await login(member, 'member');
    await selector(member).click();
    await picker(member).getByRole('button', { name: /设为默认.*deterministic-alternative/ }).click();
    await expect(picker(member).getByText('我的默认', { exact: true })).toBeVisible();
    await member.keyboard.press('Escape');
    await member.goto(`/?new&workspace=${env.sessions.member[0].workspaceId}`);
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);

    let unavailableModel = modelId;
    await member.route('**/api/models', async route => {
      const choices = env.lab.modelChoices();
      return route.fulfill({ json: { ...choices, models: choices.models.map(model => model.id === unavailableModel ? { ...model, available: false } : model) } });
    });
    await member.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(member.getByRole('status').filter({ hasText: '你的默认模型暂不可用' })).toBeVisible();
    await expect(selector(member)).toHaveAttribute('data-model-id', 'default');

    await selector(member).click();
    await picker(member).getByRole('button', { name: '恢复跟随系统默认', exact: true }).click();
    await expect(picker(member).getByRole('button', { name: '恢复跟随系统默认', exact: true })).toHaveCount(0);
    await expect(picker(member).getByText('我的默认', { exact: true })).toHaveCount(0);
    await member.mouse.click(20, 20);
    await expect(picker(member)).toBeHidden();
    unavailableModel = 'default';
    await member.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(member.getByRole('status').filter({ hasText: '已预选' })).toContainText('deterministic-alternative');
    await expect(selector(member)).toHaveAttribute('data-model-id', modelId);
  } finally { await env.close(); await context.close(); }
});

test('system default switcher, legacy default edit isolation, inline switches, single-model delete, and connection testing', async ({ page }) => {
  const env = await setup();
  await env.attach(page);
  try {
    await loginAdministrator(page, env.administratorId);
    const modelId = await addModel(page, env.lab);
    const secondPlatform = env.lab.modelCatalog().platforms!.find(item => item.name === '测试平台')!;

    // Switch system default from the inline model-row button; top overview bar displays the active default without a duplicate dropdown.
    await expect(page.getByRole('combobox', { name: '切换系统默认模型', exact: true })).toHaveCount(0);
    await page.getByRole('listitem').filter({ hasText: 'deterministic-alternative' }).getByRole('button', { name: '设为默认', exact: true }).click();
    await expect(page.getByText('系统默认模型已更新。', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: '系统默认模型', exact: true })).toContainText('deterministic-alternative');
    expect(env.lab.modelChoices().defaultModelId).toBe(modelId);
    await expect(page.getByRole('button', { name: '删除模型 deterministic-alternative', exact: true })).toBeDisabled();

    // Regression: editing the legacy 'default' record after changing defaultModelId must update 'default', NOT the new default model.
    const legacyPlatform = env.lab.modelCatalog().platforms!.find(item => item.id !== secondPlatform.id)!;
    await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button').filter({ hasText: legacyPlatform.name }).click();
    await page.getByRole('button', { name: /^编辑模型 / }).first().click();
    const editSubview = page.getByRole('region', { name: '编辑模型', exact: true });
    await editSubview.getByLabel('显示名称', { exact: true }).fill('历史默认模型');
    // Structured thinking UI: OpenAI platform switches to always-on thinking + DeepSeek format without hand-writing JSON.
    await editSubview.getByText('模型能力与兼容参数', { exact: true }).click();
    await expect(editSubview.getByRole('radio', { name: '跟随服务端默认', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(editSubview.getByLabel('思考参数格式', { exact: true })).toHaveCount(0);
    await editSubview.getByRole('radio', { name: '始终思考', exact: true }).click();
    await editSubview.getByRole('checkbox', { name: 'medium', exact: true }).check();
    await editSubview.getByLabel('默认思考档位', { exact: true }).selectOption('medium');
    await editSubview.getByLabel('思考参数格式', { exact: true }).selectOption('deepseek');
    // Nested JSON escape hatch stays synced with structured controls when expanded.
    await editSubview.getByText('自定义协议参数（JSON）', { exact: true }).click();
    await expect(editSubview.getByLabel('思考档位映射（JSON）', { exact: true })).toHaveValue(/"off": null/);
    await expect(editSubview.getByLabel('模型兼容参数覆盖（JSON）', { exact: true })).toHaveValue(/"thinkingFormat": "deepseek"/);
    await editSubview.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(editSubview).toBeHidden();
    expect(env.lab.modelCatalog().models.find(item => item.id === 'default')).toMatchObject({
      displayName: '历史默认模型',
      thinkingLevels: ['medium', 'high'],
      defaultThinkingLevel: 'medium',
      thinkingLevelMap: { off: null },
      compat: { thinkingFormat: 'deepseek' },
    });
    expect(env.lab.modelCatalog().models.find(item => item.id === modelId)?.displayName).toBe('deterministic-alternative');

    // Single-model deletion removes the non-default model while keeping its platform.
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '删除模型 历史默认模型', exact: true }).click();
    await expect(page.getByText('模型「历史默认模型」已删除。', { exact: true })).toBeVisible();
    expect(env.lab.modelCatalog().models.map(item => item.id)).toEqual([modelId]);
    expect(env.lab.modelCatalog().platforms?.some(item => item.id === legacyPlatform.id)).toBe(true);

    // Inline platform toggle & explicit connection test result banner.
    await page.getByRole('list', { name: '平台列表', exact: true }).getByRole('button').filter({ hasText: '测试平台' }).click();
    const platformSwitch = page.getByRole('switch', { name: '启用或停用平台 测试平台', exact: true });
    await expect(platformSwitch).toHaveAttribute('aria-checked', 'true');
    await platformSwitch.click();
    await expect(platformSwitch).toHaveAttribute('aria-checked', 'false');
    await platformSwitch.click();
    await expect(platformSwitch).toHaveAttribute('aria-checked', 'true');

    let testMode: 'ok' | 'auth' = 'ok';
    await page.route(`**/api/settings/platforms/${secondPlatform.id}/test`, route => route.fulfill({
      json: testMode === 'ok'
        ? { ok: true, latencyMs: 142, httpStatus: 200, discoveredCount: 4, message: '连接正常，发现 4 个模型。' }
        : { ok: false, latencyMs: 88, httpStatus: 401, category: 'auth', message: 'API Key 无效或无权访问（HTTP 401）。' },
    }));
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.getByText('连接正常，发现 4 个模型。（142ms）', { exact: true })).toBeVisible();
    testMode = 'auth';
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.getByText('API Key 无效或无权访问（HTTP 401）。（88ms）', { exact: true })).toBeVisible();
  } finally { await env.close(); }
});
