import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DockerExecutionService } from '../../src/execution/docker.js';
import { sandboxInstanceId, normalizeHostMountRoot, resolveHostMountSource } from '../../src/execution/host-mount.js';

describe('DooD host mount path translation', () => {
  it('validates host mount roots and rejects unsafe values', () => {
    expect(normalizeHostMountRoot('/srv/axon/prod/data/')).toBe('/srv/axon/prod/data');
    for (const invalid of ['', 'relative/data', '/', '/srv/axon,bad', '/srv/axon\nbad']) {
      expect(() => normalizeHostMountRoot(invalid)).toThrow('LAB_HOST_DATA_DIR');
    }
  });

  it('translates subdirectories including capability trials and fails closed on out-of-root paths', async () => {
    const containerRoot = await mkdtemp(join(tmpdir(), 'axon-container-data-'));
    const outsideRoot = await mkdtemp(join(tmpdir(), 'axon-outside-'));
    try {
      const workspace = join(containerRoot, 'workspaces', 'w1', 'files');
      const trialWorkspace = join(containerRoot, 'capabilities', 'trials', 't1', 'data', 'workspaces', 'w2', 'files');
      const scanDir = join(containerRoot, 'tmp', 'axon-skill-scan-abc');
      await mkdir(workspace, { recursive: true });
      await mkdir(trialWorkspace, { recursive: true });
      await mkdir(scanDir, { recursive: true });

      const mapping = { containerRoot, hostRoot: '/srv/axon/instance-a/data' };
      const owners = [
        sandboxInstanceId(containerRoot, mapping),
        sandboxInstanceId(containerRoot, { ...mapping, hostRoot: '/srv/axon/instance-b/data' }),
        sandboxInstanceId(join(containerRoot, 'capabilities/trials/t1/data'), mapping),
      ].map(instanceId => new DockerExecutionService({ instanceId }).owner);
      expect(new Set(owners).size).toBe(3);
      expect(sandboxInstanceId(containerRoot, mapping)).toBe(sandboxInstanceId(mapping.hostRoot));
      expect(resolveHostMountSource(await realpath(workspace))).toBe(await realpath(workspace));
      expect(resolveHostMountSource(await realpath(workspace), mapping))
        .toBe('/srv/axon/instance-a/data/workspaces/w1/files');
      expect(resolveHostMountSource(await realpath(trialWorkspace), mapping))
        .toBe('/srv/axon/instance-a/data/capabilities/trials/t1/data/workspaces/w2/files');
      expect(resolveHostMountSource(await realpath(scanDir), mapping))
        .toBe('/srv/axon/instance-a/data/tmp/axon-skill-scan-abc');

      const outsideReal = await realpath(outsideRoot);
      expect(() => resolveHostMountSource(outsideReal, mapping)).toThrow('不在受控数据目录');
    } finally {
      await rm(containerRoot, { recursive: true, force: true });
      await rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it.each([false, true])('passes only authorized host bind paths into docker run (isolated=%s)', async isolated => {
    const containerRoot = await mkdtemp(join(tmpdir(), 'axon-dood-sandbox-'));
    try {
      const projectDir = join(containerRoot, 'workspaces', 'ws-1', 'files');
      const session = join(containerRoot, 'file-storage', 'ws-1', 'sessions', 'chat-a');
      const workspaceDir = isolated ? join(session, 'work') : projectDir;
      const logsDir = isolated ? join(session, 'logs') : join(containerRoot, 'file-storage', 'ws-1', 'executions');
      const inputsDir = join(session, 'inputs');
      const skillsDir = join(containerRoot, 'request-skills', 'req-1');
      await Promise.all([
        mkdir(workspaceDir, { recursive: true }),
        mkdir(logsDir, { recursive: true }),
        mkdir(skillsDir, { recursive: true }),
        mkdir(projectDir, { recursive: true }),
        mkdir(inputsDir, { recursive: true }),
      ]);

      const calls: string[][] = [];
      const service = new DockerExecutionService(
        {
          instanceId: 'instance-1',
          hostMountMapping: { containerRoot, hostRoot: '/srv/axon/prod/data' },
        },
        async (args, options) => {
          calls.push(args);
          if (args[0] === 'info') return { code: 0, stdout: Buffer.from('linux\n'), stderr: Buffer.alloc(0) };
          if (args[0] === 'ps') return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
          if (args[0] === 'exec' && options?.completionMarker) {
            return { code: 0, stdout: Buffer.from('true'), stderr: Buffer.from(options.completionMarker) };
          }
          return { code: 0, stdout: Buffer.from('ok'), stderr: Buffer.alloc(0) };
        },
      );

      expect((await service.initialize()).available).toBe(true);
      const sandbox = service.create({ requestId: 'req-1', workspaceDir, logsDir, skillsDir, inputsDir, ...(isolated ? { projectDir } : {}) });
      expect(sandbox.name).toMatch(/^axon-sandbox-[0-9a-f]{24}-req-1$/);
      expect(await sandbox.exists('/workspace/readme.md')).toBe(true);

      const runCall = calls.find(args => args[0] === 'run')!;
      expect(runCall).toContain(`io.axon.sandbox.instance=${service.owner}`);
      expect(runCall).toContain('io.axon.sandbox.request=req-1');
      expect(runCall).toContain('axon-file-runtime:java17-1');
      const storage = 'type=bind,src=/srv/axon/prod/data/file-storage/ws-1';
      const chat = storage + '/sessions/chat-a';
      const project = 'type=bind,src=/srv/axon/prod/data/workspaces/ws-1/files';
      expect(runCall.filter(arg => arg.startsWith('type=bind,'))).toEqual([
        (isolated ? chat + '/work' : project) + ',dst=/workspace',
        (isolated ? chat + '/logs' : storage + '/executions') + ',dst=/logs,readonly',
        chat + '/inputs,dst=/inputs,readonly',
        ...(isolated ? [project + ',dst=/project,readonly'] : []),
        'type=bind,src=/srv/axon/prod/data/request-skills/req-1,dst=/skills,readonly',
      ]);
      await expect(sandbox.writeFile('/inputs/overwrite', 'bad')).rejects.toThrow('只读');
      await expect(sandbox.mkdir('/project/folder')).rejects.toThrow('只读');
      if (!isolated) await expect(sandbox.readFile('/project/file')).rejects.toThrow('未挂载');
      await sandbox.close();
      await symlink(workspaceDir, join(session, 'alias'));
      for (const dir of [workspaceDir, join(session, 'alias'), containerRoot]) {
        const unsafe = service.create({requestId: 'bad', workspaceDir, logsDir, inputsDir: dir});
        await expect(unsafe.readFile('/workspace/file')).rejects.toThrow();
        await unsafe.close();
      }
      expect(calls.filter(args => args[0] === 'run')).toHaveLength(1);
    } finally {
      await rm(containerRoot, { recursive: true, force: true });
    }
  });
});
