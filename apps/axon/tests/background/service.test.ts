import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/access/database.js';
import { AccessStore } from '../../src/access/store.js';
import { migrateAdministratorAccounts } from '../../src/access/administrator-schema.js';
import { HandoffFiles } from '../../src/collaboration/files.js';
import { ModelSettingsStore } from '../../src/server/model-settings.js';
import * as backgroundRuntime from '../../src/pi/background-runner.js';
import { BackgroundStore } from '../../src/background/store.js';
import { BackgroundService } from '../../src/background/service.js';
import { parseBackgroundConfig } from '../../src/background/config.js';
import { SessionService } from '../../src/session/session-service.js';
import { DockerExecutionService, type DockerRunner } from '../../src/execution/docker.js';
import { createApp } from '../../src/server/app.js';
import type { AuthSession, TaskSpace } from '../../src/contracts/access.js';
import type { BackgroundAction, BackgroundEventDetail, BackgroundJob, BackgroundReceipt, InformationRule, InboxDetail, BackgroundControl, BackgroundPage, InboxItem, InformationJobSummary, InformationJobDetail } from '../../src/contracts/background.js';
import { fakeRuntime, testConfig } from '../pi/fake-runtime.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
const env = {SPECIAL_TOKEN: 'test-source-special-only-123456789', OTHER_TOKEN: 'test-source-other-only-123456789'};
const catalog = () => parseBackgroundConfig({enabled: true, concurrency: 1, modelConcurrency: 1, backlogLimit: 100,
  sources: ['special', 'other'].map(sourceId => ({sourceId, name: sourceId, credentialRef: `${sourceId.toUpperCase()}_TOKEN`, allowedProfileIds: ['material'], allowedRecipientSeatIds: ['a', 'b']})),
  profiles: [{id: 'material', name: '材料预处理', goal: '生成资料摘要', tools: ['source_read'], instructions: 'PRIVATE_SERVICE_INSTRUCTIONS', resources: [{id: 'service-only', title: '服务资料', content: 'PRIVATE_SERVICE_RESOURCE'}]}]});
async function login(app: FastifyInstance, name: string) {
  const boot = await app.inject('/api/auth/session');
  const cookie = boot.cookies.map(c => `${c.name}=${c.value}`).join('; ');
  const response = await app.inject({method: 'POST', url: '/api/auth/login', headers: {cookie, origin: 'http://localhost:4310', 'x-csrf-token': boot.json<AuthSession>().csrf!}, payload: {username: name, password: 'test-password-123'}});
  expect(response.statusCode, response.body).toBe(200);
  const auth = response.json<AuthSession>();
  const headers = {cookie: response.cookies.map(c => `${c.name}=${c.value}`).join('; '), origin: 'http://localhost:4310', 'x-csrf-token': auth.csrf!, 'x-axon-view': auth.viewId!};
  return {auth, headers, call: (url: string, payload?: object, method: 'POST' | 'PUT' = 'POST') => app.inject({url, method: payload === undefined ? 'GET' : method, headers, ...(payload === undefined ? {} : {payload})})};
}
type Client = Awaited<ReturnType<typeof login>>;
async function setup(options: {reply?: Parameters<typeof fakeRuntime>[1]; absent?: boolean; backlogLimit?: number; docker?: boolean; modePolicies?: boolean; administrator?: boolean} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'axon-background-api-')); cleanup.push(() => rm(dataDir, {recursive: true, force: true}));
  const db = await openDatabase(dataDir); const access = new AccessStore(db);
  for (const username of ['a', 'b']) await access.saveAccount({username, displayName: username, seatId: username, seatName: `席位 ${username}`, password: 'test-password-123', createPublicTask: true, manageModelSettings: username === 'a'});
  if (options.administrator) {
    migrateAdministratorAccounts(db);
    await access.saveAdministratorAccount({username: 'queue-admin', displayName: '队列管理员', password: 'test-password-123'});
  }
  db.close();
  const config = testConfig(dataDir, {seatId: 'a', auth: {secret: 'test-signing-key-at-least-32-characters', sessionMs: 28800000}});
  const fake = await fakeRuntime(config, options.reply ?? (() => ({text: '预处理结果：请核对时间与地点。'})));
  const commands: string[] = [];
  const runner: DockerRunner = async (args, options) => {
    if (args[0] === 'info') return {code:0,stdout:Buffer.from('linux'),stderr:Buffer.alloc(0)};
    if (args[0] === 'exec' && args.includes('/opt/berserk/command.py')) commands.push(options?.input?.toString() ?? '');
    return {code:0,stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)};
  };
  const lab = await SessionService.create(config, fake.runtime, options.docker ? new DockerExecutionService({instanceId:dataDir},runner) : undefined);
  const background = catalog(); if (options.backlogLimit) background.backlogLimit = options.backlogLimit;
  if (options.docker) background.profiles[0].tools.push('bash');
  if(options.modePolicies){background.sources[0].operationPolicies={scenario:'special',free_debug:'other'};background.sources[0].allowedRecipientSeatIds=['a'];background.sources[1].retired=true;background.sources[1].allowedRecipientSeatIds=['b'];background.sources[1].allowedProfileIds=['debug'];background.profiles.push({...background.profiles[0],id:'debug',name:'自由调试方案'});}
  // R4 copies legacy input into its authority; revocation probes must change the live service config.
  let runtimeBackground=background;
  const initialize=BackgroundService.prototype.initialize;
  const capture=vi.spyOn(BackgroundService.prototype,'initialize').mockImplementationOnce(function(this:BackgroundService){runtimeBackground=this.config;return initialize.call(this);});
  const app = await createApp(lab, false, options.absent ? undefined : {config: background, env}).finally(()=>capture.mockRestore()); cleanup.push(() => app.close());
  const store = options.absent ? undefined : new BackgroundStore(lab.access!.db);
  if (store) for (const source of background.sources) store.grant('seat', 'a', source.sourceId, 'manage');
  const source = (url: string, payload?: object, sourceId = 'special') => app.inject({url: `/api/integrations/${sourceId}/${url}`, method: payload === undefined ? 'GET' : 'POST', headers: {authorization: `Bearer ${env[sourceId === 'special' ? 'SPECIAL_TOKEN' : 'OTHER_TOKEN']}`}, ...(payload === undefined ? {} : {payload})});
  return {app, lab, config, background:runtimeBackground, store: store!, source, fake, dataDir, commands};
}
const message = (sourceMessageId: string = randomUUID(), uploadIds?: string[]) => ({sourceMessageId, title: '测试信息', text: '收到一份材料，需要核对时间与地点。', ...(uploadIds ? {uploadIds} : {})});
async function createRule(a: Client, recipientSeatIds = ['a', 'b']) {
  const response = await a.call('/api/information/rules', {clientActionId: randomUUID(), name: '双席位接收', sourceId: 'special', profileId: 'material', recipientSeatIds, enabled: true});
  expect(response.statusCode, response.body).toBe(200); return response.json<InformationRule>();
}
async function upload(context: Awaited<ReturnType<typeof setup>>, contents = 'input-bytes') {
  const created = await context.source('uploads', {name: '材料.txt', size: Buffer.byteLength(contents)}); expect(created.statusCode, created.body).toBe(201);
  const uploadId = created.json<{uploadId: string}>().uploadId;
  const received = await context.app.inject({method: 'PUT', url: `/api/integrations/special/uploads/${uploadId}/content`, headers: {authorization: `Bearer ${env.SPECIAL_TOKEN}`, 'content-type': 'application/octet-stream'}, payload: Buffer.from(contents)});
  expect(received.statusCode, received.body).toBe(200); return uploadId;
}
async function settled(store: BackgroundStore, id: string): Promise<BackgroundJob> {
  await vi.waitFor(() => expect(['queued', 'running']).not.toContain(store.getJob(id).status), {timeout: 10_000, interval: 20});
  return store.getJob(id);
}
async function delivered(context: Awaited<ReturnType<typeof setup>>, a: Client, input = message()) {
  await createRule(a);
  const received = await context.source('events', input); expect(received.statusCode, received.body).toBe(202);
  const receipt = received.json<BackgroundReceipt>();
  const event = context.store.getEvent(receipt.eventId); const job = await settled(context.store, event.initialJobId!);
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  await vi.waitFor(() => expect(context.store.listDeliveries().filter(item => item.eventId === event.id && item.status === 'delivered')).toHaveLength(2));
  return {receipt, event, job, deliveries: context.store.listDeliveries().filter(item => item.eventId === event.id)};
}
async function task(client: Client, title = '个人分析任务') {
  const response = await client.call('/api/tasks', {title, goal: '', visibility: 'private', clientActionId: randomUUID()}); expect(response.statusCode, response.body).toBe(200); return response.json<TaskSpace>();
}

describe('information intake and native background service', () => {
  it('rechecks business eligibility after import verification before publishing background attachments', async () => {
    const context = await setup(), a = await login(context.app, 'a'), b = await login(context.app, 'b');
    const uploadId = await upload(context), old = await delivered(context, a, message(randomUUID(), [uploadId]));
    const target = await task(b), delivery = old.deliveries.find(item => item.recipientSeatId === 'b')!;
    const file = old.event.files[0], clientActionId = randomUUID();
    let importing = false;
    const originalImport = HandoffFiles.prototype.import, originalVerify = HandoffFiles.prototype.assertValid;
    vi.spyOn(HandoffFiles.prototype, 'import').mockImplementation(async function (this: HandoffFiles, ...args) { importing = true; return originalImport.apply(this, args); });
    vi.spyOn(HandoffFiles.prototype, 'assertValid').mockImplementation(async function (this: HandoffFiles, record) {
      await originalVerify.call(this, record);
      if (importing && record.fileId === file.id) context.lab.access!.db.prepare('UPDATE seats SET control_scenarios=1 WHERE id=?').run('b');
    });
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, { clientActionId, taskSpaceId: target.id, goal: '读取固定附件', mode: 'conversation', includeResult: false, fileIds: [file.id] });
    expect(response.statusCode, response.body).toBe(403);
    const action = context.store.findAction(b.auth.identity!.userId, clientActionId)!;
    expect(importing).toBe(true);
    expect(action.imports).toEqual([expect.objectContaining({ completed: false })]);
    await expect(readFile(join(context.lab.files.filesDirectory(action.workspaceId!, 'b'), action.imports![0].path))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(context.lab.list(action.workspaceId!, 'b')).toHaveLength(0);
  });

  it('keeps director source receipts read-only and rejects fixed/supplementary receiving or old inbox handling', async () => {
    const context = await setup(), a = await login(context.app, 'a'), b = await login(context.app, 'b');
    const old = await delivered(context, a);
    context.store.grant('seat', 'b', 'special', 'manage');
    context.store.grant('seat', 'b', 'other', 'manage');
    context.lab.access!.db.prepare('UPDATE seats SET control_scenarios=1 WHERE id=?').run('b');
    const capabilities = (await b.call('/api/information/access')).json();
    expect(capabilities).toMatchObject({ canReviewDeliveries: false });
    expect((await b.call('/api/information/queue', {revision: 0, enabled: false}, 'PUT')).statusCode).toBe(403);
    expect(capabilities.sources.every((source: {permission:string}) => source.permission === 'view')).toBe(true);
    expect(capabilities.seats.map((seat: {id:string}) => seat.id)).toEqual(['a']);
    expect((await b.call('/api/information/events')).statusCode).toBe(200);
    expect((await b.call('/api/inbox')).statusCode).toBe(403);
    const delivery = old.deliveries.find(item => item.recipientSeatId === 'b')!;
    expect((await b.call(`/api/inbox/${delivery.id}/handling`, { state: 'completed', revision: 1, clientActionId: randomUUID() }, 'PUT')).statusCode).toBe(403);
    const changedRule = await a.call('/api/information/rules', { clientActionId: randomUUID(), name: '不得投递给导演', sourceId: 'other', profileId: 'material', recipientSeatIds: ['b'], enabled: true });
    expect(changedRule.statusCode).toBe(403);
    expect((await context.source('events', message())).statusCode).toBe(403);
    expect(context.store.getDelivery(delivery.id).status).toBe('delivered');
    expect(context.store.handling(delivery.id).state).toBe('pending');
  });

  it('keeps background disabled with the annotation-enabled auth schema when background configuration is absent', async () => {
    const context = await setup({absent: true}); const a = await login(context.app, 'a');
    expect(context.lab.access!.db.prepare('PRAGMA user_version').get()?.user_version).toBe(15);
    expect((await a.call('/api/information/access')).json().enabled).toBe(false);
    expect((await a.call('/api/inbox')).json().items).toEqual([]);
    expect((await context.source('events', message())).statusCode).not.toBe(202);
    expect(context.fake.calls).toEqual([]);
  });

  it('authenticates only exact integration routes and deduplicates reuploaded identical bytes by stable source key', async () => {
    const context = await setup(); const input = message('external-1001');
    expect((await context.app.inject({method: 'POST', url: '/api/integrations/special/events', payload: input})).statusCode).toBe(401);
    expect((await context.app.inject({method: 'POST', url: '/api/integrations/other/events', headers: {authorization: `Bearer ${env.SPECIAL_TOKEN}`}, payload: input})).statusCode).toBe(401);
    for (const url of ['/api/tasks', '/api/information/events', '/api/integrations/special/../tasks']) expect((await context.app.inject({url, headers: {authorization: `Bearer ${env.SPECIAL_TOKEN}`}})).statusCode).toBe(401);
    const firstUpload = await upload(context), secondUpload = await upload(context);
    const one = await context.source('events', {...input, uploadIds: [firstUpload]}); const two = await context.source('events', {...input, uploadIds: [secondUpload]});
    expect(one.statusCode, one.body).toBe(202); expect(two.json()).toEqual(one.json());
    expect(context.store.listEvents()).toHaveLength(1); expect(context.store.listJobs()).toEqual([]);
    expect((await context.source('events', {...input, text: 'different', uploadIds: [firstUpload]})).statusCode).toBe(409);
    expect((await context.source('events', {...input, uploadIds: [firstUpload]}, 'other')).statusCode).toBe(404);
    expect((await context.source(`events?sourceMessageId=${input.sourceMessageId}`)).json()).toEqual(one.json());
    expect((await context.source('events', {...message(), recipientSeatIds: ['b']})).statusCode).toBe(400);
    expect(one.body).not.toContain('PRIVATE_SERVICE'); expect(context.fake.calls).toEqual([]);
  });

  it('bounds unmatched backlog, persists basic rule edits and requires explicit processing of old information', async () => {
    const context = await setup({backlogLimit: 1, administrator: true}); const a = await login(context.app, 'a'); const b = await login(context.app, 'b');
    context.store.grant('seat', 'b', 'special', 'view');
    const first = await context.source('events', message('unmatched')); expect(first.statusCode).toBe(202);
    expect((await context.source('events', message('overflow'))).statusCode).toBe(429);
    const rule = await createRule(a); expect(context.store.listJobs()).toHaveLength(0);
    expect((await b.call('/api/information/rules', {name: '越权规则', sourceId: rule.sourceId, profileId: rule.profileId, recipientSeatIds: ['b'], enabled: true, clientActionId: randomUUID()})).statusCode).toBe(403);
    const input = {name: '改名', sourceId: rule.sourceId, profileId: rule.profileId, recipientSeatIds: ['a', 'b'], enabled: true, revision: rule.revision};
    expect((await a.call(`/api/information/rules/${rule.id}`, input, 'PUT')).statusCode).toBe(200);
    expect((await a.call(`/api/information/rules/${rule.id}`, input, 'PUT')).statusCode).toBe(409);
    const eventId = first.json<BackgroundReceipt>().eventId; const action = {clientActionId: randomUUID()};
    const processed = await a.call(`/api/information/events/${eventId}/process`, action); expect(processed.statusCode, processed.body).toBe(200);
    expect((await a.call(`/api/information/events/${eventId}/process`, action)).json().id).toBe(processed.json().id);
    expect((await settled(context.store, processed.json<BackgroundJob>().id)).status).toBe('succeeded');
    expect(context.store.listJobs()).toHaveLength(1);
    const currentControl = (await a.call('/api/information/queue')).json<BackgroundControl>();
    const pause = {revision: currentControl.revision, enabled: false};
    expect((await context.app.inject({url: '/api/information/queue', method: 'PUT', payload: pause})).statusCode).toBe(401);
    expect((await a.call('/api/information/queue', pause, 'PUT')).statusCode).toBe(403);
    expect((await a.call('/api/information/queue')).json()).toEqual(currentControl);
    const admin = await login(context.app, 'queue-admin');
    expect((await admin.call('/api/information/queue')).json()).toEqual(currentControl);
    expect((await admin.call('/api/information/rules')).statusCode).toBe(403);
    const stopped = await admin.call('/api/information/queue', pause, 'PUT'); expect(stopped.statusCode, stopped.body).toBe(200);
    expect(stopped.json()).toMatchObject({enabled: false, updatedByUserId: admin.auth.identity!.userId});
    expect((await a.call('/api/information/queue')).json()).toEqual(stopped.json());
    expect((await admin.call('/api/information/queue', {...pause, enabled: true}, 'PUT')).statusCode).toBe(409);
    expect((await b.call('/api/information/queue', {revision: stopped.json<BackgroundControl>().revision, enabled: true}, 'PUT')).statusCode).toBe(403);
    const sourcePaused = await a.call('/api/information/sources/special', {revision: 0, accepting: false}, 'PUT'); expect(sourcePaused.statusCode, sourcePaused.body).toBe(200);
    expect((await context.source('events', message('new-paused'))).statusCode).toBe(503);
    expect((await context.source('events', message('unmatched'))).json()).toEqual(first.json());
  });

  it('rechecks a source paused while its accepted snapshot is still being prepared', async () => {
    const context = await setup(); const a = await login(context.app,'a'); await createRule(a);
    let release!: () => void; const gate = new Promise<void>(resolve => {release=resolve;});
    const original = backgroundRuntime.snapshotBackgroundProfile;
    const spy = vi.spyOn(backgroundRuntime,'snapshotBackgroundProfile').mockImplementation(async (...args) => {await gate; return original(...args);});
    const accepting = context.source('events',message('paused-during-preparation')).then(response => response);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    try {
      expect((await a.call('/api/information/sources/special',{revision:0,accepting:false},'PUT')).statusCode).toBe(200);
    } finally {release();}
    const response = await accepting;
    expect(response.statusCode,response.body).toBe(503); expect(context.store.listEvents()).toEqual([]); expect(context.fake.calls).toEqual([]);
  });

  it('leaves jobs queued while model settings are saving, then starts after the save settles', async () => {
    const context = await setup(); const a = await login(context.app,'a'); await createRule(a);
    let release!: () => void; const gate = new Promise<void>(resolve => {release=resolve;});
    const spy = vi.spyOn(ModelSettingsStore.prototype,'save').mockImplementation(async () => {await gate; throw new Error('injected disk failure');});
    const settings = context.lab.modelSettings();
    const saving = context.lab.updateModelSettings({provider:settings.provider,model:settings.model,baseUrl:settings.baseUrl,expectedVersion:settings.version}).catch(error => error);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    let jobId = '';
    try {
      const response = await context.source('events',message()); expect(response.statusCode,response.body).toBe(202);
      jobId = context.store.getEvent(response.json<BackgroundReceipt>().eventId).initialJobId!;
      // At least one timer pump passes while the actual settings save is held.
      await new Promise(resolve => setTimeout(resolve,300));
      expect(context.store.getJob(jobId).status).toBe('queued'); expect(context.fake.calls).toEqual([]);
    } finally {release(); await saving;}
    expect((await settled(context.store,jobId)).status).toBe('succeeded'); expect(context.fake.calls).toHaveLength(1);
  });

  it('preprocesses with no recipient online, fans out once, and prepares chat without starting a model or exposing service resources', async () => {
    const context = await setup({reply: (_context, index) => index === 0 ? {toolIds: ['service-only']} : {text: 'PUBLIC_PREPROCESS_RESULT'}});
    const a = await login(context.app, 'a'); const uploadId = await upload(context); const input = message('offline', [uploadId]);
    await createRule(a); await a.call('/api/auth/logout', {});
    const response = await context.source('events', input); const event = context.store.getEvent(response.json<BackgroundReceipt>().eventId);
    expect((await settled(context.store, event.initialJobId!)).status).toBe('succeeded');
    await vi.waitFor(() => expect(context.store.listDeliveries().filter(item => item.status === 'delivered')).toHaveLength(2));
    expect(context.fake.calls).toHaveLength(2);
    const loggedA = await login(context.app, 'a'), b = await login(context.app, 'b');
    const inboxA = (await loggedA.call('/api/inbox')).json<BackgroundPage<InboxItem>>(); const inboxB = (await b.call('/api/inbox')).json<BackgroundPage<InboxItem>>();
    expect(inboxA.items).toHaveLength(1); expect(inboxB.items).toHaveLength(1);
    const deliveryId = inboxB.items[0].delivery.id;
    expect((await loggedA.call(`/api/inbox/${deliveryId}`)).statusCode).toBe(404);
    const detailResponse = await b.call(`/api/inbox/${deliveryId}`); const detail = detailResponse.json<InboxDetail>();
    expect(detail.resultText).toBe('PUBLIC_PREPROCESS_RESULT'); expect(detailResponse.body).not.toContain('PRIVATE_SERVICE_INSTRUCTIONS'); expect(detailResponse.body).not.toContain('PRIVATE_SERVICE_RESOURCE');
    expect((await b.call(`/api/information/events/${event.id}`)).statusCode).toBe(404);
    expect((await b.call(`/api/inbox/${deliveryId}/files/${detail.event.files[0].id}`)).body).toBe('input-bytes');
    const target = await task(b); const create = {clientActionId: randomUUID(), taskSpaceId: target.id, goal: '请整理这些材料', mode: 'conversation', includeResult: true, fileIds: [detail.event.files[0].id]};
    const prepared = await b.call(`/api/inbox/${deliveryId}/analyses`, create); expect(prepared.statusCode, prepared.body).toBe(200);
    const action = prepared.json<BackgroundAction>(); expect(action.status).toBe('completed'); expect(action.draft).toContain('PUBLIC_PREPROCESS_RESULT'); expect(action.jobId).toBeUndefined();
    expect(context.fake.calls).toHaveLength(2); expect(context.lab.get(action.sessionId!, 'b').messages).toEqual([]);
    expect(await readFile(join(context.lab.files.filesDirectory(action.workspaceId!, 'b'), action.fileRefs![0].path), 'utf8')).toBe('input-bytes');
    expect((await b.call(`/api/inbox/${deliveryId}/analyses`, create)).json().sessionId).toBe(action.sessionId);
    expect((await b.call(`/api/inbox/${deliveryId}/analyses`, {...create, goal: 'different'})).statusCode).toBe(409);
    expect(context.lab.list(action.workspaceId!, 'b')).toHaveLength(1);
    expect(context.lab.access!.db.prepare('SELECT count(*) n FROM works').get()?.n).toBe(0);
  });

  it('reserves queued seat analysis against chat and archive, cancels explicitly, then continues the same native session', async () => {
    const context = await setup(); const a = await login(context.app, 'a'), b = await login(context.app, 'b');
    const completed = await delivered(context, a); const delivery = completed.deliveries.find(item => item.recipientSeatId === 'b')!;
    const target = await task(b); context.store.setControl('queue', context.store.getControl('queue').revision, false, a.auth.identity!.userId);
    const input = {clientActionId: randomUUID(), taskSpaceId: target.id, goal: '离线分析', mode: 'background', includeResult: true, fileIds: []};
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, input); expect(response.statusCode, response.body).toBe(200); const action = response.json<BackgroundAction>();
    expect(context.store.getJob(action.jobId!).status).toBe('queued');
    expect((await b.call(`/api/sessions/${action.sessionId}/messages`, {text: '不能同时发送'})).statusCode).toBe(409);
    expect((await b.call(`/api/tasks/${target.id}/archive`, {revision: target.revision})).statusCode).toBe(409);
    expect((await b.call(`/api/inbox/${delivery.id}/analyses`, input)).json().jobId).toBe(action.jobId);
    expect((await a.call(`/api/background/jobs/${action.jobId}/cancel`, {revision: 1})).statusCode).toBe(404);
    expect((await b.call(`/api/background/jobs/${action.jobId}/cancel`, {revision: 1})).json().status).toBe('cancelled');
    expect(context.fake.calls).toHaveLength(1);
    expect((await b.call(`/api/sessions/${action.sessionId}/messages`, {text: '我现在继续处理'})).body).toContain('response.completed');
    expect(context.fake.calls).toHaveLength(2); expect(context.lab.get(action.sessionId!, 'b').messages.filter(item => item.role === 'user')).toHaveLength(1);
    expect((await b.call(`/api/tasks/${target.id}/archive`, {revision: target.revision})).statusCode).toBe(200);
  });

  it('recovers an import interrupted after native session creation without exposing the reserved session or making duplicates', async () => {
    const context = await setup(); const a = await login(context.app,'a'), b = await login(context.app,'b');
    const uploadId = await upload(context), {deliveries} = await delivered(context,a,message('import-recovery',[uploadId]));
    const delivery = deliveries.find(item => item.recipientSeatId === 'b')!, target = await task(b);
    const detail = (await b.call(`/api/inbox/${delivery.id}`)).json<InboxDetail>();
    const input = {clientActionId:randomUUID(),taskSpaceId:target.id,goal:'检查资料',mode:'conversation',includeResult:true,fileIds:[detail.event.files[0].id]};
    const original = BackgroundStore.prototype.updateAction; let injected = false;
    const spy = vi.spyOn(BackgroundStore.prototype,'updateAction').mockImplementation(function (this:BackgroundStore,...args) {
      if (!injected && args[2].fileRefs) {injected=true; throw new Error('injected after native creation');}
      return original.apply(this,args);
    });
    expect((await b.call(`/api/inbox/${delivery.id}/analyses`,input)).statusCode).toBe(500); spy.mockRestore();
    const action = (await b.call(`/api/inbox/${delivery.id}/analyses?clientActionId=${input.clientActionId}`)).json<BackgroundAction>();
    expect(action.status).toBe('preparing'); expect(context.lab.list(action.workspaceId!,'b')).toHaveLength(1);
    expect((await b.call(`/api/sessions/${action.sessionId}/messages`,{text:'不能越过准备过程'})).statusCode).toBe(409);
    expect((await b.call(`/api/tasks/${target.id}/archive`,{revision:target.revision})).statusCode).toBe(409);
    const retried = await b.call(`/api/inbox/${delivery.id}/analyses`,input); expect(retried.statusCode,retried.body).toBe(200);
    expect(retried.json<BackgroundAction>().sessionId).toBe(action.sessionId);
    expect(retried.json<BackgroundAction>().fileRefs?.[0]).toMatchObject({name:'材料.txt',size:11});
    expect(context.lab.list(action.workspaceId!,'b')).toHaveLength(1); expect(context.fake.calls).toHaveLength(1);
  });

  it('resumes legacy inbox preparations without adding incompatible job origin metadata', async () => {
    const context = await setup(), a = await login(context.app, 'a'), b = await login(context.app, 'b');
    const {deliveries} = await delivered(context, a);
    const delivery = deliveries.find(item => item.recipientSeatId === 'b')!, target = await task(b);
    context.store.setControl('queue', 0, false, a.auth.identity!.userId);
    const input = {clientActionId: randomUUID(), taskSpaceId: target.id, goal: '接续旧操作', mode: 'background', includeResult: true, fileIds: []};
    const original = BackgroundStore.prototype.updateAction;
    const spy = vi.spyOn(BackgroundStore.prototype, 'updateAction').mockImplementation(function (this: BackgroundStore, ...args) {
      if (args[2].fileRefs) throw new Error('interrupted preparation');
      return original.apply(this, args);
    });
    expect((await b.call(`/api/inbox/${delivery.id}/analyses`, input)).statusCode).toBe(500); spy.mockRestore();
    const action = context.store.findAction(b.auth.identity!.userId, input.clientActionId)!;
    expect(action.status).toBe('preparing');
    // v3 actions did not have origin; deliveryId is their persisted source identity.
    context.lab.access!.db.prepare("UPDATE background_actions SET data=json_remove(data,'$.origin') WHERE id=?").run(action.id);
    expect(() => new BackgroundStore(context.lab.access!.db)).not.toThrow();
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, input);
    expect(response.statusCode, response.body).toBe(200);
    const resumed = response.json<BackgroundAction>(), job = context.store.getJob(resumed.jobId!);
    expect(resumed.sessionId).toBe(action.sessionId);
    expect(job).toMatchObject({status: 'queued', deliveryId: delivery.id});
    expect(job.origin).toBeUndefined();
    expect(() => new BackgroundStore(context.lab.access!.db)).not.toThrow();
  });

  it('runs user-confirmed analysis after logout and limits center visibility to public execution metadata', async () => {
    const context = await setup({reply: (_context, index) => ({text: index === 0 ? '预处理完成' : 'PRIVATE_SEAT_B_ANALYSIS', delayMs: index === 1 ? 120 : undefined})});
    const a = await login(context.app, 'a'), b = await login(context.app, 'b'); const {event, deliveries} = await delivered(context, a);
    const delivery = deliveries.find(item => item.recipientSeatId === 'b')!; const target = await task(b, 'PRIVATE_B_TASK_TITLE');
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, {clientActionId: randomUUID(), taskSpaceId: target.id, goal: 'PRIVATE_B_GOAL', mode: 'background', includeResult: true, fileIds: []});
    expect(response.statusCode, response.body).toBe(200); const action = response.json<BackgroundAction>();
    await b.call('/api/auth/logout', {});
    expect((await settled(context.store, action.jobId!)).status).toBe('succeeded');
    const center = await a.call(`/api/information/jobs/${action.jobId}`); expect(center.statusCode).toBe(200);
    for (const secret of ['PRIVATE_B_TASK_TITLE', 'PRIVATE_B_GOAL', 'PRIVATE_SEAT_B_ANALYSIS', action.sessionId!, action.workspaceId!, target.id]) expect(center.body).not.toContain(secret);
    expect(center.json().seatId).toBe('b'); expect(center.json().status).toBe('succeeded');
    const eventDetail = (await a.call(`/api/information/events/${event.id}`)).json<BackgroundEventDetail>(); expect(eventDetail.analyses[0].sessionId).toBeUndefined();
    for (const search of [event.title,event.sourceMessageId]) {
      const jobs = await a.call(`/api/information/jobs?search=${encodeURIComponent(search)}`);
      expect(jobs.json().total).toBe(2);
    }
    const exact = (await a.call(`/api/information/jobs?search=${action.jobId}`)).json();
    expect(exact.total).toBe(1); expect(exact.items[0].id).toBe(action.jobId);
    for (const search of ['PRIVATE_B_TASK_TITLE','PRIVATE_B_GOAL','PRIVATE_SEAT_B_ANALYSIS','no-matching-information']) {
      expect((await a.call(`/api/information/jobs?search=${encodeURIComponent(search)}`)).json().items).toEqual([]);
    }
    expect((await a.call(`/api/information/jobs?sourceId=other&search=${action.jobId}`)).json().items).toEqual([]);
    expect((await a.call(`/api/information/jobs?status=failed&search=${action.jobId}`)).json().items).toEqual([]);
    expect((await a.call('/api/information/jobs?search=')).json().total).toBe(2);
    const again = await login(context.app, 'b');
    expect((await again.call(`/api/background/jobs/${action.jobId}`)).json().text).toBe('PRIVATE_SEAT_B_ANALYSIS');
    const before = context.fake.calls.length; expect((await again.call(`/api/sessions/${action.sessionId}`)).json().lastResult.status).toBe('succeeded'); expect(context.fake.calls).toHaveLength(before);
    expect((await again.call(`/api/sessions/${action.sessionId}/messages`, {text: '请继续'})).body).toContain('response.completed');
    expect(context.lab.get(action.sessionId!, 'b').messages.filter(item => item.role === 'user')).toHaveLength(2);
    const history = (await again.call(`/api/background/jobs/${action.jobId}`)).json<InformationJobDetail>();
    expect(history.snapshot?.messages.filter(item => item.role === 'user')).toHaveLength(1);
    expect(history.snapshot?.messages.every(item => item.requestId === action.requestId)).toBe(true);
    expect(history.snapshot?.lastResult).toBeNull();
    expect(history.text).toBe('PRIVATE_SEAT_B_ANALYSIS');
    const redacted = (await a.call(`/api/information/jobs/${action.jobId}`)).json<InformationJobDetail>();
    for (const key of ['title','snapshot','input','files','text','error','deliveries','retryOfJobId','sessionId']) expect(redacted).not.toHaveProperty(key);
  });

  it('provides independent board counts and merged-state pagination without searching private content', async () => {
    const context = await setup(); const a = await login(context.app,'a'), b = await login(context.app,'b');
    context.store.setControl('queue',0,false); await createRule(a);
    const accepted = await context.source('events',{...message('board-source-id'),title:'看板筛选材料'});
    const event = context.store.getEvent(accepted.json<BackgroundReceipt>().eventId), initial = context.store.getJob(event.initialJobId!);
    const failed: BackgroundJob[] = [];
    for (let index = 0; index < 32; index++) {
      const next: BackgroundJob = {...initial,id:randomUUID(),sessionId:randomUUID(),requestId:randomUUID()};
      context.store.enqueueJob(next,100);
      if (index < 6) failed.push(context.store.finishJob(next.id,1,{status:(['failed','interrupted','cancelled'] as const)[index % 3],error:{code:'PRIVATE',message:'PRIVATE_SEAT_ERROR'}}));
    }
    const otherRule = await a.call('/api/information/rules',{clientActionId:randomUUID(),name:'另一来源',sourceId:'other',profileId:'material',recipientSeatIds:['a'],enabled:true});
    expect(otherRule.statusCode,otherRule.body).toBe(200);
    await context.source('events',message('other-source-id'), 'other');
    const query = 'sourceId=special&search=看板&statuses=failed,interrupted,cancelled&limit=2';
    const pages = await Promise.all([0,2,4].map(async offset => (await a.call(`/api/information/jobs?${query}&offset=${offset}`)).json<BackgroundPage<InformationJobSummary>>()));
    expect(pages.map(page => page.total)).toEqual([6,6,6]);
    expect(pages.flatMap(page => page.items.map(item => item.id))).toEqual(failed.toReversed().map(item => item.id));
    const queued = (await a.call('/api/information/jobs?sourceId=special&search=看板&status=queued&limit=2&offset=2')).json<BackgroundPage<InformationJobSummary>>();
    expect(queued.total).toBe(27); expect(queued.items).toHaveLength(2);
    expect(queued.items.every(item => item.status === 'queued')).toBe(true);
    expect((await a.call('/api/information/jobs?search=PRIVATE_SEAT_ERROR')).json().total).toBe(0);
    expect((await b.call(`/api/information/jobs?${query}`)).json().total).toBe(0);
    context.store.grant('seat','b','other','view');
    expect((await b.call('/api/information/jobs')).json().total).toBe(1);
    expect((await a.call('/api/information/jobs')).json().total).toBe(34);
    expect((await b.call(`/api/information/jobs?${query}`)).json().total).toBe(0);
    expect((await a.call('/api/information/jobs?statuses=failed,running&status=failed')).statusCode).toBe(400);
    expect((await a.call('/api/information/jobs?statuses=failed,unknown')).statusCode).toBe(400);
    expect((await a.call('/api/information/jobs?statuses=failed&limit=201')).statusCode).toBe(400);
    expect(context.fake.calls).toEqual([]);
  });

  it('shows native blocked-command evidence and associates delivery with the completed execution, not its failed retry', async () => {
    const context = await setup({docker:true,reply: (_context,index) => index === 0
      ? {tools:[{name:'bash',arguments:{command:'rm -rf /workspace/old'}}]}
      : index === 1 ? {text:'无法完成删除；本次命令没有执行。'} : {error:'Invalid API key'}});
    const a = await login(context.app,'a'), b = await login(context.app,'b');
    const uploadId = await upload(context); const {job,event} = await delivered(context,a,message('native-detail',[uploadId]));
    const detailResponse = await a.call(`/api/information/jobs/${job.id}`); expect(detailResponse.statusCode,detailResponse.body).toBe(200);
    const detail = detailResponse.json<InformationJobDetail>();
    expect(detail.status).toBe('succeeded'); expect(detail.text).toBe('无法完成删除；本次命令没有执行。');
    expect(detail.input).toMatchObject({title:event.title,text:message().text,files:[{id:event.files[0].id}]});
    expect(detail.snapshot?.commandPolicies).toEqual([expect.objectContaining({requestId:job.requestId,command:'rm -rf /workspace/old',cwd:'/workspace',execution:'not_started',policy:expect.objectContaining({decision:'ask',ruleId:'shell.modify'})})]);
    expect(detail.snapshot?.messages.find(item => item.role === 'tool')).toMatchObject({toolName:'bash',isError:true,text:expect.stringContaining('本次命令未执行')});
    expect(detail.deliveries?.map(item => [item.jobId,item.status])).toEqual([[job.id,'delivered'],[job.id,'delivered']]);
    expect((await b.call(`/api/information/jobs/${job.id}`)).statusCode).toBe(404);
    context.store.grant('seat','b','special','view');
    expect((await b.call(`/api/information/jobs/${job.id}`)).json().text).toBe(detail.text);
    expect((await b.call(`/api/information/jobs/${job.id}/reprocess`,{clientActionId:randomUUID()})).statusCode).toBe(403);
    const again = await a.call(`/api/information/jobs/${job.id}/reprocess`,{clientActionId:randomUUID()}); expect(again.statusCode,again.body).toBe(200);
    const retried = await settled(context.store,again.json<BackgroundJob>().id); expect(retried.status).toBe('failed');
    const retryDetail = (await a.call(`/api/information/jobs/${retried.id}`)).json<InformationJobDetail>();
    expect(retryDetail.retryOfJobId).toBe(job.id); expect(retryDetail.deliveries).toEqual([]); expect(retryDetail.error).toBeDefined();
    const originalDetail = (await a.call(`/api/information/jobs/${job.id}`)).json<InformationJobDetail>();
    expect(originalDetail.status).toBe('succeeded'); expect(originalDetail.deliveries).toHaveLength(2);
    const list = (await a.call(`/api/information/jobs?search=${event.sourceMessageId}`)).json<BackgroundPage<InformationJobSummary>>();
    expect(list.items.map(item => [item.id,item.status,item.deliveries?.length])).toEqual([[retried.id,'failed',0],[job.id,'succeeded',2]]);
    expect(context.commands).toEqual([]);
  });

  it('keeps per-seat delivery failures separate and retries delivery without a second model call', async () => {
    const context = await setup(); const a = await login(context.app, 'a'); await createRule(a);
    context.lab.access!.disable('b');
    const response = await context.source('events', message()); const event = context.store.getEvent(response.json<BackgroundReceipt>().eventId);
    expect((await settled(context.store, event.initialJobId!)).status).toBe('succeeded');
    await vi.waitFor(() => expect(context.store.listDeliveries().filter(item => item.status === 'failed')).toHaveLength(1));
    await vi.waitFor(() => expect(context.store.listDeliveries().find(item => item.recipientSeatId === 'a')?.status).toBe('delivered'));
    const failed = context.store.listDeliveries().find(item => item.recipientSeatId === 'b')!;
    context.lab.access!.db.prepare('UPDATE accounts SET enabled=1 WHERE seat_id=?').run('b');
    const action = {clientActionId: randomUUID()}; const retried = await a.call(`/api/information/deliveries/${failed.id}/retry`, action); expect(retried.statusCode, retried.body).toBe(200); expect(retried.json().status).toBe('delivered');
    expect((await a.call(`/api/information/deliveries/${failed.id}/retry`, action)).json().id).toBe(failed.id);
    expect(context.store.listDeliveries()).toHaveLength(2); expect(context.fake.calls).toHaveLength(1);
    context.background.sources[0].allowedRecipientSeatIds = ['a']; const b = await login(context.app, 'b');
    expect((await b.call(`/api/inbox/${failed.id}`)).statusCode).toBe(404); expect((await b.call('/api/inbox')).json().items).toEqual([]);
  });

  it('does not report delivery success when original text or native completion evidence is unavailable', async () => {
    const context = await setup(); const a = await login(context.app,'a'); await createRule(a); context.lab.access!.disable('b');
    const response = await context.source('events',message()); const event = context.store.getEvent(response.json<BackgroundReceipt>().eventId);
    expect((await settled(context.store,event.initialJobId!)).status).toBe('succeeded');
    await vi.waitFor(() => expect(context.store.listDeliveries().find(item => item.recipientSeatId === 'b')?.status).toBe('failed'));
    context.lab.access!.db.prepare("UPDATE accounts SET enabled=1 WHERE seat_id='b'").run();
    const delivery = context.store.listDeliveries().find(item => item.recipientSeatId === 'b')!;
    const sourcePath = join(context.dataDir,'background','events',event.id,'input.json'), original = await readFile(sourcePath);
    await writeFile(sourcePath,JSON.stringify({text:'changed after acceptance'}));
    let retried = await a.call(`/api/information/deliveries/${delivery.id}/retry`,{clientActionId:randomUUID()});
    expect(retried.json().status).toBe('failed'); expect(retried.json().error.message).toContain('损坏');
    await writeFile(sourcePath,original);
    const read = vi.spyOn(context.lab,'readPreprocess').mockRejectedValue(new Error('unreadable native history'));
    retried = await a.call(`/api/information/deliveries/${delivery.id}/retry`,{clientActionId:randomUUID()});
    expect(retried.json().status).toBe('failed'); read.mockRestore();
    retried = await a.call(`/api/information/deliveries/${delivery.id}/retry`,{clientActionId:randomUUID()});
    expect(retried.json().status).toBe('delivered'); expect(context.fake.calls).toHaveLength(1);
  });

  it('propagates an accepted running cancellation to the native model and releases the persisted reservation', async () => {
    const context = await setup({reply: (_context, index) => index === 1 ? {waitForAbort: true} : {text: '完成'}});
    const a = await login(context.app, 'a'), b = await login(context.app, 'b'); const {deliveries} = await delivered(context, a);
    const delivery = deliveries.find(item => item.recipientSeatId === 'b')!; const target = await task(b);
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, {clientActionId: randomUUID(), taskSpaceId: target.id, goal: '分析', mode: 'background', includeResult: true, fileIds: []});
    expect(response.statusCode, response.body).toBe(200); const action = response.json<BackgroundAction>();
    await vi.waitFor(() => expect(context.fake.calls).toHaveLength(2));
    const before = context.store.getJob(action.jobId!); expect(before.status).toBe('running');
    const cancel = await b.call(`/api/background/jobs/${before.id}/cancel`, {revision: before.revision}); expect(cancel.statusCode, cancel.body).toBe(200);
    expect((await settled(context.store, before.id)).status).toBe('cancelled');
    expect(context.fake.calls[1].aborted).toBe(true); expect(context.store.sessionReservation(action.sessionId!)).toBeUndefined();
    expect(context.store.listDeliveries()).toHaveLength(2);
    expect((await b.call(`/api/sessions/${action.sessionId}/messages`, {text: '现在继续'})).body).toContain('response.completed');
    expect(context.fake.calls).toHaveLength(3);
  });

  it('keeps queued seat analysis and its session reservation across a stopped service, then claims it exactly once', async () => {
    const context = await setup({administrator: true}); const a = await login(context.app, 'a'), b = await login(context.app, 'b');
    const {deliveries} = await delivered(context, a); const delivery = deliveries.find(item => item.recipientSeatId === 'b')!;
    const target = await task(b); context.store.setControl('queue', 0, false, a.auth.identity!.userId);
    const response = await b.call(`/api/inbox/${delivery.id}/analyses`, {clientActionId: randomUUID(), taskSpaceId: target.id, goal: '重启后分析', mode: 'background', includeResult: true, fileIds: []});
    expect(response.statusCode, response.body).toBe(200); const action = response.json<BackgroundAction>();
    await context.app.close();
    const lab = await SessionService.create(context.config, context.fake.runtime);
    const app = await createApp(lab, false, {config: context.background, env}); cleanup.push(() => app.close());
    const store = new BackgroundStore(lab.access!.db);
    expect(store.getJob(action.jobId!).status).toBe('queued'); expect(store.sessionReservation(action.sessionId!)?.id).toBe(action.jobId);
    expect(context.fake.calls).toHaveLength(1);
    const restoredB = await login(app, 'b');
    expect((await restoredB.call(`/api/sessions/${action.sessionId}/messages`, {text: '等待中的会话'})).statusCode).toBe(409);
    expect((await restoredB.call(`/api/tasks/${target.id}/archive`, {revision: 1})).statusCode).toBe(409);
    const administrator = await login(app, 'queue-admin'); const control = (await administrator.call('/api/information/queue')).json<BackgroundControl>();
    expect((await administrator.call('/api/information/queue', {revision: control.revision, enabled: true}, 'PUT')).statusCode).toBe(200);
    expect((await settled(store, action.jobId!)).status).toBe('succeeded');
    expect(store.listJobs()).toHaveLength(2); expect(store.listDeliveries()).toHaveLength(2); expect(context.fake.calls).toHaveLength(2);
    expect(lab.get(action.sessionId!, 'b').messages.filter(item => item.role === 'user')).toHaveLength(1);
  });
});

describe('inbox handling and workbench integration', () => {
  it('keeps reading separate from explicit handling, enforces identity and recovers exact receipts', async () => {
    const context = await setup(), a = await login(context.app,'a'), b = await login(context.app,'b');
    const result = await delivered(context,a);
    const da = result.deliveries.find(d => d.recipientSeatId === 'a')!, db = result.deliveries.find(d => d.recipientSeatId === 'b')!;
    const route = `/api/inbox/${da.id}/handling`;
    expect((await a.call(`/api/inbox/${da.id}`)).json().handling.state).toBe('pending');
    expect((await a.call('/api/workbench/items')).json()).toMatchObject({total:1,items:[{kind:'information',id:da.id,label:'待处理'}]});
    expect((await b.call(route)).statusCode).toBe(404);
    const input = {state:'completed',revision:1,clientActionId:randomUUID()};
    expect((await b.call(route,input,'PUT')).statusCode).toBe(404);
    expect((await a.call(route,{...input,seatId:'b'},'PUT')).statusCode).toBe(400);
    const updated = await a.call(route,input,'PUT'); expect(updated.statusCode,updated.body).toBe(200);
    expect(updated.json().handling).toMatchObject({state:'completed',revision:2});
    expect((await a.call(route,input,'PUT')).json()).toEqual(updated.json());
    expect((await a.call(`${route}?clientActionId=${input.clientActionId}`)).json()).toEqual(updated.json());
    expect((await a.call(route,{...input,clientActionId:randomUUID()},'PUT')).statusCode).toBe(409);
    expect((await a.call('/api/workbench/items')).json().total).toBe(0);
    expect((await a.call('/api/workbench/items?bucket=done')).json().total).toBe(1);
    expect((await b.call(`/api/inbox/${db.id}/handling`)).json().handling.state).toBe('pending');
    expect((await a.call(`/api/information/events/${result.event.id}`)).json().deliveries.find((d:{id:string}) => d.id === da.id).handling.state).toBe('completed');
    context.background.sources[0].allowedRecipientSeatIds = ['b'];
    expect((await a.call(route)).statusCode).toBe(404);
    expect((await a.call(route,{state:'pending',revision:2,clientActionId:randomUUID()},'PUT')).statusCode).toBe(404);
    expect((await a.call('/api/workbench/items?bucket=all')).json().total).toBe(0);
  });
});

it('aggregates all authorized sources before stable paging, deduplicates multi-task information and reports partial failures', async () => {
  const context = await setup(), a = await login(context.app,'a'), b = await login(context.app,'b');
  const result = await delivered(context,a);
  const taskInput = {title:'统一办理任务',goal:'核对',visibility:'public',clientActionId:randomUUID()};
  const first = (await a.call('/api/tasks',taskInput)).json<TaskSpace>();
  const second = (await a.call('/api/tasks',{...taskInput,clientActionId:randomUUID(),title:'第二任务'})).json<TaskSpace>();
  for (const task of [first,second]) {
    const response = await a.call(`/api/information/events/${result.event.id}/task-links/${task.id}`,{mode:'include',revision:0,jobId:result.job.id,reason:'明确关联'},'PUT');
    expect(response.statusCode,response.body).toBe(200);
  }
  const time = new Date().toISOString();
  for (let index=0;index<55;index++) {
    const work = {id:randomUUID(),taskSpaceId:first.id,creatorSeatId:'b',assigneeSeatId:'a',title:`交接 ${index}`,goal:'不能用于搜索的私有目标',inputFileIds:[],state:'assigned',revision:1,createdAt:time,updatedAt:time};
    context.lab.access!.db.prepare('INSERT INTO works VALUES(?,?)').run(work.id,JSON.stringify(work));
  }
  const page1 = (await a.call('/api/workbench/items?limit=25')).json();
  const page2 = (await a.call('/api/workbench/items?limit=25&offset=25')).json();
  const page3 = (await a.call('/api/workbench/items?limit=25&offset=50')).json();
  expect(page1.total).toBe(56); expect(page1.counts.actionable).toBe(56);
  const all = [...page1.items,...page2.items,...page3.items];
  expect(new Set(all.map(item => item.key)).size).toBe(56);
  expect(all.filter(item => item.kind === 'information')).toHaveLength(1);
  expect(all.find(item => item.kind === 'information')).toMatchObject({jobId:result.job.id,analysisAt:result.job.createdAt,tasks:expect.arrayContaining([{id:first.id,title:first.title},{id:second.id,title:second.title}])});
  expect((await a.call(`/api/workbench/items?taskId=${second.id}`)).json().total).toBe(1);
  expect((await b.call('/api/workbench/items?kind=work')).json()).toMatchObject({total:0,counts:{actionable:0,following:55,done:0,all:55}});
  expect((await a.call('/api/workbench/items?kind=information')).json().total).toBe(1);
  expect((await a.call('/api/workbench/items?search=不能用于搜索')).json().total).toBe(0);
  const excluded = await a.call(`/api/information/events/${result.event.id}/task-links/${second.id}`,{mode:'exclude',revision:1,jobId:result.job.id,reason:'已移除关联'},'PUT');
  expect(excluded.statusCode,excluded.body).toBe(200);
  expect((await a.call(`/api/workbench/items?taskId=${second.id}`)).json().total).toBe(0);
  expect((await a.call('/api/workbench/items?kind=information')).json().items[0].tasks).toEqual([{id:first.id,title:first.title}]);
  vi.spyOn(context.lab.collaboration!,'list').mockImplementationOnce(() => {throw new Error('database read unavailable');});
  expect((await a.call('/api/workbench/items')).json()).toMatchObject({sections:{work:'error',information:'available'},counts:{actionable:null,following:null,done:null,all:null},items:[{kind:'information'}]});
});


it('both run modes use the current canonical rule while retaining their own visibility and historical rules', async () => {
  const { app, lab, store, source } = await setup({modePolicies: true});
  store.revoke('seat', 'a', 'other');
  store.grant('seat', 'b', 'other', 'manage');
  const a = await login(app, 'a'), b = await login(app, 'b');
  const sharedRule = await createRule(a, ['a']);
  const oldRule = store.createRule(b.auth.identity!.userId, randomUUID(), {name:'旧自由调试', sourceId:'other', profileId:'debug', recipientSeatIds:['b'], enabled:true});
  expect((await a.call('/api/information/rules')).json().items).toEqual([sharedRule]);
  expect((await b.call('/api/information/rules')).json().items).toEqual([]);
  expect((await b.call(`/api/information/rules/${oldRule.id}`)).json()).toEqual(oldRule);
  expect((await b.call('/api/information/rules', {clientActionId:randomUUID(),name:'新调试规则',sourceId:'other',profileId:'debug',recipientSeatIds:['b'],enabled:true})).statusCode).toBe(410);

  let run = `run-${randomUUID()}`;
  let mode: 'scenario' | 'free_debug' = 'free_debug';
  lab.scenario = {verifyIncoming: async () => run, modeFor: async () => mode, isWritable: (id:string) => id === run, assertWritable: () => {}, activeId: () => run} as unknown as NonNullable<SessionService['scenario']>;
  const debugInput = {...message(), scenarioInstanceId: run};
  const accepted = await source('events', debugInput); expect(accepted.statusCode, accepted.body).toBe(202);
  const debug = store.getEvent(accepted.json().eventId);
  const debugJob = await settled(store, debug.initialJobId!);
  expect(debug).toMatchObject({sourceId:'special', policySourceId:'other', ruleSourceId:'special'});
  expect(debugJob).toMatchObject({status:'succeeded', sourceId:'special', policySourceId:'other', ruleSnapshot:{rule:{id:sharedRule.id, sourceId:'special', recipientSeatIds:['a']},profile:{id:'material'}}});
  await vi.waitFor(() => expect(store.listDeliveries(debugJob.id)).toMatchObject([{recipientSeatId:'a', status:'delivered'}]));
  expect((await a.call(`/api/information/events/${debug.id}`)).statusCode).toBe(404);
  expect((await b.call(`/api/information/events/${debug.id}`)).statusCode).toBe(200);
  expect((await a.call('/api/inbox')).json().items.map((item: InboxItem) => item.event.id)).toEqual([debug.id]);
  expect((await b.call('/api/inbox')).json().items).toEqual([]);
  expect((await a.call('/api/information/jobs')).json().items).toHaveLength(0);
  expect((await b.call('/api/information/jobs')).json().items).toHaveLength(1);
  const paused = store.getControl('source:special', true);
  const frozen = store.setControl('source:special', paused.revision, false);
  expect((await source('events', debugInput)).json()).toEqual(accepted.json());
  store.setControl('source:special', frozen.revision, true);

  mode = 'scenario'; run = `run-${randomUUID()}`;
  const scene = await source('events', {...message(), scenarioInstanceId:run}); expect(scene.statusCode, scene.body).toBe(202);
  const event = store.getEvent(scene.json().eventId);
  expect(event.policySourceId).toBe('special');
  expect(store.getJob(event.initialJobId!).ruleSnapshot?.rule.id).toBe(sharedRule.id);
  expect((await b.call(`/api/information/events/${event.id}`)).statusCode).toBe(404);
  expect((await a.call(`/api/information/events/${event.id}`)).statusCode).toBe(200);
  expect((await source('events', message(), 'other')).statusCode).not.toBe(202);
  expect((await b.call('/api/information/sources/other', {accepting:true, revision:0}, 'PUT')).statusCode).toBe(410);
  expect(store.getRule(oldRule.id)).toEqual(oldRule);
  expect(() => new BackgroundStore(lab.access!.db)).not.toThrow();
});
