import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
  type AgentSession, type AgentSessionEvent, type ModelRuntime, type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { StreamEvent } from '../contracts/index.js';
import type { UiRenderArtifact } from '../contracts/ui-render.js';
import type { RequestUiRender } from './ui-render-tool.js';
import { assistantBlockId, assistantProjection } from './chat-projection.js';
import { RequestError } from '../contracts/errors.js';
import { checkDirectory, stateError } from '../resources/files.js';
import type { LabConfig } from '../server/config.js';
import { openStrictSession } from './compaction-history.js';
import { nativeThinkingLevel } from './model-runtime.js';

export type { AgentSession, ModelRuntime, ToolDefinition };
export type NativeHistory = SessionManager;
export type PiSessionResources = Pick<ConstructorParameters<typeof DefaultResourceLoader>[0],
  'systemPrompt' | 'extensionFactories' | 'agentsFilesOverride' | 'appendSystemPrompt' | 'appendSystemPromptOverride'>;

export async function sessionFiles(directory: string, sessionId?: string): Promise<string[]> {
  const suffix = sessionId ? `_${sessionId}.jsonl` : '.jsonl';
  return (await readdir(directory)).filter(name => name.endsWith(suffix));
}

export function copySessionHistory(dataDir: string, history: SessionManager): SessionManager {
  return SessionManager.inMemory(dataDir, undefined, structuredClone([history.getHeader()!, ...history.getEntries()]));
}

export async function prepareNativeSession(dataDir: string, directory: string, sessionId?: string, continuation = false): Promise<SessionManager> {
  await mkdir(directory, { recursive: true, mode: 0o700 }); await checkDirectory(directory);
  if (sessionId) {
    const matches = await sessionFiles(directory, sessionId);
    if (matches.length > 1) throw stateError();
    if (matches.length) {
      const path = join(directory, matches[0]); if (!(await lstat(path)).isFile()) throw stateError();
      const existing = await openStrictSession(path, directory);
      if (existing.getSessionId() !== sessionId || (!continuation && existing.getEntries().length)) throw new RequestError('SESSION_BUSY', '该执行会话已有历史，不会自动重新运行。', 409);
      return existing;
    }
  }
  const manager = SessionManager.create(dataDir, directory, sessionId ? { id: sessionId } : undefined);
  const file = manager.getSessionFile(); if (!file) throw stateError();
  await writeFile(file, `${JSON.stringify(manager.getHeader())}\n`, { flag: 'wx', mode: 0o600 });
  return SessionManager.open(file, directory);
}

export async function openPiSession({
  config, runtime, resources, agentDir, history, customTools, extensionToolNames, trial, background, signal,
}: {
  config: LabConfig;
  runtime: ModelRuntime;
  resources: PiSessionResources;
  agentDir: string;
  history: SessionManager;
  customTools: ToolDefinition[];
  extensionToolNames: string[];
  trial: boolean;
  background: boolean;
  signal: AbortSignal;
}): Promise<AgentSession> {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: config.compactionReserveTokens!, keepRecentTokens: config.compactionKeepRecentTokens! },
    retry: { enabled: !trial, maxRetries: 3, baseDelayMs: 2000, provider: { maxRetries: 0, ...(config.llmRequestTimeoutMs ? { timeoutMs: config.llmRequestTimeoutMs } : {}) } },
    httpIdleTimeoutMs: config.httpIdleTimeoutMs,
    enableAnalytics: false, enableInstallTelemetry: false,
  });
  const model = runtime.getModel(config.provider, config.model);
  if (!model) throw new RequestError('MODEL_UNAVAILABLE', '模型不可用，请检查服务端配置。', 503);
  const loader = new DefaultResourceLoader({
    cwd: '/workspace', agentDir, settingsManager, ...resources,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  // Connector discovery contributes request-local guidance before Pi builds its native system prompt.
  await loader.reload();
  if (loader.getExtensions().errors.length) throw new RequestError('EXTENSION_LOAD_FAILED', '人工交互扩展加载失败，已停止准备。', 503);
  signal.throwIfAborted();
  const { session } = await createAgentSession({
    cwd: '/workspace', agentDir, modelRuntime: runtime, model, thinkingLevel: nativeThinkingLevel(config),
    sessionManager: history, settingsManager, resourceLoader: loader,
    noTools: 'builtin', tools: [...customTools.map(tool => tool.name), ...extensionToolNames], customTools,
  });
  if (extensionToolNames.some(name => !session.getActiveToolNames().includes(name))) {
    session.dispose(); throw new RequestError('EXTENSION_LOAD_FAILED', '人工交互扩展未正确注册，已停止准备。', 503);
  }
  session.agent.toolExecution = background ? 'sequential' : 'parallel';
  return session;
}

export function createAssistantEventProjector(
  base: { sessionId: string; requestId: string },
  blockDeltas: boolean | undefined,
  uiRender: RequestUiRender | undefined,
  publishPreview: (toolCallId: string, artifact: UiRenderArtifact | null) => void,
  emit: (event: StreamEvent) => void,
  onText: () => void,
) {
  let streamAssistantOrdinal = -1;
  // Track opened native blocks and the number of text code units sent from each.
  const deliveredBlocks = blockDeltas ? new Map<number, number>() : undefined;
  let announcedResultUi = false;
  return (event: Extract<AgentSessionEvent, { type: 'message_start' | 'message_update' | 'message_end' }>) => {
    if (event.type === 'message_start' && event.message.role === 'assistant') {
      streamAssistantOrdinal++;
      deliveredBlocks?.clear();
      uiRender?.reset(publishPreview);
    } else if ((event.type === 'message_update' || event.type === 'message_end') && event.message.role === 'assistant') {
      const presentationId = `${base.requestId}:assistant:${streamAssistantOrdinal}`;
      if (deliveredBlocks && event.type === 'message_update' && 'contentIndex' in event.assistantMessageEvent) {
        const index = event.assistantMessageEvent.contentIndex;
        if (!deliveredBlocks.has(index)) deliveredBlocks.set(index, 0);
      }
      let preparingResultUi: true | undefined;
      if (uiRender && event.type === 'message_update' &&
        (event.assistantMessageEvent.type === 'toolcall_start' || event.assistantMessageEvent.type === 'toolcall_delta' || event.assistantMessageEvent.type === 'toolcall_end')) {
        const update = event.assistantMessageEvent;
        const block = update.partial.content[update.contentIndex];
        if (block?.type === 'toolCall') {
          if (!announcedResultUi && block.name === 'ui_render') {
            preparingResultUi = true;
            announcedResultUi = true;
          }
          uiRender.preview(update.contentIndex, block, update.type === 'toolcall_delta' ? update.delta : '', publishPreview);
        }
      }
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        onText();
        const { contentIndex, delta } = event.assistantMessageEvent;
        if (deliveredBlocks) {
          deliveredBlocks.set(contentIndex, (deliveredBlocks.get(contentIndex) ?? 0) + delta.length);
          emit({ ...base, type: 'text.delta', delta, presentationId, blockId: assistantBlockId(presentationId, contentIndex) });
          return;
        }
        emit({ ...base, type: 'text.delta', delta });
      }
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_end') {
        const { contentIndex, content } = event.assistantMessageEvent;
        deliveredBlocks?.set(contentIndex, content.length);
      }
      const projected = assistantProjection(event.message.content, presentationId, event.type === 'message_update' ? deliveredBlocks : undefined);
      emit({ ...base, type: 'assistant.updated', preparingResultUi, message: { id: projected.presentationId!, requestId: base.requestId, role: 'assistant', ...projected } });
    }
  };
}
