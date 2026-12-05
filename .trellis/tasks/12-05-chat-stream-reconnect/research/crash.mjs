// Run from harness-lab: node --import tsx /path/to/crash.mjs
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

async function serve(dir, mode) {
  const load = path => import(pathToFileURL(join(process.cwd(), path)));
  const { testConfig, fakeRuntime } = await load('tests/pi/fake-runtime.ts');
  const { PiLab } = await load('src/pi/lab.ts');
  const { createApp } = await load('src/server/app.ts');
  const { DockerExecutionService } = await load('src/execution/docker.ts');
  const config = testConfig(dir, { chatStreamReconnect: true });
  const fake = await fakeRuntime(config, (_context, index) => {
    appendFileSync(join(dir, 'model-calls'), '1');
    return index === 0 ? { tools: [{ name: 'bash', arguments: { command: 'echo ok' } }] } : { text: '完成' };
  });
  const execution = new DockerExecutionService({ instanceId: dir }, async (args, options) => {
    if (args.includes('/opt/berserk/command.py')) {
      appendFileSync(join(dir, 'effects'), '1');
      if (mode === 'after-effect') process.kill(process.pid, 'SIGKILL');
      options.onData?.(Buffer.from('ok'));
    }
    return { code: 0, stdout: Buffer.from(args[0] === 'info' ? 'linux' : ''), stderr: Buffer.alloc(0) };
  });
  const lab = await PiLab.create(config, fake.runtime, execution);
  const start = lab.start.bind(lab);
  lab.start = (...args) => {
    const admission = args.at(-1);
    if (admission?.claim) {
      const claim = admission.claim;
      admission.claim = () => {
        if (mode === 'before-claim') process.kill(process.pid, 'SIGKILL');
        claim();
        if (mode === 'after-claim') process.kill(process.pid, 'SIGKILL');
      };
    }
    return start(...args);
  };
  const app = await createApp(lab);
  process.send(await app.listen({ host: '127.0.0.1', port: 0 }));
  process.on('message', async () => { await app.close(); process.exit(0); });
}

async function boot(dir, mode) {
  const child = fork(fileURLToPath(import.meta.url), [dir, mode], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const [address] = await once(child, 'message', {signal: AbortSignal.timeout(12_000)});
  return { child, address };
}

async function inspectFailure(mode) {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-crash-'));
  let child;
  async function count(file) {
    try { return (await readFile(join(dir, file))).length; } catch (err) { if (err.code === 'ENOENT') return 0; throw err; }
  }
  try {
    const instance = await boot(dir, mode);
    child = instance.child;
    const session = await (await fetch(instance.address + '/api/sessions', {method: 'POST'})).json();
    const base = '/api/sessions/' + session.id;
    const id = randomUUID();
    const options = { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({submissionId: id, text: '运行固定工具'}) };
    const exited = once(child, 'exit', {signal: AbortSignal.timeout(15_000)});
    await fetch(instance.address + base + '/submissions', options).catch(() => {});
    assert.equal((await exited)[1], 'SIGKILL');
    const restart = await boot(dir, 'normal');
    child = restart.child;
    const path = restart.address + base;
    const lookup = await fetch(path + '/submissions/' + id);
    const before = await count('model-calls');
    const effects = await count('effects');
    if (mode === 'before-claim') {
      assert.equal(lookup.status, 404);
      assert.equal(before, 0);
      assert.equal(effects, 0);
    } else {
      assert.equal(lookup.status, 200);
      const original = await lookup.json();
      const repeat = await fetch(path + '/submissions', options);
      assert.equal(repeat.status, 200);
      assert.deepEqual(await repeat.json(), original);
      const state = await (await fetch(path + '/requests/' + original.requestId + '/state')).json();
      assert.equal(state.status, 'interrupted', JSON.stringify(state));
      await sleep(200);
      assert.equal(await count('model-calls'), before);
      assert.equal(effects, mode === 'after-effect' ? 1 : 0);
      assert.equal(await count('effects'), effects);
    }
    console.log(JSON.stringify({mode, receiptStatus: lookup.status, modelCalls: before, toolEffects: effects}));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit'); child.kill(); await closed;
    }
    await rm(dir, {recursive: true, force: true});
  }
}

if (process.send) await serve(...process.argv.slice(2));
else for (const mode of ['before-claim', 'after-claim', 'after-effect']) await inspectFailure(mode);
