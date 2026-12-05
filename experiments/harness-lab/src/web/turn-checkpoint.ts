import type { Interaction, SessionSnapshot } from '../contracts';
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
  let snapshot = state.snapshot;
  if (!current) return snapshot;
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
  const localActive = current.active?.requestId;
  const localResult = current.lastResult?.requestId;
  const localFinishedLater = !!localResult && localResult !== requestId && current.turns?.some(turn => turn.requestId === requestId);
  if (state.status !== 'active' && (localActive && localActive !== requestId || localFinishedLater)) {
    const nextId = localActive ?? localResult;
    const compaction = snapshot.latestCompaction;
    return { ...current,
      messages: replaceTurnItems(current.messages, snapshot.messages, requestId, item => item.requestId, nextId),
      turns: replaceTurnItems(current.turns, snapshot.turns, requestId, item => item.requestId, nextId),
      interactions: replaceTurnItems(current.interactions, snapshot.interactions, requestId, item => item.requestId, nextId),
      fileOutputs: replaceTurnItems(current.fileOutputs, snapshot.fileOutputs, requestId, item => item.requestId, nextId),
      commandPolicies: replaceTurnItems(current.commandPolicies, snapshot.commandPolicies, requestId, item => item.requestId, nextId),
      subagents: replaceTurnItems(current.subagents, snapshot.subagents, requestId, item => item.parentRequestId, nextId),
      latestCompaction: compaction?.requestId === requestId && (!current.latestCompaction || current.latestCompaction.createdAt <= compaction.createdAt)
        ? compaction : current.latestCompaction };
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
