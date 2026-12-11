import { ApiFailure, checkResponse } from './api';
import { randomUUID } from './random-uuid';

interface Marker { submissionId: string; requestId?: string }
interface Intent extends Marker {
  payload?: string;
  busy?: boolean;
  unclear?: boolean;
  blocked?: boolean;
  missing?: boolean;
  rejected?: string;
}
type Receipt = Marker & { sessionId: string; requestId: string };

/** Only the receipt identifiers survive a reload. The exact original payload stays in
 * this page until admission, and can be resubmitted once, only after a missing receipt. */
export function turnSubmissions(key: string, request: typeof fetch, url: (path: string) => string, changed: () => void) {
  const intents = new Map<string, Intent>();
  try {
    for (const [id, marker] of Object.entries<Marker>(JSON.parse(sessionStorage.getItem(key) || '{}'))) {
      if (typeof marker?.submissionId === 'string' && (!marker.requestId || typeof marker.requestId === 'string'))
        intents.set(id, { submissionId: marker.submissionId, requestId: marker.requestId });
    }
  } catch { /* Storage is optional in restricted tabs. */ }

  function persist() {
    const values = Array.from(intents, ([id, { submissionId, requestId }]) => [id, { submissionId, requestId }]);
    try { sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(values))); } catch { /* Keep in memory. */ }
    changed();
  }
  function begin(id: string, payload: object) {
    if (intents.has(id)) return;
    const submissionId = randomUUID();
    const intent: Intent = { submissionId, payload: JSON.stringify({ ...payload, submissionId }) };
    intents.set(id, intent);
    persist();
    return intent;
  }
  async function resolve(id: string, first = false) {
    const existing = intents.get(id);
    if (!existing) return;
    const intent: Intent = existing;
    if (intent.busy || intent.blocked || intent.requestId || intent.rejected) return;
    intent.busy = true;
    const path = url('/api/sessions/' + encodeURIComponent(id) + '/submissions');
    async function read(write?: string) {
      const signal = AbortSignal.timeout(8000);
      const response = write === undefined
        ? await request(path + '/' + encodeURIComponent(intent.submissionId), { cache: 'no-store', signal })
        : await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: write, signal });
      await checkResponse(response);
      const receipt: Receipt = await response.json();
      if (receipt.sessionId !== id || receipt.submissionId !== intent.submissionId || !receipt.requestId) throw new Error('提交回执归属不一致。');
      if (intents.get(id) === intent) {
        intent.requestId = receipt.requestId;
        delete intent.payload;
        intent.unclear = false;
        persist();
      }
    }
    function definitive(error: unknown) {
      return error instanceof ApiFailure && error.status >= 400 && error.status < 500 && ![404, 408, 429].includes(error.status);
    }
    async function write(original: string) {
      try { await read(original); return true; }
      catch (error) {
        if (definitive(error) || error instanceof ApiFailure && error.code === 'SUBMISSIONS_DISABLED') {
          intent.rejected = error instanceof Error ? error.message : '消息未受理。';
          return true;
        }
        return false;
      }
    }
    try {
      if (first && intent.payload && await write(intent.payload)) return;
      try { await read(); }
      catch (error) {
        if (error instanceof ApiFailure && error.status === 404) {
          intent.missing = true;
          if (intent.payload) {
            const original = intent.payload;
            delete intent.payload;
            if (await write(original)) return;
          }
        } else if (definitive(error)) {
          intent.blocked = true;
          intent.rejected = error instanceof Error ? error.message : '无权读取提交回执。';
        }
        intent.unclear = true;
      }
    } finally {
      intent.busy = false;
      changed();
    }
  }
  function finish(id: string, submissionId: string) {
    if (intents.get(id)?.submissionId === submissionId) { intents.delete(id); persist(); }
  }
  return { get: (id: string) => intents.get(id), begin, resolve, finish };
}
