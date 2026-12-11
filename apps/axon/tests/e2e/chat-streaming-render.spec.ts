import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';
import { mockApi } from './chat-fixture';
import type { SessionSnapshot } from '../../src/contracts/index';

declare global {
  interface Window { historyMarkdownEntries: number }
}

// Count calls at the Markdown renderer's public boundary in a test-only production build.
test.describe.configure({ mode: 'default' });
let bundle: string;
let server: PreviewServer;
let origin: string;
test.beforeAll(async () => {
  bundle = await mkdtemp(join(tmpdir(), 'axon-render-count-'));
  const markdown = createRequire(import.meta.url).resolve('react-markdown');
  await build({
    logLevel: 'error', build: { outDir: bundle, reportCompressedSize: false },
    plugins: [{
      name: 'count-historical-markdown',
      enforce: 'pre',
      resolveId(id) { if (id === 'react-markdown') return '\0counted-markdown'; },
      load(id) {
        if (id !== '\0counted-markdown') return;
        return `import {createElement} from 'react';
          import Markdown from ${JSON.stringify(markdown)};
          export default function CountedMarkdown(props) {
            if (props.children?.startsWith('历史计数-')) window.historyMarkdownEntries++;
            return createElement(Markdown, props);
          }`;
      },
    }],
  });
  server = await preview({ build: { outDir: bundle }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing preview address');
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server) await server.close();
  if (bundle) await rm(bundle, { recursive: true, force: true });
});

function addHistory(session: SessionSnapshot, count: number) {
  session.turns = [];
  for (let index = 0; index < count; index++) {
    const id = `${session.id}-${index}`;
    const text = `历史计数-${id}\n\n| 项目 | 数量 |\n| --- | --- |\n| A | 3 |`;
    const messageId = `answer-${id}`;
    session.messages.push({ id: `q-${id}`, requestId: id, role: 'user', text: `历史问题 ${id}` }, {
      id: messageId, requestId: id, role: 'assistant', text,
      ...(index % 2 ? { content: [{ type: 'text' as const, id: `block-${id}`, text }] } : {}),
    });
    session.turns.push({ requestId: id, status: 'succeeded', finalMessageId: messageId });
  }
}

async function countAfter(page: Page, operation: () => Promise<void>) {
  await page.evaluate(() => { window.historyMarkdownEntries = 0; });
  await operation();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return page.evaluate(() => window.historyMarkdownEntries);
}

for (const count of [20, 200]) {
  test(`stream and typing leave ${count} completed Markdown replies alone`, async ({ page }) => {
    const mock = await mockApi(page, origin);
    try {
      const a = mock.sessions.get('A')!;
      addHistory(a, count);
      addHistory(mock.sessions.get('B')!, count);
      await page.addInitScript(() => { window.historyMarkdownEntries = 0; });
      await page.goto(mock.origin);
      const input = page.getByRole('textbox', { name: '发送消息' });
      await expect(page.locator('.message.assistant')).toHaveCount(count);
      expect(await page.evaluate(() => window.historyMarkdownEntries)).toBeGreaterThanOrEqual(count);
      await input.fill('慢速回复');
      await input.press('Enter');
      await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
      const requestId = a.active!.requestId;
      const base = { sessionId: 'A', requestId };
      const pushText = (text: string) => mock.event('A', {
        ...base, type: 'assistant.updated',
        message: { id: 'live', requestId, role: 'assistant', text, content: [{ type: 'text', id: 'live-text', text }] },
      });
      pushText('流式正文');
      await expect(page.getByText('流式正文', { exact: true })).toBeVisible();
      const counts: Record<string, number> = {};
      counts.input = await countAfter(page, async () => {
        await input.press('a');
        await expect(input).toHaveValue('a');
      });
      counts.append = await countAfter(page, async () => {
        pushText('流式正文续');
        await expect(page.getByText('流式正文续', { exact: true })).toBeVisible();
      });
      const tool = { ...base, toolCallId: 'probe-bash', toolName: 'bash' };
      const detail = page.locator('details[data-work-message-id="probe-bash"]');
      counts.start = await countAfter(page, async () => {
        mock.event('A', { ...tool, type: 'tool.started' });
        await expect(detail.locator('summary')).toBeVisible();
      });
      counts.foldedPre = await detail.locator('.tool-body pre').count();
      await detail.locator('summary').click();
      counts.progress = await countAfter(page, async () => {
        mock.event('A', { ...tool, type: 'tool.updated', text: '进度 1/2' });
        await expect(detail.getByText('进度 1/2', { exact: true })).toBeVisible();
      });
      counts.silent = await countAfter(page, async () => {
        await input.press('b');
        await expect(input).toHaveValue('ab');
      });
      counts.end = await countAfter(page, async () => {
        mock.event('A', { ...tool, type: 'tool.completed', text: '已整理', isError: false });
        await expect(detail.getByText('已整理', { exact: true })).toBeVisible();
      });
      await page.getByRole('button', { name: '会话 B', exact: true }).click();
      await expect(page.getByText(`历史计数-B-${count - 1}`, { exact: true })).toBeAttached();
      counts.background = await countAfter(page, async () => {
        pushText('后台追加');
        await input.press('c');
        await expect(input).toHaveValue('c');
      });
      expect(counts).toEqual({ input: 0, append: 0, start: 0, foldedPre: 0, progress: 0, silent: 0, end: 0, background: 0 });
      await page.getByRole('button', { name: '会话 A', exact: true }).click();
      await expect(page.getByText('后台追加', { exact: true })).toBeAttached();
      await expect(input).toHaveValue('ab');
    } finally {
      await mock.close();
    }
  });
}

test('Bash previews stay with their calls and settlement works while animation frames are paused', async ({ page }) => {
  const mock = await mockApi(page, origin);
  try {
    await page.clock.install({ time: new Date('2026-12-03T08:00:00Z') });
    await page.goto(mock.origin);
    const input = page.getByRole('textbox', { name: '发送消息' });
    await input.fill('慢速回复');
    await input.press('Enter');
    await expect(page.getByText('A 的回复', { exact: true })).toBeVisible();
    const session = mock.sessions.get('A')!;
    const base = { sessionId: 'A', requestId: session.active!.requestId, toolName: 'bash' };
    const tool = (id: string) => page.locator(`details[data-work-message-id="${id}"]`);
    for (const id of ['bash-1', 'bash-2']) {
      mock.event('A', { ...base, type: 'tool.started', toolCallId: id });
      await tool(id).locator('summary').click();
    }
    await page.clock.pauseAt(new Date('2026-12-03T08:01:00Z'));
    mock.event('A', { ...base, type: 'tool.updated', toolCallId: 'bash-1', text: 'first line' });
    mock.event('A', { ...base, type: 'tool.updated', toolCallId: 'bash-2', text: 'second call' });
    mock.event('A', { ...base, type: 'tool.updated', toolCallId: 'bash-1', text: 'first line\nnext line' });
    await expect(tool('bash-1').locator('pre').last()).toHaveText('first line\nnext line');
    await expect(tool('bash-2').locator('pre').last()).toHaveText('second call');
    await tool('bash-1').locator('summary').dispatchEvent('click');
    await expect(tool('bash-1').locator('.tool-body pre')).toHaveCount(0);
    mock.event('A', { ...base, type: 'tool.completed', toolCallId: 'bash-1', text: 'complete preview', isError: false });
    await expect(tool('bash-1').locator('summary')).toContainText('已');
    await tool('bash-1').locator('summary').dispatchEvent('click');
    await expect(tool('bash-1').locator('pre').last()).toHaveText('complete preview');
    session.messages.push({ id: 'final', role: 'assistant', requestId: base.requestId, text: '权威终态' });
    mock.finish('A');
    await expect(page.getByText('权威终态', { exact: true })).toBeAttached();
    await expect(page.getByText('终态之后的迟到内容不得展示')).toHaveCount(0);
  } finally {
    await mock.close();
  }
});
