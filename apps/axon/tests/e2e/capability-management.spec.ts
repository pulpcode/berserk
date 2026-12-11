import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { CapabilityRoles } from '../../src/access/capability-roles';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'axon-r2-management-web-'));
  const db = await openDatabase(dir); const access = new AccessStore(db);
  for (const username of ['admin', 'user']) await access.saveAccount({ username, displayName: username, seatId: username, seatName: `席位 ${username}`, password: 'test-password-123', createPublicTask: username === 'admin', manageModelSettings: false });
  CapabilityRoles.migrate(db); new CapabilityRoles(db).grant('admin'); db.close();
  const config = testConfig(dir, { seatId: 'admin', auth: { secret: 'test-only-signing-key-at-least-32-characters', sessionMs: 28800000 } });
  const fake = await fakeRuntime(config, () => ({ text: '已根据合成输入完成试用，结论仅适用于当前样例。' }));
  const lab = await SessionService.create(config, fake.runtime); const app = await createApp(lab, false, undefined, undefined, { runtimeFactory: async () => fake.runtime }); const pages: Page[] = [];
  async function attach(page: Page) {
    pages.push(page);
    await page.route('**/api/**', async route => {
      const request = route.request(); const url = new URL(request.url());
      const response = await app.inject({ method: request.method() as 'GET' | 'POST' | 'PUT', url: url.pathname + url.search, headers: { ...await request.allHeaders(), host: '127.0.0.1', origin: 'http://localhost:4310' }, ...(request.postDataBuffer() ? { payload: request.postDataBuffer()! } : {}) });
      await route.fulfill({ status: response.statusCode, headers: Object.fromEntries(Object.entries(response.headers).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)])), body: response.rawPayload });
    });
  }
  return { lab, fake, attach, close: async () => {
    for (const page of pages) if (!page.isClosed()) { await page.goto('about:blank').catch(() => {}); await page.unrouteAll({ behavior: 'wait' }); }
    await app.close(); await rm(dir, { recursive: true, force: true });
  } };
}
async function login(page: Page, username = 'admin') {
  await page.goto('/capabilities');
  await page.getByLabel('席位', { exact: true }).selectOption(username);
  await page.getByLabel('密码', { exact: true }).fill('test-password-123');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('button', { name: '能力中心', exact: true }).click();
  await expect(page.getByRole('heading', { name: '能力中心', exact: true })).toBeVisible();
}
async function newExpert(page: Page, name = '浏览器试用专家') {
  await page.getByRole('button', { name: '创建专家', exact: true }).click();
  await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手动创建', exact: true }).click();
  const createDialog = page.getByRole('dialog', { name: '创建专家', exact: true });
  await createDialog.getByLabel('专家名称', { exact: true }).fill(name);
  await createDialog.getByLabel('简介', { exact: true }).fill('用合成资料检验配置发布流程。');
  await createDialog.getByLabel('专业指令', { exact: true }).fill('根据用户明确提供的资料归纳事实，不假造来源，不执行外部业务动作。');
  await createDialog.getByRole('button', { name: '创建草稿', exact: true }).click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await expect(dialog.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '保存草稿', exact: true })).toBeDisabled();
  return dialog;
}

test('canceling expert creation leaves no unnamed draft, and shared conflicts preserve local edits', async ({ page, context }) => {
  const env = await setup(); await env.attach(page);
  try {
    await login(page);
    const beforeCount = (await env.lab.management!.list()).length;
    await page.getByRole('button', { name: '创建专家', exact: true }).click();
    await page.getByRole('dialog', { name: '创建专家', exact: true }).getByRole('button', { name: '手动创建', exact: true }).click();
    const createDialog = page.getByRole('dialog', { name: '创建专家', exact: true });
    await createDialog.getByLabel('专家名称', { exact: true }).fill('准备取消的专家');
    await createDialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(createDialog).toBeHidden();
    expect((await env.lab.management!.list())).toHaveLength(beforeCount);

    const dialog = await newExpert(page);
    expect(env.fake.calls).toHaveLength(0);
    await expect(dialog.getByRole('button', { name: '复制为新专家', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: '检查与发布', exact: true }).click();
    await dialog.getByRole('button', { name: '检查配置', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '检查通过', exact: true })).toBeVisible();
    expect(env.fake.calls).toHaveLength(0);
    await dialog.getByRole('button', { name: '基本与能力配置', exact: true }).click();
    await dialog.getByLabel('专业指令', { exact: true }).fill('本地保留的修改');
    const other = await context.newPage(); await env.attach(other); await other.goto('/capabilities');
    await other.getByRole('button', { name: '配置浏览器试用专家', exact: true }).click();
    const second = other.getByRole('dialog', { name: '浏览器试用专家', exact: true });
    await second.getByLabel('专业指令', { exact: true }).fill('另一管理员保存的最新修改');
    await second.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(second.getByRole('button', { name: '保存草稿', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByLabel('专业指令', { exact: true })).toHaveValue('本地保留的修改');
    await dialog.getByRole('button', { name: '查看最新草稿', exact: true }).click();
    await expect(dialog.locator('.management-compare')).toContainText('另一管理员保存的最新修改');
    await expect(dialog.getByLabel('专业指令', { exact: true })).toHaveValue('本地保留的修改');
    await page.setViewportSize({ width: 1060, height: 800 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('r2-draft-conflict-desktop.png') });
    await other.close();
  } finally { await env.close(); }
});

test('optional plaintext trial can still be confirmed, lifecycle uses inline actions, and seat defaults live in their own dialog', async ({ page }) => {
  test.setTimeout(60000);
  const env = await setup(); await env.attach(page);
  try {
    await login(page); const dialog = await newExpert(page, '资料核对发布专家');
    await dialog.getByRole('button', { name: '下一步：使用范围', exact: true }).click();
    await dialog.getByLabel('开放方式', { exact: true }).selectOption('all');
    await dialog.getByRole('button', { name: '保存范围并继续', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '检查通过', exact: true })).toBeVisible();
    await dialog.getByLabel('发布说明', { exact: true }).fill('首个经过隔离试用的配置。');
    await dialog.getByRole('checkbox', { name: '我已核对配置和使用范围，确认发布。', exact: true }).check();
    await expect(dialog.getByRole('button', { name: '发布新版本', exact: true })).toBeEnabled();
    expect(env.fake.calls).toHaveLength(0);

    await dialog.getByRole('button', { name: '前往隔离试用（可选）', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '隔离试用（可选）', exact: true })).toBeVisible();
    await dialog.getByLabel('代表性试用任务', { exact: true }).fill('合成资料：计划10件，完成8件。请分别列出已完成与未完成数量。');
    await dialog.getByRole('button', { name: '开始试用', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '执行成功，待管理员核对', exact: true })).toBeVisible({ timeout: 30000 });
    await dialog.getByLabel('核对结论', { exact: true }).fill('结果符合输入事实，未执行外部业务动作。');
    await dialog.getByRole('checkbox', { name: '我已检查代表性任务结果、实际工具和未验证项目。', exact: true }).check();
    await dialog.getByRole('button', { name: '确认试用通过', exact: true }).click();
    await expect(dialog.getByText('管理员已确认本次试用。发布时仍会核对当前草稿与依赖。', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: '检查与发布', exact: true }).click();
    await expect(dialog.getByText('当前草稿已有管理员确认的隔离试用记录，发布时将自动关联。', { exact: true })).toBeVisible();
    // Rechecking unchanged content must not attach the earlier validation's trial.
    await dialog.getByRole('button', { name: '检查配置', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '检查通过', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '发布新版本', exact: true }).click();
    await expect(dialog).toContainText('版本 1.0.0');
    const published = (await env.lab.management!.list()).find(item => item.name === '资料核对发布专家')!;
    const publicationDetail = await env.lab.management!.get(published.expertId);
    expect(publicationDetail.publications[0]).not.toHaveProperty('trialId');
    expect(publicationDetail.trials[0].confirmedAt).toBeTruthy();
    await page.screenshot({ path: test.info().outputPath('r2-published-expert-desktop.png') });

    await dialog.getByRole('button', { name: '基本与能力配置', exact: true }).click();
    await dialog.getByLabel('可委派子专家', { exact: true }).check();
    await dialog.getByLabel('交互主专家', { exact: true }).uncheck();
    await dialog.getByRole('button', { name: '保存草稿', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '保存草稿', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: '隔离试用', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: '历史试用', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '开始试用', exact: true })).toHaveCount(0);
    await dialog.getByLabel('试用记录', { exact: true }).selectOption(publicationDetail.trials[0].trialId);
    await expect(dialog.getByRole('heading', { name: '执行报告', exact: true })).toBeVisible();
    await expect(dialog.getByText('此记录属于旧草稿，仅供查看，不能关联当前配置的发布记录。')).toBeVisible();
    await dialog.getByRole('button', { name: '关闭面板', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '专业专家列表' })).toContainText('资料核对发布专家');

    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '个人偏好', exact: true }).click();
    const preference = page.getByRole('region', { name: '个人默认专家' });
    await preference.getByLabel('默认专家', { exact: true }).selectOption({ label: '资料核对发布专家' });
    await preference.getByRole('button', { name: '保存默认专家', exact: true }).click();
    await expect(preference.getByRole('status')).toContainText('下次新建对话时生效');
    await page.getByRole('dialog', { name: '设置', exact: true }).getByRole('button', { name: '关闭面板', exact: true }).click();

    await page.getByRole('button', { name: '配置资料核对发布专家', exact: true }).click();
    const lifecycle = page.getByRole('dialog', { name: '资料核对发布专家', exact: true });
    await lifecycle.getByRole('button', { name: '状态管理', exact: true }).click();
    await lifecycle.getByRole('button', { name: '普通停用', exact: true }).click();
    await expect(lifecycle.locator('.management-impact')).toContainText('活跃请求：');
    await lifecycle.getByLabel('操作原因', { exact: true }).fill('测试普通停用和恢复，不影响历史。');
    await lifecycle.getByRole('button', { name: '确认停用', exact: true }).click();
    await expect(lifecycle.locator('.management-expert-heading')).toContainText('已停用');
    await lifecycle.getByRole('button', { name: '恢复启用', exact: true }).click();
    await expect(lifecycle.locator('.management-impact')).toContainText('活跃请求：');
    await lifecycle.getByLabel('操作原因', { exact: true }).fill('恢复后续新工作准入。');
    await lifecycle.getByRole('button', { name: '确认恢复', exact: true }).click();
    await expect(lifecycle.locator('.management-expert-heading')).toContainText('已发布');
    await expect(lifecycle.getByRole('button', { name: /紧急停止|封禁/ })).toHaveCount(0);

    await lifecycle.getByRole('button', { name: '使用范围', exact: true }).click();
    await lifecycle.getByLabel('开放方式', { exact: true }).selectOption('seats');
    await lifecycle.getByRole('checkbox', { name: '席位 user', exact: true }).check();
    const policySaved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith('/policy'));
    await lifecycle.getByRole('button', { name: '保存使用范围', exact: true }).click();
    expect((await policySaved).ok()).toBe(true);
    await expect(lifecycle.getByRole('status')).toContainText('使用范围已保存');
    const adminChoices = await page.evaluate(async () => (await (await fetch('/api/capabilities/experts')).json()) as Array<{ name: string }>);
    expect(adminChoices.some(expert => expert.name === '资料核对发布专家')).toBe(false);
    await lifecycle.getByRole('button', { name: '关闭面板', exact: true }).click();

    await page.getByRole('button', { name: '席位默认', exact: true }).click();
    const seatDialog = page.getByRole('dialog', { name: '席位默认专家', exact: true });
    await seatDialog.getByLabel('席位', { exact: true }).selectOption('user');
    const seatDefault = seatDialog.getByRole('region', { name: '席位默认专家', exact: true });
    await seatDefault.getByLabel('默认专家', { exact: true }).selectOption({ label: '资料核对发布专家' });
    // A refreshed published catalog must preserve the local default choice until it is saved.
    const refreshed = page.waitForResponse(response => response.url().endsWith('/admin/capabilities/summary'));
    await seatDialog.getByRole('button', { name: '刷新', exact: true }).click();
    await refreshed;
    await expect(seatDefault.getByLabel('默认专家', { exact: true })).toHaveValue(published.expertId);
    await seatDefault.getByRole('button', { name: '保存默认专家', exact: true }).click();
    await expect(seatDefault.getByRole('status')).toContainText('下次新建对话时生效');
  } finally { await env.close(); }
});

test('ordinary user cannot see admin controls and can explicitly choose general as personal default', async ({ page }) => {
  const env = await setup(); await env.attach(page);
  try {
    await login(page, 'user');
    await expect(page.getByRole('button', { name: '席位默认', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '创建专家', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '个人偏好', exact: true }).click();
    const preference = page.getByRole('region', { name: '个人默认专家' });
    await preference.getByLabel('默认专家', { exact: true }).selectOption('general');
    await preference.getByRole('button', { name: '保存默认专家', exact: true }).click();
    await expect(preference.getByRole('status')).toContainText('下次新建对话时生效');
    await page.setViewportSize({ width: 1060, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await env.close(); }
});

for (const width of [1060, 1440]) {
  test(`untried expert publishes explicitly without a model call at desktop ${width}`, async ({ page }) => {
    const env = await setup(); await env.attach(page);
    try {
      await page.setViewportSize({ width, height: 960 });
      await login(page); const dialog = await newExpert(page, `免试用发布专家 ${width}`);
      await dialog.getByRole('button', { name: '检查与发布', exact: true }).click();
      await expect(dialog.getByText('尚未开放业务席位使用范围，发布前请先配置。', { exact: true })).toBeVisible();
      await expect(dialog.getByText('试用用于验证效果，不影响发布。', { exact: true })).toBeVisible();
      await dialog.getByLabel('发布说明', { exact: true }).fill('无需试用即可发布。');
      await expect(dialog.getByRole('button', { name: '发布新版本', exact: true })).toBeDisabled();
      await dialog.getByRole('checkbox', { name: '我已核对配置和使用范围，确认发布。', exact: true }).check();
      await expect(dialog.getByRole('button', { name: '发布新版本', exact: true })).toBeDisabled();
      await dialog.getByRole('button', { name: '检查配置', exact: true }).click();
      await expect(dialog.getByRole('heading', { name: '检查通过', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '发布新版本', exact: true })).toBeDisabled();
      await dialog.getByRole('button', { name: '设置使用范围', exact: true }).click();
      await dialog.getByLabel('开放方式', { exact: true }).selectOption('all');
      await dialog.getByRole('button', { name: '保存范围并继续', exact: true }).click();
      const publish = dialog.getByRole('button', { name: '发布新版本', exact: true });
      await expect(publish).toBeEnabled(); expect(env.fake.calls).toHaveLength(0);
      await publish.scrollIntoViewIfNeeded(); await publish.focus(); await expect(publish).toBeFocused();
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`optional-trial-ready-${width}.png`) });
      await publish.click();
      await expect(dialog).toContainText('版本 1.0.0'); expect(env.fake.calls).toHaveLength(0);
      const summary = (await env.lab.management!.list()).find(item => item.name === `免试用发布专家 ${width}`)!;
      const detail = await env.lab.management!.get(summary.expertId);
      expect(detail.trials).toEqual([]); expect(detail.publications).toHaveLength(1);
      expect(detail.publications[0]).not.toHaveProperty('trialId');
      await page.screenshot({ path: test.info().outputPath(`optional-trial-published-${width}.png`) });
    } finally { await env.close(); }
  });
}

test('builtin child is read-only, has a seat scope, and copies into a tier-aware draft', async ({ page }) => {
  const env = await setup(); await env.attach(page);
  try {
    await page.setViewportSize({ width: 1060, height: 800 });
    await login(page);
    const list = page.getByRole('navigation', { name: '专业专家列表' });
    for (const name of ['analyst', 'reviewer']) {
      const card = list.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      await expect(card).toContainText('系统内置');
      await expect(card).toContainText('子专家');
    }
    await list.getByRole('button', { name: '配置analyst', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'analyst', exact: true });
    await expect(dialog.getByRole('heading', { name: 'analyst', exact: true })).toBeVisible();
    await expect(dialog.getByLabel('专业指令', { exact: true })).toHaveCount(0);
    await dialog.getByLabel('开放方式').selectOption('seats');
    await dialog.getByLabel('席位 user', { exact: true }).check();
    const policy = page.waitForResponse(response => response.url().endsWith('/role-analyst/policy') && response.request().method() === 'PUT');
    await dialog.getByRole('button', { name: '保存使用范围' }).click();
    expect((await policy).ok()).toBe(true);
    await dialog.getByRole('button', { name: '复制为新专家' }).click();
    const copyDialog = page.getByRole('dialog', { name: 'analyst（副本）', exact: true });
    await expect(copyDialog.getByLabel('专家名称')).toHaveValue('analyst（副本）');
    await expect(copyDialog.getByLabel('可委派子专家', { exact: true })).toBeChecked();
    await expect(copyDialog.getByLabel('交互主专家', { exact: true })).not.toBeChecked();
    const tools = copyDialog.getByRole('group', { name: '工具范围', exact: true });
    await expect(tools.getByRole('checkbox', { name: /读取资料.*Tier 1/ })).toBeEnabled();
    await expect(tools.getByRole('checkbox', { name: /读取标注.*Tier 2/ })).toBeEnabled();
    await expect(tools.getByRole('checkbox', { name: /写入文件.*Tier 3/ })).toBeEnabled();
    await expect(tools.getByRole('checkbox', { name: /询问用户.*Tier 4/ })).toBeDisabled();
    await copyDialog.getByLabel('交互主专家', { exact: true }).check();
    const askUser = tools.getByRole('checkbox', { name: /询问用户.*委派时自动裁剪/ });
    await askUser.check();
    await copyDialog.getByLabel('交互主专家', { exact: true }).uncheck();
    await tools.getByRole('checkbox', { name: /询问用户.*子专家不可用/ }).uncheck();
    const turns = copyDialog.getByRole('spinbutton', { name: /子专家最大轮数/ });
    await turns.fill('51');
    expect(await turns.evaluate(input => (input as HTMLInputElement).validity.rangeOverflow)).toBe(true);
    await turns.fill('8');
    await copyDialog.getByRole('button', { name: '保存草稿' }).click();
    await expect(copyDialog.getByRole('button', { name: '保存草稿' })).toBeDisabled();
    const copy = (await env.lab.management!.list()).find(expert => expert.name === 'analyst（副本）')!;
    expect((await env.lab.management!.get(copy.expertId)).draft?.content).toMatchObject({ modes: ['delegated'], maxTurns: 8 });
    expect((await env.lab.management!.get('role-analyst')).expert.policy).toMatchObject({ mode: 'seats', seatIds: ['user'] });
    expect(await copyDialog.locator('.management-detail').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  } finally { await env.close(); }
});

test('team editor distinguishes defaults and empty teams, pins the published child, and previews real lifecycle impact inline', async ({ page }) => {
  const env = await setup(); await env.attach(page);
  try {
    const service = env.lab.management!;
    const actor = { userId: env.lab.access!.identityForSeat('admin')!.userId, seatId: 'admin' };
    const child = await service.create(actor, { copyFrom: { expertId: 'role-reviewer' }, clientActionId: crypto.randomUUID() });
    const id = child.expert.expertId;
    service.setPolicy(actor, id, { expectedRevision: 0, mode: 'seats', seatIds: ['user'], clientActionId: crypto.randomUUID() });
    const draft = await service.save(actor, id, { content: { ...child.draft!.content, name: '档案核对员' }, expectedDraftRevision: child.draft!.draftRevision });
    const validation = await service.validate(actor, id, { expectedDraftRevision: draft.draftRevision });
    const revision = await service.publish(actor, id, { expectedDraftRevision: draft.draftRevision, expectedCurrentRevisionId: null, validationId: validation.validationId, releaseNotes: '首个核对版本', acceptedRiskCodes: [], clientActionId: crypto.randomUUID() });
    // An unpublished change cannot turn the immutable child into an interactive-only expert.
    const unpublished = await service.save(actor, id, { expectedDraftRevision: draft.draftRevision, content: { ...draft.content, modes: ['interactive'] } });
    const analyst = await service.get('role-analyst');
    service.setPolicy(actor, analyst.expert.expertId, { expectedRevision: analyst.expert.policy.revision, mode: 'none', seatIds: [], clientActionId: crypto.randomUUID() });
    await login(page);
    const dialog = await newExpert(page, '档案核对专家团');
    await dialog.getByRole('checkbox', { name: '专家委派', exact: true }).check();
    const team = dialog.getByRole('group', { name: '可委派子专家（专家团成员）', exact: true });
    const binding = team.getByLabel('专家团绑定方式');
    await expect(binding).toHaveValue('default');
    await binding.selectOption('fixed');
    await expect(team).toContainText('已显式绑定空专家团');
    await expect(team.getByRole('checkbox', { name: /analyst/ })).toHaveCount(0);
    const save = dialog.getByRole('button', { name: '保存草稿', exact: true });
    await save.click(); await expect(save).toBeDisabled();
    const expert = (await service.list()).find(item => item.name === '档案核对专家团')!;
    expect((await service.get(expert.expertId)).draft?.content.delegateExperts).toEqual([]);
    await binding.selectOption('default');
    await save.click(); await expect(save).toBeDisabled();
    expect((await service.get(expert.expertId)).draft?.content).not.toHaveProperty('delegateExperts');
    await binding.selectOption('fixed');
    await team.getByRole('checkbox', { name: /档案核对员/ }).check();
    await expect(team.locator('small').filter({ hasText: revision.revisionId.slice(4, 16) })).toHaveAttribute('title', revision.revisionId);
    await save.click(); await expect(save).toBeDisabled();
    await dialog.getByRole('button', { name: '使用范围', exact: true }).click();
    await dialog.getByLabel('开放方式').selectOption('all');
    const policy = page.waitForResponse(response => response.url().endsWith('/policy') && response.request().method() === 'PUT');
    await dialog.getByRole('button', { name: '保存范围并继续' }).click();
    expect((await policy).ok()).toBe(true);
    await expect(dialog.getByRole('heading', { name: '检查通过', exact: true })).toBeVisible();
    await dialog.getByLabel('发布说明').fill('使用固定核对专家版本。');
    await dialog.getByLabel('我已核对配置和使用范围，确认发布。').check();
    await dialog.getByRole('button', { name: '发布新版本' }).click();
    await expect(dialog.locator('.management-expert-heading')).toContainText('版本 1.0.0');
    expect((await service.get(expert.expertId)).current?.delegateExperts).toEqual([{ expertId: id, revisionId: revision.revisionId }]);

    const next = await service.save(actor, id, { expectedDraftRevision: unpublished.draftRevision, content: { ...draft.content, maxTurns: 9 } });
    const nextCheck = await service.validate(actor, id, { expectedDraftRevision: next.draftRevision });
    const update = await service.publish(actor, id, { expectedDraftRevision: next.draftRevision, expectedCurrentRevisionId: revision.revisionId, validationId: nextCheck.validationId, releaseNotes: '调整轮数', acceptedRiskCodes: [], clientActionId: crypto.randomUUID() });
    await dialog.getByRole('button', { name: '刷新专家配置', exact: true }).click();
    await dialog.getByRole('button', { name: '基本与能力配置', exact: true }).click();
    await expect(team.getByRole('checkbox', { name: /档案核对员.*已锁定历史版本/ })).toBeChecked();
    await expect(team.getByRole('button', { name: `改用版本 ${update.releaseVersion}` })).toBeVisible();
    await expect(team.locator('small').filter({ hasText: '已锁定历史版本' })).toHaveAttribute('title', revision.revisionId);
    await expect(save).toBeDisabled();
    await dialog.getByRole('button', { name: '关闭面板', exact: true }).click();

    await page.getByRole('button', { name: '配置档案核对员', exact: true }).click();
    const childDialog = page.getByRole('dialog', { name: '档案核对员', exact: true });
    await expect(childDialog.getByRole('heading', { name: '档案核对员', exact: true })).toBeVisible();
    await childDialog.getByRole('button', { name: '状态管理', exact: true }).click();
    for (const [buttonLabel, cardLabel] of [['普通停用', '确认普通停用'], ['归档专家', '确认归档专家']] as const) {
      await childDialog.getByRole('button', { name: buttonLabel, exact: true }).click();
      const card = childDialog.getByRole('region', { name: cardLabel, exact: true });
      await expect(card).toContainText('依赖专家：1');
      await expect(card).toContainText('无法委派该成员');
      await card.getByRole('button', { name: '取消', exact: true }).first().click();
      await expect(card).toBeHidden();
    }
    const banDetails = childDialog.locator('details.lifecycle-ban-impact');
    await banDetails.locator('summary').click();
    await expect(banDetails).toContainText('依赖专家：1');
    await expect(banDetails).toContainText('封禁操作仅由运维命令执行');
    expect((await service.get(id)).expert.state).toBe('enabled');
  } finally { await env.close(); }
});

test('capability center unifies header rows across tabs and supports expert status/source filtering, sorting, and timestamps', async ({ page }) => {
  const env = await setup(); await env.attach(page);
  try {
    const service = env.lab.management!;
    const actor = { userId: env.lab.access!.identityForSeat('admin')!.userId, seatId: 'admin' };
    const mk = async (name: string) => {
      const created = await service.create(actor, {
        clientActionId: crypto.randomUUID(),
        content: { name, description: `${name}说明`, instructions: `${name}指令`, skillIds: [], allowedTools: [] },
      });
      await new Promise(resolve => setTimeout(resolve, 25));
      return created;
    };
    const alpha = await mk('甲发布专家');
    const beta = await mk('乙草稿专家');
    const gamma = await mk('丙归档专家');
    // Publish alpha so it is published and also update its updatedAt later
    service.setPolicy(actor, alpha.expert.expertId, { expectedRevision: 0, mode: 'all', seatIds: [], clientActionId: crypto.randomUUID() });
    const vAlpha = await service.validate(actor, alpha.expert.expertId, { expectedDraftRevision: 1 });
    await service.publish(actor, alpha.expert.expertId, { expectedDraftRevision: 1, expectedCurrentRevisionId: null, validationId: vAlpha.validationId, releaseNotes: '发布甲', acceptedRiskCodes: [], clientActionId: crypto.randomUUID() });
    await new Promise(resolve => setTimeout(resolve, 25));
    // Archive gamma
    service.setLifecycle(actor, gamma.expert.expertId, { action: 'archive', reason: '测试归档筛选', expectedCurrentRevisionId: null, expectedStateRevision: 0, clientActionId: crypto.randomUUID() });
    // Update beta last so beta is most recently updated
    await new Promise(resolve => setTimeout(resolve, 25));
    await service.save(actor, beta.expert.expertId, { expectedDraftRevision: 1, content: { name: '乙草稿专家', description: '乙草稿已更新说明', instructions: '乙指令', skillIds: [], allowedTools: [] } });

    await page.setViewportSize({ width: 1440, height: 960 });
    await login(page);

    // Row 1 search box stays in the exact same position across Experts / Skills / Connectors tabs
    const expertSearchBox = await page.locator('.capability-search').boundingBox();
    const createExpertBox = await page.getByRole('button', { name: '创建专家', exact: true }).boundingBox();
    await page.getByRole('tab', { name: '技能', exact: true }).click();
    const skillSearchBox = await page.locator('.capability-search').boundingBox();
    const createSkillBox = await page.getByRole('button', { name: '创建技能', exact: true }).boundingBox();
    expect(expertSearchBox && skillSearchBox && Math.abs(expertSearchBox.x - skillSearchBox.x) <= 2 && Math.abs(expertSearchBox.y - skillSearchBox.y) <= 2).toBe(true);
    expect(createExpertBox && createSkillBox && Math.abs(createExpertBox.y - createSkillBox.y) <= 4 && Math.abs((createExpertBox.x + createExpertBox.width) - (createSkillBox.x + createSkillBox.width)) <= 4).toBe(true);
    await page.getByRole('tab', { name: '专家', exact: true }).click();

    const list = page.getByRole('navigation', { name: '专业专家列表' });
    const filters = page.getByRole('group', { name: '专家状态筛选', exact: true });

    // Default '全部' excludes archived gamma; beta is first under default '最近更新优先'
    await expect(filters.getByRole('button', { name: /^全部/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(list).toContainText('乙草稿专家');
    await expect(list).toContainText('甲发布专家');
    await expect(list).not.toContainText('丙归档专家');
    const firstHeadingUpdated = await list.locator('.expert-card h3').first().textContent();
    expect(firstHeadingUpdated).toBe('乙草稿专家');
    await expect(list.locator('.expert-card').first().locator('.expert-card-time')).toContainText('更新于');
    await page.screenshot({ path: test.info().outputPath('expert-list-filtered-1440.png') });

    // Switch sort to created_asc -> alpha (created earliest) precedes beta, showing 创建于
    await page.getByLabel('排序方式', { exact: true }).selectOption('created_asc');
    expect(await list.locator('.expert-card h3').first().textContent()).toBe('甲发布专家');
    await expect(list.locator('.expert-card').first().locator('.expert-card-time')).toContainText('创建于');

    // Status filters: 草稿 / 已发布 / 已归档
    await filters.getByRole('button', { name: /^草稿/ }).click();
    await expect(list).toContainText('乙草稿专家');
    await expect(list).not.toContainText('甲发布专家');
    await filters.getByRole('button', { name: /^已归档/ }).click();
    await expect(list).toContainText('丙归档专家');
    await expect(list).not.toContainText('乙草稿专家');

    // Source filter: 系统内置 + 已归档 -> empty state with 重置筛选
    await page.getByLabel('来源筛选', { exact: true }).selectOption('builtin');
    await expect(page.getByRole('button', { name: '重置筛选', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '重置筛选', exact: true }).click();
    await expect(filters.getByRole('button', { name: /^全部/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('来源筛选', { exact: true })).toHaveValue('all');

    await page.setViewportSize({ width: 1060, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('expert-list-filtered-1060.png') });
  } finally { await env.close(); }
});
