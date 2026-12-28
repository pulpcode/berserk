import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import type { ChatFileSelection, FileList, FileOutput, FileRef, Upload } from '../contracts/files.js';
import { RequestError } from '../contracts/errors.js';
import { atomicWrite, checkDirectory, missing, Mutex, parseJsonStrict, readControlled, stateError } from '../resources/files.js';
import { UUID, WorkspaceStore } from '../workspaces/store.js';

const helperPath = fileURLToPath(new URL('./safe-fs.py', import.meta.url));
const HASH = /^[0-9a-f]{64}$/;
const badCharacters = (value: string) => Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || char === '\\');
const draftTtl = 24 * 60 * 60 * 1000;
interface StoredUpload extends Upload {
  schemaVersion: 1; taskSpaceId: string; seatId: string; committing?: boolean;
  actorUserId?: string; workSessionId?: string;
}
type UploadRequest = { name: string; size: number; purpose?: 'chat' };
type InputOwner = { sessionId: string; requestId: string; seatId: string; actorUserId?: string; isolated: boolean };
type Reservation = InputOwner & { workspaceId: string; drafts: string[]; outputs: string[] };
type SaveSource = { inputId: string } | { downloadId: string };
type SaveReceipt = { path: string; hash: string; size: number };
const unknownUpload = () => new RequestError('UPLOAD_NOT_FOUND', '上传记录不存在。', 404);
const inputMissing = () => new RequestError('FILE_NOT_FOUND', '此对话中没有该附件。', 404);
const reserved = () => new RequestError('ATTACHMENT_RESERVED', '附件正在提交，请核对发送结果。', 409);
const unavailable = () => new RequestError('DRAFT_EXPIRED', '附件已过期，请重新添加。', 410);
interface StoredOutput extends FileOutput { schemaVersion: 1; taskSpaceId: string; seatId: string }
export interface FileServiceOptions { maxFileBytes?: number; maxAttachments?: number; python?: string }
export interface OpenFile { stream: Readable; size: number; name: string; contentType: string }
function validatedPath(path: string, allowRoot = false): string {
  if (typeof path !== 'string' || path.length > 4096 || badCharacters(path)) throw new RequestError('INVALID_INPUT', '文件路径无效。');
  const value = path.startsWith('/workspace/') ? path.slice(11) : path;
  if ((!value && !allowRoot) || value.startsWith('/') || value.split('/').some(part => part === '.' || part === '..' || (!part && value))) throw new RequestError('INVALID_INPUT', '请选择当前工作区中的文件。');
  return value;
}
export function filePath(path: string, allowRoot = false): string {
  const value = validatedPath(path, allowRoot);
  if (value.split('/')[0].toLowerCase() === '.axon-subagents') throw new RequestError('INVALID_INPUT', '子任务临时目录不对工作区文件操作开放。');
  return value;
}
function safeName(name: string) {
  if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name) > 240 || name.includes('/') || badCharacters(name) || name === '.' || name === '..') throw new RequestError('INVALID_INPUT', '文件名无效，请移除路径或控制字符。');
  return name;
}
function id(value: string) { if (!UUID.test(value)) throw new RequestError('INVALID_INPUT', '文件标识无效。'); return value; }
function runSafeFs<T>(python: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', helperPath], { env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let settled = false;
    const abort = () => { child.kill('SIGKILL'); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => { output += String(chunk); if (Buffer.byteLength(output) > 2 * 1024 * 1024) child.kill('SIGKILL'); });
    child.stderr.resume(); child.stdin.on('error', () => {});
    const fail = () => new RequestError('FILE_OPERATION_FAILED', '无法安全访问文件，请检查 Python 3 与文件权限后重试。', 503);
    child.on('error', () => { settled = true; signal?.removeEventListener('abort', abort); reject(fail()); });
    child.on('close', () => {
      signal?.removeEventListener('abort', abort); if (settled) return;
      if (signal?.aborted) { reject(signal.reason); return; }
      try {
        const result = JSON.parse(output) as T & { error?: string };
        if (result.error) {
          const message = result.error === 'EXISTS' ? '文件名已存在。' : result.error === 'TOO_LARGE' ? '文件超过当前传输大小限制。' : result.error === 'NOT_FOUND' ? '文件已不存在，请重新选择。' : '文件路径、类型或权限不允许访问。';
          reject(new RequestError(`FILE_${result.error}`, message, result.error === 'NOT_FOUND' ? 404 : result.error === 'TOO_LARGE' ? 413 : 409));
        } else resolve(result);
      } catch { reject(fail()); }
    });
    child.stdin.end(JSON.stringify(args));
  });
}

/** Host cleanup works even after the parent container has already stopped. */
export async function disposeSubagentScratch(workspaceDir: string, requestId: string, subagentId: string): Promise<void> {
  await runSafeFs('python3', { verb: 'scratch-dispose', root: workspaceDir, requestId, subagentId });
}

/** Only the fixed Python helper receives host paths. No user code or shell runs here. */
export class FileService {
  readonly maxFileBytes: number;
  readonly maxAttachments: number;
  private readonly drafts = new Map<string, StoredUpload>();
  private readonly reservations = new Map<string, Reservation>();
  private readonly damagedSessions = new Set<string>();
  private readonly uncertainDrafts = new Set<string>();
  private readonly cancellationRequests = new Set<string>();
  private readonly aborts = new Map<string, AbortController>();
  private readonly python: string;
  constructor(readonly workspaces: WorkspaceStore, options: FileServiceOptions = {}, private readonly workSessionId?: string, private readonly locks = new Map<string, Mutex>()) {
    this.maxFileBytes = options.maxFileBytes ?? 100 * 1024 * 1024;
    this.maxAttachments = options.maxAttachments ?? 20;
    this.python = options.python ?? 'python3';
  }
  get sessionScoped() { return !!this.workSessionId; }
  /** Restrict all host tools (including publication and browser imports) to this session's writable tree. */
  forSession(sessionId: string) {
    return new FileService(this.workspaces, { maxFileBytes: this.maxFileBytes, maxAttachments: this.maxAttachments, python: this.python }, id(sessionId), this.locks);
  }
  private sessionDirectory(workspaceId: string, sessionId: string, seatId?: string) {
    if (this.workspaces.binding(id(sessionId), seatId) !== workspaceId || (this.workSessionId && this.workSessionId !== sessionId)) throw inputMissing();
    return join(this.storageDirectory(workspaceId, seatId), 'sessions', sessionId);
  }
  filesDirectory(workspaceId: string, seatId?: string) {
    return this.workSessionId ? join(this.sessionDirectory(workspaceId, this.workSessionId, seatId), 'work') : this.workspaces.filesDirectory(workspaceId, seatId);
  }
  storageDirectory(workspaceId: string, seatId?: string) { return join(this.workspaces.dataDir, 'file-storage', this.workspaces.get(workspaceId, seatId).id); }
  executionLogsDirectory(workspaceId: string, seatId?: string) {
    return this.workSessionId ? join(this.sessionDirectory(workspaceId, this.workSessionId, seatId), 'logs') : join(this.storageDirectory(workspaceId, seatId), 'executions');
  }
  async executionDirectories(workspaceId: string, sessionId: string, seatId?: string, isolated = false) {
    const directory = this.sessionDirectory(workspaceId, sessionId, seatId);
    const projectDir = this.workspaces.filesDirectory(workspaceId, seatId);
    const inputsDir = join(directory, 'inputs');
    const workspaceDir = isolated ? join(directory, 'work') : projectDir;
    const logsDir = isolated ? join(directory, 'logs') : this.executionLogsDirectory(workspaceId, seatId);
    await this.directories(workspaceId, seatId);
    for (const path of [directory, inputsDir, workspaceDir, logsDir]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      await checkDirectory(path);
    }
    return { workspaceDir, logsDir, inputsDir, ...(isolated ? { projectDir } : {}) };
  }
  private lock(key: string) { let lock = this.locks.get(key); if (!lock) { lock = new Mutex(); this.locks.set(key, lock); } return lock; }
  async prepareWorkspace(workspaceId: string, seatId?: string): Promise<void> { await this.directories(workspaceId, seatId); }
  private async directories(workspaceId: string, seatId?: string) {
    await checkDirectory(this.workspaces.directory(workspaceId, seatId));
    await checkDirectory(this.workspaces.filesDirectory(workspaceId, seatId));
    for (const directory of [ join(this.workspaces.dataDir, 'file-storage'), this.storageDirectory(workspaceId, seatId), ...['staging', 'uploads', 'downloads', 'executions', 'previews', 'drafts', 'reservations', 'sessions'].map(name => join(this.storageDirectory(workspaceId, seatId), name))]) {
      await mkdir(directory, { recursive: true, mode: 0o700 }); await checkDirectory(directory);
    }
    if (this.workSessionId) await checkDirectory(this.filesDirectory(workspaceId, seatId));
  }
  private async helper<T>(workspaceId: string, args: Record<string, unknown>, signal?: AbortSignal, seatId?: string): Promise<T> {
    await checkDirectory(this.filesDirectory(workspaceId, seatId));
    return runSafeFs<T>(this.python, { ...args, root: this.filesDirectory(workspaceId, seatId), maxBytes: this.maxFileBytes }, signal);
  }
  private uploadPath(workspaceId: string, uploadId: string, seatId?: string) { return join(this.storageDirectory(workspaceId, seatId), 'uploads', `${id(uploadId)}.json`); }
  private trackDraft(upload: StoredUpload) {
    if (upload.purpose !== 'chat') return;
    if (!upload.sessionId && ['completed','pending','uploading'].includes(upload.status)) this.drafts.set(upload.uploadId, { ...upload });
    else this.drafts.delete(upload.uploadId);
  }
  private async saveUpload(upload: StoredUpload, authorize?: () => void) {
    await atomicWrite(this.uploadPath(upload.workspaceId, upload.uploadId, upload.seatId), JSON.stringify(upload), undefined, {
      beforeRename: async () => { authorize?.(); },
    });
    this.trackDraft(upload);
  }
  private publicUpload(upload: StoredUpload): Upload {
    return {uploadId: upload.uploadId, workspaceId: upload.workspaceId, originalName: upload.originalName, size: upload.size, status: upload.status,
      ...(upload.purpose ? {purpose: upload.purpose, expiresAt: upload.expiresAt, sessionId: upload.sessionId} : {}),
      ...(upload.name ? {name: upload.name} : {}), ...(upload.path ? {path: upload.path} : {}), ...(upload.hash ? {hash: upload.hash} : {}), ...(upload.error ? {error: upload.error} : {})};
  }
  private async readUpload(workspaceId: string, uploadId: string, seatId?: string): Promise<StoredUpload> {
    const workspace = this.workspaces.get(workspaceId, seatId);
    const raw = await readControlled(this.uploadPath(workspaceId, uploadId, seatId), 16384, true)
      .catch(error => { if (missing(error)) throw unknownUpload(); throw error; });
    if (!raw) throw unknownUpload();
    let record: StoredUpload;
    try { record = parseJsonStrict(raw) as StoredUpload; } catch { throw stateError(); }
    if (!record || record.schemaVersion !== 1 || record.uploadId !== uploadId || record.workspaceId !== workspaceId || record.seatId !== workspace.seatId || record.taskSpaceId !== workspace.taskSpaceId || !['pending', 'uploading', 'completed', 'failed', 'cancelled'].includes(record.status) || !Number.isSafeInteger(record.size) || record.size < 0) throw stateError();
    safeName(record.originalName);
    if (record.path) validatedPath(record.path);
    if (record.purpose !== undefined && (record.purpose !== 'chat' || record.path || record.workSessionId ||
      (!record.sessionId && !Number.isFinite(Date.parse(record.expiresAt ?? ''))) ||
      (record.name && record.name !== record.originalName) || (record.sessionId && !UUID.test(record.sessionId)))) throw stateError();
    if (record.workSessionId && !UUID.test(record.workSessionId)) throw stateError();
    if (record.status === 'completed' && ((!record.path && !record.purpose) || !record.name || !record.hash || !HASH.test(record.hash))) throw stateError();
    return record;
  }
  private async loadUpload(workspaceId: string, uploadId: string, seatId?: string, actorUserId?: string) {
    const record = await this.readUpload(workspaceId, uploadId, seatId);
    if (record.workSessionId !== this.workSessionId || (record.purpose && record.actorUserId !== actorUserId)) throw unknownUpload();
    return record;
  }
  async initialize() {
    this.drafts.clear();
    this.reservations.clear();
    this.damagedSessions.clear();
    this.uncertainDrafts.clear();
    for (const workspace of this.workspaces.listAll()) {
      const seatId = workspace.seatId;
      await this.directories(workspace.id, seatId);
      // Drop staging links left by a stop between the atomic install and unlink.
      const staging = join(this.storageDirectory(workspace.id, seatId), 'staging');
      for (const name of await readdir(staging)) {
        if (name.endsWith('.save') && UUID.test(name.slice(0, -5))) await unlink(join(staging, name));
      }
      const pending = join(this.storageDirectory(workspace.id, seatId), 'reservations');
      let unknownBatch = false;
      for (const name of await readdir(pending)) {
        const sessionId = name.slice(0, -5);
        if (!name.endsWith('.json') || !UUID.test(sessionId)) continue;
        try {
          const record = parseJsonStrict((await readControlled(join(pending, name), 32768))!) as Reservation;
          if (!record || name !== record.sessionId + '.json' || !UUID.test(record.sessionId) || !UUID.test(record.requestId) ||
              record.workspaceId !== workspace.id || record.seatId !== seatId || typeof record.isolated !== 'boolean' ||
              (record.actorUserId !== undefined && typeof record.actorUserId !== 'string') ||
              !Array.isArray(record.drafts) || !Array.isArray(record.outputs) ||
              ![...record.drafts,...record.outputs].every(item => typeof item === 'string' && UUID.test(item))) throw stateError();
          this.sessionDirectory(workspace.id, record.sessionId, seatId);
          this.reservations.set(record.sessionId, record);
        } catch {
          // We cannot safely age out existing unbound drafts when a batch has lost its list of IDs.
          unknownBatch = true;
          if (this.workspaces.binding(sessionId, seatId) === workspace.id) {
            this.damagedSessions.add(sessionId);
          }
          console.warn('无法核对附件预留记录，已保留原件。请检查该项目的数据目录。');
        }
      }
      for (const name of await readdir(join(this.storageDirectory(workspace.id, seatId), 'uploads'))) {
        if (/^\.[\da-f-]+\.tmp$/.test(name)) continue;
        if (!name.endsWith('.json') || !UUID.test(name.slice(0, -5))) continue;
        const record = await this.readUpload(workspace.id, name.slice(0, -5), seatId).catch(() => {
          console.warn('无法核对上传记录，已保留原件。请检查该项目的数据目录。');
        });
        if (!record) continue;
        this.trackDraft(record);
        if (unknownBatch && record.purpose === 'chat' && !record.sessionId && record.status === 'completed' && !this.isReserved(record.uploadId)) {
          this.uncertainDrafts.add(record.uploadId);
        }
        if (record.status === 'uploading' || record.status === 'pending') {
          if (this.isReserved(record.uploadId)) continue;
          const staged = join(this.storageDirectory(workspace.id, seatId), 'staging', `${record.uploadId}.part`);
          // A committed hard link survives independently; remove the temporary name, never the workspace file.
          await unlink(staged).catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (record.purpose === 'chat') {
            await this.discard(record);
            continue;
          }
          if (record.committing && record.path && record.hash) {
            try {
              const scoped = record.workSessionId ? this.forSession(record.workSessionId) : this;
              const info = await scoped.helper<{size: number; hash: string}>(workspace.id, { verb: 'hash', path: record.path }, undefined, seatId);
              if (info.hash === record.hash && info.size === record.size) { record.status = 'completed'; delete record.committing; await this.saveUpload(record); continue; }
            } catch { /* Report uncertain publication without deleting or replaying a file. */ }
          }
          record.status = 'failed'; record.error = '传输被中断，请核对工作区文件后重新选择上传。'; delete record.committing; await this.saveUpload(record);
        }
      }
      for (const name of await readdir(join(this.storageDirectory(workspace.id, seatId), 'previews'))) if (UUID.test(name)) await unlink(join(this.storageDirectory(workspace.id, seatId), 'previews', name));
    }
    // First reconcile the full list of reserved IDs against the session journal. A damaged
    // reservation may omit an expired draft that was actually committed.
    if (!this.reservations.size) await this.cleanupDrafts();
  }
  private draftDirectory(upload: StoredUpload) {
    return join(this.storageDirectory(upload.workspaceId, upload.seatId), 'drafts', id(upload.uploadId));
  }
  private isReserved(uploadId: string) {
    return this.uncertainDrafts.has(uploadId) || [...this.reservations.values()].some(r => r.drafts.includes(uploadId));
  }
  private async discard(record: StoredUpload) {
    if (record.purpose !== 'chat' || record.sessionId || this.isReserved(record.uploadId)) throw reserved();
    await checkDirectory(join(this.storageDirectory(record.workspaceId, record.seatId), 'drafts'));
    await rm(this.draftDirectory(record), { recursive: true, force: true });
    record.status = 'cancelled';
    delete record.error;
    await this.saveUpload(record);
  }
  async cleanupDrafts(onlyWorkspaceId?: string) {
    for (const { workspaceId, seatId, uploadId, expiresAt } of this.drafts.values()) {
      if (onlyWorkspaceId !== undefined && workspaceId !== onlyWorkspaceId) continue;
      if (Date.parse(expiresAt!) > Date.now() || this.isReserved(uploadId) || this.aborts.has(uploadId)) continue;
      await this.lock('inputs:' + workspaceId).run(() => this.lock(uploadId).run(async () => {
        const record = await this.readUpload(workspaceId, uploadId, seatId);
        if (!record.sessionId && !this.isReserved(uploadId) && Date.parse(record.expiresAt!) <= Date.now()) await this.discard(record);
      })).catch(() => { console.warn('草稿过期清理失败，已保留记录，稍后重试。'); });
    }
  }
  async createUpload(workspaceId: string, input: UploadRequest, seatId?: string, actorUserId?: string, authorize?: () => void): Promise<Upload> {
    const release=this.workspaces.acquireWrite(workspaceId,seatId);
    try {
      if (!input.purpose) return await this.createUploadInternal(workspaceId,input,seatId,undefined,authorize);
      if (this.workSessionId || input.purpose !== 'chat') throw new RequestError('INVALID_INPUT', '上传用途无效。');
      return await this.lock('drafts:' + workspaceId).run(async () => {
        await this.cleanupDrafts(workspaceId);
        const active = [...this.drafts.values()].filter(f => f.workspaceId === workspaceId && f.actorUserId === actorUserId);
        if (active.length >= this.maxAttachments * 5 || active.reduce((sum, f) => sum + f.size, input.size) > this.maxAttachments * this.maxFileBytes) {
          throw new RequestError('DRAFT_LIMIT', '未发送的附件过多，请移除部分附件后重试。', 413);
        }
        return this.createUploadInternal(workspaceId, input, seatId, actorUserId, authorize);
      });
    } finally {release();}
  }
  private async createUploadInternal(workspaceId: string, input: UploadRequest, seatId?: string, actorUserId?: string, authorize?: () => void): Promise<Upload> {
    const workspace = this.workspaces.get(workspaceId, seatId); filePath(safeName(input.name));
    if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > this.maxFileBytes) throw new RequestError('FILE_TOO_LARGE', '文件超过当前传输大小限制。', 413);
    await this.directories(workspaceId, seatId);
    const record: StoredUpload = { schemaVersion: 1, uploadId: randomUUID(), workspaceId, taskSpaceId: workspace.taskSpaceId, seatId: workspace.seatId, originalName: input.name, size: input.size, status: 'pending' };
    if (input.purpose) {
      record.purpose = input.purpose;
      record.actorUserId = actorUserId;
      record.expiresAt = new Date(Date.now() + draftTtl).toISOString();
    }
    if (this.workSessionId) record.workSessionId = this.workSessionId;
    await this.saveUpload(record, authorize); return this.publicUpload(record);
  }
  async getUpload(workspaceId: string, uploadId: string, seatId?: string, actorUserId?: string): Promise<Upload> {
    const record = await this.loadUpload(workspaceId, uploadId, seatId, actorUserId);
    if (this.uncertainDrafts.has(uploadId)) throw reserved();
    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now() && !this.isReserved(uploadId)) throw unavailable();
    return this.publicUpload(record);
  }
  async cancelUpload(workspaceId: string, uploadId: string, seatId?: string, actorUserId?: string): Promise<Upload> {
    await this.loadUpload(workspaceId, uploadId, seatId, actorUserId); this.cancellationRequests.add(uploadId); this.aborts.get(uploadId)?.abort();
    try { return await this.lock('inputs:' + workspaceId).run(() => this.lock(uploadId).run(async () => {
      const record = await this.loadUpload(workspaceId, uploadId, seatId, actorUserId);
      if (record.purpose === 'chat' && !record.sessionId) await this.discard(record);
      else if (record.status !== 'completed') { record.status = 'cancelled'; delete record.error; await this.saveUpload(record); }
      return this.publicUpload(record);
    })); } finally { this.cancellationRequests.delete(uploadId); }
  }
  async receiveUpload(workspaceId: string, uploadId: string, chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal, seatId?: string, actorUserId?: string, authorize?: () => void): Promise<Upload> {
    const release=this.workspaces.acquireWrite(workspaceId,seatId);
    try {return await this.receiveUploadInternal(workspaceId,uploadId,chunks,signal,seatId,actorUserId,authorize);} finally {release();}
  }
  private async receiveUploadInternal(workspaceId: string, uploadId: string, chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal, seatId?: string, actorUserId?: string, authorize?: () => void): Promise<Upload> {
    return this.lock(id(uploadId)).run(async () => {
      await this.directories(workspaceId, seatId);
      const record = await this.loadUpload(workspaceId, uploadId, seatId, actorUserId);
      if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) throw unavailable();
      if (record.status === 'completed') return this.publicUpload(record);
      if (record.status !== 'pending') throw new RequestError('UPLOAD_NOT_PENDING', '本次上传已结束，请核对状态或重新选择文件。', 409);
      const controller = new AbortController(); this.aborts.set(uploadId, controller);
      if (this.cancellationRequests.has(uploadId)) controller.abort();
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const abortStream = () => { if (chunks instanceof Readable) chunks.destroy(); };
      combined.addEventListener('abort', abortStream, {once: true});
      const staged = join(this.storageDirectory(workspaceId, seatId), 'staging', `${uploadId}.part`);
      let published = false;
      try {
        combined.throwIfAborted();
        record.status = 'uploading'; await this.saveUpload(record);
        const file = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        let size = 0; const digest = createHash('sha256');
        try {
          for await (const chunk of chunks) {
            combined.throwIfAborted();
            if (!(chunk instanceof Uint8Array)) throw new RequestError('INVALID_INPUT', '上传需要二进制字节流。');
            size += chunk.byteLength;
            if (size > this.maxFileBytes || size > record.size) throw new RequestError('FILE_TOO_LARGE', '实际文件大小超过声明或传输限制。', 413);
            digest.update(chunk); await file.writeFile(chunk);
          }
          combined.throwIfAborted();
          if (size !== record.size) throw new RequestError('UPLOAD_INCOMPLETE', '上传内容不完整，请重新选择文件。');
          await file.sync();
        } finally { await file.close(); }
        record.hash = digest.digest('hex');
        if (record.purpose === 'chat') {
          const directory = this.draftDirectory(record);
          await mkdir(directory, { mode: 0o700 });
          combined.throwIfAborted();
          authorize?.();
          await rename(staged, join(directory, record.originalName));
          record.name = record.originalName;
          record.status = 'completed';
          record.expiresAt = new Date(Date.now() + draftTtl).toISOString();
          await this.saveUpload(record);
          return this.publicUpload(record);
        }
        const ext = extname(record.originalName); const stem = record.originalName.slice(0, record.originalName.length - ext.length);
        for (let suffix = 0; suffix < 10000; suffix++) {
          combined.throwIfAborted();
          record.name = suffix ? `${stem} (${suffix})${ext}` : record.originalName; record.path = record.name; record.committing = true;
          await this.saveUpload(record);
          authorize?.();
          try { await this.helper(workspaceId, { verb: 'install', source: staged, path: record.path }, undefined, seatId); published = true; break; }
          catch (error) { if (!(error instanceof RequestError) || error.code !== 'FILE_EXISTS') throw error; }
        }
        if (!published) throw new RequestError('UPLOAD_NAMES_EXHAUSTED', '同名文件过多，请更换名称。', 409);
        await unlink(staged); record.status = 'completed'; delete record.committing; await this.saveUpload(record);
        return this.publicUpload(record);
      } catch (error) {
        if (record.purpose === 'chat') await rm(this.draftDirectory(record), { recursive: true, force: true });
        if (!published) { record.status = combined.aborted ? 'cancelled' : 'failed'; record.error = '文件未完成上传，请重试。'; delete record.committing; await this.saveUpload(record); }
        throw error;
      } finally { combined.removeEventListener('abort', abortStream); this.aborts.delete(uploadId); await unlink(staged).catch(() => {}); }
    });
  }
  async list(workspaceId: string, options: { path?: string; search?: string; offset?: number; limit?: number } = {}, seatId?: string): Promise<FileList> {
    await this.directories(workspaceId, seatId);
    const path = filePath(options.path ?? '', true); const offset = options.offset ?? 0; const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500 || (options.search?.length ?? 0) > 200) throw new RequestError('INVALID_INPUT', '文件列表参数无效。');
    return this.helper(workspaceId, { verb: 'list', path, search: options.search ?? '', offset, limit }, undefined, seatId);
  }
  async resolveInputs(workspaceId: string, input: {uploadIds?: string[]; fileRefs?: Array<{path: string}>}, seatId?: string): Promise<FileRef[]> {
    this.workspaces.get(workspaceId, seatId);
    const paths: string[] = [];
    for (const uploadId of new Set(input.uploadIds ?? [])) {
      const upload = await this.loadUpload(workspaceId, uploadId, seatId);
      if (upload.status !== 'completed' || !upload.path) throw new RequestError('UPLOAD_INCOMPLETE', '请等待上传完成或移除失败附件。', 409);
      paths.push(filePath(upload.path));
    }
    for (const reference of input.fileRefs ?? []) paths.push(filePath(reference.path));
    const uniquePaths = new Set(paths);
    if (uniquePaths.size > this.maxAttachments) throw new RequestError('INVALID_INPUT', '附件数量超过限制。');
    const result: FileRef[] = [];
    for (const path of uniquePaths) result.push({ path, name: basename(path), ...await this.helper<{size: number; hash: string}>(workspaceId, { verb: 'hash', path }, undefined, seatId) });
    return result;
  }
  private reservationPath(workspaceId: string, sessionId: string, seatId?: string) {
    return join(this.storageDirectory(workspaceId, seatId), 'reservations', id(sessionId) + '.json');
  }
  private async verifyBytes(root: string, path: string, expected: { hash: string; size: number }, destination?: string) {
    await checkDirectory(root);
    const actual = await runSafeFs<{ size: number; hash: string }>(this.python, {
      root, path, verb: destination ? 'copy' : 'hash', destination, maxBytes: this.maxFileBytes,
    });
    if (actual.hash !== expected.hash || actual.size !== expected.size) throw stateError();
  }
  async verifySessionInput(workspaceId: string, sessionId: string, ref: FileRef, seatId?: string): Promise<void> {
    if ((ref.source !== 'input' && ref.source !== 'output') || !ref.inputId || ref.path !== id(ref.inputId) + '/' + basename(ref.name)) throw inputMissing();
    await this.verifyBytes(join(this.sessionDirectory(workspaceId, sessionId, seatId), 'inputs'), ref.path, ref);
  }
  private inputRef(record: StoredUpload | StoredOutput): FileRef {
    const name = record.name;
    if (!name || !record.hash) throw stateError();
    const inputId = 'uploadId' in record ? record.uploadId : record.downloadId;
    return { name, size: record.size, hash: record.hash, source: 'uploadId' in record ? 'input' : 'output', inputId, path: inputId + '/' + name };
  }
  private async sourceFile(workspaceId: string, sessionId: string, source: SaveSource, seatId?: string) {
    const session = this.sessionDirectory(workspaceId, sessionId, seatId);
    if ('downloadId' in source) {
      const record = await this.outputRecord(workspaceId, source.downloadId, seatId);
      if (record.sessionId !== sessionId) throw inputMissing();
      return { ref: this.inputRef(record), root: join(this.storageDirectory(workspaceId, seatId), 'downloads', source.downloadId), path: 'content' };
    }
    const record = await this.readUpload(workspaceId, source.inputId, seatId);
    if (record.purpose !== 'chat' || record.status !== 'completed' || record.sessionId !== sessionId) throw inputMissing();
    return { ref: this.inputRef(record), root: join(session, 'inputs', source.inputId), path: record.originalName };
  }
  private async draft(workspaceId: string, uploadId: string, seatId?: string, actorUserId?: string) {
    const record = await this.loadUpload(workspaceId, uploadId, seatId, actorUserId);
    if (record.purpose !== 'chat' || record.sessionId) throw unknownUpload();
    if (this.uncertainDrafts.has(uploadId)) throw reserved();
    if (Date.parse(record.expiresAt!) <= Date.now() || record.status === 'cancelled') throw unavailable();
    if (record.status !== 'completed') throw new RequestError('UPLOAD_INCOMPLETE', '请等待上传完成或移除失败附件。', 409);
    return record;
  }
  /** Keep the whole selection outside the mount until Pi durably records the user's message. */
  async prepareInputs(workspaceId: string, input: { attachments?: ChatFileSelection[]; uploadIds?: string[]; fileRefs?: {path: string}[] }, context: InputOwner): Promise<FileRef[]> {
    const { seatId, actorUserId, sessionId, requestId, isolated } = context;
    this.sessionDirectory(workspaceId, sessionId, seatId);
    if (this.damagedSessions.has(sessionId)) throw stateError();
    id(requestId);
    if (input.attachments && (input.uploadIds?.length || input.fileRefs?.length)) throw new RequestError('INVALID_INPUT', '请勿混用附件提交方式。');
    if (!input.attachments) {
      const existing = await this.resolveInputs(workspaceId, input, seatId);
      return isolated ? existing.map(f => ({ ...f, source: 'project' })) : existing;
    }
    const selections = input.attachments;
    if (selections.length > this.maxAttachments) throw new RequestError('INVALID_INPUT', '附件数量超过限制。');
    return this.lock('inputs:' + workspaceId).run(async () => {
      if (this.reservations.has(sessionId)) throw reserved();
      const result = new Map<string, FileRef>();
      const reservation: Reservation = { workspaceId, seatId, actorUserId, sessionId, requestId, isolated, drafts: [], outputs: [] };
      for (const selection of selections) {
        let file: FileRef;
        if ('uploadId' in selection) {
          const record = await this.draft(workspaceId, selection.uploadId, seatId, actorUserId);
          if (this.isReserved(record.uploadId)) throw reserved();
          file = this.inputRef(record);
          await this.verifyBytes(this.draftDirectory(record), record.originalName, file);
          if (!reservation.drafts.includes(record.uploadId)) reservation.drafts.push(record.uploadId);
        } else if ('path' in selection) {
          [file] = await this.resolveInputs(workspaceId, { fileRefs: [selection] }, seatId);
          if (selection.hash !== undefined && selection.hash !== file.hash) throw new RequestError('FILE_HASH_MISMATCH', '项目文件已变化，请重新选择。', 409);
          if (isolated) file.source = 'project';
        } else {
          const { ref, root, path } = await this.sourceFile(workspaceId, sessionId, selection, seatId);
          await this.verifyBytes(root, path, ref);
          file = ref;
          if ('downloadId' in selection && !reservation.outputs.includes(selection.downloadId)) reservation.outputs.push(selection.downloadId);
        }
        result.set((file.source ?? 'project') + ':' + file.path, file);
      }
      if (reservation.drafts.length || reservation.outputs.length) {
        await atomicWrite(this.reservationPath(workspaceId, sessionId, seatId), JSON.stringify(reservation));
        this.reservations.set(sessionId, reservation);
      }
      return [...result.values()];
    });
  }
  /** Replay-safe after a stop between moving a draft and finalizing its upload record. */
  async settleInputs(workspaceId: string, sessionId: string, requestId: string, committed: boolean, seatId?: string) {
    if (!this.reservations.has(sessionId)) return;
    await this.lock('inputs:' + workspaceId).run(async () => {
      const record = this.reservations.get(sessionId);
      if (!record || record.requestId !== requestId) return;
      if (record.workspaceId !== workspaceId || this.workspaces.get(workspaceId, seatId).seatId !== record.seatId) throw inputMissing();
      const { actorUserId, isolated } = record;
      if (committed) {
        const { inputsDir } = await this.executionDirectories(workspaceId, sessionId, seatId, isolated);
        for (const uploadId of record.drafts) {
          const draft = await this.loadUpload(workspaceId, uploadId, seatId, actorUserId);
          if (draft.purpose !== 'chat' || draft.status !== 'completed' || (draft.sessionId && draft.sessionId !== sessionId)) throw stateError();
          const dest = join(inputsDir, uploadId);
          try { await rename(this.draftDirectory(draft), dest); }
          catch (error) { if (!missing(error)) throw error; }
          await this.verifyBytes(dest, draft.originalName, this.inputRef(draft));
          draft.sessionId = sessionId;
          delete draft.expiresAt;
          await this.saveUpload(draft);
        }
        for (const downloadId of record.outputs) {
          const { ref, root, path } = await this.sourceFile(workspaceId, sessionId, { downloadId }, seatId);
          const dest = join(inputsDir, downloadId);
          try { await checkDirectory(dest); }
          catch (error) {
            if (!missing(error)) throw error;
            const temp = join(this.storageDirectory(workspaceId, seatId), 'staging', downloadId);
            await rm(temp, { recursive: true, force: true });
            await mkdir(temp, { mode: 0o700 });
            try {
              await this.verifyBytes(root, path, ref, join(temp, ref.name));
              await rename(temp, dest);
            } finally { await rm(temp, { recursive: true, force: true }); }
          }
          await this.verifyBytes(dest, ref.name, ref);
        }
      }
      await unlink(this.reservationPath(workspaceId, sessionId, seatId));
      this.reservations.delete(sessionId);
    });
  }
  async reconcileInputs(isCommitted: (sessionId: string, requestId: string, reservation: Readonly<Reservation>) => boolean | undefined, onError?: (sessionId: string) => void) {
    for (const sessionId of this.damagedSessions) onError?.(sessionId);
    for (const reservation of this.reservations.values()) {
      const { workspaceId, sessionId, requestId, seatId } = reservation;
      try {
        const outcome = isCommitted(sessionId, requestId, reservation);
        if (outcome !== undefined) await this.settleInputs(workspaceId, sessionId, requestId, outcome, seatId);
      } catch {
        // Retain the durable reservation and all bytes, without stopping recovery of other sessions.
        this.damagedSessions.add(sessionId);
        for (const draft of this.drafts.values()) {
          if (draft.workspaceId === workspaceId && draft.actorUserId === reservation.actorUserId && !this.isReserved(draft.uploadId)) {
            this.uncertainDrafts.add(draft.uploadId);
          }
        }
        onError?.(sessionId);
        console.warn('无法完成会话附件归档，已保留原件及预留记录。');
      }
    }
    await this.cleanupDrafts();
  }
  async openDraft(workspaceId: string, uploadId: string, seatId?: string, actorUserId?: string) {
    const draft = await this.draft(workspaceId, uploadId, seatId, actorUserId);
    return this.openPrivate(this.draftDirectory(draft), draft.originalName, this.inputRef(draft));
  }
  async openInput(workspaceId: string, sessionId: string, inputId: string, seatId?: string) {
    const { root, path, ref } = await this.sourceFile(workspaceId, sessionId, { inputId }, seatId);
    return this.openPrivate(root, path, ref);
  }
  private async openPrivate(root: string, path: string, ref: FileRef): Promise<OpenFile> {
    try {
      await checkDirectory(root);
      const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== ref.size) throw stateError();
        // Verify this descriptor without consuming the subsequent download stream.
        const digest = createHash('sha256');
        const buffer = Buffer.allocUnsafe(Math.min(ref.size, 65536));
        for (let offset = 0; offset < ref.size;) {
          const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, ref.size - offset), offset);
          if (!bytesRead) throw stateError();
          digest.update(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        if (digest.digest('hex') !== ref.hash) throw stateError();
        return { stream: file.createReadStream(), size: ref.size, name: ref.name, contentType: 'application/octet-stream' };
      } catch (error) { await file.close(); throw error; }
    } catch (error) { if (missing(error)) throw inputMissing(); throw error; }
  }
  /** Copy from the immutable version, never from the mutable work tree or a client path. */
  async saveToProject(workspaceId: string, sessionId: string, source: SaveSource, seatId?: string, asCopy = false, authorize?: () => void) {
    if (this.workSessionId) throw inputMissing();
    const release = this.workspaces.acquireWrite(workspaceId, seatId);
    try {
      const { ref, root, path } = await this.sourceFile(workspaceId, sessionId, source, seatId);
      const directory = join(this.sessionDirectory(workspaceId, sessionId, seatId), 'saved');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await checkDirectory(directory);
      return await this.lock('save:' + workspaceId).run(async () => {
        const receipt = join(directory, id(ref.inputId!) + '.json');
        const raw = await readControlled(receipt, 16384, true);
        if (raw) {
          const prior = parseJsonStrict(raw) as SaveReceipt;
          if (prior.hash !== ref.hash || prior.size !== ref.size || filePath(prior.path) !== prior.path || basename(prior.path) !== prior.path) throw stateError();
          let state: 'missing' | 'changed' | 'current' = 'missing';
          try {
            const [current] = await this.resolveInputs(workspaceId, { fileRefs: [{ path: prior.path }] }, seatId);
            state = current.hash === prior.hash ? 'current' : 'changed';
          } catch (error) { if (!(error instanceof RequestError) || error.code !== 'FILE_NOT_FOUND') throw error; }
          authorize?.();
          if (state === 'current' || !asCopy) return { path: prior.path, name: prior.path, hash: prior.hash, size: prior.size, state };
        }
        const staging = join(this.storageDirectory(workspaceId, seatId), 'staging');
        await checkDirectory(staging);
        const staged = join(staging, randomUUID() + '.save');
        try {
          await this.verifyBytes(root, path, ref, staged);
          const ext = extname(ref.name);
          const stem = ref.name.slice(0, ref.name.length - ext.length);
          for (let suffix = 0; suffix < 10000; suffix++) {
            const name = filePath(suffix ? `${stem} (${suffix})${ext}` : ref.name);
            if (Buffer.byteLength(name) > 255) throw new RequestError('INVALID_INPUT', '同名文件过长，请先整理项目目录。');
            const next = { path: name, hash: ref.hash, size: ref.size };
            // Record the destination before committing. On an uncertain restart, recheck rather than blindly copy again.
            await atomicWrite(receipt, JSON.stringify(next));
            try {
              authorize?.();
              await this.helper(workspaceId, { verb: 'install', source: staged, path: name }, undefined, seatId);
            }
            catch (error) {
              if (raw) await atomicWrite(receipt, raw); else await unlink(receipt);
              if (error instanceof RequestError && error.code === 'FILE_EXISTS') continue;
              throw error;
            }
            return { ...next, name, state: 'current' as const };
          }
          throw new RequestError('UPLOAD_NAMES_EXHAUSTED', '同名文件过多，请更换名称。', 409);
        } finally { await unlink(staged).catch(error => { if (!missing(error)) throw error; }); }
      });
    } finally { release(); }
  }
  async openContent(workspaceId: string, inputPath: string, seatId?: string, expectedHash?: string): Promise<OpenFile> {
    await this.directories(workspaceId, seatId); const path = filePath(inputPath);
    const destination = join(this.storageDirectory(workspaceId, seatId), 'previews', randomUUID());
    try {
      const info = await this.helper<{size: number; hash: string}>(workspaceId, { verb: 'copy', path, destination }, undefined, seatId);
      if (expectedHash && expectedHash !== info.hash) throw new RequestError('FILE_HASH_MISMATCH', '项目文件已发生变化。', 409);
      const stream = createReadStream(destination); stream.once('close', () => { void unlink(destination).catch(() => {}); });
      return { stream, size: info.size, name: basename(path), contentType: 'application/octet-stream' };
    } catch (error) { await unlink(destination).catch(() => {}); throw error; }
  }
  private async outputRecord(workspaceId: string, downloadId: string, seatId?: string): Promise<StoredOutput> {
    const workspace = this.workspaces.get(workspaceId, seatId);
    await this.directories(workspaceId, seatId);
    const directory = join(this.storageDirectory(workspaceId, seatId), 'downloads', id(downloadId));
    try { await checkDirectory(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RequestError('DOWNLOAD_NOT_FOUND', '下载文件不存在。', 404); throw error; }
    const raw = await readControlled(join(directory, 'record.json'), 16384, true);
    if (!raw) throw new RequestError('DOWNLOAD_NOT_FOUND', '下载文件不存在。', 404);
    const record = parseJsonStrict(raw) as StoredOutput;
    if (record.schemaVersion !== 1 || record.downloadId !== downloadId || record.workspaceId !== workspaceId || record.taskSpaceId !== workspace.taskSpaceId || record.seatId !== workspace.seatId || !UUID.test(record.sessionId) || !UUID.test(record.requestId) || !record.toolCallId || !HASH.test(record.hash) || !Number.isSafeInteger(record.size) || record.size < 0) throw stateError();
    validatedPath(record.path);
    // Upload names reserve room for collision suffixes; generated files need no such restriction.
    if (record.name !== basename(record.path)) throw stateError();
    return record;
  }
  private publicOutput(record: StoredOutput): FileOutput { return {downloadId: record.downloadId, workspaceId: record.workspaceId, sessionId: record.sessionId, requestId: record.requestId, toolCallId: record.toolCallId, createdAt: record.createdAt, path: record.path, name: record.name, size: record.size, hash: record.hash}; }
  async installArtifact(workspaceId: string, targetPath: string, content: Buffer, seatId: string, signal?: AbortSignal): Promise<void> {
    const path = filePath(targetPath);
    if (content.length > this.maxFileBytes) throw new RequestError('FILE_TOO_LARGE', '文件超过当前传输大小限制。', 413);
    const release = this.workspaces.acquireWrite(workspaceId, seatId);
    try {
      await this.directories(workspaceId, seatId);
      signal?.throwIfAborted();
      const staged = join(this.storageDirectory(workspaceId, seatId), 'staging', randomUUID());
      const file = await open(staged, 'wx', 0o600);
      try {
        try { await file.writeFile(content, { signal }); await file.sync(); } finally { await file.close(); }
        signal?.throwIfAborted();
        // Commit without interruption. link(2) atomically refuses an existing target.
        await this.helper(workspaceId, { verb: 'install-artifact', path, source: staged }, undefined, seatId);
      } finally { await unlink(staged); }
    } finally { release(); }
  }
  async publish(workspaceId: string, input: {sessionId: string; requestId: string; toolCallId: string; path: string; expectedHash?: string}, signal?: AbortSignal, seatId?: string): Promise<FileOutput> {
    const workspace = this.workspaces.get(workspaceId, seatId); id(input.sessionId); id(input.requestId);
    if (this.workspaces.binding(input.sessionId, seatId) !== workspaceId || (this.workSessionId && input.sessionId !== this.workSessionId) || !input.toolCallId || input.toolCallId.length > 256) throw new RequestError('INVALID_INPUT', '文件交付归属无效。');
    const path = filePath(input.path); await this.directories(workspaceId, seatId);
    const { expectedHash, ...metadata } = input;
    const hashConflict = () => new RequestError('FILE_HASH_MISMATCH', '晋升文件与候选产物不一致。', 409);
    // Serialize publication with the scan of this workspace's immutable receipts.
    return this.lock('publish:' + workspaceId).run(async () => {
      const downloads = join(this.storageDirectory(workspaceId, seatId), 'downloads');
      for (const downloadId of await readdir(downloads)) {
        id(downloadId);
        const raw = await readControlled(join(downloads, downloadId, 'record.json'), 16384, true); if (!raw) continue;
        const prior = await this.outputRecord(workspaceId, downloadId, seatId);
        if (prior.sessionId === input.sessionId && prior.requestId === input.requestId && prior.toolCallId === input.toolCallId) {
          if (expectedHash !== undefined && (prior.hash !== expectedHash || prior.path !== path)) throw hashConflict();
          return this.publicOutput(prior);
        }
      }
      signal?.throwIfAborted();
      const downloadId = randomUUID(); const directory = join(downloads, downloadId); await mkdir(directory, { mode: 0o700 });
      let info: {size: number; hash: string};
      try {
        info = await this.helper<typeof info>(workspaceId, { verb: 'copy', path, destination: join(directory, 'content') }, signal, seatId);
        if (expectedHash !== undefined && info.hash !== expectedHash) throw hashConflict();
      } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
      const record: StoredOutput = { schemaVersion: 1, ...metadata, path, name: basename(path), ...info, workspaceId, taskSpaceId: workspace.taskSpaceId, seatId: workspace.seatId, downloadId, createdAt: new Date().toISOString() };
      await atomicWrite(join(directory, 'record.json'), JSON.stringify(record)); return this.publicOutput(record);
    });
  }
  async openDownload(workspaceId: string, downloadId: string, seatId?: string): Promise<OpenFile> {
    const record = await this.outputRecord(workspaceId, downloadId, seatId);
    this.sessionDirectory(workspaceId, record.sessionId, seatId);
    return this.openPrivate(join(this.storageDirectory(workspaceId, seatId), 'downloads', downloadId), 'content', record);
  }
}
