import { posix } from 'node:path';

export interface FileReadStamp { mtimeMs: number; size: number; sha256: string; partial: boolean }
/** Session-local evidence of bytes actually returned to the model; no I/O or locks. */
export class ReadFileState {
  private readonly files = new Map<string, FileReadStamp>();
  remember(path: string, stamp: FileReadStamp): void { this.files.set(posix.resolve('/workspace', path), { ...stamp }); }
  get(path: string): FileReadStamp | undefined {
    const stamp = this.files.get(posix.resolve('/workspace', path));
    return stamp && { ...stamp };
  }
  forget(path: string): void { this.files.delete(posix.resolve('/workspace', path)); }
  clear(): void { this.files.clear(); }
  assertWritable(path: string, current?: FileReadStamp): void {
    if (!current) return;
    const read = this.get(path);
    if (!read || read.partial) throw new Error('文件已存在且当前会话尚未完整读取最新内容；为防止盲写覆盖，请先调用 read 读取该文件后再修改。');
    if (current.sha256 !== read.sha256) throw new Error('文件自上次读取后已被其他操作修改；为防止覆盖并发变更，请重新调用 read 获取最新内容后再编辑。');
  }
}
