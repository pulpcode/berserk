import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { disposeSubagentScratch } from '../files/service.js';
import { evaluateSubagentCommand, inspectionPipeline } from './command-policy.js';
import { mountedFileHelper, type BashExecutionOptions, type RequestSandbox } from './docker.js';

export interface SubagentSandboxScope {
  readonly subagentId?: string;
  readonly inputsRoot: string;
  readonly workRoot: string;
  ensureWorkDir(signal?: AbortSignal): Promise<void>;
  /** Relative paths are local to workRoot. Use absolute paths for mounted inputs. */
  readFile(path: string, signal?: AbortSignal): Promise<Buffer>;
  writeWorkFile(path: string, data: string | Buffer, signal?: AbortSignal): Promise<void>;
  editWorkFile(path: string, oldText: string, newText: string, signal?: AbortSignal): Promise<void>;
  exec(command: string, options: BashExecutionOptions & { skillRoots?: string[] }, approved?: boolean): Promise<{ exitCode: number | null }>;
  extractArtifact(path: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer>;
  dispose(): Promise<void>;
}

const fileHelper = mountedFileHelper + '\n' + readFileSync(new URL('./subagent-files.py', import.meta.url), 'utf8');
const commandHelper = readFileSync(new URL('./subagent-command.py', import.meta.url), 'utf8');
const inspectHelper = readFileSync(new URL('./subagent-inspect.py', import.meta.url), 'utf8');
const quote = (arg: string) => "'" + arg.replaceAll("'", "'\"'\"'") + "'";

export class SharedRequestSandboxScope implements SubagentSandboxScope {
  readonly inputsRoot = '/workspace';
  readonly workRoot: string;
  private readonly lifetime = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private creating?: Promise<void>;
  private ownsWorkDir = false;
  private closing?: Promise<void>;

  constructor(private readonly sandbox: RequestSandbox, readonly subagentId: string) {
    if (![sandbox.scope.requestId, subagentId].every(id => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(id))) {
      throw new Error('子专家目录标识无效。');
    }
    this.workRoot = [this.inputsRoot, '.axon-subagents', sandbox.scope.requestId, subagentId].join('/');
  }

  private run<T>(signal: AbortSignal | undefined, fn: (active: AbortSignal) => Promise<T>): Promise<T> {
    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    const operation = (async () => {
      active.throwIfAborted();
      await this.ensureWorkDir(active);
      active.throwIfAborted();
      return fn(active);
    })();
    this.pending.add(operation);
    void operation.finally(() => this.pending.delete(operation)).catch(() => {});
    return operation;
  }

  async ensureWorkDir(signal?: AbortSignal): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    signal?.throwIfAborted();
    // Reach a definite creation result even when one waiter cancels, so dispose
    // never removes another scope's directory and can always clean up its own.
    this.creating ??= this.sandbox.runFileHelper(['-c', fileHelper, 'create', this.workRoot, '0'])
      .then(() => { this.ownsWorkDir = true; })
      .catch(error => { this.creating = undefined; throw error; });
    await this.creating;
    signal?.throwIfAborted();
  }

  private filePath(path: string, workOnly: boolean): string {
    if (!path || Array.from(path).some(c => c === '\\' || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || path.split('/').slice(path.startsWith('/') ? 1 : 0)
      .some(part => !part || part === '.' || part === '..')) throw new Error('子专家文件路径无效。');
    const absolute = posix.resolve(this.workRoot, path);
    if (absolute.startsWith(this.workRoot + '/')) return absolute;
    if (!workOnly && absolute.split('/')[2]?.toLowerCase() !== '.axon-subagents') {
      if (absolute.startsWith(this.inputsRoot + '/')
        || (this.sandbox.scope.inputsDir && absolute.startsWith('/inputs/'))
        || (this.sandbox.scope.projectDir && absolute.startsWith('/project/'))) return absolute;
    }
    throw new Error('目标路径超出子专家工作目录。');
  }

  private read(path: string, workOnly: boolean, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
    return this.run(signal, active => {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('子专家读取上限无效。');
      const limit = Math.min(this.sandbox.maxReadBytes, maxBytes);
      return this.sandbox.runFileHelper(['-c', fileHelper, 'read', this.filePath(path, workOnly), String(limit)], undefined, active, limit);
    });
  }

  readFile(path: string, signal?: AbortSignal) { return this.read(path, false, this.sandbox.maxReadBytes, signal); }
  extractArtifact(path: string, maxBytes: number, signal?: AbortSignal) { return this.read(path, true, maxBytes, signal); }

  async writeWorkFile(path: string, data: string | Buffer, signal?: AbortSignal): Promise<void> {
    await this.run(signal, active => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.length > this.sandbox.maxReadBytes) throw new Error('文件超过写入上限。');
      return this.sandbox.runFileHelper(['-c', fileHelper, 'write', this.filePath(path, true), String(this.sandbox.maxReadBytes)], bytes, active);
    });
  }

  async editWorkFile(path: string, oldText: string, newText: string, signal?: AbortSignal): Promise<void> {
    await this.run(signal, active => {
      const edit = Buffer.from(JSON.stringify([oldText, newText]));
      if (edit.length > 2 * this.sandbox.maxReadBytes) throw new Error('文件超过编辑上限。');
      return this.sandbox.runFileHelper(['-c', fileHelper, 'edit', this.filePath(path, true), String(this.sandbox.maxReadBytes)], edit, active);
    });
  }

  exec(command: string, options: BashExecutionOptions & { skillRoots?: string[] }, approved = false) {
    return this.run(options.signal, active => {
      const decision = evaluateSubagentCommand(command, this.workRoot);
      if (decision.decision === 'deny' || decision.decision === 'ask' && !approved) throw new Error(decision.reason);
      const plan = inspectionPipeline(command);
      const skillArgs = !plan && options.skillRoots?.length ? options.skillRoots.map(quote) : [];
      const launcher = ['exec python -I -c', quote(plan ? inspectHelper : commandHelper), quote(this.workRoot),
        quote(plan ? JSON.stringify(plan) : command), ...skillArgs].join(' ');
      return this.sandbox.exec(launcher, this.inputsRoot, { ...options, signal: active });
    });
  }

  dispose(): Promise<void> {
    this.lifetime.abort();
    this.closing ??= (async () => {
      await Promise.allSettled([...this.pending, this.creating]);
      if (this.ownsWorkDir) await disposeSubagentScratch(this.sandbox.scope.workspaceDir, this.sandbox.scope.requestId, this.subagentId).catch(() => {});
    })();
    return this.closing;
  }
}
