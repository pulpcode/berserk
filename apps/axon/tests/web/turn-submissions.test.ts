import { afterEach, expect, it, vi } from 'vitest';
import { turnSubmissions } from '../../src/web/turn-submissions';

afterEach(() => vi.unstubAllGlobals());
const missing = () => new Response('{}', { status: 404 });
const store = () => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { setItem: (k: string, value: string) => data.set(k, value), getItem: (k: string) => data.get(k) });
  return data;
};

it('checks the lost receipt and resubmits at most once with identical serialized input and key', async () => {
  const storage = store();
  const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('lost response')).mockResolvedValueOnce(missing())
    .mockRejectedValueOnce(new TypeError('lost retry')).mockResolvedValueOnce(missing());
  const submissions = turnSubmissions('login', request, p => p, () => {});
  const marker = submissions.begin('session', { text: 'private original', uploadIds: ['1', '2'] })!;
  expect(storage.get('login')).not.toContain('private original');
  expect(submissions.begin('session', { text: 'double click' })).toBeUndefined();
  await submissions.resolve('session', true);
  await submissions.resolve('session');
  const writes = request.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes).toHaveLength(2);
  expect(writes[0][1]?.body).toBe(writes[1][1]?.body);
  expect(marker.requestId).toBeUndefined();
  expect(marker.unclear).toBe(true);
  request.mockResolvedValueOnce(Response.json({ sessionId: 'session', submissionId: marker.submissionId, requestId: 'original' }));
  const restored = turnSubmissions('login', request, p => p, () => {});
  await restored.resolve('session');
  expect(restored.get('session')?.requestId).toBe('original');
  expect(request.mock.lastCall?.[1]?.method).toBeUndefined();
  restored.finish('session', 'other');
  expect(restored.get('session')).toBeDefined();
  restored.finish('session', marker.submissionId);
  expect(restored.get('session')).toBeUndefined();
});

it('restored tabs with no payload keep querying a missing receipt without posting', async () => {
  store();
  const request = vi.fn<typeof fetch>().mockImplementation(async () => missing());
  turnSubmissions('scope', request, p => p, () => {}).begin('s', { text: 'private' });
  const restored = turnSubmissions('scope', request, p => p, () => {});
  await Promise.all([restored.resolve('s'), restored.resolve('s')]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.method).toBeUndefined();
  expect(restored.get('s')?.unclear).toBe(true);
  expect(turnSubmissions('other', request, p => p, () => {}).get('s')).toBeUndefined();
});
