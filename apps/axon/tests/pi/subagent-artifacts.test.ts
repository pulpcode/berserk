import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, expect, it, vi } from 'vitest';
import { DockerExecutionService } from '../../src/execution/docker.js';
import { SharedRequestSandboxScope } from '../../src/execution/subagent-scope.js';
import { SessionService } from '../../src/session/session-service.js';
import { fakeRuntime, testConfig } from './fake-runtime.js';
import { FileService } from '../../src/files/service.js';
import { openSubagentArtifact, saveSubagentArtifact, subagentArtifactPromoteTool, subagentArtifactSaveTool } from '../../src/pi/subagent-artifacts.js';
import { WorkspaceStore } from '../../src/workspaces/store.js';

const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'berserk-candidates-')); directories.push(dir);
  const store = await WorkspaceStore.open(dir);
  const files = new FileService(store);
  await files.initialize();
  const owner = { workspaceId: store.get().id, sessionId: randomUUID(), seatId: 'test-seat', requestId: randomUUID(), subagentId: randomUUID() };
  await store.bind(owner.sessionId, owner.workspaceId, owner.seatId);
  const storage = join(files.storageDirectory(owner.workspaceId), 'subagent-artifacts', owner.requestId, owner.subagentId);
  return { files, owner, storage, store, dir };
}

it('extracts binary candidates through the scope and reopens the same verified bytes after restart', async () => {
  const { files, owner, storage, dir } = await setup();
  const bytes = Buffer.from([255, 128, 0, 1]);
  const scope = { extractArtifact: vi.fn(async () => bytes) };
  const record = vi.fn();
  const save = subagentArtifactSaveTool(files, owner, scope, record);
  expect(save).toMatchObject({ name: 'subagent_artifact_save', executionMode: 'sequential' });
  const controller = new AbortController();
  const { details: { artifact } } = await save.execute('save', { path: 'out/table.bin', description: '原始结果' }, controller.signal, undefined, {} as never);
  expect(record).toHaveBeenCalledWith(artifact);
  expect(scope.extractArtifact).toHaveBeenCalledWith('out/table.bin', 20 * 1024 * 1024, controller.signal);
  expect(artifact).toMatchObject({ kind: 'file', size: bytes.length, name: 'table.bin', hash: createHash('sha256').update(bytes).digest('hex') });
  expect(await readFile(join(storage, artifact.artifactId + '-table.bin'))).toEqual(bytes);
  const reopened = new FileService(await WorkspaceStore.open(dir));
  expect(await buffer((await openSubagentArtifact(reopened, owner, artifact.artifactId, artifact)).stream)).toEqual(bytes);
  expect((await files.list(owner.workspaceId)).entries).toEqual([]);
});

it('enforces byte and concurrent per-child count limits without using a slot for failed extraction', async () => {
  const { files, owner } = await setup();
  const big = '字'.repeat(Math.ceil(20 * 1024 * 1024 / 3));
  await expect(saveSubagentArtifact(files, owner, { kind: 'full_output', text: big })).rejects.toMatchObject({ statusCode: 413 });
  const fail = { extractArtifact: async () => { throw new Error('无法提取'); } };
  await expect(saveSubagentArtifact(files, owner, { kind: 'file', path: 'bad.txt', scope: fail })).rejects.toThrow('无法提取');
  await expect(saveSubagentArtifact(files, owner, { kind: 'full_output', name: '../file.txt', text: 'x' })).rejects.toThrow();
  const metadata = { name: '"'.repeat(218), description: '\u0000'.repeat(2000) };
  const saves = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => saveSubagentArtifact(files, owner, { ...metadata, kind: 'full_output', text: '正文' + i })));
  expect(saves.filter(item => item.status === 'fulfilled')).toHaveLength(10);
  for (const result of saves) {
    if (result.status === 'rejected') expect(result.reason.code).toBe('SUBAGENT_ARTIFACT_LIMIT');
    else expect((await openSubagentArtifact(files, owner, result.value.artifactId)).size).toBe(result.value.size);
  }
  expect(await saveSubagentArtifact(files, { ...owner, subagentId: randomUUID() }, { kind: 'full_output', text: '正文' }))
    .toMatchObject({ name: 'full-result.md', kind: 'full_output', size: 6 });
});

it('verifies persistent ownership, digest and regular-file constraints before serving content', async () => {
  const { files, owner, storage, store } = await setup();
  const ref = await saveSubagentArtifact(files, owner, { kind: 'full_output', text: 'original' });
  const otherSession = randomUUID();
  await store.bind(otherSession, owner.workspaceId);
  for (const foreign of [{ sessionId: otherSession }, { subagentId: randomUUID() }, { requestId: randomUUID() }, { seatId: 'other' }, { workspaceId: randomUUID() }]) {
    await expect(openSubagentArtifact(files, { ...owner, ...foreign }, ref.artifactId)).rejects.toMatchObject({ statusCode: 404 });
  }
  const path = join(storage, ref.artifactId + '-' + ref.name);
  await writeFile(path, 'modified'); // Same size, different bytes.
  await expect(openSubagentArtifact(files, owner, ref.artifactId)).rejects.toMatchObject({ statusCode: 409 });
  await unlink(path);
  const ordinary = join(files.filesDirectory(owner.workspaceId), 'source.txt');
  await writeFile(ordinary, 'original'); await symlink(ordinary, path);
  await expect(openSubagentArtifact(files, owner, ref.artifactId)).rejects.toMatchObject({ statusCode: 409 });
});

it('promotes only current delegated output, authorizes delivery, never overwrites and publishes a frozen FileOutput', async () => {
  const { files, owner } = await setup();
  const ref = await saveSubagentArtifact(files, owner, { kind: 'full_output', text: '# 结果' });
  const options = { children: () => [{ parentRequestId: owner.requestId, subagentId: owner.subagentId, artifacts: [ref] }], authorize: vi.fn(), output: vi.fn() };
  const promote = subagentArtifactPromoteTool(files, owner, options);
  expect(promote).toMatchObject({ name: 'subagent_artifact_promote', executionMode: 'sequential' });
  const call = (params: Parameters<typeof promote.execute>[1]) => promote.execute('promote-call', params, undefined, undefined, {} as never);
  const foreign = subagentArtifactPromoteTool(files, { ...owner, requestId: randomUUID() }, options);
  await expect(foreign.execute('foreign', { artifactId: ref.artifactId }, undefined, undefined, {} as never)).rejects.toMatchObject({ statusCode: 404 });
  await expect(call({ artifactId: ref.artifactId, targetPath: '../outside.md' })).rejects.toThrow();
  options.authorize.mockImplementationOnce(() => { throw new Error('无交付权限'); });
  const target = join(files.filesDirectory(owner.workspaceId), 'final.md');
  await expect(call({ artifactId: ref.artifactId, targetPath: 'final.md', deliverToUser: true })).rejects.toThrow('无交付权限');
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
  const result = await call({ artifactId: ref.artifactId, targetPath: '/workspace/final.md', deliverToUser: true });
  expect(await readFile(target, 'utf8')).toBe('# 结果');
  expect(options.output).toHaveBeenCalledWith(expect.objectContaining({ path: 'final.md', hash: ref.hash, requestId: owner.requestId, toolCallId: 'promote-call' }));
  await writeFile(target, '更改后的正式文件');
  await expect(call({ artifactId: ref.artifactId, targetPath: 'final.md' })).rejects.toMatchObject({ code: 'FILE_EXISTS' });
  expect(await readFile(target, 'utf8')).toBe('更改后的正式文件');
  const frozen = await files.openDownload(owner.workspaceId, result.details.file!.downloadId, owner.seatId);
  expect((await buffer(frozen.stream)).toString()).toBe('# 结果');
  const results = await Promise.allSettled([call({ artifactId: ref.artifactId }), call({ artifactId: ref.artifactId })]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(options.output).toHaveBeenCalledTimes(1);
});

it('keeps the installed file when delivery loses authority or sees changed bytes, without returning an unrelated receipt', async () => {
  const { files, owner } = await setup();
  const ref = await saveSubagentArtifact(files, owner, { kind: 'full_output', text: 'verified' });
  const target = join(files.filesDirectory(owner.workspaceId), 'report.md');
  const install = files.installArtifact.bind(files);
  const controller = new AbortController();
  const options = { children: () => [{ parentRequestId: owner.requestId, subagentId: owner.subagentId, artifacts: [ref] }], authorize: vi.fn(), output: vi.fn() };
  const promote = subagentArtifactPromoteTool(files, owner, options);
  const call = (signal?: AbortSignal) => promote.execute('call', { artifactId: ref.artifactId, targetPath: 'report.md', deliverToUser: true }, signal, undefined, {} as never);
  const aborted = AbortSignal.abort();
  await expect(call(aborted)).rejects.toThrow();
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' });
  const installing = vi.spyOn(files, 'installArtifact').mockImplementationOnce(async (...args) => {
    await install(...args);
    controller.abort();
  });
  await expect(call(controller.signal)).rejects.toThrow('已复制');
  expect(await readFile(target, 'utf8')).toBe('verified');
  await expect(call()).rejects.toMatchObject({ code: 'FILE_EXISTS' });
  await unlink(target);
  installing.mockImplementationOnce(async (...args) => {
    await install(...args);
    await writeFile(target, 'changed');
  });
  await expect(call()).rejects.toThrow('交付未确认');
  expect(await readFile(target, 'utf8')).toBe('changed');
  await unlink(target);
  await writeFile(join(files.filesDirectory(owner.workspaceId), 'prior.txt'), 'verified');
  const prior = await files.publish(owner.workspaceId, { sessionId: owner.sessionId, requestId: owner.requestId, toolCallId: 'call', path: 'prior.txt' }, undefined, owner.seatId);
  await expect(call()).rejects.toThrow('交付未确认');
  expect(await readFile(target, 'utf8')).toBe('verified');
  expect(await buffer((await files.openDownload(owner.workspaceId, prior.downloadId, owner.seatId)).stream)).toEqual(Buffer.from('verified'));
  expect(options.output).not.toHaveBeenCalled();
});


it.each(['save', 'promote'] as const)('stops inference and preserves the session when %s finds damaged host evidence', async stage => {
  const dir = await mkdtemp(join(tmpdir(), 'subagent-evidence-failure-'));
  directories.push(dir);
  const config = testConfig(dir);
  const execution = new DockerExecutionService({ instanceId: dir }, async ([cmd]) => ({
    code: 0, stdout: Buffer.from(cmd === 'info' ? 'linux' : ''), stderr: Buffer.alloc(0),
  }));
  const extract = vi.spyOn(SharedRequestSandboxScope.prototype, 'extractArtifact').mockResolvedValue(Buffer.from('verified'));
  let lab: SessionService | undefined;
  let sessionId = '';
  let corrupted = false;
  try {
    const call = (name: string, args: Record<string, unknown>) => ({ tools: [{ name, arguments: args }] });
    const provider = await fakeRuntime(config, (context, index) => {
      if (index === 0) return call('subagent', { agent: 'draft-worker', task: '整理文本' });
      if (index === 1) return call('subagent_artifact_save', { path: 'notes.txt' });
      if (index === 2 && stage === 'promote') return { text: '候选已登记。' };
      const session = lab!.get(sessionId);
      const child = session.subagents![0];
      const storage = join(lab!.files.storageDirectory(session.workspaceId), 'subagent-artifacts', child.parentRequestId, child.subagentId);
      if (corrupted) return { text: 'unexpected followup' };
      corrupted = true;
      if (stage === 'save') {
        writeFileSync(join(storage, 'index.json'), 'invalid json');
        return call('subagent_artifact_save', { path: 'revised.txt' });
      }
      const artifact = child.artifacts![0];
      writeFileSync(join(storage, artifact.artifactId + '-' + artifact.name), 'modified');
      expect(context.messages.at(-1)?.role).toBe('toolResult');
      return call('subagent_artifact_promote', { artifactId: artifact.artifactId });
    });
    lab = await SessionService.create(config, provider.runtime, execution);
    await lab.capabilities.registerExpert({expertId:'draft-worker', releaseVersion:'1.0.0', name:'草稿校对',
      description:'整理文档候选', instructions:'检查本轮草稿。', modes:['delegated'], selectable:false, system:false,
      allowedTools:['subagent_artifact_save'], skills:[]});
    sessionId = (await lab.createSession()).id;
    await lab.start(sessionId, '请整理草稿。').run(() => {});
    expect(extract).toHaveBeenCalledTimes(1);
    expect(corrupted).toBe(true);
    const result = lab.get(sessionId);
    expect(result.lastResult?.status).toBe('failed');
    expect(result.recoveryWarning).toBeTruthy();
    expect(() => lab!.start(sessionId, '继续')).toThrow();
    expect(provider.calls.length).toBe(stage === 'save' ? 3 : 4);
  } finally {
    extract.mockRestore();
    await lab?.close();
  }
});
