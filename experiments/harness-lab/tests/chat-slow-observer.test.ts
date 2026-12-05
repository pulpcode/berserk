import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { PiLab } from '../src/pi/lab';
import { createApp } from '../src/server/app';
import { fakeRuntime, testConfig } from './pi/fake-runtime';

it('an observer that cannot flush its 256 KiB buffer disconnects independently', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-slow-observer-'));
  const config = testConfig(dir, {chatStreamReconnect: true});
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const text = 'a'.repeat(64);
  const fake = await fakeRuntime(config, () => ({textChunks: (async function* () {
    await ready;
    for (let i = 0; i < 680; i++) {
      yield text;
      if (i % 4 === 0) await sleep(2);
    }
    await sleep(50);
    yield '已全部发送';
  })()}));
  const lab = await PiLab.create(config, fake.runtime);
  const app = await createApp(lab);
  let stalled = false;
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['x-fixture-stalled'] === '1') {
      // Hold one actual HTTP writer so the overrun is deterministic across OS socket sizes.
      reply.raw.cork();
      stalled = true;
    }
  });
  try {
    const origin = await app.listen({host: '127.0.0.1', port: 0});
    const session = await lab.createSession();
    const path = '/api/sessions/' + session.id;
    const receipt = await app.inject({method: 'POST', url: path + '/submissions', payload: {submissionId: randomUUID(), text:'慢观察者测试'}});
    expect(receipt.statusCode).toBe(202);
    const stream = origin + path + '/requests/' + receipt.json().requestId + '/events';
    const signal = AbortSignal.timeout(8000);
    const slow = fetch(stream, {signal, headers: {'x-fixture-stalled': '1'}})
      .then(response => response.text()).then(() => 'ended', () => 'disconnected');
    const fast = await fetch(stream, {signal});
    expect(fast.status).toBe(200);
    await expect.poll(() => stalled).toBe(true);
    release();
    const frames = await fast.text();
    expect(await slow).toBe('disconnected');
    expect(signal.aborted).toBe(false);
    expect(frames).toContain('已全部发送');
    expect(frames).toContain('"type":"settled"');
    expect(lab.get(session.id).messages.at(-1)?.text).toBe(text.repeat(680) + '已全部发送');
    expect(fake.calls).toHaveLength(1);
  } finally {
    release();
    await app.close();
    await rm(dir, {recursive: true, force:true});
  }
}, 12_000);
