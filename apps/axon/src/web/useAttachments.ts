import { randomUUID } from './random-uuid';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatFileSelection, FileRef, FileStatus, Upload } from '../contracts/files';
import { ApiFailure, useApi, checkResponse } from './api';

export interface DraftAttachment {
  id: string; workspaceId: string; name: string; originalName?: string; size: number; path?: string; uploadId?: string;
  source?: FileRef['source']; inputId?: string; hash?: string; local?: File; expiresAt?: string;
  purpose?: 'chat'; checking?: boolean; removeFailed?: boolean;
  retryDisabled?: boolean;
  status: 'removing' | 'uploading' | 'ready' | 'failed'; progress: number; error?: string;
}
export type ReferenceFile = Pick<FileRef, 'name' | 'path'> & Partial<FileRef>;
export function attachmentSelection(item: DraftAttachment): ChatFileSelection {
  if (item.purpose === 'chat') return { uploadId: item.uploadId! };
  if (item.source === 'input') return { inputId: item.inputId! };
  if (item.source === 'output') return { downloadId: item.inputId! };
  return { path: item.path!, hash: item.hash };
}
const expired = '附件已过期，请重新添加。';
type Transfer = { cancelled: boolean; xhr?: XMLHttpRequest; registration?: Promise<Upload> };
type AttachmentMap = Record<string, DraftAttachment[]>;
function restore(item: DraftAttachment): DraftAttachment {
  if (item.removeFailed || item.status === 'removing') return { ...item, status: 'failed', removeFailed: true, error: '移除未确认，请重新核对。' };
  if (item.inputId && item.path && item.status === 'ready') return item;
  if (item.path || item.purpose === 'chat' && item.uploadId) return { ...item, status: 'uploading', checking: true };
  return { ...item, status: 'failed', retryDisabled: true, error: '传输未完成，请重新选择文件。' };
}
function load(key: string): AttachmentMap {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || '{}') as AttachmentMap;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, items]) => Array.isArray(items)).map(([owner, items]) => [
      owner, items.filter(item => item && typeof item.id === 'string' && typeof item.workspaceId === 'string'
        && typeof item.name === 'string' && typeof item.size === 'number').map(restore),
    ]));
  } catch { return {}; }
}
function save(key: string, state: AttachmentMap) { try { sessionStorage.setItem(key, JSON.stringify(state, (key, value) => key === 'local' ? undefined : value)); } catch { /* In-memory drafts remain available. */ } }
const uploadEndpoint = (workspaceId: string, uploadId?: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/uploads${uploadId ? `/${encodeURIComponent(uploadId)}` : ''}`;
const message = (error: unknown) => error instanceof Error ? error.message : '上传失败，请重试或移除此引用。';

export function useAttachments() {
  const { api, url, storageKey, headers, request } = useApi();
  const KEY = storageKey('berserk.attachments');
  const SENT = storageKey('berserk.submitted-attachments');
  const endpoint = useCallback((workspaceId: string, uploadId?: string) => url(uploadEndpoint(workspaceId, uploadId)), [url]);
  const [all, setAll] = useState(() => load(KEY));
  const state = useRef(all);
  const [submitted, setSubmitted] = useState(() => load(SENT));
  const submittedRef = useRef(submitted);
  const remember = useCallback((owner: string, items: DraftAttachment[]) => {
    if (!items.length && !submittedRef.current[owner]?.length) return;
    submittedRef.current = { ...submittedRef.current, [owner]: items };
    setSubmitted(submittedRef.current);
    save(SENT, submittedRef.current);
  }, [SENT]);
  const transfers = useRef(new Map<string, Transfer>());
  useEffect(()=>{const active=transfers.current;return()=>{for(const transfer of active.values()){transfer.cancelled=true;transfer.xhr?.abort();}};},[]);
  const [notice, setNotice] = useState<Record<string, string>>({});
  const update = useCallback((change: (current: AttachmentMap) => AttachmentMap) => {
    state.current = Object.fromEntries(Object.entries(change(state.current)).map(([owner, items]) => {
      const paths = new Set<string>();
      return [owner, items.filter(item => {
        if (item.status !== 'ready' || !item.path) return true;
        const key = `${item.workspaceId}:${item.source}:${item.path}`;
        if (paths.has(key)) return false;
        paths.add(key); return true;
      })];
    }));
    setAll(state.current); save(KEY, state.current);
  }, [KEY, setAll]);
  // Locate by stable attachment ID: a first-session creation can move its owner while transfer is pending.
  const patch = useCallback((id: string, change: Partial<DraftAttachment>) => update(current => Object.fromEntries(Object.entries(current).map(([key, items]) => [key, items.map(item => item.id === id ? { ...item, ...change } : item)]))), [update]);
  const projectFile = useCallback(async (workspaceId: string, path: string) => {
    const result = await api<FileStatus>(`/api/workspaces/${encodeURIComponent(workspaceId)}/files/status?${new URLSearchParams({ path })}`);
    if (!result.file || result.state === 'missing') throw new Error('项目文件已移除，请重新选择。');
    return result.file;
  }, [api]);
  const transfer = useCallback(async (item: DraftAttachment) => {
    if (transfers.current.has(item.id)) return;
    const control: Transfer = { cancelled: false };
    transfers.current.set(item.id, control);
    let uploadId = item.uploadId;
    patch(item.id, { status: 'uploading', error: undefined, retryDisabled: false, progress: 0 });
    try {
      if (item.path) {
        const current = await projectFile(item.workspaceId, item.path);
        if (control.cancelled) return;
        if (item.hash && item.hash !== current.hash) {
          if (item.checking || !window.confirm(`${item.name} 已修改。要改用项目里的当前版本吗？`)) {
            patch(item.id, { status: 'failed', checking: false, retryDisabled: true, error: '项目文件已变化，请重新选择。' });
            return;
          }
        }
        patch(item.id, { hash: current.hash, size: current.size ?? item.size, checking: false, status: 'ready', progress: 100 });
        return;
      }
      let record: Upload | undefined;
      if (uploadId) record = await api<Upload>(endpoint(item.workspaceId, uploadId));
      if (record?.status === 'uploading') throw new Error('服务端仍在处理该上传，请稍后核对状态，不会重复传输。');
      if (record?.status !== 'completed') {
        const file = item.local;
        if (!file) throw new Error('传输未完成，请重新选择本地文件。');
        if (control.cancelled) return;
        if (!record || record.status === 'failed' || record.status === 'cancelled') {
          control.registration = api<Upload>(endpoint(item.workspaceId), { name: file.name, size: file.size, purpose: 'chat' });
          record = await control.registration;
          uploadId = record.uploadId; patch(item.id, { uploadId });
        }
        if (control.cancelled) return;
        record = await new Promise<Upload>((resolve, reject) => {
          const xhr = new XMLHttpRequest(); control.xhr = xhr;
          xhr.open('PUT', `${endpoint(item.workspaceId, uploadId)}/content`);
          xhr.setRequestHeader('Content-Type', 'application/octet-stream');
          for (const [name,value] of Object.entries(headers)) xhr.setRequestHeader(name,value);
          xhr.upload.onprogress = event => { if (event.lengthComputable) patch(item.id, { progress: Math.round(event.loaded / event.total * 100) }); };
          xhr.onload = () => {
            try {
              const body = JSON.parse(xhr.responseText);
              if (xhr.status >= 200 && xhr.status < 300) resolve(body as Upload);
              else reject(new Error(body?.error?.message || '上传未完成，请核对状态后重试。'));
            } catch { reject(new Error('上传结果不明确，请核对状态后重试。')); }
          };
          xhr.onerror = () => reject(new Error('上传连接中断，请核对状态后重试。'));
          xhr.onabort = () => reject(new Error('上传已停止。'));
          xhr.send(file);
        });
      }
      if (control.cancelled) return;
      if (record.sessionId) throw new Error('附件已发送，请从对话文件中重新引用。');
      if (record.status !== 'completed' || record.purpose !== 'chat') throw new Error('文件尚未保存完成，请核对上传状态。');
      patch(item.id, { status: 'ready', name: record.name || item.name, originalName: record.originalName, expiresAt: record.expiresAt, uploadId: record.uploadId, checking: false, progress: 100, error: undefined });
    } catch (error) {
      if (control.cancelled) return;
      const gone = item.purpose === 'chat' && error instanceof ApiFailure && [404, 410].includes(error.status);
      patch(item.id, { status: 'failed', checking: false, retryDisabled: gone, error: gone ? expired : message(error) });
    }
    finally { transfers.current.delete(item.id); }
  }, [api, endpoint, patch, headers, projectFile]);

  useEffect(() => {
    const ready = Object.values(all).flat();
    let delay = Infinity;
    const now = Date.now();
    for (const item of ready) {
      if (item.checking && item.status === 'uploading') void transfer(item);
      if (item.expiresAt && item.status === 'ready') delay = Math.min(delay, Date.parse(item.expiresAt) - now);
    }
    if (!Number.isFinite(delay)) return;
    const timer = window.setTimeout(() => {
      for (const item of Object.values(state.current).flat()) {
        if (item.expiresAt && item.status === 'ready' && Date.parse(item.expiresAt) <= Date.now()) patch(item.id, { status: 'failed', error: expired, retryDisabled: true });
      }
    }, Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [all, patch, transfer]);

  const add = useCallback((owner: string, workspaceId: string, files: File[], limits: { maxAttachments: number; maxFileBytes: number }) => {
    const count = state.current[owner]?.length || 0;
    if (count + files.length > limits.maxAttachments) { setNotice(previous => ({ ...previous, [owner]: `每条消息最多关联 ${limits.maxAttachments} 个文件。` })); return; }
    setNotice(previous => ({ ...previous, [owner]: '' }));
    const items: DraftAttachment[] = files.map(file => ({ id: randomUUID(), workspaceId, purpose: 'chat', local: file, name: file.name, size: file.size, status: file.size > limits.maxFileBytes ? 'failed' : 'uploading', progress: 0, ...(file.size > limits.maxFileBytes ? { retryDisabled: true, error: `文件超过 ${(limits.maxFileBytes / 1024 / 1024).toFixed(0)} MiB 上限，请移除此引用并选择较小文件。` } : {}) }));
    update(current => ({ ...current, [owner]: [...(current[owner] || []), ...items] }));
    for (const item of items) if (item.status !== 'failed') void transfer(item);
  }, [transfer, update]);
  const remove = useCallback(async (owner: string, item: DraftAttachment) => {
    const control = transfers.current.get(item.id); if (control) { control.cancelled = true; control.xhr?.abort(); }
    try {
      patch(item.id, { status: 'removing' });
      const uploadId = (await control?.registration)?.uploadId || item.uploadId;
      if (uploadId && item.purpose === 'chat') {
        const response = await request(endpoint(item.workspaceId, uploadId), { method: 'DELETE' });
        if (![404, 410].includes(response.status)) await checkResponse(response);
      }
      update(current => Object.fromEntries(Object.entries(current).map(([key, items]) => [key, items.filter(value => value.id !== item.id)])));
      setNotice(previous => ({ ...previous, [owner]: '' }));
    } catch (error) { patch(item.id, { status: 'failed', removeFailed: true, error: `移除未确认，重新核对。${message(error)}` }); }
  }, [endpoint, patch, update, request]);
  const move = useCallback((from: string, to: string) => update(current => ({ ...current, [to]: [...(current[to] || []), ...(current[from] || [])], [from]: [] })), [update]);
  const consume = useCallback((owner: string, items: DraftAttachment[]) => {
    remember(owner, items);
    setNotice(previous => ({ ...previous, [owner]: '' }));
    update(current => ({ ...current, [owner]: (current[owner] || []).filter(item => !items.some(sent => sent.id === item.id)) }));
  }, [remember, update]);
  const recover = useCallback((owner: string) => {
    update(current => ({ ...current, [owner]: [...(current[owner] || []), ...(submittedRef.current[owner] || []).filter(item => !(current[owner] || []).some(existing => existing.id === item.id)).map(restore)] }));
    remember(owner, []);
  }, [remember, update]);
  const clearSubmitted = useCallback((owner: string) => remember(owner, []), [remember]);
  const reference = useCallback((owner: string, workspaceId: string, file: ReferenceFile, maxAttachments: number, checked = false) => {
    const existing = state.current[owner]?.find(item => item.path === file.path && item.workspaceId === workspaceId && (item.source || 'project') === (file.source || 'project'));
    if (existing) {
      if (existing.status === 'failed' && !existing.inputId && !existing.removeFailed) {
        void transfer({ ...existing, hash: file.hash });
      } else {
        setNotice(previous => ({ ...previous, [owner]: '此文件已关联到当前消息。' }));
      }
      return true;
    }
    if ((state.current[owner]?.length || 0) >= maxAttachments) { setNotice(previous => ({ ...previous, [owner]: `每条消息最多关联 ${maxAttachments} 个文件。` })); return false; }
    const ready = file.source === 'input' || file.source === 'output' || checked && Boolean(file.hash);
    const item: DraftAttachment = { id: randomUUID(), workspaceId, source: file.source || 'project', hash: file.hash, inputId: file.inputId, name: file.name, path: file.path, size: file.size || 0, status: ready ? 'ready' : 'uploading', progress: 100 };
    setNotice(previous => ({ ...previous, [owner]: '' }));
    update(current => ({ ...current, [owner]: [...(current[owner] || []), item] }));
    if (!ready) void transfer(item);
    return true;
  }, [transfer, update]);
  return { all, submitted, notice, add, remove, retry: transfer, move, consume, recover, clearSubmitted, reference, projectFile, current: (owner: string) => state.current[owner] || [] };
}
