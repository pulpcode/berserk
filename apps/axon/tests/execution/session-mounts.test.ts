import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DockerExecutionService } from '../../src/execution/docker.js';
import { SharedRequestSandboxScope } from '../../src/execution/subagent-scope.js';

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('keeps sent inputs, work and logs local to a chat and only shares the read-only project', async () => {
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const service = new DockerExecutionService({ instanceId: randomUUID(), image });
  const root = await mkdtemp(join(tmpdir(), 'axon-session-mounts-'));
  const projectDir = join(root, 'project');
  const scope = async (session: string) => {
    const dirs = { workspaceDir: join(root, session, 'work'), logsDir: join(root, session, 'logs'), inputsDir: join(root, session, 'inputs') };
    await Promise.all(Object.values(dirs).map(dir => mkdir(dir, {recursive: true})));
    return { ...dirs, projectDir, requestId: randomUUID() };
  };
  try {
    expect(await service.initialize()).toEqual({available: true});
    const a = await scope('a');
    const b = await scope('b');
    const inputId = randomUUID();
    const input = '/inputs/' + inputId + '/sample.md';
    await mkdir(projectDir);
    await mkdir(join(a.inputsDir, inputId));
    await writeFile(join(a.inputsDir, inputId, 'sample.md'), 'private\n');
    await writeFile(join(a.logsDir, 'private.log'), 'history');
    await writeFile(join(projectDir, 'sample.md'), 'shared\n');
    await symlink('/workspace/report.md', join(projectDir, 'alias'));
    await writeFile(join(root, 'draft'), 'unsubmitted');
    const first = service.create(a);
    expect((await first.readFile(input)).toString()).toBe('private\n');
    expect((await first.readFile('/project/sample.md')).toString()).toBe('shared\n');
    expect((await first.stat(input)).size).toBe(8);
    expect(await first.readdir('/inputs')).toEqual([inputId]);
    expect(await first.glob('*.md', '/project', { ignore: [], limit: 10 })).toEqual(['sample.md']);
    expect(JSON.stringify(await first.grep('/inputs', { pattern: 'private' }))).toContain('sample.md');
    expect((await first.readFile('/logs/private.log')).toString()).toBe('history');
    const options = { onData() {}, timeout: 10 };
    expect(await first.exec('cp ' + input + ' report.md', '/workspace', options)).toEqual({exitCode: 0});
    await expect(first.readFile('/project/alias')).rejects.toThrow();
    await expect(first.readFile('/inputs/../draft')).rejects.toThrow();
    for (const path of [input, '/project/sample.md', '/logs/private.log']) {
      await expect(first.writeFile(path, 'changed')).rejects.toThrow();
      expect((await first.exec('echo changed > ' + path, '/workspace', options)).exitCode).not.toBe(0);
    }
    const child = new SharedRequestSandboxScope(first, 'child-a');
    expect((await child.readFile(input)).toString()).toBe('private\n');
    expect((await child.readFile('/project/sample.md')).toString()).toBe('shared\n');
    await expect(child.writeWorkFile(input, 'changed')).rejects.toThrow();
    await expect(child.extractArtifact('/project/sample.md', 64)).rejects.toThrow();
    expect(await child.exec('cat ' + input + ' /project/sample.md | wc -l > count', options)).toEqual({ exitCode: 0 });
    expect((await child.readFile('count')).toString().trim()).toBe('2');
    await child.dispose();
    await first.close();
    const second = service.create(b);
    expect(await second.readdir('/inputs')).toEqual([]);
    expect(await second.readdir('/logs')).toEqual([]);
    expect(await second.readdir('/workspace')).toEqual([]);
    expect((await second.readFile('/project/sample.md')).toString()).toBe('shared\n');
    await second.close();
    const resumed = service.create({ ...a, requestId: randomUUID() });
    expect((await resumed.readFile('/workspace/report.md')).toString()).toBe('private\n');
    expect((await resumed.readFile(input)).toString()).toBe('private\n');
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
}, 120000);
