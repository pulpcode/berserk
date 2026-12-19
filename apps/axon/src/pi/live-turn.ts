import { encodeTurnFrame, type EncodedTurnFrame } from './turn-frame.js';
import { RequestError } from '../contracts/errors.js';
import { randomUUID } from 'node:crypto';
import type { CommandPolicyRecord, CompactionSummary, FileOutput, InputQueueState, InstructionUpdate, Interaction, PublicMessage, RequestResult, RequestState, SessionSnapshot, StreamEvent, SubagentSummary } from '../contracts/index.js';
import type { FullTurnCheckpoint, TurnFrame, TurnVersion } from '../contracts/live-turn.js';
import { appendBlockText, updateToolMessages } from '../contracts/turn-messages.js';

export function firstUserTitle(messages: PublicMessage[]) {
  const first = messages.find(message => message.role === 'user');
  return (first?.text || first?.selections?.quotes?.find(item => item.comment)?.comment)?.slice(0, 40);
}

type PublicEvent = Exclude<StreamEvent, {snapshot: SessionSnapshot}>;
export type TurnListener = (frame: TurnFrame, encoded: EncodedTurnFrame) => void;

/** Only public values published by this request participate in its versioned prefix. */
export class LiveTurn {
  private readonly epoch = randomUUID();
  private seq = 0;
  historyCompacted = false;
  private readonly listeners = new Set<TurnListener>();
  private messages: PublicMessage[];
  private active: RequestState;
  private queue?: InputQueueState;
  private compaction?: CompactionSummary;
  private changes: InstructionUpdate[] = [];
  private readonly files = new Map<string, FileOutput>();
  private readonly children = new Map<string, SubagentSummary>();
  private readonly interactions = new Map<string, Interaction>();
  private readonly policies = new Map<string, CommandPolicyRecord>();

  constructor(readonly sessionId: string, readonly requestId: string, text: string, readonly historyLeaf: string | null, latestCompaction?: CompactionSummary, queue?: InputQueueState) {
    this.messages = [{id: requestId + ':user', requestId, role: 'user', text}];
    this.active = {requestId, status: 'responding', phase: 'preparing'};
    this.compaction = latestCompaction;
    this.queue = queue;
  }

  version(): TurnVersion {
    return {sessionId: this.sessionId, requestId: this.requestId, epoch: this.epoch, seq: this.seq};
  }

  observe(listener: TurnListener) {
    if (this.listeners.size >= 32) throw new RequestError('TOO_MANY_OBSERVERS', '本轮观察连接过多，请稍后重试。', 429);
    const deliver: TurnListener = (frame, encoded) => listener(frame, encoded);
    this.listeners.add(deliver);
    return {ready: {type: 'ready', historyLeaf: this.historyLeaf, ...this.version()} as TurnFrame, close: () => { this.listeners.delete(deliver); }};
  }

  private send(frame: TurnFrame) {
    if (!this.listeners.size) return;
    const encoded = encodeTurnFrame(frame);
    for (const listener of this.listeners) {
      try { listener(frame, encoded); } catch { this.listeners.delete(listener); }
    }
  }

  checkpoint(history: SessionSnapshot): FullTurnCheckpoint {
    const messages = [...history.messages, ...this.messages];
    const snapshot: SessionSnapshot = {...history, title: firstUserTitle(messages) || history.title,
      messages, active: this.active, inputQueue: this.queue, lastResult: null, latestCompaction: this.compaction,
      subagents: [...(history.subagents ?? []), ...this.children.values()],
      fileOutputs: [...(history.fileOutputs ?? []), ...this.files.values()],
      commandPolicies: [...(history.commandPolicies ?? []), ...this.policies.values()],
      interactions: [...(history.interactions ?? []), ...this.interactions.values()]};
    return {...this.version(), scope: 'full', snapshot, status: 'active', instructionChanges: this.changes};
  }

  hasConfirmation(toolCallId: string) {
    return [...this.interactions.values()].some(item => item.kind === 'confirmation' && item.toolCallId === toolCallId);
  }

  publish(incoming: PublicEvent) {
    // Pi can continue mutating native values after callbacks. Keep public copies at publication.
    const event = structuredClone(incoming);
    switch (event.type) {
      case 'request.updated': this.active = event.active; break;
      case 'input.connectors':
        this.messages = this.messages.map((message, index) => index === 0 ? {...message, connectorRefs: event.connectorRefs} : message);
        break;
      case 'resources.loaded':
        this.messages = this.messages.map((message, index) => index === 0 ? {...message, selections: event.selections, attachments: event.attachments} : message);
        break;
      case 'text.delta':
        if (event.presentationId && event.blockId) this.messages = appendBlockText(this.messages, this.requestId, event.presentationId, event.blockId, event.delta);
        break;
      case 'assistant.updated': {
        const message = event.message;
        const index = this.messages.findIndex(item => item.role === 'assistant' && item.presentationId === message.presentationId);
        this.messages = index < 0 ? [...this.messages, message] : this.messages.map((item, i) => i === index ? message : item);
        break;
      }
      case 'ui.preview': case 'tool.started': case 'tool.updated': case 'tool.completed':
        this.messages = updateToolMessages(this.messages, event); break;
      case 'input.consumed':
        this.messages = [...this.messages, {id: event.submissionId, requestId: this.requestId, role: 'user', text: event.text}]; break;
      case 'input.queue': this.queue = event.queue; break;
      case 'files.output': this.files.set(event.file.downloadId, event.file); break;
      case 'subagent.updated': this.children.set(event.subagent.subagentId, event.subagent); break;
      case 'tool.evidence':
        if (event.commandPolicy) this.policies.set(event.toolCallId, event.commandPolicy);
        if (event.interaction) this.interactions.set(event.interaction.interactionId, event.interaction);
        break;
      case 'interaction.updated': this.interactions.set(event.interaction.interactionId, event.interaction); break;
      case 'context.compaction_started': this.historyCompacted = true; break;
      case 'context.compaction_completed': this.historyCompacted = true; this.compaction = event.compaction; break;
      case 'instructions.updated': this.changes = [...this.changes, event.change]; break;
    }
    this.seq++;
    this.send({type: 'event', ...this.version(), event});
  }

  finish(status: RequestResult['status'], onVersion: (version: TurnVersion) => void) {
    this.seq++;
    onVersion(this.version());
    this.send({type: 'settled', ...this.version(), status});
    this.listeners.clear();
  }
}
