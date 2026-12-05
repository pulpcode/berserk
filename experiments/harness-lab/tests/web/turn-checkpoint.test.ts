import { expect, it } from 'vitest';
import type { Interaction, PublicMessage, SessionSnapshot } from '../../src/contracts';
import { mergeTurnCheckpoint } from '../../src/web/turn-checkpoint';

const message = (id: string, text: string): PublicMessage => ({ id, requestId: id, role: 'assistant', text });
const pending: Interaction = { schemaVersion: 1, interactionId: 'q', requestId: 'a', sessionId: 'session', workspaceId: 'w',
  toolCallId: 'ask', toolName: 'ask', createdAt: '', kind: 'question', status: 'pending', questions: [] };
const current: SessionSnapshot = { id: 'session', title: 'current', workspaceId: 'w', updatedAt: '', active: { requestId: 'b', status: 'stopping' },
  lastResult: null, messages: [message('a', 'partial'), message('b', 'latest')], interactions: [pending] };

it('reconciles an older terminal including resolved interactions, retaining a newer active request and its text', () => {
  const snapshot: SessionSnapshot = { ...current, title: 'old', active: null, lastResult: { status: 'cancelled', requestId: 'a' },
    turns: [{ requestId: 'a', status: 'cancelled' }], messages: [message('a', 'finished')], interactions: [{ ...pending, status: 'answered' }] };
  const recovered = mergeTurnCheckpoint(current, { sessionId: 'session', requestId: 'a', epoch: 'old', seq: 30, status: 'cancelled', snapshot });
  expect(recovered.messages.map(m => m.text)).toEqual(['finished', 'latest']);
  expect(recovered.active).toEqual(current.active);
  expect(recovered.title).toBe(current.title);
  expect(recovered.interactions?.[0].status).toBe('answered');
  expect(recovered.turns).toEqual(snapshot.turns);
});

it('does not roll a local stop or newer input revision back to an earlier active baseline', () => {
  const before = { ...current, inputQueue: { requestId: 'b', revision: 3, available: true, items: [] } };
  const snapshot: SessionSnapshot = { ...before, active: { requestId: 'b', status: 'responding' }, inputQueue: { ...before.inputQueue, revision: 2 } };
  const recovered = mergeTurnCheckpoint(before, { sessionId: 'session', requestId: 'b', seq: 7, epoch: 'e', status: 'active', snapshot });
  expect(recovered.active?.status).toBe('stopping');
  expect(recovered.inputQueue?.revision).toBe(3);
});

it('retains a local answer across a delayed pending or absent copy of the question', () => {
  const answered: Interaction = { ...pending, status: 'answered' };
  const before: SessionSnapshot = { ...current, active: { requestId: 'a', status: 'responding' }, interactions: [answered] };
  for (const interactions of [[pending], []]) {
    const recovered = mergeTurnCheckpoint(before, { sessionId: 'session', requestId: 'a', seq: 20, epoch: 'e', status: 'active',
      snapshot: { ...before, interactions } });
    expect(recovered.interactions).toEqual([answered]);
  }
});
