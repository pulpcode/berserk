import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { AccessStore } from '../src/access/store.js';
import { migrateAdministratorAccounts } from '../src/access/administrator-schema.js';
import { SystemRoles } from '../src/access/system-roles.js';
import { openDatabase } from '../src/access/database.js';
import { SessionService } from '../src/session/session-service.js';
import { createApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';
import { fakeRuntime, testConfig } from './pi/fake-runtime.js';
import type { AuthSession, TaskSpace } from '../src/contracts/access.js';

const cleanups:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const fn of cleanups.splice(0).reverse())await fn();});
async function setup(managers = ['a'], publicOrigin?: string, withAdministrator = false, reply?: Parameters<typeof fakeRuntime>[1]) {
  const dir=await mkdtemp(join(tmpdir(),'axon-access-'));cleanups.push(()=>rm(dir,{recursive:true,force:true}));
  const db=await openDatabase(dir);const store=new AccessStore(db);
  for(const name of ['a','b','c'])await store.saveAccount({username:name,displayName:name,seatId:name,seatName:`席位 ${name}`,password:'test-password-123',createPublicTask:managers.includes(name),manageModelSettings:name==='a'});
  if (withAdministrator) {
    migrateAdministratorAccounts(db);
    await store.saveAdministratorAccount({username:'system-admin',displayName:'管理员席',password:'test-password-123'});
  }
  db.close();
  const config=testConfig(dir,{chatStreamReconnect:!!reply,seatId:'a',publicOrigin,auth:{secret:'test-only-signing-key-at-least-32-characters',sessionMs:28800000}});
  const fake=await fakeRuntime(config,reply ?? (()=>({text:'任务处理完成'}))); const lab=await SessionService.create(config,fake.runtime);const app=await createApp(lab);cleanups.push(()=>app.close());
  return {app,lab,dir,config,fake};
}
async function login(app:FastifyInstance,name:string) {
  let boot=await app.inject('/api/auth/session'); let cookie=boot.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
  const anonymous=cookie;
  boot=await app.inject({method:'POST',url:'/api/auth/login',headers:{cookie,origin:'http://localhost:4310','x-csrf-token':boot.json<AuthSession>().csrf!},payload:{username:name,password:'test-password-123'}});
  expect(boot.statusCode,boot.body).toBe(200);cookie=boot.cookies.map(c=>`${c.name}=${c.value}`).join('; ');expect(cookie).not.toBe(anonymous);
  expect(boot.headers['set-cookie']).toContain('HttpOnly');
  expect(boot.headers['set-cookie']).toContain('SameSite=Strict');
  const auth=boot.json<AuthSession>();
  const headers={cookie,origin:'http://localhost:4310','x-csrf-token':auth.csrf!,'x-axon-view':auth.viewId!};
  return {auth,headers,call:(url:string,payload?:object,method:'POST'|'PUT'|'DELETE'='POST')=>app.inject({url,method:payload===undefined?'GET':method,headers,...(payload===undefined?{}:{payload})})};
}
const input=(visibility:'public'|'private'='public')=>({title:'联合任务',goal:'汇总资料形成计划',visibility,clientActionId:randomUUID()});
describe('authenticated task scopes',()=>{
  it('accepts a ten-character password and rejects values outside the supported range', async () => {
    const dir=await mkdtemp(join(tmpdir(),'axon-password-'));cleanups.push(()=>rm(dir,{recursive:true,force:true}));
    const db=await openDatabase(dir);const store=new AccessStore(db);
    try {
      const account={username:'boundary',displayName:'Boundary',seatId:'boundary',seatName:'Boundary',password:'test-pass!',createPublicTask:false,manageModelSettings:false};
      for(const password of ['x'.repeat(9),'x'.repeat(257)])await expect(store.saveAccount({...account,password})).rejects.toThrow('10～256');
      await store.saveAccount(account);
      expect((await store.authenticate(account.username,account.password))?.seatId).toBe(account.seatId);
      expect(await store.authenticate(account.username,'wrong-pass')).toBeUndefined();
    } finally { db.close(); }
  });

  it('publishes only enabled seat labels and authenticates the selected seat with its own password', async () => {
    const {app,lab}=await setup();
    await lab.access!.saveAccount({username:'different-login',displayName:'隐藏账号名称',seatId:'seat-d',seatName:'演示席',password:'different-password-123',createPublicTask:false,manageModelSettings:false});
    lab.access!.disable('c');
    const boot=await app.inject('/api/auth/session');
    expect(boot.json<AuthSession>().loginSeats).toEqual([{id:'a',name:'席位 a'},{id:'b',name:'席位 b'},{id:'seat-d',name:'演示席'}]);
    for(const hidden of ['different-login','隐藏账号名称','responsibility','manageModelSettings','controlScenarios','password_hash','salt']) expect(boot.body).not.toContain(hidden);
    const headers={cookie:boot.cookies.map(c=>`${c.name}=${c.value}`).join('; '),origin:'http://localhost:4310','x-csrf-token':boot.json<AuthSession>().csrf!};
    const attempt=(payload:object)=>app.inject({url:'/api/auth/login',method:'POST',headers,payload});
    for(const payload of [{seatId:'missing',password:'test-password-123'},{seatId:'c',password:'test-password-123'},{seatId:'seat-d',password:'test-password-123'}]) {
      const response=await attempt(payload);expect(response.statusCode).toBe(401);expect(response.json().error).toEqual({code:'INVALID_CREDENTIALS',message:'席位或密码不正确。'});
    }
    expect((await attempt({seatId:'seat-d',username:'a',password:'test-password-123'})).statusCode).toBe(400);
    const logged=await attempt({seatId:'seat-d',password:'different-password-123'});
    expect(logged.statusCode,logged.body).toBe(200);
    expect(logged.json<AuthSession>().identity).toMatchObject({username:'different-login',seatId:'seat-d',seatName:'演示席',manageModelSettings:false});
    expect(logged.json<AuthSession>().loginSeats).toBeUndefined();
    expect(logged.cookies[0].value).not.toBe(boot.cookies[0].value);
  });
  it('returns only an explicitly granted scenario capability and rechecks it on the current authenticated identity', async () => {
    const {app,lab}=await setup();
    await lab.access!.saveAccount({username:'director',displayName:'导演操作员',seatId:'seat-director',seatName:'导演席',password:'test-password-123',createPublicTask:false,manageModelSettings:false,controlScenarios:true});
    const overall=await login(app,'a'),director=await login(app,'director');
    expect(overall.auth.identity).toMatchObject({createPublicTask:true,manageModelSettings:true,controlScenarios:false});
    expect(director.auth.identity).toMatchObject({seatId:'seat-director',controlScenarios:true,createPublicTask:false,manageModelSettings:false});
    lab.access!.db.prepare('UPDATE seats SET control_scenarios=0 WHERE id=?').run('seat-director');
    expect((await director.call('/api/auth/session')).json<AuthSession>().identity?.controlScenarios).toBe(false);
    lab.access!.disable('director');
    expect((await director.call('/api/tasks')).statusCode).toBe(401);
  });
  it('allows explicit HTTP access without weakening login, CSRF or origin checks', async () => {
    const origin='http://192.0.2.10:4310',host='192.0.2.10:4310';
    const {app}=await setup(['a'],origin);
    for(const headers of [{host:'untrusted.example'},{host:'192.0.2.10:4311'},{host,origin:'http://untrusted.example'},{host,origin:'null'}]) {
      expect((await app.inject({url:'/api/auth/session',headers})).statusCode).toBe(403);
    }
    expect((await app.inject({url:'/api/tasks',headers:{host}})).statusCode).toBe(401);
    const boot=await app.inject({url:'/api/auth/session',headers:{host}});
    expect(boot.statusCode).toBe(200);
    const cookie=boot.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
    const payload={username:'a',password:'test-password-123'};
    expect((await app.inject({method:'POST',url:'/api/auth/login',headers:{host,origin,cookie},payload})).statusCode).toBe(403);
    const logged=await app.inject({method:'POST',url:'/api/auth/login',headers:{host,origin,cookie,'x-csrf-token':boot.json<AuthSession>().csrf!},payload});
    expect(logged.statusCode,logged.body).toBe(200);
    const auth=logged.json<AuthSession>();
    const headers={host,origin,cookie:logged.cookies.map(c=>`${c.name}=${c.value}`).join('; '),'x-csrf-token':auth.csrf!,'x-axon-view':auth.viewId!};
    expect((await app.inject({method:'POST',url:'/api/tasks',headers,payload:input('private')})).statusCode).toBe(200);
    expect((await app.inject('/api/health')).statusCode).toBe(200);
  });
  it('limits model configuration to independent administrators while seats select a safe model for their own idle conversations', async () => {
    const { app, lab, config, dir } = await setup(['a'], undefined, true);
    const roles = new SystemRoles(lab.access!.db);
    roles.grant('a');
    const admin = await login(app, 'system-admin');
    const a = await login(app, 'a'), b = await login(app, 'b');
    expect((await app.inject('/api/models')).statusCode).toBe(401);
    expect((await app.inject('/api/settings/models')).statusCode).toBe(401);
    expect(a.auth.identity?.manageModelSettings).toBe(true);
    expect(roles.has(a.auth.identity!.userId)).toBe(true);
    const initial = (await admin.call('/api/settings/models')).json();
    const settings = { provider: config.provider, model: config.model, baseUrl: 'https://alternate.invalid/v1', apiKey: 'catalog-test-only-secret', expectedVersion: initial.version, contextWindow: 65536, maxOutputTokens: 2048 };
    const added = await admin.call('/api/settings/models', settings);
    expect(added.statusCode, added.body).toBe(201);
    const profile = added.json();
    const safe = await b.call('/api/models');
    expect(safe.statusCode).toBe(200);
    expect(safe.json()).toMatchObject({ defaultModelId: 'default', models: [{ id: 'default' }, { id: profile.id }] });
    for (const hidden of ['baseUrl', 'apiKey', config.apiKey, config.baseUrl, settings.apiKey, settings.baseUrl]) expect(safe.payload).not.toContain(hidden);
    const taskA = (await a.call('/api/tasks', input('private'))).json<TaskSpace>();
    const taskB = (await b.call('/api/tasks', input('private'))).json<TaskSpace>();
    const wa = (await a.call(`/api/tasks/${taskA.id}/workspace`, {})).json();
    const wb = (await b.call(`/api/tasks/${taskB.id}/workspace`, {})).json();
    const sa = (await a.call('/api/sessions', { workspaceId: wa.id })).json();
    const sb = (await b.call('/api/sessions', { workspaceId: wb.id, modelId: profile.id })).json();
    expect(sa.modelId).toBe('default');
    for (const seat of [a, b]) {
      for (const url of ['/api/settings/model', '/api/settings/models']) expect((await seat.call(url)).statusCode).toBe(403);
      expect((await seat.call('/api/settings/models', { ...settings, expectedVersion: profile.version })).statusCode).toBe(403);
      for (const url of ['/api/settings/model', `/api/settings/models/${profile.id}`]) expect((await seat.call(url, { ...settings, expectedVersion: profile.version }, 'PUT')).statusCode).toBe(403);
    }
    expect((await admin.call('/api/settings/model')).statusCode).toBe(200);
    expect((await admin.call('/api/settings/models')).json().models).toHaveLength(2);
    expect(sb.modelId).toBe(profile.id);
    expect((await b.call(`/api/sessions/${sa.id}/model`, { modelId: profile.id }, 'PUT')).statusCode).toBe(404);
    expect((await a.call(`/api/sessions/${sb.id}/model`, { modelId: 'default' }, 'PUT')).statusCode).toBe(404);
    expect((await b.call(`/api/sessions/${sb.id}/model`, { modelId: 'default' }, 'PUT')).json().modelId).toBe('default');
    for (const extra of [{ provider: 'foreign' }, { apiKey: 'injected' }, { baseUrl: 'https://elsewhere.invalid' }]) {
      expect((await b.call(`/api/sessions/${sb.id}/model`, { modelId: profile.id, ...extra }, 'PUT')).statusCode).toBe(400);
    }
    const pending = lab.start(sb.id, '预留中的会话', {}, 'b');
    expect((await b.call(`/api/sessions/${sb.id}/model`, { modelId: profile.id }, 'PUT')).json().error.code).toBe('SESSION_BUSY');
    expect((await admin.call('/api/settings/models', { ...settings, expectedVersion: profile.version })).json().error.code).toBe('MODEL_SETTINGS_BUSY');
    await pending.run(() => {});
    lab.backgroundHooks = { isSessionReserved: id => id === sb.id, isActive: () => false };
    expect((await b.call(`/api/sessions/${sb.id}/model`, { modelId: profile.id }, 'PUT')).json().error.code).toBe('SESSION_BUSY');
    lab.backgroundHooks = undefined;
    expect((await b.call(`/api/sessions/${sb.id}/model`, { modelId: profile.id }, 'PUT')).json().modelId).toBe(profile.id);
    expect(lab.get(sa.id, 'a').modelId).toBe('default');
    const settingsPath = join(dir, 'model-settings.json');
    const saved = await readFile(settingsPath);
    roles.revoke('system-admin');
    expect((await admin.call('/api/settings/models')).statusCode).toBe(401);
    expect((await admin.call('/api/settings/models', { ...settings, expectedVersion: profile.version })).statusCode).toBe(401);
    expect(await readFile(settingsPath)).toEqual(saved);
    roles.revoke('a');
    expect((await a.call('/api/models')).statusCode).toBe(200);
    expect((await a.call('/api/settings/models')).statusCode).toBe(403);
  });

  it('guards system default changes and persists personal model choices for the signed-in account', async () => {
    const { app, lab, config } = await setup(['a'], undefined, true);
    const admin = await login(app, 'system-admin');
    const a = await login(app, 'a'), b = await login(app, 'b');
    const catalog = lab.modelCatalog();
    const created = await admin.call('/api/settings/models', { provider: config.provider, model: 'personal-test-model', baseUrl: config.baseUrl,
      apiKey: 'personal-test-key', expectedVersion: catalog.version, contextWindow: 65536, maxOutputTokens: 512 });
    expect(created.statusCode, created.body).toBe(201);
    const { id: modelId, version: expectedVersion, model, platformId } = created.json();
    const defaultPath = '/api/settings/default-model';
    const preferencePath = '/api/me/preferences/model';
    const system = { revision: 0, choice: { mode: 'system' } };
    const choice = { mode: 'model', modelId };
    const update = { expectedRevision: 0, choice };
    expect((await app.inject(preferencePath)).statusCode).toBe(401);
    expect((await a.call(defaultPath, { modelId, expectedVersion }, 'PUT')).statusCode).toBe(403);
    expect((await admin.call(preferencePath)).json()).toEqual(system);
    expect((await a.call(preferencePath)).json()).toEqual(system);
    expect((await a.call(preferencePath, { ...update, userId: b.auth.identity!.userId }, 'PUT')).statusCode).toBe(400);
    for (const [headers, error] of [
      [{ ...a.headers, 'x-csrf-token': '' }, 'CSRF_REJECTED'],
      [{ ...a.headers, origin: 'https://untrusted.invalid' }, 'ORIGIN_REJECTED'],
      [{ ...a.headers, 'x-axon-view': 'stale-page' }, 'IDENTITY_CHANGED'],
    ] as const) {
      const rejected = await app.inject({ method: 'PUT', url: preferencePath, headers, payload: update });
      expect(rejected.json().error.code).toBe(error);
    }
    const saved = await a.call(preferencePath, update, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ revision: 1, choice });
    expect((await a.call(preferencePath, update, 'PUT')).json().error.code).toBe('PREFERENCE_CONFLICT');
    expect((await b.call(preferencePath)).json()).toEqual(system);
    expect((await admin.call(preferencePath)).json()).toEqual(system);

    const movedDefault = await admin.call(defaultPath, { modelId, expectedVersion }, 'PUT');
    expect(movedDefault.statusCode, movedDefault.body).toBe(200);
    expect(movedDefault.json().defaultModelId).toBe(modelId);
    expect((await b.call('/api/models')).json().defaultModelId).toBe(modelId);
    const reopenedTab = await login(app, 'a');
    expect((await reopenedTab.call(preferencePath)).json()).toEqual({ revision: 1, choice });
    const reset = await reopenedTab.call(preferencePath, { expectedRevision: 1, choice: { mode: 'system' } }, 'PUT');
    expect(reset.json()).toEqual({ revision: 2, choice: { mode: 'system' } });
    expect((await a.call(preferencePath)).json()).toEqual(reset.json());
    expect((await admin.call(preferencePath, { expectedRevision: 0, choice }, 'PUT')).json()).toEqual({ revision: 1, choice });
    expect((await b.call(preferencePath)).json()).toEqual(system);
    const disabled = await admin.call(`/api/settings/models/${modelId}`, { model, platformId, enabled: false, expectedVersion: movedDefault.json().version }, 'PUT');
    expect(disabled.statusCode, disabled.body).toBe(200);
    expect((await b.call(preferencePath, update, 'PUT')).json().error.code).toBe('MODEL_UNAVAILABLE');
    await app.close();

    const restarted = await createApp(await SessionService.create(config));
    cleanups.push(() => restarted.close());
    expect((await restarted.inject({ url: preferencePath, headers: admin.headers })).json()).toEqual({ revision: 1, choice });
    expect((await restarted.inject({ url: preferencePath, headers: b.headers })).json()).toEqual(system);
  });

  it('exposes platform management only to administrators and keeps an unconfigured Kimi profile unavailable', async () => {
    const { app, lab } = await setup(['a'], undefined, true);
    const admin = await login(app, 'system-admin'), legacy = await login(app, 'a'), member = await login(app, 'b');
    const catalog = (await admin.call('/api/settings/models')).json();
    const input = {name:'Kimi Code',provider:'kimi-coding',baseUrl:'https://api.kimi.com/coding/',api:'anthropic-messages',enabled:false,expectedVersion:catalog.version};
    for(const actor of [legacy,member]) {
      expect((await actor.call('/api/settings/platforms')).statusCode).toBe(403);
      expect((await actor.call('/api/settings/platforms', input)).statusCode).toBe(403);
    }
    const noCsrf = await app.inject({url:'/api/settings/platforms',method:'POST',headers:{cookie:admin.headers.cookie,origin:admin.headers.origin,'x-axon-view':admin.headers['x-axon-view']},payload:input});
    expect(noCsrf.statusCode).toBe(403);
    const stale = await app.inject({url:'/api/settings/platforms',method:'POST',headers:{...admin.headers,'x-axon-view':'stale-view'},payload:input});
    expect(stale.statusCode).toBe(409);
    const created = await admin.call('/api/settings/platforms', input); expect(created.statusCode,created.body).toBe(201);
    const platform = created.json(); expect(platform).toMatchObject({name:'Kimi Code',configured:false,enabled:false,api:'anthropic-messages'});
    expect(platform.apiKey).toBeUndefined();
    const directory = `/api/settings/platforms/${platform.id}/models`;
    expect((await member.call(directory)).statusCode).toBe(403);
    expect((await member.call(directory, { expectedVersion: platform.version, modelIds: ['other'] })).statusCode).toBe(403);
    expect((await admin.call(directory)).json().error.code).toBe('MODEL_NOT_CONFIGURED');
    const specPath = `/api/settings/platforms/${platform.id}/model-spec?model=kimi-for-coding`;
    expect((await member.call(specPath)).statusCode).toBe(403);
    expect((await admin.call(specPath)).statusCode).toBe(200);
    expect((await admin.call(`/api/settings/platforms/${platform.id}`,input,'PUT')).json().error.code).toBe('MODEL_SETTINGS_CONFLICT');
    const model = await admin.call('/api/settings/models',{platformId:platform.id,model:'k3.1-pro',displayName:'Kimi K3.1 Pro',enabled:false,usageConfirmed:false,thinkingLevels:[],thinkingLevelMap:{off:null},expectedVersion:platform.version});
    expect(model.statusCode,model.body).toBe(201); expect(model.json()).toMatchObject({configured:false,contextReady:false,available:false,platformId:platform.id});
    const choices = await member.call('/api/models'); expect(choices.statusCode).toBe(200);
    for(const hidden of ['baseUrl','credentialEnv','BERSERK_TEST_UNSET_KIMI_KEY','api.kimi.com']) expect(choices.body).not.toContain(hidden);
    expect(choices.json().models.find((item:{id:string})=>item.id===model.json().id)).toMatchObject({available:false});
    const imported = await admin.call(directory, { expectedVersion: model.json().version, modelIds: ['k3.1-pro', 'platform-model', 'platform-model'] });
    expect(imported.statusCode, imported.body).toBe(200);
    const models = imported.json().models.filter((item: { platformId: string }) => item.platformId === platform.id);
    expect(models).toHaveLength(2);
    expect(models[0].id).toBe(model.json().id);
    expect(models[1]).toMatchObject({ model: 'platform-model', available: false, enabled: false, usageConfirmed: false });
    expect((await admin.call(directory, { expectedVersion: model.json().version, modelIds: ['stale-model'] })).json().error.code).toBe('MODEL_SETTINGS_CONFLICT');
    const testPath = `/api/settings/platforms/${platform.id}/test`;
    for (const actor of [legacy, member]) expect((await actor.call(testPath, {})).statusCode).toBe(403);
    const { ['x-csrf-token']: _testCsrf, ...testHeaders } = admin.headers; void _testCsrf;
    expect((await app.inject({ url: testPath, method: 'POST', headers: testHeaders })).json().error.code).toBe('CSRF_REJECTED');
    expect((await admin.call(testPath, {})).json().error.code).toBe('MODEL_NOT_CONFIGURED');
    const modelPath = `/api/settings/models/${models[1].id}`;
    const deleteModelInput = { expectedVersion: imported.json().version };
    for (const actor of [legacy, member]) expect((await actor.call(modelPath, deleteModelInput, 'DELETE')).statusCode).toBe(403);
    expect((await app.inject({ url: modelPath, method: 'DELETE', headers: testHeaders, payload: deleteModelInput })).json().error.code).toBe('CSRF_REJECTED');
    const deletedModel = await admin.call(modelPath, deleteModelInput, 'DELETE');
    expect(deletedModel.statusCode, deletedModel.body).toBe(200);
    expect(deletedModel.json().models.map((item: { id: string }) => item.id)).not.toContain(models[1].id);
    const path = `/api/settings/platforms/${platform.id}`;
    const inputDelete = { expectedVersion: deletedModel.json().version };
    for (const actor of [legacy, member]) expect((await actor.call(path, inputDelete, 'DELETE')).statusCode).toBe(403);
    const { ['x-csrf-token']: _csrf, ...headers } = admin.headers; void _csrf;
    expect((await app.inject({ url: path, method: 'DELETE', headers, payload: inputDelete })).json().error.code).toBe('CSRF_REJECTED');
    expect((await admin.call(path, { expectedVersion: platform.version }, 'DELETE')).json().error.code).toBe('MODEL_SETTINGS_CONFLICT');
    expect((await admin.call(`/api/settings/platforms/${lab.modelSettings().platformId}`, inputDelete, 'DELETE')).json().error.code).toBe('DEFAULT_MODEL_PLATFORM');
    const removed = await admin.call(path, inputDelete, 'DELETE');
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().platforms.map((item: { id: string }) => item.id)).not.toContain(platform.id);
    expect(removed.json().models.map((item: { id: string }) => item.id)).toEqual(['default']);
    expect(lab.workspaces.listAll()).toHaveLength(0);
  });

  it('requires explicit production credentials and rejects test-seat bypass, CSRF and stale views',async()=>{
    expect(()=>loadConfig({})).toThrow('初始化');
    expect(()=>loadConfig({LAB_SESSION_SECRET:'x'.repeat(40),LAB_TEST_SEATS:'[]'})).toThrow('LAB_TEST_SEATS');
    const {app}=await setup();
    for(const url of ['/api/info','/api/activity','/api/workspaces','/api/test-seats/a/activity'])expect((await app.inject(url)).statusCode).toBe(401);
    const a=await login(app,'a');expect(a.auth.identity?.seatId).toBe('a');
    expect((await a.call('/api/test-seats/b/activity')).statusCode).toBe(404);
    expect((await app.inject({method:'POST',url:'/api/tasks',headers:{cookie:a.headers.cookie,origin:a.headers.origin},payload:input()})).statusCode).toBe(403);
    const b=await login(app,'b');expect((await app.inject({method:'POST',url:'/api/tasks',headers:{...b.headers,'x-axon-view':a.auth.viewId!},payload:input('private')})).statusCode).toBe(409);
    expect((await b.call('/api/tasks',input())).statusCode).toBe(403);
    expect((await b.call('/api/settings/model',{provider:'deepseek',model:'deepseek-flash',baseUrl:'https://api.deepseek.com',expectedVersion:randomUUID()},'PUT')).statusCode).toBe(403);
    const logout=await a.call('/api/auth/logout',{});
    expect(logout.statusCode).toBe(200);expect(logout.json().identity).toBeUndefined();
    const anonymousCookie=logout.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
    const tabs=await Promise.all([1,2].map(()=>app.inject({url:'/api/auth/session',headers:{cookie:anonymousCookie}})));
    expect(tabs.map(r=>r.json().csrf)).toEqual([logout.json().csrf,logout.json().csrf]);
    expect((await a.call('/api/activity')).statusCode).toBe(401);
  });
  it('keeps public metadata separate from per-seat histories and files, and preserves native task context',async()=>{
    const {app,lab,dir,fake}=await setup();const a=await login(app,'a'),b=await login(app,'b');
    lab.access!.disable('c');
    expect(lab.workspaces.listAll()).toHaveLength(0);
    const publicInput=input();const task=(await a.call('/api/tasks',publicInput)).json<TaskSpace>();
    expect(task.id).toBeTruthy();expect((await a.call('/api/tasks',publicInput)).json().id).toBe(task.id);
    expect((await a.call('/api/tasks',{...publicInput,title:'不同'})).statusCode).toBe(409);
    const privateTask=(await a.call('/api/tasks',input('private'))).json<TaskSpace>();
    expect((await b.call('/api/tasks')).json().map((x:TaskSpace)=>x.id)).toEqual([task.id]);
    for(const suffix of ['', '/workspace'])expect((await b.call(`/api/tasks/${privateTask.id}${suffix}`,suffix?{}:undefined)).statusCode).toBe(404);
    expect(lab.workspaces.listAll()).toHaveLength(0);
    const wa=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json(),wb=(await b.call(`/api/tasks/${task.id}/workspace`,{})).json();expect(wa.id).not.toBe(wb.id);
    await writeFile(join(dir,'workspaces',wa.id,'files','私密.txt'),'only A');
    expect((await b.call(`/api/workspaces/${wa.id}/files`)).statusCode).toBe(404);
    const sa=(await a.call('/api/sessions',{workspaceId:wa.id})).json();
    expect((await b.call(`/api/sessions/${sa.id}`)).statusCode).toBe(404);
    const stream=await a.call(`/api/sessions/${sa.id}/messages`,{text:'请继续'});expect(stream.body).toContain('response.completed');
    expect(lab.get(sa.id,'a').lastResult?.status).toBe('succeeded');
    expect(fake.calls.at(-1)!.context.systemPrompt).toContain('"id":"b","name":"席位 b"');
    expect(fake.calls.at(-1)!.context.systemPrompt).not.toContain('"id":"c","name":"席位 c"');
    expect(fake.calls.at(-1)!.context.systemPrompt).not.toContain('可分派测试席位：undefined');
    const resources=await a.call(`/api/sessions/${sa.id}/requests/${lab.get(sa.id,'a').lastResult!.requestId}/resources`);expect(resources.json().task.goal).toBe(task.goal);
    const edited=await a.call(`/api/tasks/${task.id}`,{revision:1,title:'新的任务名称',goal:'新目标'},'PUT');expect(edited.statusCode).toBe(200);
    expect((await b.call('/api/workspaces')).json().workspaces[0].name).toBe('新的任务名称');
    expect((await a.call(`/api/tasks/${task.id}`,{revision:1,title:'旧修改',goal:'x'},'PUT')).statusCode).toBe(409);
    lab.access!.disable('b');
    await a.call(`/api/sessions/${sa.id}/messages`,{text:'现在可以指派给谁'});
    expect(fake.calls.at(-1)!.context.systemPrompt).not.toContain('"id":"b","name":"席位 b"');
  });
  it('lets task managers edit, archive and reopen another seat public task without gaining workspace or private access',async()=>{
    const {app,lab}=await setup(['a','b']);const a=await login(app,'a'),b=await login(app,'b');
    const task=(await a.call('/api/tasks',input())).json<TaskSpace>();
    const privateTask=(await a.call('/api/tasks',input('private'))).json<TaskSpace>();
    const workspace=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json();
    const session=(await a.call('/api/sessions',{workspaceId:workspace.id})).json();
    expect((await b.call(`/api/workspaces/${workspace.id}/files`)).statusCode).toBe(404);
    expect((await b.call(`/api/sessions/${session.id}`)).statusCode).toBe(404);
    for(const suffix of ['', '/workspace', '/archive', '/reopen']) {
      const result=await b.call(`/api/tasks/${privateTask.id}${suffix}`,suffix===''?undefined:suffix==='/workspace'?{}:{revision:1});
      expect(result.statusCode).toBe(404);
    }
    expect((await b.call(`/api/tasks/${privateTask.id}`,{revision:1,title:'不可修改',goal:''},'PUT')).statusCode).toBe(404);
    const edited=await b.call(`/api/tasks/${task.id}`,{revision:1,title:'统一调整后的任务',goal:'更新目标'},'PUT');
    expect(edited.statusCode,edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ownerSeatId:'a',createdByUserId:a.auth.identity!.userId,updatedByUserId:b.auth.identity!.userId,revision:2});
    const release=lab.workspaces.acquireWrite(workspace.id,'a');
    expect((await b.call(`/api/tasks/${task.id}/archive`,{revision:2})).statusCode).toBe(409);release();
    const archived=await b.call(`/api/tasks/${task.id}/archive`,{revision:2});
    expect(archived.statusCode,archived.body).toBe(200);expect(archived.json()).toMatchObject({state:'archived',revision:3,updatedByUserId:b.auth.identity!.userId});
    const reopened=await b.call(`/api/tasks/${task.id}/reopen`,{revision:3});
    expect(reopened.statusCode,reopened.body).toBe(200);expect(reopened.json()).toMatchObject({state:'active',revision:4,updatedByUserId:b.auth.identity!.userId});
  });
  it('requires the public management capability even for its creator while keeping own private spaces manageable',async()=>{
    const {app,lab}=await setup(['a','b']);const a=await login(app,'a'),b=await login(app,'b');
    const task=(await a.call('/api/tasks',input())).json<TaskSpace>();
    lab.access!.db.prepare('UPDATE seats SET create_public=0 WHERE id=?').run('a');
    expect((await a.call('/api/tasks',input())).statusCode).toBe(403);
    expect((await a.call(`/api/tasks/${task.id}`,{revision:1,title:'撤权后修改',goal:'新目标'},'PUT')).statusCode).toBe(403);
    expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(403);
    expect((await b.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(200);
    expect((await a.call(`/api/tasks/${task.id}/reopen`,{revision:2})).statusCode).toBe(403);
    const privateResult=await a.call('/api/tasks',input('private'));
    expect(privateResult.statusCode,privateResult.body).toBe(200);const privateTask=privateResult.json<TaskSpace>();
    expect((await a.call(`/api/tasks/${privateTask.id}`,{revision:1,title:'自己的个人空间',goal:''},'PUT')).statusCode).toBe(200);
    expect((await a.call(`/api/tasks/${privateTask.id}/archive`,{revision:2})).statusCode).toBe(200);
    expect((await a.call(`/api/tasks/${privateTask.id}/reopen`,{revision:3})).statusCode).toBe(200);
  });
  it('rechecks live stream access after logout while a second authorized observer keeps receiving the same turn', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    async function* chunks() { await gate; yield '撤销后生成的正文'; }
    const { app, fake } = await setup(['a'], undefined, false, () => ({textChunks:chunks()}));
    const address = await app.listen({ host:'127.0.0.1', port:0 });
    const [first, second] = await Promise.all([login(app,'a'), login(app,'a')]);
    const task = (await first.call('/api/tasks', input())).json<TaskSpace>();
    const workspace = (await first.call(`/api/tasks/${task.id}/workspace`, {})).json();
    const session = (await first.call('/api/sessions', {workspaceId:workspace.id})).json();
    const base = `/api/sessions/${session.id}`;
    const send = await first.call(base + '/submissions', {text:'开始', submissionId:randomUUID()});
    expect(send.statusCode).toBe(202);
    const path = `${base}/requests/${send.json().requestId}`;
    const observe = async (headers: typeof first.headers) => {
      const response = await fetch(address + path + '/events', { headers, signal:AbortSignal.timeout(8000) });
      expect(response.status).toBe(200);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      expect((await reader.read()).value).toContain('"type":"ready"');
      return reader;
    };
    try {
      const [revoked, authorized] = await Promise.all([observe(first.headers), observe(second.headers)]);
      expect((await first.call('/api/auth/logout', {})).statusCode).toBe(200);
      release();
      let disclosed = '';
      try {
        for (;;) { const read = await revoked.read(); if (read.done) break; disclosed += read.value; }
      } catch (error) { expect(error).toBeInstanceOf(TypeError); }
      expect(disclosed).not.toContain('撤销后生成的正文');
      let retained = '';
      for (;;) { const read = await authorized.read(); if (read.done) break; retained += read.value; }
      expect(retained).toContain('撤销后生成的正文');
      expect(retained).toContain('"type":"settled"');
      expect((await first.call(path + '/state')).statusCode).toBe(401);
      expect((await second.call(path + '/state')).json().status).toBe('succeeded');
      expect(fake.calls).toHaveLength(1);
    } finally { release(); }
  });
  it('holds archive admission across execution and uploads, with history readable after archiving',async()=>{
    const {app,lab}=await setup();const a=await login(app,'a');const task=(await a.call('/api/tasks',input())).json<TaskSpace>();const w=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json();
    const s=(await a.call('/api/sessions',{workspaceId:w.id})).json();const execution=lab.start(s.id,'continue',{},'a');
    expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(409);
    await execution.run(()=>{});
    const release=lab.workspaces.acquireWrite(w.id,'a');expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(409);release();
    expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(200);
    expect((await a.call(`/api/sessions/${s.id}`)).statusCode).toBe(200);
    expect((await a.call('/api/sessions',{workspaceId:w.id})).statusCode).toBe(409);
    expect((await a.call(`/api/workspaces/${w.id}/uploads`,{name:'x.txt',size:1})).statusCode).toBe(409);
    expect((await a.call(`/api/sessions/${s.id}/messages`,{text:'new'})).statusCode).toBe(409);
    expect((await a.call(`/api/tasks/${task.id}/reopen`,{revision:2})).statusCode).toBe(200);
    expect((await a.call('/api/sessions',{workspaceId:w.id})).statusCode).toBe(200);
  });
  it('keeps handoff participants private and refuses private task assignments',async()=>{
    const {app}=await setup();const a=await login(app,'a'),b=await login(app,'b'),c=await login(app,'c');
    for(const visibility of ['private','public'] as const){
      const task=(await a.call('/api/tasks',input(visibility))).json<TaskSpace>();const workspace=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json();
      const result=await a.call('/api/work-items/prepare',{clientActionId:randomUUID(),kind:'assign',taskSpaceId:task.id,payload:{workspaceId:workspace.id,assigneeSeatId:'b',title:'编制文件',goal:'完成汇总',inputPaths:[]}});
      if(visibility==='private'){expect(result.statusCode,result.body).toBe(403);continue;}
      expect(result.statusCode,result.body).toBe(200);const action=result.json();
      expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(409);
      const receipt=(await a.call(`/api/work-actions/${action.operationId}/commit`,{confirm:true})).json();expect(receipt.workItemId).toBeTruthy();
      expect((await b.call(`/api/work-items/${receipt.workItemId}`)).statusCode).toBe(200);
      expect((await c.call(`/api/work-items/${receipt.workItemId}`)).statusCode).toBe(404);
      expect((await a.call(`/api/tasks/${task.id}/archive`,{revision:1})).statusCode).toBe(409);
    }
  });
  it('rejects committed action receipt reads and replay after the account is disabled',async()=>{
    const {app,lab}=await setup();const a=await login(app,'a');
    const task=(await a.call('/api/tasks',input())).json<TaskSpace>();
    const workspace=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json();
    const clientActionId=randomUUID();
    const prepared=await a.call('/api/work-items/prepare',{clientActionId,kind:'assign',taskSpaceId:task.id,payload:{workspaceId:workspace.id,assigneeSeatId:'b',title:'正式交接',goal:'完成汇总',inputPaths:[]}});
    expect(prepared.statusCode,prepared.body).toBe(200);const action=prepared.json();
    const committed=await a.call(`/api/work-actions/${action.operationId}/commit`,{confirm:true});
    expect(committed.statusCode,committed.body).toBe(200);const receipt=committed.json();
    expect(receipt.workItemId).toBeTruthy();
    expect((await a.call(`/api/work-actions/${action.operationId}`)).json().receipt).toEqual(receipt);
    expect((await a.call(`/api/work-actions?clientActionId=${clientActionId}`)).json().receipt).toEqual(receipt);
    lab.access!.disable('a');
    expect((await a.call(`/api/work-actions/${action.operationId}`)).statusCode).toBe(401);
    expect((await a.call(`/api/work-actions?clientActionId=${clientActionId}`)).statusCode).toBe(401);
    expect((await a.call(`/api/work-actions/${action.operationId}/commit`,{confirm:true})).statusCode).toBe(401);
    expect(lab.collaboration!.list({seatId:'b'}).map(work=>work.id)).toEqual([receipt.workItemId]);
  });
  it('revokes expired/reset sessions and retains hashed credentials only',async()=>{
    const {app,lab,dir}=await setup();const a=await login(app,'a');
    lab.access!.db.prepare('UPDATE auth_sessions SET expires=0 WHERE user_id=?').run(a.auth.identity!.userId);
    expect((await a.call('/api/info')).statusCode).toBe(401);
    const again=await login(app,'a');lab.access!.disable('a');expect((await again.call('/api/info')).statusCode).toBe(401);
    const content=await readFile(join(dir,'collaboration','collaboration.sqlite'));expect(content.includes(Buffer.from('test-password-123'))).toBe(false);
  });
});

it('reopens native history and login metadata without importing unrelated old workspaces',async()=>{
  const {app,config,dir}=await setup();const a=await login(app,'a');
  const task=(await a.call('/api/tasks',input())).json<TaskSpace>();const w=(await a.call(`/api/tasks/${task.id}/workspace`,{})).json();const s=(await a.call('/api/sessions',{workspaceId:w.id})).json();
  await a.call(`/api/sessions/${s.id}/messages`,{text:'hello'});
  const {readdir}=await import('node:fs/promises');const file=(await readdir(join(dir,'sessions'))).find(name=>name.endsWith('.jsonl'))!;const bytes=await readFile(join(dir,'sessions',file));
  await app.close();
  await expect(SessionService.create({...config,auth:undefined})).rejects.toThrow('测试身份');
  const fake=await fakeRuntime(config,()=>({text:'continued'}));const restored=await SessionService.create(config,fake.runtime);const reopened=await createApp(restored);cleanups.push(()=>reopened.close());
  expect((await reopened.inject({url:'/api/activity',headers:a.headers})).statusCode).toBe(200);
  expect(restored.get(s.id,'a').lastResult?.status).toBe('succeeded');expect(await readFile(join(dir,'sessions',file))).toEqual(bytes);
  restored.access!.disable('b');await reopened.close();const again=await SessionService.create(config,fake.runtime);cleanups.push(()=>again.close());expect(again.access!.seats().map(s=>s.id)).toEqual(['a','c']);
});

it('backs up old data intact before clean initialization and never overwrites a backup',async()=>{
  const {execFileSync}=await import('node:child_process');
  const {mkdir}=await import('node:fs/promises');
  const root=await mkdtemp(join(tmpdir(),'axon-reset-'));cleanups.push(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'data'),backup=join(root,'backup');await mkdir(join(dir,'sessions'),{recursive:true});await writeFile(join(dir,'sessions','old.jsonl'),'exact old history\n');await writeFile(join(dir,'model-settings.json'),'{}');
  const args=['--import','tsx','scripts/access-admin.ts','reset','--data-dir',dir,'--backup-dir',backup,'--service-stopped'];
  execFileSync(process.execPath,args,{stdio:'pipe'});
  expect(await readFile(join(backup,'sessions','old.jsonl'),'utf8')).toBe('exact old history\n');expect(await readFile(join(dir,'model-settings.json'),'utf8')).toBe('{}');
  expect(()=>execFileSync(process.execPath,args,{stdio:'pipe'})).toThrow();
  expect(await readFile(join(backup,'sessions','old.jsonl'),'utf8')).toBe('exact old history\n');
});

describe('authorized workbench and public overview', () => {
  it('keeps overview explicit and read-only, with filtered counts and no private payload', async () => {
    const {app,lab,fake} = await setup();
    const a = await login(app,'a'), b = await login(app,'b'), c = await login(app,'c');
    expect(a.auth.identity?.viewWorkOverview).toBe(false);
    expect((await a.call('/api/work-overview/items')).statusCode).toBe(403);
    const task = (await a.call('/api/tasks',input())).json<TaskSpace>();
    const workspace = (await a.call(`/api/tasks/${task.id}/workspace`,{})).json();
    const prepared = (await a.call('/api/work-items/prepare',{clientActionId:randomUUID(),kind:'assign',taskSpaceId:task.id,payload:{workspaceId:workspace.id,assigneeSeatId:'b',title:'共享摘要',goal:'PRIVATE_GOAL',inputPaths:[]}})).json();
    const committed = (await a.call(`/api/work-actions/${prepared.operationId}/commit`,{confirm:true})).json();
    const before = lab.workspaces.listAll().length;
    expect((await b.call('/api/workbench/items')).json()).toMatchObject({total:1,counts:{actionable:1,following:0,done:0,all:1},sections:{work:'available',information:'unavailable',delivery_review:'unavailable'},items:[{id:committed.workItemId,label:'待签收'}]});
    expect((await a.call('/api/workbench/items?bucket=following')).json().total).toBe(1);
    expect((await c.call('/api/workbench/items?bucket=all')).json().total).toBe(0);
    expect((await b.call('/api/workbench/items?search=PRIVATE_GOAL')).json().total).toBe(0);
    expect((await b.call(`/api/workbench/items?taskId=${randomUUID()}`)).json().total).toBe(0);
    lab.access!.db.prepare('UPDATE seats SET view_work_overview=1 WHERE id=?').run('c');
    const overview = await c.call('/api/work-overview/items');
    expect(overview.statusCode,overview.body).toBe(200);
    expect(overview.json()).toMatchObject({total:1,items:[{id:committed.workItemId,participant:false,submissionCount:0,taskTitle:task.title}]});
    for (const field of ['PRIVATE_GOAL','inputFileIds','sessionIds','submissions','goal']) expect(overview.body).not.toContain(field);
    expect((await c.call(`/api/work-overview/items/${committed.workItemId}`)).json().id).toBe(committed.workItemId);
    expect((await c.call(`/api/work-items/${committed.workItemId}`)).statusCode).toBe(404);
    expect((await c.call('/api/work-items/prepare',{clientActionId:randomUUID(),kind:'claim',workItemId:committed.workItemId,expectedRevision:1,payload:{}})).statusCode).toBe(404);
    expect((await c.call('/api/work-overview/items?seatId=c')).json().total).toBe(0);
    expect((await c.call('/api/work-overview/items?search=PRIVATE_GOAL')).json().total).toBe(0);
    expect(lab.workspaces.listAll()).toHaveLength(before); expect(fake.calls).toEqual([]);
    lab.access!.db.prepare('UPDATE seats SET view_work_overview=0 WHERE id=?').run('c');
    expect((await c.call(`/api/work-overview/items/${committed.workItemId}`)).statusCode).toBe(403);
  });
});
