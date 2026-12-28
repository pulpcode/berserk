import { validateMessage } from './validate-message.js';
import { ConnectorService } from '../connectors/service.js';
import { connectorRoutes } from './connector-routes.js';
import type { ConnectorPrincipal, ConnectorActor } from '../contracts/connectors.js';
import { managementSkillKind } from '../authoring/management-skills.js';
import { skillUseDetail } from '../skills/view.js';
import type { CapabilityTrialsOptions } from '../pi/capability-trials.js';
import { skillRoutes } from './skill-routes.js';
import { capabilityManagementRoutes } from './capability-management-routes.js';
import { SystemRoles } from '../access/system-roles.js';
import type { CapabilityLibrary, ExpertSessionSelection } from '../contracts/capabilities.js';
import { loadControlledSkills } from '../resources/service.js';
import { CommandService } from '../commands/service.js';
import { commandRoutes } from './command-routes.js';
import { continuousRoutes } from './continuous-routes.js';
import { annotationRoutes } from './annotation-routes.js';
import { annotationSelectionSchema } from '../pi/annotation-tools.js';
import type { InputSubmission, InputAction, PromptSuggestionRequest } from '../contracts/index.js';
import { contextRoutes } from './context-routes.js';
import { WorkbenchService } from '../workbench/service.js';
import { workbenchRoutes } from './workbench-routes.js';
import { loadContextConfig, type ContextConfig } from '../context/config.js';
import { ContextService } from '../context/service.js';
import { BackgroundStore } from '../background/store.js';
import { BackgroundService } from '../background/service.js';
import { loadBackgroundConfig, type BackgroundConfig } from '../background/config.js';
import type { BackgroundExecutor } from '../background/jobs/executor.js';
import { backgroundRoutes } from './background-routes.js';
import { taskInformationRoutes } from './task-information-routes.js';
import { randomUUID } from 'node:crypto';
import { registerAuth, identityOf, accountIdentityOf, workspaceIdentityOf } from './auth.js';
import { taskRoutes } from './task-routes.js';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify';
import { extensionOrigin, controlPath, archivePath, version as extensionVersion } from './browser-channel.js';
import { companionArchive } from '../../scripts/companion-archive.js';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SessionService } from '../session/session-service.js';
import { RequestError } from '../contracts/errors.js';
import { chatHeartbeatMs, chatSseWriteLimit, registerTurnRoutes } from './turn-routes.js';
import { blockDeltaStream, modelProfileIdPattern, type ComposerSelection, type MessageFiles, type ModelSettingsUpdate, type ModelPlatformUpdate, type PlatformModelImport, type UserModelPreferenceUpdate } from '../contracts/index.js';
import { fileRoutes } from './file-routes.js';
import { speechRoutes } from './speech-routes.js';
import { apiScope } from './seat-scope.js';
import { collaborationRoutes } from './collaboration-routes.js';
import { workActivityRoutes } from './work-activity-routes.js';
import { baseSchemaVersion } from '../access/schema.js';

async function capabilityLibrary(lab: SessionService): Promise<CapabilityLibrary> {
  const skills = await loadControlledSkills(lab.resources.controlledSkillIds);
  return {skills:skills.map(({id,name,description})=>({id,name,description}))};
}

export async function createApp(lab: SessionService, serveWeb = false, backgroundOptions?: {config: BackgroundConfig; executor?: BackgroundExecutor; env?: NodeJS.ProcessEnv}, contextOptions?: {config: ContextConfig; env?: NodeJS.ProcessEnv}, capabilityOptions?: Pick<CapabilityTrialsOptions, 'runtimeFactory' | 'executionFactory'>) {
  if (!lab.connectors) lab.connectors = await ConnectorService.open(lab.config.dataDir,{createdNew:lab.capabilities.createdNew,env:contextOptions?.env ?? backgroundOptions?.env,ingressEnv:backgroundOptions?.env,onPolicyChange:()=>lab.refreshConnectorAccessGuards()});
  let projection = lab.connectors.legacyProjection();
  if (!projection) {
    const context = contextOptions?.config ?? lab.context?.config ?? await loadContextConfig();
    const background = backgroundOptions?.config ?? (lab.access ? await loadBackgroundConfig() : undefined);
    lab.connectors.initializeLegacy(context,background);
    projection = lab.connectors.legacyProjection();
  }
  const legacyEnv = projection?.env ?? contextOptions?.env;
  if (projection?.context) lab.context = new ContextService(projection.context,legacyEnv,{},input=>lab.connectors!.resolveLegacy(input));
  if (projection?.context?.systems.some(system=>!projection.env[system.tokenEnv])) lab.contextUnavailable=true;
  if (lab.access) lab.access.commandSeatIds = () => lab.context?.config.commands?.enabled ? lab.context.config.commands.seatIds : [];
  if (lab.annotations) lab.annotations.context = lab.context;
  const backgroundConfig = projection?.background;
  if (!backgroundConfig && lab.access && [3,4,5,6,8,10,11,12].includes(baseSchemaVersion(Number(lab.access.db.prepare('PRAGMA user_version').get()?.user_version)))) {
    const existing = new BackgroundStore(lab.access.db);
    if (Number(lab.access.db.prepare('SELECT count(*) n FROM continuous_inputs WHERE consumed=0').get()?.n) > 0 || existing.listJobs().some(job => job.status === 'queued' || job.status === 'running') || existing.listActions({status:'preparing'}).some(action => action.kind === 'analysis')) {
      throw new RequestError('BACKGROUND_CONFIGURATION_REQUIRED','数据目录仍有未完成后台作业或分析准备，请恢复 LAB_BACKGROUND_CONFIG 后启动；不会忽略已有会话预留。',409);
    }
  }
  const background = backgroundConfig ? new BackgroundService(lab, backgroundConfig, backgroundOptions?.executor) : undefined;
  if(background)lab.connectors.bindInboundControl({read:sourceId=>background.store.getControl(`source:${sourceId}`,background.config.enabled),write:(actor,sourceId,enabled,revision)=>background.controlInbound(actor,sourceId,enabled,revision)});
  const app = Fastify({ logger: false, trustProxy: lab.config.trustProxy === true, bodyLimit: 128 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  app.addHook('onClose', async () => { await background?.close(); await lab.close(); });
  if (background) { await background.initialize(); app.addHook('onReady', () => background.start()); }
  const publicHost = lab.config.publicOrigin ? new URL(lab.config.publicOrigin).host : undefined;
  const trustedOrigins = new Set([`http://127.0.0.1:${lab.config.port}`, `http://localhost:${lab.config.port}`, 'http://127.0.0.1:5173', 'http://localhost:5173', ...(lab.config.publicOrigin ? [lab.config.publicOrigin] : [])]);
  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host?.split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost' && !(publicHost && request.headers.host === publicHost)) {
      return reply.code(403).send({ error: { code: 'LOCAL_ONLY', message: '访问地址不受信任。' } });
    }
    const origin = request.headers.origin;
    const control = request.method === 'POST' && request.routeOptions.url === controlPath;
    if (control ? origin !== extensionOrigin : origin && !trustedOrigins.has(origin)) {
      return reply.code(403).send({ error: { code: 'ORIGIN_REJECTED', message: '请求来源不受信任。' } });
    }
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-Content-Type-Options', 'nosniff');
  });
  app.setErrorHandler<FastifyError>((error, _request, reply) => {
    if (error instanceof RequestError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    if (error.validation || error.statusCode === 400 || error.statusCode === 413 || error.statusCode === 415) {
      return reply.code(error.statusCode || 400).send({ error: { code: 'INVALID_INPUT', message: '请求格式不正确或内容过长。' } });
    }
    return reply.code(500).send({ error: { code: 'SERVER_ERROR', message: '服务暂时无法处理请求，请稍后重试。' } });
  });
  if (lab.access && lab.config.auth) { await registerAuth(app,lab.access,{...lab.config.auth,secureCookie:Boolean(lab.config.publicOrigin?.startsWith('https://'))},lab.config.intelOnly); await taskRoutes(app,lab, taskId => background?.store.hasTaskReservations(taskId) ?? false); }
  else app.get('/api/auth/session',async()=>({mode:'test'}));
  if (lab.access) {
    await backgroundRoutes(app,background,legacyEnv,(sourceId,receiptOnly)=>lab.connectors!.resolveLegacy({sourceId,receiptOnly}).token);
    if (!lab.config.intelOnly) await continuousRoutes(app,background);
    await workbenchRoutes(app,new WorkbenchService(lab.access,lab.collaboration,background));
  }
  if (background) await taskInformationRoutes(app,background);
  app.get('/api/health',async()=>({ok:true}));
  app.get('/api/info', async () => ({ ...lab.info(), chatStreamReconnect: lab.config.chatStreamReconnect !== false }));
  if (lab.access && !lab.config.testSeats) {
    const settingsQuery = {type:'object',additionalProperties:false};
    const adminAccess = (request: FastifyRequest) => ({administrator:new SystemRoles(lab.access!.db).has(accountIdentityOf(request).userId)});
    app.get('/api/admin/access',{schema:{querystring:settingsQuery}},adminAccess);
    app.get('/api/capabilities/access',{schema:{querystring:settingsQuery}},adminAccess);
    app.get('/api/capabilities/library',{schema:{querystring:settingsQuery}},()=>capabilityLibrary(lab));
    app.get('/api/admin/capabilities/summary',{schema:{querystring:settingsQuery}},request=>{
      new SystemRoles(lab.access!.db).requireAdministrator(accountIdentityOf(request).userId);
      return lab.capabilities.adminSummary();
    });
    await capabilityManagementRoutes(app,lab,capabilityOptions);
    await skillRoutes(app,lab,capabilityOptions);
    const connectorPrincipal = (request: FastifyRequest,workspaceId?:string): ConnectorPrincipal => {
      const identity = workspaceIdentityOf(request);
      const check = () => {
        if (request.authValid && !request.authValid() || lab.access?.workspaceIdentity(identity.userId)?.seatId !== identity.seatId) throw new RequestError('AUTH_REQUIRED','账号已失效，请重新登录。',401);
        if (workspaceId) {
          const workspace = lab.workspaces.get(workspaceId,identity.seatId);
          lab.access!.get(workspace.taskSpaceId,identity.seatId);
        }
      };
      check();
      const task = workspaceId ? lab.access!.get(lab.workspaces.get(workspaceId,identity.seatId).taskSpaceId,identity.seatId) : undefined;
      return {userId:identity.userId,seatId:identity.seatId,...(task?{workspaceKind:task.visibility==='private'?'personal' as const:'task' as const}:{}),assertActive:check};
    };
    const connectorActor = (request: FastifyRequest): ConnectorActor => {
      const principal = connectorPrincipal(request);
      return {...principal,assertAdministrator:()=>{principal.assertActive();new SystemRoles(lab.access!.db).requireAdministrator(accountIdentityOf(request).userId);}};
    };
    await connectorRoutes(app,lab.connectors!,{actor:connectorActor,principal:connectorPrincipal});
  }
  await app.register(async scoped => {
    const scope = apiScope(lab.config);
    scoped.addHook('onRequest', async request => { scope.seat(request); });
    await registerApi(scoped, lab, scope);
    if (lab.annotations) await annotationRoutes(scoped, lab.annotations, scope, request => lab.annotations!.actorForSeat(scope.seat(request), lab.access ? identityOf(request).userId : undefined));
    await contextRoutes(scoped,lab,scope,background,legacyEnv);
    if (lab.context) lab.context.scenario = lab.scenario;
  });
  if (!lab.config.intelOnly && lab.context?.config.commands?.enabled && lab.access) {
    lab.commands = await CommandService.open(lab, legacyEnv,input=>lab.connectors!.resolveLegacy(input));
  }
  if (lab.access) await commandRoutes(app, lab);
  const deployment = lab.config.publicOrigin;
  if (serveWeb && deployment && lab.access && lab.config.auth) {
    let archive: Promise<Buffer> | undefined;
    app.get('/api/extensions/chrome/version', async () => ({ version: extensionVersion, path: archivePath }));
    app.get(archivePath, async (_request, reply) => {
      archive ??= companionArchive(deployment).catch(error => { archive = undefined; throw error; });
      return reply.type('application/zip').header('Content-Disposition', `attachment; filename="axon-${extensionVersion}.zip"`).send(await archive);
    });
  }
  if (serveWeb && existsSync(resolve('dist/index.html'))) {
    await app.register(fastifyStatic, { root: resolve('dist'), wildcard: true, list: false });
    app.get('/login',(_request,reply)=>reply.sendFile('index.html'));
    for (const path of ['/browser-companion','/information','/inbox','/work','/overview',...(lab.config.intelOnly ? [] : ['/situation','/director']),'/capabilities','/models','/admin']) app.get(path,(_request,reply)=>reply.sendFile('index.html'));
    app.get('/tasks/:taskId/information',(_request,reply)=>reply.sendFile('index.html'));
  }
  return app;
}

async function registerApi(app: FastifyInstance, lab: SessionService, scope: ReturnType<typeof apiScope>) {
  const params = scope.params({ id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } });
  await fileRoutes(app, lab, lab.config.fileLimits?.maxFileBytes ?? 100 * 1024 * 1024, scope);
  await collaborationRoutes(app, lab, scope);
  await workActivityRoutes(app, lab, scope);
  app.get(`${scope.base}/context/catalog`, {schema: {querystring: {type: 'object', additionalProperties: false}}}, async request => {
    if (lab.contextUnavailable) throw new RequestError('CONTEXT_UNAVAILABLE', '业务资料配置不可用，请检查服务配置。', 503);
    return lab.context?.catalog(scope.seat(request)) ?? {systems: []};
  });
  const settingsQuery = { type: 'object', additionalProperties: false };
  const principal = (request: FastifyRequest) => lab.access ? workspaceIdentityOf(request).userId : `seat:${scope.seat(request)}`;
  app.get(`${scope.base}/capabilities/experts`, { schema: { querystring: settingsQuery } }, request => lab.access && !lab.access.canUseWorkspace(scope.seat(request)) ? [] : lab.capabilities.list(principal(request), scope.seat(request)));
  app.get<{ Params: { expertId: string } }>(`${scope.base}/capabilities/experts/:expertId`, { schema: {
    params: scope.params({ expertId: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,127}$' } }), querystring: settingsQuery,
  } }, request => { if (lab.access && !lab.access.canUseWorkspace(scope.seat(request))) throw new RequestError('EXPERT_NOT_FOUND','专家不存在或不可用。',404); return lab.capabilities.detail(request.params.expertId, principal(request), scope.seat(request)); });
  if (!lab.access || lab.config.testSeats) {
    app.get(`${scope.base}/capabilities/connectors`,{schema:{querystring:{type:'object',additionalProperties:false,properties:{workspaceId:{type:'string',format:'uuid'}}}}},()=>[]);
    app.get(`${scope.base}/capabilities/library`, {schema:{querystring:settingsQuery}},()=>capabilityLibrary(lab));
    app.get(`${scope.base}/capabilities/skills`, {schema:{querystring:settingsQuery}}, request => lab.skills.catalog({userId:`seat:${scope.seat(request)}`,seatId:scope.seat(request),canCollaborate:true}));
    app.get<{Params:{skillId:string};Querystring:{revisionId:string;packageDigest:string}}>(`${scope.base}/capabilities/skills/:skillId`, {schema:{params:scope.params({skillId:{type:'string',minLength:1,maxLength:128}}),querystring:{type:'object',additionalProperties:false,required:['revisionId','packageDigest'],properties:{revisionId:{type:'string',minLength:1,maxLength:160},packageDigest:{type:'string',pattern:'^[0-9a-f]{64}$'}}}}}, async request => {
      const value=await lab.skills.resolve({skillId:request.params.skillId,...request.query},{userId:`seat:${scope.seat(request)}`,seatId:scope.seat(request),canCollaborate:true});
      return skillUseDetail(value);
    });
    app.get(`${scope.base}/capabilities/access`, {schema:{querystring:settingsQuery}},()=>({administrator:false}));
    app.get(`${scope.base}/admin/capabilities/summary`, {schema:{querystring:settingsQuery}},()=>{
      throw new RequestError('FORBIDDEN','此环境未启用账号管理。',403);
    });
  }
  const authorizeModelSettings = (request: FastifyRequest) => {
    if (request.authValid && !request.authValid()) throw new RequestError('AUTH_REQUIRED', '账号已失效，请重新登录。', 401);
    if (lab.access) {
      const actor = accountIdentityOf(request);
      if (actor.role !== 'administrator') throw new RequestError('FORBIDDEN', '仅系统管理员可管理模型配置。', 403);
      new SystemRoles(lab.access.db).requireAdministrator(actor.userId);
    }
  };
  const requireModelSettings = async (request: FastifyRequest) => authorizeModelSettings(request);
  const modelBody = { type: 'object', additionalProperties: false, required: ['model', 'expectedVersion'], properties: {
      provider: { type: 'string', minLength: 1, maxLength: 80 }, model: { type: 'string', minLength: 1, maxLength: 200 },
      baseUrl: { type: 'string', minLength: 1, maxLength: 2048 }, expectedVersion: { type: 'string', format: 'uuid' },
      apiKey: { type: 'string', maxLength: 4096 },
      thinkingMode: { anyOf: [{ type: 'string', enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] }, {type:'null'}] },
      platformId: { type: 'string', minLength: 1, maxLength: 100 }, displayName: { type: 'string', minLength: 1, maxLength: 200 },
      api: {type:'string',enum:['openai-completions','anthropic-messages']}, enabled: {type:'boolean'}, usageConfirmed: {type:'boolean'},
      input: {type:'array',minItems:1,maxItems:2,uniqueItems:true,items:{type:'string',enum:['text','image']}},
      thinkingLevels: {type:'array',maxItems:7,uniqueItems:true,items:{type:'string',enum:['off','minimal','low','medium','high','xhigh','max']}},
      defaultThinkingLevel: {anyOf:[{type:'string',enum:['off','minimal','low','medium','high','xhigh','max']},{type:'null'}]},
      thinkingLevelMap: {type:'object',additionalProperties:{anyOf:[{type:'string',maxLength:80},{type:'null'}]}},
      compat: {type:'object'},
      contextWindow: { type: 'integer', minimum: 8192, maximum: 2000000 },
      maxOutputTokens: { type: 'integer', minimum: 1, maximum: 2000000 },
      compactionReserveTokens: { type: 'integer', minimum: 1, maximum: 2000000 },
      compactionKeepRecentTokens: { type: 'integer', minimum: 1, maximum: 2000000 },
    } };
  const modelId = { type: 'string', pattern: modelProfileIdPattern.source };
  app.get(`${scope.base}/models`, { schema: { querystring: settingsQuery } }, async () => lab.modelChoices());
  if (lab.access) {
    const preferenceUserId = (request: FastifyRequest): string => {
      const actor = accountIdentityOf(request);
      if (request.authValid && !request.authValid()) throw new RequestError('AUTH_REQUIRED', '账号已失效，请重新登录。', 401);
      return actor.userId;
    };
    app.get('/api/me/preferences/model', { schema: { querystring: settingsQuery } }, request => lab.getUserModelPreference(preferenceUserId(request)));
    app.put<{ Body: UserModelPreferenceUpdate }>('/api/me/preferences/model', { schema: { querystring: settingsQuery, body: {
      type: 'object', additionalProperties: false, required: ['expectedRevision', 'choice'], properties: {
        expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        choice: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['mode'], properties: { mode: { const: 'system' } } },
          { type: 'object', additionalProperties: false, required: ['mode', 'modelId'], properties: { mode: { const: 'model' }, modelId } },
        ] },
      },
    } } }, request => lab.saveUserModelPreference(preferenceUserId(request), request.body));
  }
  app.get(`${scope.base}/settings/model`, { preHandler: requireModelSettings, schema: { querystring: settingsQuery } }, async () => lab.modelSettings());
  app.get(`${scope.base}/settings/models`, { preHandler: requireModelSettings, schema: { querystring: settingsQuery } }, async () => lab.modelCatalog());
  app.put<{ Body: ModelSettingsUpdate }>(`${scope.base}/settings/model`, { preHandler: requireModelSettings, schema: { querystring: settingsQuery, body: modelBody } }, async request => lab.updateModelSettings(request.body, () => authorizeModelSettings(request)));
  app.put<{ Body: { expectedVersion: string; modelId: string } }>(`${scope.base}/settings/default-model`, { preHandler: requireModelSettings, schema: {
    querystring: settingsQuery, body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'modelId'], properties: { expectedVersion: { type: 'string', format: 'uuid' }, modelId } },
  } }, request => lab.setDefaultModel(request.body.modelId, request.body.expectedVersion, () => authorizeModelSettings(request)));
  app.post<{ Body: ModelSettingsUpdate }>(`${scope.base}/settings/models`, { preHandler: requireModelSettings, schema: { querystring: settingsQuery, body: modelBody } }, async (request, reply) => reply.code(201).send(await lab.updateModelProfile(request.body, undefined, true, () => authorizeModelSettings(request))));
  app.put<{ Params: { id: string }; Body: ModelSettingsUpdate }>(`${scope.base}/settings/models/:id`, { preHandler: requireModelSettings, schema: { params: scope.params({ id: modelId }), querystring: settingsQuery, body: modelBody } }, async request => lab.updateModelProfile(request.body, request.params.id, false, () => authorizeModelSettings(request)));
  app.delete<{ Params: { id: string }; Body: { expectedVersion: string } }>(`${scope.base}/settings/models/:id`, { preHandler: requireModelSettings, schema: {
    params: scope.params({ id: modelId }), querystring: settingsQuery,
    body: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: { expectedVersion: { type: 'string', format: 'uuid' } } },
  } }, request => lab.deleteModelProfile(request.params.id, request.body.expectedVersion, () => authorizeModelSettings(request)));
  const platformBody = {type:'object',additionalProperties:false,required:['name','provider','baseUrl','api','expectedVersion'],properties:{
    name:{type:'string',minLength:1,maxLength:100},provider:{type:'string',minLength:1,maxLength:80},baseUrl:{type:'string',minLength:1,maxLength:2048},
    api:{type:'string',enum:['openai-completions','anthropic-messages']},modelsPath:{type:'string',maxLength:301},apiKey:{type:'string',maxLength:4096},
    authMode:{type:'string',enum:['apiKey','none']},httpConfirmed:{type:'boolean'},
    enabled:{type:'boolean'},compat:{type:'object'},expectedVersion:{type:'string',format:'uuid'},
  }};
  app.get(`${scope.base}/settings/platforms`, {preHandler:requireModelSettings,schema:{querystring:settingsQuery}},async()=>({version:lab.modelCatalog().version,platforms:lab.modelCatalog().platforms}));
  app.post<{Body:ModelPlatformUpdate}>(`${scope.base}/settings/platforms`, {preHandler:requireModelSettings,schema:{querystring:settingsQuery,body:platformBody}},async(request,reply)=>reply.code(201).send(await lab.updateModelPlatform(request.body,'default',true,()=>authorizeModelSettings(request))));
  const platformParams = scope.params({id:{type:'string',minLength:1,maxLength:100}});
  app.put<{Params:{id:string};Body:ModelPlatformUpdate}>(`${scope.base}/settings/platforms/:id`, {preHandler:requireModelSettings,schema:{params:platformParams,querystring:settingsQuery,body:platformBody}},async request=>lab.updateModelPlatform(request.body,request.params.id,false,()=>authorizeModelSettings(request)));
  app.delete<{Params:{id:string};Body:{expectedVersion:string}}>(`${scope.base}/settings/platforms/:id`, {preHandler:requireModelSettings,schema:{
    params:platformParams,querystring:settingsQuery,
    body:{type:'object',additionalProperties:false,required:['expectedVersion'],properties:{expectedVersion:{type:'string',format:'uuid'}}},
  }}, request=>lab.deleteModelPlatform(request.params.id,request.body.expectedVersion,()=>authorizeModelSettings(request)));
  const platformModelParams = scope.params({id:{type:'string',minLength:1,maxLength:101}});
  app.get<{Params:{id:string}}>(`${scope.base}/settings/platforms/:id/models`, {preHandler:requireModelSettings,schema:{querystring:settingsQuery,params:platformModelParams}}, async request => {
    const version = lab.modelSettings().version;
    const { models, resolvedPath } = await lab.discoverModels(request.params.id);
    authorizeModelSettings(request);
    if (lab.modelSettings().version !== version) throw new RequestError('MODEL_SETTINGS_CONFLICT', '平台或模型配置已更新，请重新获取模型。', 409);
    return { version, models, resolvedPath };
  });
  app.get<{Params:{id:string};Querystring:{model:string}}>(`${scope.base}/settings/platforms/:id/model-spec`, {
    preHandler: requireModelSettings,
    schema: {
      params: platformModelParams,
      querystring: { type: 'object', additionalProperties: false, required: ['model'], properties: { model: { type: 'string', minLength: 1, maxLength: 200 } } },
    },
  }, async request => ({ spec: lab.lookupModelSpec(request.params.id, request.query.model) ?? null }));
  app.post<{Params:{id:string}}>(`${scope.base}/settings/platforms/:id/test`, {
    preHandler: requireModelSettings,
    schema: { querystring: settingsQuery, params: platformModelParams, body: { type: 'object', additionalProperties: false } },
    preValidation: async request => { request.body ??= {}; },
  }, async request => {
    const result = await lab.testModelPlatform(request.params.id);
    authorizeModelSettings(request);
    return result;
  });
  app.post<{Params:{id:string};Body:PlatformModelImport}>(`${scope.base}/settings/platforms/:id/models`, {preHandler:requireModelSettings,schema:{querystring:settingsQuery,params:platformModelParams,body:{
    type:'object',additionalProperties:false,required:['expectedVersion','modelIds'],properties:{
      expectedVersion:{type:'string',format:'uuid'},
      modelIds:{type:'array',minItems:1,maxItems:100,items:{type:'string',minLength:1,maxLength:200}},
      usageConfirmed:{type:'boolean'},
      enabled:{type:'boolean'},
      contextWindow:{type:'integer',minimum:8192,maximum:2000000},
      maxOutputTokens:{type:'integer',minimum:1,maximum:2000000},
      modelSpecs:{
        type:'object',
        maxProperties:100,
        additionalProperties:{
          type:'object',
          additionalProperties:false,
          required:['contextWindow','maxOutputTokens'],
          properties:{
            contextWindow:{type:'integer',minimum:8192,maximum:2000000},
            maxOutputTokens:{type:'integer',minimum:1,maximum:2000000},
          },
        },
      },
    },
  }}}, async request => lab.importPlatformModels(request.params.id,request.body,() => authorizeModelSettings(request)));
  await speechRoutes(app, lab, scope, authorizeModelSettings);
  const uuid = { type: 'string', format: 'uuid' };
  const workspaceBody = { type: 'object', properties: { workspaceId: uuid }, additionalProperties: false };
  app.get(`${scope.base}/workspaces`, async request => lab.workspaces.list(scope.seat(request)));
  app.get<{ Querystring: { selectedSessionId?: string } }>(`${scope.base}/activity`, {
    schema: { querystring: { type: 'object', properties: { selectedSessionId: uuid }, additionalProperties: false } },
  }, async request => lab.activity(scope.seat(request), request.query.selectedSessionId));
  app.post<{ Body: { name: string } }>(`${scope.base}/workspaces`, { schema: { body: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 60 } }, required: ['name'], additionalProperties: false } } }, async (request, reply) => {
    if (lab.access) { const actor=workspaceIdentityOf(request); const task=lab.access.create(actor,{title:request.body.name,goal:'',visibility:'private',clientActionId:randomUUID()}); return reply.code(201).send(await lab.workspaces.ensureWorkspace(task.id,actor.seatId,task.title)); }
    return reply.code(201).send(await lab.workspaces.create(request.body.name, undefined, scope.seat(request)));
  });
  app.get<{ Querystring: { workspaceId?: string } }>(`${scope.base}/sessions`, { schema: { querystring: workspaceBody } }, async request => lab.list(request.query.workspaceId, scope.seat(request)));
  app.post<{ Body: ExpertSessionSelection & { workspaceId?: string; workItemId?: string; modelId?: string } }>(`${scope.base}/sessions`, { schema: { body: {
    ...workspaceBody, properties: { ...workspaceBody.properties, workItemId: uuid, modelId, clientActionId: uuid, generalAssistant: {const:true},
      expertRef: { type: 'object', additionalProperties: false, required: ['expertId', 'revisionId'], properties: {
        expertId: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,127}$' }, revisionId: { type: 'string', pattern: '^rev-[0-9a-f]{64}$' },
      } }, expectedDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    }, dependencies: { expertRef: ['expectedDigest'], expectedDigest: ['expertRef'] },
  } }, preValidation: async request => { request.body ??= {}; } }, async request => lab.createSession(request.body.workspaceId, scope.seat(request), request.body.workItemId, undefined, request.body.modelId,
    { generalAssistant: request.body.generalAssistant, expertRef: request.body.expertRef, expectedDigest: request.body.expectedDigest, clientActionId: request.body.clientActionId,
      ...(lab.access ? { userId: workspaceIdentityOf(request).userId } : {}) }));
  app.get<{ Params: { id: string } }>(`${scope.base}/workspaces/:id/resources`, { schema: { params } }, async request => {
    const seatId = scope.seat(request), userId = lab.access ? workspaceIdentityOf(request).userId : undefined;
    const resources = await lab.resources.info(request.params.id, seatId, userId);
    try {
      const methods = await lab.managementSkills(userId, request.params.id, seatId);
      resources.skills.push(...methods.map(({content: _content, ...metadata}) => { void _content; return metadata; }));
    } catch (error) {
      if (!(error instanceof RequestError && error.code === 'FORBIDDEN')) throw error;
    }
    return resources;
  });
  app.get<{ Params: { id: string } }>(`${scope.base}/workspaces/:id/agents`, { schema: { params, querystring: settingsQuery } }, async request => lab.agents(request.params.id, scope.seat(request)));
  const resourceParams = (key: string) => scope.params({ id: uuid, [key]: { type: 'string', minLength: 1, maxLength: 80 } });
  app.get<{ Params: { id: string; fileId: string } }>(`${scope.base}/workspaces/:id/instructions/:fileId`, { schema: { params: resourceParams('fileId') } }, async request => lab.resources.readInstruction(request.params.id, request.params.fileId, scope.seat(request)));
  app.put<{ Params: { id: string; fileId: string }; Body: { content: string; expectedHash: string | null } }>(`${scope.base}/workspaces/:id/instructions/:fileId`, {
    schema: { params: resourceParams('fileId'), body: { type: 'object', properties: { content: { type: 'string' }, expectedHash: { anyOf: [{ type: 'string', pattern: '^[0-9a-f]{64}$' }, { type: 'null' }] } }, required: ['content', 'expectedHash'], additionalProperties: false } },
  }, async request => lab.resources.updateInstruction(request.params.id, request.params.fileId, request.body.content, request.body.expectedHash, undefined, scope.seat(request)));
  app.get<{ Params: { id: string; skillId: string } }>(`${scope.base}/workspaces/:id/skills/:skillId`, { schema: { params: resourceParams('skillId') } }, async request => {
    const seatId = scope.seat(request), userId = lab.access ? workspaceIdentityOf(request).userId : undefined;
    if (managementSkillKind(request.params.skillId)) return (await lab.managementSkills(userId, request.params.id, seatId)).find(skill => skill.id === request.params.skillId)!;
    return lab.resources.readSkill(request.params.id, request.params.skillId, seatId, userId);
  });
  app.get<{ Params: { id: string; requestId: string } }>(`${scope.base}/sessions/:id/requests/:requestId/resources`, { schema: { params: scope.params({ id: uuid, requestId: uuid }) } }, async request => lab.getRequestResources(request.params.id, request.params.requestId, scope.seat(request)));
  app.get<{ Params: { id: string; compactionId: string } }>(`${scope.base}/sessions/:id/compactions/:compactionId`, { schema: { querystring: settingsQuery, params: resourceParams('compactionId') } }, async request => lab.getCompaction(request.params.id, request.params.compactionId, scope.seat(request)));
  app.get<{ Params: { id: string } }>(`${scope.base}/sessions/:id`, { schema: { params } }, async request => lab.get(request.params.id, scope.seat(request)));
  app.get<{ Params: { id: string } }>(`${scope.base}/sessions/:id/delegatable-agents`, { schema: { params, querystring: settingsQuery } },
    request => lab.delegatableAgents(request.params.id, scope.seat(request), principal(request)));
  app.post<{ Params: { id: string }; Body: PromptSuggestionRequest }>(`${scope.base}/sessions/:id/prompt-suggestion`, { schema: {
    params, querystring: settingsQuery, body: { type: 'object', additionalProperties: false,
      required: ['sourceRequestId', 'finalMessageId', 'expectedModelId'], properties: {
        sourceRequestId: uuid, finalMessageId: { type: 'string', minLength: 1, maxLength: 160 }, expectedModelId: modelId,
      } },
  } }, async (request, reply) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.raw.once('aborted', abort); reply.raw.once('close', abort);
    try {
      return await lab.promptSuggestion(request.params.id, request.body, scope.seat(request), {
        signal: controller.signal, userId: lab.access ? workspaceIdentityOf(request).userId : undefined,
        assertIdentity: () => { if (request.authValid && !request.authValid()) throw new RequestError('AUTH_REQUIRED', '登录已失效。', 401); },
      });
    } finally {
      request.raw.removeListener('aborted', abort); reply.raw.removeListener('close', abort);
    }
  });
  app.put<{ Params: { id: string }; Body: { modelId: string } }>(`${scope.base}/sessions/:id/model`, { schema: {
    params, querystring: settingsQuery, body: { type: 'object', required: ['modelId'], additionalProperties: false, properties: { modelId } },
  } }, async request => lab.selectModel(request.params.id, request.body.modelId, scope.seat(request)));
  app.post<{Params:{id:string};Body:{mode:import('../contracts/interactions.js').SessionApprovalMode}}>(`${scope.base}/sessions/:id/approval-mode`, {schema:{params,querystring:settingsQuery,body:{type:'object',required:['mode'],additionalProperties:false,properties:{mode:{type:'string',enum:['plan','auto','manual']}}}}}, async request => lab.selectApprovalMode(request.params.id,request.body.mode,scope.seat(request)));
  app.post<{ Params: { id: string; interactionId: string }; Body: unknown }>(`${scope.base}/sessions/:id/interactions/:interactionId/response`, {
    schema: { params: resourceParams('interactionId'), querystring: settingsQuery },
  }, async request => lab.respondInteraction(request.params.id, request.params.interactionId, request.body, scope.seat(request)));
  app.post<{ Params: { id: string }; Body: { requestId: string } }>(`${scope.base}/sessions/:id/cancel`, {
    schema: { params, body: { type: 'object', properties: { requestId: { type: 'string', format: 'uuid' } }, required: ['requestId'], additionalProperties: false } },
  }, async request => lab.cancel(request.params.id, request.body.requestId, scope.seat(request)));
  app.post<{Params: {id: string}; Body: InputSubmission}>(`${scope.base}/sessions/:id/inputs`, {schema: {
    params, querystring: settingsQuery, body: {type: 'object', additionalProperties: false,
      required: ['submissionId', 'expectedRequestId', 'mode', 'text'], properties: {
        submissionId: uuid, expectedRequestId: uuid, mode: {enum: ['steer', 'followUp']}, text: {type: 'string', minLength: 1, maxLength: 16000},
      }},
  }}, async request => lab.submitInput(request.params.id, request.body, scope.seat(request), lab.access ? workspaceIdentityOf(request).userId : undefined));
  app.get<{Params: {id: string; submissionId: string}}>(`${scope.base}/sessions/:id/inputs/:submissionId`, {schema: {
    params: scope.params({id: uuid, submissionId: uuid}), querystring: settingsQuery,
  }}, async request => lab.inputReceipt(request.params.id, request.params.submissionId, scope.seat(request)));
  app.post<{Params: {id: string; submissionId: string}; Body: InputAction}>(`${scope.base}/sessions/:id/inputs/:submissionId/actions`, {schema: {
    params: scope.params({id: uuid, submissionId: uuid}), querystring: settingsQuery,
    body: {type: 'object', additionalProperties: false, required: ['actionId', 'expectedRequestId', 'pendingRevision', 'action'], properties: {
      actionId: uuid, expectedRequestId: uuid, pendingRevision: {type: 'integer', minimum: 0}, action: {enum: ['steer', 'delete', 'takeback', 'undo']},
    }},
  }}, async request => lab.actOnInput(request.params.id, request.params.submissionId, request.body, scope.seat(request)));
  const composerAgent = { type: 'object', additionalProperties: false, required: ['name', 'hash'], properties: { name: { type: 'string', pattern: '^[a-z][a-z0-9_-]*$', maxLength: 256 }, hash: { type: 'string', pattern: '^[0-9a-f]{64}$' } } };
  const messageProperties = { browserSnapshot: { type:'boolean' }, browserReadId: { type: 'string', format: 'uuid' }, text: { type: 'string', maxLength: 16000 }, quoteAnchors: {type:'array', minItems:1, items:{type:'object'}}, quotes: {type:'array', minItems:1, items:{type:'object'}},
      authoring: { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { enum: ['expert','skill'] }, targetId: { type: 'string', minLength: 1, maxLength: 160 }, baseline: { type:'object', additionalProperties:false, required:['draftRevision','digest'], properties:{draftRevision:{type:'integer',minimum:1},digest:{type:'string',pattern:'^[0-9a-f]{64}$'}} } } },
      connectorIds: {type:'array',maxItems:8,uniqueItems:true,items:{type:'string',minLength:1,maxLength:160}},
      ...(lab.config.intelOnly ? {} : {
        annotationRefs: { type: 'array', maxItems: 20, items: annotationSelectionSchema },
        contextRefs: { type: 'array', maxItems: 20, items: {type:'object',additionalProperties:false,required:['systemId','objectType','objectId'],properties:{systemId:{type:'string',minLength:1,maxLength:128},objectType:{enum:['road','resource','area']},objectId:{type:'string',minLength:1,maxLength:128}}} },
      }),
      attachments: { type: 'array', maxItems: 100, items: { oneOf: [
        ...['uploadId', 'inputId', 'downloadId'].map(key => ({ type: 'object', additionalProperties: false, required: [key], properties: { [key]: uuid } })),
        { type: 'object', additionalProperties: false, required: ['path'], properties: {
          path: { type: 'string', minLength: 1, maxLength: 4096 }, hash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        } },
      ] } },
      uploadIds: { type: 'array', maxItems: 100, items: uuid },
      fileRefs: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['path'], properties: { path: { type: 'string', minLength: 1, maxLength: 4096 } } } },
      skill: { type: 'object', additionalProperties: false, required: ['id', 'hash'], dependencies: { revisionId: ['packageDigest'], packageDigest: ['revisionId'] }, properties: { id: { type: 'string', minLength: 1, maxLength: 128 }, hash: { type: 'string', pattern: '^[0-9a-f]{64}$' }, revisionId: { type: 'string', minLength: 1, maxLength: 160, pattern: '^[a-zA-Z0-9_-]+$' }, packageDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' } } },
      agent: composerAgent,
      agents: { type: 'array', maxItems: 32, items: composerAgent },
  };
  registerTurnRoutes(app, lab, scope, messageProperties);
  app.post<{ Params: { id: string }; Body: ComposerSelection & MessageFiles & { browserSnapshot?: boolean; browserReadId?: string; text: string } }>(`${scope.base}/sessions/:id/messages`, {
    schema: { params, body: { type: 'object', properties: messageProperties, required: ['text'], additionalProperties: false } },
  }, async (request, reply) => {
    const text = request.body.text.trim();
    validateMessage(text, request.body.quotes, request.body.quoteAnchors);
    const execution = lab.start(request.params.id, text, { browserSnapshot: request.body.browserSnapshot, browserReadId: request.body.browserReadId, quoteAnchors: request.body.quoteAnchors, quotes: request.body.quotes, connectorIds: request.body.connectorIds, authoring: request.body.authoring, annotationRefs: request.body.annotationRefs, contextRefs: request.body.contextRefs, attachments: request.body.attachments, uploadIds: request.body.uploadIds, fileRefs: request.body.fileRefs, skill: request.body.skill, agent: request.body.agent, agents: request.body.agents }, scope.seat(request), undefined, lab.access ? workspaceIdentityOf(request).userId : undefined);
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    const authTimer = request.authValid ? setInterval(() => { if (!request.authValid!()) stream.destroy(); },1000) : undefined;
    stream.once('close',()=>{if(authTimer)clearInterval(authTimer);});
    const heartbeat = setInterval(() => { if (!stream.destroyed) stream.write(': keepalive\n\n'); }, chatHeartbeatMs);
    const work = execution.run(event => {
      if (stream.destroyed || stream.writableEnded) return;
      if (request.authValid && !request.authValid()) { stream.destroy(); return; }
      if (stream.writableLength > chatSseWriteLimit) { stream.destroy(); return; }
      stream.write(`data: ${JSON.stringify(event)}\n\n`);
    }, { blockDeltas: request.headers[blockDeltaStream.header] === blockDeltaStream.value });
    void work.finally(() => { clearInterval(heartbeat); if(authTimer)clearInterval(authTimer); if (!stream.destroyed) stream.end(); });
    return reply;
  });
}
