import { directorRoutes } from './director-routes.js';
import { ScenarioScope } from '../scenario/scope.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SessionService } from '../session/session-service.js';
import type { BackgroundService } from '../background/service.js';
import type { ScenarioActor, ScenarioMutationResult } from '../contracts/scenarios.js';
import { isScenarioClock, SCENARIO_MODES } from '../contracts/scenarios.js';
import { RequestError } from '../contracts/errors.js';
import { contextInteger, contextRecord, contextText, contextTimestamp } from '../context/validation.js';
import { readContextJson } from '../context/http.js';
import { Mutex } from '../resources/files.js';
import { identityOf } from './auth.js';
import type { apiScope } from './seat-scope.js';
import { ScenarioTasks, scenarioId } from './scenario-tasks.js';
import { scenarioTaskBootstrap, scenarioTaskDefinitions } from '../scenario/task-definitions.js';

const conflict=(message:string)=>new RequestError('SCENARIO_HOST_CONFLICT',message,409);
const empty={type:'object',additionalProperties:false};
const operationId=(value:unknown)=>{const text=contextText(value,36);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text))throw conflict('请使用稳定的UUID操作编号。');return text;};
export function scenarioDirector(lab:SessionService,background:BackgroundService|undefined,request:FastifyRequest) {
  const presented=identityOf(request),actor=lab.access?.identity(presented.userId),config=lab.context?.config.simulation;
  if(!actor||!actor.controlScenarios||!config?.directorSeatId||actor.seatId!==config.directorSeatId)throw new RequestError('FORBIDDEN','当前账号无权访问场景导演台。',403);
  if(request.authValid&&!request.authValid())throw new RequestError('AUTH_REQUIRED','请重新登录后继续。',401);
  if(!config.enabled||!background||!lab.context)throw new RequestError('SIMULATION_DISABLED','场景控制未启用。',404);
  const visible=lab.context.catalog(actor.seatId).systems.map(s=>s.id);
  for(const source of config.sources){
    background.permission(actor,source.sourceId);
    if(!visible.includes(source.systemId)||background.config.sources.find(s=>s.sourceId===source.sourceId)?.systemId!==source.systemId)throw new RequestError('CONTEXT_FORBIDDEN','导演席缺少场景来源读取范围。',403);
  }
  return {actor,config};
}

/** Authenticated proxy only; the browser never selects a source URL, credential or actor. */
export async function scenarioRoutes(app:FastifyInstance,lab:SessionService,scope:ReturnType<typeof apiScope>,background:BackgroundService|undefined,env:NodeJS.ProcessEnv) {
  const simulation=lab.context?.config.simulation;
  if(!lab.access||!simulation?.enabled||!simulation.directorSeatId)return;
  const runScope=new ScenarioScope(lab.context!.config,env,lab.connectors?input=>lab.connectors!.resolveLegacy(input):undefined);lab.scenario=runScope;lab.access.scenario=runScope;lab.context!.scenario=runScope;
  const tasks=new ScenarioTasks(lab.config.dataDir,lab.access),bootstrapMutex=new Mutex();let initialized=false;
  const initialize=()=>bootstrapMutex.run(async()=>{if(initialized)return;lab.connectors?.resolveLegacy({control:true});
  await tasks.prepare(async(id,definitions,bootstrap)=>{
    const raw=contextRecord(await runScope.provenance(id),['instanceId','tasks','taskBootstrap','notifications','actions'],['instanceId','tasks']);
    const savedBootstrap=scenarioTaskBootstrap(raw.taskBootstrap);
    if(raw.instanceId!==id||JSON.stringify(savedBootstrap)!==JSON.stringify(bootstrap)||JSON.stringify(scenarioTaskDefinitions(raw.tasks,savedBootstrap))!==JSON.stringify(definitions))throw conflict('任务归属与已保存来源不一致。');
  });
  const transition=await tasks.directorTransition();if(transition?.state==='pending'){if(transition.input.expectedInstanceId)runScope.close(transition.input.expectedInstanceId);if(transition.nextInstanceId)runScope.close(transition.nextInstanceId);}
  const unfinished=await tasks.activation();
  if(unfinished?.state==='pending'){if(unfinished.previousInstanceId)runScope.close(unfinished.previousInstanceId);runScope.close(unfinished.instanceId);}
  await runScope.sync();
  if(background)await runScope.reconcileLegacy(await Promise.all(background.store.listEvents().filter(event=>event.scenarioInstanceId===undefined&&simulation.sources.some(source=>source.sourceId===event.sourceId&&lab.context!.config.systems.some(system=>system.id===source.systemId&&system.scenarioClock===true))).map(async event=>({...event,text:await background.eventText(event)}))),(eventId,id)=>background.bindLegacyScenario(eventId,id));
  if(runScope.activeId()&&runScope.isWritable(runScope.activeId()!))await background?.activateRun(runScope.activeId()!);

  initialized=true;});
  try{await initialize();}catch(error){if(!(error instanceof RequestError&&['CONNECTOR_LEGACY_UNAVAILABLE','CONNECTOR_CREDENTIAL_REQUIRED'].includes(error.code)))throw error;}

  const mutex=new Mutex(),base=`${scope.base}/simulation`;
  const call=async(request:FastifyRequest,path:string,body?:Record<string,unknown>,includeActor=true)=>{
    scenarioDirector(lab,background,request);
    await initialize();
    const {actor,config}=scenarioDirector(lab,background,request),connection=lab.connectors?.resolveLegacy({control:true}),token=connection?.token??env[config.tokenEnv];
    if(!token)throw new RequestError('SIMULATION_UNAVAILABLE','场景控制凭证未配置。',503);
    const by:ScenarioActor={userId:actor.userId,seatId:actor.seatId};
    return readContextJson(new URL(`${connection?.endpoint??config.baseUrl}/control/${path}`),token,undefined,{maxBytes:2*1024*1024,method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:includeActor?{...body,actor:by}:body})});
  };
  const status=async(request:FastifyRequest,id:string)=>{
    const raw=await call(request,`instances/${scenarioId(id)}`),r=contextRecord(raw,['instance','steps','timeline','objects','reports','actions','operations','taskDefinitions','taskBootstrap'],['instance','actions']);
    if(!r.instance||typeof r.instance!=='object')throw conflict('来源场景状态无效。');
    const i=r.instance as Record<string,unknown>,clock={instanceId:i.instanceId,businessNow:i.businessNow,revision:i.revision};
    if(!isScenarioClock(clock)||clock.instanceId!==id||typeof i.paused!=='boolean'||!['prepared','active','frozen'].includes(String(i.status))||!Array.isArray(r.actions))throw conflict('来源场景状态无效。');
    if (r.timeline !== undefined) {
      if (!Array.isArray(r.timeline)) throw conflict('来源事件列表无效。');
      for (const item of r.timeline) {
        const node = contextRecord(item, ['id', 'title', 'description', 'businessTime', 'messageCount', 'taskCodes', 'kind', 'state'], ['id', 'title', 'description', 'businessTime', 'messageCount']);
        scenarioId(node.id);
        contextText(node.title, 200);
        contextText(node.description, 4000);
        contextTimestamp(node.businessTime);
        contextInteger(node.messageCount, 0);
        if (node.kind !== undefined && node.kind !== 'source' && node.kind !== 'execution'
          || node.state !== undefined && node.state !== 'applied' && node.state !== 'pending'
          || node.taskCodes !== undefined && (!Array.isArray(node.taskCodes) || node.taskCodes.some(code => !['T01', 'T02', 'T03'].includes(String(code))))) {
          throw conflict('来源事件类型或状态无效。');
        }
      }
    }
    const full=contextRecord(await runScope.provenance(id),['instanceId','tasks','taskBootstrap','notifications','actions'],['instanceId','tasks','actions']);
    const bootstrap=scenarioTaskBootstrap(r.taskBootstrap),provenanceBootstrap=scenarioTaskBootstrap(full.taskBootstrap);
    const debug=i.operationMode==='free_debug';
    if(debug&&(i.definitionId!=='free-debug'||i.definitionVersion!=='1'||bootstrap!==undefined||provenanceBootstrap!==undefined||!Array.isArray(full.tasks)||full.tasks.length!==0))throw conflict('调试快照无效。');
    if(!debug&&!bootstrap&&!['1','2','3'].includes(String(i.definitionVersion))||bootstrap&&(bootstrap.definitionId!==i.definitionId||bootstrap.definitionVersion!==i.definitionVersion||bootstrap.definitionHash!==i.definitionHash)||JSON.stringify(bootstrap)!==JSON.stringify(provenanceBootstrap))throw conflict('来源开场任务版本与场景不一致。');
    const taskDefinitions=debug?[]:scenarioTaskDefinitions(full.tasks,bootstrap);
    if(full.instanceId!==id||!Array.isArray(full.actions))throw conflict('来源通知记录无效。');
    const sendStates=full.actions.map(action=>{if(!action||typeof action!=='object'||!('sendState' in action)||!['unsent','unconfirmed','accepted'].includes(String(action.sendState)))throw conflict('通知回执状态无效。');return String(action.sendState);});
    return {operationMode:debug?'free_debug' as const:'scenario' as const,clock,paused:i.paused,status:String(i.status),sendStates,definitionId:contextText(i.definitionId,64),definitionVersion:contextText(i.definitionVersion,64),definitionHash:contextText(i.definitionHash,128),taskBootstrap:bootstrap,taskDefinitions};
  };
  const checkTaskManagement=(request:FastifyRequest)=>{const {actor}=scenarioDirector(lab,background,request);if(!actor.createPublicTask)throw new RequestError('FORBIDDEN','演示任务准备还需要工作任务管理权限。',403);return actor;};
  const mutation=(body:unknown,extra:string[]=[]):Record<string,unknown>&{clientActionId:string;expectedRevision:number}=>{
    const r=contextRecord(body,['clientActionId','expectedRevision',...extra],['clientActionId','expectedRevision']);
    return {...r,clientActionId:operationId(r.clientActionId),expectedRevision:contextInteger(r.expectedRevision)};
  };
  const reconcile=async(request:FastifyRequest,id:string)=>{
    const raw=await call(request,`operations/${operationId(id)}`),receipt=await tasks.activation();
    if(receipt?.state==='pending'&&receipt.operationId===id){
      const r=contextRecord(raw,['instance','operation','actions'],['instance','operation','actions']);
      if(!r.instance||typeof r.instance!=='object'||!r.operation||typeof r.operation!=='object')throw conflict('激活操作回执无效。');
      const instance=r.instance as Record<string,unknown>,op=r.operation as Record<string,unknown>;
      if(instance.instanceId!==receipt.instanceId||op.id!==id||op.kind!=='activate')throw conflict('激活回执与原操作不一致。');
      await runScope.confirmActive(receipt.instanceId);
      await tasks.saveActivation({...receipt,state:'complete'});
      runScope.open(receipt.instanceId);
      await background?.activateRun(receipt.instanceId);
    }
    return raw;
  };

  app.get(`${base}/scenarios`,{schema:{querystring:empty}},request=>call(request,'scenarios'));
  app.get<{Querystring:{cursor?:string;limit?:number}}>(`${base}/instances`,{schema:{querystring:{...empty,properties:{cursor:{type:'string',pattern:'^[0-9]+$'},limit:{type:'integer',minimum:1,maximum:20}}}}},request=>{
    const q=new URLSearchParams();if(request.query.cursor!==undefined)q.set('cursor',request.query.cursor);if(request.query.limit!==undefined)q.set('limit',String(request.query.limit));return call(request,`instances${q.size?`?${q}`:''}`);
  });
  const params={type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'}}};
  app.get<{Params:{id:string}}>(`${base}/instances/:id`,{schema:{params,querystring:empty}},request=>call(request,`instances/${scenarioId(request.params.id)}`));
  app.get<{Params:{id:string}}>(`${base}/operations/:id`,{schema:{params,querystring:empty}},request=>mutex.run(()=>{scenarioDirector(lab,background,request);return reconcile(request,request.params.id);}));
  app.post(`${base}/instances`,{schema:{querystring:empty}},request=>mutex.run(async()=>{
    scenarioDirector(lab,background,request);await tasks.assertSettled();
    const r=contextRecord(request.body,['definitionId','version','mode','clientActionId','businessDay'],['definitionId','version','mode','clientActionId']);
    if(!SCENARIO_MODES.includes(r.mode as typeof SCENARIO_MODES[number]))throw conflict('场景模式无效。');
    if(r.businessDay!==undefined)contextTimestamp(`${contextText(r.businessDay,10)}T00:00:00+08:00`);
    return call(request,'instances',{...r,definitionId:contextText(r.definitionId,64),version:contextText(r.version,64),clientActionId:operationId(r.clientActionId)});
  }));
  app.get<{Params:{id:string}}>(`${base}/instances/:id/preflight`,{schema:{params,querystring:empty}},async request=>{
    scenarioDirector(lab,background,request);const id=scenarioId(request.params.id),current=await status(request,id);
    const jobs=background!.store.listJobs().filter(job=>job.scenarioInstanceId===id);
    return {queuedJobs:jobs.filter(job=>job.status==='queued').length,runningJobs:jobs.filter(job=>job.status==='running').length,
      foregroundRequests:lab.scenarioRequestCount(id),unconfirmedNotifications:current.sendStates.filter(state=>state==='unconfirmed').length,
      unsentNotifications:current.sendStates.filter(state=>state==='unsent').length};
  });
  app.get<{Params:{id:string}}>(`${base}/instances/:id/initialize`,{schema:{params,querystring:empty}},async request=>{
    const {actor}=scenarioDirector(lab,background,request),state=await status(request,request.params.id),result=await tasks.read(actor,request.params.id,state.taskBootstrap,state.taskDefinitions);
    if(JSON.stringify(result.taskBootstrap)!==JSON.stringify(state.taskBootstrap))throw conflict('本轮保存的开场任务版本与来源不一致。');return result;
  });
  app.post<{Params:{id:string}}>(`${base}/instances/:id/initialize`,{schema:{params,querystring:empty}},request=>mutex.run(async()=>{
    const actor=checkTaskManagement(request);await tasks.assertSettled();
    const r=contextRecord(request.body,['clientActionId'],['clientActionId']),id=scenarioId(request.params.id);
    const state=await status(request,id);if(state.operationMode==='free_debug')throw conflict('自由调试不创建演练开场任务。');if(state.status==='frozen')throw conflict('旧轮已经冻结，不能初始化任务。');
    const definitionResponse=contextRecord(await call(request,`instances/${id}/tasks`),['items','taskBootstrap'],['items']);
    const bootstrap=scenarioTaskBootstrap(definitionResponse.taskBootstrap);
    if(JSON.stringify(bootstrap)!==JSON.stringify(state.taskBootstrap))throw conflict('来源开场任务定义已变化。');
    const definitions=scenarioTaskDefinitions(definitionResponse.items,bootstrap);
    return tasks.initialize(actor,id,operationId(r.clientActionId),definitions,()=>{checkTaskManagement(request);},bootstrap);
  }));
  app.post<{Params:{id:string}}>(`${base}/instances/:id/activate`,{schema:{params,querystring:empty}},request=>mutex.run(async()=>{
    const {actor}=scenarioDirector(lab,background,request),id=scenarioId(request.params.id),input=mutation(request.body,['expectedActiveRevision','terminateUnsent']);
    const activeRevision=contextInteger(input.expectedActiveRevision,0);if(input.terminateUnsent!==undefined&&typeof input.terminateUnsent!=='boolean')throw conflict('终止未发送通知的决定无效。');
    const hash=JSON.stringify([id,actor.userId,input.expectedRevision,activeRevision,input.terminateUnsent??false]);
    try{
      await tasks.assertSettled(input.clientActionId);let receipt=await tasks.activation();
      if(receipt?.operationId===input.clientActionId){
        if(receipt.inputHash!==hash||receipt.userId!==actor.userId)throw conflict('相同激活编号的内容或操作者已变化。');
        try{return await reconcile(request,input.clientActionId);}catch(error){if(!(error instanceof RequestError&&error.code==='CONTEXT_NOT_FOUND'))throw error;}
      }
      // Reject known source conflicts before persisting a pending receipt or archiving old tasks.
      const next=await status(request,id);
      if(next.operationMode==='free_debug')throw conflict('自由调试仅可通过导演台切换启动。');
      await tasks.requireReady(actor,id,next.taskBootstrap,next.taskDefinitions);
      if(next.status!=='prepared'||next.clock.revision!==input.expectedRevision)throw conflict('新轮状态或修订已变化，请刷新后核对。');
      const definitions=contextRecord(await call(request,'scenarios'),['items'],['items']);
      if(!Array.isArray(definitions.items)||!definitions.items.some(item=>{
        if(!item||typeof item!=='object'||Array.isArray(item))return false;
        const definition=item as Record<string,unknown>;
        return definition.id===next.definitionId&&definition.version===next.definitionVersion&&definition.definitionHash===next.definitionHash;
      }))throw conflict('场景定义已变化，旧轮仅可读，请创建新轮。');
      const raw=await call(request,'instances'),list=contextRecord(raw,['items','activeInstanceId','activeRevision','hasMore','nextCursor'],['items','activeInstanceId','activeRevision']);
      const previous=list.activeInstanceId===null?null:scenarioId(list.activeInstanceId);
      if(list.activeRevision!==activeRevision)throw conflict('活动轮次已变化，请刷新后核对。');
      if(previous&&previous!==id){
        const old=await status(request,previous);
        if(!old.paused||old.sendStates.includes('unconfirmed')||old.sendStates.includes('unsent')&&input.terminateUnsent!==true)throw conflict('请先暂停旧轮并核清通知；未发送通知需明确选择终止旧轮。');
        checkTaskManagement(request);
      }
      receipt={operationId:input.clientActionId,instanceId:id,previousInstanceId:previous,userId:actor.userId,inputHash:hash,state:'pending'};
      await tasks.saveActivation(receipt);
      runScope.close(id);
      if(previous&&previous!==id){
        runScope.close(previous);
        await Promise.all([background?.stopRun(previous),lab.stopScenario(previous)]);
        const taskIds=lab.access!.db.prepare("SELECT id FROM task_spaces WHERE json_extract(data,'$.scenarioInstanceId')=?").all(previous).map(row=>String(row.id));
        if(lab.access!.hasAdmissions(taskIds))throw conflict('资料仍有正在处理的写入，请核对后继续原操作。');
      }
      if(previous&&previous!==id)await tasks.archive(actor,previous,taskId=>(lab.collaboration?.hasUnfinishedTask(taskId)??false)||(background?.store.hasTaskReservations(taskId)??false),()=>{checkTaskManagement(request);});
      const result=await call(request,`instances/${id}/activate`,{...input,expectedActiveRevision:activeRevision}) as ScenarioMutationResult;
      if(result.instance?.instanceId!==id||result.operation?.id!==input.clientActionId||result.operation.kind!=='activate')throw conflict('激活回执与请求不一致，请核对原操作。');
      await runScope.confirmActive(id);
      await tasks.saveActivation({...receipt,state:'complete'});
      runScope.open(id);
      await background?.activateRun(id);return result;
    }catch(error){
      if(error instanceof RequestError&&[401,403].includes(error.statusCode))throw error;
      scenarioDirector(lab,background,request);
      const pending=await tasks.activation();
      if(pending?.state==='pending'&&pending.operationId===input.clientActionId&&pending.instanceId===id&&pending.userId===actor.userId&&pending.inputHash===hash){
        throw new RequestError('SCENARIO_ACTIVATION_PENDING',`激活操作 ${input.clientActionId} 尚待核对。请保留原请求，先查询回执，再继续同一请求；已完成的归档不会自动撤销。${error instanceof RequestError?error.message:''}`,409);
      }
      throw error;
    }
  }));
  app.post<{Params:{id:string}}>(`${base}/instances/:id/preview`,{schema:{params,querystring:empty}},request=>{
    const input=contextRecord(request.body??{},['expectedRevision']);if(input.expectedRevision!==undefined)contextInteger(input.expectedRevision);return call(request,`instances/${scenarioId(request.params.id)}/preview`,input,false);
  });
  app.post<{Params:{id:string;stepId:string}}>(`${base}/instances/:id/steps/:stepId`,{schema:{params:{...params,required:['id','stepId'],properties:{...params.properties,stepId:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,64}$'}}},querystring:empty}},request=>mutex.run(async()=>{
    scenarioDirector(lab,background,request);await tasks.assertSettled();return call(request,`instances/${scenarioId(request.params.id)}/steps/${scenarioId(request.params.stepId)}`,mutation(request.body));
  }));
  app.post<{Params:{id:string}}>(`${base}/instances/:id/control`,{schema:{params,querystring:empty}},request=>mutex.run(async()=>{
    scenarioDirector(lab,background,request);await tasks.assertSettled();const input=mutation(request.body,['action']);if(!['pause','resume'].includes(String(input.action)))throw conflict('场景控制动作无效。');return call(request,`instances/${scenarioId(request.params.id)}/control`,input);
  }));
  directorRoutes(app,lab,background!,scope,tasks,runScope,mutex,call,status);
  return {
    allowed(request:FastifyRequest){try{scenarioDirector(lab,background,request);return true;}catch{return false;}},
    action(request:FastifyRequest,id:string,send=false){return mutex.run(async()=>{
      scenarioDirector(lab,background,request);const path=`scenario-actions/${operationId(id)}`;
      if(!send)return call(request,path);await tasks.assertSettled();
      const saved=await call(request,path) as {instanceId:string};const current=await status(request,scenarioId(saved.instanceId));
      const body=contextRecord(request.body??{},current.operationMode==='free_debug'?['instanceId','expectedRevision']:[],current.operationMode==='free_debug'?['instanceId','expectedRevision']:[]);
      if(current.operationMode==='free_debug'&&(body.instanceId!==saved.instanceId||contextInteger(body.expectedRevision)!==current.clock.revision))throw conflict('调试轮次或修订已变化。');
      return call(request,`${path}/send`,body);
    });},
  };
}
