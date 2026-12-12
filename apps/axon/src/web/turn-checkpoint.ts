import type { Interaction, PublicMessage, SessionSnapshot } from '../contracts';
import type { TurnCheckpoint } from '../contracts/live-turn';

export function mergeInteraction(previous: Interaction | undefined, incoming: Interaction): Interaction {
  if (!previous) return incoming;
  if (previous.requestId !== incoming.requestId || previous.toolCallId !== incoming.toolCallId || previous.kind !== incoming.kind) return previous;
  if (previous.status !== 'pending' && previous.status !== incoming.status) return previous;
  if (previous.kind === 'confirmation' && incoming.kind === 'confirmation' && previous.execution && (!incoming.execution || (previous.execution !== 'unknown' && incoming.execution === 'unknown'))) return { ...incoming, execution: previous.execution };
  return incoming;
}

/** Replace the original request's slice in place, retaining later requests in order. */
function replaceTurnItems<T>(current: T[] | undefined, checkpoint: T[] | undefined, requestId: string,
  owner: (item: T) => string | undefined, nextRequestId?: string): T[] {
  const items = current ?? [];
  const pos = items.findIndex(item => owner(item) === requestId || nextRequestId !== undefined && owner(item) === nextRequestId);
  const next = items.filter(item => owner(item) !== requestId);
  next.splice(pos < 0 ? next.length : pos, 0, ...(checkpoint ?? []).filter(item => owner(item) === requestId));
  return next;
}

export function mergeTurnCheckpoint(current: SessionSnapshot | undefined, state: TurnCheckpoint): SessionSnapshot {
  const { requestId } = state;
  const view = state.scope === 'turn' ? state.turn : state.snapshot;
  if (state.scope === 'turn' && (!current || current.historyLeaf !== state.baseLeaf)) {
    throw new Error('本轮历史起点已变化。');
  }
  if (!current) {
    if (state.scope === 'turn') throw new Error('本地缺少完整历史。');
    return state.snapshot;
  }
  const localActive = current.active?.requestId;
  const localResult = current.lastResult?.requestId;
  const localFinishedLater = !!localResult && localResult !== requestId && current.turns?.some(turn => turn.requestId === requestId);
  const preserveLater = state.status !== 'active' && !!(localActive && localActive !== requestId || localFinishedLater);
  // A terminal GET for an older turn may complete after another tab starts its successor.
  // A full projection owns the earlier history, including data redacted since our last read.
  // Keep only the locally newer suffix when that GET predates the successor's completion.
  const localLatest = localActive ?? localResult;
  const fullIncludesLatestResult = preserveLater && state.scope !== 'turn' && localLatest !== undefined
    && state.snapshot.turns?.some(turn => turn.requestId === localLatest);
  let snapshot: SessionSnapshot;
  if (preserveLater && state.scope !== 'turn' && !fullIncludesLatestResult) {
    const later = new Set<string>();
    if (localLatest) later.add(localLatest);
    const turns = current.turns ?? [];
    const turnIndex = turns.findIndex(turn => turn.requestId === requestId);
    if (turnIndex >= 0) for (const turn of turns.slice(turnIndex + 1)) later.add(turn.requestId);
    const end = current.messages.findLastIndex(item => item.requestId === requestId);
    if (end >= 0) for (const item of current.messages.slice(end + 1)) if (item.requestId) later.add(item.requestId);

    function withLocalSuffix<T>(incoming: T[] | undefined, local: T[] | undefined, owner: (item: T) => string | undefined) {
      return [...(incoming ?? []).filter(item => !later.has(owner(item) ?? '')),
        ...(local ?? []).filter(item => later.has(owner(item) ?? ''))];
    }
    const redacted = new Map<string, PublicMessage>();
    for (const item of view.messages) {
      if (item.requestId && later.has(item.requestId) && item.toolCallId && (item.spatialResult === null || item.resourceResult === null || item.taskDiscovery === null)) {
        redacted.set(JSON.stringify([item.requestId, item.toolCallId]), item);
      }
    }
    const messages = withLocalSuffix(view.messages, current.messages, item => item.requestId)
      .map(item => item.toolCallId ? redacted.get(JSON.stringify([item.requestId, item.toolCallId])) ?? item : item);
    const optimistic = current.messages.find(item => item.id === 'sending-user' && !item.requestId);
    if (optimistic) messages.push(optimistic);
    snapshot = {...current, messages,
      turns: withLocalSuffix(view.turns, current.turns, item => item.requestId),
      interactions: withLocalSuffix(view.interactions, current.interactions, item => item.requestId),
      fileOutputs: withLocalSuffix(view.fileOutputs, current.fileOutputs, item => item.requestId),
      commandPolicies: withLocalSuffix(view.commandPolicies, current.commandPolicies, item => item.requestId),
      subagents: withLocalSuffix(view.subagents, current.subagents, item => item.parentRequestId),
      latestCompaction: current.latestCompaction?.requestId && later.has(current.latestCompaction.requestId)
        ? current.latestCompaction : view.latestCompaction };
  } else if (state.scope === 'turn') {
    const nextId = preserveLater ? localActive ?? localResult : undefined;
    const metadata = preserveLater ? current : {
      ...current, id: view.id, title: view.title, workspaceId: view.workspaceId, workItemId: view.workItemId,
      approvalMode: view.approvalMode ?? current.approvalMode,
      updatedAt: view.updatedAt, active: view.active, lastResult: view.lastResult, inputQueue: view.inputQueue, historyLeaf: state.historyLeaf,
    };
    // The optimistic first send has no requestId until admission. The checkpoint owns its user row.
    const messages = preserveLater ? current.messages : current.messages.filter(item => item.id !== 'sending-user');
    const compaction = view.latestCompaction;
    snapshot = { ...metadata,
      messages: replaceTurnItems(messages, view.messages, requestId, item => item.requestId, nextId),
      turns: replaceTurnItems(current.turns, view.turns, requestId, item => item.requestId, nextId),
      interactions: replaceTurnItems(current.interactions, view.interactions, requestId, item => item.requestId, nextId),
      fileOutputs: replaceTurnItems(current.fileOutputs, view.fileOutputs, requestId, item => item.requestId, nextId),
      commandPolicies: replaceTurnItems(current.commandPolicies, view.commandPolicies, requestId, item => item.requestId, nextId),
      subagents: replaceTurnItems(current.subagents, view.subagents, requestId, item => item.parentRequestId, nextId),
      latestCompaction: compaction?.requestId === requestId && (!current.latestCompaction || current.latestCompaction.createdAt <= compaction.createdAt)
        ? compaction : current.latestCompaction };
  } else snapshot = state.snapshot;
  // An acknowledged local answer may finish while a checkpoint GET is in flight.
  const resolved = current.interactions?.filter(item => item.requestId === requestId && item.status !== 'pending') ?? [];
  if (resolved.length) {
    const incoming = snapshot.interactions ?? [];
    const previous = new Map(resolved.map(item => [item.interactionId, item]));
    const interactions = incoming.map(item => {
      const known = previous.get(item.interactionId);
      previous.delete(item.interactionId);
      return mergeInteraction(known, item);
    });
    snapshot = { ...snapshot, interactions: [...interactions, ...previous.values()] };
  }
  if (state.status === 'active' && localActive && localActive !== requestId && !snapshot.turns?.some(turn => turn.requestId === localActive))
    throw new Error('会话已有更新的请求，正在核对。');
  let next = snapshot;
  if (current.active?.requestId === requestId && current.active.status === 'stopping' && snapshot.active?.requestId === requestId)
    next = { ...next, active: { ...snapshot.active, status: 'stopping' } };
  if (snapshot.inputQueue && current.inputQueue && current.inputQueue.requestId === snapshot.inputQueue.requestId && current.inputQueue.revision > snapshot.inputQueue.revision)
    next = { ...next, inputQueue: current.inputQueue };
  return next;
}
