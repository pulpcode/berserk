import { mcpArgumentsDigest } from './mcp-history.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { stateError } from '../resources/files.js';
import { browserAudit, APPROVAL_MODE, COMMAND_POLICY as POLICY_ENTRY } from './interactions.js';
import type { ConfirmationInteraction, EffectiveApprovalMode, InteractionOrigin, NetworkTargetKind } from '../contracts/interactions.js';
import type { GateCheckOutcome, GuardedCall, GuardedTool, PolicyMeta, SessionTrustSpec } from './guarded-tools.js';

export { APPROVAL_MODE, POLICY_ENTRY };
export const PLAN_REMINDER = '当前处于「规划」只读模式，未执行写入或变更操作；请基于只读查询结果输出方案，待用户切换至自动审批或手动确认模式后再执行。';
/** FIFO presentation mutex only: it does not alter Pi tool scheduling. */
export class InteractionMutexQueue {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    let abort: (() => void) | undefined;
    try {
      await (signal ? Promise.race([previous, new Promise<never>((_resolve,reject) => {
        abort = () => reject(signal.reason ?? new Error('交互已取消。'));
        signal.addEventListener('abort',abort,{once:true});
      })]) : previous);
      signal?.throwIfAborted();
      return await operation();
    } finally {
      if (abort) signal?.removeEventListener('abort',abort);
      // A cancelled queued entry cannot release the next waiter ahead of its predecessor.
      void previous.then(release);
    }
  }
}
export class SessionApprovalStore {
  private readonly entries = new Map<string, string | undefined>();
  async matches(spec: SessionTrustSpec): Promise<boolean> {
    return this.entries.has(spec.key) && this.entries.get(spec.key) === spec.fingerprint && (!spec.validate || await spec.validate());
  }
  grant(spec: SessionTrustSpec): void { this.entries.set(spec.key,spec.fingerprint); }
  clear(): void { this.entries.clear(); }
}
export interface ApprovalReviewer { review(item: ConfirmationInteraction, signal?: AbortSignal): Promise<ConfirmationInteraction> }
export class WebHumanReviewer implements ApprovalReviewer {
  constructor(private readonly wait: ApprovalReviewer['review']) {}
  review(item: ConfirmationInteraction, signal?: AbortSignal) { return this.wait(item,signal); }
}
interface EngineOptions {
  mode: EffectiveApprovalMode; store: SessionApprovalStore; queue?: InteractionMutexQueue;
  reviewer: ApprovalReviewer; authorize: () => void;
}
export interface ApprovalInvocation {
  workspaceId: string; sessionId: string; requestId: string; seatId: string; origin: InteractionOrigin;
  authorize: () => void;
  record: (data: Record<string, unknown>, policy: PolicyMeta) => void;
}
export interface NetworkApprovalInput {
  toolCallId: string;
  toolName?: string;
  parameters: Record<string, unknown>;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  method: string;
  targetKind?: NetworkTargetKind;
  resolvedAddresses?: string[];
  denyRule?: { ruleId: string; reason: string };
  allowRule?: { ruleId: string; reason: string; skillId?: string };
  /** Optional per-tool-call trust store (used for managed browser parallel connections within one tool call). */
  callStore?: SessionApprovalStore;
}

export class ApprovalEngine {
  readonly queue: InteractionMutexQueue;
  constructor(readonly options: EngineOptions) { this.queue = options.queue ?? new InteractionMutexQueue(); }
  async evaluateNetworkEgress(input: NetworkApprovalInput, invocation: ApprovalInvocation, signal?: AbortSignal): Promise<{ allowed: boolean; statusCode: number; reason: string }> {
    const mode = this.options.mode;
    const toolName = input.toolName ?? 'bash';
    const parameters = structuredClone(input.parameters);
    const targetKind = input.targetKind ?? 'public';
    const local = targetKind !== 'public';
    const allowRule = local ? undefined : input.allowRule;
    const addresses = local ? [...new Set(input.resolvedAddresses)].sort() : [];
    const host = input.host.includes(':') ? `[${input.host}]` : input.host;
    const endpoint = `${input.protocol}://${host}:${input.port}`;
    const sessionKey = `network:${endpoint}`;
    const trust: SessionTrustSpec = { key: sessionKey, fingerprint: JSON.stringify([targetKind, addresses]) };
    const check = () => { signal?.throwIfAborted(); this.options.authorize(); invocation.authorize(); };
    const record = (policy: PolicyMeta) => {
      const clean: PolicyMeta = { decision: policy.decision, ruleId: policy.ruleId, reason: policy.reason, version: policy.version, ...(policy.sessionMatched ? { sessionMatched: true } : {}) };
      invocation.record({
        schemaVersion: 1, workspaceId: invocation.workspaceId, sessionId: invocation.sessionId, requestId: invocation.requestId, seatId: invocation.seatId,
        toolCallId: input.toolCallId, toolName, origin: invocation.origin, mode, subjectKind: 'network', parameters, policy: clean,
      }, clean);
    };
    check();
    if (input.denyRule) {
      record({ decision: 'deny', ruleId: input.denyRule.ruleId, reason: input.denyRule.reason, version: 'axon-net-v1' });
      return { allowed: false, statusCode: 403, reason: input.denyRule.reason };
    }
    if (local && (!addresses.length || mode === 'non_interactive')) {
      const reason = !addresses.length ? '缺少目标解析地址，已拒绝连接。' : `后台任务无法确认内网或回环连接，已拒绝访问 ${endpoint}。`;
      record({ decision: 'deny', ruleId: 'network.local_denied', reason, version: 'axon-net-v1' });
      return { allowed: false, statusCode: 403, reason };
    }
    if (mode === 'plan') {
      if (allowRule?.ruleId === 'network.allowed_domain' && ['GET', 'HEAD'].includes(input.method)) {
        record({ decision: 'allow', ruleId: allowRule.ruleId, reason: allowRule.reason, version: 'axon-net-v1' });
        return { allowed: true, statusCode: 200, reason: allowRule.reason };
      }
      record({ decision: 'deny', ruleId: 'mode.plan', reason: PLAN_REMINDER, version: 'axon-net-v1' });
      return { allowed: false, statusCode: 403, reason: PLAN_REMINDER };
    }
    if (allowRule && mode !== 'manual') {
      record({ decision: 'allow', ruleId: allowRule.ruleId, reason: allowRule.reason, version: 'axon-net-v1' });
      return { allowed: true, statusCode: 200, reason: allowRule.reason };
    }
    if (await this.options.store.matches(trust)) {
      check();
      record({ decision: 'allow', ruleId: 'session.trust', reason: `匹配本次会话已授权目标 ${endpoint}。`, version: 'axon-net-v1', sessionMatched: true });
      return { allowed: true, statusCode: 200, reason: '匹配本次会话授权。' };
    }
    if (input.callStore && await input.callStore.matches(trust)) {
      check();
      record({ decision: 'allow', ruleId: 'tool_call.trust', reason: `复用本次操作已批准目标 ${endpoint}。`, version: 'axon-net-v1' });
      return { allowed: true, statusCode: 200, reason: '复用本次操作已批准连接。' };
    }
    const scopeNote = local
      ? `会话授权仅适用于 ${endpoint} 及当前解析地址。`
      : `会话授权仅适用于 ${endpoint}。`;
    const askReason = toolName.startsWith('browser_')
      ? `网页加载同一目标通常会建立多条连接，建议选择「本次会话允许该目标」；${scopeNote}`
      : scopeNote;
    const askPolicy: PolicyMeta = {
      decision: 'ask', ruleId: local ? 'network.ask_local' : allowRule ? 'mode.manual' : 'network.ask_unknown',
      reason: askReason, version: 'axon-net-v1',
    };
    if (mode === 'non_interactive') {
      record(askPolicy);
      return { allowed: false, statusCode: 403, reason: `后台非交互模式无法等待人工确认，已拒绝连接 ${input.host}。` };
    }
    return await this.queue.run(async () => {
      check();
      if (await this.options.store.matches(trust)) {
        check();
        record({ decision: 'allow', ruleId: 'session.trust', reason: `匹配本次会话已授权目标 ${endpoint}。`, version: 'axon-net-v1', sessionMatched: true });
        return { allowed: true, statusCode: 200, reason: '匹配本次会话授权。' };
      }
      if (input.callStore && await input.callStore.matches(trust)) {
        check();
        record({ decision: 'allow', ruleId: 'tool_call.trust', reason: `复用本次操作已批准目标 ${endpoint}。`, version: 'axon-net-v1' });
        return { allowed: true, statusCode: 200, reason: '复用本次操作已批准连接。' };
      }
      check();
      record(askPolicy);
      const item: ConfirmationInteraction = {
        schemaVersion: 1, interactionId: randomUUID(), workspaceId: invocation.workspaceId, sessionId: invocation.sessionId,
        requestId: invocation.requestId, toolCallId: input.toolCallId, toolName, createdAt: new Date().toISOString(),
        kind: 'confirmation', status: 'pending', origin: invocation.origin, allowSessionApproval: true,
        action: {
          title: `${toolName === 'bash' ? '允许沙箱连接' : '允许托管浏览器连接'} ${host}:${input.port}`,
          description: input.protocol === 'http'
            ? 'HTTP 明文传输，请求内容和凭证可能被读取或篡改。'
            : '代理仅确认 HTTPS 隧道目标，无法检查隧道内的请求方法和路径。',
          parameters,
          payload: {
            type: 'network', host: input.host, port: input.port, protocol: input.protocol, targetKind, sessionKey,
            ...(local ? { resolvedAddresses: addresses } : {}),
            ...(allowRule?.skillId ? { skillId: allowRule.skillId } : {}),
          },
        },
        rule: { ruleId: askPolicy.ruleId, reason: askPolicy.reason, version: askPolicy.version },
      };
      const resolved = await this.options.reviewer.review(item, signal);
      check();
      if (resolved.status !== 'approved') {
        return { allowed: false, statusCode: 403, reason: resolved.feedback ? `用户拒绝访问 ${input.host}：${resolved.feedback}` : `用户拒绝访问 ${endpoint}。` };
      }
      if (resolved.approvedScope === 'session') this.options.store.grant(trust);
      else if (input.callStore) input.callStore.grant(trust);
      return { allowed: true, statusCode: 200, reason: '已批准连接。' };
    }, signal);
  }
  async evaluate(tool: GuardedTool, call: GuardedCall, invocation: ApprovalInvocation, signal?: AbortSignal): Promise<{block:true;reason:string;terminate?:boolean} | undefined> {
    const mode = this.options.mode;
    const ctx = {mode,origin:invocation.origin};
    const subject = tool.subjectKind ?? 'file';
    const parameters = structuredClone(call.args);
    const check = () => { signal?.throwIfAborted(); this.options.authorize(); invocation.authorize(); };
    const record = (input: PolicyMeta, subjectKind: string, extras: Record<string,unknown> = {}) => {
      const policy:PolicyMeta = {decision:input.decision,ruleId:input.ruleId,reason:input.reason,version:input.version,...(input.sessionMatched ? {sessionMatched:true} : {})};
      invocation.record({
      schemaVersion:1, workspaceId:invocation.workspaceId,sessionId:invocation.sessionId,requestId:invocation.requestId,seatId:invocation.seatId,
      toolCallId:call.toolCallId,toolName:tool.name,origin:invocation.origin,mode,subjectKind,parameters:subject==='browser'?browserAudit(parameters):parameters,...extras,policy,
    },policy);
    };
    check();
    const precheck = tool.precheck?.(call,ctx);
    if (precheck?.kind === 'deny' || precheck?.kind === 'recoverable_error') {
      record(precheck.kind === 'deny' && precheck.policy ? precheck.policy : {decision:'deny',ruleId:'guard.denied',reason:precheck.reason,version:'1'},subject);
      return {block:true,reason:precheck.reason,...(precheck.kind === 'deny' && precheck.terminate ? {terminate:true} : {})};
    }
    const tier = tool.traits.tier(parameters);
    if (mode === 'plan' && !tool.traits.isReadOnly(parameters)) {
      record({decision:'deny',ruleId:'mode.plan',reason:PLAN_REMINDER,version:'1'},subject);
      return {block:true,reason:PLAN_REMINDER};
    }
    if (tier === 'R0_READ' || (tier === 'R1_WORKSPACE_WRITE' && mode !== 'manual')) {
      record(precheck?.kind === 'allow' && precheck.policy ? precheck.policy : {decision:'allow',ruleId:'mode.ordinary',reason:'当前模式允许此操作。',version:'1'},subject);return;
    }
    const trust = !tool.traits.isDestructive(parameters) && tier !== 'R3_BUSINESS_COMMIT' ? await tool.trust?.(call) : undefined;
    if (trust && await this.options.store.matches(trust)) {
      check();record({decision:'allow',ruleId:'session.trust',reason:'匹配本次会话授权。',version:'1',sessionMatched:true},subject);return;
    }
    const outcome: GateCheckOutcome = await tool.checkPermissions?.(call,ctx,signal) ?? {kind:'ask',policy:{decision:'ask',ruleId:'mode.manual',reason:'当前模式要求确认此变更。',version:'1'},title:tool.label,description:'确认本次变更。',payload:{type:'file',operation:'annotation'},allowSessionApproval:false};
    try {check();} catch(error) {if(outcome.kind === 'ask') outcome.onRejected?.();throw error;}
    if (outcome.kind === 'recoverable_error') return {block:true,reason:outcome.reason};
    if (outcome.kind === 'deny') {record(outcome.policy ?? {decision:'deny',ruleId:'guard.denied',reason:outcome.reason,version:'1'},subject);return {block:true,reason:outcome.reason,terminate:outcome.terminate};}
    if (outcome.kind === 'allow') {record(outcome.policy ?? {decision:'allow',ruleId:'guard.allowed',reason:'工具检查通过。',version:'1'},subject);return;}
    record(outcome.policy,outcome.payload.type,outcome.payload.type === 'mcp' ? {source:(({argumentsDigest:_digest,...source}) => {void _digest;return source;})(outcome.payload.mcp),originalArgumentsDigest:mcpArgumentsDigest(call.rawArgs)} : {});
    if (mode === 'non_interactive') {outcome.onRejected?.();return {block:true,reason:`后台非交互模式无法等待人工确认，${tool.name === 'bash' ? '本次命令未执行' : '本次操作未执行'}：${outcome.policy.reason}`};}
    let settled = false;
    const discard = () => {if (!settled) {settled=true;outcome.onRejected?.();}};
    try { return await this.queue.run(async () => {
      check();
      const item: ConfirmationInteraction = {schemaVersion:1,interactionId:randomUUID(),workspaceId:invocation.workspaceId,sessionId:invocation.sessionId,requestId:invocation.requestId,
        toolCallId:call.toolCallId,toolName:tool.name,createdAt:new Date().toISOString(),kind:'confirmation',status:'pending',origin:invocation.origin,
        allowSessionApproval:outcome.allowSessionApproval && !!trust && !tool.traits.isDestructive(parameters) && tier !== 'R3_BUSINESS_COMMIT',
        action:{title:outcome.title,description:outcome.description,parameters:subject==='browser'?browserAudit(parameters):parameters,payload:outcome.payload},
        rule:{ruleId:outcome.policy.ruleId,reason:outcome.policy.reason,version:outcome.policy.version}};
      const resolved = await this.options.reviewer.review(item,signal);
      check();
      if (!isDeepStrictEqual(parameters,call.args)) throw new Error('批准后的操作参数发生变化。');
      if (resolved.status !== 'approved') {discard();return {block:true as const,reason:resolved.feedback ? `用户拒绝了本次操作，尚未执行。用户修改要求：${resolved.feedback}` : '用户拒绝了本次操作，尚未执行。请说明或调整方案。'};}
      const approved = await outcome.onApproved?.(item.interactionId);
      if (approved?.kind === 'deny' || approved?.kind === 'recoverable_error') return {block:true as const,reason:approved.reason};
      check();
      settled = true;
      if (resolved.approvedScope === 'session' && item.allowSessionApproval && trust) this.options.store.grant(trust);
      return undefined;
    },signal); } finally {discard();}
  }
}

export function selectedApprovalMode(entries: import('@earendil-works/pi-coding-agent').SessionEntry[], workspaceId: string, sessionId: string): import('../contracts/interactions.js').SessionApprovalMode {
  let mode: import('../contracts/interactions.js').SessionApprovalMode = 'auto';
  for (const entry of entries) if (entry.type === 'custom' && entry.customType === APPROVAL_MODE) {
    const data = entry.data as {schemaVersion?:unknown;workspaceId?:unknown;sessionId?:unknown;mode?:unknown;updatedAt?:unknown};
    if (data?.schemaVersion !== 1 || data.workspaceId !== workspaceId || data.sessionId !== sessionId || !['plan','auto','manual'].includes(String(data.mode)) || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt))) throw stateError();
    mode = data.mode as typeof mode;
  }
  return mode;
}
