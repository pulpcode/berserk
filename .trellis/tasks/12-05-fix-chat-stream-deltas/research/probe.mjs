// Run via compare.py from the harness-lab directory, with node --import tsx.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const load = path => import(pathToFileURL(join(process.cwd(), path)));
const { testConfig, fakeRuntime } = await load('tests/pi/fake-runtime.ts');
const { PiLab } = await load('src/pi/lab.ts');
const { createApp } = await load('src/server/app.ts');
const dir = await mkdtemp(join(tmpdir(), 'axon-stream-ab-data-'));
const config = testConfig(dir);
const prefix = 'begin\n', suffix = '\nend';
const middle = 'a'.repeat(32768 - prefix.length - suffix.length);

const runtime = await fakeRuntime(config, ctx => {
  const prompt = JSON.stringify(ctx.messages.findLast(m => m.role === 'user').content);
  const [, countString, gapString] = prompt.match(/ab-(32|96)-(0|10|18)/);
  const count = Number(countString), gap = Number(gapString);
  return { textChunks: (async function* () {
    yield prefix;
    await sleep(400);
    for (let i = 0; i < count; i++) {
      yield middle.slice(Math.floor(i * middle.length / count), Math.floor((i + 1) * middle.length / count));
      if (gap) await sleep(gap);
    }
    await sleep(2500);
    yield suffix;
  })() };
});
const lab = await PiLab.create(config, runtime.runtime);
const stats = new Map();
const init = () => ({ generated: 0, written: 0, peak: 0, destroyBytes: null, finish: false, maxFrame: 0, terminalBytes: 0, types: {} });
const start = lab.start.bind(lab);
lab.start = (id, ...args) => {
  const task = start(id, ...args);
  const s = init();
  stats.set(id, s);
  return { ...task, run: (listen, ...options) => task.run(event => {
    const bytes = Buffer.byteLength('data: ' + JSON.stringify(event) + '\n\n');
    s.generated += bytes;
    s.maxFrame = Math.max(s.maxFrame, bytes);
    const type = s.types[event.type] ??= { count: 0, bytes: 0 };
    type.count++;
    type.bytes += bytes;
    if ('snapshot' in event) s.terminalBytes = bytes;
    listen(event);
  }, ...options) };
};
const metrics = response => {
  const id = response.req?.url?.match(/^\/api\/sessions\/([^/]+)\/messages$/)?.[1];
  return stats.get(id);
};
const write = ServerResponse.prototype.write;
ServerResponse.prototype.write = function (chunk, ...args) {
  const result = write.call(this, chunk, ...args);
  const s = metrics(this);
  if (s) {
    s.written += Buffer.byteLength(chunk);
    s.peak = Math.max(s.peak, this.writableLength);
  }
  return result;
};
const destroy = ServerResponse.prototype.destroy;
ServerResponse.prototype.destroy = function (...args) {
  const s = metrics(this);
  if (s && s.destroyBytes === null) s.destroyBytes = this.writableLength;
  return destroy.apply(this, args);
};
const app = await createApp(lab);
app.get('/probe/:id', req => {
  const snap = lab.get(req.params.id);
  return { ...stats.get(req.params.id), status: snap.lastResult?.status, active: Boolean(snap.active),
    exact: snap.messages.at(-1)?.text === prefix + middle + suffix, turns: snap.turns?.length };
});
app.addHook('onRequest', async (req, reply) => {
  if (req.url.endsWith('/messages')) reply.raw.once('finish', () => { const s = metrics(reply.raw); if (s) s.finish = true; });
});
const address = await app.listen({ host: '127.0.0.1', port: 0 });
console.log(address);
process.once('SIGTERM', async () => { await app.close(); await rm(dir, { recursive: true, force: true }); process.exit(0); });
