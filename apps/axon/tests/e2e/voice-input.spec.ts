import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { migrateAdministratorAccounts } from '../../src/access/administrator-schema';
import { AccessStore } from '../../src/access/store';
import { createApp } from '../../src/server/app';
import { SessionService } from '../../src/session/session-service';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';

const password = 'test-password-123';

async function startMockAsr() {
  const requests: Array<{ url: string; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      requests.push({ url: req.url || '', body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: '现场风向东南风三级' }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No address');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-voice-e2e-'));
  const db = await openDatabase(dir);
  const access = new AccessStore(db);
  const operatorId = await access.saveAccount({
    username: 'operator',
    displayName: '指挥席用户',
    seatId: 'operator',
    seatName: '指挥席',
    password,
    createPublicTask: true,
    manageModelSettings: false,
  });
  migrateAdministratorAccounts(db);
  const adminId = await access.saveAdministratorAccount({
    username: 'system-admin',
    displayName: '系统管理员',
    password,
  });
  const task = access.create(access.identity(operatorId)!, {
    title: '语音研判任务',
    goal: '验证主对话语音输入',
    visibility: 'public',
    clientActionId: randomUUID(),
  });
  db.close();

  const config = testConfig(dir, {
    seatId: 'operator',
    auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28_800_000 },
  });
  const fake = await fakeRuntime(config, () => ({ text: '已收到语音转写消息' }));
  const lab = await SessionService.create(config, fake.runtime);
  const workspace = await lab.workspaces.ensureWorkspace(task.id, 'operator', task.title);
  await lab.createSession(workspace.id, 'operator');
  const app = await createApp(lab);
  const pages: Page[] = [];

  const attach = async (page: Page) => {
    pages.push(page);
    await page.route('**/api/**', async (route: Route) => {
      const req = route.request();
      const url = new URL(req.url());
      const res = await app.inject({
        method: req.method() as 'GET' | 'POST' | 'PUT' | 'DELETE',
        url: url.pathname + url.search,
        headers: { ...await req.allHeaders(), host: '127.0.0.1', origin: 'http://localhost:4310' },
        ...(req.postDataBuffer() ? { payload: req.postDataBuffer()! } : {}),
      });
      await route.fulfill({
        status: res.statusCode,
        headers: Object.fromEntries(Object.entries(res.headers).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
        body: res.rawPayload,
      });
    });
  };

  return {
    adminId,
    app,
    attach,
    close: async () => {
      for (const page of pages) {
        if (!page.isClosed()) {
          await page.goto('about:blank');
          await page.unrouteAll({ behavior: 'wait' });
        }
      }
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function enterChat(page: Page) {
  await page.getByRole('button', { name: '进入项目：语音研判任务', exact: true }).click();
  await page.getByRole('region', { name: '语音研判任务', exact: true }).locator('button.session-item').first().click();
  await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeEnabled();
}

async function signIn(page: Page, choice: string) {
  await page.goto('/');
  await page.getByLabel('席位', { exact: true }).selectOption(choice);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toHaveCount(0);
}

async function installSyntheticMic(page: Page) {
  await page.addInitScript(() => {
    class MockAudioContext {
      sampleRate = 16000;
      state = 'running';
      destination = {};
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createGain() {
        return { gain: { value: 0 }, connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        const node: {
          onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
          connect: () => void;
          disconnect: () => void;
          _timer?: number;
        } = {
          onaudioprocess: null,
          connect() {
            const samples = new Float32Array(1600);
            for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 10) * 0.25;
            this._timer = window.setInterval(() => {
              this.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
            }, 80);
          },
          disconnect() {
            if (this._timer !== undefined) window.clearInterval(this._timer);
          },
        };
        return node;
      }
    }

    const fakeTrack = { stop() {} };
    const fakeStream = { getTracks: () => [fakeTrack] };
    Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: MockAudioContext });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => fakeStream },
    });
  });
}

test('hides mic when unconfigured, enables after admin config/test, inserts at cursor without auto-send, and warns on insecure HTTP', async ({ browser }) => {
  const asr = await startMockAsr();
  const env = await setup();
  const adminCtx = await browser.newContext();
  const userCtx = await browser.newContext();
  const insecureCtx = await browser.newContext();

  try {
    const adminPage = await adminCtx.newPage();
    const userPage = await userCtx.newPage();
    await installSyntheticMic(userPage);
    await env.attach(adminPage);
    await env.attach(userPage);

    // 1. Business seat sees no microphone button while speech is unconfigured.
    await signIn(userPage, 'operator');
    await enterChat(userPage);
    const textbox = userPage.getByRole('textbox', { name: '发送消息', exact: true });
    await expect(userPage.getByRole('button', { name: '语音输入', exact: true })).toHaveCount(0);

    // 2. Administrator configures speech recognition via left rail (辅助能力 › 语音识别) and tests connection.
    await signIn(adminPage, `account:${env.adminId}`);
    await adminPage.getByRole('button', { name: '模型管理', exact: true }).click();
    const speechNavItem = adminPage.getByRole('list', { name: '辅助能力列表', exact: true }).getByRole('button', { name: /语音识别/ });
    await expect(speechNavItem).toContainText('未配置');
    await speechNavItem.click();
    const speechPane = adminPage.getByRole('region', { name: '语音识别模型' });
    await expect(speechPane).toContainText('尚未配置语音识别');
    await speechPane.getByRole('button', { name: '配置语音识别' }).click();

    await adminPage.getByLabel('服务地址').fill(asr.baseUrl);
    await adminPage.getByLabel('模型 ID').fill('Qwen3-ASR-1.7B-8bit');
    await adminPage.getByLabel('认证方式').selectOption('none');
    await adminPage.getByLabel(/我已了解并接受此 HTTP 连接风险/).check();
    await adminPage.getByRole('button', { name: '保存配置' }).click();

    await expect(speechPane).toContainText('Qwen3-ASR-1.7B-8bit');
    await expect(speechPane).toContainText('已启用');
    await speechPane.getByRole('button', { name: '测试连接' }).click();
    await expect(speechPane).toContainText('连接成功');
    expect(asr.requests).toHaveLength(1);

    // 3. Business seat reloads, sees mic button, records and inserts at cursor without auto-sending.
    await userPage.reload();
    await expect(textbox).toBeVisible();
    await textbox.fill('请汇报：，注意安全');
    await textbox.evaluate(el => {
      const area = el as HTMLTextAreaElement;
      area.focus();
      area.setSelectionRange(4, 4);
    });

    const composerForm = userPage.locator('form.composer');
    const micButton = userPage.getByRole('button', { name: '语音输入', exact: true });
    const heightBefore = (await composerForm.boundingBox())?.height ?? 0;
    const micBox = await micButton.boundingBox();
    expect(micBox).not.toBeNull();

    await micButton.click();
    const stopButton = userPage.getByRole('button', { name: '停止录音并填入', exact: true });
    const voiceSendButton = userPage.getByRole('button', { name: '停止录音并发送', exact: true });
    await expect(stopButton).toBeVisible();
    await expect(voiceSendButton).toBeEnabled();
    await expect(userPage.getByRole('button', { name: '取消录音', exact: true })).toBeVisible();
    await expect(userPage.locator('canvas.voice-wave-canvas')).toBeVisible();
    await expect(userPage.getByRole('button', { name: '添加文件或能力', exact: true })).toHaveCount(0);

    const heightRecording = (await composerForm.boundingBox())?.height ?? 0;
    expect(Math.abs(heightRecording - heightBefore)).toBeLessThanOrEqual(1);
    const stopBox = await stopButton.boundingBox();
    expect(stopBox).not.toBeNull();
    // In-place stop button aligns to the exact slot previously occupied by the microphone button.
    expect(Math.abs(stopBox!.x - micBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox!.y - micBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox!.width - micBox!.width)).toBeLessThanOrEqual(1);

    await userPage.waitForTimeout(450);
    await stopButton.click();

    await expect(textbox).toHaveValue('请汇报：现场风向东南风三级，注意安全');
    await expect(micButton).toBeVisible();
    // Message was NOT auto-sent.
    await expect(userPage.getByText('已收到语音转写消息')).toHaveCount(0);

    // 3b. Esc stops dictation and inserts text into draft without auto-sending (even without focusing textarea).
    await textbox.fill('');
    await micButton.click();
    await expect(stopButton).toBeVisible();
    await userPage.waitForTimeout(450);
    await userPage.keyboard.press('Escape');
    await expect(textbox).toHaveValue('现场风向东南风三级');
    await expect(userPage.getByText('已收到语音转写消息')).toHaveCount(0);

    // 3c. Clicking the preserved send button on an empty draft transcribes and auto-sends.
    await textbox.fill('');
    await micButton.click();
    await expect(voiceSendButton).toBeEnabled();
    await userPage.waitForTimeout(450);
    await voiceSendButton.click();
    await expect(userPage.getByText('已收到语音转写消息')).toBeVisible();
    await expect(textbox).toHaveValue('');

    // 4. Insecure HTTP context keeps button visible and shows actionable HTTPS/whitelist guidance on click.
    const insecurePage = await insecureCtx.newPage();
    await insecurePage.addInitScript(() => {
      Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => false });
    });
    await env.attach(insecurePage);
    await signIn(insecurePage, 'operator');
    await enterChat(insecurePage);
    await insecurePage.getByRole('button', { name: '语音输入', exact: true }).click();
    await expect(insecurePage.getByRole('alert')).toContainText('HTTPS');

    // 5. Administrator disables speech recognition -> business seat mic button hides after refresh.
    await speechPane.getByRole('switch', { name: '启用或停用语音识别' }).click();
    await expect(speechPane).toContainText('已停用');
    await userPage.reload();
    await expect(textbox).toBeVisible();
    await expect(userPage.getByRole('button', { name: '语音输入', exact: true })).toHaveCount(0);
  } finally {
    await env.close();
    await adminCtx.close();
    await userCtx.close();
    await insecureCtx.close();
    await asr.close();
  }
});

test('auto-queues transcribed voice on Enter while agent is busy and keeps in-place stop button aligned', async ({ browser }) => {
  const asr = await startMockAsr();
  const env = await setup();
  const adminCtx = await browser.newContext();
  const userCtx = await browser.newContext();

  try {
    const adminPage = await adminCtx.newPage();
    const userPage = await userCtx.newPage();
    await installSyntheticMic(userPage);
    await env.attach(adminPage);

    // Enable speech via admin UI first.
    await signIn(adminPage, `account:${env.adminId}`);
    await adminPage.getByRole('button', { name: '模型管理', exact: true }).click();
    await adminPage.getByRole('list', { name: '辅助能力列表', exact: true }).getByRole('button', { name: /语音识别/ }).click();
    const speechPane = adminPage.getByRole('region', { name: '语音识别模型' });
    await speechPane.getByRole('button', { name: '配置语音识别' }).click();
    await adminPage.getByLabel('服务地址').fill(asr.baseUrl);
    await adminPage.getByLabel('模型 ID').fill('Qwen3-ASR-1.7B-8bit');
    await adminPage.getByLabel('认证方式').selectOption('none');
    await adminPage.getByLabel(/我已了解并接受此 HTTP 连接风险/).check();
    await adminPage.getByRole('button', { name: '保存配置' }).click();
    await expect(speechPane).toContainText('已启用');

    // Attach user page, then overlay an active turn with an open inputQueue on the session.
    await env.attach(userPage);
    const requestId = 'req-voice-busy-1';
    let queueRevision = 1;
    const queuedItems: Array<{ requestId: string; submissionId: string; text: string; mode: 'followUp'; status: 'pending' }> = [];
    const submittedPayloads: Array<{ mode?: string; text?: string; expectedRequestId?: string }> = [];

    const activeState = {
      requestId,
      status: 'running',
      phase: 'thinking',
      startedAt: new Date().toISOString(),
    };

    await userPage.route('**/api/**', async (route: Route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'POST' && /^\/api\/sessions\/[^/]+\/inputs$/.test(url.pathname)) {
        const body = JSON.parse(req.postData() || '{}') as { submissionId?: string; expectedRequestId?: string; mode?: 'followUp'; text?: string };
        submittedPayloads.push(body);
        const receipt = {
          requestId,
          submissionId: body.submissionId || 'sub-1',
          text: body.text || '',
          mode: 'followUp' as const,
          status: 'pending' as const,
        };
        queuedItems.push(receipt);
        queueRevision += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            receipt,
            queue: { requestId, revision: queueRevision, available: true, items: queuedItems },
          }),
        });
        return;
      }
      await route.fallback();
    });

    await signIn(userPage, 'operator');
    await enterChat(userPage);

    // Activate busy + inputQueue state on activity & session endpoints after entering the session.
    const injectJson = async (req: ReturnType<Route['request']>) => {
      const url = new URL(req.url());
      return env.app.inject({
        method: req.method() as 'GET' | 'POST' | 'PUT' | 'DELETE',
        url: url.pathname + url.search,
        headers: { ...await req.allHeaders(), host: '127.0.0.1', origin: 'http://localhost:4310' },
        ...(req.postDataBuffer() ? { payload: req.postDataBuffer()! } : {}),
      });
    };
    await userPage.route('**/api/activity**', async (route: Route) => {
      const req = route.request();
      if (req.method() !== 'GET') { await route.fallback(); return; }
      const res = await injectJson(req);
      const data = JSON.parse(res.body) as { sessions?: Array<Record<string, unknown>> };
      if (Array.isArray(data.sessions)) {
        data.sessions = data.sessions.map(session => ({ ...session, active: activeState }));
      }
      await route.fulfill({
        status: res.statusCode,
        contentType: 'application/json',
        body: JSON.stringify(data),
      });
    });
    await userPage.route('**/api/sessions/*', async (route: Route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() !== 'GET' || url.pathname.split('/').length !== 4) { await route.fallback(); return; }
      const res = await injectJson(req);
      const data = JSON.parse(res.body) as Record<string, unknown>;
      data.active = activeState;
      data.inputQueue = { requestId, revision: queueRevision, available: true, items: queuedItems };
      await route.fulfill({
        status: res.statusCode,
        contentType: 'application/json',
        body: JSON.stringify(data),
      });
    });

    await userPage.reload();
    await expect(userPage.getByRole('button', { name: '停止回复', exact: true })).toBeVisible();

    const micButton = userPage.getByRole('button', { name: '语音输入', exact: true });
    const micBox = await micButton.boundingBox();
    expect(micBox).not.toBeNull();

    await micButton.click();
    const stopButton = userPage.getByRole('button', { name: '停止录音并填入', exact: true });
    const queueButton = userPage.getByRole('button', { name: '停止录音并加入排队', exact: true });
    await expect(stopButton).toBeVisible();
    await expect(queueButton).toBeEnabled();

    const stopBox = await stopButton.boundingBox();
    expect(stopBox).not.toBeNull();
    expect(Math.abs(stopBox!.x - micBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox!.y - micBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox!.width - micBox!.width)).toBeLessThanOrEqual(1);

    await userPage.waitForTimeout(450);
    await userPage.keyboard.press('Enter');

    await expect(userPage.getByLabel('待发送消息', { exact: true })).toContainText('现场风向东南风三级');
    expect(submittedPayloads).toHaveLength(1);
    expect(submittedPayloads[0]).toMatchObject({ mode: 'followUp', text: '现场风向东南风三级', expectedRequestId: requestId });
  } finally {
    await env.close();
    await adminCtx.close();
    await userCtx.close();
    await asr.close();
  }
});
