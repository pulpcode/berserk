import { buffer } from 'node:stream/consumers';
import { fileHash } from '../skills/package.js';
import type { FileRef } from '../contracts/files.js';
import type { FileService } from '../files/service.js';
import { RequestError } from '../contracts/errors.js';
import type { RequestSandbox } from '../execution/docker.js';
import { authoringReferenceMaxBytes, readAuthoringReference } from './reference.js';

export async function readAttachedReference(
  files: FileService, workspaceId: string, seatId: string, inputs: readonly FileRef[],
  params: { path: string; member?: string; offset?: number }, sandbox: RequestSandbox | undefined, signal: AbortSignal,
) {
  const path = params.path.replace(/^\/workspace\//, '');
  const ref = inputs.find(input => input.path === path);
  if (!ref) throw new RequestError('FORBIDDEN', '仅可读取当前消息引用的附件。', 403);
  if (ref.size > authoringReferenceMaxBytes) throw new RequestError('FILE_TOO_LARGE', '附件超过参考文件解析限制。', 413);
  signal.throwIfAborted();
  const { stream, size } = await files.openContent(workspaceId, ref.path, seatId);
  try {
    const changed = () => new RequestError('FILE_HASH_MISMATCH', '附件已变化，请重新引用后再分析。', 409);
    if (size !== ref.size) throw changed();
    const bytes = await buffer(stream);
    signal.throwIfAborted();
    if (fileHash(bytes) !== ref.hash) throw changed();
    return await readAuthoringReference(ref.name, bytes, params.member, params.offset, sandbox, signal);
  } finally { stream.destroy(); }
}
