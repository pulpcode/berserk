import { join } from 'node:path';
import type { BackgroundExecutor } from '../background/jobs/executor.js';
import type { BackgroundProfileSnapshot } from '../contracts/background.js';
import type { SessionSnapshot } from '../contracts/index.js';
import { RequestError } from '../contracts/errors.js';
import { hashContent } from '../resources/files.js';
import { loadControlledSkills, type ResourceSnapshot } from '../resources/service.js';
import { loadAgentRoles } from './roles.js';
import { SessionService } from '../session/session-service.js';
import { continuousToolNames } from './continuous-tools.js';

/** Freeze only controlled deployment resources; never read a seat's instructions or history. */
export async function snapshotBackgroundProfile(lab: SessionService, profile: BackgroundProfileSnapshot): Promise<BackgroundProfileSnapshot> {
  if (Buffer.byteLength(profile.instructions, 'utf8') > 16384) throw new RequestError('BACKGROUND_SNAPSHOT_INVALID', '服务指令不能超过 16 KiB。', 413);
  const roles = profile.agentIds.length ? await loadAgentRoles(lab.config.agentRolesDir) : [];
  const agents = profile.agentIds.map(id => {
    const role = roles.find(item => item.name === id);
    if (!role) throw new RequestError('ROLE_CONFIG_INVALID', '处理方案指定的 Agent 不存在。', 503);
    return structuredClone(role);
  });
  if (profile.skillIds.some(id => !lab.resources.controlledSkillIds.includes(id))) throw new RequestError('RESOURCE_NOT_FOUND', '当前版本未启用此后台 Skill。', 404);
  const skills = await loadControlledSkills(profile.skillIds);
  if (profile.contextScopeId && !lab.context) throw new RequestError('CONTEXT_UNAVAILABLE', '业务资料配置不可用，未启动综合查询。', 503);
  const contextScope = profile.contextScopeId ? lab.context!.scopeSnapshot(profile.contextScopeId) : undefined;
  if (!contextScope && profile.tools.some(tool => ['information_search','information_read','situation_query','task_search','task_read','information_record_task_assessment','spatial_analyze'].includes(tool))) throw new RequestError('CONTEXT_UNAVAILABLE', '查询方案须配置业务资料范围。', 503);
  return { ...structuredClone(profile), skills, agents, ...(contextScope ? {contextScope} : {}) };
}

function resources(profile: BackgroundProfileSnapshot, jobId: string, taskAssessmentRequired: boolean): ResourceSnapshot {
  if (profile.skills?.length !== profile.skillIds.length || profile.agents?.length !== profile.agentIds.length
    || profile.skills.some(skill => !profile.skillIds.includes(skill.id) || hashContent(skill.content) !== skill.hash)
    || profile.agents.some(agent => !profile.agentIds.includes(agent.name))) throw new RequestError('BACKGROUND_SNAPSHOT_INVALID', '处理方案资源快照缺失或损坏，未启动模型。', 409);
  const instructions = taskAssessmentRequired
    ? `${profile.instructions}\n本次处理必须先成功查询获准活动公共任务，再调用 information_record_task_assessment 保存完整判断并取得成功回执，才能完成。无关联也须记录理由；仅文字声称已记录不构成完成。`
    : profile.instructions;
  return { workspaceId: jobId, instructions: [
    { fileId: 'common', name: '服务指令（AGENTS.md）', content: '', hash: null, editable: false },
    { fileId: 'workspace', name: '预处理指令（AGENTS.md）', content: instructions, hash: hashContent(instructions), editable: false },
  ], sources: profile.resources.map(item => ({ ...item, description: item.title, hash: hashContent(item.content) })), skills: structuredClone(profile.skills) };
}

function verifiedResult(snapshot: SessionSnapshot): { snapshot: SessionSnapshot } {
  if (snapshot.recoveryWarning) throw new RequestError('BACKGROUND_RESULT_UNVERIFIED', '原生执行证据不完整，请核对历史及已有文件；不会自动重跑。', 409);
  return { snapshot };
}

/** The queue owns durable job state; this adapter only runs and reads the same native Pi machinery. */
export function createBackgroundExecutor(lab: SessionService): BackgroundExecutor {
  const running = new Map<string, () => void>();
  return {
    async execute(job, input) {
      if (!job.sessionId) throw new RequestError('BACKGROUND_SESSION_MISSING', '后台会话尚未登记。', 409);
      if (running.has(job.id)) throw new RequestError('SESSION_BUSY', '该作业正在执行。', 409);
      let cancelled = false;
      // Cancellation during asynchronous native preparation must not be lost.
      running.set(job.id, () => { cancelled = true; });
      try {
        if (job.kind === 'seat_analysis') {
          if (!job.seatId) throw new RequestError('BACKGROUND_ACTOR_MISSING', '后台分析缺少发起席位。', 409);
          const request = lab.start(job.sessionId, input.text, { ...input.selection, fileRefs: input.files.map(({ path }) => ({ path })) }, job.seatId,
            { background: true, jobId: job.id, requestId: job.requestId });
          running.set(job.id, () => {
            try { lab.cancel(job.sessionId!, job.requestId, job.seatId); }
            catch (error) { if (!(error instanceof RequestError) || error.code !== 'STALE_REQUEST') throw error; }
          });
          await request.run(input.onEvent);
          const current = lab.get(job.sessionId, job.seatId);
          return current.lastResult?.status === 'succeeded' ? verifiedResult(await lab.readSavedSession(job.sessionId, job.seatId)) : { snapshot: current };
        }
        if (!input.profile) throw new RequestError('BACKGROUND_PROFILE_MISSING', '后台处理方案快照缺失。', 409);
        const continuous = input.continuous;
        if (!continuous && input.profile.requireTaskAssessment && (!input.checkTaskAssessmentCompletion || !input.recordTaskAssessment
          || !['task_search', 'information_record_task_assessment'].every(tool => input.profile!.tools.includes(tool)))) throw new RequestError('TASK_ASSESSMENT_UNAVAILABLE', '任务判断完成检查不可用，未启动模型。', 503);
        if ((job.kind === 'continuous_analysis') !== Boolean(continuous)) throw new RequestError('CONTINUOUS_INPUT_INVALID', '持续研判批次与作业不一致。', 409);
        if (continuous && (continuous.batch.jobId !== job.id || continuous.stream.sessionId !== job.sessionId
          || continuous.batch.epochId !== continuous.stream.epochId || job.kind !== 'continuous_analysis'
          || job.streamEpochId !== continuous.stream.epochId || job.batchId !== continuous.batch.id)) throw new RequestError('CONTINUOUS_INPUT_INVALID', '持续研判批次与会话不一致。', 409);
        const tools = continuous ? [...new Set([...input.profile.tools.filter(tool => continuousToolNames.has(tool)), 'analysis_current_read', 'information_record_analysis_update', 'analysis_calculate', 'analysis_evidence_read', ...(input.readTaskCandidates ? ['analysis_task_candidates'] : []), 'read', 'ls', 'find'])]
          : input.profile.tools.filter(tool => tool !== 'information_suggest_recipients' || !!input.recordRecipientSuggestion);
        const prepared = await lab.startPreprocess({ jobId: job.id, sessionId: job.sessionId, requestId: job.requestId, directory: input.directory,
          text: input.text, files: input.files, resources: resources(input.profile, continuous?.stream.epochId ?? job.id, !continuous && input.profile.requireTaskAssessment === true), roles: continuous ? [] : input.profile.agents!, tools,
          ...(continuous ? {streamEpochId: continuous.stream.epochId, readAnalysisCurrent: input.readAnalysisCurrent, readTaskCandidates: input.readTaskCandidates, calculateAnalysis: input.calculateAnalysis, readAssessmentSource: input.readAssessmentSource, recordAnalysisUpdate: input.recordAnalysisUpdate, checkAnalysisCompletion: input.checkAnalysisCompletion} : {}),
          ...(!continuous && input.profile.taskAssessmentFormat ? {taskAssessmentFormat: input.profile.taskAssessmentFormat} : {}),
          ...(!continuous && input.profile.requireTaskAssessment ? {checkTaskAssessmentCompletion: input.checkTaskAssessmentCompletion} : {}),
          ...(input.profile.contextScope ? {contextPrincipal: {kind: 'service', profileId: input.profile.id, jobId: job.id, scope: input.profile.contextScope, scenarioInstanceId:job.scenarioInstanceId}} : {}),
          publish: input.publish, recordTaskAssessment: input.recordTaskAssessment, recordRecipientSuggestion: input.recordRecipientSuggestion });
        running.set(job.id, prepared.cancel);
        if (cancelled) prepared.cancel();
        await prepared.run(input.onEvent);
        const current = prepared.snapshot();
        return current.lastResult?.status === 'succeeded' ? verifiedResult(await lab.readPreprocess({ jobId: job.id, sessionId: job.sessionId, directory: input.directory,
          ...(continuous ? {streamEpochId: continuous.stream.epochId, requestId: job.requestId} : {}),
          ...(input.profile.contextScope ? {contextPrincipal:{kind:'service',profileId:input.profile.id,jobId:job.id,scope:input.profile.contextScope,scenarioInstanceId:job.scenarioInstanceId}} : {}) })) : { snapshot: current };
      }
      finally { running.delete(job.id); }
    },
    async read(job, profile) {
      if (!job.sessionId) return null;
      const captured=profile ?? job.ruleSnapshot?.profile;
      try {
        return job.kind === 'seat_analysis' ? lab.get(job.sessionId, job.seatId)
          : await lab.readPreprocess({ jobId: job.id, sessionId: job.sessionId,
            ...(captured?.contextScope ? {contextPrincipal:{kind:'service',profileId:captured.id,jobId:job.id,scope:captured.contextScope,scenarioInstanceId:job.scenarioInstanceId}} : {}),
            ...(job.kind === 'continuous_analysis' ? {streamEpochId: job.streamEpochId, requestId: job.requestId,
              directory: join(lab.config.dataDir, 'background', 'streams', job.streamEpochId, job.sessionId)}
              : {directory: join(lab.config.dataDir, 'background', 'jobs', job.id)}) });
      } catch (error) {
        if (error instanceof RequestError && error.code === 'SESSION_NOT_FOUND') return null;
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async cancel(job) { running.get(job.id)?.(); },
  };
}
