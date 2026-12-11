import { isDeepStrictEqual } from 'node:util';
import type { SessionService, RecordState } from '../session/session-service.js';
import type { AnnotationActor, AnnotationService } from '../annotations/service.js';
import { RequestError } from '../contracts/errors.js';
import { extractSpatialResult, type SpatialResult } from '../contracts/spatial.js';
import { extractResourceResult, type ResourceResult } from '../contracts/resource-results.js';
import { extractTaskDiscovery, type TaskDiscovery } from '../contracts/continuous.js';
import { TaskResourceService } from '../context/situation/task-resources.js';
import { SpatialInputs } from '../spatial/inputs.js';
import { resolveResourceResult, validateResourceDelivery } from './task-resource-results.js';
import { resolveSpatialResult } from './spatial-results.js';
import { RESOURCE_ENTRY, RESULT_ENTRY } from './resource-tools.js';

type MapHistoryScope = Pick<SessionService, 'annotations' | 'context' | 'workspaces'>;

export function authorizeSpatialHistory(host: MapHistoryScope, record:RecordState,result:SpatialResult,actor?:AnnotationActor) {
  if(record.service) {
    const principal=record.service.contextPrincipal;
    if(!host.context || !principal || !record.service.streamEpochId) throw new RequestError('SPATIAL_FORBIDDEN','后台历史缺少获准来源范围。',403);
    const original=resolveSpatialResult(record.manager.getBranch(),result.resultRef);
    const fixed={...result};delete fixed.delivery;
    if(!isDeepStrictEqual(original,fixed)) throw new RequestError('SPATIAL_RESULT_INVALID','空间历史与原始计算不一致。',409);
    new SpatialInputs(undefined,host.context).authorize(result,{principal,signal:new AbortController().signal,check:()=>{},resolveResult:ref=>resolveSpatialResult(record.manager.getBranch(),ref)});
    return;
  }
  if(!host.annotations) throw new RequestError('SPATIAL_FORBIDDEN','当前身份无法读取该空间结果。',403);
  const current=actor ?? host.annotations.actorForSeat(record.seatId);
  new SpatialInputs(host.annotations,host.context).authorize(result,{actor:current,sessionId:(record.active?.parentView?.manager ?? record.manager).getSessionId(),taskId:host.workspaces.get(record.workspaceId,record.seatId).taskSpaceId!,signal:new AbortController().signal,check:()=>{},resolveResult:()=>{throw new Error('History projection does not resolve new results.');}});
}
export function authorizeTaskDiscoveryHistory(host: MapHistoryScope, record:RecordState,discovery:TaskDiscovery) {
  const principal=record.service?.contextPrincipal;
  if(!host.context || !principal || !record.service?.streamEpochId) throw new RequestError('SPATIAL_FORBIDDEN','任务发现历史缺少获准来源范围。',403);
  host.context.assertServiceScope(principal.scope);
  if(discovery.inputs.some(input=>input.objectRefs.some(ref=>!principal.scope.systemIds.includes(ref.systemId)))) throw new RequestError('SPATIAL_FORBIDDEN','当前范围不能读取任务发现的来源。',403);
  if(discovery.sourceQueries?.some(query=>!principal.scope.systemIds.includes(query.systemId))) throw new RequestError('SPATIAL_FORBIDDEN','当前范围不能读取任务发现的查询依据。',403);
  let requestId:string|undefined,called=false,found=false;
  for(const entry of record.manager.getBranch()) {
    if(entry.type==='custom' && entry.customType===RESOURCE_ENTRY) {requestId=(entry.data as {requestId:string}).requestId;called=false;}
    if(entry.type==='custom' && entry.customType===RESULT_ENTRY) {requestId=undefined;called=false;}
    if(entry.type!=='message' || requestId!==discovery.requestId) continue;
    const message=entry.message;
    if(message.role==='assistant') for(const content of message.content) if(content.type==='toolCall' && content.name==='analysis_task_candidates' && content.id===discovery.toolCallId && Object.keys(content.arguments).length===0) called=true;
    if(message.role!=='toolResult' || message.toolName!=='analysis_task_candidates' || message.toolCallId!==discovery.toolCallId || !called) continue;
    called=false;
    const original=extractTaskDiscovery(message.details,message.toolName,message.isError,message.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'));
    if(found || !original || !isDeepStrictEqual(original,discovery)) throw new RequestError('TASK_DISCOVERY_INVALID','任务发现历史与原始工具结果不一致。',409);
    found=true;
  }
  if(!found) throw new RequestError('TASK_DISCOVERY_INVALID','任务发现历史缺少本会话原始工具回执。',409);
  const scope={principal,signal:new AbortController().signal,check:()=>{},resolveResult:():SpatialResult=>{throw new Error('Discovery results cannot authorize native spatial result reads.');}};
  for(const result of discovery.spatialResults) new SpatialInputs(undefined,host.context).authorize(result,scope);
}
export function validateSpatialHistory(host: MapHistoryScope, record:RecordState,actor?:AnnotationActor) {
  let requestId:string|undefined;
  for(const entry of record.manager.getBranch()) {
    if(entry.type==='custom' && entry.customType===RESOURCE_ENTRY) requestId=(entry.data as {requestId:string}).requestId;
    if(entry.type==='custom' && entry.customType===RESULT_ENTRY) requestId=undefined;
    if(entry.type!=='message' || entry.message.role!=='toolResult') continue;
    const message=entry.message,result=extractSpatialResult(message.details,message.toolName,message.isError,message.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'));
    if(message.toolName==='spatial_analyze' && ((message.details as {spatialRejected?:boolean}|undefined)?.spatialRejected || !message.isError && !result)) throw new RequestError('SPATIAL_RESULT_INVALID','会话含未通过完整性校验的空间结果；原始记录保留，请在新会话重新分析。',409);
    if(result) {const owner=result.delivery??result;if(record.service && (owner.requestId!==requestId || owner.toolCallId!==message.toolCallId)) throw new RequestError('SPATIAL_RESULT_INVALID','空间历史的请求或调用归属不一致。',409);authorizeSpatialHistory(host, record,result,actor);}
    const discovery=extractTaskDiscovery(message.details,message.toolName,message.isError,message.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'));
    if(message.toolName==='analysis_task_candidates' && ((message.details as {taskDiscoveryRejected?:boolean}|undefined)?.taskDiscoveryRejected || !message.isError && !discovery)) throw new RequestError('TASK_DISCOVERY_INVALID','会话含未通过完整性校验的任务发现结果；原始记录保留，请在新会话重新分析。',409);
    if(discovery) {if(discovery.requestId!==requestId || discovery.toolCallId!==message.toolCallId) throw new RequestError('TASK_DISCOVERY_INVALID','任务发现历史的请求或调用归属不一致。',409);authorizeTaskDiscoveryHistory(host, record,discovery);}
  }
}

export function authorizeResourceHistory(host: MapHistoryScope, record: RecordState, result: ResourceResult, actor?: AnnotationActor) {
  if (!host.annotations || record.service) throw new RequestError('RESOURCE_FORBIDDEN', '当前身份无法读取该资源结果。', 403);
  const current = actor ?? host.annotations.actorForSeat(record.seatId);
  const parent = record.active?.parentView?.manager;
  const entries = parent ? [...parent.getBranch(), ...record.manager.getBranch()] : record.manager.getBranch();
  const origin = resolveResourceResult(entries, result.resultRef);
  validateResourceDelivery(entries, result);
  if (!isDeepStrictEqual({ ...result, delivery: undefined }, { ...origin, delivery: undefined })) throw new RequestError('RESOURCE_RESULT_INVALID', '资源结果与原始调用不一致。', 409);
  new TaskResourceService(host.annotations, host.context).authorize(result, { actor: current, sessionId: (parent ?? record.manager).getSessionId(), taskId: host.workspaces.get(record.workspaceId, record.seatId).taskSpaceId!, signal: new AbortController().signal, check: () => {}, resolveMessage: () => { throw new Error('History projection does not resolve new reports.'); } });
}
export function authorizeResultHistory(host: MapHistoryScope, record: RecordState, actor: AnnotationActor) {
  // Keep native audit records intact; refuse sending revoked or damaged facts to the provider.
  for (const entry of record.manager.getBranch()) {
    if (entry.type !== 'message' || entry.message.role !== 'toolResult') continue;
    const message = entry.message;
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const spatial = extractSpatialResult(message.details, message.toolName, message.isError, text);
    if (message.toolName === 'spatial_analyze' && ((message.details as {spatialRejected?: boolean} | undefined)?.spatialRejected || !message.isError && !spatial)) throw new RequestError('SPATIAL_RESULT_INVALID', '会话含未通过完整性校验的空间结果；原始记录保留，请在新会话重新分析。', 409);
    if (spatial) authorizeSpatialHistory(host, record, spatial, actor);
    const resources = extractResourceResult(message.details, message.toolName, message.isError, text);
    if (message.toolName === 'task_resource_query' && ((message.details as {resourceRejected?: boolean} | undefined)?.resourceRejected || !message.isError && !resources)) throw new RequestError('RESOURCE_RESULT_INVALID', '会话含未通过完整性校验的资源结果；原始记录保留，请在新会话重新查询。', 409);
    if (resources) authorizeResourceHistory(host, record, resources, actor);
  }
}

export function authorizeLiveResource(annotations: AnnotationService, context: MapHistoryScope['context'],
  result: ResourceResult, actor: AnnotationActor, sessionId: string, taskId: string, signal: AbortSignal) {
  new TaskResourceService(annotations, context).authorize(result, {
    actor, sessionId, taskId, signal, check: () => {},
    resolveMessage: () => { throw new Error('Event projection does not resolve reports.'); },
  });
}
