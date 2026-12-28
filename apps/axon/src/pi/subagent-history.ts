import { isDeepStrictEqual } from 'node:util';
import { agentInfo, composerHistory, selectedChildInput, validSkill } from './composer-input.js';
import type { ExpertRef } from '../contracts/capabilities.js';
import { getSubagentLimits } from '../server/config.js';
import { filePath } from '../files/service.js';
import { isSubagentToolAllowed } from './subagent-policy.js';
import { validSubagentArtifacts } from './subagent-artifacts.js';
import { fileHistory, inputPath, validInputRef } from './file-history.js';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { FileRef, SkillFile, SubagentSummary, UsageSummary } from '../contracts/index.js';
import { hashContent, stateError } from '../resources/files.js';
import { UUID } from '../workspaces/store.js';
import { tokenUsage } from './compaction-history.js';
import { readonlyToolNames, type AgentRole } from './roles.js';

export const SUBAGENT_START = 'berserk.subagent-start.v1';
export const SUBAGENT_RESULT = 'berserk.subagent-result.v1';
export const SUBAGENT_START_V2 = 'berserk.subagent-start.v2';
export const SUBAGENT_RESULT_V2 = 'berserk.subagent-result.v2';
export const CHILD_ORIGIN = 'berserk.subagent-origin.v1';

/** The same canonical paths are used at admission and when replaying a delegation. */
export function delegatedFilePath(path: string): string {
  const prefix = path.match(/^\/(?:project|inputs)\//)?.[0];
  if (!prefix) return '/workspace/' + filePath(path);
  const relative = path.slice(prefix.length);
  if (relative.startsWith('/') || path.length > 4096) throw new Error('委派文件路径无效。');
  return prefix + filePath(relative);
}
export interface SubagentStart {
  schemaVersion?: 2;
  depth?: number; expertRef?: ExpertRef; expertDigest?: string;
  context?: string; skillId?: string; maxInlineResultBytes?: number;
  requestId: string; parentSessionId: string; workspaceId: string; childSessionId: string;
  subagentId: string; toolCallId: string; task: string; role: AgentRole; promptHash: string;
  effectiveTools: string[]; startedAt: string;
  input?: { skill?: SkillFile; files: FileRef[] };
}
export interface SubagentResult { requestId: string; subagentId: string; summary: SubagentSummary; usage: UsageSummary }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
export function validUsage(value: unknown): value is UsageSummary {
  return object(value) && keys(value, ['modelAttempts', 'replyAttempts', 'compactionAttempts', 'toolCalls', 'unknownUsageAttempts', 'actual'])
    && ['modelAttempts', 'replyAttempts', 'compactionAttempts', 'toolCalls', 'unknownUsageAttempts'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)
    && value.modelAttempts === Number(value.replyAttempts) + Number(value.compactionAttempts)
    && Number(value.unknownUsageAttempts) <= Number(value.modelAttempts)
    && (value.actual === null || (object(value.actual) && keys(value.actual, ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) && tokenUsage(value.actual) !== null));
}
export function addUsage(target: UsageSummary, source: UsageSummary): void {
  for (const key of ['modelAttempts', 'replyAttempts', 'compactionAttempts', 'toolCalls', 'unknownUsageAttempts'] as const) target[key] += source[key];
  if (source.actual) {
    target.actual ||= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const) target.actual[key] += source.actual[key];
  }
}
export function decodeSubagentStart(value: unknown, workspaceId: string, parentSessionId?: string, version = SUBAGENT_START): SubagentStart {
  const v2 = version === SUBAGENT_START_V2;
  const extra = v2 ? ['expertRef', 'expertDigest', 'depth', 'context', 'skillId', 'maxInlineResultBytes'] : [];
  if (v2 && (!object(value) || !object(value.expertRef) || !keys(value.expertRef, ['expertId', 'revisionId'])
    || typeof value.expertRef.expertId !== 'string' || !value.expertRef.expertId || typeof value.expertRef.revisionId !== 'string' || !value.expertRef.revisionId
    || typeof value.expertDigest !== 'string' || !/^[0-9a-f]{64}$/.test(value.expertDigest) || !Number.isSafeInteger(value.depth) || Number(value.depth) < 1
    || value.maxInlineResultBytes !== undefined && (!Number.isSafeInteger(value.maxInlineResultBytes) || Number(value.maxInlineResultBytes) < 1)
    || value.context !== undefined && (typeof value.context !== 'string' || value.context.length > 16000)
    || value.skillId !== undefined && (typeof value.skillId !== 'string' || !value.skillId || value.skillId.length > 128))) throw stateError();
  if (!object(value) || !keys(value, ['schemaVersion', 'requestId', 'parentSessionId', 'workspaceId', 'childSessionId', 'subagentId', 'toolCallId', 'task', 'role', 'promptHash', 'effectiveTools', 'startedAt', 'input', ...extra])
    || !['requestId', 'parentSessionId', 'childSessionId', 'subagentId'].every(key => uuid(value[key])) || value.workspaceId !== workspaceId
    || (parentSessionId !== undefined && value.parentSessionId !== parentSessionId) || typeof value.toolCallId !== 'string' || !value.toolCallId
    || typeof value.task !== 'string' || !value.task.trim() || !date(value.startedAt)) throw stateError();
  if(value.schemaVersion!==undefined && value.schemaVersion!==2)throw stateError();
  if (value.input !== undefined && (!object(value.input) || !keys(value.input, ['skill', 'files'])
    || (value.input.skill !== undefined && !validSkill(value.input.skill, true, v2 || value.schemaVersion === 2)) || !Array.isArray(value.input.files)
    || !value.input.files.every(validInputRef)
    || new Set(value.input.files.map(inputPath)).size !== value.input.files.length)) throw stateError();
  const role = value.role;
  if (!object(role) || !keys(role, ['name', 'description', 'tools', 'systemPrompt', 'hash'])
    || typeof role.name !== 'string' || (v2 ? !role.name.trim() || role.name.length > 128 : !/^[a-z][a-z0-9_-]*$/.test(role.name)) || typeof role.description !== 'string' || !role.description.trim()
    || typeof role.systemPrompt !== 'string' || !role.systemPrompt.trim() || hashContent(role.systemPrompt) !== value.promptHash
    || typeof role.hash !== 'string' || !/^[0-9a-f]{64}$/.test(role.hash) || !Array.isArray(role.tools)
    || !role.tools.every(tool => typeof tool === 'string' && (v2 || (readonlyToolNames as readonly string[]).includes(tool))) || new Set(role.tools).size !== role.tools.length
    || (v2 ? !Array.isArray(value.effectiveTools) || new Set(value.effectiveTools).size !== value.effectiveTools.length
      || !value.effectiveTools.every(tool => typeof tool === 'string' && isSubagentToolAllowed(tool, Number.MAX_SAFE_INTEGER, Number(value.depth)))
      : JSON.stringify(value.effectiveTools) !== JSON.stringify(role.tools))) throw stateError();
  return structuredClone(value) as unknown as SubagentStart;
}
export function initialSubagent(start: SubagentStart): SubagentSummary {
  return { subagentId: start.subagentId, parentRequestId: start.requestId, toolCallId: start.toolCallId,
    role: start.role.name, description: start.role.description, task: start.task, ...(start.expertRef ? { expertId: start.expertRef.expertId, revisionId: start.expertRef.revisionId } : {}), status: 'running', phase: 'preparing', startedAt: start.startedAt };
}
export function subagentResultText(summary: SubagentSummary): string {
  const body = summary.status === 'succeeded' ? `子任务 ${summary.role} 已完成：\n${summary.result}`
    : `子任务 ${summary.role} ${summary.status === 'cancelled' ? '已取消' : '失败'}：${summary.error}`;
  if (!summary.artifacts?.length) return body;
  const candidates = summary.artifacts.map(({ artifactId, name, kind }) => JSON.stringify({ artifactId, name, kind }));
  return body + '\n\n可复核的候选产物：\n' + candidates.join('\n');
}
export function decodeSubagentResult(value: unknown, start: SubagentStart): SubagentResult {
  if (!object(value) || !keys(value, ['requestId', 'subagentId', 'summary', 'usage']) || value.requestId !== start.requestId
    || value.subagentId !== start.subagentId || !validUsage(value.usage) || !object(value.summary)) throw stateError();
  const summary = value.summary;
  if (start.expertRef) {
    const artifacts = summary.artifacts === undefined ? [] : summary.artifacts;
    if (!validSubagentArtifacts(artifacts, start.subagentId)
      || (summary.resultTruncated !== undefined && typeof summary.resultTruncated !== 'boolean')
      || artifacts.filter(ref => ref.kind === 'full_output').length !== (summary.resultTruncated === true ? 1 : 0)
      || (summary.resultTruncated === true && summary.status !== 'succeeded')
      || (typeof summary.result === 'string' && Buffer.byteLength(summary.result) > (start.maxInlineResultBytes ?? getSubagentLimits({}).maxInlineResultBytes))) throw stateError();
  }
  if (!keys(summary, ['subagentId', 'parentRequestId', 'toolCallId', 'role', 'description', 'task', 'status', 'result', 'error', 'startedAt', 'completedAt', ...(start.expertRef ? ['artifacts', 'expertId', 'revisionId', 'resultTruncated'] : [])])
    || !['succeeded', 'failed', 'cancelled'].includes(String(summary.status)) || !date(summary.completedAt)
    || Object.entries(initialSubagent(start)).some(([key, item]) => !['status', 'phase'].includes(key) && summary[key] !== item)
    || (summary.status === 'succeeded' ? typeof summary.result !== 'string' || !summary.result.trim() || summary.error !== undefined
      : typeof summary.error !== 'string' || !summary.error.trim() || summary.result !== undefined)) throw stateError();
  return structuredClone(value) as unknown as SubagentResult;
}

/** Validate ordering/ownership against native calls; incomplete work is projected, never replayed. */
export function subagentHistory(entries: SessionEntry[], workspaceId: string, parentSessionId?: string): { starts: SubagentStart[]; summaries: SubagentSummary[]; results: SubagentResult[] } {
  const selections = composerHistory(entries, workspaceId, parentSessionId);
  const files = fileHistory(entries, workspaceId, parentSessionId).inputs;
  const starts = new Map<string, SubagentStart>(); const results = new Map<string, SubagentResult>();
  const returned = new Set<string>();
  const calls = new Map<string, Record<string, unknown>>();
  const toolCallIds = new Set<string>();
  const repeatedCalls = new Set<string>();
  const prematureReturns = new Set<string>();
  const startsByCall = new Map<string, SubagentStart>();
  const childSessions = new Set<string>();
  const filesByCall = new Map<string, unknown>();
  let requestId: string | undefined;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === 'berserk.request-resources.v1') requestId = (entry.data as { requestId: string }).requestId;
    if (entry.type === 'message' && entry.message.role === 'assistant') for (const block of entry.message.content) {
      if (block.type === 'toolCall') {
        const key = requestId + ':' + block.id;
        if (toolCallIds.has(key)) repeatedCalls.add(key);
        toolCallIds.add(key);
        if (block.name === 'subagent') calls.set(key, block.arguments);
      }
    }
    if (entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolName === 'subagent') {
      const message = entry.message;
      const key = requestId + ':' + message.toolCallId;
      const start = startsByCall.get(key);
      if (!start || !results.has(start.subagentId)) prematureReturns.add(key);
      if (!start && object(message.details) && object(message.details.subagent) && message.details.subagent.expertId !== undefined) throw stateError();
      if (start) {
        const saved = results.get(start.subagentId);
        const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        // Pi can persist a failed tool result after child/association persistence failed.
        // Without a committed end record this remains interrupted, never a completed child.
        if (!saved) { if (!message.isError) throw stateError(); continue; }
        if (returned.has(start.subagentId) || (start.expertRef && (prematureReturns.has(key) || message.content.length !== 1))
          || text !== subagentResultText(saved.summary) || message.isError !== (saved.summary.status !== 'succeeded')
          || !object(message.details) || !keys(message.details, ['subagent']) || JSON.stringify(message.details.subagent) !== JSON.stringify(saved.summary)) throw stateError();
        returned.add(start.subagentId);
      }
    }
    if (entry.type !== 'custom') continue;
    if (entry.customType === SUBAGENT_START || entry.customType === SUBAGENT_START_V2) {
      const start = decodeSubagentStart(entry.data, workspaceId, parentSessionId, entry.customType);
      const key = start.requestId + ':' + start.toolCallId;
      const call = calls.get(key);
      if (start.requestId !== requestId || !call || call.agent !== start.role.name || call.task !== start.task
        || starts.has(start.subagentId) || childSessions.has(start.childSessionId) || startsByCall.has(key)) throw stateError();
      const selected = selections.get(start.requestId);
      const agent = [selected?.agent, ...(selected?.agents ?? [])].find(item => item?.name === start.role.name);
      if (agent && !isDeepStrictEqual(agent, agentInfo(start.role))) throw stateError();
      if (start.expertRef) {
        if (repeatedCalls.has(key) || prematureReturns.has(key) || call.context !== start.context || call.skillId !== start.skillId) throw stateError();
        filesByCall.set(start.subagentId, call.files);
      } else if (!isDeepStrictEqual(start.input, selectedChildInput(selected, files.get(start.requestId) ?? [], start.role.name))) throw stateError();
      starts.set(start.subagentId, start); startsByCall.set(key, start); childSessions.add(start.childSessionId);
    } else if (entry.customType === SUBAGENT_RESULT || entry.customType === SUBAGENT_RESULT_V2) {
      if (!object(entry.data) || typeof entry.data.subagentId !== 'string') throw stateError();
      const start = starts.get(entry.data.subagentId);
      if (!start || start.requestId !== requestId || results.has(start.subagentId)) throw stateError();
      if ((entry.customType === SUBAGENT_RESULT_V2) !== Boolean(start.expertRef)) throw stateError();
      const result = decodeSubagentResult(entry.data, start);
      if (start.expertRef && (result.summary.status === 'succeeded' || start.input)) {
        const selected = selectedChildInput(selections.get(start.requestId), files.get(start.requestId) ?? [], start.role.name);
        const explicit = filesByCall.get(start.subagentId) ?? [];
        if (!Array.isArray(explicit) || explicit.length > 10 || !explicit.every(path => typeof path === 'string')) throw stateError();
        const paths = new Set([...(selected?.files ?? []).map(inputPath), ...explicit.map(delegatedFilePath)]);
        const received = start.input?.files ?? [];
        if (received.length !== paths.size || received.some(file => !paths.has(inputPath(file)))
          || selected?.files.some(file => !received.some(ref => isDeepStrictEqual(file, ref)))
          || (start.skillId ? start.input?.skill?.id !== start.skillId : !isDeepStrictEqual(start.input?.skill, selected?.skill))) throw stateError();
      }
      results.set(start.subagentId, result);
    } else if (entry.customType === 'berserk.request-result.v1') {
      const terminalRequestId = object(entry.data) ? entry.data.requestId : undefined;
      if ([...starts.values()].some(start => start.requestId === terminalRequestId && !results.has(start.subagentId))) throw stateError();
      const success = object(entry.data) && entry.data.status === 'succeeded';
      if (object(entry.data) && [...starts.values()].some(start => start.requestId === terminalRequestId &&
        ((start.expertRef || success) && !returned.has(start.subagentId)
          || start.expertRef && repeatedCalls.has(start.requestId + ':' + start.toolCallId)))) throw stateError();
      requestId = undefined;
    }
  }
  return { starts: [...starts.values()], results: [...results.values()], summaries: [...starts.values()].map(start => results.get(start.subagentId)?.summary
    ?? { ...initialSubagent(start), status: 'interrupted', phase: undefined, error: '上次子任务未完整提交，原始记录已保留；不会自动重新委派。' }) };
}
