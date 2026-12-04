import { expect, test, type Route } from '@playwright/test';
import { mockApi } from './chat-fixture';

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
    await expect(reply).toHaveText('终态正文');
    await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
  } finally {
    await mock.close();
  }
});
