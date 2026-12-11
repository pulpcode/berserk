import { productVersionLabel } from '../../src/product-version';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { openDatabase } from '../../src/access/database';
import { AccessStore } from '../../src/access/store';
import { SessionService } from '../../src/session/session-service';
import { createApp } from '../../src/server/app';
import { fakeRuntime, testConfig } from '../pi/fake-runtime';
import { basemapFixture, localVectorTiles } from './basemap-fixtures';
async function setup(secondManager = false) {
  const dir=await mkdtemp(join(tmpdir(),'axon-web-access-'));const db=await openDatabase(dir);const store=new AccessStore(db);
  for(const name of ['a','b',...(secondManager?['c']:[])])await store.saveAccount({username:name,displayName:`用户 ${name}`,seatId:name,seatName:`席位 ${name}`,password:'test-password-123',createPublicTask:name!=='b',manageModelSettings:name==='a'});
  db.close();const config=testConfig(dir,{seatId:'a',auth:{secret:'test-only-signing-key-at-least-32-characters',sessionMs:28800000}});
  const fake=await fakeRuntime(config,()=>({text:'当前任务处理完成'}));const lab=await SessionService.create(config,fake.runtime);const app=await createApp(lab);const pages:Page[]=[];
  const attach=async(page:Page)=>{pages.push(page);await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url());
    const response=await app.inject({method:req.method() as 'GET'|'POST'|'PUT'|'DELETE',url:url.pathname+url.search,headers:{...await req.allHeaders(),host:'127.0.0.1',origin:'http://localhost:4310'},...(req.postDataBuffer()?{payload:req.postDataBuffer()!}:{})});
    await route.fulfill({status:response.statusCode,headers:Object.fromEntries(Object.entries(response.headers).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)])),body:response.rawPayload});
  });};
  return {lab,attach,close:async()=>{for(const page of pages)if(!page.isClosed()){await page.goto('about:blank');await page.unrouteAll({behavior:'wait'});}await app.close();await rm(dir,{recursive:true,force:true});}};
}
test('seat login supports password visibility, errors, clearing and a narrow viewport', async ({ page }) => {
  const env=await setup();await env.attach(page);
  try {
    await page.goto('/');
    const seat=page.getByLabel('席位',{exact:true}),password=page.getByLabel('密码',{exact:true}),submit=page.getByRole('button',{name:'登录',exact:true});
    await expect(seat).toHaveValue('');await expect(submit).toBeDisabled();
    await expect(seat.locator('option')).toHaveText(['请选择席位','席位 a','席位 b']);
    await expect(page.getByText('进入你的席位工作台',{exact:true})).toHaveCount(0);
    await expect(page.getByRole('checkbox',{name:'显示密码',exact:true})).toHaveCount(0);
    await seat.selectOption('a');await password.fill('wrong-password');
    await page.getByRole('button',{name:'显示密码',exact:true}).click();
    await expect(password).toHaveAttribute('type','text');await expect(password).toHaveValue('wrong-password');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button',{name:'隐藏密码',exact:true}).press('Space');
    await expect(password).toHaveAttribute('type','password');
    await page.getByRole('button',{name:'显示密码',exact:true}).click();
    await submit.click();
    await expect(page.getByRole('alert')).toHaveText('席位或密码不正确。');await expect(seat).toHaveValue('a');
    await seat.selectOption('b');await expect(password).toHaveValue('');await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(password).toHaveAttribute('type','password');
    await expect(page.getByRole('button',{name:'显示密码',exact:true})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('login-compact-desktop.png')});
    await page.setViewportSize({width:375,height:812});
    const bounds=await page.locator('.login-card').boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(375);
    await password.fill('test-password-123');await password.press('Enter');await expect(submit).toHaveCount(0);
  } finally {await env.close();}
});
test('empty seat choices cannot submit a login', async ({ page }) => {
  await page.route('**/api/auth/session',route=>route.fulfill({json:{mode:'login',csrf:'test',loginSeats:[]}}));
  await page.goto('/');await expect(page.getByRole('status')).toHaveText('暂无可用席位，请联系管理员。');
  await expect(page.getByLabel('席位',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'登录',exact:true})).toBeDisabled();
});
async function login(page:Page,name:string) {
  await page.goto('/');await page.getByLabel('席位', { exact: true }).selectOption(name);await page.getByLabel('密码',{exact:true}).fill('test-password-123');await page.getByRole('button',{name:'登录',exact:true}).click();await expect(page.getByRole('button',{name:'登录',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'设置',exact:true})).toBeVisible();
}
async function expectAccount(page: Page, name: string) {
  await expect(page.getByText(productVersionLabel, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '账户', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '设置分类' }).getByText(productVersionLabel, { exact: true })).toBeVisible();
  const account = page.locator('.account-settings-content');
  await expect(account).toContainText(`用户 ${name}`);
  await expect(account).toContainText(`席位 ${name}`);
  await expect(account.getByText(name, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
}
async function logout(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '账户', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
}
async function createTask(page:Page,title:string,visibility:'public'|'private') {
  const header = page.locator('.catalog-heading').filter({hasText:visibility==='public'?'任务空间':'个人空间'});
  const create = header.getByRole('button',{name:visibility==='public'?'新建任务空间':'新建个人空间',exact:true});
  await header.hover();
  await create.click();await page.getByLabel(visibility==='public'?'任务名称':'空间名称',{exact:true}).fill(title);await page.getByLabel('目标与说明',{exact:true}).fill('综合资料编制计划');await page.getByRole('button',{name:visibility==='public'?'创建任务空间':'创建个人空间',exact:true}).click();await expect(page.getByRole('dialog')).toBeHidden();
}
test('login, public/private task navigation, lazy workspace, archive and two independent seats',async({page,browser})=>{
  const env=await setup();const second=await browser.newContext();const b=await second.newPage();await env.attach(page);await env.attach(b);
  try {
    await login(page,'a');await expect(page.getByLabel('测试席位')).toHaveCount(0);
    await page.getByRole('button', { name: '新建对话', exact: true }).click(); await page.getByRole('button', { name: '对话保存位置', exact: true }).click();
    const spaces = page.getByRole('menu', { name: '选择空间', exact: true }); await expect(spaces.getByRole('menuitem', { name: '新建个人空间', exact: true })).toBeVisible();
    await spaces.getByRole('menuitem', { name: '新建任务空间', exact: true }).click(); await expect(page.getByRole('dialog', { name: '新建任务空间', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '对话保存位置', exact: true })).toBeFocused(); expect(env.lab.workspaces.listAll()).toHaveLength(0); expect(await env.lab.list()).toHaveLength(0);
    await createTask(page,'联合任务','public');await createTask(page,'席位 A 私有','private');
    await login(b,'b');await expect(b.getByRole('button',{name:'进入项目：联合任务'})).toBeVisible();await expect(b.getByRole('button',{name:/席位 A 私有/})).toHaveCount(0);expect(env.lab.workspaces.listAll()).toHaveLength(0);
    await b.getByRole('button', { name: '进入项目：联合任务', exact: true }).click();await b.getByRole('button', { name: '任务说明', exact: true }).click();await expect(b.locator('.task-description')).toContainText('综合资料编制计划');await b.keyboard.press('Escape');expect(env.lab.workspaces.listAll()).toHaveLength(0);
    await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button',{name:'在项目 联合任务 中新建对话'}) }).hover(); await page.getByRole('button',{name:'在项目 联合任务 中新建对话'}).click();await expect(page.getByRole('textbox',{name:'发送消息'})).toBeEnabled();await page.getByRole('textbox',{name:'发送消息'}).fill('A 未发送草稿');
    await b.locator('.workspace-group-heading').filter({ has: b.getByRole('button',{name:'在项目 联合任务 中新建对话'}) }).hover(); await b.getByRole('button',{name:'在项目 联合任务 中新建对话'}).click();await b.getByRole('textbox',{name:'发送消息'}).fill('帮我处理');await b.getByRole('button',{name:'发送消息',exact:true}).click();await expect(b.getByText('当前任务处理完成',{exact:true})).toBeVisible();await expect(page.getByRole('textbox',{name:'发送消息'})).toHaveValue('A 未发送草稿');expect(env.lab.workspaces.listAll()).toHaveLength(2);
    const conversationUrl = page.url(); await page.getByRole('button', { name: '进入项目：联合任务', exact: true }).click();const taskHomeUrl = page.url();await page.getByRole('button', { name: '任务说明', exact: true }).click();await page.getByRole('button', { name: '编辑说明', exact: true }).click();page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'归档任务',exact:true}).click();await expect(page.getByRole('dialog')).toBeHidden();await page.goto(conversationUrl);await expect(page.getByRole('textbox',{name:'发送消息'})).toBeDisabled();
    await expect(page.getByRole('button',{name:'进入项目：联合任务'})).toHaveCount(0);await expect(page.getByRole('button',{name:'查看任务说明 · 已归档',exact:true})).toHaveCount(0);await page.goto(taskHomeUrl);await page.getByRole('button',{name:'编辑说明',exact:true}).click();await page.getByRole('button',{name:'重新开启',exact:true}).click();await page.goto(conversationUrl);await expect(page.getByRole('textbox',{name:'发送消息'})).toBeEnabled();
    const picker = page.getByRole('button', { name: '对话保存位置', exact: true });
    await expect(page.locator('.new-chat-space-type')).toHaveText('任务');
    await picker.click(); const grouped = page.getByRole('menu', { name: '选择空间', exact: true });
    await expect(grouped.getByRole('group', { name: '任务空间', exact: true }).getByRole('menuitemradio')).toHaveText(['联合任务']);
    await expect(grouped.getByRole('group', { name: '个人空间', exact: true }).getByRole('menuitemradio')).toHaveText(['席位 A 私有']);
    page.once('dialog', dialog => dialog.accept()); await grouped.getByRole('menuitemradio', { name: '席位 A 私有', exact: true }).click();
    await expect(page.locator('.new-chat-space-type')).toHaveText('个人'); await expect(page.locator('.new-chat-space-name')).toHaveText('席位 A 私有'); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeEnabled();
    await page.getByRole('textbox', { name: '发送消息', exact: true }).fill('个人空间独立草稿'); await picker.click(); page.once('dialog', dialog => dialog.accept()); await grouped.getByRole('menuitemradio', { name: '联合任务', exact: true }).click();
    await expect(page.locator('.new-chat-space-type')).toHaveText('任务'); await expect(page.locator('.new-chat-space-name')).toHaveText('联合任务');
    await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toHaveValue('A 未发送草稿');
    for (const width of [1060,1440]) { await page.setViewportSize({width,height:960}); await picker.click(); await expect(grouped.getByRole('group', { name: '任务空间', exact: true })).toBeVisible(); await expect(grouped.getByRole('group', { name: '个人空间', exact: true })).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({path:test.info().outputPath(`grouping-mixed-menu-${width}.png`)}); await page.keyboard.press('Escape'); }
    await page.screenshot({path:'test-results/access-desktop.png',fullPage:true});
  } finally {await env.close();await second.close();}
});
test('same-browser logout and identity change clear private drafts in both tabs',async({page,context})=>{
  const env=await setup();await env.attach(page);const other=await context.newPage();await env.attach(other);
  try {
    await login(page,'a');await createTask(page,'私有笔记','private');await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button',{name:'在项目 私有笔记 中新建对话'}) }).hover(); await page.getByRole('button',{name:'在项目 私有笔记 中新建对话'}).click();await page.getByRole('textbox',{name:'发送消息'}).fill('只属于 A 的草稿');await other.goto('/');await expectAccount(other, 'a');
    await logout(page);await expect(other.getByRole('button',{name:'登录',exact:true})).toBeVisible();await page.getByLabel('席位', { exact: true }).selectOption('b');await page.getByLabel('密码',{exact:true}).fill('test-password-123');await page.getByRole('button',{name:'登录',exact:true}).click();await expectAccount(other, 'b');await createTask(page,'B 的独立空间','private');await page.locator('.workspace-group-heading').filter({has:page.getByRole('button',{name:'在项目 B 的独立空间 中新建对话'})}).hover();await page.getByRole('button',{name:'在项目 B 的独立空间 中新建对话'}).click();await expect(page.getByRole('textbox',{name:'发送消息'})).toHaveValue('');await expect(other.getByRole('button',{name:/私有笔记/})).toHaveCount(0);
  } finally {await env.close();await other.close();}
});

test('login reads the current CSRF token after another tab replaces the anonymous cookie',async({page,context})=>{
  const env=await setup();await env.attach(page);const other=await context.newPage();await env.attach(other);let loginPosts=0;
  page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/auth/login')loginPosts++;});
  try{
    await page.goto('/');await expect(page.getByLabel('席位',{exact:true})).toBeEnabled();await other.goto('/');await expect(other.getByLabel('席位',{exact:true})).toBeEnabled();
    // A late anonymous-session response can replace the shared cookie before
    // the original form hears a broadcast. Reproduce that replacement directly.
    const replaced=await other.evaluate(async()=>{const before=await (await fetch('/api/auth/session')).json();const response=await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':before.csrf},body:'{}'});const after=await response.json();return response.ok&&before.csrf!==after.csrf;});
    expect(replaced).toBe(true);
    await page.getByLabel('席位',{exact:true}).selectOption('b');await page.getByLabel('密码',{exact:true}).fill('test-password-123');await page.getByRole('button',{name:'登录',exact:true}).click();
    await expectAccount(page,'b');await expect(page.getByRole('button',{name:'登录',exact:true})).toHaveCount(0);expect(loginPosts).toBe(1);
  }finally{await env.close();await other.close();}
});


test('catalog managers maintain all work tasks while every seat owns its personal spaces', async ({ page, browser }) => {
  const env = await setup(true);
  const memberContext = await browser.newContext();
  const member = await memberContext.newPage();
  let memberModelRequests = 0;
  member.on('request', request => {
    if (new URL(request.url()).pathname === '/api/settings/model') memberModelRequests++;
  });
  await env.attach(page);
  await env.attach(member);
  try {
    await login(page, 'c');
    await createTask(page, '跨席位管理任务', 'public');
    await createTask(page, 'C 的个人资料', 'private');
    await logout(page);
    await login(page, 'a');
    await expect(page.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await expect(page.locator('.model-settings-form')).toHaveCount(0);
    await expect(page.locator('.account-settings-content')).toContainText('用户 a');
    await page.keyboard.press('Escape');

    await expect(page.getByRole('button', { name: '新建项目', exact: true })).toHaveCount(0);
    for (const [label, action] of [['任务空间', '新建任务空间'], ['个人空间', '新建个人空间']]) {
      const header = page.locator('.workspace-groups .section-label').filter({ hasText: label });
      const create = header.getByRole('button', { name: action, exact: true });
      await expect(create).toBeVisible();
      const headerBox = await header.boundingBox();
      const createBox = await create.boundingBox();
      expect(headerBox).not.toBeNull();
      expect(createBox).not.toBeNull();
      expect(createBox!.x).toBeGreaterThan(headerBox!.x + headerBox!.width / 2);
    }
    await expect(page.getByRole('button', { name: /C 的个人资料/ })).toHaveCount(0);
    await page.getByRole('button', { name: '进入项目：跨席位管理任务', exact: true }).click();await page.getByRole('button', { name: '任务说明', exact: true }).click();await page.getByRole('button', { name: '编辑说明', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '任务说明', exact: true })).toBeVisible();
    await expect(page.getByLabel('任务名称', { exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: '归档任务', exact: true })).toBeVisible();
    await page.getByLabel('目标与说明', { exact: true }).fill('由另一管理席位更新的目标');
    await page.getByRole('button', { name: '保存说明', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await createTask(page, 'A 的个人资料', 'private');

    await login(member, 'b');
    await member.getByRole('button', { name: '设置', exact: true }).click();
    const memberSettings = member.getByRole('navigation', { name: '设置分类' });
    await expect(memberSettings.getByRole('button', { name: '账户', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(memberSettings.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await expect(member.locator('.model-settings-form')).toHaveCount(0);
    await expect(member.locator('.account-settings-content')).toContainText('用户 b');
    await expect(member.locator('.account-settings-content')).toContainText('席位 b');
    await expect(member.locator('.account-settings-content').getByText('b', { exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: '退出登录', exact: true })).toBeVisible();
    expect(memberModelRequests).toBe(0);
    await member.keyboard.press('Escape');
    await expect(member.getByRole('button', { name: '设置', exact: true })).toBeFocused();
    await expect(member.getByRole('button', { name: '模型管理', exact: true })).toHaveCount(0);
    await member.goto('/models');
    await expect(member.getByRole('heading', { name: '无权访问模型管理', exact: true })).toBeVisible();
    await member.getByRole('button', { name: '返回首页', exact: true }).click();
    await expect(member).toHaveURL(/\/work$/);
    expect(memberModelRequests).toBe(0);
    await expect(member.getByRole('button', { name: '新建项目', exact: true })).toHaveCount(0);
    await expect(member.getByRole('button', { name: '新建任务空间', exact: true })).toHaveCount(0);
    await expect(member.getByRole('button', { name: '新建个人空间', exact: true })).toBeVisible();
    await expect(member.getByRole('button', { name: /[AC] 的个人资料/ })).toHaveCount(0);
    await member.getByRole('button', { name: '进入项目：跨席位管理任务', exact: true }).click();await member.getByRole('button', { name: '任务说明', exact: true }).click();
    await expect(member.getByRole('button', { name: '编辑说明', exact: true })).toHaveCount(0);
    await expect(member.locator('.task-description')).toContainText('由另一管理席位更新的目标');
    await expect(member.getByRole('button', { name: '保存说明', exact: true })).toHaveCount(0);
    await expect(member.getByRole('button', { name: '归档任务', exact: true })).toHaveCount(0);
    await member.keyboard.press('Escape');

    await createTask(member, 'B 的个人资料', 'private');
    await member.getByRole('button', { name: '进入项目：B 的个人资料', exact: true }).click();await member.getByRole('button', { name: '空间说明', exact: true }).click();await member.getByRole('button', { name: '编辑说明', exact: true }).click();
    await expect(member.getByRole('dialog', { name: '空间说明', exact: true })).toBeVisible();
    await expect(member.getByLabel('空间名称', { exact: true })).toBeEnabled();
    await member.getByLabel('空间名称', { exact: true }).fill('B 的个人笔记');
    await member.getByRole('button', { name: '保存说明', exact: true }).click();
    await expect(member.getByRole('dialog')).toBeHidden();
    await member.getByRole('button', { name: '进入项目：B 的个人笔记', exact: true }).click();await member.getByRole('button', { name: '空间说明', exact: true }).click();await member.getByRole('button', { name: '编辑说明', exact: true }).click();
    member.once('dialog', dialog => dialog.accept());
    await member.getByRole('button', { name: '归档空间', exact: true }).click();
    await expect(member.getByRole('dialog')).toBeHidden();
    await expect(member.getByRole('button', { name: '进入项目：B 的个人笔记', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /B 的个人/ })).toHaveCount(0);

    await page.getByRole('button', { name: '进入项目：跨席位管理任务', exact: true }).click();await page.getByRole('button', { name: '任务说明', exact: true }).click();await page.getByRole('button', { name: '编辑说明', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '归档任务', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('button', { name: '进入项目：跨席位管理任务', exact: true })).toHaveCount(0);
    await member.route('**/api/auth/logout', route => route.fulfill({
      status: 503,
      json: { error: { code: 'TEMPORARILY_UNAVAILABLE', message: '退出暂时失败，请重试' } },
    }), { times: 1 });
    await member.getByRole('button', { name: '设置', exact: true }).click();
    const settingsDialog = member.getByRole('dialog', { name: '设置', exact: true });
    member.once('dialog', dialog => dialog.accept());
    await settingsDialog.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(settingsDialog.getByRole('alert')).toHaveText('退出暂时失败，请重试');
    await expect(settingsDialog.locator('.account-settings-content')).toContainText('用户 b');
    await expect(member.getByRole('button', { name: '登录', exact: true })).toHaveCount(0);
    member.once('dialog', dialog => dialog.accept());
    await settingsDialog.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(member.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    expect(memberModelRequests).toBe(0);
  } finally {
    await env.close();
    await memberContext.close();
  }
});


test('task catalog groups preserve disclosure and hide all space entries in the desktop rail', async ({ page }) => {
  const env = await setup();
  await env.attach(page);
  let writes = 0;
  page.on('request', request => {
    if (['POST', 'PUT', 'DELETE'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/')) writes++;
  });
  try {
    await login(page, 'a');
    await createTask(page, '分组中的任务空间', 'public');
    await createTask(page, '分组中的个人空间', 'private');
    await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 分组中的个人空间 中新建对话', exact: true }) }).hover(); await page.getByRole('button', { name: '在项目 分组中的个人空间 中新建对话', exact: true }).click();
    const draft = page.getByRole('textbox', { name: '发送消息', exact: true });
    await draft.fill('折叠分组时保留当前草稿');
    const writesBeforeFolding = writes;
    const publicEntry = page.getByRole('button', { name: '进入项目：分组中的任务空间', exact: true });
    const privateEntry = page.getByRole('button', { name: '进入项目：分组中的个人空间', exact: true });
    for (const label of ['任务空间', '个人空间']) {
      const header = page.locator('.catalog-heading').filter({ hasText: label });
      const create = header.getByRole('button', { name: `新建${label}`, exact: true });
      await draft.focus();
      await page.mouse.move(900, 600);
      await expect(create).toHaveCSS('opacity', '0');
      await header.hover();
      await expect(create).toHaveCSS('opacity', '1');
      await page.mouse.move(900, 600);
      await header.getByRole('button', { name: `折叠${label}`, exact: true }).focus();
      await expect(create).toHaveCSS('opacity', '1');
      await page.keyboard.press('Tab');
      await expect(create).toBeFocused();
      await expect(create).toHaveCSS('opacity', '1');
    }

    await page.getByRole('button', { name: '折叠任务空间', exact: true }).click();
    await expect(page.getByRole('button', { name: '展开任务空间', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(publicEntry).toBeHidden();
    await expect(privateEntry).toBeVisible();
    await page.getByRole('button', { name: '折叠个人空间', exact: true }).click();
    await expect(privateEntry).toBeHidden();
    await page.getByRole('button', { name: '展开任务空间', exact: true }).click();
    await expect(publicEntry).toBeVisible();
    await expect(privateEntry).toBeHidden();
    const personalHeading = page.locator('.catalog-heading').filter({ hasText: '个人空间' });
    await personalHeading.hover();
    await personalHeading.getByRole('button', { name: '新建个人空间', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '新建个人空间', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('button', { name: '展开个人空间', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(privateEntry).toBeHidden();
    await expect(draft).toHaveValue('折叠分组时保留当前草稿');
    expect(writes).toBe(writesBeforeFolding);

    await page.getByRole('button', { name: '折叠侧边栏', exact: true }).click();
    await expect(publicEntry).toBeHidden();
    await expect(privateEntry).toBeHidden();
    const sidebar = page.locator('.sidebar');
    for (const action of ['新建任务空间', '新建个人空间']) {
      await expect(sidebar.getByRole('button', { name: action, exact: true })).toBeHidden();
    }
    const globalActions = sidebar.locator('button:visible');
    const actionCount = await globalActions.count();
    expect(actionCount).toBeGreaterThan(2);
    for (let index = 0; index < actionCount; index++) {
      await expect(globalActions.nth(index)).not.toHaveAttribute('aria-label', /进入项目|新建任务空间|新建个人空间/);
    }
    await page.getByRole('button', { name: '新建对话', exact: true }).focus();
    for (let index = 0; index < actionCount - 2; index++) await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeFocused();

    await page.getByRole('button', { name: '展开侧边栏', exact: true }).click();
    await expect(publicEntry).toBeVisible();
    await expect(privateEntry).toBeHidden();
    await expect(page.getByRole('button', { name: '展开个人空间', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(draft).toHaveValue('折叠分组时保留当前草稿');
    expect(writes).toBe(writesBeforeFolding);

    await page.setViewportSize({ width: 375, height: 812 });
    const menu = page.getByRole('button', { name: '打开会话列表', exact: true });
    await menu.click();
    const create = sidebar.getByRole('button', { name: '新建个人空间', exact: true });
    await expect(create).toHaveCSS('opacity', '1');
    await create.click();
    await expect(page.getByRole('dialog', { name: '新建个人空间', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.locator('.sidebar')).toHaveClass(/\bopen\b/);
    await expect(create).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.sidebar')).not.toHaveClass(/\bopen\b/);
    await expect(menu).toBeFocused();
  } finally {
    await env.close();
  }
});


test('directory outages show one content status, preserve navigation and drafts, and recover without writes', async ({ page }) => {
  const env = await setup();
  await env.attach(page);
  let failing = true;
  let writes = 0;
  try {
    await login(page, 'a');
    await createTask(page, '断连保留任务', 'public');
    await page.locator('.workspace-group-heading').filter({ has: page.getByRole('button', { name: '在项目 断连保留任务 中新建对话' }) }).hover(); await page.getByRole('button', { name: '在项目 断连保留任务 中新建对话' }).click();
    const composer = page.getByRole('textbox', { name: '发送消息' });
    await composer.fill('断连期间保留的草稿');
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') writes++; });
    await page.route('**/api/tasks', route => failing ? route.abort('failed') : route.fallback());
    await page.route(url => url.pathname === '/api/activity', route => failing ? route.abort('failed') : route.fallback());
    const status = page.getByRole('status', { name: '数据更新状态' });
    await expect(status).toContainText('暂时无法连接服务，正在重试。', { timeout: 10000 });
    await expect(status).toHaveCount(1);
    await expect(status.getByRole('button')).toHaveCount(0);
    await expect(page.locator('aside.sidebar').getByText(/Failed to fetch|暂时无法|重试/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '进入项目：断连保留任务' })).toBeVisible();
    await expect(composer).toHaveValue('断连期间保留的草稿');
    await expect(status.getByRole('button', { name: '重新连接' })).toBeVisible({ timeout: 10000 });
    await status.getByRole('button', { name: '重新连接' }).click();
    await expect(status).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds = await status.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
    await expect(composer).toBeInViewport();
    failing = false;
    await expect(status).toHaveCount(0, { timeout: 10000 });
    await expect(composer).toHaveValue('断连期间保留的草稿');
    expect(writes).toBe(0);
  } finally { await env.close(); }
});

test('task read errors remain scoped instead of reporting a disconnected service', async ({ page }) => {
  const env = await setup();
  await env.attach(page);
  let failing = true;
  try {
    await login(page, 'a');
    await createTask(page, '读取失败保留任务', 'public');
    await page.route('**/api/tasks', route => failing ? route.fulfill({ status: 500, json: { error: { code: 'READ_ERROR', message: 'internal diagnostics' } } }) : route.fallback());
    const status = page.getByRole('status', { name: '数据更新状态' });
    await expect(status).toContainText('任务列表暂时无法更新，正在重试。', { timeout: 10000 });
    await expect(status).not.toContainText('无法连接服务');
    await expect(page.getByText('internal diagnostics')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '进入项目：读取失败保留任务' })).toBeVisible();
    await page.getByRole('button', { name: '工作待办', exact: true }).click();
    await expect(status).toBeVisible();
    failing = false;
    await expect(status).toHaveCount(0, { timeout: 10000 });
  } finally { await env.close(); }
});


test('basemap preference survives logout and stays isolated between accounts',async({page})=>{
  const env=await setup();await env.attach(page);await localVectorTiles(page);
  await page.route('**/api/context/catalog',route=>route.fulfill({json:{systems:[{id:'basemap-test',name:'底图偏好测试',objectTypes:['road'],capabilities:['situation_current'],areas:[]}]}}));
  await page.route('**/api/context/situation',route=>route.fulfill({json:{systemId:'basemap-test',data:{systemId:'basemap-test',asOf:new Date().toISOString(),items:[],limit:100,nextCursor:null,hasMore:false,timeUnknownCount:0,unknownRefs:[]}}}));
  await page.route('**/api/context/map-config',route=>route.fulfill({json:basemapFixture(new URL(route.request().url()).origin)}));
  await page.route('**/test-tiles/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')}));
  const openMap=async()=>{await page.getByRole('button',{name:'态势地图',exact:true}).click();await expect(page.getByRole('group',{name:'底图视图'})).toBeVisible();};
  const view=(name:string)=>page.getByRole('group',{name:'底图视图'}).getByRole('button',{name,exact:true});
  try{
    await login(page,'a');await openMap();await expect(view('影像')).toHaveAttribute('aria-pressed','true');await view('路网').click();
    await logout(page);await login(page,'b');await openMap();await expect(view('影像')).toHaveAttribute('aria-pressed','true');await view('混合').click();
    await logout(page);await login(page,'a');await openMap();await expect(view('路网')).toHaveAttribute('aria-pressed','true');
    await page.reload();await expect(view('路网')).toHaveAttribute('aria-pressed','true');
  }finally{await env.close();}
});
