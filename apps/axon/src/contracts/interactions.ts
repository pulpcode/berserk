import type { AuthoringConfirmation } from './authoring.js';
import type { HandoffConfirmation } from './collaboration.js';
import type { McpConfirmation } from './mcp.js';
export interface InteractionQuestion {
  id: string;
  prompt: string;
  options?: { id: string; label: string; description?: string }[];
  multiSelect?: boolean;
}
export type InteractionAnswer = { questionId: string; skipped: true } | { questionId: string; optionIds: string[] } | { questionId: string; text: string };
interface InteractionBase {
  schemaVersion: 1;
  interactionId: string;
  workspaceId: string;
  sessionId: string;
  requestId: string;
  toolCallId: string;
  toolName: string;
  createdAt: string;
  resolvedAt?: string;
  reason?: string;
}
export interface QuestionInteraction extends InteractionBase {
  schemaVersion: 1;
  kind: 'question';
  questions: InteractionQuestion[];
  status: 'pending' | 'answered' | 'skipped' | 'cancelled' | 'expired';
  answers?: InteractionAnswer[];
}
export type SessionApprovalMode = 'plan' | 'auto' | 'manual';
export type EffectiveApprovalMode = SessionApprovalMode | 'non_interactive';
export interface InteractionOrigin {
  kind: 'main' | 'subagent';
  subagentId?: string;
  roleName?: string;
  displayName?: string;
  taskSummary?: string;
}
export type NetworkTargetKind = 'public' | 'private' | 'loopback';
export type ConfirmationPayload =
  | { type: 'browser' }
  | { type: 'bash'; command: string; cwd: string; destructive: boolean; writeTargets?: string[]; sessionKey?: string }
  | { type: 'file'; operation: 'write' | 'edit' | 'annotation'; path?: string; sensitiveReason?: string }
  | { type: 'network'; host: string; port: number; protocol: 'http' | 'https'; targetKind?: NetworkTargetKind; resolvedAddresses?: string[]; skillId?: string; sessionKey: string }
  | { type: 'handoff'; handoff: HandoffConfirmation }
  | { type: 'command'; commandReference: { id: string; contentHash: string } }
  | { type: 'authoring'; authoring: AuthoringConfirmation }
  | { type: 'mcp'; mcp: McpConfirmation }
  | { type: 'demo'; content: string };
export interface ConfirmationInteraction extends InteractionBase {
  kind: 'confirmation';
  origin: InteractionOrigin;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
  allowSessionApproval: boolean;
  approvedScope?: 'once' | 'session';
  feedback?: string;
  action: { title: string; description: string; parameters: Record<string, unknown>; payload: ConfirmationPayload };
  rule: { ruleId: string; reason: string; version: string };
  /** Derived from the native tool result, never from approval alone. */
  execution?: 'succeeded' | 'failed' | 'unknown' | 'not_started';
}
export type Interaction = QuestionInteraction | ConfirmationInteraction;
/** Read-only projection of existing native Bash policy and execution evidence. */
export interface CommandPolicyRecord {
  requestId: string;
  toolCallId: string;
  command: string;
  cwd: string;
  policy: { decision: 'allow' | 'ask' | 'deny'; ruleId: string; reason: string; version: string };
  execution: 'succeeded' | 'failed' | 'unknown' | 'not_started';
}
export type InteractionResponse =
  | { requestId: string; kind: 'question'; action: 'answer'; answers: InteractionAnswer[] }
  | { requestId: string; kind: 'question'; action: 'skip' }
  | { requestId: string; kind: 'confirmation'; decision: 'approve' | 'approve_session' }
  | { requestId: string; kind: 'confirmation'; decision: 'reject'; feedback?: string };
