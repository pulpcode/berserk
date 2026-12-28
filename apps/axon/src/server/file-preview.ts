import { previewType as classify } from '../contracts/file-preview.js';
import { RequestError } from '../contracts/errors.js';

export function previewType(name: string, bytes: Buffer): string {
  const type = classify(name, bytes);
  if (!type) throw new RequestError('FILE_PREVIEW_UNAVAILABLE', '此文件暂不支持在线预览，请下载查看。', 415);
  return type;
}
