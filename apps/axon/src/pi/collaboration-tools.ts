import { guardedTool, safetyTraits, approvalPolicy, type GuardedTool } from './guarded-tools.js';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { isDeepStrictEqual } from 'node:util';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { CollaborationService, type AgentCommitGrant } from '../collaboration/service.js';
import { handoffConfirmation, workActionToolSchema, workReadSchema, handoffImportSchema, type ActorContext, type WorkPrepareInput } from '../contracts/collaboration.js';
import type { Workspace } from '../contracts/index.js';
import { RequestError } from '../contracts/errors.js';
import { filePath } from '../files/service.js';

export interface ApprovedWorkAction { operationId: string; parameters: Record<string, unknown>; grant: AgentCommitGrant }
interface Options {
  actor: ActorContext; workspace: Workspace; sessionId: string; requestId: string; signal: AbortSignal;
  isolatedFiles?: boolean;
  check: () => void;
  authorizeTask?: (taskId:string)=>void;
  fail: () => void;
}
// The collaboration service always operates on project files. Translating a
// session path by basename could silently hand off a different, older file.
function projectPath(path: string, isolated: boolean, importing = false) {
  if (!isolated) return path.startsWith('/workspace/') ? path.slice('/workspace/'.length) : path;
  const prefix = '/project/';
  if (!path.startsWith(prefix) || path.length === prefix.length || path[prefix.length] === '/') {
    throw new RequestError('INVALID_INPUT', importing
      ? '接收文件时请省略目标路径，或指定 /project/ 下的完整项目路径。'
      : '交接仅支持 /project/ 下的完整项目路径。对话附件或交付文件请先保存到项目，核对实际路径后再交接。');
  }
  return filePath(path.slice(prefix.length));
}

/** Only explicit business/input rejections can be corrected by the model. */
export function recoverableWorkError(error: unknown): error is RequestError {
  return error instanceof RequestError && [
    'INVALID_INPUT', 'WORK_NOT_FOUND', 'WORK_CONFLICT', 'PRIVATE_TASK', 'TASK_NOT_FOUND', 'TASK_ARCHIVED', 'FORBIDDEN',
    'FILE_NOT_FOUND', 'FILE_TOO_LARGE', 'FILE_UNSAFE_FILE', 'FILE_EXISTS',
  ].includes(error.code);
}
/** Separate service DTO: never rewrite the model call or its native history. */
export function scopedWorkAction(service: CollaborationService, actor: ActorContext, workspace: Workspace, parameters: unknown, isolated = false): WorkPrepareInput {
  if (!Check(workActionToolSchema, parameters)) throw new RequestError('INVALID_INPUT', '工作操作参数无效。');
  if (!workspace.taskSpaceId) throw new RequestError('WORK_NOT_FOUND', '当前工作区没有可交接的项目。', 404);
  const value = structuredClone(parameters.action);
  if (value.kind === 'assign') return { ...value, taskSpaceId: workspace.taskSpaceId,
    payload: { ...value.payload, workspaceId: workspace.id, inputPaths: value.payload.inputPaths.map(path => projectPath(path, isolated)) } };
  if (service.read(actor, value.workItemId).taskSpaceId !== workspace.taskSpaceId) {
    throw new RequestError('WORK_NOT_FOUND', '操作不属于当前会话项目，请进入对应项目会话。', 404);
  }
  if (value.kind === 'submit') return { ...value, payload: { ...value.payload, workspaceId: workspace.id, path: projectPath(value.payload.path, isolated) } };
  return value;
}

/** Ordinary Pi tools; the host's existing beforeToolCall hook owns approval. */
export function collaborationTools(service: CollaborationService, options: Options) {
  const { actor, workspace, isolatedFiles = false } = options;
  const fileGuidance = isolatedFiles
    ? '交接使用项目文件的固定副本。assign 的 inputPaths 和 submit 的 path 必须是 /project/ 下的完整路径。对话附件或交付文件请先保存到项目并核对实际路径，不能用同名项目文件替代。'
    : '文件来自当前工作区，交接使用固定副本。';
  const approvals = new Map<string, ApprovedWorkAction>();
  async function execute<T>(operation: (signal: AbortSignal) => T | Promise<T>, signal?: AbortSignal) {
    options.check();
    const combined = AbortSignal.any([options.signal, ...(signal ? [signal] : [])]);
    combined.throwIfAborted();
    try {
      const result = await operation(combined);
      combined.throwIfAborted();options.check();
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result };
    } catch (error) {
      if (error instanceof RequestError) throw new Error(`${error.code}: ${error.message}`);
      if (combined.aborted) throw new Error('当前操作已停止；已提交的业务结果仍保留，请查询确认。');
      throw new Error('工作交接未完成，请查询原操作结果后再决定是否重试。');
    }
  }
  const tools = [
    defineTool({ name: 'work_item_list', label: '查看工作待办', description: '查询当前席位在当前项目的工作，包含工作ID、目标和当前状态；不会签收或启动执行。',
      parameters: Type.Object({}, { additionalProperties: false }), executionMode: 'parallel',
      execute: (_id, _params, signal) => execute(() => service.list(actor).filter(item => item.taskSpaceId === workspace.taskSpaceId), signal) }),
    defineTool({ name: 'work_item_read', label: '查看工作详情', description: '提供workItemId查最新工作状态、revision、输入及提交记录；或只提供operationId查原操作的状态和回执。两个参数必须且只能选一个。结果不确定时先查询，不重复上报。',
      parameters: workReadSchema, executionMode: 'parallel',
      execute: (_id, params, signal) => execute(() => {
        if (Boolean(params.workItemId) === Boolean(params.operationId)) throw new RequestError('INVALID_INPUT', '请选择一个工作编号或操作编号查询。');
        const result=params.operationId ? service.getAction(actor, params.operationId) : service.read(actor, params.workItemId!);
        options.authorizeTask?.(result.taskSpaceId);return result;
      }, signal) }),
    defineTool({ name: 'work_item_action', label: '工作交接', description: '发起分派（assign）、签收（claim）、提交文件（submit）或验收／退回（review）。系统核对内容并展示确认卡，本次调用等待用户批准后执行；成功返回 committed=true、交接回执及实际文件清单，表示已执行。' + fileGuidance + 'assign 新建分派，依据已有对话和资料确定接收席位、工作目标与附件，不需要已有工作编号或修订号。claim、submit、review 操作已有工作，工作编号与 expectedRevision 从工作详情取得。当现有信息不足以确定接收对象、工作范围或附件选择时，先澄清。',
      parameters: workActionToolSchema, executionMode: 'sequential',
      execute: (toolCallId, params, signal) => execute(async scopedSignal => {
        const approved = approvals.get(toolCallId); approvals.delete(toolCallId);
        if (!approved || !isDeepStrictEqual(approved.parameters, params)) {
          options.fail();
          throw new RequestError('CONFIRMATION_REQUIRED', '该调用未获得对应内容的确认。', 409);
        }
        try {
          const action=service.getAction(actor,approved.operationId);
          options.authorizeTask?.(action.taskSpaceId);
          if(action.taskSpaceId!==workspace.taskSpaceId)throw new RequestError('WORK_NOT_FOUND','操作不属于当前会话项目。',404);
          const files = action.files;
          const receipt = await service.commitAgent(actor, approved.operationId, approved.grant, scopedSignal);
          return { ...receipt, committed: true, files };
        }
        catch (error) {
          if (!scopedSignal.aborted && !recoverableWorkError(error)) options.fail();
          const code = error instanceof RequestError ? error.code : 'WORK_ACTION_FAILED';
          const reason = error instanceof RequestError ? error.message : '工作交接结果尚未确认，请查询原操作。';
          throw new RequestError(code, `${reason} operationId=${approved.operationId}`, error instanceof RequestError ? error.statusCode : 503);
        }
      }, signal) }),
    defineTool({ name: 'handoff_import_file', label: '接收交接文件', description: isolatedFiles
      ? '将获准交接的固定文件复制到当前席位的项目文件中，同名不同内容不覆盖。省略 path 或指定 /project/ 下的完整路径。返回的 path 是项目相对路径，读取时请加 /project/ 前缀。'
      : '将获准交接的固定文件复制到当前席位同项目工作区，返回普通文件路径供read/bash处理。已有相同内容可复用，同名不同内容不覆盖，可指定其他相对路径。',
      parameters: handoffImportSchema, executionMode: 'sequential',
      execute: (_id, params, signal) => execute(scopedSignal => service.importFile(actor, params.fileId, workspace.id, params.path ? projectPath(params.path, isolatedFiles, true) : undefined, scopedSignal), signal) }),
  ];
  return tools.map((definition): GuardedTool => {
    if (definition.name !== 'work_item_action') return guardedTool(definition, {traits:safetyTraits(definition.name === 'handoff_import_file' ? 'R1_WORKSPACE_WRITE' : 'R0_READ')});
    return guardedTool(definition, {traits:safetyTraits('R3_BUSINESS_COMMIT'),subjectKind:'handoff', dispose:() => approvals.clear(),
      checkPermissions: async call => {
        try {
          options.check();
          const parameters = structuredClone(call.args);
          const input = scopedWorkAction(service,actor,workspace,parameters,isolatedFiles);
          const prepared = await service.prepare(actor,input,{source:'agent',sessionId:options.sessionId,requestId:options.requestId,toolCallId:call.toolCallId},options.signal);
          options.check(); options.signal.throwIfAborted();
          const action = service.getAction(actor,prepared.operationId);
          if (action.status !== 'prepared') throw new RequestError('WORK_CONFLICT',`操作已失效或结束，请查询原操作。operationId=${action.operationId}`,409);
          const handoff = handoffConfirmation(action);
          return {kind:'ask',policy:approvalPolicy('work_item_action','确认本次工作交接的对象、内容与固定文件后执行。'),title:handoff.title,description:handoff.description,payload:{type:'handoff',handoff},allowSessionApproval:false,
            onApproved:interactionId => {
              const grant = {sessionId:options.sessionId,requestId:options.requestId,toolCallId:call.toolCallId,interactionId};
              service.authorizeAgent(actor,handoff.operationId,grant);
              approvals.set(call.toolCallId,{operationId:handoff.operationId,parameters,grant});
            }};
        } catch (error) { if (recoverableWorkError(error)) return {kind:'recoverable_error',reason:`${error.code}: ${error.message}`}; throw error; }
      }});
  });
}
