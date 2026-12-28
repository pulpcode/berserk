import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

// A bounded, inert bitmap only. No viewer, scripts, forms, links or remote document URLs.
export async function pdfCover(bytes: Uint8Array, thumbnail: boolean, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const task = getDocument({
    data: bytes, stopAtErrors: true, enableXfa: false, disableFontFace: true,
    maxImageSize: 16_000_000, canvasMaxAreaInBytes: 64_000_000, useWorkerFetch: false,
    disableAutoFetch: true, disableStream: true, disableRange: true,
  });
  const canvas = document.createElement('canvas');
  const cancel = () => { void task.destroy().catch(() => {}); };
  const timer = window.setTimeout(cancel, 10_000);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const longest = Math.max(base.width, base.height);
    if (!Number.isFinite(longest) || longest <= 0) throw new Error('页面尺寸无效。');
    const viewport = page.getViewport({ scale: (thumbnail ? 420 : 1800) / longest });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    signal.throwIfAborted();
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    signal.throwIfAborted();
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('页面预览失败。'))));
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    canvas.width = canvas.height = 0;
    cancel();
  }
}
