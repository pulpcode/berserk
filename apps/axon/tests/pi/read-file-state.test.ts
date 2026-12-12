import { describe, expect, it } from 'vitest';
import { ReadFileState, type FileReadStamp } from '../../src/pi/read-file-state.js';
const stamp = (sha256 = 'original', partial = false): FileReadStamp => ({ mtimeMs: 1, size: 8, sha256, partial });

describe('session read evidence', () => {
  it('allows new files but requires a complete read for existing files', () => {
    const state = new ReadFileState();
    expect(() => state.assertWritable('x')).not.toThrow();
    expect(() => state.assertWritable('x', stamp())).toThrow('尚未完整读取');
    state.remember('x', stamp('original', true));
    expect(() => state.assertWritable('x', stamp())).toThrow('尚未完整读取');
    state.remember('/workspace/x', stamp());
    expect(() => state.assertWritable('./x', stamp())).not.toThrow();
  });
  it('detects other-session and bash edits even when size and mtime match', () => {
    const a = new ReadFileState(), b = new ReadFileState();
    a.remember('x', stamp()); b.remember('x', stamp());
    a.assertWritable('x', stamp()); a.remember('x', stamp('changed'));
    expect(() => b.assertWritable('x', stamp('changed'))).toThrow('已被其他操作修改');
    expect(() => a.assertWritable('x', stamp('changed'))).not.toThrow();
  });
  it('does not grant authority by mutating a stamp or across sessions', () => {
    const state = new ReadFileState(), read = stamp(); state.remember('x', read);
    read.sha256 = 'changed'; state.get('x')!.sha256 = 'changed';
    expect(() => state.assertWritable('x', stamp('changed'))).toThrow('已被其他操作修改');
    state.forget('x'); expect(state.get('x')).toBeUndefined();
    state.remember('x', stamp()); state.clear(); expect(state.get('x')).toBeUndefined();
  });
});
