import { liveApi } from './live-api';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { migrateAdministratorAccounts } from '../../src/access/administrator-schema';
import { createApp } from '../../src/server/app';
import { DockerExecutionService, type DockerRunner } from '../../src/execution/docker';
import { SessionService } from '../../src/session/session-service';
import { fakeRuntime, testConfig, type Reply } from '../pi/fake-runtime';
import type { AuthoringProposal } from '../../src/contracts/authoring';

test.setTimeout(90000);
async function setup(page: Page, reply: Parameters<typeof fakeRuntime>[1] = () => ({ text: '已处理合成请求。' }), reference?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'axon-authoring-web-'));
  const db = await openDatabase(dir), access = new AccessStore(db);
  await access.saveAccount({ username: 'business', displayName: '业务', seatId: 'business', seatName: '业务席', password: 'test-password-123', createPublicTask: false, manageModelSettings: false });
  migrateAdministratorAccounts(db); const adminId = await access.saveAdministratorAccount({ username: 'admin', displayName: '系统管理员', password: 'test-password-123' }); db.close();
  const config = testConfig(dir, { publicOrigin: `http://127.0.0.1:${process.env.AXON_E2E_PORT || 5187}`, auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28800000 } });
  // Input suggestions use the same provider without authoring tools.
  let authoringCall = 0;
  const fake = await fakeRuntime(config, context => context.tools?.length ? reply(context, authoringCall++) : { text: '' });
  let mounted = '';
  const runner: DockerRunner = async args => {
    if (args[0] === 'run') mounted = args.find(arg => arg.startsWith('type=bind,src=') && arg.endsWith(',dst=/inputs,readonly'))!.slice('type=bind,src='.length, -',dst=/inputs,readonly'.length);
    const at = args.findIndex(arg => arg.endsWith('\nrun_mounted_operation()'));
    let stdout = Buffer.from(args[0] === 'info' ? 'linux' : '');
    if (at >= 0 && ['read', 'stat'].includes(args[at + 1]!)) {
      const path = args[at + 2]!;
      if (!reference || !/^\/inputs\/[\da-f-]+\/[^/]+$/.test(path) || !path.endsWith('/' + reference)) throw Error('Unexpected fixture read');
      const file = join(mounted, path.slice('/inputs/'.length));
      if (args[at + 1] === 'stat') {
        const info = await stat(file);
        stdout = Buffer.from(JSON.stringify({ directory: info.isDirectory(), mtimeMs: info.mtimeMs, size: info.size }));
      } else stdout = await readFile(file);
    }
    return { code: 0, stdout, stderr: Buffer.alloc(0) };
  };
  const lab = await SessionService.create(config, fake.runtime, reference ? new DockerExecutionService({ instanceId: dir }, runner) : undefined);
  const app = await createApp(lab, false, undefined, undefined, { runtimeFactory: async () => fake.runtime });
  const origin = await liveApi(app, config.publicOrigin!);
  const writes: Array<{ path: string; payload?: Record<string, unknown> }> = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() !== 'GET') writes.push({ path: url.pathname, ...(request.postData() && request.headers()['content-type']?.includes('json') ? { payload: JSON.parse(request.postData()!) } : {}) });
    await route.continue();
  });
  return { origin, lab, fake, adminId, writes, close: async () => { if (!page.isClosed()) { await page.goto('about:blank').catch(() => {}); await page.unrouteAll({ behavior: 'ignoreErrors' }); } await lab.close(); await app.close(); await rm(dir, { recursive: true, force: true }); } };
}
async function login(page: Page, origin: string) { await page.goto(origin); await page.getByLabel('席位', { exact: true }).selectOption({ label: '管理员席' }); await page.getByLabel('密码', { exact: true }).fill('test-password-123'); await page.getByRole('button', { name: '登录', exact: true }).click(); await expect(page.getByRole('heading', { name: '能力中心', exact: true })).toBeVisible({ timeout: 15000 }); }
async function personal(page: Page) {
  await page.getByRole('button', { name: '对话保存位置', exact: true }).click(); await page.getByRole('menuitem', { name: '新建个人空间', exact: true }).click();
  const space = page.getByRole('dialog', { name: '新建个人空间', exact: true });
  await space.getByLabel('空间名称', { exact: true }).fill('创作个人空间');
  await space.getByRole('button', { name: '创建并开始对话', exact: true }).click(); await expect(space).toBeHidden();
  await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeEnabled();
}
async function assisted(page: Page, kind: '专家' | '技能') {
  await page.getByRole('button', { name: `创建${kind}`, exact: true }).click();
  await page.getByRole('dialog', { name: `创建${kind}`, exact: true }).getByRole('button', { name: '辅助创建', exact: true }).click();
}
async function selectMethod(page: Page, id: string) {
  await page.getByRole('button', { name: '添加文件或能力', exact: true }).click(); await page.getByRole('button', { name: '使用 Skill', exact: true }).click();
  const option = page.getByRole('option').filter({ hasText: id });
  await expect(option.getByText('管理', { exact: true })).toBeVisible();
  await option.click();
}
async function send(page: Page, text: string) { const input = page.getByRole('textbox', { name: '发送消息', exact: true }); await input.fill(text); await input.press('Enter'); }
const method = '---\nname: meeting-outline\ndescription: 将会议材料整理为简明提纲\nmetadata:\n  retained: yes\n---\n\n先核对事实，再归纳行动。\n';
const proposeSkill = (): Reply => ({ tools: [{ name: 'capability_authoring_propose', arguments: { kind: 'skill', summary: '创建会议提纲方法。', files: [{ path: 'SKILL.md', content: method }] } }] });
function saveProposal(context: Parameters<Parameters<typeof fakeRuntime>[1]>[0]): Reply {
  const result = [...context.messages].reverse().find(message => message.role === 'toolResult' && message.toolName === 'capability_authoring_propose');
  if (!result || result.role !== 'toolResult') throw Error('Missing actual proposal result');
  const proposal = JSON.parse(result.content.filter(item => item.type === 'text').map(item => item.text).join('\n')) as AuthoringProposal;
  return { tools: [{ name: 'capability_authoring_save', arguments: { proposalId: proposal.proposalId } }] };
}

test('one create action chooses a method, opens the shared draft page and preserves unsent work', async ({ page }, info) => {
  const env = await setup(page);
  try {
    await login(page, env.origin); await page.getByRole('button', { name: '创建专家', exact: true }).click();
    const choice = page.getByRole('dialog', { name: '创建专家', exact: true });
    await expect(choice.getByRole('button', { name: '手动创建', exact: true })).toBeVisible();
    await expect(choice.getByRole('button', { name: '辅助创建', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
    expect(env.writes.filter(w => /\/api\/(tasks|sessions|admin\/capabilities)/.test(w.path))).toEqual([]); expect(env.fake.calls).toHaveLength(0);
    await assisted(page, '专家'); await expect(page.getByLabel('对话保存位置', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '查看 Skill：expert-manager', exact: true })).toBeVisible();
    await expect(page.getByLabel('创作方法', { exact: true })).toHaveCount(0); await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('请描述本次希望完成的目标。', { exact: true })).toHaveCount(0);
    const spaceTrigger = page.getByRole('button', { name: '对话保存位置', exact: true });
    await expect(page.locator('.new-chat-space').getByRole('button')).toHaveCount(1);
    await spaceTrigger.focus(); await page.keyboard.press('ArrowDown');
    const spaceMenu = page.getByRole('menu', { name: '选择空间', exact: true });
    await expect(spaceMenu.getByRole('menuitemradio')).toHaveCount(0); await expect(spaceMenu.getByRole('menuitem', { name: '新建任务空间', exact: true })).toHaveCount(0);
    await expect(spaceMenu.getByRole('menuitem', { name: '新建个人空间', exact: true })).toBeFocused(); await page.keyboard.press('Escape'); await expect(spaceTrigger).toBeFocused();
    await spaceTrigger.click(); await page.getByRole('heading', { name: '今天，我们一起处理什么？', exact: true }).click(); await expect(spaceMenu).toHaveCount(0);
    await spaceTrigger.focus(); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Tab'); await expect(spaceMenu).toHaveCount(0); await expect(spaceTrigger).not.toBeFocused();
    await spaceTrigger.click(); await page.getByRole('menuitem', { name: '新建个人空间', exact: true }).click(); await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(spaceTrigger).toBeFocused();
    expect(env.writes.filter(w => /\/api\/(tasks|sessions|admin\/capabilities)/.test(w.path))).toEqual([]); expect(env.fake.calls).toHaveLength(0);
    await page.getByRole('button', { name: '查看 Skill：expert-manager', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'Skill · expert-manager', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '移除 Skill', exact: true }).click();
    await page.getByRole('button', { name: '添加文件或能力', exact: true }).click();
    await page.getByRole('button', { name: '使用 Skill', exact: true }).click();
    await expect(page.getByRole('listbox', { name: '可选引用' })).toBeVisible();
    await expect(page.getByRole('option').filter({ hasText: 'skill-creator' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '能力中心', exact: true }).click(); await page.getByRole('tab', { name: '技能', exact: true }).click();
    await page.getByRole('button', { name: '创建技能', exact: true }).click(); await page.getByRole('dialog', { name: '创建技能', exact: true }).getByRole('button', { name: '手动创建', exact: true }).click();
    const manual = page.getByRole('dialog', { name: '创建技能', exact: true }); await manual.getByLabel('技能名称', { exact: true }).fill('manual-method'); await manual.getByLabel('技能简介', { exact: true }).fill('不依赖模型的手动方式'); await manual.getByRole('button', { name: '取消', exact: true }).click();
    expect(env.lab.skills.list().filter(s => !s.system)).toHaveLength(0); expect(env.fake.calls).toHaveLength(0);
    await assisted(page, '技能'); await personal(page);
    await expect(page.getByRole('button', { name: '查看 Skill：skill-creator', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '移除 Skill', exact: true }).click();
    await selectMethod(page, 'skill-creator');
    await spaceTrigger.click(); const currentSpaceItem = spaceMenu.getByRole('menuitemradio', { name: '创作个人空间', exact: true }); await expect(currentSpaceItem).toBeFocused();
    await page.keyboard.press('ArrowDown'); await expect(spaceMenu.getByRole('menuitem', { name: '新建个人空间', exact: true })).toBeFocused(); await page.keyboard.press('ArrowUp'); await expect(currentSpaceItem).toBeFocused();
    await page.keyboard.press('End'); await expect(spaceMenu.getByRole('menuitem', { name: '新建个人空间', exact: true })).toBeFocused(); await page.keyboard.press('Home'); await expect(currentSpaceItem).toBeFocused(); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '添加文件或能力', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择子专家', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(env.writes.filter(w => w.path === '/api/sessions')).toHaveLength(0); expect(env.fake.calls).toHaveLength(0);
    const url = page.url(); await page.getByRole('textbox', { name: '发送消息', exact: true }).fill('保留尚未发送的创作需求');
    await page.getByRole('button', { name: '能力中心', exact: true }).click(); await page.getByRole('button', { name: '创建专家', exact: true }).click();
    page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '辅助创建', exact: true }).click();
    await page.goto(url); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求');
    await expect(page.getByRole('button', { name: '查看 Skill：skill-creator', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '新建对话', exact: true }).click(); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求');
    const originalSpace = await page.locator('.new-chat-space-name').innerText();
    let releaseSpace!: () => void; const spaceReady = new Promise<void>(resolve => { releaseSpace = resolve; });
    const heldWorkspace = '**/api/tasks/*/workspace'; await page.route(heldWorkspace, async route => { await spaceReady; await route.fallback(); });
    try {
      const preparing = page.waitForRequest(request => request.method() === 'POST' && /\/api\/tasks\/[^/]+\/workspace$/.test(new URL(request.url()).pathname));
      await page.getByRole('button', { name: '对话保存位置', exact: true }).click(); await page.getByRole('menuitem', { name: '新建个人空间', exact: true }).click();
      const nextSpace = page.getByRole('dialog', { name: '新建个人空间', exact: true }); await nextSpace.getByLabel('空间名称', { exact: true }).fill('另一份创作草稿'); await nextSpace.getByRole('button', { name: '创建并开始对话', exact: true }).click(); await expect(nextSpace).toBeHidden(); await preparing;
      await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeDisabled(); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求');
      await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '添加文件或能力', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '移除 Skill', exact: true })).toBeDisabled();
      expect(env.writes.filter(w => w.path === '/api/sessions')).toHaveLength(0); expect(env.fake.calls).toHaveLength(0);
    } finally { releaseSpace(); await page.unroute(heldWorkspace); }
    await expect(page.locator('.new-chat-space-name')).not.toHaveText(originalSpace); await expect(page.getByLabel('对话保存位置', { exact: true })).toBeEnabled();
    const otherSpace = await page.locator('.new-chat-space-name').innerText();
    await page.getByRole('textbox', { name: '发送消息', exact: true }).fill('另一个空间的普通草稿'); await page.getByRole('button', { name: '移除 Skill', exact: true }).click();
    page.once('dialog', dialog => dialog.accept()); await page.getByLabel('对话保存位置', { exact: true }).click(); await page.getByRole('menuitemradio', { name: originalSpace, exact: true }).click();
    await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求'); await expect(page.getByRole('button', { name: '查看 Skill：skill-creator', exact: true })).toBeVisible();
    page.once('dialog', dialog => dialog.accept()); await page.getByLabel('对话保存位置', { exact: true }).click(); await page.getByRole('menuitemradio', { name: otherSpace, exact: true }).click();
    await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('另一个空间的普通草稿'); await expect(page.getByRole('button', { name: '移除 Skill', exact: true })).toHaveCount(0);
    page.once('dialog', dialog => dialog.accept()); await page.getByLabel('对话保存位置', { exact: true }).click(); await page.getByRole('menuitemradio', { name: originalSpace, exact: true }).click();
    expect(env.writes.filter(w => w.path === '/api/sessions')).toHaveLength(0); expect(env.fake.calls).toHaveLength(0);
    for (const width of [1060, 1440]) {
      await page.setViewportSize({ width, height: 960 }); await spaceTrigger.click();
      await expect(spaceMenu.getByRole('menuitemradio', { name: originalSpace, exact: true })).toHaveAttribute('aria-checked', 'true');
      await expect(spaceMenu.getByRole('separator')).toBeVisible(); await expect(spaceMenu.getByRole('menuitem', { name: '新建个人空间', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: info.outputPath(`grouping-personal-menu-${width}.png`) }); await page.keyboard.press('Escape');
    }
    let releaseMetadata!: () => void; const metadataReady = new Promise<void>(resolve => { releaseMetadata = resolve; });
    const heldMetadata = '**/api/admin/capabilities/authoring-skills'; await page.route(heldMetadata, async route => { await metadataReady; await route.fallback(); });
    try {
      await page.reload(); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求');
      await page.getByRole('button', { name: '能力中心', exact: true }).click();
      const reading = page.waitForRequest(request => new URL(request.url()).pathname === '/api/admin/capabilities/authoring-skills');
      page.once('dialog', dialog => dialog.accept()); await assisted(page, '专家'); await reading;
      await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: '添加文件或能力', exact: true })).toBeDisabled();
      expect(env.writes.filter(w => w.path === '/api/sessions')).toHaveLength(0); expect(env.fake.calls).toHaveLength(0);
    } finally { releaseMetadata(); await page.unroute(heldMetadata); }
    await expect(page.getByRole('button', { name: '查看 Skill：expert-manager', exact: true })).toBeVisible(); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeEnabled(); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('保留尚未发送的创作需求');
  } finally { await env.close(); }
});

test('the existing confirmation displays full candidate, rejection leaves no asset, and approved save stays in chat with an actual detail link', async ({ page }, info) => {
  let targetId = '';
  const env = await setup(page, (context, index) => {
    if (index === 0 || index === 3) return proposeSkill();
    if ([1, 4, 8].includes(index)) return saveProposal(context);
    if (index === 6) return { tools: [{ name: 'capability_authoring_read', arguments: { kind: 'skill', targetId } }] };
    if (index === 7) {
      const read = context.messages.findLast(message => message.role === 'toolResult' && message.toolName === 'capability_authoring_read');
      if (read?.role !== 'toolResult' || read.content[0]?.type !== 'text') throw Error('缺少原草稿');
      return { tools: [{ name: 'capability_authoring_propose', arguments: {
        kind: 'skill', targetId, baseline: JSON.parse(read.content[0].text).baseline, methodBody: '逐条记录行动负责人。', summary: '更新记录步骤',
      } }] };
    }
    return { text: index === 2 ? '没有保存草稿。' : '草稿已保存，可以主动打开详情。' };
  });
  try {
    await login(page, env.origin); await page.getByRole('tab', { name: '技能', exact: true }).click(); await assisted(page, '技能'); await personal(page); let url = page.url();
    await send(page, '请创建一个整理会议提纲的方法技能。'); const confirm = page.locator('.composer-interaction.confirmation-card'); await expect(confirm.getByRole('button', { name: '确认保存草稿', exact: true })).toBeVisible(); url = page.url();
    await confirm.getByText('查看完整候选', { exact: true }).click(); await expect(confirm).toContainText('retained: yes'); await expect(confirm).toContainText('先核对事实，再归纳行动。');
    expect(env.lab.skills.list().filter(s => !s.system)).toHaveLength(0); await confirm.getByRole('button', { name: '拒绝', exact: true }).click(); await expect(page.locator('.message.assistant').last()).toContainText('没有保存'); expect(env.lab.skills.list().filter(s => !s.system)).toHaveLength(0);
    await send(page, '重新提出该技能草稿，等待我确认。'); await expect(confirm.getByRole('button', { name: '确认保存草稿', exact: true })).toBeVisible();
    for (const width of [1060, 1440]) { await page.setViewportSize({ width, height: 960 }); await page.screenshot({ path: info.outputPath(`authoring-confirmation-${width}.png`) }); }
    await confirm.getByRole('button', { name: '确认保存草稿', exact: true }).click(); await expect(page.locator('.message.assistant').last()).toContainText('草稿已保存'); expect(env.lab.skills.list().filter(s => !s.system)).toHaveLength(1); await expect(page).toHaveURL(url);
    const saved = page.locator('.interaction-card.confirmation-card').filter({ has: page.getByRole('button', { name: '查看技能详情', exact: true, includeHidden: true }) }); await expect(saved.locator(':scope > details')).not.toHaveAttribute('open', ''); await expect(saved.getByRole('button', { name: '查看技能详情' })).toBeVisible(); await saved.getByRole('button', { name: '查看技能详情', exact: true }).click();
    const manager = page.locator('dialog.skill-management-panel'); await expect(manager.getByRole('button', { name: '使用范围', exact: true })).toHaveAttribute('aria-current', 'page'); await expect(manager.getByLabel('开放范围', { exact: true })).toHaveValue('none');
    await manager.getByRole('button', { name: '关闭面板', exact: true }).click(); await expect(page).toHaveURL(url);
    targetId = env.lab.skills.list().find(skill => !skill.system)!.skillId;
    await send(page, '在刚才的技能草稿中补充负责人记录步骤。');
    const changes = confirm.getByLabel('修改：SKILL.md行级差异', { exact: true });
    await expect(changes.locator('.diff-remove')).toContainText('先核对事实');
    await expect(changes.locator('.diff-add')).toContainText('逐条记录行动负责人');
    await expect(changes).not.toContainText('retained: yes');
    await confirm.getByRole('button', { name: '确认保存草稿', exact: true }).click();
    await expect(page.getByRole('button', { name: '查看技能详情', exact: true })).toHaveCount(2);
    expect(env.writes.filter(w => /\/policy$|\/publish$|\/trials$/.test(w.path))).toHaveLength(0);
  } finally { await env.close(); }
});


test('previous upload drives a team draft through native reads without selecting a management skill', async ({ page }, info) => {
  const instructions = '逐项核对交接记录，保留值班员签字。';
  const reference = '交接步骤.md';
  const env = await setup(page, (context, index) => {
    if (index === 0) return { text: '已收到材料，等待下一步。' };
    if (index === 1) {
      const path = JSON.stringify(context.messages).match(/\/inputs\/[\da-f-]+\/交接步骤\.md/)?.[0];
      expect(path).toBeDefined();
      return { tools: [{ name: 'read', arguments: { path } }] };
    }
    if (index === 2) {
      const read = context.messages.findLast(message => message.role === 'toolResult' && message.toolName === 'read');
      expect(read?.role === 'toolResult' && JSON.stringify(read.content)).toContain(instructions);
      return { tools: [{ name: 'skill_read', arguments: { id: 'expert-manager' } }] };
    }
    if (index === 3) return { tools: [{ name: 'capability_authoring_propose', arguments: { kind: 'expert', summary: '建立交接检查专家团', content: {
      name: '交接检查组', description: '核对交接记录', instructions, modes: ['interactive'], skillIds: [], allowedTools: ['subagent'], delegateExperts: [{ expertId: 'role-reviewer' }],
    } } }] };
    if (index === 4) return saveProposal(context);
    return { text: '交接检查组草稿已保存。' };
  }, reference);
  try {
    await login(page, env.origin);
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await personal(page);
    await page.getByLabel('选择附件', { exact: true }).setInputFiles({ name: reference, mimeType: 'text/markdown', buffer: Buffer.from(instructions) });
    await expect(page.getByRole('button', { name: '预览 ' + reference, exact: true })).toBeEnabled();
    await send(page, '先收下这份交接参考材料。');
    await expect(page.locator('.message.assistant').last()).toContainText('已收到材料');
    // A streamed text delta can arrive before the terminal snapshot accepts the next turn.
    await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeVisible();
    await send(page, '根据上一轮文件起草交接检查专家团。');
    const card = page.locator('.composer-interaction.confirmation-card');
    for (const width of [1060, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await expect(card.getByRole('strong').filter({ hasText: '交接检查组' })).toBeVisible();
      await expect(card.getByText('主专家', { exact: true })).toBeVisible();
      await expect(card.getByTitle('role-reviewer', { exact: true })).toContainText('发布时固定修订');
      await expect(card.getByText('专家委派', { exact: true })).toBeVisible();
      await expect(card.getByText('连接器依赖', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`team-confirmation-${width}.png`) });
    }
    await card.getByRole('button', { name: '确认保存草稿' }).click();
    await expect(page.getByRole('button', { name: '查看专家详情' })).toBeVisible();
    const sends = env.writes.filter(write => write.path.endsWith('/messages'));
    expect(sends).toHaveLength(2);
    expect(sends[0].payload?.attachments).toEqual([{ uploadId: expect.any(String) }]);
    expect(sends[1].payload?.attachments).toBeUndefined();
    expect(sends.every(send => !send.payload?.skill && !send.payload?.authoring)).toBe(true);
  } finally { await env.close(); }
});

test('one personal conversation modifies two exact targets without changing unrelated fields', async ({ page }) => {
  let firstId = '', secondId = '';
  const env = await setup(page, (context, index) => {
    const round = index < 4 ? 0 : 1, step = index % 4, targetId = round === 0 ? firstId : secondId;
    if (step === 0) return { tools: [{ name: 'capability_authoring_read', arguments: { kind: 'expert', targetId } }] };
    if (step === 1) {
      const last = [...context.messages].reverse().find(message => message.role === 'toolResult' && message.toolName === 'capability_authoring_read');
      if (!last || last.role !== 'toolResult') throw Error('Missing saved target');
      const read = JSON.parse(last.content.filter(item => item.type === 'text').map(item => item.text).join('\n')) as { baseline: { draftRevision: number; digest: string } };
      return { tools: [{ name: 'capability_authoring_propose', arguments: { kind: 'expert', targetId, baseline: read.baseline, content: round === 0 ? { name: '甲专家新名称' } : { description: '乙专家新简介' }, summary: round === 0 ? '仅修改甲名称。' : '仅修改乙简介。' } }] };
    }
    if (step === 2) return saveProposal(context);
    return { text: round === 0 ? '甲专家名称已保存。' : '乙专家简介已保存。' };
  });
  try {
    const actor = { userId: env.adminId };
    const first = await env.lab.management!.create(actor, { clientActionId: randomUUID() }), second = await env.lab.management!.create(actor, { clientActionId: randomUUID() });
    firstId = first.expert.expertId; secondId = second.expert.expertId;
    const firstContent = { name: '甲专家', description: '甲保留简介', instructions: '甲保留指令', skillIds: [], allowedTools: [] }, secondContent = { name: '乙专家', description: '乙原简介', instructions: '乙保留指令', skillIds: [], allowedTools: [] };
    await env.lab.management!.save(actor, firstId, { expectedDraftRevision: 1, content: firstContent }); await env.lab.management!.save(actor, secondId, { expectedDraftRevision: 1, content: secondContent });
    await login(page, env.origin); await page.getByRole('button', { name: '配置甲专家', exact: true }).click();
    const management = page.getByRole('dialog', { name: '甲专家', exact: true }); await expect(management.getByLabel('专家名称', { exact: true })).toHaveValue('甲专家');
    await management.getByLabel('简介', { exact: true }).fill('未保存的本地简介'); page.once('dialog', dialog => dialog.dismiss()); await management.getByRole('button', { name: '对话修改当前草稿', exact: true }).click(); await expect(management.getByLabel('简介', { exact: true })).toHaveValue('未保存的本地简介'); await expect(page.getByRole('dialog', { name: '新建个人空间', exact: true })).toHaveCount(0);
    page.once('dialog', dialog => dialog.accept()); await management.getByRole('button', { name: '对话修改当前草稿', exact: true }).click(); await personal(page); let url = page.url();
    await expect(page.getByText('修改专家：甲专家', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: '移除修改目标' })).toBeVisible();
    await page.evaluate(targetId => {
      for (const key of Object.keys(sessionStorage).filter(key => key.includes('axon.composer-selections'))) {
        const value = JSON.parse(sessionStorage.getItem(key) || '{}');
        for (const selection of Object.values(value) as Array<{authoring?:{targetId?:string};skill?:unknown}>) if (selection.authoring?.targetId === targetId) delete selection.skill;
        sessionStorage.setItem(key, JSON.stringify(value));
      }
    }, firstId);
    await page.reload(); await expect(page.getByRole('button', { name: '查看 Skill：expert-manager', exact: true })).toBeVisible();
    await send(page, '仅修改甲专家名称。'); const confirm = page.locator('.composer-interaction.confirmation-card'); await expect(confirm.getByRole('button', { name: '确认保存草稿', exact: true })).toBeVisible(); url = page.url(); await expect(confirm.locator('.diff-remove')).toContainText('甲专家'); await expect(confirm.locator('.diff-add')).toContainText('甲专家新名称'); await confirm.getByText('查看完整候选', { exact: true }).click(); await expect(confirm).toContainText('甲保留简介'); await confirm.getByRole('button', { name: '确认保存草稿', exact: true }).click(); await expect(page.locator('.message.assistant').last()).toContainText('甲专家名称已保存');
    expect((await env.lab.management!.get(firstId)).draft!.content).toEqual({ ...firstContent, name: '甲专家新名称' }); expect((await env.lab.management!.get(secondId)).draft!.content).toEqual(secondContent);
    await send(page, '接着只修改乙专家简介。'); await expect(confirm.getByRole('button', { name: '确认保存草稿', exact: true })).toBeVisible(); await confirm.getByRole('button', { name: '确认保存草稿', exact: true }).click(); await expect(page.locator('.message.assistant').last()).toContainText('乙专家简介已保存');
    expect((await env.lab.management!.get(firstId)).draft!.content).toEqual({ ...firstContent, name: '甲专家新名称' }); expect((await env.lab.management!.get(secondId)).draft!.content).toEqual({ ...secondContent, description: '乙专家新简介' }); await expect(page).toHaveURL(url);
    const authoringInputs = env.writes.filter(w => w.path.endsWith('/messages')).map(w => w.payload?.authoring) as Array<{ targetId?: string; baseline?: unknown }>;
    expect(authoringInputs[0]).toMatchObject({ kind: 'expert', targetId: firstId }); expect(authoringInputs[0].baseline).toBeDefined(); expect(authoringInputs[0]).not.toHaveProperty('targetName'); expect(authoringInputs[1]).toBeUndefined();
    expect(env.writes.filter(w => w.path.endsWith('/messages')).map(w => w.payload?.skill)).toEqual(expect.arrayContaining([expect.objectContaining({id:'expert-manager'})]));
  } finally { await env.close(); }
});
