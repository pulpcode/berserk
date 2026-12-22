import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockerExecutionService, runDocker, type DockerCommandOptions, type DockerCommandResult, type DockerRunner } from '../../src/execution/docker.js';

const ok = (text = ''): DockerCommandResult => ({ code: 0, stdout: Buffer.from(text), stderr: Buffer.alloc(0) });
const roots: string[] = [];
async function scope(requestId: string) {
  const root = await mkdtemp(join(tmpdir(), 'execution-test-'));
  roots.push(root);
  await Promise.all(['files', 'logs'].map(name => mkdir(join(root, name))));
  return { requestId, workspaceDir: join(root, 'files'), logsDir: join(root, 'logs') };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fakeDocker(exec?: DockerRunner) {
  const calls: { args: string[]; options?: DockerCommandOptions }[] = [];
  const runner: DockerRunner = async (args, options) => {
    calls.push({ args, options });
    if (args[0] === 'info') return ok('linux');
    if (args[0] === 'exec' && exec) return exec(args, options);
    return ok();
  };
  return { calls, runner };
}

describe('request Docker execution', () => {
  it('reports preflight failures without including image names or daemon output', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const service = new DockerExecutionService({ instanceId: 'test' }, async args =>
        args[0] === 'image' ? { ...ok(), code: 1, stderr: Buffer.from('No such image: private/image') }
          : ok(args[0] === 'info' ? 'linux' : ''));
      const status = await service.initialize();
      expect(status.available).toBe(false);
      expect(status.reason).not.toContain('private');
      expect(warn.mock.calls).toEqual([['[docker]', { stage: 'image', reason: 'image-missing', code: 1 }]]);
    } finally { warn.mockRestore(); }
  });

  it('passes only CLI settings through sandbox startup and cleans up a failed bridge', async () => {
    const dirs = await scope(randomUUID());
    const bin = dirs.workspaceDir;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await writeFile(join(bin, 'docker'), `#!/bin/sh
echo "$1:$DOCKER_API_VERSION:$PRIVATE_TEST_KEY" >> "$0.calls"
case "$1" in
  info) echo linux ;;
  exec) echo "client version 1.52 is too new. secret /private/path" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
      vi.stubEnv('PATH', bin + delimiter + process.env.PATH);
      vi.stubEnv('DOCKER_API_VERSION', '1.41');
      vi.stubEnv('PRIVATE_TEST_KEY', 'secret');
      const service = new DockerExecutionService({ instanceId: 'test' });
      expect((await service.initialize()).available).toBe(true);
      const sandbox = service.create({ ...dirs, networkProxy: {
        socketPath: 'unused', beginExecution: () => 'unused', endExecution() {},
      } });
      await expect(sandbox.readFile('/workspace/input')).rejects.toThrow('执行环境不可用');
      await sandbox.close();
      const calls = (await readFile(join(bin, 'docker.calls'), 'utf8')).trim().split('\n');
      expect(calls).toEqual(expect.arrayContaining(['run:1.41:', 'exec:1.41:', 'rm:1.41:']));
      expect(warn.mock.calls).toEqual([['[docker]', { stage: 'bridge', reason: 'api-version', code: 1 }]]);
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });

  it('distinguishes mount errors from bridge failures without exposing host paths', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const service = new DockerExecutionService({ instanceId: 'test' }, async args =>
        args[0] === 'run' ? { ...ok(), code: 125, stderr: Buffer.from('invalid mount config: /secret') } : ok(args[0] === 'info' ? 'linux' : ''));
      await service.initialize();
      const sandbox = service.create(await scope(randomUUID()));
      await expect(sandbox.readFile('/workspace/input')).rejects.toThrow('执行环境不可用');
      await sandbox.close();
      expect(warn.mock.calls).toEqual([['[docker]', { stage: 'run', reason: 'mount', code: 125 }]]);
    } finally { warn.mockRestore(); }
  });

  it('settles a real control-client process after stream overflow or output receiver failure', async () => {
    const bin = await mkdtemp(join(tmpdir(), 'execution-client-')); roots.push(bin);
    await writeFile(join(bin, 'docker'), '#!/usr/bin/env node\nprocess.stdout.write(Buffer.alloc(8192)); setInterval(() => {}, 1000);\n', { mode: 0o755 });
    const original = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${original}`;
    try {
      await expect(runDocker([], { maxBytes: 1024, onData() {} })).rejects.toThrow('超过读取上限');
      await expect(runDocker([], { onData() { throw new Error('receiver failed'); } })).rejects.toThrow('输出接收失败');
    } finally { process.env.PATH = original; }
  });

  it('distinguishes an acknowledged call interruption from loss of its Docker transport', async () => {
    const bin = await mkdtemp(join(tmpdir(), 'execution-client-'));
    roots.push(bin);
    await writeFile(join(bin, 'docker'), `#!/usr/bin/env node
const [marker, mode] = process.argv.slice(2);
if (mode === 'disconnect') process.exit(1);
process.stdin.resume();
process.stdin.on('end', () => { process.stderr.write(marker); process.exitCode = mode === 'signal-exit' ? 137 : 124; });
process.stdout.write('ready');
`, { mode: 0o755 });
    const original = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${original}`;
    try {
      const completionMarker = randomUUID();
      const abort = new AbortController();
      await expect(runDocker([completionMarker], { completionMarker, signal: abort.signal, onData: () => abort.abort() }))
        .rejects.toThrow('取消');
      const signalAbort = new AbortController();
      await expect(runDocker([completionMarker, 'signal-exit'], { completionMarker, signal: signalAbort.signal, onData: () => signalAbort.abort() }))
        .rejects.toThrow('取消');
      await expect(runDocker([completionMarker], { completionMarker, timeoutMs: 125 })).rejects.toThrow('超时');
      await expect(runDocker([completionMarker, 'disconnect'], { completionMarker })).rejects.toThrow('未能确认');
    } finally { process.env.PATH = original; }
  });

  it('does not start containers for ordinary chat and fails closed without a daemon', async () => {
    const { calls, runner } = fakeDocker();
    const service = new DockerExecutionService({ instanceId: 'test' }, runner);
    await service.initialize();
    const sandbox = service.create(await scope('request-a'));
    expect(calls.some(call => call.args[0] === 'run')).toBe(false);
    await sandbox.close();
    expect(calls.some(call => call.args[0] === 'rm')).toBe(false);

    const missing = new DockerExecutionService({ instanceId: 'test' }, async () => { throw new Error('offline'); });
    expect((await missing.initialize()).available).toBe(false);
    const denied = missing.create(await scope('request-b'));
    await expect(denied.readFile('/workspace/a.txt')).rejects.toThrow('执行环境不可用');
    await denied.close();
  });

  it('binds only workspace and readonly logs with Linux isolation controls, never forwarding Pi env', async () => {
    const { calls, runner } = fakeDocker(async () => ok('bytes'));
    const service = new DockerExecutionService({ instanceId: 'test', uid: 1234, gid: 2345 }, runner);
    await service.initialize();
    const request = await scope('request-a');
    const sandbox = service.create(request);
    expect(await sandbox.readFile('/workspace/input.txt')).toEqual(Buffer.from('bytes'));
    await sandbox.exec('echo safe', '/workspace', { onData() {}, env: { LLM_API_KEY: 'must-never-forward', PI_SESSION_FILE: '/secret/history' } });
    const run = calls.find(call => call.args[0] === 'run')!.args;
    expect(run).toEqual(expect.arrayContaining(['--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '1234:2345', '--pids-limit', '128']));
    expect(run.filter(value => value.startsWith('type=bind'))).toEqual([
      `type=bind,src=${request.workspaceDir.replace(/^\/var\//, '/private/var/')},dst=/workspace`,
      `type=bind,src=${request.logsDir.replace(/^\/var\//, '/private/var/')},dst=/logs,readonly`,
    ]);
    expect(JSON.stringify(calls)).not.toContain('must-never-forward');
    expect(JSON.stringify(calls)).not.toContain('/secret/history');
    await sandbox.close();
  });

  it('stops just the cancelled request, settling an in-flight command before close returns', async () => {
    let resolveExecution!: (value: DockerCommandResult) => void;
    let commandStarted!: () => void;
    const running = new Promise<void>(resolve => { commandStarted = resolve; });
    const calls: string[][] = [];
    const runner: DockerRunner = async args => {
      calls.push(args);
      if (args[0] === 'info') return ok('linux');
      if (args[0] === 'ps') return ok();
      if (args[0] === 'exec' && args.includes('/opt/axon/command.py')) {
        commandStarted();
        return new Promise(resolve => { resolveExecution = resolve; });
      }
      if (args[0] === 'rm') resolveExecution?.({ ...ok(), code: 137 });
      return ok('file');
    };
    const service = new DockerExecutionService({ instanceId: 'test' }, runner);
    await service.initialize();
    const a = service.create(await scope('request-a'));
    const b = service.create({ ...a.scope, requestId: 'request-b' });
    await b.readFile('/workspace/shared.txt');
    const abort = new AbortController();
    const execution = a.exec('sleep 999', '/workspace', { onData() {}, signal: abort.signal });
    const rejected = expect(execution).rejects.toThrow('取消');
    await running;
    abort.abort();
    await a.close();
    await rejected;
    expect(calls.filter(args => args[0] === 'rm').map(args => args[2])).toEqual([a.name]);
    expect((await b.readFile('/workspace/shared.txt')).toString()).toBe('file');
    await b.close();
  });

  it.each(['exec', 'helper'] as const)('cancels one %s while the parent and a sibling keep running', async kind => {
    const abort = new AbortController();
    const parent = new AbortController();
    const started = deferred<void>();
    const sibling = deferred<DockerCommandResult>();
    const { calls, runner } = fakeDocker(async (args, options) => {
      if (args.includes('/workspace/sibling')) return sibling.promise;
      if (options?.signal === abort.signal) {
        started.resolve();
        return new Promise((_resolve, reject) => abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true }));
      }
      return ok('available');
    });
    const service = new DockerExecutionService({ instanceId: 'test' }, runner);
    await service.initialize();
    const sandbox = service.create({ ...await scope('request-a'), signal: parent.signal });
    const other = sandbox.readFile('/workspace/sibling');
    const cancelled = kind === 'exec'
      ? sandbox.exec('sleep 30', '/workspace', { onData() {}, signal: abort.signal })
      : sandbox.readFile('/workspace/a', abort.signal);
    const rejected = expect(cancelled).rejects.toThrow('取消');
    await started.promise;
    abort.abort();
    await rejected;
    expect(await sandbox.readFile('/workspace/b')).toEqual(Buffer.from('available'));
    sibling.resolve(ok('sibling'));
    expect(await other).toEqual(Buffer.from('sibling'));
    expect(calls.filter(call => call.args[0] === 'rm')).toHaveLength(0);
    parent.abort();
    await sandbox.close();
    expect(calls.filter(call => call.args[0] === 'rm')).toHaveLength(1);
  });

  it('keeps the container on ordinary exits and timeouts, but destroys it on failed cleanup', async () => {
    let code = 124;
    const { calls, runner } = fakeDocker(async () => ({ ...ok(), code }));
    const service = new DockerExecutionService({ instanceId: 'test' }, runner);
    await service.initialize();
    const sandbox = service.create(await scope('request-a'));
    await expect(sandbox.exec('sleep 5', '/workspace', { onData() {}, timeout: 1 })).rejects.toThrow('超过');
    await expect(sandbox.readFile('/workspace/a')).rejects.toThrow();
    code = 125;
    expect(await sandbox.exec('exit 125', '/workspace', { onData() {} })).toEqual({ exitCode: 125 });
    expect(calls.filter(call => call.args[0] === 'rm')).toHaveLength(0);
    code = 137;
    await expect(sandbox.exec('true', '/workspace', { onData() {} })).rejects.toThrow('清理');
    expect(calls.filter(call => call.args[0] === 'rm')).toHaveLength(1);
  });

  it('cancellation during container startup removes the container before releasing', async () => {
    let finishStart!: (value: DockerCommandResult) => void;
    let signalStart!: () => void;
    const started = new Promise<void>(resolve => { signalStart = resolve; });
    const calls: string[][] = [];
    const service = new DockerExecutionService({ instanceId: 'test' }, async args => {
      calls.push(args);
      if (args[0] === 'info') return ok('linux');
      if (args[0] === 'run') { signalStart(); return new Promise(resolve => { finishStart = resolve; }); }
      return ok();
    });
    await service.initialize();
    const sandbox = service.create(await scope('request-a'));
    const read = expect(sandbox.readFile('/workspace/a')).rejects.toThrow('停止');
    await started;
    let closed = false;
    const close = sandbox.close().then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    finishStart(ok('container'));
    await Promise.all([close, read]);
    expect(calls.some(args => args[0] === 'exec')).toBe(false);
    expect(calls.filter(args => args[0] === 'rm').map(args => args[2])).toEqual([sandbox.name]);
  });

  it('cancels a single startup waiter without interrupting shared container admission', async () => {
    const launching = deferred<void>();
    const launched = deferred<DockerCommandResult>();
    const fake = fakeDocker(async () => ok('ready'));
    const service = new DockerExecutionService({ instanceId: 'test' }, async (args, options) => {
      if (args[0] === 'run') { launching.resolve(); return launched.promise; }
      return fake.runner(args, options);
    });
    await service.initialize();
    const sandbox = service.create(await scope('request-a'));
    const abort = new AbortController();
    const waiter = expect(sandbox.readFile('/workspace/a', abort.signal)).rejects.toThrow('取消');
    await launching.promise;
    const other = sandbox.readFile('/workspace/b');
    abort.abort();
    await waiter;
    expect(fake.calls.some(call => call.args[0] === 'rm')).toBe(false);
    launched.resolve(ok());
    expect(await other).toEqual(Buffer.from('ready'));
    await sandbox.close();
  });

  it('destroys the scope on output/transport failures, but allows ordinary nonzero exit', async () => {
    let broken = false;
    const { calls, runner } = fakeDocker(async () => {
      if (broken) throw new Error('output sink failed');
      return { ...ok(), code: 2 };
    });
    const service = new DockerExecutionService({ instanceId: 'test' }, runner);
    await service.initialize();
    const sandbox = service.create(await scope('request-a'));
    expect(await sandbox.exec('exit 2', '/workspace', { onData() {} })).toEqual({ exitCode: 2 });
    broken = true;
    await expect(sandbox.exec('generate-output', '/workspace', { onData() {} })).rejects.toThrow('output sink');
    expect(calls.filter(call => call.args[0] === 'rm')).toHaveLength(1);
    await expect(sandbox.readFile('/workspace/a')).rejects.toThrow('停止');
  });

  it('cleans only labelled owned orphan containers, and disables execution on uncertain cleanup', async () => {
    const calls: string[][] = [];
    const service = new DockerExecutionService({ instanceId: 'test' }, async args => {
      calls.push(args);
      if (args[0] === 'info') return ok('linux');
      if (args[0] === 'ps') return ok('abcd1234abcd');
      if (args[0] === 'rm') return { ...ok(), code: 1 };
      return ok();
    });
    expect((await service.initialize()).available).toBe(false);
    expect(calls[1]).toEqual(['ps', '-aq', '--filter', `label=io.axon.sandbox.instance=${service.owner}`]);
    expect(calls[3]).toEqual(['ps', '-aq', '--no-trunc', '--filter', 'id=abcd1234abcd']);
  });
});

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('reaps a cancelled call in the released image and keeps its sibling usable', async () => {
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const helper = 'import time; time.sleep(60)';
  const service = new DockerExecutionService({ instanceId: randomUUID(), image, tmpfsMiB: 1 }, (args, options) =>
    runDocker(args, args.includes(helper) ? { ...options, timeoutMs: 1000 } : options));
  const request = await scope(randomUUID());
  const parent = new AbortController();
  try {
    expect(await service.initialize()).toEqual({ available: true });
    const active = service.create({ ...request, signal: parent.signal });
    const abort = new AbortController();
    let output = '';
    const ready = deferred<void>();
    const operation = active.exec('echo started; sleep 3; echo late > delayed-marker', '/workspace', {
      signal: abort.signal, onData(data) { output += data; if (output.includes('started')) ready.resolve(); },
    });
    await Promise.race([ready.promise, operation.then(() => { throw new Error('command ended before cancellation'); })]);
    const sibling = active.exec('sleep 1; echo sibling > sibling.txt', '/workspace', { onData() {} });
    const cancelled = expect(operation).rejects.toThrow('取消');
    abort.abort();
    await cancelled;
    await expect(sibling).resolves.toEqual({ exitCode: 0 });
    await expect(active.exec('sleep 10', '/workspace', { onData() {}, timeout: 0.3 })).rejects.toThrow('超过');
    await expect(active.runFileHelper(['-c', helper])).rejects.toThrow('超时');
    // Wait beyond the original delayed write to verify remote cleanup as well as the host rejection.
    await active.exec('sleep 2', '/workspace', { onData() {} });
    expect(await active.exists('/workspace/delayed-marker')).toBe(false);
    expect((await active.readFile('/workspace/sibling.txt')).toString()).toBe('sibling\n');
    await expect(active.writeFile('/workspace/oversize', 'x'.repeat(2 * 1024 * 1024))).rejects.toThrow('临时空间不足');
    expect(await active.exists('/workspace/oversize')).toBe(false);
    parent.abort();
    await active.close();
    await expect(active.readFile('/workspace/sibling.txt')).rejects.toThrow('停止');
  } finally { await service.close(); }
}, 45000);
