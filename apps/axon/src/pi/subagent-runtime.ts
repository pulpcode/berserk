import { managementSkillKind } from '../authoring/management-skills.js';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Type } from 'typebox';
import { defineTool, SessionManager } from '@earendil-works/pi-coding-agent';
import type { ExpertRevision } from '../contracts/capabilities.js';
import { RequestError } from '../contracts/errors.js';
import type { SubagentSummary } from '../contracts/index.js';
import { SharedRequestSandboxScope } from '../execution/subagent-scope.js';
import type { FileService } from '../files/service.js';
import { checkDirectory, hashContent, stateError } from '../resources/files.js';
import { resolveSnapshotSkill, type ResourceSnapshot } from '../resources/service.js';
import type { LabConfig, SubagentLimits } from '../server/config.js';
import { emptyUsage } from './controlled-stream.js';
import { selectedChildInput } from './composer-input.js';
import { fileHistory, inputPath } from './file-history.js';
import type { Active, RecordState } from '../session/session-service.js';
import { RESULT_ENTRY } from './resource-tools.js';
import type { AgentRole } from './roles.js';
import { saveSubagentArtifact } from './subagent-artifacts.js';
import { addUsage, CHILD_ORIGIN, delegatedFilePath, initialSubagent, SUBAGENT_RESULT, SUBAGENT_RESULT_V2, SUBAGENT_START,
  SUBAGENT_START_V2, subagentResultText, type SubagentStart } from './subagent-history.js';

export interface DelegationInput { agent: string; task: string; context?: string; files?: string[]; skillId?: string }

export function childPrompt(task: string, context?: string) {
  return context ? task + '\n\n委派上下文：\n' + context : task;
}
export function inlineSubagentText(text: string, artifactId: string, limit: number) {
  const hint = '\n…完整正文已保存为候选产物 ' + artifactId + '，可用 subagent_artifact_promote 晋升到工作区后读取。';
  // The companion tool-result content also lists the artifact ID, including
  // when a very small inline budget cannot fit the complete reference.
  const suffix = [hint, '\n…见候选产物。', '…', '.'].find(value => Buffer.byteLength(value) <= limit)!;
  const bytes = Buffer.from(text);
  let end = Math.min(bytes.length, Math.max(0, limit - Buffer.byteLength(suffix)));
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString() + suffix;
}

interface Waiting { id: string; parent: string; admit: () => void }
interface Host {
  config: LabConfig;
  files: FileService;
  projectFiles?: FileService;
  watch: (record: RecordState) => void;
  check: () => void;
  accept: (child: RecordState, active: Active, expert: ExpertRevision) => () => void;
  tools: (role: AgentRole, expert: ExpertRevision) => string[];
  stop: (record: RecordState, active: Active, reason: NonNullable<Active['reason']>, message?: string) => void;
  execute: (child: RecordState, active: Active, text: string, role: AgentRole, retry: () => void) => Promise<void>;
}
async function createChildRecord(parent: RecordState, dataDir: string, id: string): Promise<RecordState> {
  let directory = parent.service?.directory ?? dataDir;
  for (const segment of ['subagents', parent.manager.getSessionId(), id]) {
    await checkDirectory(directory);
    directory = join(directory, segment);
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await checkDirectory(directory);
  }
  const manager = SessionManager.create(dataDir, directory);
  const file = manager.getSessionFile();
  if (!file) throw stateError();
  await writeFile(file, JSON.stringify(manager.getHeader()) + '\n', { flag: 'wx', mode: 0o600 });
  return { manager: SessionManager.open(file, directory), workspaceId: parent.workspaceId, seatId: parent.seatId, service: parent.service, result: null };
}

async function resolveInput(host: Host, parent: RecordState, owner: Active, snapshot: ResourceSnapshot, request: DelegationInput, signal: AbortSignal) {
  signal.throwIfAborted();
  const selected = selectedChildInput(owner.selections, owner.files ?? [], request.agent);
  let skill = selected?.skill;
  if (request.skillId) {
    const explicit = await resolveSnapshotSkill(snapshot, request.skillId);
    signal.throwIfAborted();
    if (explicit.autoInvocationEligible === false && owner.selections?.skill?.id !== explicit.id) throw new Error('所选技能必须由用户显式选择。');
    skill = explicit;
  }
  if ((request.files?.length ?? 0) > 10) throw new Error('一次委派最多指定 10 个文件。');
  if (!request.files?.length) return skill ? { skill, files: selected?.files ?? [] } : selected;
  if (parent.service) throw new Error('后台子任务仅接收已固定的附件。');
  const paths = new Set(request.files.map(delegatedFilePath));
  const files = new Map((selected?.files ?? []).map(file => [inputPath(file), file]));
  if (new Set([...files.keys(), ...paths]).size > host.files.maxAttachments) {
    throw new Error('本次委派的合并附件数量超过限制。');
  }
  const root = owner.approvalParent?.record ?? parent;
  const sessionId = root.manager.getSessionId();
  const sent = [...paths].some(path => path.startsWith('/inputs/'))
    ? [...fileHistory(root.manager.getBranch(), root.workspaceId, sessionId).inputs.values()].flat() : [];
  for (const path of paths) {
    let file;
    if (path.startsWith('/inputs/')) {
      file = sent.find(ref => inputPath(ref) === path);
      if (!file) throw new Error('当前对话没有该附件。');
      await host.files.verifySessionInput(root.workspaceId, sessionId, file, root.seatId);
    } else {
      const project = path.startsWith('/project/');
      const service = project ? host.projectFiles : host.files;
      if (!service) throw new Error('当前对话没有挂载项目目录。');
      const relative = path.slice(project ? '/project/'.length : '/workspace/'.length);
      [file] = await service.resolveInputs(parent.workspaceId, { fileRefs: [{path: relative}] }, parent.seatId);
      if (project) file.source = 'project';
    }
    signal.throwIfAborted();
    const pinned = files.get(path);
    if (pinned && (pinned.hash !== file.hash || pinned.size !== file.size)) throw new Error('用户选中的附件内容已变化，请重新选择该文件。');
    if (!pinned) files.set(path, file);
  }
  return { ...(skill ? { skill } : {}), files: [...files.values()] };
}

/** One instance belongs to a root request, including all nested calls and their waiters. */
export class SubagentRuntime {
  private submitted = 0;
  private seats = 0;
  private readonly holders = new Set<string>();
  private readonly loaned = new Set<string>();
  private readonly waiting: Waiting[] = [];
  private readonly pending = new Set<Promise<unknown>>();
  constructor(readonly limits: SubagentLimits) {}

  async drain() { await Promise.allSettled([...this.pending]); }

  private canAdmit(parent: string) {
    return this.seats < this.limits.maxConcurrentSubagents || (this.holders.has(parent) && !this.loaned.has(parent));
  }
  private acquire(id: string, parent: string, signal: AbortSignal) {
    return new Promise<() => void>((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = () => {
        const i = this.waiting.indexOf(waiter);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(signal.reason);
      };
      const waiter: Waiting = { id, parent, admit: () => {
        signal.removeEventListener('abort', cancel);
        // A parent waiting on nested calls can lend its seat to one child.
        const borrowed = this.holders.has(parent) && !this.loaned.has(parent);
        if (borrowed) this.loaned.add(parent); else this.seats++;
        this.holders.add(id);
        resolve(() => {
          this.holders.delete(id);
          if (borrowed) this.loaned.delete(parent); else this.seats--;
          const i = this.waiting.findIndex(w => this.canAdmit(w.parent));
          if (i >= 0) this.waiting.splice(i, 1)[0].admit();
        });
      } };
      if (this.canAdmit(parent)) waiter.admit();
      else { this.waiting.push(waiter); signal.addEventListener('abort', cancel, { once: true }); }
    });
  }

  run(host: Host, parent: RecordState, owner: Active, snapshot: ResourceSnapshot, toolCallId: string, request: DelegationInput,
    signal: AbortSignal | undefined, update: (summary: SubagentSummary) => void) {
    const operation = this.delegate(host, parent, owner, snapshot, toolCallId, request, signal, update);
    this.pending.add(operation);
    void operation.finally(() => this.pending.delete(operation)).catch(() => {});
    return operation;
  }

  private async delegate(host: Host, parent: RecordState, owner: Active, snapshot: ResourceSnapshot, toolCallId: string,
    request: DelegationInput, signal: AbortSignal | undefined, update: (summary: SubagentSummary) => void) {
    host.check();
    if (request.skillId && managementSkillKind(request.skillId)) {
      throw new RequestError('FORBIDDEN', '管理 Skill 仅限前台通用助手使用。', 403);
    }
    const role = owner.roles?.find(item => item.name === request.agent);
    const expert = owner.roleExperts?.get(request.agent);
    if (!role || !request.task.trim() || (!owner.background && !expert)) throw new Error('角色不存在或任务为空，请从本轮角色目录选择。');
    if (!expert && (request.context !== undefined || request.files !== undefined || request.skillId !== undefined)) {
      throw new Error('后台委派仅支持角色与任务正文。');
    }
    const depth = (owner.delegation?.depth ?? 0) + 1;
    const ancestors = owner.delegation?.ancestorExpertIds ?? (owner.expert ? [owner.expert.expertId] : []);
    if (depth > this.limits.maxDepth || expert && ancestors.includes(expert.expertId)) throw new Error('委派层级或专家循环超出限制。');
    if (this.submitted >= this.limits.maxSubagentsPerRequest) throw new Error('已达到本次请求的委派总数上限。');
    this.submitted++;
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const effectiveTools = expert ? host.tools(role, expert) : [...role.tools];
    const controller = new AbortController();
    const timeout = new AbortController();
    const parentRemaining = host.config.agentRunTimeoutMs ? owner.acceptedAt + host.config.agentRunTimeoutMs - Date.now() : Infinity;
    // The parent owns its deadline. A duplicate timer could fail just the child and start another parent model turn.
    const singleTimeout = this.limits.maxSubagentTimeoutMs;
    const timer = singleTimeout !== undefined && singleTimeout < parentRemaining ? setTimeout(() => timeout.abort(), singleTimeout) : undefined;
    const abort = AbortSignal.any([timeout.signal, owner.controller.signal, ...(signal ? [signal] : [])]);
    let summary: SubagentSummary = { subagentId: id, parentRequestId: owner.id, toolCallId, role: role.name, description: role.description,
      task: request.task, startedAt, status: 'running', phase: this.canAdmit(owner.id) ? 'preparing' : 'queued',
      ...(expert ? { expertId: expert.expertId, revisionId: expert.revisionId } : {}) };
    const publish = () => { (owner.subagents ??= new Map()).set(id, { ...summary }); update({ ...summary }); };
    const permit = this.acquire(id, owner.id, abort);
    void permit.catch(() => {}); // An abort can arrive while opening the evidence directory.
    let child: RecordState | undefined, active: Active | undefined;
    let disposal: Promise<void> | undefined;
    const disposeScope = () => disposal ??= Promise.resolve().then(() => active?.childScope?.dispose());
    let release: (() => void) | undefined;
    let fatal = false;
    const stopReason = () => timeout.signal.aborted || owner.reason === 'timeout' ? 'timeout' : owner.reason === 'failure' ? 'failure' : 'cancelled';
    const onAbort = () => {
      if (summary.status === 'running') { summary.status = 'stopping'; publish(); }
      if (child && active) host.stop(child, active, stopReason(), owner.failure);
    };
    abort.addEventListener('abort', onAbort, { once: true });
    publish();
    try {
      child = await createChildRecord(parent, host.config.dataDir, id);
      host.watch(child);
      let input: SubagentStart['input'];
      let setupError: unknown;
      try {
        // Hashing explicit files and loading packages are child work. Wait for a seat before either,
        // so cancelling queued calls does not fan out file helpers or package reads.
        if (request.skillId || request.files?.length) release = await permit;
        input = await resolveInput(host, parent, owner, snapshot, request, abort);
      } catch (error) { setupError = error; }
      const start: SubagentStart = { ...(input?.skill?.schemaVersion === 2 ? { schemaVersion: 2 as const } : {}),
        ...(input ? { input } : {}), requestId: owner.id, parentSessionId: parent.manager.getSessionId(), workspaceId: parent.workspaceId,
        childSessionId: child.manager.getSessionId(), subagentId: id, toolCallId, task: request.task, role,
        promptHash: hashContent(role.systemPrompt), effectiveTools, startedAt,
        ...(expert ? { depth, expertRef: {expertId: expert.expertId, revisionId: expert.revisionId}, expertDigest: expert.digest,
          maxInlineResultBytes: this.limits.maxInlineResultBytes, ...(request.context !== undefined ? { context: request.context } : {}),
          ...(request.skillId ? { skillId: request.skillId } : {}) } : {}) };
      child.manager.appendCustomEntry(CHILD_ORIGIN, start);
      parent.manager.appendCustomEntry(expert ? SUBAGENT_START_V2 : SUBAGENT_START, start);
      const artifacts: NonNullable<SubagentSummary['artifacts']> = [];
      const artifactOwner = { sessionId: owner.artifactOwner?.sessionId ?? parent.manager.getSessionId(), requestId: owner.id,
        subagentId: id, workspaceId: parent.workspaceId, seatId: parent.seatId };
      let inline: string | undefined;
      let turns = 0;
      const maxTurns = expert?.maxTurns ?? this.limits.maxTurnsPerSubagent;
      active = { model: owner.model, actorUserId: owner.actorUserId, parentCapabilityRequestId: owner.capabilityRequestId, expert,
        id, status: 'responding', phase: 'preparing', acceptedAt: owner.acceptedAt, background: owner.background, service: owner.service,
        parentView: owner.parentView ?? {manager: parent.manager, principal:owner.principal, annotationActor:owner.annotationActor},
        annotationActor: owner.annotationActor, sandbox: owner.sandbox, skillsDir: owner.skillsDir, activatedSkills: new Map(),
        skillActivationLocks: owner.skillActivationLocks ??= new Map(), files: input?.files, selections: input?.skill ? {skill: input.skill} : undefined,
        childScope: owner.sandbox && !owner.background ? new SharedRequestSandboxScope(owner.sandbox, id) : undefined,
        childArtifacts: artifacts, artifactOwner, effectiveTools, subagentRuntime: this,
        delegation: {depth, ancestorExpertIds: [...ancestors, ...(expert ? [expert.expertId] : [])]},
        beforeChildStream: () => { if (++turns > maxTurns) throw new RequestError('SUBAGENT_TURN_LIMIT', '子专家已达到模型轮数上限。'); },
        finalizeChildText: async text => {
          if (!expert || Buffer.byteLength(text) <= this.limits.maxInlineResultBytes) return;
          try {
            const ref = await saveSubagentArtifact(host.files, artifactOwner, {kind: 'full_output', text}, controller.signal);
            artifacts.push(ref); inline = inlineSubagentText(text, ref.artifactId, this.limits.maxInlineResultBytes);
          } catch (error) {
            if (!controller.signal.aborted && (!(error instanceof RequestError) || error.code === 'RESOURCE_STATE_INVALID')) fatal = true;
            throw error;
          }
        },
        compacting: false, compactions: [], compactionStartIds: new Set(), usage: emptyUsage(), controller, changes: [],
        onPhase: () => { if (!active || summary.status !== 'running') return;
          summary.phase = ['subagent', 'waiting_answer', 'waiting_confirmation'].includes(active.phase) ? 'generating' : active.phase as SubagentSummary['phase'];
          summary.toolName = active.toolName; publish();
        } };
      child.active = active;
      try {
        release ??= await permit;
        abort.throwIfAborted();
        host.check();
        if (setupError) throw setupError;
        if (expert) { active.capabilityRequestId = id; active.releaseCapability = host.accept(child, active, expert); }
        summary.phase = 'preparing'; publish();
        active.done = host.execute(child, active, childPrompt(request.task, request.context), { ...role, tools: effectiveTools }, () => {
          if (summary.status === 'running') { summary.phase = 'retrying'; delete summary.toolName; publish(); }
        });
        await active.done;
        if (child.persistenceFailed || fatal || !child.result) throw stateError();
      } catch (error) {
        if (child.persistenceFailed || fatal || error instanceof RequestError && error.code === 'RESOURCE_STATE_INVALID') throw error;
        if (active.done) throw error; // execute settles ordinary model/tool failures into RESULT_ENTRY itself.
        const cancelled = abort.aborted && stopReason() === 'cancelled';
        child.result = { requestId: id, status: cancelled ? 'cancelled' : 'failed',
          message: abort.aborted ? (cancelled ? '已停止。' : '本次子任务超时或已停止。') : error instanceof Error ? error.message : '子任务准备失败。',
          compactionIds: [], compactions: [], usageSummary: active.usage };
        child.manager.appendCustomEntry(RESULT_ENTRY, child.result);
      }
      // A parent receipt commits the completed operation. Clean up before that receipt so a
      // disposal error cannot produce a native error result beside a committed success.
      await disposeScope();
      addUsage(owner.subagentUsage ??= emptyUsage(), active.usage);
      const last = child.manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'assistant');
      const text = last?.type === 'message' && last.message.role === 'assistant' ? last.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
      const terminal = child.result!;
      const succeeded = terminal.status === 'succeeded';
      summary = { ...initialSubagent(start), status: terminal.status, completedAt: new Date().toISOString(),
        ...(expert ? { artifacts: succeeded ? artifacts : artifacts.filter(artifact => artifact.kind !== 'full_output') } : {}),
        ...(succeeded && inline !== undefined ? { resultTruncated: true } : {}),
        ...(succeeded ? {result: inline ?? text} : {error: terminal.message || '子任务失败，未得到完整结果。'}) };
      delete summary.phase;
      parent.manager.appendCustomEntry(expert ? SUBAGENT_RESULT_V2 : SUBAGENT_RESULT, { requestId: owner.id, subagentId: id, summary, usage: active.usage });
      publish();
      return { isError: summary.status !== 'succeeded', content: [{type:'text' as const, text: subagentResultText(summary)}], details: { subagent: summary } };
    } catch (error) {
      parent.persistenceFailed = true; parent.warning ||= '父子任务记录未完整提交，原文件已保留；请核对后新建会话。';
      host.stop(parent, owner, 'failure', parent.warning);
      summary = { ...summary, status: 'interrupted', phase: undefined, error: parent.warning }; publish();
      throw error;
    } finally {
      clearTimeout(timer);
      abort.removeEventListener('abort', onAbort);
      if (!release) {
        controller.abort();
        timeout.abort(); // Drop a waiter if evidence setup failed before acquire.
        release = await permit.catch(() => undefined);
      }
      // Earlier failures have already taken the parent through strict persistence recovery.
      try { await disposeScope(); } finally { release?.(); }
    }
  }
}

export function subagentTool(
  roles: string[],
  run: (id: string, input: DelegationInput, signal: AbortSignal | undefined,
    update: (child: SubagentSummary) => void) => ReturnType<SubagentRuntime['run']>,
) {
  return defineTool({
    name: 'subagent', label: '委派子任务', description: `将明确任务委派给独立上下文的专家。可用专家：${roles.join('、')}。可传入所需的上下文、文件与技能。files 相对路径从 /workspace 解析，已挂载的 /inputs、/project 文件请传绝对路径。`,
    parameters: Type.Object({ agent: Type.String({ minLength: 1 }), task: Type.String({ minLength: 1 }),
      context: Type.Optional(Type.String({ maxLength: 16000 })), files: Type.Optional(Type.Array(Type.String({minLength:1,maxLength:4096}), {maxItems:10})),
      skillId: Type.Optional(Type.String({minLength:1,maxLength:128})) }, { additionalProperties: false }), executionMode: 'parallel',
    execute: (toolCallId, params, signal, onUpdate) => run(toolCallId, params, signal,
      child => onUpdate?.({ content: [{ type: 'text', text: `${child.role}：${child.status}` }], details: { subagent: child } })),
  });
}
