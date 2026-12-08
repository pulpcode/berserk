import { MCP_ADMISSION, MCP_ADMISSION_V2, MCP_POLICY, MCP_REQUESTED, MCP_RESOLVED, readMcpAdmission, decodeMcpPolicy, decodeMcpInteraction, mcpArgumentsDigest, type McpAdmission } from './mcp-history.js';
import { isMcpCallEvidence } from '../contracts/mcp.js';
import { authoringConfirmationSchema, authoringConfirmationSchemaV2, authoringConfirmationSchemaV3, validAuthoringConfirmation } from './authoring-history.js';
import { isAuthoringReceipt } from '../contracts/authoring.js';
import { isDeepStrictEqual } from 'node:util';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import type { SessionEntry, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import type { CommandPolicyRecord, Interaction, InteractionAnswer, InteractionResponse, QuestionInteraction } from '../contracts/index.js';
import { handoffConfirmationSchema, historicalWorkActionToolSchema } from '../contracts/collaboration.js';
import { RequestError } from '../contracts/errors.js';
import { stateError } from '../resources/files.js';
import { RESOURCE_ENTRY, RESULT_ENTRY } from './resource-tools.js';

export const COMMAND_POLICY = 'berserk.command-policy.v1';
export const INTERACTION_REQUESTED = 'berserk.interaction.requested.v1';
export const INTERACTION_RESOLVED = 'berserk.interaction.resolved.v1';
export const AUTHORING_REQUESTED = 'berserk.interaction.requested.v3';
export const AUTHORING_RESOLVED = 'berserk.interaction.resolved.v3';
export const AUTHORING_REQUESTED_V4 = 'berserk.interaction.requested.v4';
export const AUTHORING_RESOLVED_V4 = 'berserk.interaction.resolved.v4';
export const interactionRecordType = (item:Interaction,resolved=false) => item.schemaVersion===4 ? (resolved ? AUTHORING_RESOLVED_V4 : AUTHORING_REQUESTED_V4) : item.schemaVersion===2 ? (resolved?MCP_RESOLVED:MCP_REQUESTED) : item.schemaVersion===3 ? (resolved?AUTHORING_RESOLVED:AUTHORING_REQUESTED) : (resolved?INTERACTION_RESOLVED:INTERACTION_REQUESTED);
const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 80 });
const uuid = Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });
const text = Type.String({ minLength: 1, maxLength: 16000 });
export const questionSchema = Type.Object({
  questions: Type.Array(Type.Object({ id, prompt: text,
    options: Type.Optional(Type.Array(Type.Object({ id, label: text, description: Type.Optional(text) }, strict), { minItems: 1, maxItems: 20 })),
    multiSelect: Type.Optional(Type.Boolean()),
  }, strict), { minItems: 1, maxItems: 4 }),
}, strict);
const answerSchema = Type.Union([
  Type.Object({ questionId: id, skipped: Type.Literal(true) }, strict),
  Type.Object({ questionId: id, optionIds: Type.Array(id, { minItems: 1, maxItems: 20, uniqueItems: true }) }, strict),
  Type.Object({ questionId: id, text }, strict),
]);
export const interactionResponseSchema = Type.Union([
  Type.Object({ requestId: uuid, kind: Type.Literal('question'), action: Type.Literal('answer'), answers: Type.Array(answerSchema, { minItems: 1, maxItems: 4 }) }, strict),
  Type.Object({ requestId: uuid, kind: Type.Literal('question'), action: Type.Literal('skip') }, strict),
  Type.Object({ requestId: uuid, kind: Type.Literal('confirmation'), decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]) }, strict),
]);
const base = { schemaVersion: Type.Literal(1), interactionId: uuid, workspaceId: uuid, sessionId: uuid, requestId: uuid,
  toolCallId: Type.String({ minLength: 1 }), toolName: id, createdAt: text, resolvedAt: Type.Optional(text), reason: Type.Optional(text) };
const policySchema = Type.Object({ requestId: uuid, workspaceId: uuid, sessionId: uuid, seatId: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' }),
  toolCallId: text, toolName: Type.Union([Type.Literal('bash'), Type.Literal('confirmation_demo'), Type.Literal('work_item_commit'), Type.Literal('work_item_action'), Type.Literal('simulation_command_send'), Type.Literal('capability_authoring_save')]), parameters: Type.Record(Type.String(), Type.Unknown()),
  policy: Type.Object({ decision: Type.Union([Type.Literal('allow'), Type.Literal('ask'), Type.Literal('deny')]), ruleId: text, reason: text, version: text }, strict),
}, strict);
const interactionSchema = Type.Union([
  Type.Object({ ...base, kind: Type.Literal('question'), questions: questionSchema.properties.questions,
    status: Type.Union(['pending', 'answered', 'skipped', 'cancelled', 'expired'].map(value => Type.Literal(value))), answers: Type.Optional(Type.Array(answerSchema)) }, strict),
  Type.Object({ ...base, kind: Type.Literal('confirmation'),
    status: Type.Union(['pending', 'approved', 'rejected', 'cancelled', 'expired'].map(value => Type.Literal(value))),
    action: Type.Object({ title: text, description: text, command: Type.Optional(Type.String({ minLength: 1 })), cwd: Type.Optional(text), parameters: Type.Record(Type.String(), Type.Unknown()), commandReference: Type.Optional(Type.Object({id:uuid,contentHash:Type.String({pattern:'^[0-9a-f]{64}$'})},strict)), handoff: Type.Optional(handoffConfirmationSchema), authoring: Type.Optional(authoringConfirmationSchema) }, strict),
    rule: Type.Object({ ruleId: text, reason: text, version: text }, strict),
  }, strict),
]);
const authoringInteractionSchema = Type.Object({...base,schemaVersion:Type.Literal(3),kind:Type.Literal('confirmation'),toolName:Type.Literal('capability_authoring_save'),
  status:Type.Union(['pending','approved','rejected','cancelled','expired'].map(value=>Type.Literal(value))),
  action:Type.Object({title:text,description:text,parameters:Type.Record(Type.String(),Type.Unknown()),authoring:authoringConfirmationSchemaV2},strict),
  rule:Type.Object({ruleId:text,reason:text,version:text},strict)},strict);
const authoringInteractionSchemaV4 = Type.Object({...authoringInteractionSchema.properties, schemaVersion:Type.Literal(4),
  action:Type.Object({...authoringInteractionSchema.properties.action.properties, authoring:authoringConfirmationSchemaV3}, strict),
},strict);
function invalid(): never { throw new RequestError('INVALID_INPUT', '交互回答格式不正确，请检查问题和选项。', 400); }
export function validateQuestions(value: unknown): asserts value is { questions: QuestionInteraction['questions'] } {
  if (!Check(questionSchema, value)) invalid();
  const questions = value.questions;
  if (new Set(questions.map(item => item.id)).size !== questions.length || questions.some(item => !item.prompt.trim() || new Set(item.options?.map(option => option.id)).size !== (item.options?.length ?? 0))) invalid();
}
function answersFor(item: QuestionInteraction, answers: InteractionAnswer[]): InteractionAnswer[] {
  if (answers.length !== item.questions.length || new Set(answers.map(answer => answer.questionId)).size !== answers.length) invalid();
  return item.questions.map(question => {
    const answer = answers.find(answer => answer.questionId === question.id);
    if (!answer) invalid();
    if ('skipped' in answer) return { questionId: question.id, skipped: true };
    if ('text' in answer) { if (!answer.text.trim()) invalid(); return { questionId: question.id, text: answer.text }; }
    if (!question.options || (!question.multiSelect && answer.optionIds.length !== 1) || answer.optionIds.some(id => !question.options!.some(option => option.id === id))) invalid();
    return { questionId: question.id, optionIds: question.options.filter(option => answer.optionIds.includes(option.id)).map(option => option.id) };
  });
}
export function decodeResponse(value: unknown, item: Interaction): InteractionResponse {
  if (!Check(interactionResponseSchema, value) || value.kind !== item.kind) invalid();
  if (value.kind === 'question' && value.action === 'answer' && item.kind === 'question') return { ...value, answers: answersFor(item, value.answers) };
  return value;
}
export function resolveInteraction(item: Interaction, response: InteractionResponse, resolvedAt = new Date().toISOString()): Interaction {
  if (item.kind === 'question' && response.kind === 'question') return { ...item, resolvedAt,
    status: response.action === 'answer' ? 'answered' : 'skipped', ...(response.action === 'answer' ? { answers: response.answers } : {}) };
  if (item.kind === 'confirmation' && response.kind === 'confirmation') return { ...item, resolvedAt, status: response.decision === 'approve' ? 'approved' : 'rejected' };
  return invalid();
}
export function sameResponse(item: Interaction, response: InteractionResponse): boolean {
  const expected = resolveInteraction(item, response, item.resolvedAt);
  return expected.status === item.status && (item.kind !== 'question' || isDeepStrictEqual(item.answers, (expected as QuestionInteraction).answers));
}
export function questionResult(item: QuestionInteraction) {
  return { status: item.status, ...(item.status === 'answered' ? { answers: item.answers } : {}) };
}
/** Trusted fixed factory; no TUI and no independently implemented agent loop. */
export function interactionExtension(ask: (toolCallId: string, questions: QuestionInteraction['questions'], signal?: AbortSignal) => Promise<QuestionInteraction>, demo: boolean): ExtensionFactory {
  return pi => {
    pi.registerTool({ name: 'ask_user', label: '询问用户', description: '在当前任务中等待用户补充信息。通常优先一题，可提1至4题，选项外始终允许自定义文字。用户可以跳过，不得将跳过视为默认答案或操作批准。不要用它申请操作授权。',
      parameters: questionSchema, executionMode: 'sequential',
      async execute(toolCallId, params, signal) {
        validateQuestions(params);
        const interaction = await ask(toolCallId, params.questions, signal);
        const result = questionResult(interaction);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: { interactionId: interaction.interactionId, ...result } };
      },
    });
    if (demo) pi.registerTool({ name: 'confirmation_demo', label: '确认演示', description: '仅用于验证操作确认。批准后生成本地回执，不发送消息或改动用户文件。fail=true用于验证批准后执行失败。',
      parameters: Type.Object({ content: text, fail: Type.Optional(Type.Boolean()) }, strict), executionMode: 'sequential',
      async execute(_id, params, signal) {
        signal?.throwIfAborted();
        if (params.fail) throw new Error('演示操作执行失败。');
        return { content: [{ type: 'text', text: `演示回执：${params.content}` }], details: { receipt: params.content } };
      },
    });
  };
}
function decodeInteraction(value: unknown, version=1): Interaction {
  const schema = version === 4 ? authoringInteractionSchemaV4 : version === 3 ? authoringInteractionSchema : interactionSchema;
  if (!Check(schema,value)) throw stateError();
  const item = structuredClone(value) as Interaction;
  if (!Number.isFinite(Date.parse(item.createdAt)) || (item.status === 'pending' ? item.resolvedAt !== undefined || item.reason !== undefined : !item.resolvedAt || !Number.isFinite(Date.parse(item.resolvedAt)))) throw stateError();
  if (item.kind === 'question') {
    try { validateQuestions({ questions: item.questions }); } catch { throw stateError(); }
    if (item.toolName !== 'ask_user' || (item.status === 'answered') !== (item.answers !== undefined)) throw stateError();
    if (item.answers) { try { decodeResponse({ requestId: item.requestId, kind: 'question', action: 'answer', answers: item.answers }, item); } catch { throw stateError(); } }
  } else {
    if (!['bash', 'confirmation_demo', 'work_item_commit', 'work_item_action', 'simulation_command_send', 'capability_authoring_save'].includes(item.toolName)) throw stateError();
    if (item.toolName === 'work_item_commit' || item.toolName === 'work_item_action') {
      const validParameters = item.toolName === 'work_item_commit'
        ? isDeepStrictEqual(item.action.parameters, { operationId: item.action.handoff?.operationId })
        : Check(historicalWorkActionToolSchema, item.action.parameters) && item.action.parameters.action.kind === item.action.handoff?.kind;
      if (!item.action.handoff || !validParameters
        || item.action.command !== undefined || item.action.cwd !== undefined || item.action.title !== item.action.handoff.title
        || item.action.description !== item.action.handoff.description) throw stateError();
    } else if (item.action.handoff !== undefined) throw stateError();
    if (item.toolName === 'capability_authoring_save') {
      if (!validAuthoringConfirmation(item.action.authoring, item.sessionId, item.requestId,version===4?3:version===3?2:1) || !isDeepStrictEqual(item.action.parameters, {proposalId:item.action.authoring.proposal.proposalId}) || item.action.title !== (item.action.authoring.proposal.candidate.kind === 'expert' ? '保存专家草稿' : '保存技能草稿') || item.action.description !== item.action.authoring.proposal.summary || item.action.command !== undefined || item.action.cwd !== undefined) throw stateError();
    } else if (item.action.authoring !== undefined) throw stateError();
    if ((item.toolName === 'simulation_command_send') !== (item.action.commandReference !== undefined)) throw stateError();
  }
  return item;
}
/** One strict replay owner for live snapshots and restart history. Never inject custom entries into context. */
export function interactionHistory(entries: SessionEntry[], workspaceId: string, sessionId?: string, activeRequestId?: string, seatId?: string): Interaction[] {
  return interactionEvidence(entries, workspaceId, sessionId, activeRequestId, seatId).interactions;
}
export function interactionEvidence(entries: SessionEntry[], workspaceId: string, sessionId?: string, activeRequestId?: string, seatId?: string): { interactions: Interaction[]; commandPolicies: CommandPolicyRecord[] } {
  const items = new Map<string, Interaction>();
  const calls = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const returned = new Set<string>();
  const mcpParameters = new Map<string,Record<string,unknown>>();
  const mcpAdmissions = new Map<string, McpAdmission>();
  const policies = new Map<string, { decision: string; ruleId: string; reason: string; version: string }>();
  const commandPolicies = new Map<string, CommandPolicyRecord>();
  let requestId: string | undefined;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === RESOURCE_ENTRY) requestId = (entry.data as { requestId: string }).requestId;
    if (entry.type === 'message' && entry.message.role === 'assistant') for (const call of entry.message.content) {
      if (call.type === 'toolCall') calls.set(`${requestId}:${call.id}`, call);
    }
    if (entry.type === 'message' && entry.message.role === 'toolResult') {
      const result = entry.message;
      const item = [...items.values()].find(item => item.requestId === requestId && item.toolCallId === result.toolCallId);
      const key = `${requestId}:${result.toolCallId}`;
      const policy = policies.get(key);
      if (result.toolName.startsWith('mcp_')) {
        const source = item?.kind === 'confirmation' ? item.action.mcp : undefined;
        const evidence = (result.details as {mcp?:unknown} | undefined)?.mcp;
        const executionStarted=(result.details as {executionStarted?:unknown} | undefined)?.executionStarted;
        if (evidence !== undefined && (!isMcpCallEvidence(evidence) || !source || !isDeepStrictEqual(source, (({schemaVersion:_v,intentId:_i,status:_s,sent:_d,protocolVersion:_p,protocolEra:_e,...rest}) => { void _v;void _i;void _s;void _d;void _p;void _e;return rest; })(evidence)))) throw stateError();
        if (isMcpCallEvidence(evidence) ? result.isError !== (evidence.status !== 'success') || executionStarted !== evidence.sent : executionStarted === true) throw stateError();
        if (!result.isError && (!source || !policy || item?.status !== 'approved' || !isMcpCallEvidence(evidence))) throw stateError();
        if (isMcpCallEvidence(evidence) && evidence.sent && item?.status !== 'approved') throw stateError();
      }
      if (!result.isError && ((result.toolName === 'ask_user' && !item) || (['work_item_commit', 'work_item_action', 'simulation_command_send', 'capability_authoring_save'].includes(result.toolName) && (!item || !policy)) || (policy?.decision === 'ask' && (!item || item.status !== 'approved')))) throw stateError();
      const details = result.details as { commandPolicy?: unknown; executionStarted?: unknown; operationId?: unknown; id?: unknown; contentHash?: unknown; status?: unknown; authoringReceipt?: unknown } | undefined;
      if (!result.isError && result.toolName === 'work_item_action' && (item?.kind !== 'confirmation' || details?.operationId !== item.action.handoff?.operationId)) throw stateError();
      if (policy && ((!result.isError && (details?.executionStarted !== true || !isDeepStrictEqual(details.commandPolicy, policy)))
        || (policy.decision === 'deny' && (!result.isError || details?.executionStarted === true))
        || (policy.decision === 'ask' && details?.executionStarted === true && (item?.kind !== 'confirmation' || item.status !== 'approved'))
        || (details?.commandPolicy !== undefined && !isDeepStrictEqual(details.commandPolicy, policy)))) throw stateError();
      if (!result.isError && result.toolName === 'simulation_command_send' && (item?.kind !== 'confirmation'
        || details?.id !== item.action.commandReference?.id || details?.contentHash !== item.action.commandReference?.contentHash
        || !['received', 'unknown', 'rejected'].includes(String(details?.status)))) throw stateError();
      if (!result.isError && result.toolName === 'capability_authoring_save') {
        const receipt = details?.authoringReceipt;
        const proposal = item?.kind === 'confirmation' ? item.action.authoring?.proposal : undefined;
        if (!isAuthoringReceipt(receipt) || !proposal || receipt.proposalId !== proposal.proposalId || receipt.proposalDigest !== proposal.proposalDigest || receipt.ownerUserId !== proposal.ownerUserId || receipt.sessionId !== proposal.sessionId || receipt.requestId !== proposal.requestId || receipt.kind !== proposal.candidate.kind || proposal.targetId !== undefined && receipt.targetId !== proposal.targetId || !isDeepStrictEqual(receipt.baseline, proposal.baseline) || !([...items.values()].some(previous => previous.kind === 'confirmation' && previous.status === 'approved' && previous.interactionId === receipt.confirmation.interactionId && previous.toolCallId === receipt.confirmation.toolCallId && previous.action.authoring?.proposal.proposalId === receipt.proposalId && previous.action.authoring.proposal.proposalDigest === receipt.proposalDigest))) throw stateError();
      }
      const commandPolicy = commandPolicies.get(key);
      if (commandPolicy) {
        if (returned.has(key) || result.toolName !== 'bash') throw stateError();
        commandPolicy.execution = details?.executionStarted === true ? (result.isError ? 'failed' : 'succeeded') : 'not_started';
      }
      if (item) {
        if (returned.has(key) || result.toolName !== item.toolName || item.status === 'pending') throw stateError();
        returned.add(key);
        if (item.kind === 'confirmation') {
          if (item.status !== 'approved' && (!result.isError || details?.executionStarted === true)) throw stateError();
          if (item.status === 'approved') {
            item.execution = details?.executionStarted === true ? (result.isError ? 'failed' : 'succeeded') : 'not_started';
            const mcp = (result.details as {mcp?:unknown} | undefined)?.mcp;
            if (item.action.mcp && isMcpCallEvidence(mcp)) item.execution = mcp.status === 'unknown' ? 'unknown' : mcp.status === 'success' ? 'succeeded' : mcp.status === 'not_sent' ? 'not_started' : 'failed';
            if (!result.isError && item.toolName === 'simulation_command_send') {
              if (details?.status === 'unknown') item.execution = 'unknown';
              if (details?.status === 'rejected') item.execution = 'failed';
            }
          }
        } else if (!result.isError && (!['answered', 'skipped'].includes(item.status)
          || !isDeepStrictEqual(result.details, { interactionId: item.interactionId, ...questionResult(item) })
          || !isDeepStrictEqual(result.content, [{ type: 'text', text: JSON.stringify(questionResult(item)) }]))) throw stateError();
      }
      if (commandPolicy) returned.add(key);
    }
    if (entry.type !== 'custom') continue;
    if (entry.customType === RESULT_ENTRY) {
      const terminal = entry.data as { requestId?: string; status?: string };
      if ([...items.values()].some(item => item.requestId === terminal.requestId && (item.status === 'pending'
        || (terminal.status === 'succeeded' && !returned.has(`${terminal.requestId}:${item.toolCallId}`))))) throw stateError();
      requestId = undefined; continue;
    }
    if (entry.customType === MCP_ADMISSION || entry.customType === MCP_ADMISSION_V2) {
      const admission = readMcpAdmission(entry.customType,entry.data,workspaceId,sessionId);
      if (admission.requestId !== requestId || mcpAdmissions.has(requestId)) throw stateError();
      mcpAdmissions.set(requestId,admission);continue;
    }
    if (entry.customType === COMMAND_POLICY || entry.customType === MCP_POLICY) {
      if (entry.customType === COMMAND_POLICY && !Check(policySchema, entry.data)) throw stateError();
      const data = entry.customType === MCP_POLICY ? decodeMcpPolicy(entry.data) : entry.data as import('typebox').Static<typeof policySchema>; const key = `${requestId}:${data.toolCallId}`; const call = calls.get(key);
      if (!sessionId || data.sessionId !== sessionId || data.workspaceId !== workspaceId || data.requestId !== requestId || (seatId && data.seatId !== seatId)
        || !call || call.name !== data.toolName || (entry.customType===MCP_POLICY ? mcpArgumentsDigest(call.arguments)!==decodeMcpPolicy(entry.data).originalArgumentsDigest : !isDeepStrictEqual(call.arguments,data.parameters)) || policies.has(key)) throw stateError();
      if (entry.customType === MCP_POLICY) {
        const mcp = decodeMcpPolicy(entry.data);
        if (!mcpAdmissions.get(String(requestId))?.tools.some(tool => tool.name === mcp.toolName && isDeepStrictEqual(tool.source,mcp.source))) throw stateError();
        const admission=mcpAdmissions.get(String(requestId))!;
        const targetQuestion=admission.targetQuestion;
        if(targetQuestion && ![...items.values()].some(item=>item.kind==='question' && item.requestId===requestId && item.status==='answered' && returned.has(`${requestId}:${item.toolCallId}`) && isDeepStrictEqual(item.questions,[targetQuestion]) && item.answers?.length===1 && item.answers[0].questionId===targetQuestion.id && 'optionIds' in item.answers[0] && isDeepStrictEqual(item.answers[0].optionIds,[mcp.source.connectorId]))) throw stateError();
        mcpParameters.set(key,mcp.parameters);
      }
      policies.set(key, data.policy);
      if (data.toolName === 'bash') {
        if (typeof data.parameters.command !== 'string') throw stateError();
        commandPolicies.set(key, { requestId: data.requestId, toolCallId: data.toolCallId, command: data.parameters.command,
          cwd: '/workspace', policy: structuredClone(data.policy), execution: 'unknown' });
      }
      continue;
    }
    if (![INTERACTION_REQUESTED,INTERACTION_RESOLVED,MCP_REQUESTED,MCP_RESOLVED,AUTHORING_REQUESTED,AUTHORING_RESOLVED,AUTHORING_REQUESTED_V4,AUTHORING_RESOLVED_V4].includes(entry.customType)) continue;
    const data = entry.data as { requestId?: string; seatId?: string; interaction?: unknown };
    if (!data || typeof data !== 'object' || Object.keys(data).some(key => !['requestId', 'seatId', 'interaction'].includes(key)) || typeof data.seatId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(data.seatId) || (seatId && data.seatId !== seatId)) throw stateError();
    const authoringVersion = entry.customType === AUTHORING_REQUESTED_V4 || entry.customType === AUTHORING_RESOLVED_V4 ? 4
      : entry.customType === AUTHORING_REQUESTED || entry.customType === AUTHORING_RESOLVED ? 3 : 1;
    const item = entry.customType === MCP_REQUESTED || entry.customType === MCP_RESOLVED ? decodeMcpInteraction(data.interaction) : decodeInteraction(data.interaction,authoringVersion);
    if (item.kind === 'confirmation' && item.action.mcp) {
      const {argumentsDigest,...source} = item.action.mcp;
      if (argumentsDigest !== mcpArgumentsDigest(item.action.parameters) || !mcpAdmissions.get(String(requestId))?.tools.some(tool => tool.name === item.toolName && isDeepStrictEqual(tool.source,source))) throw stateError();
    }
    if (!sessionId || item.sessionId !== sessionId || item.workspaceId !== workspaceId || data.requestId !== requestId || item.requestId !== requestId) throw stateError();
    const call = calls.get(`${requestId}:${item.toolCallId}`);
    if (!call || call.name !== item.toolName) throw stateError();
    const previous = items.get(item.interactionId);
    if (entry.customType === INTERACTION_REQUESTED || entry.customType === MCP_REQUESTED || entry.customType === AUTHORING_REQUESTED || entry.customType === AUTHORING_REQUESTED_V4) {
      // An unresolved interaction from an earlier request is expired, not a live wait.
      if (previous || item.status !== 'pending' || [...items.values()].some(old => old.requestId === requestId && (old.status === 'pending' || old.toolCallId === item.toolCallId))) throw stateError();
      if (item.kind === 'question' ? !isDeepStrictEqual(call.arguments, { questions: item.questions }) : !isDeepStrictEqual(item.action.mcp ? mcpParameters.get(`${requestId}:${item.toolCallId}`) : call.arguments, item.action.parameters)) throw stateError();
      if (item.kind === 'confirmation') {
        const policy = policies.get(`${requestId}:${item.toolCallId}`);
        if (!policy || policy.decision !== 'ask' || !isDeepStrictEqual(item.rule, { ruleId: policy.ruleId, reason: policy.reason, version: policy.version })) throw stateError();
      }
      if (item.kind === 'confirmation' && item.toolName === 'bash' && (item.action.cwd !== '/workspace' || item.action.command !== call.arguments.command)) throw stateError();
    } else {
      if (!previous || previous.status !== 'pending' || item.status === 'pending') throw stateError();
      const immutable = (value: Interaction) => { const copy = { ...value }; delete copy.resolvedAt; delete copy.reason; if (copy.kind === 'question') delete copy.answers; return { ...copy, status: 'pending' }; };
      if (!isDeepStrictEqual(immutable(previous), immutable(item))) throw stateError();
    }
    items.set(item.interactionId, item);
  }
  const interactions: Interaction[] = [...items.values()].map(item => {
    if (item.status === 'pending' && item.requestId !== activeRequestId) return { ...item, status: 'expired', reason: '服务重启，原交互已失效。' };
    if (item.kind === 'confirmation' && item.status === 'approved' && !item.execution && item.requestId !== activeRequestId) return { ...item, execution: 'unknown' };
    return item;
  });
  return { interactions, commandPolicies: [...commandPolicies.values()] };
}
