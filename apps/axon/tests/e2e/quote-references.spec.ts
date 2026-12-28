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
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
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
  await button(page,'查看历史引用 2').click();
  await expect(page.locator('.quote-history [role=status]')).toContainText('文件已变化');
  await expect(page.locator('.quote-editor')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('history.png') });
  await expect(button(page,'返回原位置')).toHaveCount(0);
});

test('mixed draft shows first two cards and keeps independent comments at desktop widths', async ({ page }, info) => {
  await setup(page);
  await restoreMapReference(page);
  await page.locator('.message.user .quote-message-button').click();
  await page.locator('.message.assistant .quote-message-button').click();
  await expect(page.locator('.quote-item .quote-snippet').last()).toHaveText('北部运力预计下降 40%。');
  await expect(page.locator('.quote-rail .quote-index')).toHaveText(['1', '2']);
  await input(page).fill('请统一统计口径，再修订报告。');
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '引用 评估.md').click();
  await page.locator('.files-drawer').getByRole('button', { name: '预览 评估.md' }).click();
  for (let i = 0; i < 3; i++) {
    await select(page.locator(['.message.assistant strong', '.file-preview .markdown-preview p', '.message.assistant p'][i]!));
    await button(page, '批注').click();
    await page.getByRole('textbox', { name: '批注' }).fill(['核对基准日期', '补充计算依据', '说明对发车时间的影响'][i]!);
    await button(page, '添加批注').click();
  }
  await expect(page.locator('.quote-summary')).toHaveAccessibleName(/6 项引用 · 3 条批注/);
  await expect(page.locator('.quote-summary')).toHaveText('+4');
  await expect(page.locator('.quote-rail .quote-index')).toHaveText(['1', '2']);
  await expect(page.locator('.quote-rail .quote-snippet')).toHaveText(['评估运输能力', '北部运力预计下降 40%。']);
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
  await expect(page.locator('.quote-details .quote-item, .composer .chat-file-tile, .context-reference-chips > span')).toHaveCount(7);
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

test('file previews remain separate from map and text quote expansion', async ({ page }) => {
  await setup(page);
  await restoreMapReference(page);
  await page.locator('.message.user .quote-message-button').click();
  await page.locator('.message.assistant .quote-message-button').click();
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '引用 评估.md').click();
  await expect(page.locator('.quote-summary')).toHaveText('+1');
  await page.locator('.composer').getByRole('button', { name: '预览 评估.md' }).click();
  await expect(page.getByRole('dialog', { name: '评估.md' })).toContainText('来自项目');
  await page.keyboard.press('Escape');
  await page.locator('.quote-summary').click();
  await button(page, '移除 ui-road-west-01').click();
  await button(page, '关闭审阅').click();
  await button(page, '移除 评估.md').click();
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
  await expect(page.locator('.quote-inline')).toBeVisible();
  expect(await page.evaluate(() => CSS.highlights.get('axon-quote')?.values().next().value?.toString())).toContain('first\n  second');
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
  expect(await page.evaluate(() => Array.from(CSS.highlights.get('axon-quote') || [], r => r.toString()))).toEqual(['北部道路','运输能力']);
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
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '引用 评估.md').click();
  await page.locator('.files-drawer').getByRole('button', { name: '预览 评估.md' }).click();
  for (const note of ['第一条', '第二条', '第三条']) {
    await select(page.locator('.file-preview .markdown-preview p'));
    await button(page, '批注').click();
    await page.getByRole('textbox', { name: '批注' }).fill(note);
    await button(page, '添加批注').click();
    await expect(input(page)).not.toBeFocused();
  }
  await expect(page.locator('.quote-rail .quote-index')).toHaveText(['1', '2']);
  await expect(page.locator('.quote-rail .quote-opinion')).toHaveText(['第一条', '第二条']);
  const toggle = page.locator('.quote-summary');
  await expect(toggle).toHaveText('+2');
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
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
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
  expect(short).toBeLessThan(150);
  await page.locator('.composer').screenshot({ path: info.outputPath('single.png'), animations: 'disabled' });
  const comment = async (text: string) => {
    await button(page, '编辑引用 1').click();
    await page.getByRole('textbox', { name: '批注' }).fill(text);
    await button(page, '保存').click();
  };
  await comment('补充计算依据说明');
  expect(await width()).toBeGreaterThan(short);
  await page.locator('.composer').screenshot({ path: info.outputPath('single-comment.png'), animations: 'disabled' });
  const long = '请逐条核实这些运输数据。'.repeat(12);
  await comment(long);
  expect(await width()).toBeLessThanOrEqual(345);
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

test('anchors distinguish identical selections and follow presentation id into read-only history', async ({page}, info) => {
  const app = await setup(page);
  const message = app.sessions[0]!.messages[1]!;
  message.text = '东线 **40%**，西线 **40%**。';
  message.presentationId = message.id = 'request:assistant:0';
  await page.reload();
  const words = page.locator('.message.assistant strong');
  for (const i of [0,1]) {
    await select(words.nth(i));
    await button(page,'批注').click();
    await page.getByLabel('批注',{exact:true}).fill(i ? '核对西线' : '核对东线');
    await button(page,'添加批注').click();
  }
  message.id = 'persisted-id';
  await page.reload();
  await expect(page.locator('.quote-marker')).toHaveCount(2);
  await button(page,'编辑批注 1').click();
  await button(page,'移除引用').click();
  await expect(page.locator('.quote-marker')).toHaveCount(1);
  await button(page,'编辑引用 1').click();
  await expect(page.locator('.quote-inline textarea')).toHaveValue('核对西线');
  await expect(page.locator('.quote-editor .quote-excerpt')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('anchor-inline.png')});
  await page.keyboard.press('Escape');
  await button(page,'发送消息').click();
  await expect.poll(() => app.sent.length).toBe(1);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('.quote-marker')).toHaveCount(0);
  await page.locator('.quote-history summary').click();
  await button(page,'查看历史引用 1').click();
  await expect(page.locator('.quote-history-note')).toHaveText('核对西线');
  await expect(button(page,'重新引用')).toHaveCount(0);
  await expect(page.locator('.quote-return .quote-excerpt')).toHaveCount(0);
  await page.screenshot({path:info.outputPath('history-return.png')});
  await expect(page.locator('.quote-editor textarea')).toHaveCount(0);
  expect(await words.nth(1).evaluate(node => node.contains((CSS.highlights.get('axon-quote')?.values().next().value as Range).startContainer))).toBe(true);
  await button(page,'返回原位置').click();
  await expect(button(page,'查看历史引用 1')).toBeFocused();
  message.text = '东线 **40%**，西线 **60%**。';
  await page.reload();
  await page.locator('.quote-history summary').click();
  await button(page,'查看历史引用 1').click();
  await expect(page.locator('.quote-history [role=status]')).toContainText('无法确定原文位置');
  expect(await page.evaluate(() => CSS.highlights.has('axon-quote'))).toBe(false);
});

test('draft file anchor reopens the preview and falls back after file changes', async ({ page }, info) => {
  const app = await setup(page);
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '预览 评估.md').click();
  await select(page.locator('.markdown-preview strong'));
  await button(page,'批注').click();
  await page.locator('.quote-editor textarea').fill('核实文件');
  await button(page,'添加批注').click();
  await page.reload();
  await button(page,'编辑引用 1').click();
  await expect(page.locator('.markdown-preview')).toBeVisible();
  await expect(page.locator('.quote-inline textarea')).toHaveValue('核实文件');
  await page.screenshot({path:info.outputPath('file-anchor.png')});
  await button(page,'取消').click();
  app.contents.set('w1/评估.md','更新后仍为 **15%**。');
  await button(page,'编辑引用 1').click();
  await expect(page.locator('.quote-editor')).toContainText('文件已变化');
  await page.screenshot({path:info.outputPath('file-fallback.png')});
  await expect(page.locator('.quote-editor .quote-excerpt')).toHaveText('15%');
  await expect(page.locator('.quote-marker')).toHaveCount(0);
});

test('rich text ranges round trip and history restores scroll without changing a new draft', async ({page}) => {
  const app = await setup(page);
  app.sessions[0]!.messages[1]!.text = '📦 北部 **下降** 40%';
  await page.reload();
  await select(page.locator('.message.assistant p'));
  await button(page,'批注').click();
  await page.locator('.quote-editor textarea').fill('核对');
  await button(page,'添加批注').click();
  await button(page,'发送消息').click();
  await expect.poll(() => app.sent.length).toBe(1);
  app.sessions[0]!.messages.splice(2,0,{id:'spacer',role:'user',text:'过渡内容\n'.repeat(120)});
  await page.reload();
  await input(page).fill('下一条草稿');
  await page.locator('.quote-history summary').click();
  const conversation = page.locator('.conversation-scroll');
  const top = await conversation.evaluate(node => node.scrollTop);
  expect(top).toBeGreaterThan(500);
  await button(page,'查看历史引用 1').click();
  await expect(page.locator('.message.assistant strong')).toBeInViewport();
  expect(await page.evaluate(() => CSS.highlights.get('axon-quote')?.values().next().value?.toString())).toEqual('📦 北部 下降 40%');
  await page.keyboard.press('Escape');
  await expect.poll(() => conversation.evaluate(node => node.scrollTop)).toBe(top);
  await expect(input(page)).toHaveValue('下一条草稿');
});

test('a snapshot without a position never searches matching text in the conversation', async ({page}) => {
  const app = await setup(page);
  app.sessions[0]!.messages.push({id:'old',role:'user',text:'解释',selections:{
    quotes:[{source:{type:'message',role:'assistant',messageId:'reply1'},text:'40%',comment:'旧意见'}],
  }});
  await page.reload();
  await page.locator('.quote-history summary').click();
  await expect(page.locator('.quote-history')).toContainText('旧意见');
  await expect(page.locator('.quote-history .quote-excerpt')).toHaveText('40%');
  await expect(page.locator('.quote-history [role=button], .quote-editor, .quote-marker')).toHaveCount(0);
  await expect(page.locator('.quote-history')).not.toContainText('查看快照');
});

test('history shows the comment first and uses compact source controls in three columns', async ({page}, info) => {
  const app = await setup(page);
  const source = {type:'message' as const,role:'assistant' as const,messageId:'reply1'};
  app.sessions[0]!.messages.push({id:'review',role:'user',text:'请把两条线路的情况汇总成表格。',selections:{
    quotes:[{source,text:'北部运力预计下降 40%，建议按区域对比上月的运输数据，核实天气对道路通行的影响。'},
      {source,text:'本周新增两条临时运输线路。',comment:'补充这两条线路的运力数据'}],
    quoteAnchors:[1,2].map(quote=>({quote,block:0,start:0,end:10,digest:'0123456789abcdef'})),
  }});
  await page.setViewportSize({width:1280,height:800});
  await page.reload();
  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  const history = page.locator('.quote-history');
  await expect(history.locator('.history-preview')).toHaveText('补充这两条线路的运力数据');
  await history.locator('..').locator('..').screenshot({path:info.outputPath('collapsed.png')});
  await history.locator('summary').click();
  await expect(history).not.toContainText('助手回复');
  await expect(history.locator('.quote-excerpt.quote-jump')).toHaveCount(2);
  const excerpt = history.locator('.quote-excerpt').first();
  await expect(excerpt).toHaveAttribute('title', /定位原文/);
  await expect(history.locator('.history-entry svg')).toHaveCount(0);
  await history.locator('..').locator('..').screenshot({path:info.outputPath('expanded-history.png')});
  const comment = history.locator('.history-comment');
  const body = page.locator('[data-work-message-id="review"] .message-content > p');
  const entry = history.locator('.history-entry').last();
  await expect(entry).toHaveCSS('border-left-width', '2px');
  await expect(comment).toHaveCSS('font-size', '13px');
  const original = (await entry.locator('.quote-excerpt').boundingBox())!;
  const note = (await comment.boundingBox())!;
  const inputText = (await body.boundingBox())!;
  expect(note.x).toBe(original.x);
  expect(note.x).toBeGreaterThan(inputText.x);
  expect(note.y - original.y - original.height).toBeCloseTo(4);
  expect(inputText.y - note.y - note.height).toBeCloseTo(16);
  await comment.click();
  await expect(history.getByRole('status')).toHaveCount(0);
  await excerpt.hover();
  const box = (await excerpt.boundingBox())!;
  await page.mouse.move(box.x + 11, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 10, {steps:8});
  await page.mouse.up();
  await expect(page.locator('.quote-menu')).toBeVisible();
  await expect(history.getByRole('status')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await excerpt.press('Enter');
  await expect(history.getByRole('status')).toContainText('无法确定原文位置');
});

test('keyboard selection reaches menu, editor traps focus, outside click saves dirty comment and undo restores removal', async ({ page }) => {
  await setup(page);
  const paragraph = page.locator('.message.assistant p');
  await paragraph.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
  });
  await expect(page.locator('.quote-menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(button(page, '引用')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(button(page, '批注')).toBeFocused();
  await page.keyboard.press('Enter');
  const note = page.getByRole('textbox', { name: '批注' });
  await expect(note).toBeFocused();
  await note.fill('外部点击自动保留');
  // Clicking outside a dirty non-modal popover saves the comment instead of losing it.
  await page.locator('.workspace-header').click();
  await expect(page.locator('.quote-editor')).toHaveCount(0);
  await expect(page.locator('.quote-rail .quote-opinion')).toHaveText(['外部点击自动保留']);
  await expect(page.locator('.quote-marker')).toHaveCount(1);

  // Editor traps Tab focus within the dialog and undo restores removed annotation + marker.
  await button(page, '编辑批注 1').click();
  await expect(note).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(button(page, '保存')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(note).toBeFocused();
  await button(page, '移除引用').click();
  await expect(page.locator('.quote-list')).toHaveCount(0);
  await expect(page.locator('.quote-marker')).toHaveCount(0);
  await expect(page.locator('.quote-undo')).toContainText('已移除 1 条批注');
  await button(page, '撤销').click();
  await expect(page.locator('.quote-undo')).toHaveCount(0);
  await expect(page.locator('.quote-rail .quote-opinion')).toHaveText(['外部点击自动保留']);
  await expect(page.locator('.quote-marker')).toHaveCount(1);
});

test('overlapping markers merge into a picker and inline file editor stays inside the file pane', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setup(page);
  await select(page.locator('.message.assistant strong'));
  await button(page, '批注').click();
  await page.getByRole('textbox', { name: '批注' }).fill('核对数字');
  await button(page, '添加批注').click();
  await select(page.locator('.message.assistant p'));
  await button(page, '批注').click();
  await page.getByRole('textbox', { name: '批注' }).fill('核对整句');
  await button(page, '添加批注').click();

  const merged = page.locator('.quote-marker-group');
  await expect(merged).toHaveCount(1);
  await expect(merged).toHaveText('1·2');
  const strongBox = (await page.locator('.message.assistant strong').boundingBox())!;
  const markerBox = (await merged.boundingBox())!;
  expect(markerBox.x).toBeGreaterThanOrEqual(strongBox.x + strongBox.width);

  await merged.click();
  await expect(page.locator('.quote-marker-picker')).toBeVisible();
  await page.locator('.quote-marker-picker button').nth(1).click();
  await expect(page.locator('.quote-inline textarea')).toHaveValue('核对整句');
  await page.keyboard.press('Escape');

  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '预览 评估.md').click();
  await select(page.locator('.file-preview .markdown-preview strong'));
  await button(page, '批注').click();
  await page.getByRole('textbox', { name: '批注' }).fill('文件内浮层约束');
  await button(page, '添加批注').click();
  await button(page, '编辑批注 3').click();
  const drawerBox = (await page.locator('.files-drawer').boundingBox())!;
  const barBox = (await page.locator('.files-preview-bar').boundingBox())!;
  const editorBox = (await page.locator('.quote-inline').boundingBox())!;
  expect(editorBox.x).toBeGreaterThanOrEqual(drawerBox.x);
  expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(drawerBox.x + drawerBox.width + 1);
  expect(editorBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
});

test('mixed plain quote and annotated quote align heights, number continuously and expose clear controls', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const app = await setup(page);
  app.sessions[0]!.messages[1]!.text = [
    '| 日期 | 天气 | 温度 | 降水 | 风速 |',
    '| --- | --- | --- | --- | --- |',
    '| 12月16日 | 阴 | -11.8～-2.9°C | 0% | 8.0 km/h |',
    '| 12月18日 | 阴 | -8.5～3.8°C | 0% | 15.3 km/h |',
  ].join('\n');
  await page.reload();
  const rows = page.locator('.message.assistant tbody tr');
  await select(rows.nth(0));
  await button(page, '引用').click();
  await select(rows.nth(1));
  await button(page, '批注').click();
  await page.getByRole('textbox', { name: '批注' }).fill('核实降温幅度与风速变化');
  await button(page, '添加批注').click();

  const items = page.locator('.quote-rail .quote-item');
  await expect(items).toHaveCount(2);
  await expect(page.locator('.quote-rail .quote-index')).toHaveText(['1', '2']);
  await expect(page.locator('.quote-rail .quote-index').nth(1)).toHaveClass(/is-comment/);
  await expect(page.locator('.quote-summary')).toHaveText('2 项');

  await expect.poll(async () => {
    const [a, b, s] = await Promise.all([
      items.nth(0).boundingBox(),
      items.nth(1).boundingBox(),
      page.locator('.quote-summary').boundingBox(),
    ]);
    return {
      dh: Math.abs(a!.height - b!.height),
      dy: Math.abs(a!.y - b!.y),
      sh: Math.abs(s!.height - a!.height),
    };
  }).toEqual({ dh: 0, dy: 0, sh: 0 });

  const beforeQuote = await items.nth(1).locator('.quote-snippet').evaluate(el => getComputedStyle(el, '::before').content);
  expect(beforeQuote).toBe('none');
  const removeOpacity = await items.nth(0).locator('.quote-remove').evaluate(el => Number(getComputedStyle(el).opacity));
  expect(removeOpacity).toBeGreaterThan(0.5);

  await page.locator('.composer').screenshot({ path: info.outputPath('mixed-quote-comment-composer.png'), animations: 'disabled' });
  await items.nth(1).locator('.quote-remove').hover();
  await page.locator('.composer').screenshot({ path: info.outputPath('mixed-quote-comment-hover.png'), animations: 'disabled' });

  await page.locator('.quote-summary').click();
  await expect(page.locator('.quote-details .quote-index')).toHaveText(['1', '2']);
  await page.locator('.composer').screenshot({ path: info.outputPath('mixed-quote-comment-review.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');

  await button(page, '文件').click(); await page.getByRole('tab', { name: '项目文件' }).click();
  await button(page, '预览 评估.md').click();
  const narrowFirst = (await items.nth(0).boundingBox())!;
  const narrowSecond = (await items.nth(1).boundingBox())!;
  expect(narrowFirst.height).toBeCloseTo(narrowSecond.height, 0);
  expect(await page.locator('.composer').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.locator('.composer').screenshot({ path: info.outputPath('mixed-quote-comment-narrow.png'), animations: 'disabled' });
});
