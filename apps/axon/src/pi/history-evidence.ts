import { quotePrompt } from '../contracts/quotes.js';
import { GENERAL_EXPERT_ID } from '../capabilities/service.js';
import type { ConfirmationInteraction } from '../contracts/interactions.js';
import { isDeepStrictEqual } from 'node:util';
import { MCP_ADMISSION, MCP_ADMISSION_V2, readMcpAdmission } from './mcp-history.js';
import { managementSkillKind } from '../authoring/management-skills.js';
import { EXPERT_BINDING, EXECUTION_MANIFEST, decodeExpertBinding, decodeExecutionManifest } from './capability-history.js';
import { MODEL_SELECTION, decodeModelSelection } from './model-selection.js';
import { COMPOSER_INPUT, COMPOSER_INPUT_V2, COMPOSER_INPUT_V3, COMPOSER_INPUT_V4, COMPOSER_INPUT_V5, COMPOSER_INPUT_V6, COMPOSER_INPUT_V7, COMPOSER_INPUT_V8, COMPOSER_INPUT_V9, COMPOSER_INPUT_V10, recordedComposerText, decodeComposerInput, validSkill as skill } from './composer-input.js';
import { INTERACTION_REQUESTED, INTERACTION_RESOLVED, COMMAND_POLICY, APPROVAL_MODE, interactionHistory } from './interactions.js';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { ConversationTurn, PublicMessage, InstructionUpdate, RequestResourcesRecord, RequestResult, SubagentArtifactRef } from '../contracts/index.js';
import { validCompactionSummary } from './compaction-history.js';
import { SUBAGENT_START, SUBAGENT_RESULT, SUBAGENT_START_V2, SUBAGENT_RESULT_V2, type SubagentStart, subagentHistory, validUsage, addUsage } from './subagent-history.js';
import { emptyUsage } from './controlled-stream.js';
import { hashContent, stateError } from '../resources/files.js';
import { controlledSkillIds } from '../resources/service.js';
import { UUID } from '../workspaces/store.js';
import { CHANGE_ENTRY, RESOURCE_ENTRY, RESULT_ENTRY, SKILL_ENTRY } from './resource-tools.js';
import { FILE_INPUT, FILE_OUTPUT, decodeFileInput, decodeFileOutput, fileReferenceText, type FileInputRecord } from './file-history.js';
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hash = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
function instruction(value: unknown, readonly = false) {
  if (!object(value) || !keys(value, ['fileId', 'name', 'content', 'hash', 'editable']) || !['common', 'workspace'].includes(String(value.fileId)) || typeof value.name !== 'string' || typeof value.content !== 'string' || value.editable !== (!readonly && value.fileId === 'workspace')) return false;
  if (Buffer.byteLength(value.content) > (value.fileId === 'common' ? 4096 : 16384)) return false;
  return value.hash === null ? value.content === '' : hash(value.hash) && value.hash === hashContent(value.content);
}
function change(value: unknown): value is InstructionUpdate {
  return object(value) && keys(value, ['fileId', 'status', 'previousHash', 'hash', 'effectiveFrom']) && value.fileId === 'workspace' && ['updated', 'unchanged'].includes(String(value.status)) && (value.previousHash === null || hash(value.previousHash)) && hash(value.hash) && value.effectiveFrom === 'next_request';
}
export const MAX_REQUEST_SKILLS = 256;
export function decodeResourceRecord(value: unknown, workspaceId: string, readonly = false): Extract<RequestResourcesRecord, { status: 'available' }> {
  if (readonly && object(value) && value.schemaVersion === 3) throw stateError();
  const instructionsReadonly = readonly || (object(value) && JSON.stringify(value.editableFileIds) === '[]');
  if (!object(value) || value.status !== 'available' || typeof value.requestId !== 'string' || !UUID.test(value.requestId) || value.workspaceId !== workspaceId || !Array.isArray(value.instructions) || value.instructions.length !== 2 || !value.instructions.every(item => instruction(item, instructionsReadonly)) || new Set(value.instructions.map(file => file.fileId)).size !== 2 || !Array.isArray(value.skills) || value.skills.length > ([2,3].includes(Number(value.schemaVersion)) ? MAX_REQUEST_SKILLS : controlledSkillIds.length) || !value.skills.every(item => skill(item, false, value.schemaVersion === 2 || value.schemaVersion === 3, value.schemaVersion === 3)) || new Set(value.skills.map(item => item.id)).size !== value.skills.length || !Array.isArray(value.readSkills) || !value.readSkills.every(item => skill(item, true, value.schemaVersion === 2 || value.schemaVersion === 3, value.schemaVersion === 3)) || JSON.stringify(value.editableFileIds) !== (instructionsReadonly ? '[]' : '["workspace"]')) throw stateError();
  if (!keys(value, ['schemaVersion', 'task', 'status', 'requestId', 'workspaceId', 'instructions', 'skills', 'readSkills', 'editableFileIds'])) throw stateError();
  if (value.task !== undefined && (!object(value.task) || !keys(value.task,['id','title','goal','visibility']) || typeof value.task.id !== 'string' || !UUID.test(value.task.id) || typeof value.task.title !== 'string' || typeof value.task.goal !== 'string' || !['public','private'].includes(String(value.task.visibility)))) throw stateError();
  if (value.schemaVersion !== undefined && value.schemaVersion !== 2 && value.schemaVersion !== 3 || value.schemaVersion === 3 && !(value.skills as Array<{id:string}>).some(skill => managementSkillKind(skill.id))) throw stateError();
  const record = structuredClone(value) as Extract<RequestResourcesRecord, { status: 'available' }>;
  if (!record.readSkills.every(read => record.skills.some(allowed => allowed.id === read.id && allowed.hash === read.hash && allowed.version === read.version && allowed.packageDigest === read.packageDigest && allowed.revisionId === read.revisionId))) throw stateError();
  return record;
}
/** On an already validated native branch only a user entry commits its preceding file references. */
export function committedInputs(entries: SessionEntry[]) {
  const committed = new Map<string, FileInputRecord['files']>();
  let pending: FileInputRecord | undefined;
  for (const entry of entries) {
    if (entry.type === 'custom' && (entry.customType === RESOURCE_ENTRY || entry.customType === RESULT_ENTRY)) {
      pending = undefined;
    } else if (entry.type === 'custom_message' && entry.customType === FILE_INPUT) {
      pending = entry.details as FileInputRecord;
    } else if (pending && entry.type === 'message' && entry.message.role === 'user') {
      committed.set(pending.requestId, pending.files);
      pending = undefined;
    }
  }
  return committed;
}

/** Read only after strict evidence validation. Request boundaries do not require a terminal entry. */
export function unfinishedRequests(entries: SessionEntry[]) {
  const requests = new Map<string, { requestId: string; pendingTools: Map<string, string>; usedSandbox: boolean }>();
  let current: ReturnType<typeof requests.get>;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === RESOURCE_ENTRY) {
      const requestId = (entry.data as { requestId: string }).requestId;
      current = { requestId, pendingTools: new Map(), usedSandbox: false };
      requests.set(requestId, current);
    } else if (entry.type === 'custom' && entry.customType === RESULT_ENTRY) {
      requests.delete((entry.data as { requestId: string }).requestId); current = undefined;
    } else if (current && entry.type === 'message') {
      if (entry.message.role === 'assistant') for (const block of entry.message.content) {
        if (block.type !== 'toolCall') continue;
        current.pendingTools.set(block.id, block.name);
        if (['read', 'ls', 'find', 'grep', 'write', 'edit', 'bash'].includes(block.name)) current.usedSandbox = true;
      }
      if (entry.message.role === 'toolResult') current.pendingTools.delete(entry.message.toolCallId);
    }
  }
  return [...requests.values()];
}

/** Read only after strict history validation. Never infer completion from message text/order alone. */
export function conversationTurns(entries: SessionEntry[], messages: PublicMessage[], activeRequestId?: string): ConversationTurn[] {
  const turns = new Map<string, ConversationTurn>();
  const starts = new Map<string, string>();
  const visible = new Map(messages.map(message => [message.id, message]));
  let currentRequest: string | undefined;
  let lastMessage: Extract<SessionEntry, { type: 'message' }> | undefined;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === RESOURCE_ENTRY) {
      currentRequest = (entry.data as { requestId: string }).requestId;
      if (Number.isFinite(Date.parse(entry.timestamp))) starts.set(currentRequest, entry.timestamp);
      turns.set(currentRequest, { requestId: currentRequest, status: 'interrupted', ...(starts.has(currentRequest) ? { startedAt: starts.get(currentRequest) } : {}) });
      lastMessage = undefined;
    } else if (entry.type === 'message' && currentRequest) {
      // Empty/tool-only assistant messages still replace the candidate; never look backwards.
      lastMessage = entry;
    } else if (entry.type === 'custom' && entry.customType === RESULT_ENTRY) {
      const { requestId, status } = entry.data as RequestResult;
      const startedAt = starts.get(requestId);
      const completedAt = entry.timestamp;
      const timed = currentRequest === requestId && startedAt && Number.isFinite(Date.parse(completedAt)) && Date.parse(completedAt) >= Date.parse(startedAt);
      const turn: ConversationTurn = { requestId, status, ...(timed ? { startedAt, completedAt } : {}) };
      const message = lastMessage?.message;
      const projected = lastMessage && visible.get(lastMessage.id);
      if (lastMessage && status === 'succeeded' && currentRequest === requestId && message?.role === 'assistant'
        && message.stopReason === 'stop' && !message.content.some(block => block.type === 'toolCall')
        && message.content.some(block => block.type === 'text' && block.text.trim())
        && projected?.role === 'assistant' && projected.requestId === requestId && projected.text.trim()) {
        turn.finalMessageId = lastMessage.id;
      }
      turns.set(requestId, turn);
      currentRequest = undefined;
      lastMessage = undefined;
    }
  }
  return [...turns.values()].filter(turn => turn.requestId !== activeRequestId);
}
/** Reject incompatible/cross-workspace host entries before exposing or resuming native history. */
export function validateHistoryEvidence(entries: SessionEntry[], workspaceId: string, parentSessionId?: string, readonly = false, child?: SubagentStart): RequestResult | null {
  interactionHistory(entries, workspaceId, parentSessionId, undefined, undefined, child);
  const children = subagentHistory(entries, workspaceId, parentSessionId);
  const requests = new Map<string, Extract<RequestResourcesRecord, { status: 'available' }>>();
  const completed = new Set<string>();
  let currentRequest: string | undefined;
  let result: RequestResult | null = null;
  const compactedBy = new Map<string, string | undefined>();
  const fileInputs = new Set<string>();
  const composerInputs = new Set<string>();
  const fileOutputs = new Map<string, ReturnType<typeof decodeFileOutput>>();
  const outputDownloads = new Set<string>();
  const fileCalls = new Map<string, { requestId: string | undefined; path: unknown; artifactId?: unknown; promote?: boolean; deliver?: boolean }>();
  const candidates = new Map<string, SubagentArtifactRef>();
  const childCalls = new Map<string, string>();
  const childReturns = new Set<string>();
  let childManifestTools: Set<string> | undefined;
  const fileReturned = new Set<string>();
  let currentRequestHasUser = false;
  let expectedPrompt: string | undefined;
  let binding: ReturnType<typeof decodeExpertBinding> | undefined;
  const manifests = new Map<string, ReturnType<typeof decodeExecutionManifest>>();
  const mcpAdmissions = new Set<string>();
  let hasWork = false;
  for (const entry of entries) {
    if (entry.type === 'message' || entry.type === 'compaction' || entry.type === 'custom' && [RESOURCE_ENTRY, EXECUTION_MANIFEST].includes(entry.customType)) hasWork = true;
    if (entry.type === 'message' && binding && currentRequest && !manifests.has(currentRequest)) throw stateError();
    // Once host request records exist, later native messages must have a request boundary.
    // Earlier migrated Pi-only history remains readable without invented request IDs.
    if (entry.type === 'message' && requests.size && currentRequest === undefined) throw stateError();
    if (entry.type === 'message' && entry.message.role === 'user') {
      if (!currentRequestHasUser && expectedPrompt !== undefined) {
        const content = entry.message.content;
        // V10 is submitted as a single text prompt. Do not drop unrecorded media
        // or join extra blocks while matching the saved user intent.
        const actual = typeof content === 'string' ? content
          : content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined;
        if (actual !== expectedPrompt) throw stateError();
      }
      currentRequestHasUser = true;
    }
    if (entry.type === 'message' && entry.message.role === 'assistant') for (const block of entry.message.content) {
      if (child?.expertRef && block.type === 'toolCall') {
        if (childCalls.has(block.id)) throw stateError();
        childCalls.set(block.id, block.name);
      }
      if (block.type === 'toolCall' && (block.name === 'file_output' || block.name === 'subagent_artifact_promote')) {
        const key = `${currentRequest}:${block.id}`;
        if (fileCalls.has(key)) throw stateError();
        if (block.name === 'file_output') fileCalls.set(key, {requestId: currentRequest, path: block.arguments.path});
        else fileCalls.set(key, {requestId: currentRequest, promote: true, path: block.arguments.targetPath,
          artifactId: block.arguments.artifactId, deliver: block.arguments.deliverToUser === true});
      }
    }
    if (child?.expertRef && entry.type === 'message' && entry.message.role === 'toolResult') {
      const message = entry.message;
      if (childCalls.get(message.toolCallId) !== message.toolName || childReturns.has(message.toolCallId)
        || (!message.isError && !childManifestTools?.has(message.toolName))) throw stateError();
      childReturns.add(message.toolCallId);
    }
    if (entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolName === 'subagent_artifact_promote') {
      const message = entry.message;
      const key = currentRequest + ':' + message.toolCallId;
      const saved = fileOutputs.get(key);
      if (!message.isError) {
        const call = fileCalls.get(key);
        const ref = candidates.get(currentRequest + ':' + call?.artifactId);
        const path = typeof call?.path === 'string' ? call.path.replace(/^\/workspace\//, '') : ref?.name;
        if (!call?.promote || !ref || Boolean(saved) !== call.deliver || !object(message.details)
          || !keys(message.details, ['path', 'artifactId', 'file', 'commandPolicy', 'executionStarted']) || !isDeepStrictEqual(message.details.file, saved)
          || message.details.path !== path || message.details.artifactId !== ref.artifactId) throw stateError();
      }
      if (fileReturned.has(key)) throw stateError();
      fileReturned.add(key);
    }
    if (entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolName === 'file_output') {
      const message = entry.message; const key = `${currentRequest}:${message.toolCallId}`; const saved = fileOutputs.get(key);
      if (saved) {
        if (fileReturned.has(key)) throw stateError();
        if (!message.isError && (message.content.length !== 1 || message.content[0].type !== 'text' || message.content[0].text !== `文件已提供下载：${saved.name}（${saved.size} 字节）。` || !object(message.details) || !keys(message.details, ['file', 'commandPolicy', 'executionStarted']) || JSON.stringify(message.details.file) !== JSON.stringify(saved))) throw stateError();
        fileReturned.add(key);
      } else if (currentRequest && !message.isError) throw stateError();
    }
    if (entry.type === 'custom_message' && entry.customType.startsWith('berserk.')) {
      if ([COMPOSER_INPUT, COMPOSER_INPUT_V2, COMPOSER_INPUT_V3, COMPOSER_INPUT_V4, COMPOSER_INPUT_V5, COMPOSER_INPUT_V6, COMPOSER_INPUT_V7, COMPOSER_INPUT_V8, COMPOSER_INPUT_V9, COMPOSER_INPUT_V10].includes(entry.customType)) {
        const input = decodeComposerInput(entry.details, workspaceId, parentSessionId, entry.customType);
        const resources = requests.get(input.requestId);
        if (currentRequestHasUser || currentRequest !== input.requestId || composerInputs.has(input.requestId) || entry.display !== false
          || entry.content !== recordedComposerText(input, entry.customType) || (readonly && (input.agent || input.agents || input.annotationContext || input.annotationRefs || input.skill && managementSkillKind(input.skill.id)))
          || (input.skill && !resources?.skills.some(skill => skill.id === input.skill!.id && skill.hash === input.skill!.hash && skill.version === input.skill!.version
            && skill.name === input.skill!.name && skill.description === input.skill!.description && skill.packageDigest === input.skill!.packageDigest && skill.revisionId === input.skill!.revisionId))) throw stateError();
        if (input.originalText !== undefined) expectedPrompt = quotePrompt(input.originalText, input.quotes);
        composerInputs.add(input.requestId);
      } else if (entry.customType === FILE_INPUT) {
        const input = decodeFileInput(entry.details, workspaceId, parentSessionId);
        if (currentRequestHasUser || currentRequest !== input.requestId || fileInputs.has(input.requestId) || entry.display !== false || entry.content !== fileReferenceText(input.files)) throw stateError();
        fileInputs.add(input.requestId);
      } else throw stateError();
    }
    if (entry.type === 'compaction') compactedBy.set(entry.id, currentRequest);
    if (entry.type !== 'custom' || !(entry.customType.startsWith('berserk.') || entry.customType.startsWith('axon.'))) continue;
    if (entry.customType === EXPERT_BINDING) {
      if (readonly || binding) throw stateError();
      binding = decodeExpertBinding(entry.data, workspaceId, parentSessionId);
      if (hasWork && !binding.legacy) throw stateError();
      continue;
    }
    if (entry.customType === EXECUTION_MANIFEST) {
      const manifest = decodeExecutionManifest(entry.data, workspaceId, parentSessionId);
      if (currentRequest !== manifest.requestId || manifests.has(manifest.requestId) || currentRequestHasUser
        || readonly && manifest.mode !== 'delegated'
        || binding && (!['interactive', 'background'].includes(manifest.mode) || manifest.identity.seatId !== binding.seatId
          || manifest.expertRef.expertId !== binding.expertRef.expertId || manifest.expertRef.revisionId !== binding.expertRef.revisionId || manifest.digest !== binding.digest)) throw stateError();
      manifests.set(manifest.requestId, manifest);
      if (child?.expertRef) childManifestTools = new Set(manifest.tools);
      continue;
    }
    if (entry.customType === MCP_ADMISSION || entry.customType === MCP_ADMISSION_V2) {
      const admission = readMcpAdmission(entry.customType,entry.data,workspaceId,parentSessionId);
      if (readonly || admission.requestId !== currentRequest || currentRequestHasUser || mcpAdmissions.has(admission.requestId) || !manifests.has(admission.requestId)) throw stateError();
      const manifestEntry = entries.find(e => e.type === 'custom' && e.customType === EXECUTION_MANIFEST && (e.data as {requestId?:unknown})?.requestId === admission.requestId);
      const manifest = manifestEntry?.type === 'custom' ? decodeExecutionManifest(manifestEntry.data,workspaceId,parentSessionId) : undefined;
      if (!manifest || manifest.mode !== 'interactive' || manifest.identity.userId !== admission.userId || !isDeepStrictEqual(manifest.tools.filter(name=>name.startsWith('mcp_')).sort(),admission.tools.map(tool=>tool.name).sort())) throw stateError();
      mcpAdmissions.add(admission.requestId);continue;
    }
    if (entry.customType === APPROVAL_MODE) {
      if (readonly) throw stateError();
      // interactionHistory validates the complete session-owned mode record.
      continue;
    }
    if (entry.customType === MODEL_SELECTION) {
      if (readonly) throw stateError();
      decodeModelSelection(entry.data, workspaceId, parentSessionId);
      continue;
    }
    if (entry.customType === RESOURCE_ENTRY) {
      const resources = decodeResourceRecord(entry.data, workspaceId, readonly);
      if (requests.has(resources.requestId) || completed.has(resources.requestId)) throw stateError();
      requests.set(resources.requestId, resources);
      currentRequest = resources.requestId; currentRequestHasUser = false; expectedPrompt = undefined;
      result = { requestId: resources.requestId, status: 'interrupted', message: '上次处理已中断，已保存内容保留，可继续发送消息。' };
      continue;
    }
    const data = entry.data;
    if (!object(data) || typeof data.requestId !== 'string' || !UUID.test(data.requestId)) throw stateError();
    if (entry.customType === RESULT_ENTRY) {
      // Preparation failures and pre-open cancellation legitimately have no resource entry.
      if (!['succeeded', 'failed', 'cancelled'].includes(String(data.status)) || (data.message !== undefined && typeof data.message !== 'string') || (data.instructionChanges !== undefined && (!Array.isArray(data.instructionChanges) || !data.instructionChanges.every(change))) || (data.instructionOutcomeUncertain !== undefined && typeof data.instructionOutcomeUncertain !== 'boolean')) throw stateError();
      if (!keys(data, ['requestId', 'status', 'message', 'instructionChanges', 'instructionOutcomeUncertain', 'compactionIds', 'compactions', 'usageSummary', 'subagentUsage']) || completed.has(data.requestId) || (requests.has(data.requestId) && currentRequest !== data.requestId) || (!requests.has(data.requestId) && (data.status === 'succeeded' || (Array.isArray(data.instructionChanges) && data.instructionChanges.length)))) throw stateError();
      if (data.compactionIds !== undefined && (!Array.isArray(data.compactionIds) || !data.compactionIds.every(id => typeof id === 'string' && compactedBy.get(id) === data.requestId))) throw stateError();
      if (Array.isArray(data.compactionIds) && new Set(data.compactionIds).size !== data.compactionIds.length) throw stateError();
      if (data.compactions !== undefined && (!Array.isArray(data.compactions) || !data.compactions.every(item => validCompactionSummary(item) && item.requestId === data.requestId && Array.isArray(data.compactionIds) && data.compactionIds.includes(item.id) && entries.some(native => native.type === 'compaction' && native.id === item.id && native.timestamp === item.createdAt && native.tokensBefore === item.tokensBefore)))) throw stateError();
      if (data.usageSummary !== undefined && !validUsage(data.usageSummary)) throw stateError();
      const delegated = children.results.filter(child => child.requestId === data.requestId);
      if (data.subagentUsage !== undefined || delegated.length) {
        const aggregate = emptyUsage(); for (const child of delegated) addUsage(aggregate, child.usage);
        if (!validUsage(data.subagentUsage) || JSON.stringify(data.subagentUsage) !== JSON.stringify(aggregate)) throw stateError();
      }
      if (data.status === 'succeeded' && [...fileOutputs].some(([key, output]) => output.requestId === data.requestId && !fileReturned.has(key))) throw stateError();
      result = data as unknown as RequestResult;
      completed.add(data.requestId);
      currentRequest = undefined;
    } else if (entry.customType === FILE_OUTPUT) {
      const output = decodeFileOutput(data, workspaceId, parentSessionId);
      const key = `${output.requestId}:${output.toolCallId}`;
      const call = fileCalls.get(key);
      const candidate = call?.promote ? candidates.get(currentRequest + ':' + call.artifactId) : undefined;
      if (call?.promote && (!call.deliver || !candidate || output.hash !== candidate.hash || output.size !== candidate.size)) throw stateError();
      const normalizedPath = typeof call?.path === 'string' && call.path.startsWith('/workspace/') ? call.path.slice('/workspace/'.length) : call?.path ?? candidate?.name;
      if (readonly || currentRequest !== output.requestId || fileOutputs.has(key) || outputDownloads.has(output.downloadId)
        || !call || call.requestId !== currentRequest || normalizedPath !== output.path) throw stateError();
      fileOutputs.set(key, output); outputDownloads.add(output.downloadId);
    } else if (entry.customType === SKILL_ENTRY) {
      const request = requests.get(data.requestId);
      if (!keys(data, ['requestId', 'skill']) || currentRequest !== data.requestId || !request || !skill(data.skill, true, request?.schemaVersion === 2 || request?.schemaVersion === 3, request?.schemaVersion === 3) || !object(data.skill) || !request.skills.some(item => item.id === (data.skill as Record<string, unknown>).id && item.hash === (data.skill as Record<string, unknown>).hash && item.version === (data.skill as Record<string, unknown>).version && item.packageDigest === (data.skill as Record<string,unknown>).packageDigest && item.revisionId === (data.skill as Record<string,unknown>).revisionId)) throw stateError();
    } else if (entry.customType === CHANGE_ENTRY) {
      if (readonly || !keys(data, ['requestId', 'change']) || currentRequest !== data.requestId || !requests.has(data.requestId) || !change(data.change)) throw stateError();
    } else if ([INTERACTION_REQUESTED, INTERACTION_RESOLVED, COMMAND_POLICY].includes(entry.customType)) {
      if (currentRequest !== data.requestId || !requests.has(data.requestId)) throw stateError();
      if (entry.customType !== COMMAND_POLICY) {
        const item = data.interaction as ConfirmationInteraction;
        if (item.kind === 'confirmation' && item.action.payload.type === 'authoring' && item.action.payload.authoring.proposal.schemaVersion === 3) {
          const request = requests.get(data.requestId); const manifest = manifests.get(data.requestId);
          if (readonly || request?.schemaVersion !== 3 || request.task?.visibility !== 'private' || !binding || !manifest || manifest.mode !== 'interactive' || manifest.expertRef.expertId !== GENERAL_EXPERT_ID || manifest.identity.userId !== item.action.payload.authoring.proposal.ownerUserId || manifest.identity.seatId !== data.seatId || !manifest.tools.includes(item.toolName)) throw stateError();
        }
      }
    } else if ([SUBAGENT_START, SUBAGENT_RESULT, SUBAGENT_START_V2, SUBAGENT_RESULT_V2].includes(entry.customType)) {
      if ((readonly && !child?.effectiveTools.includes('subagent')) || currentRequest !== data.requestId || !requests.has(data.requestId)) throw stateError();
      if (entry.customType === SUBAGENT_RESULT_V2) {
        const result = children.results.find(item => item.subagentId === data.subagentId);
        for (const ref of result?.summary.artifacts ?? []) {
          const key = currentRequest + ':' + ref.artifactId;
          if (candidates.has(key)) throw stateError();
          candidates.set(key, ref);
        }
      }
    } else { throw stateError(); }
  }
  if (result?.status === 'interrupted' && unfinishedRequests(entries).find(request => request.requestId === result.requestId)?.pendingTools.size) {
    result.message += ' 部分工具未收到执行结果，无法据此判断是否已执行，请先核对已有结果。';
  }
  return result;
}
