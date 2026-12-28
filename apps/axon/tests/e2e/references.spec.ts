import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { createApp } from '../../src/server/app.js';
import { SessionService } from '../../src/session/session-service.js';
import { fakeRuntime, testConfig } from '../pi/fake-runtime.js';

// Browser -> actual local API -> Pi; the provider is deterministic, not live acceptance.
// Reference assertions count Agent calls; no-tool input predictions have their own suite.
async function setup(page: Page, maxAttachments = 20, reply: Parameters<typeof fakeRuntime>[1] = () => ({ text: '本轮处理完成' })) {
  const dir = await mkdtemp(join(tmpdir(), 'axon-web-references-'));
  const roles = join(dir, 'roles'); await cp('fixtures/agents', roles, { recursive: true });
  const config = testConfig(dir, { agentRolesDir: roles, fileLimits: { maxFileBytes: 1024 * 1024, maxAttachments }, seatId: 'test-seat', testSeats: [{ id: 'test-seat', name: '席位 A' }, { id: 'seat-b', name: '席位 B' }] });
  const fake = await fakeRuntime(config, reply);
  const lab = await SessionService.create(config, fake.runtime);
  const app = await createApp(lab);
  const controls = { delayCreate: 0, delayReply: 0 };
  const messages: Record<string, unknown>[] = [];
  const paths: string[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname + url.search; paths.push(path);
    if (request.method() === 'POST' && url.pathname.endsWith('/messages')) messages.push(request.postDataJSON());
    const response = await app.inject({ method: request.method() as 'GET' | 'POST' | 'PUT' | 'DELETE', url: path, headers: { host: '127.0.0.1', ...(request.headers()['content-type'] ? { 'content-type': request.headers()['content-type'] } : {}) }, ...(request.postDataBuffer() ? { payload: request.postDataBuffer()! } : {}) });
    if (request.method() === 'POST' && url.pathname.endsWith('/messages') && controls.delayReply) await new Promise(resolve => setTimeout(resolve, controls.delayReply));
    if (request.method() === 'POST' && url.pathname.endsWith('/sessions') && controls.delayCreate) await new Promise(resolve => setTimeout(resolve, controls.delayCreate));
    await route.fulfill({ status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])), body: response.rawPayload });
  });
  const workspace = lab.workspaces.get();
  const files = lab.files.filesDirectory(workspace.id);
  await mkdir(join(files, 'plans'));
  await writeFile(join(files, 'plans', '方案.md'), '# 方案');
  await writeFile(join(files, '任务书.md'), '# 任务');
  await Promise.all(Array.from({ length: 22 }, (_, index) => writeFile(join(files, `资料${String(index).padStart(2, '0')}.txt`), '资料')));
  return { lab, workspace, files, roles, controls, messages, paths, get calls() { return fake.calls.filter(call => Boolean(call.context.tools?.length)); }, close: async () => { await page.goto('about:blank'); await page.unrouteAll({ behavior: 'wait' }); await app.close(); await rm(dir, { recursive: true, force: true }); } };
}
const visible = (page: Page) => page.locator('[data-seat]:visible');
const input = (page: Page) => visible(page).getByRole('textbox', { name: '发送消息' });
const picks = (page: Page) => visible(page).getByLabel('本轮选择');
async function menu(page: Page, name: string) {
  await visible(page).getByRole('button', { name: '添加文件或能力' }).click();
  await visible(page).getByRole('button', { name, exact: true }).click();
}
async function selectSkill(page: Page, name = 'synthesis') {
  await menu(page, '使用 Skill'); await visible(page).getByRole('option', { name: new RegExp(name === 'synthesis' ? '资料综合写作' : '结果检查') }).click();
}
async function selectAgent(page: Page, name = 'analyst') {
  await menu(page, '选择子专家');
  await visible(page).getByRole('option', { name: new RegExp(name) }).click();
  await visible(page).getByRole('button', {name:'完成选择'}).click();
}
async function seat(page: Page, id: string) {
  await visible(page).getByRole('combobox', { name: '测试席位' }).selectOption(id);
  await expect(visible(page)).toHaveAttribute('data-seat', id);
}

test('typed references select using keyboard, preserve prose, show historical Skill and do not call model before send', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/');
    await expect(input(page)).toBeEnabled();
    await input(page).pressSequentially('请处理 @plans/');
    await visible(page).getByRole('button', {name:'项目文件或文件夹'}).click();
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible();
    await input(page).press('Enter');
    await expect(input(page)).toHaveValue('请处理 ');
    await expect(visible(page).getByLabel('消息附件')).toContainText('方案.md');
    await input(page).pressSequentially('/syn');
    await expect(visible(page).getByRole('option', { name: /资料综合写作/ })).toBeVisible();
    await input(page).press('ArrowDown'); await input(page).press('Enter');
    await expect(picks(page)).toContainText('资料综合写作');
    await expect(input(page)).toHaveValue('请处理 ');
    await input(page).pressSequentially('@analyst');
    await expect(visible(page).getByRole('option', { name: /analyst/ })).toBeVisible();
    await input(page).press('Enter');
    await expect(picks(page)).toContainText('analyst');
    expect(env.messages).toHaveLength(0); expect(env.calls).toHaveLength(0);
    await page.screenshot({ path: test.info().outputPath('composer-selected-desktop.png') });
    await picks(page).getByTitle('查看 Skill 内容').click();
    await expect(page.getByRole('dialog')).toContainText('区分资料事实');
    await page.getByRole('dialog').getByRole('button', { name: '关闭面板' }).click();
    expect(env.calls).toHaveLength(0);
    await input(page).press('Enter');
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('本轮处理完成');
    expect(env.messages).toHaveLength(1);
    expect(env.messages[0]).toMatchObject({ text: '请处理', attachments: [{ path: 'plans/方案.md', hash: expect.any(String) }], skill: { id: 'synthesis' }, agents: [{ name: 'analyst' }] });
    expect(env.messages[0]?.skill).not.toHaveProperty('content');
    await expect(picks(page)).toHaveCount(0);
    await expect(visible(page).getByLabel('本条消息使用的能力')).toContainText('analyst');
    await page.reload();
    await visible(page).getByRole('button', { name: 'Skill · 资料综合写作', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '本次使用的 Skill · 资料综合写作' })).toContainText('区分资料事实');
    expect(env.calls).toHaveLength(1);
  } finally { await env.close(); }
});

test('a changed project reference needs explicit selection before resending', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/');
    await menu(page, '引用文件');
    await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('任务书');
    await visible(page).getByRole('option', { name: /任务书.md/ }).click();
    const files = visible(page).getByLabel('消息附件');
    await expect(files.getByRole('button', { name: '预览 任务书.md' })).toBeEnabled();
    await input(page).fill('请核实这份任务书');
    await writeFile(join(env.files, '任务书.md'), '# 修订版');
    await input(page).press('Enter');
    await expect(files).toContainText('项目文件已变化，请重新选择。');
    await expect(visible(page).getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
    await expect(input(page)).toHaveValue('请核实这份任务书');
    expect(env.calls).toHaveLength(0);
    await page.reload();
    await expect(files).toContainText('项目文件已变化，请重新选择。');
    await expect(files.getByRole('button', { name: '移除 任务书.md' })).toBeEnabled();
    await menu(page, '引用文件');
    await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('任务书');
    await visible(page).getByRole('option', { name: /任务书.md/ }).click();
    await expect(files.locator('.chat-file-tile')).toHaveCount(1);
    await expect(files.locator('h1')).toHaveText('修订版');
    await input(page).press('Enter');
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('本轮处理完成');
    expect(env.calls).toHaveLength(1);
    expect(env.messages[1]?.attachments).not.toEqual(env.messages[0]?.attachments);
  } finally { await env.close(); }
});

test('IME, Escape, outside click and pasted paths remain plain text; menu allows replacement and removal', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/');
    await input(page).fill('联系 a@example.com /plans/方案.md');
    await expect(visible(page).getByLabel('选择引用')).toHaveCount(0);
    await input(page).fill(''); await input(page).pressSequentially('/');
    await expect(visible(page).getByRole('option', { name: /结果检查/ })).toBeVisible();
    await input(page).dispatchEvent('compositionstart');
    await input(page).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 });
    expect(env.calls).toHaveLength(0); await expect(picks(page)).toHaveCount(0);
    await input(page).dispatchEvent('compositionend'); await input(page).press('Escape');
    await expect(input(page)).toHaveValue('/');
    await input(page).fill(''); await input(page).pressSequentially('@');
    await expect(visible(page).getByLabel('选择引用')).toBeVisible();
    await visible(page).locator('header').first().click({ position: {x:4,y:4} });
    await expect(input(page)).toHaveValue('@'); await expect(visible(page).getByLabel('选择引用')).toHaveCount(0);
    await input(page).fill(''); await selectSkill(page); await selectSkill(page, 'review');
    await expect(picks(page)).toContainText('结果检查'); await expect(picks(page)).not.toContainText('资料综合写作');
    await selectAgent(page); await selectAgent(page, 'reviewer');
    await expect(picks(page)).toContainText('reviewer'); await expect(picks(page)).toContainText('analyst');
    await expect(visible(page).getByRole('button', { name: '发送消息', exact: true })).toBeDisabled();
    await picks(page).getByRole('button', { name: '移除 Skill' }).click(); await picks(page).getByRole('button', { name: '移除子专家：analyst' }).click();
    await picks(page).getByRole('button', { name: '移除子专家：reviewer' }).click();
    await expect(picks(page)).toHaveCount(0); expect(env.calls).toHaveLength(0);
  } finally { await env.close(); }
});

test('file picker browses directories and pagination, shares upload count and deduplicates the same ordinary path', async ({ page }) => {
  const env = await setup(page, 2);
  try {
    await page.goto('/'); await menu(page, '引用文件');
    await expect(visible(page).getByRole('button', { name: '下一页', exact: true })).toBeEnabled();
    await visible(page).getByRole('button', { name: '下一页', exact: true }).click();
    await expect(visible(page).getByRole('option', { name: /资料21.txt/ })).toBeVisible();
    await visible(page).getByRole('button', { name: '上一页', exact: true }).click();
    await visible(page).getByRole('option', { name: /^plans / }).click();
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible();
    await visible(page).getByRole('button', { name: '上一级' }).click();
    await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('任务书');
    await visible(page).getByRole('option', { name: /任务书.md/ }).click();
    await menu(page, '引用文件'); await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('任务书'); await visible(page).getByRole('option', { name: /任务书.md/ }).click();
    await expect(visible(page).getByLabel('消息附件').locator('li')).toHaveCount(1);
    await visible(page).getByLabel('选择附件').setInputFiles({ name: '上传.md', mimeType: 'text/markdown', buffer: Buffer.from('# 上传文件') });
    await expect(visible(page).getByLabel('消息附件')).toContainText('上传.md');
    await expect(visible(page).getByText('上传中', { exact: false })).toHaveCount(0);
    await menu(page, '引用文件'); await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('上传'); await expect(visible(page).getByText('没有匹配项')).toBeVisible(); await visible(page).getByRole('button', { name: '关闭选择' }).click();
    await expect(visible(page).getByLabel('消息附件').locator('li')).toHaveCount(2);
    await menu(page, '引用文件'); await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('资料00'); await visible(page).getByRole('option', { name: /资料00.txt/ }).click();
    await expect(visible(page).getByText('每条消息最多关联 2 个文件。')).toBeVisible();
    await expect(visible(page).getByLabel('消息附件').locator('li')).toHaveCount(2);
    expect(env.calls).toHaveLength(0);
  } finally { await env.close(); }
});

test('seat-scoped drafts survive refresh and first creation migrates selections once', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession(undefined, 'seat-b');
    await page.goto('/'); await selectSkill(page); await input(page).fill('A 的任务');
    await seat(page, 'seat-b');
    await expect(picks(page)).toHaveCount(0); await expect(input(page)).toHaveValue('');
    await selectAgent(page, 'reviewer'); await input(page).fill('B 的草稿');
    await page.reload(); await expect(input(page)).toHaveValue('B 的草稿'); await expect(picks(page)).toContainText('reviewer');
    await seat(page, 'test-seat'); await expect(input(page)).toHaveValue('A 的任务'); await expect(picks(page)).toContainText('资料综合写作');
    env.controls.delayCreate = 700;
    await visible(page).getByRole('button', { name: '发送消息', exact: true }).click();
    await input(page).fill('下一轮草稿');
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('本轮处理完成');
    await expect(input(page)).toHaveValue('下一轮草稿');
    await selectAgent(page);
    await expect(picks(page)).toContainText('analyst'); await expect(picks(page)).not.toContainText('资料综合写作');
    expect(env.messages[0]).toHaveProperty('skill'); expect(env.messages[0]).not.toHaveProperty('agents');
    await page.reload(); await expect(picks(page)).toContainText('analyst'); await expect(input(page)).toHaveValue('下一轮草稿');
    await visible(page).locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 默认工作区 中新建对话' }) }).hover(); await visible(page).getByRole('button', { name: '在项目 默认工作区 中新建对话' }).click();
    await expect(picks(page)).toHaveCount(0); await expect(input(page)).toHaveValue('');
    expect(env.paths.filter(path => path.endsWith('/delegatable-agents')).every(path => path.startsWith('/api/test-seats/'))).toBe(true);
  } finally { await env.close(); }
});

test('375px picker and Skill dialog remain contained with keyboard focus', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.setViewportSize({ width: 375, height: 812 }); await page.goto('/');
    await menu(page, '使用 Skill');
    await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('review');
    await expect(visible(page).getByRole('option', { name: /结果检查/ })).toBeVisible();
    await visible(page).getByRole('textbox', { name: '筛选引用' }).press('Enter');
    await expect(input(page)).toBeFocused();
    await picks(page).getByTitle('查看 Skill 内容').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picks(page).getByTitle('查看 Skill 内容')).toBeFocused();
    await input(page).pressSequentially('@');
    await expect(visible(page).getByRole('listbox', { name: '可选子专家' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('references-mobile.png') });
    expect(env.calls).toHaveLength(0);
  } finally { await env.close(); }
});


test('changed selection fails before model work and preserves all inputs until explicit correction', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/'); await selectSkill(page); await selectAgent(page);
    await input(page).pressSequentially('检查资料 @plans/');
    await visible(page).getByRole('button', { name: '项目文件或文件夹' }).click();
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible(); await input(page).press('Enter');
    await appendFile(join(env.roles, 'analyst.md'), '\n增加一条分析约定。\n');
    await visible(page).getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(visible(page).getByRole('alert')).toContainText('重新选择');
    await expect(input(page)).toHaveValue('检查资料');
    await expect(picks(page)).toContainText('资料综合写作'); await expect(picks(page)).toContainText('analyst');
    await expect(visible(page).getByLabel('消息附件')).toContainText('方案.md');
    expect(env.calls).toHaveLength(0); expect(env.messages).toHaveLength(1);
    await selectAgent(page);
    expect(env.calls).toHaveLength(0);
    await visible(page).getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('本轮处理完成');
    expect(env.calls).toHaveLength(1); expect(env.messages).toHaveLength(2);
    expect(env.messages[0]?.agents).not.toEqual(env.messages[1]?.agents);
  } finally { await env.close(); }
});


test('workspace navigation preserves separate drafts and dismisses stale pickers without selecting late results', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/'); await selectSkill(page); await input(page).fill('原项目草稿');
    await visible(page).locator('.catalog-heading').hover();
    await visible(page).getByRole('button', { name: '新建项目', exact: true }).click();
    await page.getByRole('dialog').getByLabel('项目名称').fill('另一个项目');
    await page.getByRole('dialog').getByRole('button', { name: '创建项目' }).click();
    await expect(input(page)).toHaveValue(''); await expect(picks(page)).toHaveCount(0);
    await selectSkill(page,'review'); await input(page).fill('另一个项目草稿');
    await menu(page, '引用文件');
    await visible(page).getByRole('button', { name: '进入项目：默认工作区' }).click();
    await expect(input(page)).toHaveValue('原项目草稿'); await expect(picks(page)).toContainText('资料综合写作');
    await expect(visible(page).getByLabel('选择引用')).toHaveCount(0);
    await page.waitForTimeout(500);
    await visible(page).getByRole('button', { name: '进入项目：另一个项目' }).click();
    await expect(input(page)).toHaveValue('另一个项目草稿'); await expect(picks(page)).toContainText('结果检查');
    await expect(visible(page).getByLabel('选择引用')).toHaveCount(0);
    expect(env.calls).toHaveLength(0);
    await visible(page).getByRole('button', { name: '添加文件或能力' }).click();
    await expect(visible(page).getByRole('button', {name:'选择子专家'})).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('references-desktop.png') });
  } finally { await env.close(); }
});


test('Chinese composition filters the browsed directory and caret movement abandons the trigger safely', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/'); await expect(input(page)).toBeEnabled(); await input(page).pressSequentially('请查看 @pla');
    await visible(page).getByRole('button', { name: '项目文件或文件夹' }).click();
    await visible(page).getByRole('option', { name: /^plans / }).click();
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible();
    await expect(input(page)).toHaveValue('请查看 @plans/');
    await input(page).dispatchEvent('compositionstart');
    await input(page).fill('请查看 @plans/方');
    await input(page).fill('请查看 @plans/方案');
    await input(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
    await expect(visible(page).getByLabel('消息附件').locator('li')).toHaveCount(0); expect(env.calls).toHaveLength(0);
    await input(page).dispatchEvent('compositionend');
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible();
    await expect(visible(page).getByRole('listbox')).toContainText('plans/方案.md');
    await input(page).press('Enter');
    await expect(input(page)).toHaveValue('请查看 '); await expect(visible(page).getByLabel('消息附件')).toContainText('方案.md');
    await input(page).pressSequentially('@plans/');
    await visible(page).getByRole('button', { name: '项目文件或文件夹' }).click();
    await expect(visible(page).getByRole('option', { name: /方案.md/ })).toBeVisible();
    await visible(page).getByRole('button', { name: '上一级' }).click();
    await expect(input(page)).toHaveValue('请查看 @');
    await input(page).press('Escape'); await input(page).fill('请查看 ');
    await input(page).pressSequentially('@analyst');
    await expect(visible(page).getByRole('option', { name: /analyst/ })).toBeVisible();
    await input(page).press('Home');
    await expect(visible(page).getByLabel('选择引用')).toHaveCount(0);
    await expect(input(page)).toHaveValue('请查看 @analyst'); await expect(picks(page)).toHaveCount(0);
    expect(env.calls).toHaveLength(0);
  } finally { await env.close(); }
});

for (const newerText of ['新的目标', '原始目标']) test(`busy input keeps text editable and defers selection changes until failure settles (${newerText})`, async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/'); await selectSkill(page, 'review'); await selectAgent(page); await input(page).fill('原始目标');
    await appendFile(join(env.roles, 'analyst.md'), '\n角色已变更。\n');
    env.controls.delayReply = 1200;
    await visible(page).getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => env.messages.length).toBe(1);
    await expect(visible(page).getByRole('button', { name: '添加文件或能力' })).toBeDisabled();
    await input(page).fill(newerText);
    await expect(visible(page).getByRole('alert')).toContainText('重新选择');
    // Rich choices are editable again after settlement. Explicitly replace any recovered original choices.
    await selectSkill(page);
    const removeAgent = visible(page).getByRole('button', { name: '移除子专家：analyst', exact: true });
    if (await removeAgent.count()) await removeAgent.click();
    await expect(input(page)).toHaveValue(newerText); await expect(picks(page)).toContainText('资料综合写作'); await expect(picks(page)).not.toContainText('analyst');
    await page.reload();
    await expect(input(page)).toHaveValue(newerText); await expect(picks(page)).toContainText('资料综合写作');
    await visible(page).getByRole('button', { name: '恢复刚才发送的内容' }).click();
    await expect(input(page)).toHaveValue('原始目标'); await expect(picks(page)).toContainText('结果检查'); await expect(picks(page)).toContainText('analyst'); await expect(picks(page)).not.toContainText('资料综合写作');
    expect(env.calls).toHaveLength(0); expect(env.messages).toHaveLength(1);
  } finally { await env.close(); }
});

for (const width of [1440, 1024]) test(`session expert mentions and toolbar share the signed selection at desktop width ${width}`, async ({ page }) => {
  const env = await setup(page);
  try {
    const expert = await env.lab.capabilities.registerExpert({
      expertId:'document-checker', releaseVersion:'1.0.0', name:'文档校核专家', description:'核对引用页码与资料出处', instructions:'核对指定文件。',
      skills:[], modes:['delegated'], selectable:false, system:false, allowedTools:['source_read'],
    });
    const session = await env.lab.createSession();
    await page.setViewportSize({width,height:900});
    await page.goto('/');
    await expect(input(page)).toBeEditable();
    const apiPath = '/sessions/' + session.id + '/delegatable-agents';
    await expect.poll(() => env.paths.some(path => path.endsWith(apiPath))).toBe(true);

    await input(page).pressSequentially('contact a@b.com');
    await expect(visible(page).getByRole('listbox', { name:'可选子专家' })).toHaveCount(0);
    await input(page).fill('');
    await input(page).pressSequentially('核对资料 @');
    const list = visible(page).getByRole('listbox', { name: '可选子专家' });
    const options = list.getByRole('option');
    const document = list.getByRole('option', { name: /文档校核专家/ });
    await expect(options.nth(1)).toBeVisible();
    await input(page).press('ArrowDown');
    await expect(input(page)).toHaveAttribute('aria-activedescendant', (await options.nth(1).getAttribute('id'))!);
    await input(page).press('ArrowUp');
    await expect(input(page)).toHaveAttribute('aria-activedescendant', (await options.first().getAttribute('id'))!);
    await input(page).pressSequentially('页码');
    await expect(options).toHaveCount(1);
    await expect(document).toBeVisible();
    await expect(input(page)).toBeFocused();
    await input(page).press('Enter');
    await expect(input(page)).toHaveValue('核对资料 ');
    await expect(picks(page)).toContainText('文档校核专家');

    await menu(page,'选择子专家');
    await expect(document).toHaveAttribute('aria-selected','true');
    await list.getByRole('option',{name:/reviewer/}).click();
    await expect(list.getByRole('option',{name:/reviewer/})).toHaveAttribute('aria-selected','true');
    const bounds = await list.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
    await visible(page).getByRole('button',{name:'完成选择'}).click();
    await expect(input(page)).toBeFocused();
    await picks(page).getByRole('button',{name:'移除子专家：文档校核专家'}).click();
    await expect(input(page)).toBeFocused();
    await menu(page,'选择子专家');
    await expect(document).toHaveAttribute('aria-selected','false');
    await visible(page).getByRole('button',{name:'完成选择'}).click();
    await input(page).pressSequentially('@文档校核');
    await expect(document).toBeVisible();
    await input(page).press('Escape');
    await expect(list).toHaveCount(0);
    await input(page).fill('核对资料 ');
    await input(page).pressSequentially('@document-checker');
    await document.click();
    await expect(input(page)).toBeFocused();
    await page.reload();
    await expect(picks(page)).toContainText('文档校核专家');
    await expect(picks(page)).toContainText('reviewer');
    await expect(input(page)).toHaveValue('核对资料 ');
    expect(env.calls).toHaveLength(0); expect(env.messages).toHaveLength(0);
    const directory = await env.lab.delegatableAgents(session.id, 'test-seat', 'seat:test-seat');
    const reviewer = directory.find(item => item.expertId === 'role-reviewer')!;
    await expect(visible(page).getByRole('button', {name: '发送消息', exact: true})).toBeEnabled();
    await input(page).press('Enter');
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('本轮处理完成');
    expect(env.messages).toHaveLength(1);
    expect(env.messages[0].agents).toEqual([
      {name:reviewer.agent.name,hash:reviewer.agent.hash}, {name:expert.expertId,hash:expert.digest},
    ]);
    expect(env.messages[0]).not.toHaveProperty('agent');
    expect(env.calls).toHaveLength(1);
  } finally { await env.close(); }
});

test('switching to a session without delegation hides the picker and ignores a late directory response', async ({ page }) => {
  const env = await setup(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const restricted = await env.lab.capabilities.registerExpert({
      expertId:'read-only-editor', releaseVersion:'1.0.0', name:'资料编辑', description:'只读取资料', instructions:'阅读资料。',
      skills:[], modes:['interactive'], selectable:true, system:false, allowedTools:['source_list'],
    });
    const closed = await env.lab.createSession(undefined, 'test-seat', undefined, undefined, undefined,
      {expertRef:{expertId:restricted.expertId,revisionId:restricted.revisionId},expectedDigest:restricted.digest});
    await env.lab.start(closed.id, '只读资料会话').run(() => {});
    const open = await env.lab.createSession();
    await env.lab.start(open.id, '可委派会话').run(() => {});
    let pending = false;
    await page.route('**/sessions/' + open.id + '/delegatable-agents', async route => {
      pending = true; await gate; await route.fallback();
    });
    await page.goto('/');
    await expect.poll(() => pending).toBe(true);
    await visible(page).getByRole('button',{name:'只读资料会话',exact:true}).click();
    await expect.poll(() => env.paths.some(path => path.endsWith('/' + closed.id + '/delegatable-agents'))).toBe(true);
    const delayedResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/' + open.id + '/delegatable-agents'));
    release();
    await (await delayedResponse).finished();
    await visible(page).getByRole('button',{name:'添加文件或能力'}).click();
    await expect(visible(page).getByRole('button',{name:'选择子专家',exact:true})).toHaveCount(0);
    await page.keyboard.press('Escape');
    await input(page).pressSequentially('@analyst');
    await expect(visible(page).getByRole('listbox')).toHaveCount(0);
    await expect(input(page)).toHaveValue('@analyst');
    expect(env.messages).toHaveLength(0);
  } finally { release(); await env.close(); }
});

test('consecutive parallel tool-only assistant turns retain separate child groups after reload', async ({ page }) => {
  let batch = 0;
  const env = await setup(page, 20, context => {
    if (!context.tools?.length || context.systemPrompt?.includes('你是子 Agent')) return { text: '资料已核对' };
    if (batch === 2) return { text: '两轮核对完毕' };
    batch++;
    return { tools: ['analyst', 'reviewer'].map(agent => ({
      name: 'subagent', arguments: { agent, task: '第' + batch + '轮核对' },
    })) };
  });
  try {
    const session = await env.lab.createSession();
    await page.goto('/');
    await input(page).fill('分两轮并行核对资料');
    await visible(page).getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(visible(page).getByLabel('Axon 的回复')).toContainText('两轮核对完毕');

    const snapshot = env.lab.get(session.id);
    const batches = snapshot.messages.flatMap(message => message.subagentToolCallIds ? [message.subagentToolCallIds] : []);
    expect(batches.map(calls => calls.length)).toEqual([2, 2]);
    const byCall = new Map(snapshot.subagents?.map(child => [child.toolCallId, child]));
    expect(new Set(batches.flat()).size).toBe(4);
    for (const [index, calls] of batches.entries()) {
      expect(calls.map(id => byCall.get(id)?.task)).toEqual(Array(2).fill('第' + (index + 1) + '轮核对'));
    }
    const checkGroups = async () => {
      const groups = visible(page).locator('.subagent-group');
      await expect(groups).toHaveCount(2);
      for (const [index, calls] of batches.entries()) {
        const children = groups.nth(index).locator('[data-subagent-id]');
        await expect(children).toHaveCount(2);
        for (const [position, id] of calls.entries()) {
          await expect(children.nth(position)).toHaveAttribute('data-subagent-id', byCall.get(id)!.subagentId);
        }
      }
    };
    await checkGroups();
    await page.reload();
    await checkGroups();
    expect(batch).toBe(2);
  } finally { await env.close(); }
});

test('chat draft, project reference, saved copy and reused input use their own scopes through the local API', async ({ page }) => {
  const env = await setup(page);
  try {
    await env.lab.createSession();
    await page.goto('/');
    await expect(input(page)).toBeEnabled();
    await visible(page).getByLabel('选择附件').setInputFiles({ name: '评审.md', mimeType: 'text/markdown', buffer: Buffer.from('# 评审材料') });
    const draft = visible(page).getByLabel('消息附件');
    await expect(draft.getByRole('button', { name: '预览 评审.md' })).toBeEnabled();
    await expect(readFile(join(env.files, '评审.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await page.reload();
    await expect(draft.locator('h1')).toHaveText('评审材料');
    await menu(page, '引用文件');
    await visible(page).getByRole('textbox', { name: '筛选引用' }).fill('任务书');
    await visible(page).getByRole('option', { name: /任务书.md/ }).click();
    await expect(draft.getByRole('button', { name: '预览 任务书.md' })).toBeEnabled();
    await input(page).fill('核对这两份材料');
    await input(page).press('Enter');
    const sent = visible(page).getByLabel('本条消息引用的文件').first();
    await expect(sent.locator('h1')).toHaveText(['评审材料', '任务']);
    const attachment = { uploadId: expect.any(String) };
    expect(env.messages[0]?.attachments).toEqual([attachment, { path: '任务书.md', hash: expect.any(String) }]);
    await expect(readFile(join(env.files, '评审.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await page.reload();
    await expect(sent.locator('h1')).toHaveText(['评审材料', '任务']);
    await sent.getByRole('button', { name: '评审.md 更多操作' }).click();
    await visible(page).getByRole('button', { name: '保存到当前项目' }).click();
    await expect(visible(page).getByText('已保存到项目 · 评审.md')).toBeVisible();
    await expect(readFile(join(env.files, '评审.md'), 'utf-8')).resolves.toBe('# 评审材料');
    await writeFile(join(env.files, '评审.md'), '项目已更改');
    await sent.getByRole('button', { name: '评审.md 更多操作' }).click();
    await visible(page).getByRole('button', { name: '保存到当前项目' }).click();
    await expect(visible(page).getByText('项目副本已修改')).toBeVisible();
    await visible(page).getByRole('button', { name: '另存一份' }).click();
    await expect(visible(page).getByText(/已保存到项目 · 评审 \(1\).md/)).toBeVisible();
    await expect(readFile(join(env.files, '评审.md'), 'utf-8')).resolves.toBe('项目已更改');
    await sent.getByRole('button', { name: '评审.md 更多操作' }).click();
    await visible(page).getByRole('button', { name: '添加到聊天' }).click();
    await expect(draft.locator('h1')).toHaveText('评审材料');
    await input(page).fill('再次核对原件');
    await input(page).press('Enter');
    await expect(visible(page).getByLabel('本条消息引用的文件')).toHaveCount(2);
    expect(env.messages[1]?.attachments).toEqual([{ inputId: (env.messages[0]?.attachments as { uploadId: string }[])[0]!.uploadId }]);
  } finally { await env.close(); }
});
