import { createContext, useContext, type ReactNode, type RefObject, useRef, useState } from 'react';
import type { PageWorkPrepareInput, WorkAction, WorkPrepareInput, WorkReceipt, WorkState } from '../contracts/collaboration';
import { ApiFailure, useApi } from './api';
import { randomUUID } from './random-uuid';

export const workStateLabel: Record<WorkState, string> = { assigned: '待签收', working: '办理中', submitted: '待验收', returned: '已退回', completed: '已完成' };

export type AssignmentDraft = { title: string; goal: string; assigneeSeatId: string; paths: string[] };
export type PersistedHandoffDrafts = {
  assignments: Record<string, AssignmentDraft>;
  paths: Record<string, string[]>;
  reasons: Record<string, string>;
  pending?: { input: PageWorkPrepareInput; operationId?: string };
};

const emptyDraft = (): PersistedHandoffDrafts => ({ assignments: {}, paths: {}, reasons: {} });

function restoreHandoffDrafts(key: string): PersistedHandoffDrafts {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null') as PersistedHandoffDrafts | null;
    if (value && value.assignments && value.paths && value.reasons) return value;
  } catch { /* Use an in-memory draft when storage is unavailable. */ }
  return emptyDraft();
}

function useSharedDrafts() {
  const { storageKey } = useApi();
  const key = storageKey('axon.handoff-drafts');
  const [drafts, setDrafts] = useState(() => restoreHandoffDrafts(key));
  const draftsRef = useRef(drafts);
  const lock = useRef(false);
  const [busy, setBusyState] = useState(false);
  const isBusy = () => lock.current;
  function setBusy(value: boolean) {
    lock.current = value;
    setBusyState(value);
  }

  function updateDrafts(change: (current: PersistedHandoffDrafts) => PersistedHandoffDrafts) {
    const next = change(draftsRef.current);
    draftsRef.current = next;
    setDrafts(next);
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* Preserve drafts in memory. */ }
  }
  return { drafts, draftsRef, updateDrafts, isBusy, busy, setBusy };
}

const HandoffContext = createContext<ReturnType<typeof useSharedDrafts> | null>(null);

export function HandoffProvider({ children }: { children: ReactNode }) {
  const shared = useSharedDrafts();
  return <HandoffContext.Provider value={shared}>{children}</HandoffContext.Provider>;
}

function clearSubmittedDraft(current: PersistedHandoffDrafts, input: PageWorkPrepareInput) {
  if (input.kind !== 'assign') return current;
  const { workspaceId, title, goal, assigneeSeatId, inputPaths = [] } = input.payload;
  const draft = current.assignments[workspaceId];
  if (!draft || draft.title.trim() !== title || draft.goal.trim() !== goal || draft.assigneeSeatId !== assigneeSeatId ||
      draft.paths.length !== inputPaths.length || draft.paths.some((path, index) => path !== inputPaths[index])) return current;
  const assignments = { ...current.assignments };
  delete assignments[workspaceId];
  return { ...current, assignments };
}

const errorMessage = (reason: unknown) => reason instanceof Error ? reason.message : '操作未完成，请查询最新状态后重试。';

export function useHandoffActions({
  onReceipt, onConfirm, navigation, workspaceId,
}: {
  onReceipt: (receipt: WorkReceipt, capturedNavigation: number) => Promise<void>;
  onConfirm?: () => void;
  navigation?: RefObject<number>;
  workspaceId?: string;
}) {
  const { api } = useApi();
  const shared = useContext(HandoffContext);
  if (!shared) throw new Error('Missing HandoffProvider');
  const { drafts, draftsRef, updateDrafts, isBusy, setBusy } = shared;
  const input = drafts.pending?.input;
  const foreignPending = Boolean(workspaceId && input && (input.kind !== 'assign' || input.payload.workspaceId !== workspaceId));
  const [loadedAction, setAction] = useState<WorkAction>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [needsQuery, setNeedsQuery] = useState(Boolean(drafts.pending));
  const [missingId, setMissingId] = useState<string>();
  const queriedMissing = Boolean(missingId && missingId === input?.clientActionId && !drafts.pending?.operationId);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const action = !foreignPending && loadedAction?.operationId === drafts.pending?.operationId ? loadedAction : undefined;

  async function receive(receipt: WorkReceipt, capturedNavigation: number) {
    const pending = draftsRef.current.pending;
    if (pending?.input.kind === 'assign') updateDrafts(current => clearSubmittedDraft(current, pending.input));
    await onReceipt(receipt, capturedNavigation);
  }

  async function queryAction() {
    const pending = draftsRef.current.pending;
    if (!pending || foreignPending || isBusy()) return;
    setBusy(true); setError('');
    const capturedNavigation = navigation?.current ?? 0;
    try {
      const result = await api<WorkAction>(pending.operationId
        ? `/api/work-actions/${encodeURIComponent(pending.operationId)}`
        : `/api/work-actions?${new URLSearchParams({ clientActionId: pending.input.clientActionId })}`);
      if (result.kind !== pending.input.kind || (pending.input.kind === 'assign' && result.taskSpaceId !== pending.input.taskSpaceId)) {
        throw new Error('交接操作与原任务不匹配，请返回工作待办核对。');
      }
      setAction(result);
      updateDrafts(current => ({ ...current, pending: { ...pending, operationId: result.operationId } }));
      setNeedsQuery(false); setMissingId(undefined); setConfirmOpen(true); onConfirm?.();
      if (result.receipt) await receive(result.receipt, capturedNavigation);
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.status === 404 && !pending.operationId) {
        setMissingId(pending.input.clientActionId); setNeedsQuery(false);
        setNotice('未找到本次准备结果，可以用原内容重试准备。');
      } else {
        setNeedsQuery(true);
        setError(`查询未完成，原内容已保留。${errorMessage(reason)}`);
      }
    } finally { setBusy(false); }
  }

  async function prepare(input: WorkPrepareInput, retry?: PageWorkPrepareInput) {
    if (isBusy() || foreignPending || (retry && retry.clientActionId !== draftsRef.current.pending?.input.clientActionId)) return;
    if (draftsRef.current.pending && !retry) {
      setError('还有一项操作需要核对，请先继续确认或取消本次操作。');
      return;
    }
    const request: PageWorkPrepareInput = retry || { ...input, clientActionId: randomUUID() };
    updateDrafts(current => ({ ...current, pending: { input: request } }));
    setBusy(true); setError(''); setNotice(''); setAction(undefined);
    try {
      const result = await api<WorkAction>('/api/work-items/prepare', request);
      setAction(result);
      updateDrafts(current => ({ ...current, pending: { input: request, operationId: result.operationId } }));
      setConfirmOpen(true); onConfirm?.(); setNeedsQuery(false); setMissingId(undefined);
    } catch (reason) {
      setNeedsQuery(true);
      setError(`准备结果需要核对，表单已保留。${errorMessage(reason)}`);
    } finally { setBusy(false); }
  }

  async function finishAction(cancel = false) {
    if (!action || isBusy() || needsQuery || action.status !== 'prepared') return;
    setBusy(true); setError('');
    const capturedNavigation = navigation?.current ?? 0;
    try {
      if (cancel) {
        const result = await api<WorkAction>(`/api/work-actions/${encodeURIComponent(action.operationId)}/cancel`, {});
        setAction(result);
        if (result.receipt) await receive(result.receipt, capturedNavigation);
        else {
          updateDrafts(current => ({ ...current, pending: undefined }));
          setConfirmOpen(false); setAction(undefined);
          setNotice('本次操作已取消，表单内容保留。');
        }
      } else {
        const receipt = await api<WorkReceipt>(`/api/work-actions/${encodeURIComponent(action.operationId)}/commit`, { confirm: true });
        setAction({ ...action, status: 'committed', receipt });
        await receive(receipt, capturedNavigation);
      }
    } catch (reason) {
      setNeedsQuery(true);
      setError(`结果尚未确认，请先查询结果。${errorMessage(reason)}`);
    } finally { setBusy(false); }
  }

  function dismissCompleted() {
    if (foreignPending || (isBusy() && !action?.receipt) ||
        input?.clientActionId !== draftsRef.current.pending?.input.clientActionId) return;
    updateDrafts(current => ({ ...current, pending: undefined }));
    setAction(undefined); setConfirmOpen(false); setNeedsQuery(false); setMissingId(undefined); setError('');
  }

  return { ...shared, action, confirmOpen: confirmOpen && Boolean(action), setConfirmOpen, needsQuery, queriedMissing,
    error, setError, notice, setNotice, foreignPending, queryAction, prepare, finishAction, dismissCompleted };
}
