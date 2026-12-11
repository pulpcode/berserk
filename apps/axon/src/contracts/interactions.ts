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
  schemaVersion: 1 | 2 | 3 | 4;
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
export interface ConfirmationInteraction extends InteractionBase {
  kind: 'confirmation';
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
  action: { title: string; description: string; command?: string; cwd?: string; parameters: Record<string, unknown>; commandReference?: { id: string; contentHash: string }; handoff?: HandoffConfirmation; authoring?: AuthoringConfirmation; mcp?: McpConfirmation };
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
  | { requestId: string; kind: 'confirmation'; decision: 'approve' | 'reject' };
