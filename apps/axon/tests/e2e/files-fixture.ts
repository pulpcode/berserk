import { expect, type Page, type Route } from '@playwright/test';
import type { SessionSnapshot, StreamEvent } from '../../src/contracts/index';
import type { ChatFileSelection, FileRef, FileOutput, Upload } from '../../src/contracts/files';

export async function filesApi(page: Page) {
  const sessions: SessionSnapshot[] = ['A', 'B', 'C'].map(id => ({ approvalMode: 'auto' as const, id, workspaceId: id === 'C' ? 'w2' : 'w1', title: `会话 ${id}`, updatedAt: '2026-09-18', messages: [], active: null, lastResult: null }));
  const workspaces = [{ id: 'w1', name: '默认工作区', createdAt: '2026-09-18' }, { id: 'w2', name: '另一工作区', createdAt: '2026-09-18' }];
  const uploads = new Map<string, Upload>(); const contents = new Map<string, string>();
  const sent: { id: string; text: string; attachments?: ChatFileSelection[] }[] = [];
  const drafts = new Map<string, Buffer>();
  const deletes: string[] = []; const transfers: string[] = []; const statusReads: string[] = [];
  const controls = { holdDelete: false, releaseDelete: undefined as (() => Promise<void>) | undefined, emptySecond: false, holdCreate: false, releaseCreate: undefined as (() => Promise<void>) | undefined, loseReply: false, hold: false, release: undefined as (() => Promise<void>) | undefined, fail: false, failSend: false, replyStatus: 'succeeded' as 'succeeded' | 'cancelled' | 'failed' };
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()); const path = url.pathname; const method = route.request().method();
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path === '/api/auth/session') return json({mode:'test'});
    if (path === '/api/models') return json({ defaultModelId: 'default', models: [{ id: 'default', provider: 'test', model: 'deepseek-flash', configured: true, contextReady: true, contextWindow: 1000000, maxOutputTokens: 393216 }] });
    if (path === '/api/info') return json({ model: 'deepseek-flash', configured: true, contextReady: true, files: { enabled: true, maxFileBytes: 104857600, maxAttachments: 20, executionAvailable: true }, limits: { agentRunTimeoutMs: null, httpIdleTimeoutMs: 300000, llmRequestTimeoutMs: null, maxOutputTokens: 393216 } });
    if (path === '/api/activity') return json({ defaultWorkspaceId: 'w1', workspaces, sessions: sessions.filter(session => !controls.emptySecond || session.id !== 'C').map(session => ({ ...session, statusUpdatedAt: session.updatedAt })) });
    if (path.includes('/resources')) return json({ workspaceId: path.split('/')[3], instructions: [], sources: [], skills: [] });
    if (path === '/api/sessions' && method === 'POST') {
      const session: SessionSnapshot = { approvalMode: 'auto', id: `new-${sessions.length}`, workspaceId: route.request().postDataJSON().workspaceId, title: '新对话', updatedAt: '2026-09-18', messages: [], active: null, lastResult: null };
      sessions.push(session); if (controls.holdCreate) { controls.holdCreate = false; controls.releaseCreate = () => json(session); return; } return json(session);
    }
    if (method === 'GET' && path.endsWith('/content') && (path.includes('/uploads/') || path.includes('/inputs/'))) {
      const id = path.split('/')[5]!;
      const name = uploads.get(id)?.name || '';
      const body = drafts.get(id);
      return body ? route.fulfill({ contentType: name.endsWith('.png') ? 'image/png' : name.endsWith('.pdf') ? 'application/octet-stream' : 'text/plain', body }) : json({}, 404);
    }
    if (path.endsWith('/save-to-project')) {
      const inputId = route.request().postDataJSON().inputId;
      const file = uploads.get(inputId)!;
      contents.set(file.workspaceId + '/' + file.name, drafts.get(inputId)!.toString());
      return json({ state: 'current', path: file.name, name: file.name, hash: file.hash, size: file.size });
    }
    if (path.includes('/uploads')) {
      const workspaceId = path.split('/')[3]!; const uploadId = path.split('/')[5];
      if (!uploadId) { const input = route.request().postDataJSON(); const upload: Upload = { uploadId: `u${uploads.size}`, workspaceId, originalName: input.name, size: input.size, purpose: input.purpose, status: 'pending' }; uploads.set(upload.uploadId, upload); return json(upload); }
      const upload = uploads.get(uploadId)!;
      if (method === 'DELETE') { deletes.push(uploadId); if (upload.status !== 'completed' || upload.purpose === 'chat') { upload.status = 'cancelled'; drafts.delete(uploadId); } if (controls.holdDelete) { controls.holdDelete = false; controls.releaseDelete = () => json(upload); return; } return json(upload); }
      if (method === 'GET') return json(upload);
      transfers.push(uploadId);
      const complete = async (request: Route) => {
        if (controls.fail) { controls.fail = false; upload.status = 'failed'; return request.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: '上传失败，请重试。' } }) }); }
        if (upload.status === 'cancelled') return request.abort();
        const name = upload.originalName;
        Object.assign(upload, { status: 'completed', name, hash: 'hash' });
        if (upload.purpose === 'chat') {
          upload.expiresAt = new Date(Date.now() + 86400000).toISOString();
          drafts.set(uploadId, request.request().postDataBuffer()!);
        } else {
          upload.path = name;
          contents.set(`${workspaceId}/${name}`, request.request().postDataBuffer()?.toString() || '');
        }
        if (controls.loseReply) { controls.loseReply = false; return request.abort(); }
        await request.fulfill({ contentType: 'application/json', body: JSON.stringify(upload) });
      };
      if (controls.hold) { controls.hold = false; controls.release = () => complete(route); return; }
      return complete(route);
    }
    if (path.endsWith('/files')) {
      const workspaceId = path.split('/')[3]!; const search = url.searchParams.get('search') || '';
      const entries = [...contents.keys()].filter(key => key.startsWith(`${workspaceId}/`)).map(key => ({ name: key.slice(workspaceId.length + 1), path: key.slice(workspaceId.length + 1), kind: 'file', size: contents.get(key)!.length })).filter(file => file.name.includes(search));
      return json({ path: '', entries, total: entries.length, offset: 0, limit: 50 });
    }
    if (path.endsWith('/files/status')) {
      const key = `${path.split('/')[3]}/${url.searchParams.get('path')}`; statusReads.push(key);
      if (!url.searchParams.has('hash') && contents.has(key)) return json({ state: 'current', file: { hash: 'hash', path: url.searchParams.get('path') } });
      return json({ state: !contents.has(key) ? 'missing' : contents.get(key) === '原文' ? 'current' : 'changed' });
    }
    if (path.endsWith('/files/content')) return route.fulfill({ contentType: 'text/plain', body: contents.get(`${path.split('/')[3]}/${url.searchParams.get('path')}`) || '' });
    if (path.includes('/downloads/')) return route.fulfill({ contentType: 'application/octet-stream', headers: { 'Content-Disposition': 'attachment; filename="result.txt"' }, body: '固定交付内容' });
    const id = path.split('/')[3]!; const session = sessions.find(item => item.id === id)!;
    if (method === 'GET') return json(session);
    if (path.endsWith('/messages')) {
      const input = route.request().postDataJSON(); sent.push({ id, ...input });
      if (controls.failSend) { controls.failSend = false; return json({ error: { code: 'INVALID_INPUT', message: '文件不可用，请重新选择。' } }, 400); }
      const requestId = `r${sent.length}`;
      const attachments = (input.attachments as ChatFileSelection[] | undefined)?.map((selection): FileRef => {
        if ('path' in selection) return { path: selection.path, source: 'project', hash: 'hash', size: 16, name: selection.path };
        const inputId = 'uploadId' in selection ? selection.uploadId : 'downloadId' in selection ? selection.downloadId : selection.inputId;
        const file = uploads.get(inputId)!;
        file.sessionId = id;
        return { inputId, path: inputId + '/' + file.name, source: 'input', name: file.name!, hash: 'hash', size: file.size };
      });
      session.messages.push({ id: `m${sent.length}`, role: 'user', attachments, text: input.text, requestId, selections: input.quotes ? { quotes: input.quotes, quoteAnchors: input.quoteAnchors } : undefined });
      const file: FileOutput = { path: 'result.txt', name: 'result.txt', size: 18, hash: 'hash', downloadId: `d${sent.length}`, workspaceId: session.workspaceId, sessionId: id, requestId, toolCallId: `tc${sent.length}`, createdAt: '2026-09-18' };
      session.messages.push({ id: file.toolCallId, toolCallId: file.toolCallId, requestId, role: 'tool', toolName: 'file_output', text: 'server-confirmed' });
      session.fileOutputs = [...(session.fileOutputs || []), file]; session.lastResult = { requestId, status: controls.replyStatus };
      const events: StreamEvent[] = [{ type: 'response.started', sessionId: id, requestId }, { type: 'files.output', sessionId: id, requestId, file }, { type: controls.replyStatus === 'succeeded' ? 'response.completed' : controls.replyStatus === 'cancelled' ? 'response.cancelled' : 'response.failed', sessionId: id, requestId, snapshot: session }];
      return route.fulfill({ contentType: 'text/event-stream', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') });
    }
    return json({});
  });
  await page.goto('/'); await expect(page.getByRole('textbox', { name: '发送消息', exact: true })).toBeVisible();
  return { drafts, sent, deletes, uploads, transfers, controls, contents, sessions, statusReads };
}
