// Run from harness-lab using the companion compare.py.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const load = path => import(pathToFileURL(join(process.cwd(), path)));
const { testConfig, fakeRuntime } = await load('tests/pi/fake-runtime.ts');
const { PiLab } = await load('src/pi/lab.ts');
const { createApp } = await load('src/server/app.ts');
const dir = await mkdtemp(join(tmpdir(), 'berserk-subscription-bench-'));
const config = testConfig(dir, { chatStreamReconnect: true });
const prefix = 'begin\n', suffix = '\nend';
const middle = 'a'.repeat(32768 - prefix.length - suffix.length);
const fake = await fakeRuntime(config, ctx => {
  const prompt = JSON.stringify(ctx.messages.findLast(m => m.role === 'user').content);
  const [, countText, gapText] = prompt.match(/ab-(32|96)-(0|10|18)/);
  const count = Number(countText), gap = Number(gapText);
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
const lab = await PiLab.create(config, fake.runtime);
const app = await createApp(lab);
console.log(await app.listen({ host: '127.0.0.1', port: 0 }));
process.once('SIGTERM', async () => { await app.close(); await rm(dir, { recursive: true, force: true }); process.exit(0); });
