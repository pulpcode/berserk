import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TurnCheckpoint, TurnFrame } from '../../src/contracts/live-turn';
import { ApiFailure } from '../../src/web/api';
import { observeTurn, needsLegacyTurnDetail } from '../../src/web/observe-turn';

const version = { sessionId: 's', requestId: 'r', epoch: 'one', seq: 10 };
const ready = { ...version, type: 'ready' } as const;
const state: TurnCheckpoint = { ...version, status: 'active', snapshot: { approvalMode: 'auto', id: 's', workspaceId: 'w', updatedAt: '', title: '',
  messages: [], active: { requestId: 'r', status: 'responding' }, lastResult: null } };
const event = (seq: number, delta: string): TurnFrame => ({ ...version, seq, type: 'event',
  event: { sessionId: 's', requestId: 'r', type: 'text.delta', delta, presentationId: 'assistant', blockId: 'text' } });

const observers: { stop: () => void }[] = [];
afterEach(() => { for (const o of observers.splice(0)) o.stop(); });

function fixture(oldServer = false, historyLeaf = () => 'leaf') {
  let write: ReadableStreamDefaultController<Uint8Array>;
  let supply: (s: TurnCheckpoint) => void = () => {};
  const aligned = vi.fn(), checkpoint = vi.fn(), receive = vi.fn(), unavailable = vi.fn();
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init!.signal!;
    if (String(input).endsWith('/events')) return new Response(new ReadableStream({
      start(controller) {
        write = controller;
        signal.addEventListener('abort', () => { try { controller.error(signal.reason); } catch { /* Already closed. */ } }, { once: true });
      },
    }));
    if (oldServer && String(input).includes('?scope=')) return new Response('{}', {status:400});
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      supply = s => resolve(Response.json(s));
    });
  });
  const observer = observeTurn({ ...version, path: '/turn', request, aligned, checkpoint, event: receive, unavailable, historyLeaf });
  observers.push(observer);
  return { request, aligned, checkpoint, receive, unavailable, observer, supply: (s: TurnCheckpoint) => supply(s),
    send: (frame: TurnFrame) => write.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n')),
    close: () => write.close() };
}

describe('versioned turn alignment', () => {
  it('discards covered and duplicate events, drains the contiguous suffix, then stays live', async () => {
    const f = fixture();
    f.send(ready);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    f.send(event(11, 'included'));
    f.send(event(12, 'suffix'));
    f.supply({ ...state, seq: 11 });
    await vi.waitFor(() => expect(f.aligned).toHaveBeenCalledWith(true));
    f.send(event(12, 'duplicate'));
    f.send(event(13, 'next'));
    await vi.waitFor(() => expect(f.receive).toHaveBeenCalledTimes(2));
    expect(f.receive.mock.calls.map(call => call[0].delta)).toEqual(['suffix', 'next']);
    expect(f.checkpoint).toHaveBeenCalledTimes(1);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it.each(['gap', 'epoch', 'overflow'] as const)('restarts synchronization on %s without displaying the bad suffix', async problem => {
    const f = fixture();
    f.send(ready);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    if (problem === 'gap') { f.send(event(12, 'missing predecessor')); f.supply(state); }
    if (problem === 'epoch') f.send({ ...event(11, 'old'), epoch: 'restarted' });
    if (problem === 'overflow') f.send(event(11, 'x'.repeat(2 * 1024 * 1024)));
    await vi.waitFor(() => expect(f.aligned).toHaveBeenCalledWith(false));
    await vi.waitFor(() => expect(f.request.mock.calls.filter(([url]) => String(url).endsWith('/events')).length).toBeGreaterThan(1));
    expect(f.receive).not.toHaveBeenCalled();
  });

  it('accepts a terminal-only stream and reconciles the requested result once', async () => {
    const f = fixture();
    f.send({ ...version, type: 'settled', status: 'succeeded' }); f.close();
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    const terminal: TurnCheckpoint = { ...state, status: 'succeeded', snapshot: { ...state.snapshot,
      active: { requestId: 'later', status: 'responding' }, lastResult: { requestId: 'r', status: 'succeeded' } } };
    f.supply(terminal);
    await vi.waitFor(() => expect(f.checkpoint).toHaveBeenCalledWith(terminal));
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(f.checkpoint).toHaveBeenCalledTimes(1);
  });

  it('stops both readers on a permanent authorization rejection', async () => {
    const unavailable = vi.fn();
    const request = vi.fn(async () => new Response(undefined, { status: 403 }));
    observers.push(observeTurn({ ...version, path: '/turn', request, aligned: vi.fn(), checkpoint: vi.fn(), event: vi.fn(), unavailable }));
    await vi.waitFor(() => expect(unavailable).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it('uses the existing detail reader for an in-flight legacy POST or an older host', () => {
  expect(needsLegacyTurnDetail(new ApiFailure('旧连接', 'STREAM_UNAVAILABLE', 409))).toBe(true);
  expect(needsLegacyTurnDetail(new ApiFailure('旧服务', 'NOT_FOUND', 404))).toBe(true);
  expect(needsLegacyTurnDetail(new ApiFailure('拒绝访问', 'FORBIDDEN', 403))).toBe(false);
  expect(needsLegacyTurnDetail(new ApiFailure('冲突', 'CONFLICT', 409))).toBe(false);
});

it('falls back once on a scoped 400 and buffers a large frame across the full handshake GET', async () => {
  const f = fixture(true);
  f.send({...ready, historyLeaf:'leaf'});
  await vi.waitFor(() => expect(f.request.mock.calls.map(call => call[0])).toEqual(['/turn/events','/turn/state?scope=turn&baseLeaf=leaf','/turn/state']));
  const delta = 'x'.repeat(300 * 1024);
  f.send(event(11, delta));
  f.supply(state);
  await vi.waitFor(() => expect(f.receive).toHaveBeenCalledTimes(1));
  expect(f.receive.mock.calls[0][0].delta).toBe(delta);
  expect(f.unavailable).not.toHaveBeenCalled();
});

it('discards an in-flight slice when another tab advances the local base and requests full state once', async () => {
  let leaf = 'first';
  const f = fixture(false, () => leaf);
  f.send({...ready, historyLeaf: leaf});
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
  leaf = 'successor';
  f.supply({...version, status: 'active', scope: 'turn', baseLeaf: 'first', historyLeaf: 'first', turn: state.snapshot});
  await vi.waitFor(() => expect(f.request.mock.calls.map(call => call[0])).toEqual(['/turn/events','/turn/state?scope=turn&baseLeaf=first','/turn/state']));
  expect(f.checkpoint).not.toHaveBeenCalled();
  f.supply(state);
  await vi.waitFor(() => expect(f.aligned).toHaveBeenCalledWith(true));
  expect(f.checkpoint.mock.calls).toEqual([[state]]);
});
