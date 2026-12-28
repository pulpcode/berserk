import { useEffect, useState } from 'react';
import { File, FileArchive, FileCode, FileImage, FileSpreadsheet, FileText } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { previewType } from '../contracts/file-preview';
import { useApi, checkResponse } from './api';
import { quoteSource } from './QuoteReferences';
import { fingerprint } from './quoteAnchors';

export function fileSize(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`; }
export const currentFileUrl = (workspaceId: string, path: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/files/content?path=${encodeURIComponent(path)}`;
type FileKindTone = 'doc' | 'sheet' | 'image' | 'code' | 'archive' | 'generic';
type FileKind = { label: string; Icon: typeof FileText; tone: FileKindTone };
const fileKinds: Record<string, FileKind> = {
  md: { label: 'Markdown', Icon: FileText, tone: 'doc' }, txt: { label: '文本', Icon: FileText, tone: 'doc' }, pdf: { label: 'PDF', Icon: FileText, tone: 'doc' },
  csv: { label: 'CSV 表格', Icon: FileSpreadsheet, tone: 'sheet' }, xls: { label: 'Excel 表格', Icon: FileSpreadsheet, tone: 'sheet' }, xlsx: { label: 'Excel 表格', Icon: FileSpreadsheet, tone: 'sheet' },
  png: { label: 'PNG 图像', Icon: FileImage, tone: 'image' }, jpg: { label: 'JPEG 图像', Icon: FileImage, tone: 'image' }, jpeg: { label: 'JPEG 图像', Icon: FileImage, tone: 'image' }, gif: { label: 'GIF 图像', Icon: FileImage, tone: 'image' }, webp: { label: 'WebP 图像', Icon: FileImage, tone: 'image' },
  json: { label: 'JSON', Icon: FileCode, tone: 'code' }, html: { label: 'HTML', Icon: FileCode, tone: 'code' }, css: { label: 'CSS', Icon: FileCode, tone: 'code' }, js: { label: 'JavaScript', Icon: FileCode, tone: 'code' }, ts: { label: 'TypeScript', Icon: FileCode, tone: 'code' }, tsx: { label: 'TypeScript', Icon: FileCode, tone: 'code' }, jsx: { label: 'JavaScript', Icon: FileCode, tone: 'code' }, py: { label: 'Python', Icon: FileCode, tone: 'code' }, sh: { label: 'Shell', Icon: FileCode, tone: 'code' }, yaml: { label: 'YAML', Icon: FileCode, tone: 'code' }, yml: { label: 'YAML', Icon: FileCode, tone: 'code' }, toml: { label: 'TOML', Icon: FileCode, tone: 'code' }, xml: { label: 'XML', Icon: FileCode, tone: 'code' }, svg: { label: 'SVG', Icon: FileCode, tone: 'code' },
  zip: { label: 'ZIP 压缩包', Icon: FileArchive, tone: 'archive' }, tar: { label: 'TAR 压缩包', Icon: FileArchive, tone: 'archive' }, gz: { label: 'Gzip 压缩包', Icon: FileArchive, tone: 'archive' },
};

/** Local presentation metadata only: known extensions get a label and icon, everything else stays generic. */
export function fileKind(name: string): FileKind {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return Object.hasOwn(fileKinds, extension) ? fileKinds[extension] : { label: extension ? extension.toUpperCase() : '文件', Icon: File, tone: 'generic' };
}

export type PreviewPayload = { text?: string; image?: string; retain?: () => () => void };
type PreviewEntry = { name: string; path?: string };

export function thumbnailText(bytes: Uint8Array) {
  // stream=true ignores an incomplete trailing UTF-8 character at the byte boundary.
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, 8192), { stream: bytes.length > 8192 })
    .split(/\r\n?|\n/, 32).join('\n');
}

export function useFilePreview(name: string, endpoint?: string, local?: File, thumbnail = false, reload = 0) {
  const { url, request } = useApi();
  const [state, setState] = useState<{ key: string; file?: File; content?: PreviewPayload; error?: string }>();
  const key = JSON.stringify([name, endpoint, thumbnail, reload]);
  const enabled = Boolean(local || endpoint);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let release: (() => void) | undefined;
    void (async () => {
      try {
        const max = 10 * 1024 * 1024;
        if (local && local.size > max) throw new Error('文件较大，无法在线预览。');
        const response = !local && endpoint ? await checkResponse(await request(url(endpoint + (endpoint.includes('?') ? '&' : '?') + 'preview=1'), { signal, cache: 'no-store' })) : undefined;
        const blob = local || await response!.blob();
        if (blob.size > max) throw new Error('文件较大，无法在线预览。');
        const bytes = new Uint8Array(await blob.arrayBuffer());
        signal.throwIfAborted();
        const type = previewType(name, bytes)?.split(';')[0];
        if (!type || response && type !== response.headers.get('content-type')?.split(';')[0]) throw new Error('此文件暂不支持在线预览。');
        if (type === 'text/plain') {
          const text = thumbnail ? thumbnailText(bytes) : new TextDecoder().decode(bytes);
          setState({ key, file: local, content: { text } });
          return;
        }
        let bitmap: Blob;
        if (type === 'image/png' || type === 'image/jpeg') bitmap = blob.slice(0, blob.size, type);
        else if (type === 'application/octet-stream' && /\.pdf$/i.test(name)) {
          try { bitmap = await (await import('./pdf-preview')).pdfCover(bytes, thumbnail, signal); }
          catch { throw new Error('无法生成 PDF 首页预览，文件可能已加密或损坏。'); }
        } else throw new Error('此文件暂不支持在线预览。');
        signal.throwIfAborted();
        const image = URL.createObjectURL(bitmap);
        // A thumbnail can move from the composer to a new message while the old owner unmounts.
        let owners = 0;
        const retain = () => {
          owners++;
          return () => { if (--owners === 0) URL.revokeObjectURL(image); };
        };
        release = retain();
        const probe = new Image();
        probe.src = image;
        await probe.decode();
        if (!signal.aborted) setState({ key, file: local, content: { image, retain } });
      } catch (reason) {
        if (!signal.aborted) setState({ key, file: local, error: reason instanceof Error ? reason.message : '文件预览失败。' });
      }
    })();
    return () => { controller.abort(); release?.(); };
  }, [key, enabled, endpoint, name, local, thumbnail, url, request]);
  if (!enabled || state?.key !== key || state.file !== local) return { loading: enabled, content: undefined, error: '' };
  return { loading: false, content: state.content, error: state.error || '' };
}

export function PreviewBody({ entry, loading, content, error, mini = false }: {
  entry: PreviewEntry; loading: boolean; content?: PreviewPayload; error: string; mini?: boolean;
}) {
  if (error) return <p className="file-preview-status" role="status">{error}</p>;
  if (loading || !content) return <p className="file-preview-status" role="status">正在读取文件…</p>;
  if (content.image) return <img src={content.image} alt={entry.name} />;
  const selection = !mini && entry.path ? { ...quoteSource({ type: 'file', path: entry.path }), 'data-file-digest': fingerprint(content.text || '') } : {};
  if (/\.md$/i.test(entry.name)) {
    return <div {...selection} className="markdown-preview"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      img: ({ alt }) => <span>[图片：{alt || '未加载'}]</span>,
      a: ({ children }) => <span>{children}</span>,
      table: ({ children }) => mini ? <table>{children}</table> : <div className="markdown-table" role="region" tabIndex={0} aria-label="文件表格，可横向滚动"><table>{children}</table></div>,
    }}>{content.text}</Markdown></div>;
  }
  return <pre {...selection} tabIndex={mini ? undefined : 0}>{content.text}</pre>;
}
