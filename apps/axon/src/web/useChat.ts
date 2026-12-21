import { useWebQuote } from './WebSelection';
import { useBrowserReference } from './BrowserReference';
import type { ConnectorTrustNotice } from '../contracts/connectors';
import type { ConfirmRequest } from './annotations/ConfirmDialog';
import { preloadResultCharts } from './result-ui/chart-loaders';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InputQueueState, Interaction, InteractionResponse, AppInfo, ModelChoices, PublicMessage, RequestResult, RequestState, SessionApprovalMode, SessionSnapshot, SessionSummary, SessionActivity, ActivityOverview, StreamEvent, Workspace, InstructionUpdate } from '../contracts/index';
import { ApiFailure, isConnectionFailure, useApi } from './api';
import { clearInteractionDraft, type InteractionSubmission } from './InteractionCard';
import { observeTurn, needsLegacyTurnDetail } from './observe-turn';
import { mergeTurnCheckpoint, mergeInteraction } from './turn-checkpoint';
import { turnSubmissions } from './turn-submissions';
import { appendBlockText } from '../contracts/turn-messages';
import { randomUUID } from './random-uuid';
import { sessionAction } from './session-action';
import { useInputQueue } from './useInputQueue';
import { useAttachments } from './useAttachments';
import { isManagementSkill, useComposerSelections, selectionInput, hasSelections, hasIntent, quoteLimitError } from './useComposerSelections';
import { isUsableModel, resolveBaseDefaultModel, resolveNewSessionModel } from './model-default';
import { useModelPreference } from './useModelPreference';
import { updateToolMessages, withdrawUiPreviews } from './chat-tool-stream';
import { createTranscriptSources } from './chat-transcript';

function stored(key: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch { return {}; }
}
function persist(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* In-memory drafts remain usable when storage is unavailable. */ }
}
function initialWorkspace(key: string) {
  try { return sessionStorage.getItem(key) || ''; } catch { return ''; }
}
const reason = (error: unknown) => error instanceof Error ? error.message : '连接异常，请稍后查询会话状态。';
const replyConnectionNotice = '连接已断开，正在查询会话状态；消息不会重复发送。';
const detailPollInterval = 1800;
const streamSilenceLimit = 45_000;
const detailRetryNotice = '暂时无法确认本轮状态，正在重试。';

interface ReplyStream { versioned?: boolean; aligned?: boolean; requestId?: string; previousResultId: string; terminal: boolean; lastActivity: number; controller: AbortController }
interface DetailView {
  id: string;
  failures: number;
  showingRetryNotice?: boolean;
  retry: boolean;
  overview?: SessionActivity;
  read?: { manual: boolean; done: Promise<void> };
}

function healthy(stream?: ReplyStream) {
  return Boolean(stream?.requestId && !stream.terminal && (stream.versioned ? stream.aligned : Date.now() - stream.lastActivity < streamSilenceLimit));
}

function settled(snapshot: SessionSnapshot, requestId: string) {
  return snapshot.active?.requestId !== requestId
    && (snapshot.lastResult?.requestId === requestId || snapshot.turns?.some(turn => turn.requestId === requestId));
}

// Keep navigation order stable while status and streamed content change.
function mergeById<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  const updates = new Map(incoming.map(item => [item.id, item]));
  const known = new Set(previous.map(item => item.id));
  return [...incoming.filter(item => !known.has(item.id)), ...previous.map(item => updates.get(item.id) || item)];
}
function activityOf(snapshot: SessionSnapshot, previous?: SessionActivity): SessionActivity {
  const { id, workspaceId, workItemId, title, updatedAt, active, lastResult, recoveryWarning, backgroundJob } = snapshot;
  const sameState = JSON.stringify(active) === JSON.stringify(previous?.active)
    && backgroundJob?.id === previous?.backgroundJob?.id && backgroundJob?.revision === previous?.backgroundJob?.revision
    && lastResult?.requestId === previous?.lastResult?.requestId && lastResult?.status === previous?.lastResult?.status;
  return { id, workspaceId, workItemId, title, updatedAt, active, recoveryWarning, backgroundJob,
    lastResult: lastResult ? { requestId: lastResult.requestId, status: lastResult.status } : null,
    statusUpdatedAt: sameState && previous ? previous.statusUpdatedAt : active ? new Date().toISOString() : updatedAt };
}
function sameRequest(a?: RequestState | null, b?: RequestState | null) {
  return a?.requestId === b?.requestId && a?.status === b?.status && a?.phase === b?.phase && a?.toolName === b?.toolName;
}
function sameActivity(a: SessionActivity, b?: SessionActivity) {
  return b && a.id === b.id && a.workspaceId === b.workspaceId && a.workItemId === b.workItemId && a.title === b.title && a.updatedAt === b.updatedAt
    && a.backgroundJob?.id === b.backgroundJob?.id && a.backgroundJob?.revision === b.backgroundJob?.revision && a.backgroundJob?.status === b.backgroundJob?.status
    && a.statusUpdatedAt === b.statusUpdatedAt && a.recoveryWarning === b.recoveryWarning
    && sameRequest(a.active, b.active)
    && a.lastResult?.requestId === b.lastResult?.requestId && a.lastResult?.status === b.lastResult?.status;
}

function needsDetailForActivity(summary: SessionActivity, current: SessionSnapshot, hasStream: boolean) {
  if (hasStream) {
    const waiting = summary.active?.phase === 'waiting_answer' || summary.active?.phase === 'waiting_confirmation';
    return summary.active?.status === 'stopping' && current.active?.status !== 'stopping'
      || waiting && !current.interactions?.some(item => item.requestId === summary.active?.requestId && item.status === 'pending');
  }
  return !sameRequest(summary.active, current.active)
    || summary.lastResult?.requestId !== current.lastResult?.requestId || summary.lastResult?.status !== current.lastResult?.status
    || summary.backgroundJob?.id !== current.backgroundJob?.id || summary.backgroundJob?.revision !== current.backgroundJob?.revision
    || summary.backgroundJob?.status !== current.backgroundJob?.status || summary.recoveryWarning !== current.recoveryWarning
    || summary.updatedAt !== current.updatedAt;
}

/** Interaction outcomes only advance; delayed HTTP acknowledgements may omit execution evidence. */
export function useChat(enabled = true, authenticated = false, visible = true, companion = false) {
  const { api, sendMessage, storageKey, request, url } = useApi();
  const [, changedSubmission] = useState(0);
  const [submissions] = useState(() => turnSubmissions(storageKey('berserk.turn-submissions'), request, url, () => changedSubmission(value => value + 1)));
  const wakeLive = useRef<{ id: string; wake: () => void } | undefined>(undefined);
  const [liveNotice, setLiveNotice] = useState<{ id: string; message: string }>();
  const [retrySubscription, retryObservation] = useState(0);
  const deniedRequests = useRef(new Map<string, string>());
  const [priorOutcome, setPriorOutcome] = useState<{ id: string; message: string }>();
  const legacyRequests = useRef(new Map<string, string>());
  const modelPreference = useModelPreference(enabled, authenticated);
  const { preference, readLatest: readLatestModelPreference } = modelPreference;
  const DRAFT_KEY = storageKey('berserk.drafts');
  const DRAFT_VERSION_KEY = storageKey('berserk.draft-versions');
  const draftVersions = useRef(stored(DRAFT_VERSION_KEY));
  const SENT_KEY = storageKey('berserk.submitted');
  const CONNECTOR_SEND_KEY = storageKey('axon.connector-send-baselines');
  // Compare disconnected sends with the server's last result before sending, including after reload.
  const connectorSends = useRef(stored(CONNECTOR_SEND_KEY));
  const READ_KEY = storageKey('berserk.read-results');
  const CREATION_ACTION_KEY = storageKey('berserk.session-actions');
  const attachments = useAttachments();
  const composerSelections = useComposerSelections();
  const { move: moveSelections, consume: consumeSelections, recover: recoverSelections, clearSubmitted: clearSubmittedSelections } = composerSelections;
  const { recover: recoverAttachments, clearSubmitted: clearSubmittedAttachments, move: moveAttachments, consume: consumeAttachments } = attachments;
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [models, setModels] = useState<ModelChoices>();
  const modelsRef = useRef<ModelChoices>(undefined);
  const [modelsError, setModelsError] = useState('');
  const modelListRequest = useRef<Promise<ModelChoices> | null>(null);
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({});
  const [modelSaving, setModelSaving] = useState<Record<string, boolean>>({});
  const modelLocks = useRef(new Set<string>());
  const MODEL_DRAFT_KEY = storageKey('berserk.draft-models');
  const [draftModels, setDraftModels] = useState(() => stored(MODEL_DRAFT_KEY));
  const draftModelsRef = useRef(draftModels);
  const APPROVAL_MODE_DRAFT_KEY = storageKey('axon.draft-approval-modes');
  const [draftApprovalModes, setDraftApprovalModes] = useState(() => stored(APPROVAL_MODE_DRAFT_KEY));
  const draftApprovalModesRef = useRef(draftApprovalModes);
  const [approvalModeSaving, setApprovalModeSaving] = useState<Record<string, boolean>>({});
  const approvalModeLocks = useRef(new Set<string>());
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activities, setActivities] = useState<SessionActivity[]>([]);
  const activitiesRef = useRef(activities);
  const [activityError, setActivityError] = useState('');
  const [activityConnectionError, setActivityConnectionError] = useState(false);
  const activityRequest = useRef<Promise<void> | null>(null);
  const overviewLoaded = useRef(false);
  const [readResults, setReadResults] = useState(() => stored(READ_KEY));
  const markRead = useCallback((id: string, requestId: string) => {
    setReadResults(previous => {
      if (previous[id] === requestId) return previous;
      const next = { ...previous, [id]: requestId }; persist(READ_KEY, next); return next;
    });
  }, [READ_KEY]);
  const [snapshots, setSnapshots] = useState<Record<string, SessionSnapshot>>({});
  const snapshotsRef = useRef(snapshots);
  const [transcripts] = useState(createTranscriptSources);
  const revisions = useRef<Record<string, number>>({});
  const streams = useRef(new Map<string, ReplyStream>());
  const recoveryRequests = useRef(new Map<string, string>());
  const detailView = useRef<DetailView | undefined>(undefined);
  const interactionLocks = useRef(new Set<string>());
  const [interactionSubmissions, setInteractionSubmissions] = useState<Record<string, InteractionSubmission>>({});
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [completedForeground, setCompletedForeground] = useState<{ sessionId: string; requestId: string }>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [readErrors, setReadErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(enabled);
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef<string | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState(() => initialWorkspace(storageKey('berserk.workspace')));
  const workspaceRef = useRef(workspaceId);
  const navigationRevision = useRef(0);
  const noteNavigation = useCallback(() => { navigationRevision.current++; }, []);
  const [selections, setSelections] = useState(() => companion ? {} as Record<string,string> : stored(storageKey('berserk.selections')));
  const selectionsRef = useRef(selections);
  const selected = selections[workspaceId] || '';
  const draftKey = selected || `workspace:${workspaceId}`;
  const baseDefaultModel = resolveBaseDefaultModel(models, preference?.choice);
  const resolveDraftModel = (key: string) => resolveNewSessionModel(models, preference?.choice, draftModels[key]);
  const defaultModelResolution = selected ? undefined : resolveDraftModel(draftKey);
  const selectedModelId = defaultModelResolution?.modelId || snapshots[selected]?.modelId || 'default';
  const selectedModel = models?.models.find(model => model.id === selectedModelId);
  const rawDraftMode = draftApprovalModes[draftKey];
  const draftApprovalMode: SessionApprovalMode = rawDraftMode === 'plan' || rawDraftMode === 'manual' ? rawDraftMode : 'auto';
  const selectedApprovalMode: SessionApprovalMode = selected ? (snapshots[selected]?.approvalMode ?? 'auto') : draftApprovalMode;
  const [instructionChanges, setInstructionChanges] = useState<Record<string, InstructionUpdate[]>>({});
  const selectForWorkspace = useCallback((workspace: string, id: string) => {
    selectionsRef.current = { ...selectionsRef.current, [workspace]: id };
    setSelections(selectionsRef.current);
    persist(storageKey('berserk.selections'), selectionsRef.current);
  }, [storageKey]);
  const selectWorkspace = useCallback((id: string) => {
    noteNavigation();
    workspaceRef.current = id; setWorkspaceId(id);
    try { sessionStorage.setItem(storageKey('berserk.workspace'), id); } catch { /* Keep selection in memory. */ }
    return selectionsRef.current[id] || '';
  }, [noteNavigation, storageKey]);
  const beginNew = useCallback((id = workspaceRef.current) => { selectForWorkspace(id, ''); selectWorkspace(id); }, [selectForWorkspace, selectWorkspace]);
  const [drafts, setDrafts] = useState(() => stored(DRAFT_KEY));
  const draftsRef = useRef(drafts);
  const movedDrafts = useRef(new Map<string, string>());
  // New handlers now capture the new draft owner; only the intervening old render needed aliases.
  useEffect(() => { movedDrafts.current.clear(); }, [draftKey]);
  const [submitted, setSubmitted] = useState(() => stored(SENT_KEY));
  const submittedRef = useRef(submitted);

  const draft = useCallback((id: string, text: string) => {
    draftVersions.current[id] = randomUUID();
    persist(DRAFT_VERSION_KEY, draftVersions.current);
    draftsRef.current = { ...draftsRef.current, [id]: text };
    setDrafts(draftsRef.current);
    persist(DRAFT_KEY, draftsRef.current);
  }, [DRAFT_KEY, DRAFT_VERSION_KEY]);
  const rememberSubmitted = useCallback((id: string, text: string) => {
    submittedRef.current = { ...submittedRef.current, [id]: text };
    setSubmitted(submittedRef.current);
    persist(SENT_KEY, submittedRef.current);
  }, [SENT_KEY]);
  const markConnectorSend = useCallback((id: string, marker: string | undefined) => {
    if (marker === undefined) delete connectorSends.current[id];
    else connectorSends.current[id] = marker;
    persist(CONNECTOR_SEND_KEY, connectorSends.current);
  }, [CONNECTOR_SEND_KEY]);
  const recover = useCallback((id: string) => {
    recoverAttachments(id);
    const text = submittedRef.current[id];
    recoverSelections(id, !draftsRef.current[id] || draftsRef.current[id] === text);
    if (text && !draftsRef.current[id]) draft(id, text);
  }, [draft, recoverAttachments, recoverSelections]);
  const settleSubmitted = useCallback((id: string, result: Pick<RequestResult, 'requestId' | 'status'>, messages: PublicMessage[]) => {
    const marker = connectorSends.current[id];
    const saved = messages.some(message => message.role === 'user' && message.requestId === result.requestId);
    if (result.status === 'succeeded' || saved && (result.status === 'interrupted' || marker !== undefined)) {
      rememberSubmitted(id, '');
      clearSubmittedAttachments(id);
      clearSubmittedSelections(id);
    } else if (result.status === 'failed' || !saved && (result.status === 'cancelled' || result.status === 'interrupted')) {
      recover(id);
    }
    if (marker !== undefined) markConnectorSend(id, result.requestId);
  }, [rememberSubmitted, clearSubmittedAttachments, clearSubmittedSelections, recover, markConnectorSend]);
  const put = useCallback((snapshot: SessionSnapshot) => {
    const id = snapshot.id;
    const previousSnapshot = snapshotsRef.current[id];
    const old = previousSnapshot?.interactions || [];
    const interactions = (snapshot.interactions || []).filter(item => item.sessionId === id && item.workspaceId === snapshot.workspaceId).map(item => {
      const previous = old.find(entry => entry.interactionId === item.interactionId);
      // A late pending projection cannot reopen an already settled interaction.
      return mergeInteraction(previous, item);
    });
    for (const item of interactions) if (item.status !== 'pending') clearInteractionDraft(item);
    snapshot = { ...snapshot, interactions };
    if (snapshot.active && ['waiting_answer', 'waiting_confirmation'].includes(snapshot.active.phase || '') && !interactions.some(item => item.requestId === snapshot.active!.requestId && item.status === 'pending')) {
      snapshot = { ...snapshot, active: { ...snapshot.active, phase: 'preparing' } };
    }
    revisions.current[id] = (revisions.current[id] || 0) + 1;
    snapshotsRef.current = { ...snapshotsRef.current, [id]: snapshot };
    setSnapshots(snapshotsRef.current);
    const oldActivity = activitiesRef.current.find(item => item.id === id);
    const activity = activityOf(snapshot, oldActivity);
    if (!sameActivity(activity, oldActivity)) {
      setSessions(previous => mergeById(previous, [activity]));
      activitiesRef.current = mergeById(activitiesRef.current, [activity]);
      setActivities(activitiesRef.current);
    }
    const marker = connectorSends.current[id];
    const result = snapshot.lastResult;
    if (!submissions.get(id) && !snapshot.active && result && marker?.replace(/^pending:/, '') !== result.requestId && (marker === undefined || !snapshot.recoveryWarning))
      settleSubmitted(id, result, snapshot.messages);
  }, [settleSubmitted, submissions]);

  const applyInputQueue = useCallback((id: string, inputQueue: InputQueueState) => {
    const current = snapshotsRef.current[id];
    if (current && (!current.inputQueue || inputQueue.revision >= current.inputQueue.revision)) put({ ...current, inputQueue });
  }, [put]);
  const getDraft = useCallback((id: string) => draftsRef.current[id] || '', []);
  const getDraftVersion = useCallback((id: string) => draftVersions.current[id] || '', []);
  const inputQueue = useInputQueue({ snapshots, apply: applyInputQueue, getDraft, getDraftVersion, setDraft: draft });

  const refresh = useCallback((id: string, manual = true): Promise<void> => {
    const view = detailView.current;
    const marker = submissions.get(id);
    if (manual && wakeLive.current?.id === id) { wakeLive.current.wake(); return Promise.resolve(); }
    if (manual && marker && !marker.requestId) {
      marker.blocked = false;
      if (marker.rejected) delete marker.rejected;
      return submissions.resolve(id);
    }
    if (deniedRequests.current.has(id)) {
      if (manual) {
        deniedRequests.current.delete(id);
        retryObservation(value => value + 1);
      } else return Promise.resolve();
    }
    if (streams.current.get(id)?.versioned) return Promise.resolve();
    if (!view || view.id !== id || modelLocks.current.has(id)) return Promise.resolve();
    if (view.read) {
      if (manual) view.read.manual = true;
      return view.read.done;
    }

    const revision = revisions.current[id] || 0;
    const overviewAtStart = view.overview;
    const startStream = streams.current.get(id);
    const checkingSilentStream = startStream?.requestId && !healthy(startStream) ? startStream : undefined;
    const read = { manual, done: Promise.resolve() };
    view.read = read;
    read.done = (async () => {
      try {
        const result = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(id)}`);
        if (detailView.current !== view) return;
        const workspace = snapshotsRef.current[id]?.workspaceId ?? activitiesRef.current.find(item => item.id === id)?.workspaceId;
        if (result.id !== id || workspace && result.workspaceId !== workspace) throw new Error('会话详情归属不一致，请重新查询。');
        view.failures = 0;
        view.showingRetryNotice = false;
        setReadErrors(previous => previous[id] ? { ...previous, [id]: '' } : previous);

        // Reachability and content freshness are separate: a successful stale read clears
        // only its read notice. Later events or model changes retain their newer snapshot.
        if (modelLocks.current.has(id) || revision !== (revisions.current[id] || 0)) return;
        // A concurrent activity read may report the same change as this GET.
        // Accept matching details; retry only if newer metadata disagrees.
        const latest = view.overview;
        if (latest && latest !== overviewAtStart && (latest.title !== result.title || latest.workItemId !== result.workItemId
          || needsDetailForActivity(latest, result, false))) {
          view.retry = true;
          return;
        }
        view.retry = false;
        const stream = streams.current.get(id);
        const intent = submissions.get(id);
        const legacyId = legacyRequests.current.get(id);
        if (stream?.versioned || intent && snapshotsRef.current[id] && (!legacyId || legacyId !== intent.requestId)) return;
        if (stream && !stream.terminal) {
          if (result.active && result.active.requestId === stream.requestId) {
            const current = snapshotsRef.current[id];
            if (current) put({ ...current, title: result.title, expert: result.expert, interactions: result.interactions,
              active: result.active, inputQueue: result.inputQueue });
            return;
          }
          if (stream.requestId) {
            if ((checkingSilentStream !== stream && healthy(stream)) || !settled(result, stream.requestId)) return;
          } else {
            // No admission frame reached the browser. Switch to the server's
            // session view only after it has advanced beyond the pre-send state.
            if (Date.now() - stream.lastActivity < streamSilenceLimit) return;
            if (!result.active && (!result.lastResult || result.lastResult.requestId === stream.previousResultId)) return;
          }
          stream.terminal = true;
          streams.current.delete(id);
          stream.controller.abort();
          if (stream.requestId && result.lastResult?.requestId === stream.requestId && result.lastResult.status === 'succeeded') {
            setCompletedForeground({ sessionId: id, requestId: stream.requestId });
          }
        }
        const recoveryId = recoveryRequests.current.get(id);
        if (recoveryId) {
          if (settled(result, recoveryId)) {
            recoveryRequests.current.delete(id);
            if (intent?.requestId === recoveryId) {
              const evidence = result.lastResult?.requestId === recoveryId ? result.lastResult : result.turns?.find(turn => turn.requestId === recoveryId);
              if (evidence) settleSubmitted(id, evidence, result.messages);
            }
          }
          else if (result.active?.requestId !== recoveryId) return;
        }
        const baseline = result.lastResult?.requestId || '';
        const notAccepted = !result.active && !result.recoveryWarning && connectorSends.current[id] === `pending:${baseline}`;
        put(result);
        if (intent?.requestId && settled(result, intent.requestId)) submissions.finish(id, intent.submissionId);
        if (notAccepted && !intent) {
          recover(id);
          markConnectorSend(id, baseline);
        }
        setErrors(previous => {
          const error = previous[id];
          const clear = error === replyConnectionNotice && !result.active && (result.lastResult || notAccepted);
          return clear ? { ...previous, [id]: '' } : previous;
        });
        setPending(previous => previous[id] ? { ...previous, [id]: false } : previous);
        setModelErrors(previous => previous[id] ? { ...previous, [id]: '' } : previous);
      } catch (error) {
        if (detailView.current !== view || streams.current.get(id)?.versioned) return;
        const transient = isConnectionFailure(error) || (error instanceof ApiFailure && error.status === 500);
        view.retry = transient;
        view.failures = transient ? view.failures + 1 : 0;
        const immediate = read.manual || !snapshotsRef.current[id] || !transient;
        if (immediate || (view.failures >= 2 && !healthy(streams.current.get(id)))) {
          view.showingRetryNotice = !immediate;
          const message = immediate ? reason(error) : detailRetryNotice;
          setReadErrors(previous => previous[id] === message ? previous : { ...previous, [id]: message });
        }
      } finally {
        view.read = undefined;
      }
    })();
    return read.done;
  }, [api, put, recover, markConnectorSend, submissions, settleSubmitted]);

  const applyInteraction = useCallback((item: Interaction) => {
    const current = snapshotsRef.current[item.sessionId];
    if (!current || item.workspaceId !== current.workspaceId) return;
    const previous = current.interactions?.find(entry => entry.interactionId === item.interactionId);
    if (previous && (previous.requestId !== item.requestId || previous.toolCallId !== item.toolCallId || (previous.status !== 'pending' && previous.status !== item.status))) return;
    item = mergeInteraction(previous, item);
    const interactions = previous
      ? (current.interactions || []).map(entry => entry.interactionId === item.interactionId ? item : entry)
      : [...(current.interactions || []), item];
    const waiting = interactions.find(entry => entry.requestId === item.requestId && entry.status === 'pending');
    const isNetwork = item.kind === 'confirmation' && item.action.payload.type === 'network';
    const nextPhase = waiting ? (waiting.kind === 'question' ? 'waiting_answer' as const : 'waiting_confirmation' as const)
      : item.status === 'approved' || isNetwork ? 'tool' as const : 'preparing' as const;
    const nextToolName = waiting ? waiting.toolName : nextPhase === 'tool' ? item.toolName : undefined;
    const active = current.active?.requestId === item.requestId && current.active.status !== 'stopping' && (!previous || previous.status === 'pending')
      ? { requestId: current.active.requestId, status: current.active.status, phase: nextPhase, ...(nextToolName ? { toolName: nextToolName } : {}) }
      : current.active;
    put({ ...current, active, interactions });
  }, [put]);
  const queryInteraction = useCallback(async (item: Interaction) => {
    const key = item.interactionId;
    const view = detailView.current;
    if (interactionLocks.current.has(key)) return;
    interactionLocks.current.add(key);
    setInteractionSubmissions(previous => ({ ...previous, [key]: { ...previous[key], busy: true } }));
    try {
      const result = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(item.sessionId)}`);
      const latest = result.interactions?.find(entry => entry.interactionId === key && entry.requestId === item.requestId);
      if (!latest || result.id !== item.sessionId || result.workspaceId !== item.workspaceId) throw new Error('未查询到该交互，请刷新会话后核对。');
      applyInteraction(latest);
      if (view && detailView.current === view && view.id === item.sessionId && !view.read) {
        view.failures = 0;
        view.showingRetryNotice = false;
        setReadErrors(previous => previous[item.sessionId] ? { ...previous, [item.sessionId]: '' } : previous);
      }
      setInteractionSubmissions(previous => ({ ...previous, [key]: { error: latest.status === 'pending' ? '尚未收到提交，请核对后手动重试。' : '' } }));
    } catch (error) { setInteractionSubmissions(previous => ({ ...previous, [key]: { needsQuery: true, error: `查询未完成，草稿已保留。${reason(error)}` } })); }
    finally { interactionLocks.current.delete(key); }
  }, [api, applyInteraction]);
  const respondInteraction = useCallback(async (item: Interaction, response: InteractionResponse) => {
    const key = item.interactionId;
    const current = snapshotsRef.current[item.sessionId];
    if (interactionLocks.current.has(key) || interactionSubmissions[key]?.needsQuery || current?.active?.requestId !== item.requestId || current.active.status === 'stopping' || current.interactions?.find(entry => entry.interactionId === key)?.status !== 'pending') return;
    interactionLocks.current.add(key);
    setInteractionSubmissions(previous => ({ ...previous, [key]: { busy: true } }));
    try {
      const result = await api<Interaction>(`/api/sessions/${encodeURIComponent(item.sessionId)}/interactions/${encodeURIComponent(key)}/response`, response);
      if (result.interactionId !== key || result.sessionId !== item.sessionId || result.requestId !== item.requestId || result.kind !== item.kind) throw new Error('返回的交互归属不一致，请查询核对。');
      applyInteraction(result);
      setInteractionSubmissions(previous => ({ ...previous, [key]: {} }));
    } catch (error) {
      setInteractionSubmissions(previous => ({ ...previous, [key]: { needsQuery: true, error: `提交结果需核对，草稿已保留；请先查询最新状态。${reason(error)}` } }));
    } finally { interactionLocks.current.delete(key); }
  }, [api, applyInteraction, interactionSubmissions]);

  const refreshActivity = useCallback((): Promise<void> => {
    if (!enabled) return Promise.resolve();
    if (activityRequest.current) return activityRequest.current;
    const before = { ...revisions.current };
    const viewed = detailView.current;
    const selectedExpert = viewed && snapshotsRef.current[viewed.id]?.expert;
    const request = (async () => {
      try {
        const overview = await api<ActivityOverview>(viewed && selectedExpert
          ? `/api/activity?selectedSessionId=${encodeURIComponent(viewed.id)}` : '/api/activity');
        // Stopping is monotonic for this request, even when a newer text delta
        // makes the rest of this overview stale. Keep later deltas from undoing it.
        const selectedId = detailView.current?.id;
        const reported = overview.sessions.find(item => item.id === selectedId)?.active;
        const local = selectedId ? snapshotsRef.current[selectedId] : undefined;
        if (selectedId && reported?.status === 'stopping' && streams.current.get(selectedId)?.requestId === reported.requestId
          && local?.active?.requestId === reported.requestId && local.active.status !== 'stopping') {
          put({ ...local, active: { ...local.active, status: 'stopping' } });
        }
        // A slow overview must not roll back a stream or a newer selected-session GET.
        const incoming = overview.sessions.filter(item => {
          const stream = streams.current.get(item.id);
          return (before[item.id] || 0) === (revisions.current[item.id] || 0)
            && (!stream || stream.terminal || (item.active && item.active.requestId === stream.requestId));
        });
        let nextSnapshots = snapshotsRef.current;
        for (const item of incoming) {
          const snapshot = nextSnapshots[item.id];
          if (!snapshot) continue;
          let expert = snapshot.expert;
          const status = item.expertStatus;
          if (viewed === detailView.current && viewed?.id === item.id && status && expert
            && status.expertId === expert.expertId && status.revisionId === expert.revisionId
            && (status.currentRevisionId !== expert.currentRevisionId || status.availability.available !== expert.availability.available
              || status.availability.state !== expert.availability.state || status.availability.reason !== expert.availability.reason)) {
            expert = { ...expert, availability: status.availability, currentRevisionId: status.currentRevisionId, updateAvailable: status.currentRevisionId !== expert.revisionId };
            revisions.current[item.id] = (revisions.current[item.id] || 0) + 1;
          }
          // Apply only authoritative metadata, preserving the stream-owned transcript.
          if (snapshot.title !== item.title || snapshot.workItemId !== item.workItemId || expert !== snapshot.expert) {
            nextSnapshots = { ...nextSnapshots, [item.id]: { ...snapshot, title: item.title, workItemId: item.workItemId, expert } };
          }
        }
        const view = detailView.current;
        const summary = view && incoming.find(item => item.id === view.id);
        if (view && summary && !sameActivity(summary, view.overview)) {
          view.overview = summary;
          const current = snapshotsRef.current[view.id];
          const local = streams.current.get(view.id);
          // The local stream owns the transcript. A changed overview can still
          // reveal an external stop or a pending interaction not yet delivered.
          if (current && needsDetailForActivity(summary, current, healthy(local))) {
            view.retry = true;
            void refresh(view.id, false);
          }
        }
        if (nextSnapshots !== snapshotsRef.current) { snapshotsRef.current = nextSnapshots; setSnapshots(nextSnapshots); }
        const merged = mergeById(activitiesRef.current, incoming);
        // A restored selected-session GET may win the first overview race.
        // Seed its canonical order once, retaining newer DTOs and local creations.
        if (!overviewLoaded.current) {
          const order = new Set(overview.sessions.map(item => item.id));
          const latest = new Map(merged.map(item => [item.id, item]));
          activitiesRef.current = [...merged.filter(item => !order.has(item.id)), ...overview.sessions.flatMap(item => {
            const current = latest.get(item.id);
            return current ? [current] : [];
          })];
        } else activitiesRef.current = merged;
        setActivities(activitiesRef.current);
        setSessions(previous => mergeById(previous, incoming));
        // There is no deletion API. Preserve just-created workspaces/sessions if a GET predates their POST.
        setWorkspaces(previous => mergeById(previous, overview.workspaces));
        if (!overviewLoaded.current) {
          const workspace = overview.workspaces.some(item => item.id === workspaceRef.current) ? workspaceRef.current : overview.defaultWorkspaceId;
          selectWorkspace(workspace); overviewLoaded.current = true;
        }
        for (const owner of overview.workspaces) {
          const selectedId = selectionsRef.current[owner.id];
          // A creation may appear in polling before POST returns and transfers
          // its workspace draft. Keep that composer owner until create settles.
          if (!selectedId && (creatingRef.current === owner.id || Object.hasOwn(selectionsRef.current, owner.id))) continue;
          if (!activitiesRef.current.some(item => item.id === selectedId && item.workspaceId === owner.id)) {
            selectForWorkspace(owner.id, companion ? '' : activitiesRef.current.find(item => item.workspaceId === owner.id)?.id || '');
          }
        }
        setActivityError('');
        setActivityConnectionError(false);
      } catch (error) {
        setActivityError('动态更新失败，显示的是上次获取的状态。');
        setActivityConnectionError(isConnectionFailure(error));
        throw error;
      }
    })();
    activityRequest.current = request;
    void request.finally(() => { if (activityRequest.current === request) activityRequest.current = null; }).catch(() => {});
    return request;
  }, [api, enabled, put, refresh, selectForWorkspace, selectWorkspace, companion]);
  const refreshModels = useCallback(async () => {
    if (!enabled) return;
    if (modelListRequest.current) return modelListRequest.current;
    const request = api<ModelChoices>('/api/models').then(result => {
      modelsRef.current = result;
      setModels(result); setModelsError('');
      return result;
    })
      .catch((error: unknown) => { setModelsError(`可用模型读取失败。${reason(error)}`); throw error; });
    modelListRequest.current = request;
    void request.finally(() => { if (modelListRequest.current === request) modelListRequest.current = null; }).catch(() => {});
    return request;
  }, [api, enabled]);
  const chooseModel = useCallback(async (modelId: string, owner = draftKey) => {
    const target = movedDrafts.current.get(owner) || owner;
    const model = models?.models.find(item => item.id === modelId);
    if (!isUsableModel(model) || creatingRef.current || modelLocks.current.has(target)) return;
    if (target.startsWith('workspace:') || target.startsWith('task-home:')) {
      if (isUsableModel(baseDefaultModel.model) && modelId === baseDefaultModel.modelId && draftModelsRef.current[target]) {
        const next = { ...draftModelsRef.current };
        delete next[target];
        draftModelsRef.current = next;
        setDraftModels(next); persist(MODEL_DRAFT_KEY, next);
        return;
      }
      draftModelsRef.current = { ...draftModelsRef.current, [target]: modelId };
      setDraftModels(draftModelsRef.current); persist(MODEL_DRAFT_KEY, draftModelsRef.current);
      return;
    }
    const current = snapshotsRef.current[target];
    const activity = activitiesRef.current.find(item => item.id === target);
    if (!current || current.active || current.backgroundJob || activity?.active || activity?.backgroundJob || streams.current.has(target)) return;
    modelLocks.current.add(target);
    revisions.current[target] = (revisions.current[target] || 0) + 1;
    setModelSaving(previous => ({ ...previous, [target]: true }));
    setModelErrors(previous => ({ ...previous, [target]: '' }));
    try {
      const result = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(target)}/model`, { modelId }, 'PUT');
      if (result.id !== target) throw new Error('模型选择返回的会话不一致，请查询状态。');
      put(result);
    } catch (error) {
      setModelErrors(previous => ({ ...previous, [target]: `模型切换未完成，请查询当前选择。${reason(error)}` }));
      void refreshModels().catch(() => {});
    } finally {
      modelLocks.current.delete(target);
      setModelSaving(previous => ({ ...previous, [target]: false }));
    }
  }, [MODEL_DRAFT_KEY, api, baseDefaultModel.model, baseDefaultModel.modelId, draftKey, models, put, refreshModels]);

  const chooseApprovalMode = useCallback(async (mode: SessionApprovalMode, owner = draftKey) => {
    if (!['plan', 'auto', 'manual'].includes(mode)) return;
    const target = movedDrafts.current.get(owner) || owner;
    if (creatingRef.current || approvalModeLocks.current.has(target)) return;
    if (target.startsWith('workspace:') || target.startsWith('task-home:')) {
      const next = { ...draftApprovalModesRef.current };
      if (mode === 'auto') delete next[target];
      else next[target] = mode;
      draftApprovalModesRef.current = next;
      setDraftApprovalModes(next);
      persist(APPROVAL_MODE_DRAFT_KEY, next);
      return;
    }
    const current = snapshotsRef.current[target];
    const activity = activitiesRef.current.find(item => item.id === target);
    if (!current || current.active || current.backgroundJob || activity?.active || activity?.backgroundJob || streams.current.has(target)) return;
    approvalModeLocks.current.add(target);
    revisions.current[target] = (revisions.current[target] || 0) + 1;
    setApprovalModeSaving(previous => ({ ...previous, [target]: true }));
    setErrors(previous => (previous[target] ? { ...previous, [target]: '' } : previous));
    try {
      const result = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(target)}/approval-mode`, { mode });
      if (result.id !== target) throw new Error('审批模式切换返回的会话不一致，请查询状态。');
      put(result);
    } catch (error) {
      setErrors(previous => ({ ...previous, [target]: `审批模式切换未完成。${reason(error)}` }));
      void refresh(target, false);
    } finally {
      approvalModeLocks.current.delete(target);
      setApprovalModeSaving(previous => ({ ...previous, [target]: false }));
    }
  }, [APPROVAL_MODE_DRAFT_KEY, api, draftKey, put, refresh]);
  const bootstrap = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const [app] = await Promise.all([api<AppInfo>('/api/info'), refreshActivity()]);
      setInfo(app);
      setErrors(previous => ({ ...previous, '': '' }));
    } catch (error) { setErrors(previous => ({ ...previous, '': reason(error) })); }
    finally { setLoading(false); }
  }, [api, enabled, refreshActivity]);
  const refreshInfo = useCallback(async () => {
    await Promise.all([api<AppInfo>('/api/info').then(setInfo), refreshModels()]);
  }, [api, refreshModels]);
  useEffect(() => {
    if (!enabled) return;
    const update = () => { void refreshModels().catch(() => {}); };
    update(); window.addEventListener('focus', update);
    return () => window.removeEventListener('focus', update);
  }, [enabled, refreshModels]);
  useEffect(() => { void bootstrap(); }, [bootstrap]);
  useEffect(() => {
    if (!enabled) return;
    const update = () => { void refreshActivity().catch(() => {}); };
    const interval = window.setInterval(update, 1800);
    window.addEventListener('focus', update);
    return () => { window.clearInterval(interval); window.removeEventListener('focus', update); };
  }, [enabled, refreshActivity]);
  useEffect(() => {
    if (!enabled || !visible || !selected) return;
    const view: DetailView = { id: selected, failures: 0, retry: true };
    detailView.current = view;
    setReadErrors(previous => previous[selected] ? { ...previous, [selected]: '' } : previous);
    void refresh(selected, false);
    const check = () => {
      const stream = streams.current.get(selected);
      const snapshot = snapshotsRef.current[selected];
      const pendingIntent = submissions.get(selected);
      if (stream?.versioned || pendingIntent && (!pendingIntent.requestId || pendingIntent.requestId !== legacyRequests.current.get(selected)) || deniedRequests.current.has(selected)) return;
      if (healthy(stream)) {
        if (view.retry && view.overview && snapshot && needsDetailForActivity(view.overview, snapshot, true)) void refresh(selected, false);
        return;
      }
      if (view.retry || snapshot?.active || recoveryRequests.current.has(selected)
        || connectorSends.current[selected]?.startsWith('pending:')
        || (stream && !stream.terminal && Date.now() - stream.lastActivity >= streamSilenceLimit)) {
        void refresh(selected, false);
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    const interval = window.setInterval(check, detailPollInterval);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      detailView.current = undefined;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, visible, selected, refresh, submissions]);

  const createWorkspace = useCallback(async (name: string) => {
    const workspace = await api<Workspace>('/api/workspaces', { name });
    setWorkspaces(previous => previous.some(item => item.id === workspace.id) ? previous : [...previous, workspace]);
    selectWorkspace(workspace.id);
    return workspace;
  }, [api, selectWorkspace]);

  const resolveDefaultModelId = useCallback(async (draftModelId?: string) => {
    const [latestModels, latestPreference] = await Promise.all([
      refreshModels(), authenticated && !draftModelId ? readLatestModelPreference() : preference,
    ]);
    if (!latestModels) throw new Error('可用模型暂时无法读取，请稍后重试。');
    if (!latestPreference && !draftModelId) throw new Error('个人默认模型尚未读取，请稍后重试。');
    const resolved = resolveNewSessionModel(latestModels, latestPreference?.choice, draftModelId);
    if (!isUsableModel(resolved.model)) throw new Error(draftModelId ? '选中的模型暂不可用，请改选其他模型。草稿会保留。' : '当前没有可用模型，请完成模型配置或联系管理员席。');
    return resolved.modelId;
  }, [authenticated, preference, readLatestModelPreference, refreshModels]);

  const submitSession = useCallback(async (input: object, entry: string, draftModelId?: string) => {
    const action = sessionAction(CREATION_ACTION_KEY, { input, entry });
    try {
      const modelId = action.modelId ?? await resolveDefaultModelId(draftModelId);
      action.captureModelId(modelId);
      const snapshot = await api<SessionSnapshot>('/api/sessions', { ...input, modelId, clientActionId: action.id });
      action.complete();
      put(snapshot);
      return snapshot;
    } catch (error) {
      if (error instanceof ApiFailure && ['MODEL_NOT_FOUND', 'MODEL_UNAVAILABLE', 'MODEL_NOT_CONFIGURED', 'MODEL_CONTEXT_REQUIRED'].includes(error.code)) action.complete();
      throw error;
    }
  }, [CREATION_ACTION_KEY, resolveDefaultModelId, api, put]);

  const create = useCallback(async (targetWorkspaceId = workspaceId, workItemId?: string, options?: { draftKey?: string; navigate?: boolean; useDraft?: boolean; entry?: string; generalAssistant?: boolean }): Promise<string | null> => {
    if (creatingRef.current || !targetWorkspaceId) return null;
    const navigation = navigationRevision.current;
    const useDraft = options?.useDraft !== false;
    const navigate = options?.navigate !== false;
    const key = options?.draftKey ?? `workspace:${targetWorkspaceId}`;
    creatingRef.current = targetWorkspaceId; setCreating(true);
    try {
      const input = { workspaceId: targetWorkspaceId, ...(options?.generalAssistant ? { generalAssistant: true } : {}), ...(workItemId ? { workItemId } : {}) };
      const snapshot = await submitSession(input, useDraft ? key : options?.entry ?? 'direct', useDraft ? draftModelsRef.current[key] : undefined);
      const pendingMode = useDraft ? draftApprovalModesRef.current[key] : undefined;
      if (pendingMode === 'plan' || pendingMode === 'manual') {
        const applied = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(snapshot.id)}/approval-mode`, { mode: pendingMode });
        put(applied);
      }
      // A delayed creation may populate its project, but must not undo later navigation.
      if (navigate && navigationRevision.current === navigation) {
        selectForWorkspace(targetWorkspaceId, snapshot.id);
        selectWorkspace(targetWorkspaceId);
      } else if (navigate && !Object.hasOwn(selectionsRef.current, targetWorkspaceId)) selectForWorkspace(targetWorkspaceId, snapshot.id);
      if (useDraft) {
        if (navigate) movedDrafts.current.set(key, snapshot.id);
        if (draftModelsRef.current[key]) {
          const next = { ...draftModelsRef.current }; delete next[key];
          draftModelsRef.current = next; setDraftModels(next); persist(MODEL_DRAFT_KEY, next);
        }
        if (draftApprovalModesRef.current[key]) {
          const next = { ...draftApprovalModesRef.current }; delete next[key];
          draftApprovalModesRef.current = next; setDraftApprovalModes(next); persist(APPROVAL_MODE_DRAFT_KEY, next);
        }
        moveAttachments(key, snapshot.id); moveSelections(key, snapshot.id);
        if (draftsRef.current[key]) { draft(snapshot.id, draftsRef.current[key]); draft(key, ''); }
        setErrors(previous => ({ ...previous, [key]: '' }));
      }
      return snapshot.id;
    } catch (error) {
      if (!useDraft || !navigate) throw error;
      setErrors(previous => ({ ...previous, [key]: reason(error) }));
      return null;
    }
    finally { creatingRef.current = null; setCreating(false); }
  }, [APPROVAL_MODE_DRAFT_KEY, MODEL_DRAFT_KEY, api, put, workspaceId, submitSession, selectForWorkspace, moveAttachments, moveSelections, selectWorkspace, draft]);

  const makeReceiver = useCallback((id: string, stream: ReplyStream, pulse: () => void) => {
    let assistantNumber = 0;
    let structuredAssistant = false;
    return (event: StreamEvent) => {
      if (event.sessionId !== id || streams.current.get(id) !== stream || stream.terminal) return;
      if (stream.requestId && event.requestId !== stream.requestId) return;
      const current = snapshotsRef.current[id];
      if (!current) return;
      let messages = current.messages;
      if (event.type === 'response.started') { stream.requestId = event.requestId; messages = messages.map(message => message.id === 'sending-user' ? { ...message, requestId: event.requestId } : message); setInstructionChanges(previous => ({ ...previous, [id]: [] })); }
      if (event.requestId !== stream.requestId) return;
      pulse();
      if (event.type === 'request.updated') {
        if (event.active.requestId === event.requestId) {
          const active = current.active?.status === 'stopping' ? { ...event.active, status: 'stopping' as const } : event.active;
          if (!sameRequest(current.active, active)) put({ ...current, active });
        }
        return;
      }
      if (event.type === 'instructions.updated') setInstructionChanges(previous => ({ ...previous, [id]: [...(previous[id] || []), event.change] }));
      if ('snapshot' in event) {
        stream.terminal = true;
        put(event.snapshot);
        setPending(previous => ({ ...previous, [id]: false }));
        if (event.type === 'response.completed') setCompletedForeground({ sessionId: id, requestId: event.requestId });
        return;
      }
      if (event.type === 'tool.evidence') {
        const item = event.interaction;
        if (item?.requestId === event.requestId && item.sessionId === id && item.toolCallId === event.toolCallId)
          applyInteraction(item);
        const policy = event.commandPolicy;
        if (policy?.requestId === event.requestId && policy.toolCallId === event.toolCallId) {
          const latest = snapshotsRef.current[id];
          const previous = latest.commandPolicies ?? [];
          const matches = (row: typeof policy) => row.requestId === policy.requestId && row.toolCallId === policy.toolCallId;
          put({ ...latest, commandPolicies: previous.some(matches) ? previous.map(row => matches(row) ? policy : row) : [...previous, policy] });
        }
        return;
      }
      if (event.type === 'interaction.updated') {
        if (event.interaction.sessionId !== id || event.interaction.requestId !== event.requestId) return;
        applyInteraction(event.interaction); return;
      }
      if (event.type === 'input.queue') { applyInputQueue(id, event.queue); return; }
      if (event.type === 'resources.loaded' || event.type === 'input.connectors') {
        // Keep the original user's resolved inputs when later deltas arrive.
        const first = messages.find(message => message.role === 'user' && message.requestId === event.requestId);
        messages = messages.map(message => message === first
          ? event.type === 'input.connectors' ? { ...message, connectorRefs: event.connectorRefs } : { ...message, selections: event.selections, attachments: event.attachments }
          : message);
      }
      if (event.type === 'input.consumed') {
        messages = [...messages, { id: event.submissionId, role: 'user', requestId: event.requestId, text: event.text }];
      }
      if (event.type === 'assistant.updated') {
        structuredAssistant = true;
        const incoming = event.message;
        if (incoming.requestId !== event.requestId || incoming.role !== 'assistant') return;
        if (event.preparingResultUi) preloadResultCharts();
        messages = messages.filter(message => !message.id.startsWith('stream-assistant-'));
        const position = messages.findIndex(message => message.id === incoming.id || Boolean(incoming.presentationId && message.presentationId === incoming.presentationId));
        messages = position < 0 ? [...messages, incoming] : messages.map((message, index) => index === position ? incoming : message);
      }
      if (event.type === 'text.delta' && event.presentationId && event.blockId) {
        messages = appendBlockText(messages, event.requestId, event.presentationId, event.blockId, event.delta);
      } else if (event.type === 'text.delta' && !structuredAssistant) {
        const last = messages.at(-1);
        if (last?.role === 'assistant') messages = [...messages.slice(0, -1), { ...last, text: last.text + event.delta }];
        else messages = [...messages, { id: `stream-assistant-${assistantNumber++}`, role: 'assistant', requestId: event.requestId, text: event.delta }];
      }
      if (event.type === 'ui.preview' || event.type === 'tool.started' || event.type === 'tool.updated' || event.type === 'tool.completed') {
        messages = updateToolMessages(messages, event);
      }
      let fileOutputs = current.fileOutputs;
      if (event.type === 'files.output') {
        if (event.file.workspaceId !== current.workspaceId || event.file.sessionId !== id || event.file.requestId !== event.requestId) return;
        fileOutputs = [...(fileOutputs || []).filter(file => file.downloadId !== event.file.downloadId), event.file];
      }
      let subagents = current.subagents;
      if (event.type === 'subagent.updated') {
        const child = event.subagent;
        if (child.parentRequestId !== event.requestId) return;
        const previous = subagents?.find(item => item.subagentId === child.subagentId);
        if (previous && (previous.parentRequestId !== child.parentRequestId || previous.toolCallId !== child.toolCallId || !['running', 'stopping'].includes(previous.status))) return;
        subagents = previous ? subagents!.map(item => item.subagentId === child.subagentId ? child : item) : [...(subagents ?? []), child];
      }
      const waiting = (current.interactions || []).find(entry => entry.requestId === event.requestId && entry.status === 'pending');
      const hasActiveChild = subagents?.some(child => child.parentRequestId === event.requestId && (child.status === 'running' || child.status === 'stopping'));
      const phase = waiting ? (waiting.kind === 'question' ? 'waiting_answer' : 'waiting_confirmation') : hasActiveChild ? 'subagent' : event.type === 'subagent.updated' ? 'preparing' : event.type === 'context.compaction_started'  ? 'compacting' : event.type === 'context.compaction_completed' ? 'generating' : ['response.started', 'resources.loaded', 'tool.completed'].includes(event.type) ? 'preparing' : event.type === 'tool.started' ? 'tool'
        : event.type === 'text.delta' || event.type === 'assistant.updated' ? 'generating' : current.active?.phase;
      const active: RequestState = { requestId: event.requestId, status: current.active?.status === 'stopping' ? 'stopping' : 'responding', phase,
        ...(phase === 'tool' ? { toolName: event.type === 'tool.started' ? event.toolName : current.active?.toolName } : {}) };
      const contentUpdate = event.type === 'text.delta' || event.type === 'assistant.updated' || event.type === 'tool.updated' || event.type === 'ui.preview';
      if (contentUpdate && sameRequest(active, current.active) && sameRequest(active, activitiesRef.current.find(item => item.id === id)?.active)) {
        // Reject reads started before this event, even if a legacy delta has no new content.
        revisions.current[id] = (revisions.current[id] || 0) + 1;
        if (messages !== current.messages) {
          const next = { ...current, messages };
          snapshotsRef.current = { ...snapshotsRef.current, [id]: next };
          transcripts.publishContent(current, next);
        }
        return;
      }
      put({ ...current, messages, ...(fileOutputs ? { fileOutputs } : {}), ...(subagents ? { subagents } : {}), ...(event.type === 'context.compaction_completed' ? { latestCompaction: event.compaction } : {}), active });
    };
  }, [put, transcripts, applyInputQueue, applyInteraction]);

  // Preflight before consuming the draft, uploads or submission id. Never replay a failed POST.
  const [trustPrompt, setTrustPrompt] = useState<ConfirmRequest>();
  const trustResolver = useRef<((accepted:boolean)=>void) | null>(null);
  const checkingTrust = useRef(false);
  const closeTrust = useCallback((accepted: boolean) => {
    trustResolver.current?.(accepted);
    trustResolver.current = null;
  }, []);
  useEffect(() => () => { trustResolver.current?.(false); }, []);
  const checkTrust = useCallback(async (sessionId:string, workspaceId:string, connectorIds?:string[]) => {
    if (!authenticated) return true;
    if (checkingTrust.current) return false;
    checkingTrust.current = true;
    try {
      const notices = await api<ConnectorTrustNotice[]>(`/api/sessions/${encodeURIComponent(sessionId)}/mcp-trust`,{connectorIds});
      if (!notices.length) return true;
      const credentials = {organization:'组织凭证', personal:'你的个人凭证', none:'无需凭证'};
      const names = notices.map(item => `「${item.name}」以 HTTP 连接（${credentials[item.credentialSource]}）`).join('、');
      const accepted = await new Promise<boolean>(resolve => {
        trustResolver.current = resolve;
        setTrustPrompt({
          title:'HTTP 连接确认',
          message:`${names}。传输未加密，第三方可能读取或篡改凭证、请求及返回数据。信任后，此账号使用相同连接配置时不再提示。`,
          confirmLabel:'信任并继续', onConfirm:()=>closeTrust(true), onDismiss:()=>closeTrust(false),
        });
      });
      if (!accepted) return false;
      await api('/api/connectors/trust-http',{workspaceId, connections:notices.map(({connectorId,revisionId})=>({connectorId,revisionId}))});
      return true;
    } catch (error) {
      setErrors(previous=>({...previous,[sessionId]:reason(error)}));
      return false;
    } finally {
      checkingTrust.current = false;
    }
  },[api,authenticated,closeTrust]);

  const browser = useBrowserReference(enabled && authenticated && !snapshots[selected]?.browserReadDisabled ? selected : '', drafts[draftKey] || '');
  const webQuote = useWebQuote(drafts[draftKey] || '');
  const { begin: beginBrowserRead, stop: stopBrowserRead } = browser;
  const send = useCallback(async (targetSessionId?: string) => {
    // Continuation may send before navigation renders; every input belongs to its explicit target.
    const key = targetSessionId || draftKey;
    const modelId = targetSessionId ? snapshotsRef.current[targetSessionId]?.modelId : selectedModelId;
    const model = modelsRef.current?.models.find(item => item.id === modelId);
    const question = (draftsRef.current[key] || '').trim();
    const quote = !targetSessionId && companion ? webQuote.offer : undefined;
    if (quote && (webQuote.error || webQuote.prefix.length + question.length > 16000)) return;
    const text = quote ? webQuote.prefix + question : question;
    const files = attachments.current(key);
    const picks = composerSelections.current(key);
    if (!info || !hasIntent(question, picks) || files.some(file => file.status !== 'ready') || !isUsableModel(model) || modelsError || modelErrors[key] || modelLocks.current.has(key)) return;
    const selectionInputs = { ...selectionInput(picks), ...(files.length ? { uploadIds: files.filter(file => file.uploadId).map(file => file.uploadId!), fileRefs: files.filter(file => !file.uploadId).map(file => ({ path: file.path! })) } : {}) };
    const limitError = quoteLimitError(text, selectionInputs, Boolean(info.chatStreamReconnect));
    if (limitError) {
      setErrors(previous => ({ ...previous, [key]: limitError }));
      return;
    }
    const id = targetSessionId || selected || await create(undefined, undefined, { generalAssistant: isManagementSkill(picks.skill?.id) || Boolean(picks.authoring) });
    if (!id || submissions.get(id) || streams.current.has(id) || snapshotsRef.current[id]?.expert?.availability.available === false) return;
    const before = snapshotsRef.current[id];
    const activity = activitiesRef.current.find(item => item.id === id);
    if (!before || recoveryRequests.current.has(id) || before.active || before.backgroundJob || activity?.active || activity?.backgroundJob || connectorSends.current[id]?.startsWith('pending:')) return;
    // Creation moves the same immutable selections and file entries to the new owner.
    // Navigation can change the visible session without changing the captured owner.
    const unchanged = () => {
      const latest = composerSelections.current(id);
      const currentFiles = attachments.current(id);
      return (draftsRef.current[id] || '').trim() === question
        && latest.quotes === picks.quotes && latest.skill === picks.skill && latest.agents === picks.agents
        && latest.contextRefs === picks.contextRefs && latest.annotationRefs === picks.annotationRefs
        && latest.connectorRefs === picks.connectorRefs && latest.authoring === picks.authoring
        && currentFiles.length === files.length && currentFiles.every((file, index) => file === files[index]);
    };
    // Ordinary first sends already own their captured text. A later edit is the next draft.
    if (picks.quotes?.length && !unchanged()) return;
    if (authenticated && (picks.connectorRefs?.length || !isManagementSkill(picks.skill?.id))) {
      if (checkingTrust.current) return;
      setPending(previous=>({...previous,[id]:true}));
      const allowed = await checkTrust(id,before.workspaceId,selectionInput(picks).connectorIds);
      setPending(previous=>({...previous,[id]:false}));
      if (!allowed || streams.current.has(id) || submissions.get(id) || snapshotsRef.current[id]?.active || !unchanged()) return;
    }
    if (companion && !targetSessionId && webQuote.value() !== quote) return;
    setPriorOutcome(undefined);
    const baseline = before.lastResult?.requestId || '';
    const hasConnectorRefs = Boolean(picks.connectorRefs?.length);
    const trackAdmission = hasConnectorRefs || Boolean(picks.quotes?.length);
    markConnectorSend(id, trackAdmission ? `pending:${baseline}` : undefined);
    const stream: ReplyStream = { previousResultId: baseline, terminal: false, lastActivity: Date.now(), controller: new AbortController() };
    const pulse = () => {
      if (streams.current.get(id) !== stream || stream.terminal || !stream.requestId) return;
      stream.lastActivity = Date.now();
      const view = detailView.current;
      if (view?.id === id && view.showingRetryNotice) {
        view.showingRetryNotice = false;
        setReadErrors(previous => previous[id] === detailRetryNotice ? { ...previous, [id]: '' } : previous);
      }
    };
    streams.current.set(id, stream);
    setPending(previous => ({ ...previous, [id]: true }));
    setErrors(previous => ({ ...previous, [id]: '' }));
    if (quote) {
      webQuote.change();
      stopBrowserRead();
    }
    rememberSubmitted(id, text);
    consumeAttachments(id, files); consumeSelections(id, picks);
    if ((draftsRef.current[id] || '').trim() === question) draft(id, '');
    const messages: PublicMessage[] = [...before.messages, { id: 'sending-user', role: 'user', text, ...(picks.quotes?.length ? { selections: { quotes: picks.quotes, quoteAnchors: picks.quoteAnchors } } : {}), ...(hasConnectorRefs ? { connectorRefs: picks.connectorRefs } : {}) }];
    put({ ...before, messages, lastResult: null });
    const browserInput = targetSessionId || quote ? undefined : beginBrowserRead(() =>
      Boolean(streams.current.has(id) || submissions.get(id) || snapshotsRef.current[id]?.active));
    const inputs = { ...browserInput, ...selectionInputs };
    if (info?.chatStreamReconnect) {
      const marker = submissions.begin(id, { text, ...inputs });
      streams.current.delete(id);
      if (!marker) return;
      await submissions.resolve(id, true);
      return;
    }
    try {
      await sendMessage(id, text, makeReceiver(id, stream, pulse), inputs, { onKeepalive: pulse, signal: stream.controller.signal });
      if (!stream.terminal && !stream.requestId) setErrors(previous => ({ ...previous, [id]: replyConnectionNotice }));
    } catch (error) {
      // After admission, a reload/disconnection can interrupt the stream while the
      // server still owns this request. Only its terminal snapshot may restore it.
      const unknown = trackAdmission && (!(error instanceof ApiFailure) || isConnectionFailure(error));
      if (!stream.terminal && !stream.requestId) setErrors(previous => ({ ...previous, [id]: unknown ? replyConnectionNotice : reason(error) }));
      if (!stream.requestId && !unknown) {
        if (trackAdmission) markConnectorSend(id, baseline);
        recover(id);
      }
    }
    finally {
      if (streams.current.get(id) === stream) {
        streams.current.delete(id);
        if (!stream.terminal) {
          if (stream.requestId) recoveryRequests.current.set(id, stream.requestId);
          const current = snapshotsRef.current[id];
          if (current) {
            const recovered = withdrawUiPreviews(current.messages, stream.requestId);
            if (recovered !== current.messages) put({ ...current, messages: recovered });
          }
        }
        await refresh(id, false);
      }
    }
  }, [authenticated, checkTrust, draftKey, attachments, composerSelections, consumeSelections, selectedModelId, modelsError, modelErrors, selected, create, rememberSubmitted, consumeAttachments, draft, put, sendMessage, recover, refresh, markConnectorSend, info, submissions, makeReceiver, beginBrowserRead, companion, webQuote, stopBrowserRead]);

  const marker = submissions.get(selected);
  const submissionId = marker?.submissionId;
  const receiptRequestId = marker?.requestId;
  const discoveredId = activities.find(item => item.id === selected)?.active?.requestId || snapshots[selected]?.active?.requestId;
  // The receipt belongs to our explicit send. An unbound marker cannot be
  // claimed from an unrelated active turn discovered via the overview.
  const observedId = receiptRequestId || (!submissionId && info?.chatStreamReconnect ? discoveredId : undefined);

  const rejection = marker && !marker.blocked ? marker.rejected : undefined;
  const releaseSubmission = useCallback((id: string, key: string) => {
    if (submissions.get(id)?.submissionId !== key) return;
    submissions.finish(id, key);
    const connectorBaseline = connectorSends.current[id];
    if (connectorBaseline?.startsWith('pending:')) markConnectorSend(id, connectorBaseline.slice('pending:'.length));
    recover(id);
    setPending(previous => ({ ...previous, [id]: false }));
    void refresh(id, false);
  }, [markConnectorSend, recover, refresh, submissions]);
  useEffect(() => {
    if (!selected || !submissionId || !rejection) return;
    setErrors(previous => ({ ...previous, [selected]: rejection }));
    releaseSubmission(selected, submissionId);
  }, [selected, submissionId, rejection, releaseSubmission]);
  const canEndLookup = Boolean(marker?.unclear && marker.missing && !marker.busy && !marker.blocked && !marker.payload && !marker.requestId && !discoveredId);
  useEffect(() => {
    if (!enabled || !visible || !selected || !submissionId || receiptRequestId) return;
    const check = () => { void submissions.resolve(selected); };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    check();
    const timer = window.setInterval(check, 3000);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, visible, selected, submissionId, receiptRequestId, submissions]);

  useEffect(() => {
    if (!enabled || !visible || !selected || !observedId || streams.current.has(selected)
      || deniedRequests.current.get(selected) === observedId || legacyRequests.current.get(selected) === observedId
      || recoveryRequests.current.get(selected) === observedId) return;
    const id = selected, requestId = observedId;
    const stream: ReplyStream = { versioned: true, requestId, previousResultId: '', terminal: false, lastActivity: Date.now(), controller: new AbortController() };
    const sessionsWithStreams = streams.current;
    sessionsWithStreams.set(id, stream);
    const receive = makeReceiver(id, stream, () => { stream.lastActivity = Date.now(); });
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    const clearNotice = () => {
      clearTimeout(noticeTimer);
      noticeTimer = undefined;
      setLiveNotice(previous => previous?.id === id ? undefined : previous);
    };
    const delayedNotice = () => {
      if (!noticeTimer) noticeTimer = setTimeout(() => {
        if (sessionsWithStreams.get(id) === stream && !stream.aligned) setLiveNotice({ id, message: '正在恢复实时更新，已显示的回复会保留。' });
      }, 3500);
    };
    const observer = observeTurn({ sessionId: id, requestId, request, path: url('/api/sessions/' + encodeURIComponent(id) + '/requests/' + encodeURIComponent(requestId)),
      historyLeaf: () => {
        const local = snapshotsRef.current[id];
        return local?.active && local.active.requestId !== requestId ? undefined : local?.historyLeaf;
      },
      event: receive,
      checkpoint(state) {
        if (sessionsWithStreams.get(id) !== stream || stream.terminal) return;
        const current = snapshotsRef.current[id];
        const workspace = current?.workspaceId ?? activitiesRef.current.find(item => item.id === id)?.workspaceId;
        const view = state.scope === 'turn' ? state.turn : state.snapshot;
        if (workspace && view.workspaceId !== workspace) throw new Error('本轮状态归属不一致。');
        const snapshot = mergeTurnCheckpoint(current, state);
        put(snapshot);
        if (!snapshot.active || snapshot.active.requestId === requestId)
          setInstructionChanges(previous => ({ ...previous, [id]: state.instructionChanges || [] }));
        setReadErrors(previous => previous[id] ? { ...previous, [id]: '' } : previous);
        if (state.status !== 'active') {
          stream.terminal = true;
          clearNotice();
          if (submissionId && submissions.get(id)?.submissionId === submissionId) {
            if (snapshot.active || snapshot.lastResult && snapshot.lastResult.requestId !== requestId) {
              const labels = { succeeded: '已完成', failed: '执行失败', cancelled: '已停止', interrupted: '已中断，执行结果无法确认' };
              setPriorOutcome({ id, message: '较早发送的那一轮' + labels[state.status] + '。' });
            }
            settleSubmitted(id, { requestId, status: state.status }, view.messages);
            submissions.finish(id, submissionId);
          }
          setPending(previous => previous[id] ? { ...previous, [id]: false } : previous);
          if (state.status === 'succeeded' && snapshot.lastResult?.requestId === requestId && !snapshot.active)
            setCompletedForeground({ sessionId: id, requestId });
        }
      },
      aligned(value) {
        if (sessionsWithStreams.get(id) !== stream || stream.terminal) return;
        stream.aligned = value;
        if (value) {
          clearNotice();
          setErrors(previous => previous[id] ? { ...previous, [id]: '' } : previous);
        } else delayedNotice();
      },
      unavailable(error) {
        if (sessionsWithStreams.get(id) !== stream) return;
        sessionsWithStreams.delete(id);
        wakeLive.current = undefined;
        clearNotice();
        if (needsLegacyTurnDetail(error)) {
          // Old in-flight POST streams and rollback hosts have no versioned view.
          legacyRequests.current.set(id, requestId);
          recoveryRequests.current.set(id, requestId);
          void refresh(id, false);
        } else {
          deniedRequests.current.set(id, requestId);
          setErrors(previous => ({ ...previous, [id]: reason(error) }));
        }
      },
    });
    delayedNotice();
    wakeLive.current = { id, wake: observer.wake };
    const onVisible = () => { if (document.visibilityState === 'visible') observer.wake(); };
    window.addEventListener('online', observer.wake);
    window.addEventListener('focus', observer.checkOnFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      observer.stop();
      clearNotice();
      if (sessionsWithStreams.get(id) === stream) sessionsWithStreams.delete(id);
      wakeLive.current = undefined;
      window.removeEventListener('online', observer.wake);
      window.removeEventListener('focus', observer.checkOnFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, visible, selected, observedId, submissionId, makeReceiver, put, request, url, submissions, refresh, settleSubmitted, retrySubscription]);

  const cancel = useCallback(async () => {
    const current = snapshotsRef.current[selected];
    if (!current?.active || current.active.status === 'stopping') return;
    stopBrowserRead();
    const requestId = current.active.requestId;
    put({ ...current, active: { ...current.active, status: 'stopping' } });
    try {
      const result = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(selected)}/cancel`, { requestId });
      const latest = snapshotsRef.current[selected];
      if (latest?.active?.requestId === requestId) put({ ...result, messages: latest.messages });
    } catch (error) {
      setErrors(previous => ({ ...previous, [selected]: reason(error) }));
      const latest = snapshotsRef.current[selected];
      if (latest?.active?.requestId === requestId) put({ ...latest, active: { ...latest.active, status: 'responding' } });
    }
  }, [api, put, selected, stopBrowserRead]);

  function hasDraft(id: string) {
    const selection = composerSelections.current(id);
    return Object.hasOwn(draftsRef.current, id) || attachments.current(id).length > 0 || hasSelections(selection);
  }

  const sendError = errors[selected];
  const readError = detailView.current?.id === selected ? readErrors[selected] : undefined;
  // If admission is unknown, a manual lookup may return a more actionable error.
  const selectedError = sendError === replyConnectionNotice && readError && readError !== detailRetryNotice
    ? readError : sendError || readError;
  return { browser, webQuote, trustPrompt, clearTrustPrompt:()=>setTrustPrompt(undefined), info, refreshInfo, models, selectedModel, selectedModelId, chooseModel, selectedApprovalMode, chooseApprovalMode, approvalModeSaving: approvalModeSaving[draftKey] || false, refreshModels, modelsError, modelError: modelErrors[draftKey] || '', modelSaving: modelSaving[draftKey] || false, sessions: sessions.filter(item => item.workspaceId === workspaceId), snapshots, selected,
    activities, activityError, activityConnectionError, refreshActivity, markRead, noteNavigation, adopt: put, hasDraft, transcriptFor: transcripts.forSnapshot,
    drafts, resolveDraftModel, submitSession, defaultModelResolution, baseDefaultModel, modelPreference, setScopedDraft: draft,
    prepareDraft: (id: string, text: string) => { if (hasDraft(id)) return false; draft(id, text); return true; },
    unread: Object.fromEntries(activities.map(item => [item.id, Boolean(!item.active && !item.backgroundJob && item.lastResult?.status === 'succeeded' && readResults[item.id] !== item.lastResult.requestId)])),
    select: (id: string) => {
      const owner = activitiesRef.current.find(item => item.id === id)?.workspaceId;
      if (owner) { selectForWorkspace(owner, id); selectWorkspace(owner); }
    }, workspaces, workspaceId,
    workspace: workspaces.find(item => item.id === workspaceId), selectWorkspace,
    beginNew, selectedForWorkspace: (id: string) => selectionsRef.current[id] || '', createWorkspace,
    loading, creating, create, send, cancel, draftKey, attachments, composerSelections, inputQueue, completedForeground,
    resolveDraftOwner: () => movedDrafts.current.get(draftKey) || draftKey,
    interactionSubmissions, respondInteraction, queryInteraction,
    draft: drafts[draftKey] || '',
    // An input event from the previous render can arrive after first-session creation moved its draft.
    setDraft: (text: string) => draft(movedDrafts.current.get(draftKey) || draftKey, text),
    recoverableSelectionDiffers: JSON.stringify(selectionInput({ ...composerSelections.recovery[selected] })) !== JSON.stringify(selectionInput({ ...composerSelections.all[draftKey] })),
    hasSubmitted: !connectorSends.current[selected]?.startsWith('pending:') && hasIntent(submitted[selected] || '', composerSelections.recovery[selected]),
    submitted: connectorSends.current[selected]?.startsWith('pending:') ? '' : submitted[selected] || '', restoreSubmitted: () => { draft(draftKey, submittedRef.current[selected] || ''); composerSelections.restore(draftKey); },
    instructionChanges: snapshots[selected]?.lastResult?.instructionChanges || instructionChanges[selected] || [],
    priorOutcome: priorOutcome?.id === selected ? priorOutcome.message : '',
    endUncertainLookup: canEndLookup && marker ? () => releaseSubmission(selected, marker.submissionId) : undefined,
    connectionNotice: canEndLookup ? '尚未查到上次发送的回执。上次消息仍可能受理，重新发送会开启另一轮。' : !marker?.blocked && marker?.unclear && !marker.requestId ? '正在核对上次发送的回执，消息可能已受理。' : liveNotice?.id === selected ? liveNotice.message : '',
    pending: Boolean(marker) || pending[selected] || connectorSends.current[selected]?.startsWith('pending:') || false, error: marker?.rejected || selectedError
      || errors[`workspace:${workspaceId}`] || errors[''] || '', refresh, bootstrap };
}
