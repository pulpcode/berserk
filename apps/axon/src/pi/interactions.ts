import { CHILD_ORIGIN, SUBAGENT_START_V2, SUBAGENT_START, decodeSubagentStart, type SubagentStart } from './subagent-history.js';
import { MCP_ADMISSION, MCP_ADMISSION_V2, readMcpAdmission, decodeMcpPolicy, mcpArgumentsDigest, type McpAdmission } from './mcp-history.js';
import { isMcpCallEvidence, isMcpConfirmation } from '../contracts/mcp.js';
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

export const APPROVAL_MODE = 'axon.approval-mode.v1';
export const COMMAND_POLICY = 'axon.policy.v1';
export const INTERACTION_REQUESTED = 'axon.interaction.requested.v1';
export const INTERACTION_RESOLVED = 'axon.interaction.resolved.v1';
export const interactionRecordType = (_item: Interaction, resolved=false) => resolved ? INTERACTION_RESOLVED : INTERACTION_REQUESTED;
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
  Type.Object({ requestId: uuid, kind: Type.Literal('confirmation'), decision: Type.Union([Type.Literal('approve'), Type.Literal('approve_session')]) }, strict),
  Type.Object({ requestId: uuid, kind: Type.Literal('confirmation'), decision: Type.Literal('reject'), feedback: Type.Optional(text) }, strict),
]);
const base = { schemaVersion: Type.Literal(1), interactionId: uuid, workspaceId: uuid, sessionId: uuid, requestId: uuid,
  toolCallId: Type.String({ minLength: 1 }), toolName: id, createdAt: text, resolvedAt: Type.Optional(text), reason: Type.Optional(text) };
const originSchema = Type.Object({kind: Type.Union([Type.Literal('main'), Type.Literal('subagent')]), subagentId: Type.Optional(text), roleName: Type.Optional(text), displayName: Type.Optional(text), taskSummary: Type.Optional(text)}, strict);
export function browserAudit(args:Record<string,unknown>) {
  return typeof args.value === 'string' ? {...args,value:'[文本已隐藏]'} : args;
}
const NETWORK_ELIGIBLE_TOOLS = new Set([
  'bash',
  'browser_open',
  'browser_click',
  'browser_press',
  'browser_set',
  'browser_hover',
  'browser_select',
  'browser_scroll',
  'browser_wait',
  'browser_upload',
  'browser_download',
]);
const policySchema = Type.Object({ schemaVersion:Type.Literal(1), origin:originSchema, mode:Type.Union(['plan','auto','manual','non_interactive'].map(value => Type.Literal(value))), subjectKind:Type.Union(['bash','file','network','handoff','command','authoring','mcp','demo','browser'].map(value => Type.Literal(value))), originalArgumentsDigest:Type.Optional(text), source:Type.Optional(Type.Unknown()), requestId: uuid, workspaceId: uuid, sessionId: uuid, seatId: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' }),
  toolCallId: text, toolName: text, parameters: Type.Record(Type.String(), Type.Unknown()),
  policy: Type.Object({ decision: Type.Union([Type.Literal('allow'), Type.Literal('ask'), Type.Literal('deny')]), ruleId: text, reason: text, version: text, sessionMatched:Type.Optional(Type.Boolean()) }, strict),
}, strict);

const payloadSchema = Type.Union([
 Type.Object({type:Type.Literal('browser')},strict),
 Type.Object({type:Type.Literal('bash'), command:Type.String({minLength:1}), cwd:text, destructive:Type.Boolean(), writeTargets:Type.Optional(Type.Array(text)), sessionKey:Type.Optional(text)},strict),
 Type.Object({type:Type.Literal('file'), operation:Type.Union(['write','edit','annotation'].map(value => Type.Literal(value))), path:Type.Optional(text), sensitiveReason:Type.Optional(text)},strict),
 Type.Object({type:Type.Literal('network'), host:text, port:Type.Integer({minimum:1,maximum:65535}), protocol:Type.Union([Type.Literal('http'),Type.Literal('https')]),
   targetKind:Type.Optional(Type.Union([Type.Literal('public'), Type.Literal('private'), Type.Literal('loopback')])),
   resolvedAddresses:Type.Optional(Type.Array(text,{minItems:1})), skillId:Type.Optional(text), sessionKey:text},strict),
 Type.Object({type:Type.Literal('handoff'),handoff:handoffConfirmationSchema},strict),
 Type.Object({type:Type.Literal('command'),commandReference:Type.Object({id:uuid,contentHash:Type.String({pattern:'^[0-9a-f]{64}$'})},strict)},strict),
 Type.Object({type:Type.Literal('authoring'),authoring:Type.Union([authoringConfirmationSchema,authoringConfirmationSchemaV2,authoringConfirmationSchemaV3])},strict),
 Type.Object({type:Type.Literal('mcp'),mcp:Type.Unknown()},strict),
 Type.Object({type:Type.Literal('demo'),content:text},strict),
]);
const interactionSchema = Type.Union([
 Type.Object({...base,kind:Type.Literal('question'),questions:questionSchema.properties.questions,status:Type.Union(['pending','answered','skipped','cancelled','expired'].map(value => Type.Literal(value))),answers:Type.Optional(Type.Array(answerSchema))},strict),
 Type.Object({...base,kind:Type.Literal('confirmation'),origin:originSchema,allowSessionApproval:Type.Boolean(),approvedScope:Type.Optional(Type.Union([Type.Literal('once'),Type.Literal('session')])),feedback:Type.Optional(text),status:Type.Union(['pending','approved','rejected','cancelled','expired'].map(value => Type.Literal(value))),action:Type.Object({title:text,description:text,parameters:Type.Record(Type.String(),Type.Unknown()),payload:payloadSchema},strict),rule:Type.Object({ruleId:text,reason:text,version:text},strict)},strict),
]);
function payloadField<K extends 'mcp'|'handoff'|'authoring'|'commandReference'|'command'|'cwd'>(item: import('../contracts/index.js').ConfirmationInteraction, key: K) {
 const p = item.action.payload;
 const fields = {...(p.type==='mcp'?{mcp:p.mcp}:{}),...(p.type==='handoff'?{handoff:p.handoff}:{}),...(p.type==='authoring'?{authoring:p.authoring}:{}),...(p.type==='command'?{commandReference:p.commandReference}:{}),...(p.type==='bash'?{command:p.command,cwd:p.cwd}:{})};
 return fields[key];
}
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
  if (value.kind === 'confirmation' && value.decision === 'approve_session' && item.kind === 'confirmation' && !item.allowSessionApproval) invalid();
  if (value.kind === 'question' && value.action === 'answer' && item.kind === 'question') return { ...value, answers: answersFor(item, value.answers) };
  return value;
}
export function resolveInteraction(item: Interaction, response: InteractionResponse, resolvedAt = new Date().toISOString()): Interaction {
  if (item.kind === 'question' && response.kind === 'question') return { ...item, resolvedAt,
    status: response.action === 'answer' ? 'answered' : 'skipped', ...(response.action === 'answer' ? { answers: response.answers } : {}) };
  if (item.kind === 'confirmation' && response.kind === 'confirmation') return { ...item, resolvedAt, status: response.decision === 'reject' ? 'rejected' : 'approved', ...(response.decision === 'reject' ? { feedback: response.feedback } : { approvedScope: response.decision === 'approve_session' ? 'session' : 'once' }) };
  return invalid();
}
export function sameResponse(item: Interaction, response: InteractionResponse): boolean {
  const expected = resolveInteraction(item, response, item.resolvedAt);
  return isDeepStrictEqual(expected, item);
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
function decodeInteraction(value: unknown): Interaction {
  if (!Check(interactionSchema,value)) throw stateError();
  const item = structuredClone(value) as Interaction;
  if (!Number.isFinite(Date.parse(item.createdAt)) || (item.status === 'pending' ? item.resolvedAt !== undefined || item.reason !== undefined : !item.resolvedAt || !Number.isFinite(Date.parse(item.resolvedAt)))) throw stateError();
  if (item.kind === 'question') {
    try { validateQuestions({ questions: item.questions }); } catch { throw stateError(); }
    if (item.toolName !== 'ask_user' || (item.status === 'answered') !== (item.answers !== undefined)) throw stateError();
    if (item.answers) { try { decodeResponse({ requestId: item.requestId, kind: 'question', action: 'answer', answers: item.answers }, item); } catch { throw stateError(); } }
  } else {
    if (item.toolName === 'ask_user') throw stateError();
    const payload = item.action.payload;
    if (payload.type === 'bash' && item.toolName !== 'bash' || payload.type === 'network' && !NETWORK_ELIGIBLE_TOOLS.has(item.toolName) || payload.type === 'demo' && item.toolName !== 'confirmation_demo' || payload.type === 'mcp' && !item.toolName.startsWith('mcp_')) throw stateError();
    if (payload.type === 'browser' && !/^browser_(open|click|press|set|hover|scroll|upload|download)$/.test(item.toolName)) throw stateError();
    if (item.allowSessionApproval && !(payload.type === 'network' || payload.type === 'bash' && !payload.destructive)) throw stateError();
    if (item.approvedScope !== undefined && (item.status !== 'approved' || item.approvedScope === 'session' && !item.allowSessionApproval) || item.feedback !== undefined && item.status !== 'rejected') throw stateError();
    if (item.action.payload.type === 'mcp' && !isMcpConfirmation(item.action.payload.mcp)) throw stateError();
    if (item.toolName === 'work_item_commit' || item.toolName === 'work_item_action') {
      const validParameters = item.toolName === 'work_item_commit'
        ? isDeepStrictEqual(item.action.parameters, { operationId: payloadField(item, 'handoff')?.operationId })
        : Check(historicalWorkActionToolSchema, item.action.parameters) && item.action.parameters.action.kind === payloadField(item, 'handoff')?.kind;
      if (!payloadField(item, 'handoff') || !validParameters
        || payloadField(item, 'command') !== undefined || payloadField(item, 'cwd') !== undefined || item.action.title !== payloadField(item, 'handoff')!.title
        || item.action.description !== payloadField(item, 'handoff')!.description) throw stateError();
    } else if (payloadField(item, 'handoff') !== undefined) throw stateError();
    if (item.toolName === 'capability_authoring_save') {
      if (!validAuthoringConfirmation(payloadField(item, 'authoring'), item.sessionId, item.requestId,payloadField(item, 'authoring')?.proposal.schemaVersion) || !isDeepStrictEqual(item.action.parameters, {proposalId:payloadField(item, 'authoring')!.proposal.proposalId}) || item.action.title !== (payloadField(item, 'authoring')!.proposal.candidate.kind === 'expert' ? '保存专家草稿' : '保存技能草稿') || item.action.description !== payloadField(item, 'authoring')!.proposal.summary || payloadField(item, 'command') !== undefined || payloadField(item, 'cwd') !== undefined) throw stateError();
    } else if (payloadField(item, 'authoring') !== undefined) throw stateError();
    if ((item.toolName === 'simulation_command_send') !== (payloadField(item, 'commandReference') !== undefined)) throw stateError();
  }
  return item;
}
/** One strict replay owner for live snapshots and restart history. Never inject custom entries into context. */
export function interactionHistory(entries: SessionEntry[], workspaceId: string, sessionId?: string, activeRequestId?: string, seatId?: string, verifiedChildOrigin?: SubagentStart): Interaction[] {
  return interactionEvidence(entries, workspaceId, sessionId, activeRequestId, seatId, verifiedChildOrigin).interactions;
}
export function interactionEvidence(entries: SessionEntry[], workspaceId: string, sessionId?: string, activeRequestId?: string, seatId?: string, verifiedChildOrigin?: SubagentStart): { interactions: Interaction[]; commandPolicies: CommandPolicyRecord[] } {
  const items = new Map<string, Interaction>();
  const calls = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const returned = new Set<string>();
  const mcpParameters = new Map<string,Record<string,unknown>>();
  const mcpAdmissions = new Map<string, McpAdmission>();
  const policies = new Map<string, { decision: string; ruleId: string; reason: string; version: string }>();
  const networkAskPolicies = new Map<string, Array<{ mode: string; policy: { decision: string; ruleId: string; reason: string; version: string } }>>();
  const commandPolicies = new Map<string, CommandPolicyRecord>();
  let requestId: string | undefined;
  let childOrigin: SubagentStart | undefined = verifiedChildOrigin;
  if (childOrigin && (childOrigin.workspaceId !== workspaceId || childOrigin.childSessionId !== sessionId)) throw stateError();
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === CHILD_ORIGIN) {
      if (childOrigin) throw stateError();
      childOrigin = decodeSubagentStart(entry.data,workspaceId,undefined,(entry.data as {expertRef?:unknown}).expertRef !== undefined ? SUBAGENT_START_V2 : SUBAGENT_START);
      if (childOrigin.childSessionId !== sessionId) throw stateError();
    }
    if (entry.type === 'custom' && entry.customType === RESOURCE_ENTRY) requestId = (entry.data as { requestId: string }).requestId;
    if (entry.type === 'message' && entry.message.role === 'assistant') for (const call of entry.message.content) {
      if (call.type === 'toolCall') calls.set(`${requestId}:${call.id}`, call);
    }
    if (entry.type === 'message' && entry.message.role === 'toolResult') {
      const result = entry.message;
      const item = [...items.values()].find(item => item.requestId === requestId && item.toolCallId === result.toolCallId && !(item.kind === 'confirmation' && item.action.payload.type === 'network'));
      for (const network of items.values()) if (network.requestId === requestId && network.toolCallId === result.toolCallId && network.kind === 'confirmation' && network.action.payload.type === 'network') {
        if (network.status === 'pending') throw stateError();
        network.execution = network.status === 'approved' ? ((result.details as {executionStarted?:boolean})?.executionStarted ? (result.isError ? 'failed' : 'succeeded') : 'not_started') : 'not_started';
      }
      const key = `${requestId}:${result.toolCallId}`;
      if ((networkAskPolicies.get(key) ?? []).some(entry => entry.mode !== 'non_interactive')) throw stateError();
      networkAskPolicies.delete(key);
      const policy = policies.get(key);
      if (result.toolName.startsWith('mcp_')) {
        const source = item?.kind === 'confirmation' ? payloadField(item, 'mcp') : undefined;
        const evidence = (result.details as {mcp?:unknown} | undefined)?.mcp;
        const executionStarted=(result.details as {executionStarted?:unknown} | undefined)?.executionStarted;
        if (evidence !== undefined && (!isMcpCallEvidence(evidence) || !source || !isDeepStrictEqual(source, (({schemaVersion:_v,intentId:_i,status:_s,sent:_d,protocolVersion:_p,protocolEra:_e,...rest}) => { void _v;void _i;void _s;void _d;void _p;void _e;return rest; })(evidence)))) throw stateError();
        if (isMcpCallEvidence(evidence) ? result.isError !== (evidence.status !== 'success') || executionStarted !== evidence.sent : executionStarted === true) throw stateError();
        if (!result.isError && (!source || !policy || item?.status !== 'approved' || !isMcpCallEvidence(evidence))) throw stateError();
        if (isMcpCallEvidence(evidence) && evidence.sent && item?.status !== 'approved') throw stateError();
      }
      if (!result.isError && ((result.toolName === 'ask_user' && !item) || (['work_item_commit', 'work_item_action', 'simulation_command_send', 'capability_authoring_save'].includes(result.toolName) && (!item || !policy)) || (policy?.decision === 'ask' && (!item || item.status !== 'approved')))) throw stateError();
      const details = result.details as { commandPolicy?: unknown; executionStarted?: unknown; operationId?: unknown; id?: unknown; contentHash?: unknown; status?: unknown; authoringReceipt?: unknown } | undefined;
      if (!result.isError && result.toolName === 'work_item_action' && (item?.kind !== 'confirmation' || details?.operationId !== payloadField(item, 'handoff')?.operationId)) throw stateError();
      if (policy && ((!result.isError && (details?.executionStarted !== true || !isDeepStrictEqual(details.commandPolicy, policy)))
        || (policy.decision === 'deny' && (!result.isError || details?.executionStarted === true))
        || (policy.decision === 'ask' && details?.executionStarted === true && (item?.kind !== 'confirmation' || item.status !== 'approved'))
        || (details?.commandPolicy !== undefined && !isDeepStrictEqual(details.commandPolicy, policy)))) throw stateError();
      if (!result.isError && result.toolName === 'simulation_command_send' && (item?.kind !== 'confirmation'
        || details?.id !== payloadField(item, 'commandReference')?.id || details?.contentHash !== payloadField(item, 'commandReference')?.contentHash
        || !['received', 'unknown', 'rejected'].includes(String(details?.status)))) throw stateError();
      if (!result.isError && result.toolName === 'capability_authoring_save') {
        const receipt = details?.authoringReceipt;
        const proposal = item?.kind === 'confirmation' ? payloadField(item, 'authoring')?.proposal : undefined;
        if (!isAuthoringReceipt(receipt) || !proposal || receipt.proposalId !== proposal.proposalId || receipt.proposalDigest !== proposal.proposalDigest || receipt.ownerUserId !== proposal.ownerUserId || receipt.sessionId !== proposal.sessionId || receipt.requestId !== proposal.requestId || receipt.kind !== proposal.candidate.kind || proposal.targetId !== undefined && receipt.targetId !== proposal.targetId || !isDeepStrictEqual(receipt.baseline, proposal.baseline) || !([...items.values()].some(previous => previous.kind === 'confirmation' && previous.status === 'approved' && previous.interactionId === receipt.confirmation.interactionId && previous.toolCallId === receipt.confirmation.toolCallId && payloadField(previous, 'authoring')?.proposal.proposalId === receipt.proposalId && payloadField(previous, 'authoring')!.proposal.proposalDigest === receipt.proposalDigest))) throw stateError();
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
            if (item.action.payload.type === 'browser') {
              const receipt = result.details as {dispatch?:string;postcondition?:string} | undefined;
              item.execution = receipt?.dispatch === 'not_sent' ? 'not_started' :
                receipt?.postcondition === 'met' ? 'succeeded' : receipt?.postcondition === 'unmet' ? 'failed' : 'unknown';
            }
            const mcp = (result.details as {mcp?:unknown} | undefined)?.mcp;
            if (payloadField(item, 'mcp') && isMcpCallEvidence(mcp)) item.execution = mcp.status === 'unknown' ? 'unknown' : mcp.status === 'success' ? 'succeeded' : mcp.status === 'not_sent' ? 'not_started' : 'failed';
            if (!result.isError && item.toolName === 'simulation_command_send') {
              if (details?.status === 'unknown') item.execution = 'unknown';
              if (details?.status === 'rejected') item.execution = 'failed';
            }
          }
        } else if (!result.isError && (!['answered', 'skipped'].includes(item.status)
          || !isDeepStrictEqual(result.details, { interactionId: item.interactionId, ...questionResult(item) })
          || !isDeepStrictEqual(result.content, [{ type: 'text', text: JSON.stringify(questionResult(item)) }]))) throw stateError();
      }
      returned.add(key);
    }
    if (entry.type !== 'custom') continue;
    if (entry.customType === APPROVAL_MODE) {
      const data = entry.data as Record<string, unknown>;
      if (!data || data.schemaVersion !== 1 || data.workspaceId !== workspaceId || data.sessionId !== sessionId || !['plan','auto','manual'].includes(String(data.mode)) || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt)) || Object.keys(data).some(key => !['schemaVersion','workspaceId','sessionId','mode','updatedAt'].includes(key))) throw stateError();
      continue;
    }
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
    if (entry.customType === COMMAND_POLICY) {
      if (!Check(policySchema, entry.data)) throw stateError();
      const data = entry.data as import('typebox').Static<typeof policySchema>; const key = `${requestId}:${data.toolCallId}`; const call = calls.get(key);
      if (!sessionId || data.sessionId !== sessionId || data.workspaceId !== workspaceId || data.requestId !== requestId || (seatId && data.seatId !== seatId)
        || returned.has(key) || !call || call.name !== data.toolName || (data.subjectKind==='mcp' && data.originalArgumentsDigest !== undefined ? mcpArgumentsDigest(call.arguments)!==data.originalArgumentsDigest : !isDeepStrictEqual((data.subjectKind==='browser' || (data.subjectKind==='network' && call.name.startsWith('browser_'))) ? browserAudit(call.arguments) : call.arguments,data.parameters)) || (data.subjectKind !== 'network' && policies.has(key))) throw stateError();
      if (data.subjectKind === 'mcp' && data.policy.decision === 'ask') {
        const {schemaVersion: _v, origin: _o, mode: _m, subjectKind: _s, ...rawMcp} = data; void _v; void _o; void _m; void _s;
        const mcp = decodeMcpPolicy(rawMcp);
        if (!mcpAdmissions.get(String(requestId))?.tools.some(tool => tool.name === mcp.toolName && isDeepStrictEqual(tool.source,mcp.source))) throw stateError();
        const admission=mcpAdmissions.get(String(requestId))!;
        const targetQuestion=admission.targetQuestion;
        if(targetQuestion && ![...items.values()].some(item=>item.kind==='question' && item.requestId===requestId && item.status==='answered' && returned.has(`${requestId}:${item.toolCallId}`) && isDeepStrictEqual(item.questions,[targetQuestion]) && item.answers?.length===1 && item.answers[0].questionId===targetQuestion.id && 'optionIds' in item.answers[0] && isDeepStrictEqual(item.answers[0].optionIds,[mcp.source.connectorId]))) throw stateError();
        mcpParameters.set(key,mcp.parameters);
      }
      if (data.subjectKind === 'network') {
        const parentPolicy = policies.get(key);
        const parentConfirmation = [...items.values()].find(existing => existing.requestId === requestId && existing.toolCallId === data.toolCallId && !(existing.kind === 'confirmation' && existing.action.payload.type === 'network'));
        if (!NETWORK_ELIGIBLE_TOOLS.has(call.name) || !parentPolicy || parentPolicy.decision === 'deny' || (parentPolicy.decision === 'ask' && parentConfirmation?.status !== 'approved')) throw stateError();
        if (data.policy.decision === 'ask') {
          const queue = networkAskPolicies.get(key) ?? [];
          queue.push({ mode: data.mode, policy: data.policy });
          networkAskPolicies.set(key, queue);
        }
        continue;
      }
      policies.set(key, data.policy);
      if (data.toolName === 'bash') {
        if (typeof data.parameters.command !== 'string') throw stateError();
        commandPolicies.set(key, { requestId: data.requestId, toolCallId: data.toolCallId, command: data.parameters.command,
          cwd: '/workspace', policy: structuredClone(data.policy), execution: 'unknown' });
      }
      continue;
    }
    if (![INTERACTION_REQUESTED,INTERACTION_RESOLVED].includes(entry.customType)) continue;
    const data = entry.data as { requestId?: string; seatId?: string; interaction?: unknown };
    if (!data || typeof data !== 'object' || Object.keys(data).some(key => !['requestId', 'seatId', 'interaction'].includes(key)) || typeof data.seatId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(data.seatId) || (seatId && data.seatId !== seatId)) throw stateError();
    const item = decodeInteraction(data.interaction);
    if (item.kind === 'confirmation' && payloadField(item, 'mcp')) {
      const {argumentsDigest,...source} = payloadField(item, 'mcp')!;
      if (argumentsDigest !== mcpArgumentsDigest(item.action.parameters) || !mcpAdmissions.get(String(requestId))?.tools.some(tool => tool.name === item.toolName && isDeepStrictEqual(tool.source,source))) throw stateError();
    }
    if (!sessionId || item.sessionId !== sessionId || item.workspaceId !== workspaceId || data.requestId !== requestId || item.requestId !== requestId) throw stateError();
    const callKey = `${requestId}:${item.toolCallId}`;
    const call = calls.get(callKey);
    if (!call || call.name !== item.toolName || returned.has(callKey)) throw stateError();
    const previous = items.get(item.interactionId);
    if (entry.customType === INTERACTION_REQUESTED) {
      // An unresolved interaction from an earlier request is expired, not a live wait.
      if (previous || item.status !== 'pending' || [...items.values()].some(old => old.requestId === requestId && (old.status === 'pending' || old.toolCallId === item.toolCallId && !(item.kind === 'confirmation' && item.action.payload.type === 'network') && !(old.kind === 'confirmation' && old.action.payload.type === 'network')))) throw stateError();
      if (item.kind === 'question' ? !isDeepStrictEqual(call.arguments, { questions: item.questions }) : !isDeepStrictEqual(payloadField(item, 'mcp') ? mcpParameters.get(callKey) : (item.action.payload.type==='browser' || (item.action.payload.type==='network' && call.name.startsWith('browser_'))) ? browserAudit(call.arguments) : call.arguments, item.action.parameters)) throw stateError();
      if (item.kind === 'confirmation') {
        const policy = item.action.payload.type === 'network' ? networkAskPolicies.get(callKey)?.shift()?.policy : policies.get(callKey);
        if (!policy || policy.decision !== 'ask' || !isDeepStrictEqual(item.rule, { ruleId: policy.ruleId, reason: policy.reason, version: policy.version })) throw stateError();
      }
      if (item.kind === 'confirmation' && item.action.payload.type === 'bash' && (payloadField(item, 'cwd') !== (item.origin.kind === 'subagent' && childOrigin && childOrigin.subagentId === item.origin.subagentId ? `/workspace/.axon-subagents/${childOrigin.requestId}/${childOrigin.subagentId}` : '/workspace') || payloadField(item, 'command') !== call.arguments.command)) throw stateError();
    } else {
      if (!previous || previous.status !== 'pending' || item.status === 'pending') throw stateError();
      const immutable = (value: Interaction) => { const copy = { ...value }; delete copy.resolvedAt; delete copy.reason; if (copy.kind === 'question') delete copy.answers; else { delete copy.approvedScope; delete copy.feedback; } return { ...copy, status: 'pending' }; };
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
