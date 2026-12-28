import { expect, test, type Route } from '@playwright/test';
import { mockApi } from './chat-fixture';

test('定位增量在结构化快照之后继续更新正确的内容块，工具后续写使用新消息', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('等待第一个推送事件');
    await input.press('Enter');
    await expect.poll(() => mock.counts.sends).toBe(1);
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    const base = { sessionId: 'A', requestId };
    const first = `${requestId}:assistant:0`, second = `${requestId}:assistant:1`;
    const delta = (presentationId: string, index: number, text: string) => {
      mock.event('A', { ...base, type: 'text.delta', presentationId, blockId: `${presentationId}:content:${index}`, delta: text });
    };
    mock.event('A', { ...base, type: 'response.started' });
    delta(first, 0, '第一');
    delta(first, 0, '段');
    await expect(page.getByText('第一段', { exact: true })).toBeVisible();
    const message = { id: first, presentationId: first, requestId, role: 'assistant' as const, text: '第一段',
      content: [{ id: `${first}:content:0`, type: 'text' as const, text: '第一段' },
        { id: `${first}:content:1`, type: 'thinking' as const, text: '可见思考' }] };
    mock.event('A', { ...base, type: 'assistant.updated', message });
    delta(first, 2, '第二段');
    delta(first, 2, '完成');
    const transcript = page.getByLabel('对话内容', { exact: true });
    await expect(transcript).toContainText('第二段完成');
    await expect(transcript).not.toContainText('第一段第一段');
    const ordered = transcript.locator('[aria-label="Axon 的回复"], details.process-group');
    await expect(ordered).toHaveCount(3);
    await expect(ordered.nth(0)).toContainText('第一段');
    await expect(ordered.nth(1)).toContainText('可见思考');
    await expect(ordered.nth(2)).toContainText('第二段完成');
    const tool = { ...base, toolCallId: 'phase-one-tool', toolName: 'read' };
    mock.event('A', { ...tool, type: 'tool.started' });
    mock.event('A', { ...tool, type: 'tool.completed', text: '资料', isError: false });
    delta(second, 0, '工具后的');
    delta(second, 0, '回复');
    await expect(page.getByText('工具后的回复', { exact: true })).toBeVisible();
    const final = { ...message, id: second, presentationId: second, text: '工具后的回复（已校准）',
      content: [{ id: `${second}:content:0`, type: 'text' as const, text: '工具后的回复（已校准）' }] };
    mock.event('A', { ...base, type: 'assistant.updated', message: final });
    await expect(page.getByText(final.text, { exact: true })).toBeVisible();
    await expect(page.getByText('工具后的回复', { exact: true })).toHaveCount(0);
    session.messages = [session.messages[0], { ...message, text: '第一段\n第二段完成',
      content: [...message.content, { id: `${first}:content:2`, type: 'text', text: '第二段完成' }] }, final];
    mock.finish('A');
    await expect(page.getByText(final.text, { exact: true })).toBeVisible();
    expect(mock.counts.sends).toBe(1);
  } finally { await mock.close(); }
});

test('标签恢复可见时展示隐藏期间收到的同阶段正文', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    const start = new Date('2026-12-03T08:00:00Z');
    await page.clock.install({ time: start });
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复');
    await input.press('Enter');
    const reply = page.getByLabel('Axon 的回复', { exact: true });
    await expect(reply).toHaveText('A 的回复');
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    session.active!.phase = 'generating';
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    mock.event('A', { sessionId: 'A', requestId, type: 'text.delta', delta: '一' });
    await expect(reply).toHaveText('A 的回复一');
    const hidden = await page.evaluateHandle(() => {
      let checks = 0;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get() { checks++; return 'hidden'; } });
      document.dispatchEvent(new Event('visibilitychange'));
      const initial = checks;
      return { get checkedAgain() { return checks > initial; } };
    });
    mock.event('A', { sessionId: 'A', requestId, type: 'text.delta', delta: '，后台续写' });
    // Wait until the subscriber has seen the hidden state before bringing it back.
    await expect.poll(() => hidden.evaluate(state => state.checkedAgain)).toBe(true);
    await expect(reply).toHaveText('A 的回复一');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(reply).toHaveText('A 的回复一，后台续写');
  } finally {
    await mock.close();
  }
});

test('流式正文先于旧查询生效，切回原会话可见后台收到的正文', async ({ page }) => {
  const mock = await mockApi(page);
  try {
    await page.goto('/');
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复');
    await input.press('Enter');
    const reply = page.getByLabel('Axon 的回复', { exact: true });
    await expect(reply).toHaveText('A 的回复');
    const session = mock.sessions.get('A')!;
    const requestId = session.active!.requestId;
    session.active!.phase = 'generating';
    const stale = { ...session, title: '过期的查询标题' };
    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    let pendingRead: Route | undefined;
    await page.route('**/api/sessions/A', route => { pendingRead = route; }, { times: 1 });
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect.poll(() => Boolean(pendingRead)).toBe(true);

    mock.event('A', { sessionId: 'A', requestId, type: 'text.delta', delta: '一' });
    await expect(reply).toHaveText('A 的回复一');
    const delivered = page.waitForResponse(response => response.request() === pendingRead?.request());
    await pendingRead!.fulfill({ json: stale });
    await (await delivered).finished();
    await expect(page.getByRole('button', { name: /^会话 A/ })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('过期的查询标题', { exact: true })).toHaveCount(0);
    await input.fill('A 的独立草稿');

    await page.getByRole('button', { name: '会话 B', exact: true }).click();
    await expect(input).toHaveValue('');
    mock.event('A', { sessionId: 'A', requestId, type: 'text.delta', delta: '二' });
    await input.pressSequentially('B draft');
    await expect(reply).toHaveCount(0);
    await page.getByRole('button', { name: /^会话 A/ }).click();
    await expect(input).toHaveValue('A 的独立草稿');
    await expect(reply).toHaveText('A 的回复一二');

    session.messages[1].text = '终态正文';
    mock.finish('A');
    await expect(reply.locator('.message-content')).toHaveText('终态正文');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
  } finally {
    await mock.close();
  }
});
