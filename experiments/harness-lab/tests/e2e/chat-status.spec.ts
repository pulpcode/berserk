import { expect, test, type Page, type Route } from '@playwright/test';
import { mockApi } from './chat-fixture';
import type { QuestionInteraction } from '../../src/contracts/index';

const detailPath = '/api/sessions/A';
const readNotice = '暂时无法确认本轮状态，正在重试。';
const disconnectNotice = '连接已断开，正在查询会话状态；消息不会重复发送。';
const input = (page: Page) => page.getByRole('textbox', { name: '发送消息' });

// The clock drives browser timers; the activity response confirms a real polling cycle ran.
async function tick(page: Page, ms = 1800) {
  const activity = page.waitForResponse(response => new URL(response.url()).pathname === '/api/activity');
  await page.clock.fastForward(ms);
  await (await activity).finished();
}

async function tickDetail(page: Page, ms = 1800) {
  const detail = page.waitForResponse(response => new URL(response.url()).pathname === detailPath);
  await tick(page, ms);
  await (await detail).finished();
}

async function startStream(page: Page) {
  await page.clock.install();
  await page.goto('/');
  await input(page).fill('慢速回复');
  await input(page).press('Enter');
  await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
}

test('首个推送事件迟迟未到时，只在服务端状态前进后接管会话', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    session.lastResult = { requestId: 'previous', status: 'succeeded' };
    const oldSnapshot = structuredClone(session);
    await page.clock.install();
    await page.goto('/');
    await input(page).fill('等待第一个推送事件');
    await input(page).press('Enter');
    await expect.poll(() => mock.counts.sends).toBe(1);
    await page.route('**/api/sessions/A', route => route.fulfill({ json: oldSnapshot }), { times: 1 });
    await tickDetail(page, 46_000);
    await expect(page.getByText('等待第一个推送事件', { exact: true })).toBeVisible();
    await expect(page.getByText('A 的回复', { exact: true })).toHaveCount(0);
    await tickDetail(page);
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    mock.finish('A');
    await tick(page);
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
    expect(mock.counts.cancels).toEqual([]);
  } finally { await mock.close(); }
});

test('健康推送与每 15 秒的保活期间只有活动摘要自动读取', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await startStream(page);
    const reads = mock.counts.sessionReads.length;
    const activity = mock.counts.activityReads;
    for (let cycle = 0; cycle < 4; cycle++) {
      await tick(page, 15_000);
      mock.keepalive('A');
    }
    await tick(page);
    expect(mock.counts.sessionReads.length).toBe(reads);
    expect(mock.counts.activityReads).toBeGreaterThanOrEqual(activity + 5);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('静默 45 秒后核对，恢复推送退出轮询，快照确认终态后忽略迟到帧', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await startStream(page);
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    const reads = mock.counts.sessionReads.length;
    await tick(page, 43_000);
    expect(mock.counts.sessionReads.length).toBe(reads);
    // Resume a throttled tab after wall time has moved, without firing its timers.
    await page.clock.setSystemTime(new Date(await page.evaluate(() => Date.now() + 4000)));
    const visibleRead = page.waitForResponse(response => new URL(response.url()).pathname === detailPath);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await (await visibleRead).finished();
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '恢复更新' });
    await expect(page.getByLabel('Axon 的回复', { exact: true })).toContainText('恢复更新');
    const recovered = mock.counts.sessionReads.length;
    for (let cycle = 0; cycle < 3; cycle++) await tick(page);
    expect(mock.counts.sessionReads.length).toBe(recovered);

    await tickDetail(page, 46_000);
    session.active = null;
    session.lastResult = { requestId, status: 'succeeded' };
    session.messages[1].text = '读到本轮最终结果';
    await tickDetail(page);
    await expect(page.getByText('读到本轮最终结果', { exact: true })).toBeVisible();
    mock.event('A', { type: 'text.delta', sessionId: 'A', requestId, delta: '终态后的推送' });
    const settled = mock.counts.sessionReads.length;
    for (let cycle = 0; cycle < 3; cycle++) await tick(page);
    expect(mock.counts.sessionReads.length).toBe(settled);
    await expect(page.getByText('终态后的推送', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('首事件前 EOF 时保留提交核对入口，不自动发送第二次', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    await input(page).fill('等待第一个推送事件');
    await input(page).press('Enter');
    await expect.poll(() => mock.counts.sends).toBe(1);
    let recovery: Route | undefined;
    await page.route('**/api/sessions/A', route => { recovery = route; }, { times: 1 });
    mock.disconnect('A');
    await expect.poll(() => Boolean(recovery)).toBe(true);
    await expect(page.getByText(disconnectNotice)).toBeVisible();
    await expect(page.getByRole('button', { name: '查询状态', exact: true })).toBeVisible();
    mock.finish('A');
    await recovery!.fulfill({ json: mock.sessions.get('A') });
    await expect(page.getByText(disconnectNotice)).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('已受理的断流静默核对原请求，持续读失败才提示，恢复后可停止同一请求', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await startStream(page);
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    mock.faults.sessionReads = true;
    const first = page.waitForResponse(response => new URL(response.url()).pathname === detailPath);
    mock.disconnect('A');
    await (await first).finished();
    await expect(page.getByText(disconnectNotice)).toHaveCount(0);
    await expect(page.getByText(readNotice)).toHaveCount(0);
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    await tickDetail(page);
    await expect(page.getByText(readNotice)).toBeVisible();
    mock.faults.sessionReads = false;
    session.messages.at(-1)!.text += '，由详情追上';
    await page.getByRole('button', { name: '查询状态', exact: true }).click();
    await expect(page.getByText('A 的回复，由详情追上', { exact: true })).toBeVisible();
    await expect(page.getByText(readNotice)).toHaveCount(0);
    await expect(page.getByText(disconnectNotice)).toHaveCount(0);
    await page.getByRole('button', { name: '停止回复', exact: true }).click();
    await expect.poll(() => mock.counts.cancels).toEqual([requestId]);
    mock.finish('A', 'cancelled');
    await tickDetail(page);
    await expect(page.locator('.composer-stop')).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('已有内容时连续两次读取失败才提示，成功即清除，切换会话重新计数', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const session = mock.sessions.get('A')!;
    session.active = { requestId: 'external', status: 'responding', phase: 'generating' };
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    await input(page).fill('本轮运行中编写的下一条');
    const notice = page.getByText(readNotice, { exact: true });
    mock.faults.sessionReads = true;
    await tickDetail(page);
    await expect(notice).toHaveCount(0);
    await expect(page.getByText('会话查询暂时失败', { exact: true })).toHaveCount(0);
    mock.faults.sessionReads = false;
    await tickDetail(page);
    mock.faults.sessionReads = true;
    await tickDetail(page);
    await expect(notice).toHaveCount(0);
    await tickDetail(page);
    await expect(notice).toBeVisible();
    const retry = page.getByRole('button', { name: '查询状态', exact: true });
    let inFlight: Route | undefined;
    let requests = 0;
    await page.route('**/api/sessions/A', route => { requests++; inFlight = route; });
    await tick(page);
    await expect.poll(() => Boolean(inFlight)).toBe(true);
    await retry.click();
    await tick(page);
    expect(requests).toBe(1);
    await inFlight!.fulfill({ status: 503, json: { error: { code: 'SERVER_ERROR', message: '会话查询暂时失败' } } });
    await page.unroute('**/api/sessions/A');
    await expect(page.getByText('会话查询暂时失败', { exact: true })).toBeVisible();

    mock.faults.sessionReads = false;
    await tickDetail(page);
    await expect(retry).toHaveCount(0);
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    mock.faults.sessionReads = true;
    await tickDetail(page);
    await expect(notice).toHaveCount(0);
    mock.faults.sessionReads = false;
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(input(page)).toHaveValue('');
    mock.faults.sessionReads = true;
    const read = page.waitForResponse(response => new URL(response.url()).pathname === detailPath);
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await (await read).finished();
    await expect(notice).toHaveCount(0);
    await expect(input(page)).toHaveValue('本轮运行中编写的下一条');
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('首屏失败立即反馈，已有快照后权限错误也立即反馈', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    mock.faults.sessionReads = true;
    mock.sessions.get('A')!.active = { requestId: 'external', status: 'responding' };
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByText('会话查询暂时失败', { exact: true })).toBeVisible();
    mock.faults.sessionReads = false;
    await page.getByRole('button', { name: '查询状态', exact: true }).click();
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    await page.route('**/api/sessions/A', route => route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: '当前席位无权读取会话' } } }), { times: 1 });
    await tickDetail(page);
    await expect(page.getByText('当前席位无权读取会话', { exact: true })).toBeVisible();
  } finally { await mock.close(); }
});

test('摘要发现外部开始、停止、跨轮终态和后台作业，空闲摘要去重', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const a = mock.sessions.get('A')!;
    a.messages = [{ id: 'initial', role: 'assistant', text: '已加载空闲会话' }];
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByText('已加载空闲会话', { exact: true })).toBeVisible();
    const idle = mock.counts.sessionReads.length;
    for (let cycle = 0; cycle < 3; cycle++) await tick(page);
    expect(mock.counts.sessionReads.length).toBe(idle);
    const requestId = 'external';
    a.active = { requestId, status: 'responding', phase: 'generating' };
    a.messages.push({ id: 'external-1', requestId, role: 'assistant', text: '另一标签页发起的回复' });
    await tickDetail(page);
    await expect(page.getByText('另一标签页发起的回复', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止回复', exact: true })).toBeEnabled();
    a.inputQueue = { requestId, revision: 1, available: true, items: [{ requestId, submissionId: 'queued-elsewhere', text: '从另一页追加', mode: 'followUp', status: 'pending' }] };
    await tickDetail(page);
    await expect(page.locator('.input-queue-row')).toContainText('从另一页追加');
    a.inputQueue = { ...a.inputQueue, revision: 2, items: [] };
    a.active.status = 'stopping';
    await tick(page);
    await expect(page.getByRole('button', { name: '正在停止', exact: true })).toBeDisabled();
    await expect(page.locator('.input-queue-row')).toHaveCount(0);
    mock.finish('A', 'cancelled');
    await tick(page);
    await expect(page.getByRole('button', { name: '正在停止', exact: true })).toHaveCount(0);
    a.lastResult = { requestId: 'between-polls', status: 'succeeded' };
    a.messages.push({ id: 'between', requestId: 'between-polls', role: 'assistant', text: '两次摘要之间完成的回复' });
    await tickDetail(page);
    await expect(page.getByText('两次摘要之间完成的回复', { exact: true })).toBeVisible();
    a.backgroundJob = { id: 'job-1', status: 'queued', revision: 1 };
    await tickDetail(page);
    await expect(page.getByRole('button', { name: '取消排队', exact: true })).toBeEnabled();
    a.backgroundJob = { id: 'job-1', status: 'running', revision: 2 };
    await tickDetail(page);
    await expect(page.getByRole('button', { name: '停止后台分析', exact: true })).toBeEnabled();
    delete a.backgroundJob;
    await tickDetail(page);
    await expect(page.getByRole('button', { name: '停止后台分析', exact: true })).toHaveCount(0);
    const finished = mock.counts.sessionReads.length;
    for (let cycle = 0; cycle < 3; cycle++) await tick(page);
    expect(mock.counts.sessionReads.length).toBe(finished);
    expect(mock.counts.sends).toBe(0);
  } finally { await mock.close(); }
});

test('慢详情只留一个在途，离开再返回时旧响应不覆盖新视图', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const a = mock.sessions.get('A')!;
    a.active = { requestId: 'external', status: 'responding', phase: 'generating' };
    a.messages = [{ id: 'current', role: 'assistant', text: '先前的进度' }];
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByText('先前的进度', { exact: true })).toBeVisible();
    let oldRead: Route | undefined;
    let reads = 0;
    await page.route('**/api/sessions/A', route => { reads++; if (!oldRead) { oldRead = route; return; } return route.fallback(); });
    for (let cycle = 0; cycle < 3; cycle++) await tick(page);
    expect(reads).toBe(1);
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(page.getByText('先前的进度', { exact: true })).toHaveCount(0);
    a.messages[0].text = '切回后读取的新进度';
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(page.getByText('切回后读取的新进度', { exact: true })).toBeVisible();
    await oldRead!.fulfill({ json: { ...a, messages: [{ id: 'expired', role: 'assistant', text: '过期视图' }] } });
    await tick(page);
    await expect(page.getByText('切回后读取的新进度', { exact: true })).toBeVisible();
    await expect(page.getByText('过期视图', { exact: true })).toHaveCount(0);
  } finally { await mock.close(); }
});

test('本轮仍有推送时辅助快照读取失败不抢占输入框，交互事件仍能到达', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await startStream(page);
    const a = mock.sessions.get('A')!;
    const requestId = a.active!.requestId;
    mock.faults.sessionReads = true;
    // The summary discovers an interaction before this browser sees its live card.
    a.active!.phase = 'waiting_confirmation';
    await tickDetail(page);
    mock.event('A', { sessionId: 'A', requestId, type: 'text.delta', delta: '有新进度' });
    await expect(page.getByLabel('Axon 的回复', { exact: true })).toContainText('有新进度');
    a.active!.phase = 'waiting_answer';
    await tickDetail(page);
    await expect(page.getByRole('button', { name: '查询状态', exact: true })).toHaveCount(0);
    const question: QuestionInteraction = {
      schemaVersion: 1, sessionId: 'A', workspaceId: 'w1', requestId, interactionId: 'question',
      toolCallId: 'ask', toolName: 'ask_user', createdAt: new Date().toISOString(), kind: 'question', status: 'pending',
      questions: [{ id: 'delivery', prompt: '选择交付方式', options: [{ id: 'report', label: '报告' }] }],
    };
    a.interactions = [question];
    mock.faults.sessionReads = false;
    await tickDetail(page);
    const card = page.getByRole('region', { name: 'Agent 提问', exact: true });
    await expect(card).toContainText('选择交付方式');
    const reads = mock.counts.sessionReads.length;
    await tick(page);
    expect(mock.counts.sessionReads.length).toBe(reads);
    mock.event('A', { sessionId: 'A', requestId, type: 'interaction.updated', interaction: { ...question, status: 'answered' } });
    await expect(card).toHaveCount(0);
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});
