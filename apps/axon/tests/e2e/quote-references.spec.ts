import { expect, test, type Locator, type Page } from '@playwright/test';
import { filesApi } from './files-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const input = (page: Page) => page.getByRole('textbox', { name: '发送消息', exact: true });

async function select(element: Locator) {
  await element.scrollIntoViewIfNeeded();
  await element.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

async function setup(page: Page) {
  const app = await filesApi(page);
  app.sessions[0]!.messages = [
    { id: 'user1', role: 'user', text: '评估运输能力' },
    { id: 'reply1', role: 'assistant', text: '北部运力预计下降 **40%**。' },
  ];
  app.contents.set('w1/评估.md', '全区日均运力下降 **15%**。');
  await page.reload();
  await expect(input(page)).toBeEnabled();
  return app;
}

async function restoreMapReference(page: Page) {
  const ref = { systemId: 'situation', objectType: 'road', objectId: 'ui-road-west-01' };
  await page.route('**/api/context/situation', route =>
    route.fulfill({ json: { data: { items: [{ ref, name: '北部道路' }] } } }));
  await page.evaluate(road => sessionStorage.setItem('axon.composer-selections',
    JSON.stringify({ A: { contextRefs: [road] } })), ref);
  await page.reload();
  await expect(page.getByLabel('本次引用的地图对象')).toContainText('北部道路');
}

test('quote snapshots and comments survive switching drafts and can be submitted without a body', async ({ page }, info) => {
  const app = await setup(page);
  await input(page).fill('保留草稿');
  await select(page.locator('.message.assistant strong'));
  await button(page, '引用').click();
  await expect(input(page)).toHaveValue('保留草稿');
  await input(page).clear();
  await expect(button(page, '发送消息')).toBeDisabled();
  await button(page, '编辑引用 1').click();
  await page.getByRole('textbox', { name: '批注' }).fill('核对基准');
  await button(page, '保存').click();
  await page.getByRole('button', { name: /会话 B/ }).click();
  await expect(page.locator('.quote-item')).toHaveCount(0);
  await page.getByRole('button', { name: /会话 A/ }).click();
  await expect(page.locator('.quote-comment')).toContainText('核对基准');
  await button(page, '项目文件').click();
  await button(page, '预览 评估.md').click();
  await button(page, '放大查看 评估.md').click();
  await select(page.locator('dialog .markdown-preview strong'));
  await button(page, '批注').click();
  const note = page.getByRole('textbox', { name: '批注' });
  await note.fill('区分统计范围');
  await note.press('Control+Enter');
  await expect(page.locator('.quote-comment')).toHaveCount(2);
  await button(page, '发送消息').click();
  await expect.poll(() => app.sent.length).toBe(1);
  expect(app.sent[0]).toMatchObject({ text: '', quotes: [
    { source: { type: 'message', role: 'assistant' }, text: '40%', comment: '核对基准' },
    { source: { type: 'file', path: '评估.md' }, text: '15%', comment: '区分统计范围' },
  ] });
  app.contents.clear();
  await page.reload();
  await page.locator('.quote-history summary').click();
  await expect(page.locator('.quote-history')).toContainText('15%');
  await expect(page.locator('.quote-history')).toContainText('区分统计范围');
  await page.screenshot({ path: info.outputPath('history.png') });
});

test('mixed draft shows newest two cards and keeps independent comments at desktop widths', async ({ page }, info) => {
  await setup(page);
  await restoreMapReference(page);
  await page.locator('.message.user .quote-message-button').click();
  await page.locator('.message.assistant .quote-message-button').click();
  await expect(page.locator('.quote-item').last()).toHaveText('北部运力预计下降 40%。');
  await input(page).fill('请统一统计口径，再修订报告。');
  await button(page, '项目文件').click();
  await button(page, '引用 评估.md').click();
  await button(page, '预览 评估.md').click();
  for (let i = 0; i < 3; i++) {
    await select(page.locator(['.message.assistant strong', '.file-preview .markdown-preview p', '.message.assistant p'][i]!));
    await button(page, '批注').click();
    await page.getByRole('textbox', { name: '批注' }).fill(['核对基准日期', '补充计算依据', '说明对发车时间的影响'][i]!);
    await button(page, '添加批注').click();
  }
  await expect(page.locator('.quote-summary')).toHaveAccessibleName(/7 项引用 · 3 条批注/);
  await expect(page.locator('.quote-summary')).toHaveText('+5');
  await expect(page.locator('.quote-rail .quote-opinion')).toHaveText(['补充计算依据', '说明对发车时间的影响']);
  await expect(page.locator('.quote-comment')).toHaveCount(2);
  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 1280) {
      await page.locator('.quote-summary').click();
      await page.screenshot({ path: info.outputPath('review-1280.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
    }
    if (width === 1024) {
      // In overlay mode a new quote must return control to the composer.
      await select(page.locator('.file-preview .markdown-preview strong'));
      await button(page, '引用').click();
      await expect(page.locator('.files-drawer')).toHaveCount(0);
      await page.locator('.quote-summary').click();
      await button(page, '移除引用 6').click();
      await page.locator('.quote-summary').click();
    }
    await expect(input(page)).toBeInViewport();
    await button(page, '发送消息').click({ trial: true });
    await expect(button(page, '发送消息')).toBeInViewport();
    expect(await page.locator('.composer').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('mixed-' + width + '.png') });
  }
  const send = button(page, '发送消息');
  const before = await send.boundingBox();
  await page.locator('.quote-summary').click();
  await expect(page.getByRole('dialog', { name: '审阅引用' })).toBeVisible();
  expect((await send.boundingBox())!.y).toBe(before!.y);
  await expect(page.locator('.quote-details .quote-item, .attachment.ready, .context-reference-chips > span')).toHaveCount(7);
  await expect(page.getByLabel('本次引用的地图对象')).toContainText('北部道路');
  await page.screenshot({ animations: 'disabled', path: info.outputPath('expanded.png') });
  await button(page, '编辑引用 4').click();
  await expect(page.getByRole('textbox', { name: '批注' })).toHaveValue('补充计算依据');
  await page.screenshot({ path: info.outputPath('editor.png') });
  await button(page, '取消').click();
  await button(page, '移除引用 3').click();
  await expect(page.locator('.quote-review .quote-comment')).toHaveCount(2);
  await expect(page.locator('.quote-list')).not.toContainText('核对基准日期');
});

test('rejected comment-only request recovers the quote, editing and clearing preserve the original', async ({ page }) => {
  const app = await setup(page);
  await select(page.locator('.message.assistant strong'));
  await button(page, '批注').click();
  const note = page.getByRole('textbox', { name: '批注' });
  await note.fill('核实数字');
  await button(page, '添加批注').click();
  app.controls.failSend = true;
  await button(page, '发送消息').click();
  await expect(page.getByText('文件不可用，请重新选择。')).toBeVisible();
  await expect(page.locator('.quote-comment')).toContainText('核实数字');
  await button(page, '编辑引用 1').click();
  await note.fill('放弃本次修改');
  await note.press('Escape');
  await expect(page.locator('.quote-comment')).toContainText('核实数字');
  await button(page, '编辑引用 1').click();
  await note.clear();
  await button(page, '保存').click();
  await expect(page.locator('.quote-comment')).toHaveCount(0);
  await expect(page.locator('.quote-item')).toContainText('40%');
  await expect(button(page, '发送消息')).toBeDisabled();
});

test('file and map resources share the fold limit with text without losing source operations', async ({ page }) => {
  await setup(page);
  await restoreMapReference(page);
  await page.locator('.message.user .quote-message-button').click();
  await page.locator('.message.assistant .quote-message-button').click();
  await button(page, '项目文件').click();
  await button(page, '引用 评估.md').click();
  await expect(page.locator('.quote-summary')).toHaveText('+2');
  await page.locator('.quote-summary').click();
  await button(page, '查看文件信息 评估.md').click();
  await expect(page.locator('.attachment.ready .attachment-meta')).toBeVisible();
  await expect(button(page, '移除引用 评估.md')).toBeVisible();
  await button(page, '移除 ui-road-west-01').click();
  await button(page, '移除引用 评估.md').click();
  await expect(page.locator('.quote-summary')).toHaveAccessibleName(/2 项引用/);
});

test('native selection keeps whitespace and rejects selections spanning two messages', async ({ page }) => {
  const app = await setup(page);
  app.sessions[0]!.messages[1]!.text = '    first\n      second';
  await page.reload();
  const code = page.locator('.message.assistant pre code');
  await select(code);
  await button(page, '引用').click();
  await button(page, '编辑引用 1').click();
  expect(await page.locator('.quote-excerpt').textContent()).toContain('first\n  second');
  await button(page, '取消').click();
  await page.locator('.message.user p').evaluate(start => {
    const end = document.querySelector('.message.assistant code')!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(start, 0, end, 1);
    end.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await expect(page.locator('.quote-menu')).toHaveCount(0);
});

test('whole reply excludes thinking, includes all visible blocks and can be selected with the mouse', async ({ page }) => {
  const app = await setup(page);
  app.sessions[0]!.messages[1]!.content = [
    { id: 'first', type: 'text', text: '北部道路' },
    { id: 'private', type: 'thinking', text: '内部过程' },
    { id: 'last', type: 'text', text: '运输能力' },
  ];
  await page.reload();
  await page.locator('.message.assistant .quote-message-button').click();
  await button(page, '编辑引用 1').click();
  await expect(page.locator('.quote-excerpt')).toHaveText('北部道路\n运输能力');
  await button(page, '取消').click();
  const word = page.locator('.message.user p');
  const rect = (await word.boundingBox())!;
  await page.mouse.move(rect.x + 1, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 1, rect.y + rect.height / 2, { steps: 10 });
  await page.mouse.up();
  await button(page, '引用').click();
  await expect(page.locator('.quote-item').last()).toContainText('评估运输能力');
});

test('B+ review closes with Escape, preserves reading focus and clears only references after confirmation', async ({ page }) => {
  const app = await setup(page);
  await restoreMapReference(page);
  await input(page).fill('保留正文');
  await button(page, '项目文件').click();
  await button(page, '引用 评估.md').click();
  await button(page, '预览 评估.md').click();
  for (const note of ['第一条', '第二条', '第三条']) {
    await select(page.locator('.file-preview .markdown-preview p'));
    await button(page, '批注').click();
    await page.getByRole('textbox', { name: '批注' }).fill(note);
    await button(page, '添加批注').click();
    await expect(input(page)).not.toBeFocused();
  }
  await expect(page.locator('.quote-rail .quote-opinion')).toHaveText(['第二条', '第三条']);
  const toggle = page.locator('.quote-summary');
  await expect(toggle).toHaveText('+3');
  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await toggle.click();
  await button(page, '全部移除').click();
  await button(page, '取消').click();
  await expect(page.locator('.quote-details .quote-item')).toHaveCount(3);
  await button(page, '全部移除').click();
  await button(page, '确认移除全部引用').click();
  await expect(page.locator('.quote-list')).toHaveCount(0);
  await expect(input(page)).toHaveValue('保留正文');
  expect(app.sent).toHaveLength(0);
});

test('single text card fits its content and keeps the review control adjacent', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setup(page);
  await button(page, '项目文件').click();
  await select(page.locator('.message.assistant strong'));
  await button(page, '引用').click();
  const card = page.locator('.quote-rail .quote-item');
  const toggle = page.locator('.quote-summary');
  const width = async () => {
    const box = (await card.boundingBox())!;
    const gap = (await toggle.boundingBox())!.x - box.x - box.width;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(10);
    return box.width;
  };
  const short = await width();
  expect(short).toBeLessThan(125);
  await page.locator('.composer').screenshot({ path: info.outputPath('single.png'), animations: 'disabled' });
  const comment = async (text: string) => {
    await button(page, '编辑引用 1').click();
    await page.getByRole('textbox', { name: '批注' }).fill(text);
    await button(page, '保存').click();
  };
  await comment('补充计算依据');
  expect(await width()).toBeGreaterThan(short);
  await page.locator('.composer').screenshot({ path: info.outputPath('single-comment.png'), animations: 'disabled' });
  const long = '请逐条核实这些运输数据。'.repeat(12);
  await comment(long);
  expect(await width()).toBeLessThanOrEqual(235);
  await expect(page.locator('.quote-opinion')).toHaveCSS('text-overflow', 'ellipsis');
  await toggle.click();
  await expect(page.locator('.quote-details .quote-opinion')).toHaveText(long);
  await page.keyboard.press('Escape');
  await page.locator('.message.user .quote-message-button').click();
  await expect(page.locator('.quote-rail .quote-item')).toHaveCount(2);
  expect((await card.first().boundingBox())!.width).toBeCloseTo((await card.last().boundingBox())!.width, 0);
  await button(page, '移除引用 2').click();
  await comment('');
  expect(await width()).toBeCloseTo(short, 0);
});

test('quick comment keeps the selected range highlighted until save or cancel', async ({ page }, info) => {
  const app = await setup(page);
  const target = page.locator('.message.assistant p');
  const panel = page.locator('.quote-quick');
  const note = page.getByRole('textbox', { name: '批注' });
  const highlight = () => page.evaluate(() => CSS.highlights.has('axon-quote'));
  await select(target);
  await button(page, '批注').click();
  await expect(note).toBeFocused();
  await expect(button(page, '添加批注')).toBeDisabled();
  await expect(panel.locator('.quote-excerpt')).toHaveCount(0);
  expect(await highlight()).toBe(true);
  await note.fill('但我现在的担忧是');
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThanOrEqual(48);
  const rect = (await panel.boundingBox())!;
  expect(rect.y + rect.height).toBeLessThan((await target.boundingBox())!.y);
  await page.screenshot({ path: info.outputPath('quick.png'), clip: { x: rect.x - 8, y: rect.y - 8, width: 360, height: 108 } });
  await note.press('Enter');
  await note.pressSequentially('second line');
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThan(rect.height);
  await note.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(await highlight()).toBe(false);
  await expect(page.locator('.quote-list')).toHaveCount(0);
  await select(target);
  await button(page, '批注').click();
  await note.fill('核实影响');
  await button(page, '添加批注').click();
  await expect(page.locator('.quote-opinion')).toHaveText('核实影响');
  expect(await highlight()).toBe(false);
  expect(app.sent).toHaveLength(0);
});
