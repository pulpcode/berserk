import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateCommand, evaluateSubagentCommand, inspectionPipeline } from '../../src/execution/command-policy.js';
import { DockerExecutionService, type RequestSandbox } from '../../src/execution/docker.js';
import { SharedRequestSandboxScope } from '../../src/execution/subagent-scope.js';

const work = '/workspace/.axon-subagents/request-a/child-a';
const temporary: string[] = [];
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'subagent-scope-test-'));
  temporary.push(root);
  return root;
}
afterEach(async () => { await Promise.all(temporary.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('child entry policy', () => {
  it.each([
    'python /workspace/analyze.py', 'wc -l /workspace/input | sort > counts', 'echo result >> /tmp/output',
    'touch new', 'mkdir -p nested', 'cp /workspace/input out', 'mv scratch.old scratch.new',
    'tee cut.txt', 'printf ok > ' + work + '/result',
  ])('allows %s', command => { expect(evaluateSubagentCommand(command, work).decision).toBe('allow'); });
  it.each([
    'sudo ls', 'mkdir /workspace/public', 'touch /workspace/public',
    'cp a /workspace/public', 'cp --target-directory=/workspace a', 'mv /workspace/public moved',
    'tee -a /workspace/public', "sed -i 's/b/c/' /workspace/public", 'echo hello > /workspace/public',
    'printf ok >> /workspace/.axon-subagents/request-a/other/report',
    "sed -n 'w /workspace/public' input", "sed 's/a/b/w /workspace/public' input",
    'uniq input /workspace/public', 'echo x >& /workspace/public', 'echo hello > ../report', 'sort -o /workspace/public input', 'env tool=1 touch /workspace/public',
  ])('denies %s without prompting', command => { expect(evaluateSubagentCommand(command, work).decision).toBe('deny'); });
  it.each(['bash /workspace/analyze.sh', "sed -i 's/b/c/' report", 'rm anything', 'python -c "print(1)"'])('preserves review for parent-engine routing: %s', command => {
    expect(evaluateSubagentCommand(command, work)).toMatchObject({ decision: 'ask', isReadOnly: false });
  });
  it('preserves parent policy and rejects an invalid child root', () => {
    expect(evaluateCommand('touch /workspace/public').decision).toBe('allow');
    expect(evaluateCommand('rm /workspace/public').decision).toBe('ask');
    expect(evaluateSubagentCommand('echo ok', '/workspace').decision).toBe('deny');
  });
  it('supports numeric -n/-c forms on head and tail in the portable inspection pipeline', () => {
    expect(inspectionPipeline('head -n 20 /workspace/input')).toEqual({
      commands: [{ name: 'head', flags: ['-n', '20'], literals: [], files: ['/workspace/input'] }],
    });
    expect(inspectionPipeline('tail -n +2 /workspace/input | head -c64')).toEqual({
      commands: [
        { name: 'tail', flags: ['-n', '+2'], literals: [], files: ['/workspace/input'] },
        { name: 'head', flags: ['-c64'], literals: [], files: [] },
      ],
    });
    expect(inspectionPipeline('head -n /workspace/input')).toBeUndefined();
    expect(inspectionPipeline('tail -n')).toBeUndefined();
  });
  it('adapts Landlock masks across ABI 1-6 and blocks O_RDONLY|O_TRUNC in legacy seccomp fallback', () => {
    const script = fileURLToPath(new URL('../../src/execution/subagent-command.py', import.meta.url));
    const check = `
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location('subagent_command', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
assert mod.handled_fs_mask(1) == (1 << 13) - 1
assert mod.handled_fs_mask(2) == (1 << 14) - 1
assert mod.handled_fs_mask(3) == (1 << 15) - 1
assert mod.handled_fs_mask(5) == (1 << 16) - 1
assert mod.ruleset_attr_size(1) == 8 and mod.ruleset_attr_size(3) == 8
assert mod.ruleset_attr_size(4) == 16 and mod.ruleset_attr_size(6) == 24
for abi in (1, 2, 3, 4, 5, 6):
    assert (mod.work_access_mask(abi) & ~mod.handled_fs_mask(abi)) == 0
rules = mod.legacy_open_flag_rules()
def matched(flags):
    return sum(1 for mask, expected in rules if (flags & mask) == expected)
for acc in (os.O_RDONLY, os.O_WRONLY, os.O_RDWR, 3):
    for trunc in (0, os.O_TRUNC):
        for extra in (0, os.O_CREAT, os.O_CLOEXEC):
            flags = acc | trunc | extra
            hits = matched(flags)
            if trunc and acc not in (os.O_WRONLY, os.O_RDWR):
                assert hits == 0, f'must deny {flags:#x}'
            else:
                assert hits == 1, f'must match exactly one rule for {flags:#x}, got {hits}'
client_sockets = set(mod.client_socket_syscalls())
assert 'connect' in client_sockets and 'socket' not in client_sockets
assert client_sockets.isdisjoint({'bind', 'listen', 'accept', 'accept4'})
import socket as py_sock
socket_rules = set(mod.client_socket_rules())
assert (py_sock.AF_INET, py_sock.SOCK_STREAM) in socket_rules
assert all(t != py_sock.SOCK_RAW for _, t in socket_rules)
`;
    execFileSync('python3', ['-I', '-c', check, script]);
  });
});

it('binds helper paths and byte limits, refuses siblings and cleans only its owned directory', async () => {
  const root = await workspace();
  const request = join(root, '.axon-subagents', 'request-a');
  await mkdir(join(request, 'child-b'), { recursive: true });
  const helper = vi.fn(async (args: string[]) => {
    if (args[2] === 'create') await mkdir(join(request, 'child-a'));
    return Buffer.from([0, 255]);
  });
  const sandbox = { maxReadBytes: 4, scope: { workspaceDir: root, requestId: 'request-a' }, runFileHelper: helper } as unknown as RequestSandbox;
  const child = new SharedRequestSandboxScope(sandbox, 'child-a');
  await Promise.all([child.ensureWorkDir(), child.ensureWorkDir()]);
  expect(helper).toHaveBeenCalledTimes(1);
  for (const path of ['../escape', '/workspace/input', '/tmp/temp', work + '/../child-b/secret', 'nested\\secret']) {
    await expect(child.writeWorkFile(path, 'bad')).rejects.toThrow();
    await expect(child.editWorkFile(path, 'a', 'b')).rejects.toThrow();
    await expect(child.extractArtifact(path, 2)).rejects.toThrow();
  }
  await expect(child.readFile('/workspace/.AXON-SUBAGENTS/request-a/child-b/secret')).rejects.toThrow();
  expect(helper).toHaveBeenCalledTimes(1);
  await child.readFile('/workspace/input');
  expect(helper.mock.calls.at(-1)?.[0].slice(2, 4)).toEqual(['read', '/workspace/input']);
  expect(await child.extractArtifact('blob', 2)).toEqual(Buffer.from([0, 255]));
  expect(helper.mock.calls.at(-1)?.[0].slice(2)).toEqual(['read', work + '/blob', '2']);
  await child.extractArtifact('blob', 100);
  expect(helper.mock.calls.at(-1)?.[0].at(-1)).toBe('4');
  await child.dispose();
  expect(await readdir(request)).toEqual(['child-b']);
  await expect(child.writeWorkFile('later', 'bad')).rejects.toThrow();
});

it.skipIf(process.env.LAB_TEST_LOCKED_DOCKER !== '1')('runs restricted analysis, verifies links and extracts binary data on the released image', async () => {
  const { image } = JSON.parse(await readFile(new URL('../../../../release/sandbox-image.json', import.meta.url), 'utf8'));
  const root = await workspace();
  const seat = join(root, 'seat');
  const logs = join(root, 'logs');
  await Promise.all([mkdir(seat), mkdir(logs)]);
  const service = new DockerExecutionService({ instanceId: randomUUID(), image });
  try {
    expect(await service.initialize()).toEqual({ available: true });
    const sandbox = service.create({ requestId: 'request-a', workspaceDir: seat, logsDir: logs });
    const child = new SharedRequestSandboxScope(sandbox, 'child-a');
    const scratch = join(seat, '.axon-subagents', 'request-a', 'child-a');
    const sibling = new SharedRequestSandboxScope(sandbox, 'child-b');
    await sibling.writeWorkFile('private', 'private');
    await writeFile(join(seat, 'input'), 'first\nsecond\n');
    const binary = Buffer.from([0, 255, 127, 13]);
    await child.writeWorkFile('nested/blob', binary);
    expect(await child.extractArtifact('nested/blob', 4)).toEqual(binary);
    await expect(child.extractArtifact('nested/blob', 3)).rejects.toThrow('上限');
    await child.writeWorkFile('report', 'existing');
    await child.editWorkFile('report', 'existing', 'done');
    expect((await child.readFile('report')).toString()).toBe('done');
    await expect(child.editWorkFile('report', 'absent', 'bad')).rejects.toThrow('唯一');
    await expect(child.readFile(sibling.workRoot + '/private')).rejects.toThrow();
    const outputs: Buffer[] = [];
    const options = { onData: (data: Buffer) => { outputs.push(data); }, timeout: 5 };
    expect(await child.exec('cat /workspace/input | wc -l > count', options)).toEqual({ exitCode: 0 });
    expect((await child.readFile('count')).toString().trim()).toBe('2');
    expect(await child.exec('printf ok > /tmp/temp', options)).toEqual({ exitCode: 0 });
    for (const command of ['pwd > location', 'ls -a /workspace > listing', 'mkdir -p extra',
      'touch extra/empty', 'cp /workspace/input extra/copy', 'mv extra/copy extra/moved',
      "echo changed | tee -a extra/moved", "sed -n '1p' extra/moved > line",
      'head -n 1 extra/moved > head-line', 'tail -n +2 extra/moved > tail-lines']) {
      expect((await child.exec(command, options)).exitCode, command).toBe(0);
    }
    expect((await child.readFile('location')).toString().trim()).toBe(child.workRoot);
    expect((await child.readFile('listing')).toString().trim()).toBe('input');
    expect((await child.readFile('line')).toString()).toBe('first\n');
    expect((await child.readFile('head-line')).toString()).toBe('first\n');
    expect((await child.readFile('tail-lines')).toString()).toBe('second\nchanged\n');
    expect((await child.readFile('extra/moved')).toString()).toBe('first\nsecond\nchanged\n');
    await expect(child.exec('echo bad > /workspace/input', options)).rejects.toThrow();
    await symlink('report', join(scratch, 'alias'));
    await link(join(seat, 'input'), join(scratch, 'external'));
    for (const path of ['alias', 'external']) {
      await expect(child.extractArtifact(path, 64)).rejects.toThrow();
      await expect(child.writeWorkFile(path, 'bad')).rejects.toThrow();
      expect((await child.exec('echo bad > ' + path, options)).exitCode).not.toBe(0);
    }
    expect(await readFile(join(seat, 'input'), 'utf8')).toBe('first\nsecond\n');
    await child.dispose();
    expect(await readdir(join(seat, '.axon-subagents', 'request-a'))).toEqual(['child-b']);
    await sibling.dispose();
    expect(await readdir(seat)).toEqual(['input']);
    // A parent component supplied as a link cannot redirect child creation or cleanup.
    await symlink('.', join(seat, '.axon-subagents'));
    const rejected = new SharedRequestSandboxScope(sandbox, 'child-c');
    await expect(rejected.ensureWorkDir()).rejects.toThrow();
    await rejected.dispose();
    expect(await readdir(seat)).toEqual(['.axon-subagents', 'input']);
  } finally { await service.close(); }
}, 60000);
