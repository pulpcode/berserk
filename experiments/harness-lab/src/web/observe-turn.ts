import type { StreamEvent } from '../contracts';
import type { TurnCheckpoint, TurnFrame } from '../contracts/live-turn';
import { ApiFailure, checkResponse, readEventStream } from './api';

type LiveFrame = Exclude<TurnFrame, { type: 'ready' }>;

const handshakeMs = 5_000;
const silenceMs = 45_000;
const pendingBytesLimit = 256 * 1024;

export function needsLegacyTurnDetail(error: unknown): boolean {
  return error instanceof ApiFailure && (error.status === 404 || error.status === 409 && error.code === 'STREAM_UNAVAILABLE');
}

interface TurnObserver {
  request: typeof fetch;
  path: string;
  sessionId: string;
  requestId: string;
  checkpoint: (state: TurnCheckpoint) => void;
  event: (event: StreamEvent) => void;
  aligned: (healthy: boolean) => void;
  unavailable: (failure: unknown) => void;
}

/** The SSE listener is registered before taking its checkpoint. Only this connection's
 * contiguous events after the captured seq can advance that checkpoint. */
export function observeTurn(options: TurnObserver) {
  const { sessionId, requestId, request, path } = options;
  let stopped = false;
  let connected = false;
  let failures = 0;
  let lastSignal = 0;
  let attempt: AbortController | undefined;
  let polling: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout>;
  let pollTimer: ReturnType<typeof setTimeout>;

  function stopPolling() { clearTimeout(pollTimer); polling?.abort(); polling = undefined; }
  function stop() { stopped = true; attempt?.abort(); stopPolling(); clearTimeout(retry); }
  function owns(value: { sessionId: string; requestId: string; epoch: string; seq: number }) {
    return value.sessionId === sessionId && value.requestId === requestId && value.epoch && Number.isSafeInteger(value.seq) && value.seq >= 0;
  }

  async function readState(signal: AbortSignal) {
    const response = await checkResponse(await request(path + '/state', { signal, cache: 'no-store' }));
    const state: TurnCheckpoint = await response.json();
    signal.throwIfAborted();
    if (!owns(state) || state.snapshot.id !== sessionId ||
      (state.status === 'active' && state.snapshot.active?.requestId !== requestId)) throw new Error('本轮状态与订阅不一致。');
    return state;
  }

  function permanent(error: unknown) {
    return error instanceof ApiFailure && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
  }

  function accept(state: TurnCheckpoint) {
    options.checkpoint(state);
    if (state.status !== 'active') stop();
  }

  async function poll() {
    if (stopped || connected || polling) return;
    clearTimeout(pollTimer);
    const controller = new AbortController();
    polling = controller;
    try {
      const state = await readState(AbortSignal.any([controller.signal, AbortSignal.timeout(handshakeMs)]));
      if (!stopped && !controller.signal.aborted) accept(state);
    } catch (error) {
      if (!controller.signal.aborted && permanent(error)) { stop(); options.unavailable(error); }
    } finally {
      if (polling === controller) {
        polling = undefined;
        if (!stopped && !connected) pollTimer = setTimeout(() => void poll(), 1800);
      }
    }
  }

  async function connect() {
    if (stopped) return;
    clearTimeout(retry);
    attempt?.abort();
    const owner = new AbortController();
    attempt = owner;
    const { signal } = owner;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => owner.abort(), ms); };
    timeout(handshakeMs);
    let epoch: string | undefined;
    let seq: number | undefined;
    let handshakeSeq = 0;
    let pending: LiveFrame[] = [];
    let pendingBytes = 0;
    let stateRead: Promise<void> | undefined;
    let stateError: unknown;
    let sawTerminal = false;
    let alignedAt: number | undefined;
    function apply(frame: LiveFrame) {
      if (frame.type === 'settled') { sawTerminal = true; return; }
      if (seq === undefined || frame.seq <= seq) return;
      if (frame.seq !== seq + 1 || frame.event.sessionId !== sessionId || frame.event.requestId !== requestId) throw new Error('本轮事件序号不连续。');
      options.event(frame.event);
      seq = frame.seq;
    }
    function synchronize() {
      if (stateRead || signal.aborted) return;
      // Never allow a degraded read to overwrite an aligned checkpoint.
      stopPolling();
      stateRead = (async () => {
        const state = await readState(AbortSignal.any([signal, AbortSignal.timeout(handshakeMs)]));
        signal.throwIfAborted();
        if (state.status === 'active' && (state.epoch !== epoch || state.seq < handshakeSeq)) throw new Error('本轮状态代次已变化。');
        accept(state);
        if (stopped) return;
        seq = state.seq;
        for (const frame of pending) apply(frame);
        pending = [];
        pendingBytes = 0;
        if (!sawTerminal) {
          alignedAt = Date.now();
          connected = true;
          options.aligned(true);
        } else owner.abort();
      })().catch(error => { stateError = error; owner.abort(); });
    }
    try {
      const response = await checkResponse(await request(path + '/events', { cache: 'no-store', signal, headers: { Accept: 'text/event-stream' } }));
      await readEventStream(response, json => {
        signal.throwIfAborted();
        const frame: TurnFrame = JSON.parse(json);
        if (!owns(frame) || (epoch && frame.epoch !== epoch)) throw new Error('本轮事件代次已变化。');
        if (!epoch) {
          if (frame.type !== 'ready' && frame.type !== 'settled') throw new Error('订阅缺少握手。');
          epoch = frame.epoch;
          handshakeSeq = frame.seq;
          sawTerminal = frame.type === 'settled';
          synchronize();
        } else if (frame.type === 'ready') throw new Error('订阅握手重复。');
        else if (frame.type === 'settled') {
          sawTerminal = true;
          // The terminal frame has no transcript. Its state GET must also run if
          // this listener already completed its initial synchronization.
          if (connected) { stateRead = undefined; synchronize(); }
        } else if (seq !== undefined) apply(frame);
        else {
          pendingBytes += new TextEncoder().encode(json).length;
          if (pending.length >= 4096 || pendingBytes > pendingBytesLimit) throw new Error('等待核对的事件超过容量。');
          pending.push(frame);
        }
        lastSignal = Date.now();
        timeout(silenceMs);
      }, () => { if (epoch) { lastSignal = Date.now(); timeout(silenceMs); } });
      if (sawTerminal && stateRead) await stateRead;
    } catch (error) {
      if (attempt === owner && !stopped && permanent(stateError ?? error)) {
        stop();
        options.unavailable(stateError ?? error);
      }
    } finally {
      clearTimeout(timer!);
      if (attempt === owner && !stopped) {
        owner.abort();
        connected = false;
        options.aligned(false);
        void poll();
        if (alignedAt !== undefined && Date.now() - alignedAt >= handshakeMs) failures = 0;
        const delay = failures === 0 ? 0 : 1000 * 2 ** Math.min(failures - 1, 4);
        failures++;
        retry = setTimeout(() => void connect(), Math.min(10_000, delay * (0.85 + Math.random() * 0.3)));
      }
    }
  }
  void connect();
  function wake() {
    if (stopped) return;
    connected = false;
    options.aligned(false);
    void connect();
  }
  return { stop, wake, checkOnFocus: () => { if (!connected || Date.now() - lastSignal >= silenceMs) wake(); } };
}
