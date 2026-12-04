import { isDeepStrictEqual } from 'node:util';
import { defineTool, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { isUiRenderArtifact, type UiRenderArtifact, type UiRenderEvidence } from '../contracts/ui-render.js';
import { prepareUiRenderArguments, uiRenderDescription, uiRenderSchema, validateUiRender } from '../presentation/ui-catalog.js';
import { hashContent } from '../resources/files.js';
import { extractBashDataset } from './result-dataset-receipt.js';
import { RESOURCE_ENTRY, RESULT_ENTRY } from './resource-tools.js';
import { UiArgumentStream } from './ui-render-preview.js';

type Scope = { sessionId: string; requestId: string; toolCallId: string };
type Publish = (toolCallId: string, ui: UiRenderArtifact | null) => void;
type CallStream = { stream: UiArgumentStream; prefix?: unknown; shown?: UiRenderArtifact };

function receiptText(artifact: UiRenderArtifact) {
  const guidance = artifact.components.some(component => 'resultRef' in component)
    ? '正文用固定版本、纳入条件和证据缺口说明统计范围。不要重复列出条目总数、各类别小计或资源名单。'
    : '正文只补充独立结论、口径与限制。';
  return `已展示「${artifact.title || '结果展示'}」（${artifact.components.length} 个组件）。${guidance}`;
}

function digest(scope: Scope, args: unknown, artifact: UiRenderArtifact, text: string) {
  return hashContent(JSON.stringify([scope.sessionId, scope.requestId, scope.toolCallId, args, artifact, text]));
}

/** Read only the original successful native call paired with this execution. */
export function extractUiRender(details: unknown, isError: boolean, text: string, args: unknown, scope: Scope) {
  if (isError || !args || !details || typeof details !== 'object' || !('uiRender' in details) || !('uiRenderDigest' in details)) return;
  const artifact = details.uiRender;
  if (isUiRenderArtifact(artifact) && details.uiRenderDigest === digest(scope, args, artifact, text)) return artifact;
}

/** Bash references belong to one request, even if another request in this session has the same rows. */
export function resolveUiDataset(entries: SessionEntry[], sessionId: string, requestId: string, resultRef: string) {
  const calls = new Set<string>();
  let inRequest = false;
  for (const entry of entries) {
    if (entry.type === 'custom' && entry.customType === RESOURCE_ENTRY) {
      inRequest = (entry.data as { requestId?: string }).requestId === requestId;
      calls.clear();
    }
    if (entry.type === 'custom' && entry.customType === RESULT_ENTRY) inRequest = false;
    if (!inRequest || entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant') {
      for (const call of message.content) {
        if (call.type === 'toolCall' && call.name === 'bash' && typeof call.arguments?.command === 'string') calls.add(call.id);
      }
    } else if (message.role === 'toolResult' && message.toolName === 'bash' && calls.delete(message.toolCallId)) {
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
      const receipt = extractBashDataset(message.details, message.isError, text, { sessionId, requestId, toolCallId: message.toolCallId });
      if (receipt?.resultRef === resultRef) return receipt.dataset;
    }
  }
}

/** One foreground request; provisional views live only for the native call that generated them. */
export class RequestUiRender {
  private calls = new Map<string, CallStream>();
  private unidentified = new Map<number, CallStream>();

  constructor(
    private scope: Omit<Scope, 'toolCallId'>,
    private authorize: () => void,
    private evidence: UiRenderEvidence,
  ) {}

  preview(index: number, { id, name }: { id: string; name: string }, delta: string, publish: Publish) {
    // Some providers initially identify the block only by contentIndex. Never publish it until Pi supplies the tool and call ID.
    const pending = this.unidentified.get(index);
    if (name && name !== 'ui_render') { this.unidentified.delete(index); return; }
    if (!delta && !pending) return;
    const call: CallStream = this.calls.get(id) ?? pending ?? { stream: new UiArgumentStream() };
    const prefix = call.stream.push(delta);
    if (prefix !== undefined) call.prefix = prefix;
    if (!id || !name) { this.unidentified.set(index, call); return; }
    this.unidentified.delete(index);
    this.calls.set(id, call);
    if (call.prefix === undefined) return;
    const candidate = call.prefix;
    delete call.prefix;
    let next: UiRenderArtifact | undefined;
    try {
      this.authorize();
      const checked = validateUiRender(candidate, this.evidence, true);
      if (checked.ok && checked.artifact.components.length) next = checked.artifact;
    } catch { /* A preview with unavailable authority is withdrawn. */ }
    if (isDeepStrictEqual(next, call.shown)) return;
    call.shown = next;
    publish(id, next ?? null);
  }

  forget(id: string) { this.calls.delete(id); }

  reset(publish: Publish) {
    for (const [id, call] of this.calls) if (call.shown) publish(id, null);
    this.calls.clear();
    this.unidentified.clear();
  }

  tool() {
    return defineTool({
      name: 'ui_render', label: '展示图表与明细', description: uiRenderDescription, parameters: uiRenderSchema,
      prepareArguments: prepareUiRenderArguments, executionMode: 'sequential',
      execute: async (toolCallId, args, signal) => {
        signal?.throwIfAborted();
        this.authorize();
        const stream = this.calls.get(toolCallId)?.stream;
        if (stream && !isDeepStrictEqual(stream.complete(), args)) {
          throw new Error(JSON.stringify({ ok: false, errors: ['工具参数必须是一个完整的 JSON 对象（最多 1 MiB）。请检查组件边界并重新调用 ui_render。'] }));
        }
        const result = validateUiRender(args, this.evidence);
        if (!result.ok) throw new Error(JSON.stringify({ ok: false, errors: result.errors }));
        const text = receiptText(result.artifact);
        return {
          content: [{ type: 'text', text }],
          details: { uiRender: result.artifact, uiRenderDigest: digest({ ...this.scope, toolCallId }, args, result.artifact, text) },
        };
      },
    });
  }
}
