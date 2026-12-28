import { expect, test, type Page } from '@playwright/test';
import { filesApi } from './files-fixture';

const file = (name = '数据.csv') => ({ name, mimeType: 'text/csv', buffer: Buffer.from('姓名,数值\n甲,42') });
const composer = (page: Page) => page.getByRole('textbox', { name: '发送消息', exact: true });
const project = (page: Page) => page.getByRole('tab', { name: '项目文件' }).click();
const ready = (page: Page) => expect(page.getByRole('list', { name: '消息附件' }).getByRole('button', { name: '预览 数据.csv' })).toBeEnabled();
const attach = (page: Page, name?: string) => page.getByLabel('选择附件', { exact: true }).setInputFiles(file(name));

// Deterministic HTTP evidence only; real Pi/container/provider acceptance is a separate probe.
test('cancelled commands show stopped while nonzero exits, timeouts and cleanup failures remain failures after reload', async ({ page }) => {
  const app = await filesApi(page);
  const session = app.sessions[0]!;
  const cancelled = '命令已取消；已保存文件不会回滚。';
  const log = `/logs/8403c8f2-aab0-4045-aad9-2d5d71c86211/${'a'.repeat(64)}.log`;
  session.messages = [
    { text: cancelled, isError: true },
    { text: `${cancelled}\n已保留命令日志：${log}`, isError: true },
    { text: `${cancelled}\n\nCommand exited with code 7`, isError: true },
    { text: '命令超过 1 秒并已停止。', isError: true },
    { text: '执行环境清理失败，请核对。', isError: true },
    { text: cancelled, isError: false },
  ].map((result, index) => ({ id: `tool-${index}`, role: 'tool', toolName: 'bash', requestId: 'cancelled-request', ...result }));
  session.lastResult = { requestId: 'cancelled-request', status: 'cancelled' };
  await page.getByRole('button', { name: '会话 A', exact: true }).click();
  for (let round = 0; round < 2; round++) {
    if (round) await page.reload();
    await expect(page.locator('summary').filter({ hasText: /^命令已停止$/ })).toHaveCount(2);
    await expect(page.locator('.tool-result.failed > summary')).toHaveCount(3);
    await expect(page.locator('summary').filter({ hasText: /^已执行命令$/ })).toHaveCount(1);
    const stopped = page.locator('.tool-result[data-work-message-id="tool-1"]');
    await stopped.locator('summary').click();
    await expect(stopped.locator('pre')).toHaveText(`${cancelled}\n已保留命令日志：${log}`);
    await expect(stopped).not.toHaveClass(/failed/);
  }
});

test('upload stays with its original session, restores references after refresh, removal discards only draft bytes', async ({ page }) => {
  const app = await filesApi(page); app.controls.hold = true;
  await composer(page).fill('甲会话草稿'); await attach(page);
  await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  await page.getByRole('button', { name: /会话 B/ }).click(); await composer(page).fill('乙会话草稿');
  await app.controls.release!(); await expect(page.getByLabel('消息附件').getByRole('listitem')).toHaveCount(0);
  await page.getByRole('button', { name: /会话 A/ }).click();
  await ready(page); await expect(composer(page)).toHaveValue('甲会话草稿');
  await page.reload(); await ready(page);
  await expect(page.locator('.composer .chat-file-mini')).toContainText('甲,42');
  await page.getByRole('button', { name: '移除 数据.csv' }).click();
  await expect(page.getByRole('list', { name: '消息附件' })).toHaveCount(0);
  expect(app.deletes).toHaveLength(1); expect(app.contents.size).toBe(0); expect(app.drafts.size).toBe(0);
  app.contents.set('w1/数据.csv', '姓名,数值\n甲,42');
  await page.getByRole('button', { name: '文件', exact: true }).click(); await project(page);
  await expect(page.getByRole('button', { name: '预览 数据.csv' })).toBeVisible();
  await page.getByRole('button', { name: '预览 数据.csv' }).click(); await expect(page.getByRole('region', { name: '数据.csv 预览' })).toContainText('甲,42');
  await page.getByRole('button', { name: '引用 数据.csv' }).click();
  await expect(page.getByRole('list', { name: '消息附件' })).toContainText('来自项目');
  await page.getByRole('button', { name: '发送消息', exact: true }).click(); await expect.poll(() => app.sent.length).toBe(1);
  expect(app.sent[0]!.attachments).toEqual([{ path: '数据.csv', hash: 'hash' }]);
  await expect(page.getByLabel('可下载文件：result.txt')).toBeVisible();
  await page.reload(); await expect(page.getByRole('link', { name: '下载 result.txt', exact: true })).toHaveAttribute('href', '/api/workspaces/w1/downloads/d1');
});

test('failed upload blocks sending, explicit retry verifies status, cancelled upload does not submit', async ({ page }) => {
  const app = await filesApi(page); app.controls.fail = true;
  await composer(page).fill('分析数据'); await attach(page);
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await ready(page); expect(app.transfers).toHaveLength(2);
  app.controls.hold = true; await attach(page, '另一个.csv'); await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  await page.getByRole('button', { name: '移除 另一个.csv' }).click();
  await expect(page.getByRole('list', { name: '附件上传任务' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: '消息附件' })).not.toContainText('另一个.csv');
  expect(app.deletes).toHaveLength(1); expect(app.sent).toHaveLength(0);
  app.controls.failSend = true;
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.getByText('文件不可用，请重新选择。')).toBeVisible();
  await expect(composer(page)).toHaveValue('分析数据');
  await expect(page.getByRole('list', { name: '消息附件' })).toContainText('数据.csv');
  await expect(page.getByRole('article', { name: '你的消息' })).toHaveCount(0);
  expect(app.sent).toHaveLength(1);
});

test('project switching isolates files and file panel works on narrow screens without executing HTML', async ({ page }) => {
  const app = await filesApi(page); app.contents.set('w1/网页.html', '<script>window.filePreviewExecuted=true</script>');
  await page.setViewportSize({ width: 375, height: 812 });
  const tools = page.locator('.workspace-header').getByRole('group', { name: '项目工具' });
  const resourceButton = tools.getByRole('button', { name: '项目资料', exact: true });
  await expect(resourceButton).toBeInViewport();
  await expect(resourceButton).toHaveAttribute('title', '项目资料');
  await expect(resourceButton).toHaveAttribute('aria-controls', /resources-drawer/);
  await expect(resourceButton).toHaveText('');
  const filesButton = tools.getByRole('button', { name: '文件', exact: true });
  await expect(filesButton).toBeInViewport();
  await expect(filesButton).toHaveAttribute('title', '文件');
  await expect(filesButton).toHaveAttribute('aria-expanded', 'false');
  await expect(filesButton).toHaveText('');
  await tools.getByRole('button', { name: '文件', exact: true }).click(); await project(page);
  await page.getByRole('button', { name: '预览 网页.html' }).click();
  await expect(page.getByRole('region', { name: '网页.html 预览' })).toContainText('<script>');
  expect(await page.evaluate(() => 'filePreviewExecuted' in window)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.keyboard.press('Escape'); await expect(page.getByRole('button', { name: '文件', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '打开会话列表' }).click(); await page.getByRole('button', { name: /会话 C/ }).click();
  await page.getByRole('button', { name: '文件', exact: true }).click(); await project(page); await expect(page.getByRole('list', { name: '项目文件列表' })).not.toContainText('网页.html');
});


test('uncertain upload response is checked without duplicate transfer and same names retain distinct draft identities', async ({ page }) => {
  const app = await filesApi(page); app.controls.loseReply = true;
  await attach(page); await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  expect(app.drafts.size).toBe(1); expect(app.contents.size).toBe(0);
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await ready(page); expect(app.transfers).toHaveLength(1);
  await attach(page); await expect(page.getByRole('list', { name: '消息附件' }).getByRole('listitem')).toHaveCount(2);
  await composer(page).fill('处理两份文件'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect.poll(() => app.sent.length).toBe(1); expect(app.sent[0]!.attachments).toEqual([{ uploadId: 'u0' }, { uploadId: 'u1' }]);
});

test('workspace draft attachments follow the captured first session while later navigation wins', async ({ page }) => {
  const app = await filesApi(page); app.controls.emptySecond = true;
  await page.reload(); await page.getByRole('button', { name: '进入项目：另一工作区' }).click();
  await attach(page); await ready(page);
  await composer(page).fill('新项目的文件任务');
  await page.reload();
  await ready(page);
  await expect(composer(page)).toHaveValue('新项目的文件任务');
  app.controls.holdCreate = true;
  await page.getByRole('button', { name: '发送消息', exact: true }).click(); await expect.poll(() => Boolean(app.controls.releaseCreate)).toBe(true);
  await page.getByRole('button', { name: '会话 A', exact: true }).click(); await composer(page).fill('留在这里的草稿');
  await app.controls.releaseCreate!(); await expect.poll(() => app.sent.length).toBe(1);
  expect(app.sent[0]!.id).toBe('new-3'); expect(app.sent[0]!.attachments).toEqual([{ uploadId: 'u0' }]); expect(app.uploads.get('u0')!.workspaceId).toBe('w2');
  await expect(composer(page)).toHaveValue('留在这里的草稿'); await expect(page.getByLabel('消息附件').getByRole('listitem')).toHaveCount(0);
});

test('drag and drop has keyboard alternative and never fetches Markdown remote images', async ({ page }) => {
  const app = await filesApi(page); let externalLoads = 0;
  await page.route('https://external.invalid/**', route => { externalLoads++; return route.abort(); });
  const data = await page.evaluateHandle(() => { const transfer = new DataTransfer(); transfer.items.add(new File(['# 标题\n![外图](https://external.invalid/pixel.png)'], '说明.md', { type: 'text/markdown' })); return transfer; });
  await page.locator('form.composer').dispatchEvent('drop', { dataTransfer: data });
  await expect(page.getByRole('button', { name: '添加文件或能力' })).toBeVisible();
  await page.getByRole('button', { name: '预览 说明.md' }).click();
  await expect(page.getByRole('dialog', { name: '说明.md' })).toContainText('[图片：外图]'); expect(externalLoads).toBe(0); expect(app.sent).toHaveLength(0);
  await page.screenshot({ path: '/tmp/berserk-files-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 }); await page.screenshot({ path: '/tmp/berserk-files-mobile.png', fullPage: true });
});


test('historical references inspect only on demand, changed and missing files never imply preserved originals', async ({ page }) => {
  const app = await filesApi(page); app.contents.set('w1/旧资料.txt', '原文');
  app.sessions[0]!.messages = [{ id: 'historic', role: 'user', text: '分析此文件', attachments: [{ path: '旧资料.txt', name: '旧资料.txt', size: 6, hash: 'reference-hash' }] }];
  await page.reload(); await expect(page.getByRole('button', { name: '查看引用文件 旧资料.txt' })).toBeVisible(); expect(app.statusReads).toHaveLength(0);
  await page.getByRole('button', { name: '查看引用文件 旧资料.txt' }).click(); await expect(page.getByText('核对时文件与发送时一致。')).toBeVisible();
  app.contents.set('w1/旧资料.txt', '修改后的内容');
  await page.getByRole('button', { name: '查看引用文件 旧资料.txt' }).click(); await expect(page.getByText('文件已修改，下面链接为当前文件。')).toBeVisible();
  await expect(page.getByRole('link', { name: '下载当前文件', exact: true })).toHaveAttribute('href', '/api/workspaces/w1/files/content?path=%E6%97%A7%E8%B5%84%E6%96%99.txt');
  app.contents.delete('w1/旧资料.txt');
  await page.getByRole('button', { name: '查看引用文件 旧资料.txt' }).click(); await expect(page.getByText('此路径的文件已不可用，请重新选择文件。')).toBeVisible();
  await expect(page.getByRole('link', { name: '下载当前文件', exact: true })).toHaveCount(0); expect(app.statusReads).toHaveLength(3);
});


test('pending cancellation stays owned by the project draft when opening the new conversation page', async ({ page }) => {
  const app = await filesApi(page); app.controls.emptySecond = true;
  await page.reload(); await page.getByRole('button', { name: '进入项目：另一工作区' }).click();
  app.controls.hold = true; await attach(page); await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  app.controls.holdDelete = true; await page.getByRole('button', { name: '移除 数据.csv' }).click();
  await expect.poll(() => Boolean(app.controls.releaseDelete)).toBe(true);
  await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }) }).hover(); await page.getByRole('button', { name: '在项目 另一工作区 中新建对话' }).click();
  await expect(page.getByLabel('对话保存位置')).toHaveText('另一工作区');
  await expect(page.locator('.session-item').filter({ hasText: '新对话' })).toHaveCount(0);
  await app.controls.releaseDelete!(); await expect(page.getByLabel('消息附件').getByRole('listitem')).toHaveCount(0);
  expect(app.sent).toHaveLength(0); expect(app.contents.size).toBe(0);
});

test('files right drawer toggles open/closed, decouples workspace upload, supports continuous references and preview subview', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const app = await filesApi(page);
  app.contents.set('w1/方案.md', '# 处置方案\n详细内容');
  app.contents.set('w1/清单.csv', '名称,数量\n水泵,3');
  const toggle = page.getByRole('button', { name: '文件', exact: true });
  await toggle.click(); await project(page);
  const drawer = page.getByRole('complementary', { name: '文件', exact: true });
  await expect(drawer).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // Non-modal: composer stays editable while files drawer is open.
  await composer(page).fill('请结合右侧文件整理摘要');
  await expect(composer(page)).toHaveValue('请结合右侧文件整理摘要');

  // Workspace upload inside FilesPanel saves to workspace without auto-attaching to composer draft.
  await drawer.getByLabel('上传项目文件', { exact: true }).setInputFiles({ name: '补充资料.txt', mimeType: 'text/plain', buffer: Buffer.from('补充内容') });
  await expect(drawer.getByRole('list', { name: '工作区上传任务' })).toContainText('补充资料.txt');
  await expect(drawer.getByRole('list', { name: '项目文件列表' })).toContainText('补充资料.txt');
  await expect(page.getByRole('list', { name: '消息附件' }).getByRole('listitem')).toHaveCount(0);

  // Continuous multi-file referencing keeps drawer open and toggles referenced state.
  await drawer.getByRole('button', { name: '引用 方案.md', exact: true }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: '取消引用 方案.md', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await drawer.getByRole('button', { name: '引用 清单.csv', exact: true }).click();
  await expect(page.getByRole('list', { name: '消息附件' }).getByRole('listitem')).toHaveCount(2);

  // Preview switches to subview, supports zoom modal, and returns to list.
  await drawer.getByRole('button', { name: '预览 方案.md', exact: true }).click();
  await expect(drawer.getByRole('region', { name: '方案.md 预览' })).toContainText('处置方案');
  await drawer.getByRole('button', { name: '放大查看 方案.md', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '方案.md' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '方案.md' })).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: '返回列表', exact: true }).click();
  await expect(drawer.getByRole('list', { name: '项目文件列表' })).toBeVisible();

  // Clicking the header button again toggles the drawer closed.
  await toggle.click();
  await expect(drawer).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('project upload survives closing the drawer and switching workspaces', async ({ page }) => {
  const app = await filesApi(page);
  app.controls.hold = true;
  const files = page.getByRole('button', { name: '文件', exact: true });
  const queue = page.getByRole('list', { name: '工作区上传任务' });
  await files.click(); await project(page);
  await page.getByLabel('上传项目文件', { exact: true }).setInputFiles({ name: '后台.txt', mimeType: 'text/plain', buffer: Buffer.from('内容') });
  await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  await files.click();
  await page.getByRole('button', { name: /会话 C/ }).click();
  await files.click();
  await expect(page.getByRole('complementary', { name: '文件' })).toContainText('另一工作区');
  await expect(queue).toHaveCount(0);
  await app.controls.release!();
  await files.click();
  await page.getByRole('button', { name: /会话 A/ }).click();
  await files.click(); await project(page);
  await expect(queue).toContainText('后台.txt');
  await expect(queue.getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByRole('list', { name: '项目文件列表' })).toContainText('后台.txt');
  expect(app.transfers).toEqual(['u0']);
  expect(app.deletes).toEqual([]);
});

test('project upload checks a lost response before retry and honors explicit cancellation', async ({ page }) => {
  const app = await filesApi(page);
  const files = page.getByRole('button', { name: '文件', exact: true });
  const input = page.getByLabel('上传项目文件', { exact: true });
  const queue = page.getByRole('list', { name: '工作区上传任务' });
  await files.click(); await project(page);
  app.controls.loseReply = true;
  await input.setInputFiles({ name: '核对.txt', mimeType: 'text/plain', buffer: Buffer.from('核对') });
  await queue.getByRole('button', { name: '核对并重试' }).click();
  await expect(queue).toContainText('已保存到工作区');
  expect(app.transfers).toEqual(['u0']);
  app.controls.hold = true;
  await input.setInputFiles({ name: '取消.txt', mimeType: 'text/plain', buffer: Buffer.from('取消') });
  await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  await files.click();
  await files.click(); await project(page);
  await queue.getByRole('button', { name: '取消上传 取消.txt' }).click();
  await expect(queue).not.toContainText('取消.txt');
  expect(app.deletes).toEqual(['u1']);
  await app.controls.release!();
  expect(app.contents.has('w1/取消.txt')).toBe(false);
});

test('desktop right drawer adapts width by container size, widens on preview, shows background upload dot and clears completed items', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const app = await filesApi(page);
  app.contents.set('w1/说明.md', '# 桌面预览\n\n| 字段 | 数值 |\n| --- | --- |\n| 水泵 | 12 |\n');
  app.contents.set('w1/清单.csv', '名称,数量\n水泵,12');
  const toggle = page.getByRole('button', { name: '文件', exact: true });
  const drawer = page.getByRole('complementary', { name: '文件', exact: true });

  await toggle.click(); await project(page);
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveCSS('position', 'static');
  const listWidth = (await drawer.boundingBox())!.width;
  expect(listWidth).toBeGreaterThanOrEqual(360);
  expect((await composer(page).boundingBox())!.width).toBeGreaterThan(400);

  // Preview widens comfortably on wide desktop while keeping chat usable.
  await drawer.getByRole('button', { name: '预览 说明.md', exact: true }).click();
  await expect(drawer.getByRole('region', { name: '说明.md 预览' })).toContainText('桌面预览');
  await page.waitForTimeout(200);
  const previewWidth = (await drawer.boundingBox())!.width;
  expect(previewWidth).toBeGreaterThan(listWidth);
  expect((await composer(page).boundingBox())!.width).toBeGreaterThan(360);
  await drawer.getByRole('button', { name: '返回列表', exact: true }).click();

  // At 960px with expanded sidebar, container width < 820px switches drawer to overlay; collapsing sidebar restores side-by-side.
  await page.setViewportSize({ width: 960, height: 900 });
  await expect(drawer).toHaveCSS('position', 'absolute');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click();
  await expect(drawer).toHaveCSS('position', 'static');
  expect((await composer(page).boundingBox())!.width).toBeGreaterThan(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Background upload indicator dot appears when closed and clearCompleted cleans finished receipts.
  await page.setViewportSize({ width: 1280, height: 960 });
  app.controls.hold = true;
  await drawer.getByLabel('上传项目文件', { exact: true }).setInputFiles({ name: '大文件.txt', mimeType: 'text/plain', buffer: Buffer.from('正文') });
  await expect.poll(() => Boolean(app.controls.release)).toBe(true);
  await toggle.click();
  await expect(toggle.locator('.workspace-tool-dot.is-active')).toBeVisible();
  await expect(toggle).toHaveAttribute('title', '项目文件（后台上传中）');
  await app.controls.release!();
  await expect(toggle.locator('.workspace-tool-dot')).toHaveCount(0);
  await toggle.click(); await project(page);
  await expect(drawer.getByRole('list', { name: '工作区上传任务' })).toContainText('大文件.txt');
  await drawer.getByRole('button', { name: '清空已完成', exact: true }).click();
  await expect(drawer.getByRole('list', { name: '工作区上传任务' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('项目文件与工作面板独立，切换资料只替换文件', async ({ page }) => {
  await filesApi(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('工作面板').click();
  await button('文件').click();
  await expect(button('工作面板')).toHaveAttribute('aria-expanded', 'true');
  await expect(button('文件')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({ width: 1800, height: 960 });
  const composer = page.getByRole('textbox', { name: '发送消息' });
  await composer.click();
  await expect(button('工作面板')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({ width: 1440, height: 900 });
  await button('项目资料').click();
  await expect(button('文件')).toHaveAttribute('aria-expanded', 'false');
  await expect(button('工作面板')).toHaveAttribute('aria-expanded', 'true');
  await button('收起工作面板').click();
  await expect(button('项目资料')).toHaveAttribute('aria-expanded', 'true');
});

for (const firstSend of [false, true]) test(`local mixed attachments stay visible through send in a ${firstSend ? 'new' : 'current'} session`, async ({ page }) => {
  const app = await filesApi(page);
  if (firstSend) {
    app.controls.emptySecond = true;
    await page.reload();
    await page.getByRole('button', { name: '进入项目：另一工作区' }).click();
  }
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: 96, height: 64 } });
  await page.getByLabel('选择附件', { exact: true }).setInputFiles([
    { name: '截图.png', mimeType: 'image/png', buffer: png },
    { name: '说明.md', mimeType: 'text/markdown', buffer: Buffer.from('# 混合附件') },
  ]);
  const draft = page.getByLabel('消息附件');
  await expect(draft.locator('.chat-file-open:enabled')).toHaveCount(2);
  await expect(draft.locator('.chat-file-mini img')).toHaveJSProperty('naturalWidth', 96);
  await expect(page.getByText(/附件会先上传，发送后加入当前对话|说说希望如何处理这些附件/)).toHaveCount(0);

  let send!: () => void, load!: () => void;
  const receipt = new Promise<void>(resolve => { send = resolve; });
  const originals = new Promise<void>(resolve => { load = resolve; });
  await page.route('**/api/sessions/*/messages', async route => { await receipt; await route.fallback(); });
  await page.route('**/api/sessions/*/inputs/**', async route => { await originals; await route.fallback(); });
  const bubble = page.getByRole('article', { name: '你的消息' });
  // Waiting on a locator alone would miss a text-only frame when the server replaces the optimistic row.
  const gaps = await page.evaluateHandle(() => {
    let missing = 0;
    function sample() {
      const row = document.querySelector('article[aria-label="你的消息"]');
      if (row && (row.querySelectorAll('.chat-file-tile').length !== 2 || !row.querySelector('.chat-file-mini img'))) missing++;
      frame = requestAnimationFrame(sample);
    }
    let frame = requestAnimationFrame(sample);
    return () => { cancelAnimationFrame(frame); return missing; };
  });
  const checkAttachments = async () => {
    const tiles = bubble.getByLabel('本条消息引用的文件').getByRole('listitem');
    await expect(tiles).toHaveCount(2);
    const image = tiles.first().locator('.chat-file-mini img');
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth', 96);
    await expect(tiles.last()).toContainText('说明.md');
  };
  try {
    await composer(page).fill('比较两个附件');
    await composer(page).press('Enter');
    await expect(bubble).toContainText('比较两个附件');
    await checkAttachments();
    await expect(bubble.locator('.chat-file-remove, .chat-file-actions')).toHaveCount(0);
    expect(app.sent).toHaveLength(0);
    send();
    await expect(page.getByLabel('可下载文件：result.txt')).toBeVisible();
    await checkAttachments();
    expect(await gaps.evaluate(stop => stop())).toBe(0);
  } finally { send(); load(); }
  await expect(bubble).toHaveCount(1);
  expect(app.sent).toHaveLength(1);
});

test('mixed clipboard image and documents remain in order in one message, then save or reuse without resending bytes', async ({ page }, info) => {
  const app = await filesApi(page);
  const heading = '请比较截图和交互规范，结合评审笔记与编译配置，列出待修正的细节。';
  const bounds = (await page.locator('.empty-state').boundingBox())!;
  const screenshot = await page.screenshot({ clip: { x: bounds.x - 15, y: bounds.y + 74, width: 438, height: 438 } });
  const doc = await page.context().newPage();
  await doc.setContent('<style>body{padding:36px;font:18px sans-serif}h1{border-top:5px solid #21616a;padding-top:20px;color:#21616a}p{line-height:2}</style><h1>01 / 交互规范</h1><p>附件按加入顺序展示，支持图片、文档和代码混排。<br/>查看时可通过方向键切换，关闭后光标回到原位。</p><h2>输入框</h2><p>支持选择文件、拖入和粘贴截图。<br/>发送前可移除单个附件。</p>');
  const pdf = await doc.pdf({ format: 'A4' });
  await doc.close();
  await composer(page).focus();
  await composer(page).evaluate((element, { bytes, text }) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '首页截图.png', { type: 'image/png' }));
    data.setData('text/plain', text);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { bytes: screenshot.toString('base64'), text: heading });
  await expect(composer(page)).toHaveValue(heading);
  await page.getByLabel('选择附件', { exact: true }).setInputFiles([
    { name: '评审笔记.md', mimeType: 'text/markdown', buffer: Buffer.from('# 附件交互评审记录\n\n## 待确认事项\n\n- 保留混排顺序\n- 跨会话引用\n- 上传失败与重试\n\n## 讨论结论\n\n截图与文档放在同一条消息中，上传后无需重新排序。') },
    { name: '交互规范.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'tsconfig.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true, noUncheckedIndexedAccess: true, esModuleInterop: true, skipLibCheck: true }, include: ['src', 'tests'] }, null, 2)) },
  ]);
  const strip = page.getByRole('list', { name: '消息附件' });
  await expect(strip.locator('.chat-file-open:enabled')).toHaveCount(4);
  await expect(strip.locator('.chat-file-mini > img')).toHaveCount(2);
  await expect(strip.locator('.chat-file-mini > pre')).toContainText('compilerOptions');
  await expect(strip.locator('.chat-file-mini h1')).toContainText('附件交互评审记录');
  await expect(strip.locator('.chat-file-cover').first()).toHaveCSS('width', '120px');
  await strip.getByRole('button', { name: '预览 交互规范.pdf' }).click();
  await expect(page.getByRole('dialog', { name: '交互规范.pdf' })).toContainText('首页预览');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'tsconfig.json' })).toContainText('compilerOptions');
  await page.keyboard.press('Escape');
  await expect(strip.getByRole('button', { name: '预览 交互规范.pdf' })).toBeFocused();
  await page.reload();
  await expect(strip.locator('.chat-file-mini > img')).toHaveCount(2);
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await expect(page.getByLabel('当前对话文件列表').getByRole('listitem')).toHaveCount(0);
  expect(app.contents.size).toBe(0);
  await page.screenshot({ path: info.outputPath('draft-mixed.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const bubble = page.getByRole('article', { name: '你的消息' });
  await expect(bubble).toContainText(heading);
  await expect(bubble.locator('.chat-file-mini > img')).toHaveCount(2);
  await expect(bubble.getByRole('button', { name: /^移除/ })).toHaveCount(0);
  expect(await bubble.locator('.chat-file-open').evaluateAll(els => els.map(el => el.getAttribute('aria-label')))).toEqual(['预览 首页截图.png', '预览 评审笔记.md', '预览 交互规范.pdf', '预览 tsconfig.json']);
  await expect(page.getByLabel('当前对话文件列表').getByRole('listitem')).toHaveCount(5);
  await page.screenshot({ path: info.outputPath('sent-mixed.png'), animations: 'disabled' });
  await bubble.getByRole('button', { name: '评审笔记.md 更多操作' }).click();
  await page.getByRole('button', { name: '添加到聊天', exact: true }).click();
  await expect(strip.getByRole('button', { name: '预览 评审笔记.md' })).toBeEnabled();
  await strip.getByRole('button', { name: '移除 评审笔记.md' }).click();
  expect(app.deletes).toHaveLength(0);
  expect(app.transfers).toHaveLength(4);
  await bubble.getByRole('button', { name: '评审笔记.md 更多操作' }).click();
  await page.getByRole('button', { name: '保存到当前项目' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已保存到项目' })).toContainText('评审笔记.md');
  await page.getByRole('button', { name: '查看', exact: true }).click();
  await expect(page.getByRole('region', { name: '评审笔记.md 预览' })).toContainText('附件交互评审记录');
  await page.getByRole('button', { name: /会话 B/ }).click();
  await expect(page.getByText('发送的附件和 Agent 交付的文件会出现在这里')).toBeVisible();
  await expect(page.getByLabel('当前对话文件列表').getByRole('listitem')).toHaveCount(0);
  expect([...app.contents.keys()]).toEqual(['w1/评审笔记.md']);
});

for (const status of ['failed', 'cancelled'] as const) test(`saved message with ${status} reply keeps its attachment without restoring the upload ID`, async ({ page }) => {
  const app = await filesApi(page);
  app.controls.replyStatus = status;
  await attach(page);
  await ready(page);
  await composer(page).fill('核对附件');
  await composer(page).press('Enter');
  await expect(page.getByRole('article', { name: '你的消息' }).getByRole('button', { name: '预览 数据.csv' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('article', { name: '你的消息' }).getByRole('button', { name: '预览 数据.csv' })).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await expect(page.getByLabel('消息附件')).toHaveCount(0);
  await page.getByRole('button', { name: '数据.csv 更多操作' }).click();
  await page.getByRole('button', { name: '添加到聊天', exact: true }).click();
  await ready(page);
  await composer(page).fill('重新核对');
  await composer(page).press('Enter');
  await expect.poll(() => app.sent.length).toBe(2);
  expect(app.sent[1]?.attachments).toEqual([{ inputId: 'u0' }]);
});

test('attachment overflow expands when adding files, preserves order and falls back safely for malformed content', async ({ page }) => {
  await filesApi(page);
  const files = Array.from({ length: 6 }, (_, index) => file('文件' + index + '.txt'));
  files[4] = file('损坏.png');
  files[5] = file('无法显示.pdf');
  await page.getByLabel('选择附件', { exact: true }).setInputFiles(files);
  const list = page.getByLabel('消息附件');
  await expect(list.locator('.chat-file-open:enabled')).toHaveCount(6);
  await list.getByRole('button', { name: '收起' }).click();
  await expect(list.locator('.chat-file-tile')).toHaveCount(4);
  await list.getByRole('button', { name: '+2', exact: true }).click();
  await list.getByRole('button', { name: '预览 损坏.png' }).click();
  await expect(page.getByRole('dialog', { name: '损坏.png' })).toContainText('暂不支持在线预览');
  await page.keyboard.press('Escape');
  await composer(page).fill('有几份文件？');
  await composer(page).press('Enter');
  const sent = page.getByLabel('本条消息引用的文件');
  await expect(sent.locator('.chat-file-tile')).toHaveCount(4);
  await sent.getByRole('button', { name: '+2', exact: true }).click();
  await expect(sent.locator('.chat-file-caption')).toHaveText(files.map(item => item.name));
  await expect(sent.locator('.chat-file-mini > img')).toHaveCount(0);
  await page.setViewportSize({ width: 1120, height: 860 });
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await expect(sent.locator('.chat-file-tile')).toHaveCount(6);
  await expect.poll(() => sent.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('expired draft and ambiguous removal block send without clearing the typed text', async ({ page }) => {
  const app = await filesApi(page);
  await attach(page);
  await ready(page);
  await composer(page).fill('核对草稿');
  app.uploads.get('u0')!.expiresAt = new Date(Date.now() - 10).toISOString();
  await page.reload();
  await expect(page.getByLabel('消息附件')).toContainText('附件已过期，请重新添加');
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
  await page.route('**/uploads/u0', route => route.fulfill({ status: 503, body: '{}' }), { times: 1 });
  await page.getByRole('button', { name: '移除 数据.csv' }).click();
  await expect(page.getByLabel('消息附件')).toContainText('移除未确认');
  await page.getByRole('button', { name: '重新核对', exact: true }).click();
  await expect(page.getByLabel('消息附件')).toHaveCount(0);
  await expect(composer(page)).toHaveValue('核对草稿');
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled();
  expect(app.sent).toHaveLength(0);
});
