import { describe, expect, it } from 'vitest';
import { fetchExtensionPackage } from '../../src/web/BrowserInstall';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchExtensionPackage', () => {
  it('returns the package metadata for a valid version response', async () => {
    const request: typeof fetch = async () => jsonResponse({ version: '0.8.2', path: '/api/extensions/chrome/axon-0.8.2.zip' });
    await expect(fetchExtensionPackage(request, new AbortController().signal)).resolves.toEqual({
      pkg: { version: '0.8.2', path: '/api/extensions/chrome/axon-0.8.2.zip' },
    });
  });

  it('returns empty state on 404 so the UI keeps the workbench-origin guidance', async () => {
    const request: typeof fetch = async () => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404);
    await expect(fetchExtensionPackage(request, new AbortController().signal)).resolves.toEqual({});
  });

  it('surfaces server error messages instead of masking 403 as an origin issue', async () => {
    const request: typeof fetch = async () => jsonResponse({ error: { code: 'FORBIDDEN', message: '管理员账号不能访问业务工作台。' } }, 403);
    await expect(fetchExtensionPackage(request, new AbortController().signal)).resolves.toEqual({
      error: '管理员账号不能访问业务工作台。',
    });
  });

  it('falls back to status code when non-OK response has no JSON message', async () => {
    const request: typeof fetch = async () => new Response('Internal Server Error', { status: 500 });
    await expect(fetchExtensionPackage(request, new AbortController().signal)).resolves.toEqual({
      error: '暂时无法获取扩展安装包（500）。',
    });
  });

  it('reports malformed metadata when a 200 response does not match the archive pattern', async () => {
    const request: typeof fetch = async () => jsonResponse({ version: '0.8.2', path: '/unexpected.zip' });
    await expect(fetchExtensionPackage(request, new AbortController().signal)).resolves.toEqual({
      error: '扩展版本信息格式异常，请稍后重试。',
    });
  });

  it('returns empty state when aborted and error message on transport failure', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortedRequest: typeof fetch = async () => { throw new DOMException('Aborted', 'AbortError'); };
    await expect(fetchExtensionPackage(abortedRequest, controller.signal)).resolves.toEqual({});

    const failedRequest: typeof fetch = async () => { throw new Error('暂时无法连接服务，请稍后重试。'); };
    await expect(fetchExtensionPackage(failedRequest, new AbortController().signal)).resolves.toEqual({
      error: '暂时无法连接服务，请稍后重试。',
    });
  });
});
