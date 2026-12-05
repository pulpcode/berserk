import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { RequestError } from '../contracts/errors.js';
import type { RequestSandbox } from '../execution/docker.js';
import { visitZip } from '../skills/import.js';
import { skillLimits } from '../skills/package.js';

export const authoringReferenceMaxBytes = skillLimits.archiveBytes;
const textPage = 12_000;
const directoryPage = 32;
const documentHelper = readFileSync(new URL('./reference-document.py', import.meta.url), 'utf8');

export async function readAuthoringReference(name: string, bytes: Buffer, member?: string, offset = 0,
  sandbox?: Pick<RequestSandbox, 'runFileHelper'>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (bytes.length > authoringReferenceMaxBytes) throw new RequestError('FILE_TOO_LARGE', '参考附件超过读取上限。', 413);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError('INVALID_INPUT', '参考资料偏移量无效。');

  if (extname(name).toLowerCase() === '.zip') {
    const entries: Array<{ path: string; size: number }> = [];
    let selected: Buffer | undefined;
    await visitZip(bytes, async (path, size, read) => {
      entries.push({ path, size });
      if (path === member) selected = await read();
    }, signal);
    if (member === undefined) return { name, entries: entries.slice(offset, offset + directoryPage), totalEntries: entries.length,
      ...(offset + directoryPage < entries.length ? { nextOffset: offset + directoryPage } : {}) };
    if (!selected) throw new RequestError('INVALID_INPUT', 'ZIP 中没有此成员，请按实际目录选择。');
    bytes = selected;
  } else if (member !== undefined) throw new RequestError('INVALID_INPUT', '只有 ZIP 附件可以选择成员。');

  const source = member === undefined ? { name } : { name, member };
  const extension = extname(member ?? name).toLowerCase();
  if (['.pdf', '.docx', '.xlsx'].includes(extension)) {
    if (!sandbox) throw new RequestError('EXECUTION_UNAVAILABLE', '解析 PDF、Word 或 Excel 需要可用的文件执行环境。');
    const output = await sandbox.runFileHelper(['-c', documentHelper, extension, String(offset), String(textPage)],
      bytes, signal, textPage * 6 + 1024);
    const page: { text: string; nextOffset?: number } = JSON.parse(output.toString('utf8'));
    return { ...source, offset, ...page };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (/[^\P{Cc}\t\n\r]/u.test(text)) throw new Error('binary');
  } catch {
    throw new RequestError('INVALID_INPUT', '此参考文件不是可读 UTF-8 文本或受支持的 PDF、DOCX、XLSX 文档。');
  }
  let end = Math.min(text.length, offset + textPage);
  if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
  return { ...source, offset, text: text.slice(offset, end), ...(end < text.length ? { nextOffset: end } : {}) };
}
