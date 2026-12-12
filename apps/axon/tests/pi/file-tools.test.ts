import { ReadFileState } from '../../src/pi/read-file-state.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { DockerExecutionService, type DockerRunner } from '../../src/execution/docker.js';
import type { FileService } from '../../src/files/service.js';
import { mapBashLogText, workspaceFileTools, writableFileTools } from '../../src/pi/file-tools.js';

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); });
const result = (text = '', code = 0) => ({ code, stdout: Buffer.from(text), stderr: Buffer.alloc(0) });
const longOutput = Buffer.from(Array.from({ length: 3000 }, (_, i) => `line ${i}: 一段需要保留的完整执行输出\n`).join(''));

async function setup(mode: 'success' | 'nonzero' | 'timeout' | 'cancel' = 'success') {
  const root = await mkdtemp(join(tmpdir(), 'pi-file-tools-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const logsDir = join(root, 'logs'), filesDir = join(root, 'files');
  await mkdir(logsDir); await mkdir(filesDir);
  const files = new Map<string, Buffer>();
  const paths: string[] = [];
  const hooks: { beforeStat?: (path: string) => void } = {};
  const controller = new AbortController();
  let finishCancelled!: (value: ReturnType<typeof result>) => void;
  const runner: DockerRunner = async (args, options) => {
    if (args[0] === 'info') return result('linux');
    if (args[0] === 'rm') { finishCancelled?.(result('', 137)); return result(); }
    if (args[0] !== 'exec') return result();
    if (args.includes('/opt/berserk/command.py')) {
      options!.onData!(longOutput);
      if (mode === 'cancel') {
        queueMicrotask(() => controller.abort());
        return new Promise(resolve => { finishCancelled = resolve; });
      }
      return result('', mode === 'nonzero' ? 7 : mode === 'timeout' ? 124 : 0);
    }
    const i = args.indexOf('/opt/berserk/files.py');
    const [operation, path, , detail] = args.slice(i + 1);
    paths.push(path);
    if (path.startsWith('/logs/') && operation === 'read') return { ...result(), stdout: await readFile(join(logsDir, path.slice('/logs/'.length))) };
    if (operation === 'read') {
      if (!files.has(path)) return { ...result('', 1), stderr: Buffer.from('文件不存在') };
      return { ...result(), stdout: files.get(path)! };
    }
    if (operation === 'write') { files.set(path, options!.input!); return result(); }
    if (operation === 'mkdir') return result();
    if (operation === 'exists') return result(String(path === '/workspace' || files.has(path)));
    if (operation === 'stat' && detail === 'full') {
      hooks.beforeStat?.(path);
      return result(JSON.stringify({ directory: path === '/workspace', mtimeMs: 100, size: files.get(path)?.length ?? 0 }));
    }
    if (operation === 'stat') return result(JSON.stringify({ directory: path === '/workspace' }));
    if (operation === 'ls') return result(JSON.stringify([...files.keys()].map(key => key.split('/').at(-1))));
    if (operation === 'find') return result(JSON.stringify([...files.keys()].map(key => key.slice('/workspace/'.length))));
    throw new Error(`Unexpected helper ${operation}`);
  };
  const execution = new DockerExecutionService({ instanceId: root }, runner);
  await execution.initialize();
  disposers.push(() => execution.close());
  const requestId = randomUUID();
  const scope = { requestId, workspaceDir: filesDir, logsDir, signal: controller.signal };
  const sandbox = execution.create(scope);
  const readState=new ReadFileState();
  const readonly = workspaceFileTools(sandbox,readState);
  const writableOptions = { readState, logsDir, requestId, workspaceId: randomUUID(), sessionId: randomUUID(),
    manager: SessionManager.inMemory('/workspace'), files: {} as FileService, signal: controller.signal, output() {} };
  const writable = writableFileTools(sandbox, writableOptions);
  const tools = [...readonly, ...writable];
  const call = async (name: string, args: Record<string, unknown>, callId = randomUUID(), onUpdate?: (value: unknown) => void) => {
    const tool = tools.find(tool => tool.name === name)!;
    return tool.execute(callId, args, controller.signal, onUpdate, { cwd: '/workspace' } as Parameters<typeof tool.execute>[4]);
  };
  return { execution, sandbox, readonly, writable, call, requestId, logsDir, files, paths, scope, readState, writableOptions, hooks };
}

describe('Pi public file factories', () => {
  it('routes read/write/edit/ls/find through virtual cwd and exposes only readonly tools to children', async () => {
    const env = await setup();
    expect(env.readonly.map(tool => tool.name)).toEqual(['read', 'ls', 'grep', 'find']);
    expect(env.writable.map(tool => tool.name)).toEqual(['write', 'edit', 'bash', 'file_output']);
    for (const tool of env.readonly) expect(tool.executionMode, tool.name).toBe('parallel');
    for (const tool of env.writable) expect(tool.executionMode, tool.name).toBe('sequential');
    await env.call('write', { path: 'report.md', content: '原始内容\n' });
    expect(env.files.get('/workspace/report.md')?.toString()).toBe('原始内容\n');
    await env.call('edit', { path: 'report.md', edits: [{ oldText: '原始', newText: '修订' }] });
    expect(env.files.get('/workspace/report.md')?.toString()).toBe('修订内容\n');
    expect(JSON.stringify(await env.call('read', { path: 'report.md' }))).toContain('修订内容');
    expect(JSON.stringify(await env.call('ls', { path: '.' }))).toContain('report.md');
    expect(JSON.stringify(await env.call('find', { pattern: '*.md', path: '.' }))).toContain('report.md');
    expect(env.paths.every(path => path === '/workspace' || path.startsWith('/workspace/'))).toBe(true);
  });

  it('rejects binary/image bytes instead of claiming a text model understood them', async () => {
    const env = await setup();
    env.files.set('/workspace/image.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    env.files.set('/workspace/document.docx', Buffer.from([80, 75, 0, 0]));
    await expect(env.call('read', { path: 'image.png' })).rejects.toThrow('不支持直接读取图像');
    await expect(env.call('read', { path: 'document.docx' })).rejects.toThrow('二进制');
  });

  it('can recover from a missing file without destroying the request container', async () => {
    const env = await setup();
    await expect(env.call('read', { path: 'missing.txt' })).rejects.toThrow('文件不存在');
    await env.call('write', { path: 'missing.txt', content: '已补建' });
    expect(JSON.stringify(await env.call('read', { path: 'missing.txt' }))).toContain('已补建');
  });

  for (const mode of ['success', 'nonzero', 'timeout', 'cancel'] as const) {
    it(`archives all ${mode} output and maps every native partial/result/error log path`, async () => {
      const env = await setup(mode);
      const callId = randomUUID();
      const filename = `${createHash('sha256').update(callId).digest('hex')}.log`;
      const virtual = `/logs/${env.requestId}/${filename}`;
      const updates: unknown[] = [];
      let actual: unknown;
      try { actual = await env.call('bash', { command: 'fixture', ...(mode === 'timeout' ? { timeout: 1 } : {}) }, callId, update => updates.push(update)); }
      catch (error) { actual = error instanceof Error ? error.message : error; }
      const projected = JSON.stringify({ updates, actual });
      expect(projected).not.toMatch(/\/[^\s"\]]*pi-bash-[a-f0-9]+\.log/);
      expect(projected).toContain(virtual);
      expect(updates.some(update => JSON.stringify(update).includes(virtual))).toBe(true);
      expect(await readFile(join(env.logsDir, env.requestId, filename))).toEqual(longOutput);
      if (mode === 'success') expect(typeof actual).toBe('object');
      else expect(typeof actual).toBe('string');
      if (mode === 'timeout' || mode === 'nonzero') {
        await env.call('write', { path: 'after-error.txt', content: 'can continue' });
        expect(JSON.stringify(await env.call('read', { path: 'after-error.txt' }))).toContain('can continue');
      }
      await env.sandbox.close();
      const next = env.execution.create({ ...env.scope, requestId: randomUUID(), signal: undefined });
      expect(await next.readFile(virtual)).toEqual(longOutput);
    });
  }

  it('does not leak a host storage path when the log cannot be created, and never executes bash', async () => {
    const env = await setup();
    await rm(env.logsDir, { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(env.logsDir, 'not a directory');
    await expect(env.call('bash', { command: 'should-not-run' })).rejects.toThrow('尚未启动命令');
  });

  it('maps native temporary paths with spaces in the configured temp directory', () => {
    const original = process.env.TMPDIR;
    process.env.TMPDIR = '/tmp/temp files';
    try { expect(mapBashLogText('[Full output: /tmp/temp files/pi-bash-0123456789abcdef.log]', '/logs/r/output.log')).toBe('[Full output: /logs/r/output.log]'); }
    finally { if (original === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = original; }
  });
});

describe('Pi file factory read-before-write evidence', () => {
  it('blocks blind writes and edits of existing files without changing their bytes', async () => {
    const env = await setup();
    env.files.set('/workspace/existing.txt', Buffer.from('original'));
    await expect(env.call('write', { path: 'existing.txt', content: 'overwrite' })).rejects.toThrow('尚未完整读取');
    await expect(env.call('edit', { path: 'existing.txt', edits: [{ oldText: 'original', newText: 'overwrite' }] })).rejects.toThrow('尚未完整读取');
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('original');
  });

  it('accepts complete reads, refreshes successful writes, and shares normalized paths', async () => {
    const env = await setup();
    env.files.set('/workspace/existing.txt', Buffer.from('original'));
    const read = await env.call('read', { path: './existing.txt' });
    expect(read.content).toEqual([{ type: 'text', text: 'original' }]);
    await env.call('edit', { path: '/workspace/existing.txt', edits: [{ oldText: 'original', newText: 'edited' }] });
    await env.call('write', { path: 'existing.txt', content: 'final' });
    expect(env.readState.get('existing.txt')).toMatchObject({ partial: false, size: 5, sha256: createHash('sha256').update('final').digest('hex') });
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('final');
  });

  it.each([{ limit: 1 }, { offset: 2 }])('does not authorize overwrite or edit after partial read %j', async slice => {
    const env = await setup();
    env.files.set('/workspace/existing.txt', Buffer.from('first\nsecond\nthird'));
    await env.call('read', { path: 'existing.txt', ...slice });
    expect(env.readState.get('existing.txt')?.partial).toBe(true);
    await expect(env.call('write', { path: 'existing.txt', content: 'overwrite' })).rejects.toThrow('尚未完整读取');
    await expect(env.call('edit', { path: 'existing.txt', edits: [{ oldText: 'first', newText: 'changed' }] })).rejects.toThrow('尚未完整读取');
    await env.call('read', { path: 'existing.txt' });
    await env.call('write', { path: 'existing.txt', content: 'complete read permits this' });
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('complete read permits this');
  });

  it('treats exact-line limit on a trailing-newline file as a complete read', async () => {
    const env = await setup();
    env.files.set('/workspace/two-lines.txt', Buffer.from('first\nsecond\n'));
    await env.call('read', { path: 'two-lines.txt', limit: 2 });
    expect(env.readState.get('two-lines.txt')?.partial).toBe(false);
    await env.call('write', { path: 'two-lines.txt', content: 'updated\n' });
    expect(env.files.get('/workspace/two-lines.txt')?.toString()).toBe('updated\n');
  });

  it('treats native byte truncation as a partial read even without offset or limit', async () => {
    const env = await setup();
    env.files.set('/workspace/large.txt', Buffer.from('x'.repeat(60_000)));
    const read = await env.call('read', { path: 'large.txt' });
    expect(JSON.stringify(read)).toContain('exceeds');
    expect(env.readState.get('large.txt')?.partial).toBe(true);
    await expect(env.call('write', { path: 'large.txt', content: 'blind overwrite' })).rejects.toThrow('尚未完整读取');
    expect(env.files.get('/workspace/large.txt')?.length).toBe(60_000);
  });

  it('requires rereading after an outside change with unchanged size and mtime', async () => {
    const env = await setup();
    env.files.set('/workspace/existing.txt', Buffer.from('one'));
    await env.call('read', { path: 'existing.txt' });
    env.files.set('/workspace/existing.txt', Buffer.from('two'));
    await expect(env.call('write', { path: 'existing.txt', content: 'overwrite' })).rejects.toThrow('已被其他操作修改');
    await expect(env.call('edit', { path: 'existing.txt', edits: [{ oldText: 'two', newText: 'three' }] })).rejects.toThrow('已被其他操作修改');
    await env.call('read', { path: 'existing.txt' });
    await env.call('edit', { path: 'existing.txt', edits: [{ oldText: 'two', newText: 'three' }] });
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('three');
  });

  it('retains session reads across freshly constructed request tool groups', async () => {
    const env = await setup();
    env.files.set('/workspace/existing.txt', Buffer.from('original'));
    await env.call('read', { path: 'existing.txt' });
    const next = env.execution.create({ ...env.scope, requestId: randomUUID() });
    const tools = writableFileTools(next, { ...env.writableOptions, requestId: randomUUID() });
    const write = tools.find(tool => tool.name === 'write')!;
    await write.execute(randomUUID(), { path: 'existing.txt', content: 'next request' }, env.scope.signal, undefined, { cwd: '/workspace' } as Parameters<typeof write.execute>[4]);
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('next request');
    const other = writableFileTools(next, { ...env.writableOptions, readState: new ReadFileState() }).find(tool => tool.name === 'write')!;
    await expect(other.execute(randomUUID(), { path: 'existing.txt', content: 'other session' }, env.scope.signal, undefined, { cwd: '/workspace' } as Parameters<typeof other.execute>[4])).rejects.toThrow('尚未完整读取');
  });

  it('hashes returned bytes rather than a concurrent version observed during stat', async () => {
    const env = await setup();
    const original = Buffer.from('original bytes');
    env.files.set('/workspace/existing.txt', original);
    env.hooks.beforeStat = path => { if (path === '/workspace/existing.txt') env.files.set(path, Buffer.from('concurrent bytes')); };
    const read = await env.call('read', { path: 'existing.txt' });
    expect(read.content).toEqual([{ type: 'text', text: 'original bytes' }]);
    expect(env.readState.get('existing.txt')).toMatchObject({ sha256: createHash('sha256').update(original).digest('hex'), size: original.length });
    delete env.hooks.beforeStat;
    await expect(env.call('write', { path: 'existing.txt', content: 'overwrite unseen bytes' })).rejects.toThrow('已被其他操作修改');
    expect(env.files.get('/workspace/existing.txt')?.toString()).toBe('concurrent bytes');
  });
});
