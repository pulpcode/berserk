import type { QuoteReference, QuoteAnchor } from './quotes.js';
export type { QuoteReference, QuoteAnchor } from './quotes.js';
import type { McpCallEvidence } from './mcp.js';
import type { ConnectorReference } from './connectors.js';
export type * from './prompt-suggestions.js';
import type { AuthoringIntent, AuthoringReceipt } from './authoring.js';
import type { ExpertSummary, SessionExpert } from './capabilities.js';
export type * from './capabilities.js';
import type { TaskDiscovery } from './continuous.js';
import type { ResourceResult } from './resource-results.js';
import type { UiRenderArtifact } from './ui-render.js';
import type { ResultDatasetReceipt } from './result-dataset.js';
import type { SpatialResult } from './spatial.js';
import type { AnnotationResult } from './annotation-results.js';
import type { AnnotationContext, AnnotationSelection, LoadedAnnotationSelection } from './annotations.js';
import type { ContextRef, LoadedContextSelection } from './context.js';
import type { CommandPolicyRecord, Interaction } from './interactions.js';
export type * from './interactions.js';
import type { FileRef, FileOutput, ChatFileSelection } from './files.js';
export type * from './files.js';
export type * from './collaboration.js';
export type * from './network.js';
export interface SourceInfo { id: string; title: string; description: string; hash: string }
export interface PublicAssistantContent { id: string; type: 'text' | 'thinking'; text: string }
export interface PublicToolInput { path?: string; offset?: number; limit?: number; pattern?: string; command?: string }
export interface PublicToolDetails { mcp?: McpCallEvidence; authoringReceipt?: AuthoringReceipt; diff?: string; patch?: string; firstChangedLine?: number; truncated?: boolean; fullOutputPath?: string }
export interface PublicMessage {
  /** Stable presentation identity shared by live and persisted assistant blocks. */
  presentationId?: string;
  /** Delegations issued together in this assistant message, in their native order. */
  subagentToolCallIds?: string[];
  content?: PublicAssistantContent[];
  toolInput?: PublicToolInput;
  toolDetails?: PublicToolDetails;
  toolStatus?: 'running' | 'completed';
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  requestId?: string;
  toolName?: string;
  isError?: boolean;
  toolCallId?: string;
  /** UI-only notice for an interrupted call, not a persisted tool result. */
  resultMissing?: true;
  annotationResult?: AnnotationResult | null;
  spatialResult?: SpatialResult | null; resourceResult?: ResourceResult | null;
  resultDataset?: ResultDatasetReceipt;
  uiRender?: UiRenderArtifact;
  taskDiscovery?: TaskDiscovery | null;
  attachments?: FileRef[];
  selections?: LoadedComposerSelection;
  connectorRefs?: ConnectorReference[];
}
export interface SubagentArtifactRef {
  artifactId: string;
  name: string;
  path: string;
  size: number;
  hash: string;
  mimeType?: string;
  description?: string;
  kind: 'file' | 'full_output';
}
export interface SubagentSummary {
  subagentId: string;
  parentRequestId: string;
  toolCallId: string;
  role: string;
  description: string;
  task: string;
  status: 'running' | 'stopping' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  phase?: 'queued' | 'preparing' | 'generating' | 'tool' | 'compacting' | 'retrying';
  toolName?: string;
  result?: string;
  artifacts?: SubagentArtifactRef[];
  resultTruncated?: boolean;
  expertId?: string;
  revisionId?: string;
  error?: string;
  startedAt: string;
  completedAt?: string;
}
export interface RequestState {
  requestId: string;
  status: 'responding' | 'stopping';
  phase?: 'preparing' | 'generating' | 'tool' | 'compacting' | 'subagent' | 'waiting_answer' | 'waiting_confirmation';
  toolName?: string;
}
export interface RequestResult {
  requestId: string;
  /** interrupted is a read projection only; native terminal records keep their existing format. */
  status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  message?: string;
  instructionChanges?: InstructionUpdate[];
  instructionOutcomeUncertain?: boolean;
  compactionIds?: string[];
  compactions?: CompactionSummary[];
  usageSummary?: UsageSummary;
  subagentUsage?: UsageSummary;
}
/** Read-only evidence for presentation; absence of a final ID must not imply a final answer. */
export interface ConversationTurn {
  requestId: string;
  status: RequestResult['status'];
  finalMessageId?: string;
  startedAt?: string;
  completedAt?: string;
}
export interface SessionSummary { id: string; workspaceId: string; workItemId?: string; title: string; updatedAt: string }
export interface MessageFiles {
  attachments?: ChatFileSelection[];
  /** Legacy callers submit project uploads and file references separately. */
  uploadIds?: string[];
  fileRefs?: { path: string }[];
}
/** Host queue projection only; never appended to native conversation history. */
export interface BackgroundJobReservation { id: string; status: 'queued' | 'running'; revision: number }
export interface SessionActivity extends SessionSummary {
  /** Mutable expert fields for the explicitly viewed conversation only. */
  expertStatus?: Pick<SessionExpert, 'expertId' | 'revisionId' | 'currentRevisionId' | 'availability'>;
  backgroundJob?: BackgroundJobReservation;
  active: RequestState | null;
  lastResult: Pick<RequestResult, 'requestId' | 'status'> | null;
  recoveryWarning?: string;
  statusUpdatedAt: string;
}
/** Volatile receipts: acceptance is not native consumption or durable storage. */
export type InputMode = 'steer' | 'followUp';
export interface InputReceipt {
  submissionId: string; requestId: string; text: string; mode: InputMode;
  status: 'pending' | 'consumed' | 'returned' | 'deleted' | 'takenBack';
}
export interface InputQueueState {
  requestId?: string; revision: number; available: boolean; reason?: string; items: InputReceipt[];
}
export interface InputSubmission { submissionId: string; expectedRequestId: string; mode: InputMode; text: string }
export interface InputAction {
  actionId: string; expectedRequestId: string; pendingRevision: number;
  action: 'steer' | 'delete' | 'takeback' | 'undo';
}
export interface InputResult { receipt: InputReceipt | null; queue: InputQueueState }
export interface SessionSnapshot extends SessionSummary {
  isolatedFiles?: boolean;
  approvalMode: import('./interactions.js').SessionApprovalMode;
  historyLeaf?: string | null;
  expert?: SessionExpert;
  browserReadDisabled?: boolean;
  expertDefaultSource?: 'explicit' | 'task' | 'personal' | 'seat' | 'general';
  inputQueue?: InputQueueState;
  modelId?: string;
  backgroundJob?: BackgroundJobReservation;
  turns?: ConversationTurn[];
  interactions?: Interaction[];
  commandPolicies?: CommandPolicyRecord[];
  fileOutputs?: FileOutput[];
  subagents?: SubagentSummary[];
  latestCompaction?: CompactionSummary;
  messages: PublicMessage[];
  active: RequestState | null;
  lastResult: RequestResult | null;
  recoveryWarning?: string;
}
export * from './speech.js';
export interface AppInfo {
  intelOnly?: boolean;
  chatStreamReconnect?: boolean;
  testSeats?: Array<{ id: string; name: string }>;
  defaultSeatId?: string;
  files?: { enabled: boolean; maxFileBytes: number; maxAttachments: number; executionAvailable: boolean };
  speech?: import('./speech.js').SpeechCapability;
  model: string;
  configured: boolean;
  contextReady: boolean;
  limits: { agentRunTimeoutMs: number | null; httpIdleTimeoutMs: number; llmRequestTimeoutMs: number | null; maxOutputTokens: number | null };
}
export interface ModelParameters {
  contextWindow: number | null;
  maxOutputTokens: number | null;
  compactionReserveTokens: number | null;
  compactionKeepRecentTokens: number | null;
}
export type ModelThinkingMode = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ModelApi = 'openai-completions' | 'anthropic-messages';
/** Supported public Pi compatibility switches; validated according to the selected API. */
export interface ModelCompatibility {
  supportsStore?: boolean;
  supportsDeveloperRole?: boolean;
  supportsReasoningEffort?: boolean;
  supportsUsageInStreaming?: boolean;
  supportsFinishReason?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  requiresToolResultName?: boolean;
  requiresAssistantAfterToolResult?: boolean;
  requiresThinkingAsText?: boolean;
  requiresReasoningContentOnAssistantMessages?: boolean;
  thinkingFormat?: 'openai' | 'openrouter' | 'deepseek' | 'together' | 'baseten' | 'zai' | 'qwen' | 'chat-template' | 'qwen-chat-template' | 'string-thinking' | 'ant-ling';
  supportsStrictMode?: boolean;
  supportsLongCacheRetention?: boolean;
  supportsEagerToolInputStreaming?: boolean;
  supportsCacheControlOnTools?: boolean;
  supportsTemperature?: boolean;
  forceAdaptiveThinking?: boolean;
  allowEmptySignature?: boolean;
  supportsStrictTools?: boolean;
}
export interface ModelCapabilities {
  api?: ModelApi;
  input?: Array<'text' | 'image'>;
  thinkingLevels?: ModelThinkingMode[];
  defaultThinkingLevel?: ModelThinkingMode;
  thinkingLevelMap?: Partial<Record<ModelThinkingMode, string | null>>;
  compat?: ModelCompatibility;
}
export interface ModelPlatform {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  api: ModelApi;
  authMode?: 'apiKey' | 'none';
  httpConfirmed?: boolean;
  modelsPath?: string;
  configured: boolean;
  enabled: boolean;
  compat?: ModelCompatibility;
  version: string;
}
export interface ModelPlatformUpdate {
  name: string;
  provider: string;
  baseUrl: string;
  api: ModelApi;
  authMode?: 'apiKey' | 'none';
  httpConfirmed?: boolean;
  modelsPath?: string;
  apiKey?: string;
  enabled?: boolean;
  compat?: ModelCompatibility;
  expectedVersion: string;
}
export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  specSource?: 'directory' | 'pi' | 'preset';
}
export interface PlatformModelImport {
  expectedVersion: string;
  modelIds: string[];
  usageConfirmed?: boolean;
  enabled?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  modelSpecs?: Record<string, { contextWindow: number; maxOutputTokens: number }>;
}
export interface PlatformConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  httpStatus?: number;
  discoveredCount?: number;
  resolvedPath?: string;
  category?: 'policy' | 'dns' | 'tls' | 'timeout' | 'auth' | 'quota' | 'not_found' | 'unsupported' | 'network' | 'upstream';
  message: string;
}
export interface ModelSettings extends ModelParameters, ModelCapabilities {
  authMode?: 'apiKey' | 'none';
  thinkingMode?: ModelThinkingMode;
  thinkingSupported?: boolean;
  thinkingExplicit?: boolean;
  platformId?: string;
  platformName?: string;
  displayName?: string;
  enabled?: boolean;
  usageConfirmed?: boolean;
  available?: boolean;
  contextSource: 'preset' | 'explicit' | 'unknown';
  outputSource: 'preset' | 'explicit' | 'unknown';
  contextReady: boolean;
  provider: string;
  model: string;
  baseUrl: string;
  configured: boolean;
  version: string;
  source: 'environment' | 'local';
}
/** Safe selection metadata, available to every authenticated seat. */
export interface ModelChoice {
  id: string;
  provider: string;
  model: string;
  platformId?: string;
  platformName?: string;
  displayName?: string;
  available?: boolean;
  configured: boolean;
  contextReady: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}
export interface ModelChoices { defaultModelId: string; models: ModelChoice[] }
export interface ModelProfile extends ModelSettings { id: string }
export interface ModelCatalog { version: string; defaultModelId: string; models: ModelProfile[]; platforms?: ModelPlatform[] }
export const modelProfileIdPattern = /^(default|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
export type UserModelPreferenceChoice = { mode: 'system' } | { mode: 'model'; modelId: string };
export interface UserModelPreference { revision: number; choice: UserModelPreferenceChoice }
export interface UserModelPreferenceUpdate { expectedRevision: number; choice: UserModelPreferenceChoice }
export interface ModelSettingsUpdate extends Omit<ModelCapabilities, 'defaultThinkingLevel'> {
  thinkingMode?: ModelThinkingMode | null;
  defaultThinkingLevel?: ModelThinkingMode | null;
  platformId?: string;
  displayName?: string;
  enabled?: boolean;
  usageConfirmed?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  compactionReserveTokens?: number;
  compactionKeepRecentTokens?: number;
  provider?: string;
  model: string;
  baseUrl?: string;
  expectedVersion: string;
  apiKey?: string;
}
export const blockDeltaStream = { header: 'x-axon-chat-stream', value: 'block-deltas' } as const;

export type StreamEvent = {
  sessionId: string;
  requestId: string;
} & (
  | { type: 'response.started' }
  | { type: 'request.updated'; active: RequestState }
  | { type: 'input.queue'; queue: InputQueueState }
  | { type: 'input.connectors'; connectorRefs: ConnectorReference[] }
  | { type: 'input.consumed'; submissionId: string; text: string }
  | { type: 'context.compaction_started'; reason: CompactionReason }
  | { type: 'context.compaction_completed'; compaction: CompactionSummary }
  | { type: 'resources.loaded'; resources: WorkspaceResources; selections?: LoadedComposerSelection; attachments?: FileRef[] }
  | { type: 'instructions.updated'; change: InstructionUpdate }
  | ({ type: 'text.delta'; delta: string } & ({ presentationId: string; blockId: string } | { presentationId?: never; blockId?: never }))
  | { type: 'assistant.updated'; message: PublicMessage; preparingResultUi?: true }
  | { type: 'ui.preview'; toolCallId: string; uiRender: UiRenderArtifact | null }
  | { type: 'tool.started'; toolCallId: string; toolName: string; toolInput?: PublicToolInput }
  | { type: 'tool.updated'; toolCallId: string; toolName: string; text: string; toolDetails?: PublicToolDetails }
  | { type: 'tool.completed'; toolCallId: string; toolName: string; text: string; isError: boolean; toolInput?: PublicToolInput; toolDetails?: PublicToolDetails; annotationResult?: AnnotationResult | null; spatialResult?: SpatialResult | null; resourceResult?: ResourceResult | null; resultDataset?: ResultDatasetReceipt; uiRender?: UiRenderArtifact; taskDiscovery?: TaskDiscovery | null }
  | { type: 'interaction.updated'; interaction: Interaction }
  | { type: 'tool.evidence'; toolCallId: string; interaction?: Interaction; commandPolicy?: CommandPolicyRecord }
  | { type: 'subagent.updated'; subagent: SubagentSummary }
  | { type: 'files.output'; file: FileOutput }
  | { type: 'response.completed' | 'response.failed' | 'response.cancelled'; snapshot: SessionSnapshot }
);
export interface ApiError { error: { code: string; message: string } }

export interface Workspace { id: string; name: string; createdAt: string; taskSpaceId?: string; seatId?: string }
export interface WorkspaceList { defaultWorkspaceId: string; workspaces: Workspace[] }
export interface ActivityOverview extends WorkspaceList { sessions: SessionActivity[] }
export type InstructionFileId = 'common' | 'workspace';
export interface InstructionInfo { fileId: InstructionFileId; name: string; hash: string | null; editable: boolean }
export interface InstructionFile extends InstructionInfo { content: string }
export interface InstructionUpdate {
  fileId: 'workspace'; status: 'updated' | 'unchanged'; previousHash: string | null;
  hash: string; effectiveFrom: 'next_request';
}
export interface SkillInfo { id: string; name: string; description: string; version: string; hash: string; schemaVersion?: 2; revisionId?: string; packageDigest?: string; resourceRoot?: string; autoInvocationEligible?: boolean }
export interface SkillFile extends SkillInfo { content: string }
export interface AgentInfo { name: string; description: string; hash: string }
export interface DelegatableAgent extends ExpertSummary { agent: AgentInfo }
export interface ComposerSelection { quoteAnchors?: QuoteAnchor[]; quotes?: QuoteReference[]; connectorIds?: string[]; authoring?: AuthoringIntent; annotationRefs?: AnnotationSelection[]; contextRefs?: ContextRef[]; skill?: { id: string; hash: string; revisionId?: string; packageDigest?: string }; agent?: Pick<AgentInfo, 'name' | 'hash'>; agents?: Array<Pick<AgentInfo, 'name' | 'hash'>> }
export interface LoadedComposerSelection { quoteAnchors?: QuoteAnchor[]; quotes?: QuoteReference[]; annotationContext?: AnnotationContext; annotationRefs?: LoadedAnnotationSelection[]; context?: LoadedContextSelection; skill?: SkillFile; agent?: AgentInfo; agents?: AgentInfo[] }
export interface WorkspaceResources { workspaceId: string; instructions: InstructionInfo[]; sources: SourceInfo[]; skills: SkillInfo[] }
export type RequestResourcesRecord = { task?: {id:string;title:string;goal:string;visibility:'public'|'private'}; compactions?: CompactionSummary[]; usageSummary?: UsageSummary } & ({
  status: 'available'; requestId: string; workspaceId: string; instructions: InstructionFile[];
  schemaVersion?: 2 | 3; skills: SkillInfo[]; readSkills: SkillFile[]; editableFileIds: InstructionFileId[];
} | { status: 'unavailable'; requestId: string; message: string });

export type CompactionReason = 'threshold' | 'overflow' | 'unknown';
/** Actual provider usage, distinct from context-size estimates; null means unavailable. */
export interface TokenUsage { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number }
export interface UsageSummary {
  modelAttempts: number;
  replyAttempts: number;
  compactionAttempts: number;
  toolCalls: number;
  unknownUsageAttempts: number;
  actual: TokenUsage | null;
}
export interface CompactionSummary {
  id: string;
  createdAt: string;
  reason: CompactionReason;
  tokensBefore: number;
  tokensAfter: number | null;
  requestId?: string;
  model?: string;
  modelSettingsVersion?: string;
  usage?: TokenUsage | null;
}
export type * from './task-information.js';
export interface CompactionDetail extends CompactionSummary {
  sessionId: string;
  summary: string;
  firstKeptEntryId: string;
}
