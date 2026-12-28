import { guardedTool, safetyTraits } from './guarded-tools.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import type { FileOutput, SubagentArtifactRef, SubagentSummary } from '../contracts/index.js';
import { RequestError } from '../contracts/errors.js';
import type { SubagentSandboxScope } from '../execution/subagent-scope.js';
import { filePath, type FileService, type OpenFile } from '../files/service.js';
import { atomicWrite, checkDirectory, missing, Mutex, parseJsonStrict, readControlled, stateError } from '../resources/files.js';
import { UUID } from '../workspaces/store.js';

const maxBytes = 20 * 1024 * 1024;
const maxArtifacts = 10;
type Parent = { workspaceId: string; seatId: string; sessionId: string; requestId: string };
export interface SubagentArtifactOwner extends Parent { subagentId: string }
type Source = { kind: 'file'; scope: Pick<SubagentSandboxScope, 'extractArtifact'>; path: string }
  | { kind: 'full_output'; text: string };
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const notFound = () => new RequestError('SUBAGENT_ARTIFACT_NOT_FOUND', '候选产物不存在。', 404);
const tooLarge = () => new RequestError('SUBAGENT_ARTIFACT_TOO_LARGE', '单个候选产物不能超过 20 MiB。', 413);

function artifactName(name: string) {
  // Leave room for the UUID and hyphen in a 255-byte filesystem component.
  if (!name.trim() || name.includes('/') || Buffer.byteLength(name) > 218 || Buffer.from(name).toString() !== name) {
    throw new RequestError('INVALID_INPUT', '候选产物文件名无效。');
  }
  return filePath(name);
}
function blobName(ref: Pick<SubagentArtifactRef, 'artifactId' | 'name'>) { return ref.artifactId + '-' + ref.name; }
function virtualPath(child: string, ref: Pick<SubagentArtifactRef, 'artifactId' | 'name'>) {
  return '/subagent-artifacts/' + child + '/' + blobName(ref);
}

async function storageDirectory(files: FileService, owner: SubagentArtifactOwner, create: boolean, hasReceipt = false) {
  const { workspaceId, sessionId, seatId, requestId, subagentId } = owner;
  if (!seatId || ![workspaceId, sessionId, requestId, subagentId].every(id => UUID.test(id))
    || files.workspaces.binding(sessionId, seatId) !== workspaceId) throw notFound();
  let directory = files.storageDirectory(workspaceId, seatId);
  if (create) await files.prepareWorkspace(workspaceId, seatId);
  for (const component of ['subagent-artifacts', requestId, subagentId]) {
    directory = join(directory, component);
    if (create) {
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    try { await checkDirectory(directory); }
    catch (error) { if (missing(error)) throw hasReceipt ? stateError() : notFound(); throw error; }
  }
  return directory;
}

/** Same reference decoder for the private index and the immutable parent receipt. */
export function validSubagentArtifacts(value: unknown, subagentId: string): value is SubagentArtifactRef[] {
  if (!Array.isArray(value) || value.length > maxArtifacts) return false;
  const refs: SubagentArtifactRef[] = value;
  try {
    const ids = new Set<string>();
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object' || typeof ref.artifactId !== 'string' || !UUID.test(ref.artifactId) || ids.has(ref.artifactId)
        || !Object.keys(ref).every(key => ['artifactId', 'name', 'path', 'size', 'hash', 'mimeType', 'description', 'kind'].includes(key))
        || (ref.mimeType !== undefined && typeof ref.mimeType !== 'string')
        || typeof ref.name !== 'string' || artifactName(ref.name) !== ref.name || ref.path !== virtualPath(subagentId, ref)
        || !Number.isSafeInteger(ref.size) || ref.size < 0 || ref.size > maxBytes || typeof ref.hash !== 'string' || !/^[0-9a-f]{64}$/.test(ref.hash)
        || (ref.kind !== 'file' && ref.kind !== 'full_output') || (ref.description !== undefined && (typeof ref.description !== 'string' || ref.description.length > 2000))) return false;
      ids.add(ref.artifactId);
    }
    return true;
  } catch { return false; }
}

async function loadIndex(directory: string, owner: SubagentArtifactOwner, verifiedOwner = false): Promise<SubagentArtifactRef[]> {
  const raw = await readControlled(join(directory, 'index.json'), 256 * 1024, true).catch(() => { throw stateError(); });
  if (raw === null) {
    // Once bytes exist a missing index is corruption. Preserve the files for recovery.
    if ((await readdir(directory)).some(entry => UUID.test(entry.slice(0, 36)) && entry[36] === '-')) throw stateError();
    return [];
  }
  try {
    const index = parseJsonStrict(raw) as SubagentArtifactOwner & { schemaVersion: number; artifacts: SubagentArtifactRef[] };
    if (index.schemaVersion !== 1 || !Array.isArray(index.artifacts) || index.artifacts.length > maxArtifacts) throw stateError();
    if (index.workspaceId !== owner.workspaceId || index.seatId !== owner.seatId || index.sessionId !== owner.sessionId
      || index.requestId !== owner.requestId || index.subagentId !== owner.subagentId) throw verifiedOwner ? stateError() : notFound();
    if (!validSubagentArtifacts(index.artifacts, owner.subagentId)) throw stateError();
    return index.artifacts;
  } catch (error) {
    if (error instanceof RequestError && error.code === 'SUBAGENT_ARTIFACT_NOT_FOUND') throw error;
    throw stateError();
  }
}

// The host owns file-storage exclusively. Serialize writers per child, including quota checks.
const writers = new Map<string, { lock: Mutex; pending: number }>();
export async function saveSubagentArtifact(files: FileService, owner: SubagentArtifactOwner,
  input: Source & { name?: string; description?: string }, signal?: AbortSignal): Promise<SubagentArtifactRef> {
  const name = artifactName(input.name ?? (input.kind === 'file' ? basename(input.path) : 'full-result.md'));
  if (input.description !== undefined && input.description.length > 2000) throw new RequestError('INVALID_INPUT', '候选产物说明过长。');
  signal?.throwIfAborted();
  const release = files.workspaces.acquireWrite(owner.workspaceId, owner.seatId);
  let extractionFailure: unknown;
  try {
    const directory = await storageDirectory(files, owner, true);
    const writer = writers.get(directory) ?? { lock: new Mutex(), pending: 0 };
    writers.set(directory, writer); writer.pending++;
    try {
      return await writer.lock.run(async () => {
        signal?.throwIfAborted();
        // The writer already verified the session binding and owns this child directory.
        const artifacts = await loadIndex(directory, owner, true);
        if (artifacts.length >= maxArtifacts) throw new RequestError('SUBAGENT_ARTIFACT_LIMIT', '每个子任务最多保存 10 个候选产物。', 409);
        // A host crash between blob fsync and index rename can leave an unpublished blob.
        const published = new Set(artifacts.map(ref => ref.artifactId));
        for (const entry of await readdir(directory)) {
          const id = entry.slice(0, 36);
          if (UUID.test(id) && entry[36] === '-' && !published.has(id)) await unlink(join(directory, entry));
        }
        if (input.kind === 'full_output' && Buffer.byteLength(input.text) > maxBytes) throw tooLarge();
        const bytes = input.kind === 'full_output' ? Buffer.from(input.text) : await input.scope.extractArtifact(input.path, maxBytes, signal)
          .catch(error => { extractionFailure = error; throw error; });
        if (bytes.length > maxBytes) throw tooLarge();
        signal?.throwIfAborted();
        const identity = { artifactId: randomUUID(), name };
        const ref: SubagentArtifactRef = { ...identity, path: virtualPath(owner.subagentId, identity), size: bytes.length,
          hash: digest(bytes), kind: input.kind, ...(input.description !== undefined ? { description: input.description } : {}) };
        const { workspaceId, seatId, sessionId, requestId, subagentId } = owner;
        const index = { schemaVersion: 1, workspaceId, seatId, sessionId, requestId, subagentId, artifacts };
        const indexPath = join(directory, 'index.json');
        if (!artifacts.length) await atomicWrite(indexPath, JSON.stringify(index), signal);
        const path = join(directory, blobName(ref));
        const handle = await open(path, 'wx', 0o600);
        try {
          try { await handle.writeFile(bytes, { signal }); await handle.sync(); } finally { await handle.close(); }
          await atomicWrite(indexPath, JSON.stringify({ ...index, artifacts: [...artifacts, ref] }), signal);
        } catch (error) { await unlink(path); throw error; }
        return ref;
      });
    } finally { if (--writer.pending === 0) writers.delete(directory); }
  } catch (error) {
    // A container/launcher error belongs to the current child. Only failures
    // while accessing the host archive participate in evidence recovery.
    if (error !== extractionFailure && isHostFileError(error)) throw stateError();
    throw error;
  } finally { release(); }
}

async function readArtifact(files: FileService, owner: SubagentArtifactOwner, artifactId: string, expected?: SubagentArtifactRef) {
  if (!UUID.test(artifactId)) throw notFound();
  const directory = await storageDirectory(files, owner, false, Boolean(expected));
  const ref = (await loadIndex(directory, owner, Boolean(expected))).find(item => item.artifactId === artifactId);
  if (!ref) throw expected ? stateError() : notFound();
  if (expected && (ref.hash !== expected.hash || ref.size !== expected.size || ref.name !== expected.name || ref.path !== expected.path
    || ref.kind !== expected.kind || ref.artifactId !== expected.artifactId || ref.description !== expected.description || ref.mimeType !== expected.mimeType)) throw stateError();
  const handle = await open(join(directory, blobName(ref)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw stateError(); });
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== ref.size) throw stateError();
    const bytes = Buffer.alloc(ref.size);
    let offset = 0;
    while (offset < ref.size) {
      const { bytesRead } = await handle.read(bytes, offset, ref.size - offset, offset);
      if (!bytesRead) throw stateError();
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== ref.size || digest(bytes) !== ref.hash) throw stateError();
    files.workspaces.get(owner.workspaceId, owner.seatId);
    return { ref, bytes };
  } finally { await handle.close(); }
}

export async function openSubagentArtifact(files: FileService, owner: SubagentArtifactOwner, artifactId: string,
  expected?: SubagentArtifactRef): Promise<OpenFile> {
  const { ref, bytes } = await readArtifact(files, owner, artifactId, expected);
  return { name: ref.name, size: ref.size, contentType: 'application/octet-stream', stream: Readable.from([bytes]) };
}

// Pi normally turns a thrown tool error into a recoverable toolResult. A failed
// host evidence check must stop this request before the model can rely on it.
function isHostFileError(error: unknown) {
  const fsError = error as NodeJS.ErrnoException | undefined;
  return fsError && typeof fsError.errno === 'number' && typeof fsError.syscall === 'string';
}

function handleArtifactFailure(error: unknown, onCorruption?: () => void): never {
  if (error instanceof RequestError && error.code === 'RESOURCE_STATE_INVALID') onCorruption?.();
  throw error;
}

export function subagentArtifactSaveTool(files: FileService, owner: SubagentArtifactOwner, scope: Pick<SubagentSandboxScope, 'extractArtifact'>,
  record: (artifact: SubagentArtifactRef) => void, onCorruption?: () => void) {
  return guardedTool(defineTool({ name: 'subagent_artifact_save', label: '保存候选产物', description: '将本子任务工作目录中的文件登记为候选产物，供主专家复核。',
    parameters: Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }), name: Type.Optional(Type.String({ minLength: 1, maxLength: 218 })),
      description: Type.Optional(Type.String({ maxLength: 2000 })) }, { additionalProperties: false }), executionMode: 'sequential',
    execute: async (_toolCallId, params, signal) => {
      const artifact = await saveSubagentArtifact(files, owner, { kind: 'file', scope, ...params }, signal)
        .catch(error => handleArtifactFailure(error, onCorruption));
      record(artifact);
      return { content: [{ type: 'text', text: JSON.stringify(artifact) }], details: { artifact } };
    },
  }),{traits:safetyTraits('R1_WORKSPACE_WRITE')});
}

export function subagentArtifactPromoteTool(files: FileService, parent: Parent, options: {
  children: () => readonly Pick<SubagentSummary, 'subagentId' | 'parentRequestId' | 'artifacts'>[];
  authorize: (deliverToUser: boolean) => void;
  onCorruption?: () => void;
  output: (file: FileOutput) => void;
}) {
  return guardedTool(defineTool({ name: 'subagent_artifact_promote', label: '晋升候选产物', description: '将已复核的候选产物复制到当前工作目录 /workspace。已有同名文件时失败。可同时生成固定下载副本。',
    parameters: Type.Object({ artifactId: Type.String({ format: 'uuid' }), targetPath: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
      deliverToUser: Type.Optional(Type.Boolean()) }, { additionalProperties: false }), executionMode: 'sequential',
    execute: async (toolCallId, params, signal) => {
      const deliver = params.deliverToUser === true;
      options.authorize(deliver); signal?.throwIfAborted();
      const child = options.children().find(item => item.parentRequestId === parent.requestId && item.artifacts?.some(ref => ref.artifactId === params.artifactId));
      const expected = child?.artifacts?.find(ref => ref.artifactId === params.artifactId);
      if (!child || !expected) throw notFound();
      const { bytes, ref } = await readArtifact(files, { ...parent, subagentId: child.subagentId }, params.artifactId, expected)
        .catch(error => handleArtifactFailure(isHostFileError(error) ? stateError() : error, options.onCorruption));
      const path = filePath(params.targetPath ?? ref.name);
      options.authorize(deliver);
      await files.installArtifact(parent.workspaceId, path, bytes, parent.seatId, signal);
      let file: FileOutput | undefined;
      if (deliver) {
        try {
          options.authorize(true); signal?.throwIfAborted();
          file = await files.publish(parent.workspaceId, { sessionId: parent.sessionId, requestId: parent.requestId, toolCallId, path,
            expectedHash: ref.hash }, signal, parent.seatId);
          options.output(file);
        } catch (cause) { throw new Error('候选产物已复制到 /workspace/' + path + '，交付未确认，请检查后继续。', { cause }); }
      }
      return { content: [{ type: 'text', text: '候选产物已晋升到 /workspace/' + path + (file ? '，已生成固定下载副本。' : '。') }],
        details: { path, artifactId: ref.artifactId, ...(file ? { file } : {}) } };
    },
  }),{traits:safetyTraits('R1_WORKSPACE_WRITE')});
}
