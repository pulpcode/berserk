import { guardedTool, safetyTraits, approvalPolicy, type GuardedTool } from './guarded-tools.js';
import { Type } from 'typebox';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { isDeepStrictEqual } from 'node:util';
import { commandToolSchema } from '../contracts/commands.js';
import type { CommandService } from '../commands/service.js';
import { RequestError } from '../contracts/errors.js';

export interface ApprovedCommand { id: string; parameters: Record<string, unknown> }
export function commandTools(service: CommandService, options: {
  seatId: string; taskId: string; check: () => void; signal: AbortSignal;
  workspaceId: string; sessionId: string; requestId: string;
}) {
  const approvals = new Map<string, ApprovedCommand>();
  const preparedIds = new Set<string>();
  const tools = [
    defineTool({ name: 'simulation_command_send', label: '下达指令',
      description: '向模拟外部系统下达派遣（dispatch）、改道（reroute）或取消执行（cancel）指令。改道和取消须引用原始派遣的rootCommandId及当前execution.revision，并指定原车辆子集、保留目的地。系统展示本次具体内容，等待人员确认后发送；接收回执说明已接收；执行受理、出发、受阻和到场以execution中的状态与逐车记录为准，executionError表示进展待核。可选attachmentFileId引用已获准的固定交接文件。结果不明时查询原编号，不重新发送。',
      parameters: commandToolSchema, executionMode: 'sequential',
      execute: async (toolCallId, parameters, signal) => {
        options.check();
        const grant = approvals.get(toolCallId); approvals.delete(toolCallId);
        if (!grant || !isDeepStrictEqual(grant.parameters, parameters)) throw new RequestError('CONFIRMATION_REQUIRED', '本次内容尚未获得对应确认。', 409);
        const combined = AbortSignal.any([options.signal, ...(signal ? [signal] : [])]);
        const result = await service.commit(options.seatId, grant.id, 'agent', combined);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result };
      },
    }),
    defineTool({ name: 'simulation_command_read', label: '核查指令', description: '查看当前任务下达记录；提供commandId时查询该指令的外部执行进展及不明回执，包含根指令、执行修订、逐车状态和实际位置。查询不会重新发送。',
      parameters: Type.Object({ commandId: Type.Optional(Type.String({ pattern: '^[0-9a-f-]{36}$' })) }, { additionalProperties: false }), executionMode: 'sequential',
      execute: async (_id, parameters, signal) => {
        options.check();
        const combined = AbortSignal.any([options.signal, ...(signal ? [signal] : [])]);
        if (parameters.commandId && service.read(options.seatId, parameters.commandId).taskSpaceId !== options.taskId) throw new RequestError('COMMAND_NOT_FOUND', '指令不属于当前任务。', 404);
        const result = parameters.commandId ? await service.reconcile(options.seatId, parameters.commandId, combined) : service.list(options.seatId, options.taskId);
        options.check();
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], details: result };
      },
    }),
  ];
  return tools.map((definition): GuardedTool => guardedTool(definition, definition.name === 'simulation_command_read' ? {traits:safetyTraits('R0_READ')} : {
    traits:safetyTraits('R3_BUSINESS_COMMIT'),subjectKind:'command',
    dispose:() => {approvals.clear(); for (const id of preparedIds) service.expire(options.seatId,id);},
    checkPermissions:async call => {
      try {
        options.check();
        const parameters = structuredClone(call.args);
        const action = await service.prepare(options.seatId,options.workspaceId,parameters.command,'agent',`${options.sessionId}:${options.requestId}:${call.toolCallId}`,options.signal);
        preparedIds.add(action.id);
        const title = action.command.action === 'reroute' ? '确认改道' : action.command.action === 'cancel' ? '确认取消执行' : '下达指令';
        const description = [
          ...(action.command.targetCommandId ? [`原指令：${action.command.targetCommandId} · 执行修订 ${action.command.expectedExecutionRevision}`] : []),
          `车辆：${action.command.vehicles.map(ref => ref.objectId).join('、')}`,
          `目的地：${action.command.destination.objectId}`,
          `路线：${action.command.route.map(ref => ref.objectId).join(' → ') || '未指定'}`,
          ...(action.command.notes ? [`执行说明：${action.command.notes}`] : []),
          ...(action.attachment ? [`参考文件：${action.attachment.name}`] : []),
        ].join('\n');
        return {kind:'ask',policy:approvalPolicy('simulation_command_send','确认本次车辆、目的地和路线后发送。'),title,description,payload:{type:'command',commandReference:{id:action.id,contentHash:action.contentHash}},allowSessionApproval:false,
          onRejected:() => service.expire(options.seatId,action.id),onApproved:() => {approvals.set(call.toolCallId,{id:action.id,parameters});}};
      } catch (error) {if (error instanceof RequestError && ['INVALID_INPUT','FORBIDDEN','COMMAND_SCOPE_REQUIRED','WORK_NOT_FOUND','FILE_NOT_FOUND','COMMAND_NOT_FOUND','COMMAND_EXECUTION_CONFLICT','COMMAND_EXECUTION_UNAVAILABLE'].includes(error.code)) return {kind:'recoverable_error',reason:`${error.code}: ${error.message}`};throw error;}
    },
  }));
}
