import { dockerClientEnv, logDockerFailure } from './docker-client.js';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { resolveHostMountSource, type HostMountMapping } from './host-mount.js';
import { openContainerProxyTunnel, type ContainerProxyTunnel, type SandboxEgressProxy, type SandboxNetworkCallContext } from './sandbox-network-proxy.js';

export interface DockerCommandOptions {
  input?: Buffer;
  signal?: AbortSignal;
  /** Closing stdin requests cleanup from the in-container call supervisor. */
  completionMarker?: string;
  onData?: (data: Buffer) => void;
  maxBytes?: number;
  timeoutMs?: number;
}
export interface DockerCommandResult { code: number; stdout: Buffer; stderr: Buffer }
export type DockerRunner = (args: string[], options?: DockerCommandOptions) => Promise<DockerCommandResult>;

const supervisor = readFileSync(new URL('./call-supervisor.py', import.meta.url), 'utf8');
export const mountedFileHelper = readFileSync(new URL('./mounted-files.py', import.meta.url), 'utf8');
class DockerCallInterrupted extends Error {}
class DockerTransportFailure extends Error {}

/** Runs Docker's control client only. User shell text is always an argument to container exec. */
export const runDocker: DockerRunner = (args, options = {}) => new Promise((resolve, reject) => {
  if (options.signal?.aborted) { reject(new DockerCallInterrupted('本次执行已取消。')); return; }
  const child = spawn('docker', args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: dockerClientEnv(),
  });
  // Docker transport errors and user programs can return identical exit codes.
  const cleanExit = options.completionMarker ? Buffer.from(options.completionMarker) : undefined;
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let failure: Error | undefined, bytes = 0;
  let interrupted: DockerCallInterrupted | undefined;
  let cleanupTimer: NodeJS.Timeout | undefined;
  const interrupt = (message: string) => {
    if (interrupted || failure) return;
    interrupted = new DockerCallInterrupted(message);
    if (cleanExit) {
      child.stdin.end();
      // The image reaper has a five-second deadline. Loss of its acknowledgement
      // is a transport failure and follows the request's existing teardown path.
      cleanupTimer = setTimeout(() => {
        failure = new DockerTransportFailure('未能确认本次执行已停止。');
        child.kill('SIGKILL');
      }, 8000);
    } else child.kill('SIGKILL');
  };
  const abort = () => interrupt('本次执行已取消。');
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = options.timeoutMs ? setTimeout(() => interrupt('执行环境控制操作超时。'), options.timeoutMs) : undefined;
  const receive = (chunk: Buffer, error: boolean) => {
    if (failure || interrupted) return;
    bytes += chunk.length;
    if (bytes > (options.maxBytes ?? (options.onData ? 100 * 1024 * 1024 : 1024 * 1024))) {
      interrupt('文件或命令输出超过读取上限，请使用脚本分块处理。');
      return;
    }
    if (options.onData) {
      try { options.onData(chunk); } catch { interrupt('命令输出接收失败。'); }
    } else {
      (error ? stderr : stdout).push(chunk);
    }
  };
  child.stdout.on('data', (chunk: Buffer) => receive(chunk, false));
  let pending = Buffer.alloc(0);
  child.stderr.on('data', (chunk: Buffer) => {
    if (!cleanExit) { receive(chunk, true); return; }
    // Pass stderr through immediately, retaining only a possible trailing acknowledgement.
    const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let tail = Math.min(cleanExit.length, data.length);
    while (tail > 0 && !data.subarray(data.length - tail).equals(cleanExit.subarray(0, tail))) tail--;
    if (tail < data.length) receive(data.subarray(0, data.length - tail), true);
    pending = Buffer.from(data.subarray(data.length - tail));
  });
  child.stdin.on('error', () => { /* Exit status reports an early-close failure. */ });
  child.on('error', () => { failure = new DockerTransportFailure('Docker 不可用，文件执行已关闭。'); });
  child.on('close', code => {
    if (timer) clearTimeout(timer);
    if (cleanupTimer) clearTimeout(cleanupTimer);
    options.signal?.removeEventListener('abort', abort);
    if (failure) reject(failure);
    else if (cleanExit && (!pending.equals(cleanExit) || code === null)) {
      reject(new DockerTransportFailure('未能确认本次执行已清理。'));
    } else if (interrupted) reject(interrupted);
    else resolve({ code: code ?? 137, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
  });
  if (cleanExit) {
    // Leave the control stream open after the payload. Respect backpressure so
    // cancelling a large upload closes stdin without flushing the entire buffer.
    const input = options.input ?? Buffer.alloc(0);
    let offset = 0;
    const send = () => {
      while (!interrupted && !child.stdin.destroyed && offset < input.length) {
        const bytes = input.subarray(offset, offset + 65536);
        offset += bytes.length;
        if (!child.stdin.write(bytes)) { child.stdin.once('drain', send); return; }
      }
    };
    send();
  } else child.stdin.end(options.input);
});

export interface ExecutionOptions {
  instanceId: string;
  image?: string;
  enabled?: boolean;
  cpus?: number;
  memoryMiB?: number;
  tmpfsMiB?: number;
  pidsLimit?: number;
  maxReadBytes?: number;
  maxOutputBytes?: number;
  uid?: number;
  gid?: number;
  hostMountMapping?: HostMountMapping;
}
export interface SandboxScope {
  requestId: string;
  workspaceDir: string;
  /** Persistent command logs for the matching working directory. */
  logsDir: string;
  /** Only the active session's confirmed inputs and its authorized project. */
  inputsDir?: string;
  projectDir?: string;
  signal?: AbortSignal;
  /** Private root containing only packages activated by this request. */
  skillsDir?: string;
  /** Optional host-side egress proxy bridged over stdio into container loopback. */
  networkProxy?: Pick<SandboxEgressProxy, 'socketPath' | 'beginExecution' | 'endExecution'>;
}
export interface BashExecutionOptions {
  onData: (data: Buffer) => void;
  signal?: AbortSignal;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  execToken?: string;
}

const unavailable = '执行环境不可用，请检查 Docker 和文件处理镜像；普通对话仍可使用。';
const label = 'io.axon.sandbox.instance';
const requestLabel = 'io.axon.sandbox.request';
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;

export class DockerExecutionService {
  readonly options: Required<Omit<ExecutionOptions, 'hostMountMapping'>> & Pick<ExecutionOptions, 'hostMountMapping'>;
  readonly owner: string;
  private state: { available: boolean; reason?: string } = { available: false, reason: unavailable };
  private readonly sandboxes = new Set<RequestSandbox>();
  constructor(options: ExecutionOptions, readonly runner: DockerRunner = runDocker) {
    const uid = options.uid ?? process.getuid?.() ?? 1000;
    const gid = options.gid ?? process.getgid?.() ?? 1000;
    this.options = { image: 'axon-file-runtime:java17-1', enabled: true, cpus: 2, memoryMiB: 1024,
      tmpfsMiB: 512, pidsLimit: 128, maxReadBytes: 100 * 1024 * 1024, maxOutputBytes: 100 * 1024 * 1024,
      uid: uid === 0 ? 1000 : uid, gid: gid === 0 ? 1000 : gid, ...options };
    if (!this.options.instanceId || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$/.test(this.options.image)
      || !Number.isFinite(this.options.cpus) || this.options.cpus <= 0
      || ![this.options.memoryMiB, this.options.tmpfsMiB, this.options.pidsLimit, this.options.maxReadBytes, this.options.maxOutputBytes, this.options.uid, this.options.gid].every(n => Number.isSafeInteger(n) && n > 0)) {
      throw new Error('执行环境配置无效。');
    }
    this.owner = createHash('sha256').update(options.instanceId).digest('hex').slice(0, 24);
  }
  status() { return { ...this.state }; }
  async initialize(): Promise<{ available: boolean; reason?: string }> {
    if (this.sandboxes.size) throw new Error('不能在活动请求期间重新初始化执行环境。');
    if (!this.options.enabled) return this.state = { available: false, reason: '文件执行尚未启用。' };
    try {
      const info = await this.startupCommand('info', ['info', '--format', '{{.OSType}}']);
      if (info.stdout.toString().trim() !== 'linux') {
        logDockerFailure('info');
        throw new Error(unavailable);
      }
      const old = await this.startupCommand('list', ['ps', '-aq', '--filter', `label=${label}=${this.owner}`]);
      for (const id of old.stdout.toString().trim().split(/\s+/).filter(Boolean)) {
        if (!/^[a-f0-9]{12,64}$/.test(id)) {
          logDockerFailure('list');
          throw new Error(unavailable);
        }
        await this.remove(id).catch(error => {
          logDockerFailure('cleanup');
          throw error;
        });
      }
      await this.startupCommand('image', ['image', 'inspect', this.options.image, '--format', '{{.Id}}']);
      this.state = { available: true };
    } catch { this.state = { available: false, reason: unavailable }; }
    return this.status();
  }
  async startupCommand(stage: 'info' | 'list' | 'image' | 'run', args: string[]) {
    let result: DockerCommandResult;
    try {
      result = await this.runner(args, { timeoutMs: stage === 'run' ? 30_000 : 15_000 });
    } catch (error) {
      logDockerFailure(stage);
      throw error;
    }
    if (result.code) {
      logDockerFailure(stage, result.code, result.stderr.toString());
      throw new Error(unavailable);
    }
    return result;
  }
  create(scope: SandboxScope): RequestSandbox {
    if (!validId.test(scope.requestId)) throw new Error('请求标识无效。');
    const sandbox = new RequestSandbox(this, scope, () => this.sandboxes.delete(sandbox));
    this.sandboxes.add(sandbox);
    return sandbox;
  }
  markUnavailable() { this.state = { available: false, reason: '执行环境未能确认清理完成，文件执行已关闭。' }; }
  async remove(name: string): Promise<void> {
    const result = await this.runner(['rm', '--force', name], { timeoutMs: 30_000 });
    // A second stop can observe an already-removed container. Verify absence independently.
    if (result.code) {
      const filter = /^[a-f0-9]{12,64}$/.test(name) ? `id=${name}` : `name=^/${name}$`;
      const remaining = await this.runner(['ps', '-aq', '--no-trunc', '--filter', filter], { timeoutMs: 15_000 });
      if (remaining.code || remaining.stdout.toString().trim()) throw new Error('无法确认执行环境已停止。');
    }
  }
  async close(): Promise<void> {
    const results = await Promise.allSettled([...this.sandboxes].map(sandbox => sandbox.close()));
    if (results.some(result => result.status === 'rejected')) throw new Error('执行环境清理失败，请核对残留容器。');
  }
}

export class RequestSandbox {
  readonly cwd = '/workspace';
  readonly name: string;
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private stopped = false;
  private started = false;
  private proxyTunnel?: ContainerProxyTunnel;
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly abort = () => { void this.stop().catch(() => { this.service.markUnavailable(); }); };
  constructor(private readonly service: DockerExecutionService, readonly scope: SandboxScope, private readonly release: () => void) {
    this.name = `axon-sandbox-${service.owner}-${scope.requestId}`;
    scope.signal?.addEventListener('abort', this.abort, { once: true });
    if (scope.signal?.aborted) this.stopped = true;
  }
  get maxReadBytes(): number { return this.service.options.maxReadBytes; }
  get hasNetworkProxy(): boolean { return Boolean(this.scope.networkProxy); }
  beginNetworkExecution(context: SandboxNetworkCallContext): string | undefined {
    return this.scope.networkProxy?.beginExecution(context);
  }
  endNetworkExecution(token: string | undefined): void {
    if (token) this.scope.networkProxy?.endExecution(token);
  }
  private assertActive() {
    if (this.stopped || this.scope.signal?.aborted) throw new Error('本次文件执行已停止；已保存文件不会回滚。');
    if (!this.service.status().available) throw new Error(this.service.status().reason ?? unavailable);
  }
  private async ensureStarted(signal?: AbortSignal) {
    this.assertActive();
    this.starting ??= this.start();
    if (signal) {
      const starting = this.starting;
      let cancel!: () => void;
      try {
        await new Promise<void>((resolve, reject) => {
          cancel = () => reject(new DockerCallInterrupted('本次执行已取消。'));
          signal.addEventListener('abort', cancel, { once: true });
          starting.then(resolve, reject);
        });
      } finally { signal.removeEventListener('abort', cancel); }
    } else await this.starting;
    this.assertActive();
  }
  private async prepareMounts() {
    const mounts = [
      { path: this.scope.workspaceDir, target: '/workspace' },
      { path: this.scope.logsDir, target: '/logs' },
      ...(this.scope.inputsDir === undefined ? [] : [{ path: this.scope.inputsDir, target: '/inputs' }]),
      ...(this.scope.projectDir === undefined ? [] : [{ path: this.scope.projectDir, target: '/project' }]),
      ...(this.scope.skillsDir === undefined ? [] : [{ path: this.scope.skillsDir, target: '/skills' }]),
    ];
    const roots = await Promise.all(mounts.map(async ({path, target}) => {
      if (!isAbsolute(path) || path.includes(',') || /[\r\n\0]/.test(path)) throw new Error('执行目录配置无效。');
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('执行目录必须是受控的实际目录。');
      return { source: resolveHostMountSource(await realpath(path), this.service.options.hostMountMapping), target };
    }));
    for (const root of roots) {
      if (root.source === '/' || roots.some(other => root !== other && (root.source === other.source || root.source.startsWith(other.source + '/')))) {
        throw new Error('执行挂载目录不能重叠。');
      }
    }
    return roots.flatMap(({source, target}) => ['--mount', `type=bind,src=${source},dst=${target}${target === '/workspace' ? '' : ',readonly'}`]);
  }
  private async start() {
    const mounts = await this.prepareMounts().catch(error => {
      logDockerFailure('mount');
      throw error;
    });
    this.assertActive();
    const { image, cpus, memoryMiB, pidsLimit, uid, gid } = this.service.options;
    const args = ['run', '--detach', '--pull=never', '--name', this.name, '--label', `${label}=${this.service.owner}`,
      '--label', `${requestLabel}=${this.scope.requestId}`, '--network=none', '--read-only', '--init',
      '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--user', `${uid}:${gid}`,
      '--cpus', String(cpus), '--memory', `${memoryMiB}m`, '--memory-swap', `${memoryMiB}m`, '--pids-limit', String(pidsLimit),
      '--tmpfs', `/tmp:rw,nosuid,nodev,size=${this.service.options.tmpfsMiB * 1024 * 1024},mode=1777`, '--workdir', '/workspace',
      ...mounts,
      '--env', 'HOME=/tmp', '--env', 'LANG=C.UTF-8', '--env', 'PYTHONDONTWRITEBYTECODE=1', '--env', 'MPLCONFIGDIR=/tmp/matplotlib',
      image, 'sleep', 'infinity'];
    try {
      await this.service.startupCommand('run', args);
      if (this.scope.networkProxy && this.service.runner === runDocker) {
        this.proxyTunnel = await openContainerProxyTunnel(this.name, this.scope.networkProxy.socketPath);
      }
      this.started = true;
    } catch {
      await this.proxyTunnel?.close().catch(() => {});
      this.proxyTunnel = undefined;
      try { await this.service.remove(this.name); } catch { this.service.markUnavailable(); }
      throw new Error(unavailable);
    }
  }
  private track<T>(operation: Promise<T>): Promise<T> {
    this.inFlight.add(operation);
    void operation.finally(() => this.inFlight.delete(operation)).catch(() => {});
    return operation;
  }
  private async runCall(pythonArgs: string[], options: DockerCommandOptions): Promise<DockerCommandResult> {
    if (options.signal?.aborted) throw new DockerCallInterrupted('本次执行已取消。');
    await this.ensureStarted(options.signal);
    this.assertActive();
    if (options.signal?.aborted) throw new DockerCallInterrupted('本次执行已取消。');
    const completionMarker = '\x1e' + randomUUID() + '\x1f';
    let result: DockerCommandResult;
    try {
      result = await this.track(this.service.runner(['exec', '-i', this.name, 'python', '-I', '-c', supervisor,
        String(options.input?.length ?? 0), completionMarker, ...pythonArgs], { ...options, completionMarker }));
    } catch (error) {
      if (this.stopped || this.scope.signal?.aborted) throw new DockerCallInterrupted('本次文件执行已取消；已保存文件不会回滚。');
      if (error instanceof DockerCallInterrupted) throw error;
      if (options.signal?.aborted && !(error instanceof DockerTransportFailure)) throw new DockerCallInterrupted('本次执行已取消。');
      await this.stop();
      throw error;
    }
    if (this.stopped || this.scope.signal?.aborted) throw new DockerCallInterrupted('本次文件执行已取消；已保存文件不会回滚。');
    if (result.code >= 128) {
      await this.stop();
      throw new Error('执行环境异常或未能确认后代进程已清理。');
    }
    if (options.signal?.aborted) throw new DockerCallInterrupted('本次执行已取消。');
    return result;
  }
  helperScriptPath(file: 'files.py' | 'command.py'): string {
    const root = this.service.options.image.includes('/berserk-file-runtime@') ? '/opt/berserk' : '/opt/axon';
    return `${root}/${file}`;
  }
  /** Internal calls supply only repository-owned Python helpers and literal arguments. */
  async runFileHelper(pythonArgs: string[], input?: Buffer, signal?: AbortSignal, maxBytes = this.service.options.maxReadBytes): Promise<Buffer> {
    const result = await this.runCall(pythonArgs, { input, signal, maxBytes: maxBytes + 1024, timeoutMs: 30_000 });
    if (result.code) throw new Error(result.stderr.toString().trim() || '文件操作失败。');
    return result.stdout;
  }
  private async helper(operation: string, path: string, input?: Buffer, extra: string[] = [], signal?: AbortSignal, maxBytes = this.service.options.maxReadBytes) {
    const root = path.split('/', 2)[1];
    const mounted = root === 'inputs' || root === 'project';
    if (mounted && (operation === 'write' || operation === 'mkdir')) throw new Error('对话附件和项目文件只读。');
    if (mounted && !(root === 'inputs' ? this.scope.inputsDir : this.scope.projectDir)) throw new Error('该文件目录未挂载。');
    const helper = mounted ? ['-c', mountedFileHelper + '\nrun_mounted_operation()'] : [this.helperScriptPath('files.py')];
    return this.runFileHelper([...helper, operation, path, String(maxBytes), ...extra], input, signal, maxBytes);
  }
  readFile = (path: string, signal?: AbortSignal, maxBytes?: number): Promise<Buffer> => this.helper('read', path, undefined, [], signal, maxBytes);
  access = async (path: string, signal?: AbortSignal): Promise<void> => { await this.helper('stat', path, undefined, [], signal); };
  writeFile = async (path: string, content: string, signal?: AbortSignal): Promise<void> => { await this.helper('write', path, Buffer.from(content), [], signal); };
  mkdir = async (path: string, signal?: AbortSignal): Promise<void> => { await this.helper('mkdir', path, undefined, [], signal); };
  exists = async (path: string, signal?: AbortSignal): Promise<boolean> => (await this.helper('exists', path, undefined, [], signal)).toString() === 'true';
  stat = async (path: string, signal?: AbortSignal): Promise<{ isDirectory: () => boolean; mtimeMs?: number; size?: number }> => {
    // Reuse the image's anchored O_NOFOLLOW opener, including on older locked images.
    const code = `import runpy,os,stat,json,sys; helper=runpy.run_path('${this.helperScriptPath('files.py')}'); fd=helper['opened'](sys.argv[1]); info=os.fstat(fd); os.close(fd); print(json.dumps({'directory':stat.S_ISDIR(info.st_mode),'mtimeMs':info.st_mtime_ns/1000000,'size':info.st_size}))`;
    const bytes = this.service.runner === runDocker && !/^\/(inputs|project)(?:\/|$)/.test(path)
      ? await this.runFileHelper(['-c', code, path], undefined, signal)
      : await this.helper('stat', path, undefined, ['full'], signal);
    const result: { directory: boolean; mtimeMs?: number; size?: number } = JSON.parse(bytes.toString());
    return { isDirectory: () => result.directory, mtimeMs: result.mtimeMs, size: result.size };
  };
  readdir = async (path: string, signal?: AbortSignal): Promise<string[]> => JSON.parse((await this.helper('ls', path, undefined, [], signal)).toString());
  glob = async (pattern: string, cwd: string, options: { ignore: string[]; limit: number }, signal?: AbortSignal): Promise<string[]> =>
    JSON.parse((await this.helper('find', cwd, undefined, [pattern, JSON.stringify(options)], signal)).toString());
  grep = async (path:string,options:{pattern:string;glob?:string;ignoreCase?:boolean;literal?:boolean;limit?:number},signal?:AbortSignal):Promise<unknown> => JSON.parse((await this.helper('grep',path,undefined,[JSON.stringify(options)],signal)).toString());
  detectImageMimeType = async (path: string, signal?: AbortSignal): Promise<string | null> => {
    const data = (await this.helper('image', path, undefined, [], signal)).toString();
    return data || null;
  };
  exec = async (command: string, cwd: string, options: BashExecutionOptions): Promise<{ exitCode: number | null }> => {
    if (cwd !== '/workspace') throw new Error('命令工作目录必须为 /workspace。');
    if (options.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new Error('命令超时参数无效。');
    await this.ensureStarted(options.signal);
    // The image resets cwd and environment. Pi's host environment never enters the container.
    const commandArgs = [this.helperScriptPath('command.py'), String(options.timeout ?? 0), ...(options.execToken && this.proxyTunnel ? [options.execToken] : [])];
    const result = await this.runCall(commandArgs,
      { input: Buffer.from(command), signal: options.signal, onData: options.onData, maxBytes: this.service.options.maxOutputBytes });
    if (result.code === 124 && options.timeout !== undefined) throw new DockerCallInterrupted(`命令超过 ${options.timeout} 秒并已停止。`);
    return { exitCode: result.code };
  };
  stop(): Promise<void> { return this.close(); }
  close(): Promise<void> {
    this.stopped = true;
    this.scope.signal?.removeEventListener('abort', this.abort);
    this.closing ??= (async () => {
      try {
        if (this.starting) await this.starting.catch(() => {});
        await this.proxyTunnel?.close().catch(() => {});
        this.proxyTunnel = undefined;
        if (this.started) await this.service.remove(this.name);
        await Promise.allSettled([...this.inFlight]);
        this.release();
      } catch { this.service.markUnavailable(); throw new Error('无法确认本次执行已停止，请核对执行环境。'); }
    })();
    return this.closing;
  }
}
