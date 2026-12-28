const textExtensions = new Set(['txt', 'md', 'csv', 'json', 'py', 'js', 'ts', 'tsx', 'jsx', 'sh', 'yaml', 'yml', 'toml', 'xml', 'html', 'svg', 'css', 'log']);
function bounded(width: number, height: number) {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16_000_000;
}

/** Same limits for local thumbnails and authorized content responses. Never serve executable MIME types. */
export function previewType(name: string, bytes: Uint8Array): string | undefined {
  if (bytes.length > 10 * 1024 * 1024 || name.lastIndexOf('.') <= 0) return;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ext === 'png') {
    if (bytes.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
      && view.getUint32(12) === 0x49484452 && bounded(view.getUint32(16), view.getUint32(20))) return 'image/png';
    return;
  }
  if (ext === 'jpg' || ext === 'jpeg') {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 0xff) return;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9) return;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) return;
      if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
        if (length >= 8 && bounded(view.getUint16(offset + 5), view.getUint16(offset + 3))) return 'image/jpeg';
        return;
      }
      offset += length;
    }
    return;
  }
  // PDF bytes are for the restricted first-page renderer, never a browser PDF embed.
  if (ext === 'pdf') {
    if (bytes.length >= 8 && view.getUint32(0) === 0x25504446 && bytes[4] === 45) return 'application/octet-stream';
    return;
  }
  if (!textExtensions.has(ext) || bytes.length > 1024 * 1024) return;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    for (const char of text) if (char.charCodeAt(0) < 32 && !['\n', '\r', '\t'].includes(char)) return;
    return 'text/plain; charset=utf-8';
  } catch { return; }
}
