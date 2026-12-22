import { expect, test } from '@playwright/test';
import { filesApi } from './files-fixture';

const sampleMarkdown = [
  '已提交并推送至 `main`，发布 **Axon 0.4.0-alpha.3**。',
  '',
  '| 项目 | 结果 |',
  '| --- | --- |',
  '| Commit | `35507033` |',
  '| Git Tag | `axon-v0.4.0-alpha.3` |',
  '',
  '- 构建与类型检查全部通过',
  '- 已确认远程 Tag 指向同一提交',
].join('\n');

test('copies assistant raw Markdown from an always-visible bottom-left button and omits copy on user messages', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const app = await filesApi(page);
  app.sessions[0]!.messages = [
    { id: 'u1', role: 'user', text: '请帮我汇总发布结果' },
    { id: 'a1', role: 'assistant', text: sampleMarkdown },
  ];
  await page.reload();

  const assistant = page.locator('.message.assistant');
  const copyButton = assistant.locator('.copy-message-button');
  await expect(copyButton).toBeVisible();
  await expect(copyButton).toHaveAccessibleName('复制回复');
  await expect(copyButton).toHaveAttribute('data-copy-state', 'idle');

  // Always visible without hovering the message, aligned with the assistant reply left edge.
  const restingOpacity = await copyButton.evaluate(node => Number(getComputedStyle(node).opacity));
  expect(restingOpacity).toBeGreaterThanOrEqual(0.7);
  await expect(page.locator('.message.user .copy-message-button')).toHaveCount(0);

  // Aligns optically at the bottom-left under the reply text.
  const [contentBox, buttonBox] = await Promise.all([
    assistant.locator('.message-content').boundingBox(),
    copyButton.boundingBox(),
  ]);
  expect(buttonBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height - 1);
  expect(Math.abs(buttonBox!.x - (contentBox!.x - 7))).toBeLessThanOrEqual(3);

  await page.screenshot({ path: info.outputPath('copy-reply-light.png'), animations: 'disabled' });

  await copyButton.click();
  await expect(copyButton).toHaveAttribute('data-copy-state', 'copied');
  await expect(copyButton).toHaveAccessibleName('已复制回复');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sampleMarkdown);

  await page.screenshot({ path: info.outputPath('copy-reply-copied.png'), animations: 'disabled' });

  // Resets back to idle automatically.
  await expect(copyButton).toHaveAttribute('data-copy-state', 'idle', { timeout: 4000 });
  await expect(copyButton).toHaveAccessibleName('复制回复');

  // Dark theme visual check.
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.screenshot({ path: info.outputPath('copy-reply-dark.png'), animations: 'disabled' });
});

test('multi-block assistant reply renders one copy button that excludes thinking and hides while active', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const app = await filesApi(page);
  app.sessions[0]!.messages = [
    { id: 'u1', role: 'user', text: '分析两条线路' },
    {
      id: 'a1',
      role: 'assistant',
      requestId: 'req-1',
      text: '第一段：**北部线路**\n第二段：`南部线路`',
      content: [
        { id: 't1', type: 'text', text: '第一段：**北部线路**' },
        { id: 'th1', type: 'thinking', text: '内部思考，不应被复制' },
        { id: 't2', type: 'text', text: '第二段：`南部线路`' },
      ],
    },
  ];
  app.sessions[0]!.active = { requestId: 'req-1', status: 'responding', phase: 'generating' };
  await page.reload();

  // Hidden while the turn is still streaming.
  await expect(page.locator('.message.assistant .copy-message-button')).toHaveCount(0);

  // Visible once completed, only once on the final text block, excluding thinking.
  app.sessions[0]!.active = null;
  await page.reload();
  const copyButtons = page.locator('.message.assistant .copy-message-button');
  await expect(copyButtons).toHaveCount(1);
  await copyButtons.click();
  await expect(copyButtons).toHaveAttribute('data-copy-state', 'copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('第一段：**北部线路**\n第二段：`南部线路`');
});

test('falls back to execCommand when Clipboard API is unavailable and shows failure when copying fails', async ({ page }) => {
  const app = await filesApi(page);
  app.sessions[0]!.messages = [
    { id: 'a1', role: 'assistant', text: '局域网 HTTP 环境下的 **Markdown** 回复' },
  ];
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    const w = window as unknown as { __copiedText?: string; __execResult: boolean };
    w.__execResult = true;
    document.execCommand = (command: string) => {
      if (command !== 'copy') return false;
      const active = document.activeElement as HTMLTextAreaElement | null;
      if (w.__execResult && active?.value) w.__copiedText = active.value;
      return w.__execResult;
    };
  });
  await page.reload();

  const copyButton = page.locator('.message.assistant .copy-message-button');
  await copyButton.click();
  await expect(copyButton).toHaveAttribute('data-copy-state', 'copied');
  expect(await page.evaluate(() => (window as unknown as { __copiedText?: string }).__copiedText)).toBe('局域网 HTTP 环境下的 **Markdown** 回复');

  // Simulate copy failure.
  await page.evaluate(() => { (window as unknown as { __execResult: boolean }).__execResult = false; });
  await copyButton.click();
  await expect(copyButton).toHaveAttribute('data-copy-state', 'failed');
  await expect(copyButton).toContainText('复制失败');
});
