import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ConfirmationPayload, EffectiveApprovalMode, InteractionOrigin } from '../contracts/interactions.js';

export type ToolRiskTier = 'R0_READ' | 'R1_WORKSPACE_WRITE' | 'R2_SANDBOX_GUARDED' | 'R3_BUSINESS_COMMIT';
export interface PolicyMeta { decision: 'allow' | 'ask' | 'deny'; ruleId: string; reason: string; version: string; sessionMatched?: boolean }
export interface ToolSafetyTraits {
  tier: (args: Record<string, unknown>) => ToolRiskTier;
  isReadOnly: (args: Record<string, unknown>) => boolean;
  isConcurrencySafe: (args: Record<string, unknown>) => boolean;
  isDestructive: (args: Record<string, unknown>) => boolean;
}
export interface SessionTrustSpec { key: string; fingerprint?: string; validate?: () => Promise<boolean> }
export interface GateEvalContext { mode: EffectiveApprovalMode; origin: InteractionOrigin }
export interface GuardedCall { toolCallId: string; args: Record<string, unknown>; rawArgs: unknown }
export type GateCheckOutcome =
  | { kind: 'allow'; policy?: PolicyMeta }
  | { kind: 'deny'; reason: string; policy?: PolicyMeta; terminate?: boolean }
  | { kind: 'recoverable_error'; reason: string }
  | { kind: 'ask'; policy: PolicyMeta; title: string; description: string; payload: ConfirmationPayload;
      allowSessionApproval: boolean; sessionTrustSpec?: SessionTrustSpec;
      onApproved?: (interactionId: string) => Promise<GateCheckOutcome | void> | GateCheckOutcome | void;
      onRejected?: () => void };
/** Native definition plus host-only metadata; Pi receives only definition. */
export interface GuardedTool extends ToolDefinition {
  definition: ToolDefinition;
  subjectKind?: ConfirmationPayload['type'];
  traits: ToolSafetyTraits;
  precheck?: (call: GuardedCall, ctx: GateEvalContext) => GateCheckOutcome | undefined;
  trust?: (call: GuardedCall) => Promise<SessionTrustSpec | undefined>;
  checkPermissions?: (call: GuardedCall, ctx: GateEvalContext, signal?: AbortSignal) => Promise<GateCheckOutcome>;
  afterExecute?: (call: { toolCallId: string; result: unknown; isError: boolean }) => { content?: unknown; details?: unknown; isError?: boolean } | undefined;
  dispose?: () => void;
}
export function safetyTraits(tier: ToolRiskTier): ToolSafetyTraits {
  return { tier: () => tier, isReadOnly: () => tier === 'R0_READ', isConcurrencySafe: () => tier === 'R0_READ', isDestructive: () => false };
}
export function guardedTool<T extends ToolDefinition>(definition: T, guard: Omit<GuardedTool, keyof ToolDefinition | 'definition'>): T & GuardedTool {
  return { ...definition, definition, ...guard };
}
export function isGuardedTool(tool: ToolDefinition): tool is GuardedTool { return 'definition' in tool && 'traits' in tool; }
export const approvalPolicy = (ruleId: string, reason: string): PolicyMeta => ({decision:'ask',ruleId,reason,version:'1'});
