import { LoadingIndicator } from './LoadingIndicator';
import { randomUUID } from './random-uuid';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowLeft, ArrowRightLeft, Inbox, Plus, RefreshCw } from 'lucide-react';
import type { TaskSpace } from '../contracts/access';
import type { SessionActivity, SessionSnapshot, Workspace } from '../contracts/index';
import type { PageWorkPrepareInput, WorkAction, WorkDetail, WorkItem, WorkPrepareInput, WorkReceipt, WorkState } from '../contracts/collaboration';
import { workPerspective } from '../contracts/workbench';
import { ApiFailure, useApi } from './api';
import { Panel } from './Resources';
import { AssignmentAttachments, HandoffFiles, WorkFilePicker } from './HandoffFiles';
import { informationTime } from './information-ui';
import type { TestSeat } from './Seats';

export const workStateLabel: Record<WorkState, string> = { assigned: '待签收', working: '办理中', submitted: '待验收', returned: '已退回', completed: '已完成' };
export type WorkStateTone = 'action' | 'wait' | 'review' | 'danger' | 'done';
export function workStateTone(state: WorkState): WorkStateTone {
  switch (state) {
    case 'assigned': return 'action';
    case 'working': return 'wait';
    case 'submitted': return 'review';
    case 'returned': return 'danger';
    case 'completed': return 'done';
  }
}
export interface WorkInboxHandle { open: (id?: string, assignWorkspaceId?: string) => void; assign: (trigger: HTMLButtonElement) => void }
type AssignmentDraft = { title: string; goal: string; assigneeSeatId: string; paths: string[] };
type Persisted = { assignments: Record<string, AssignmentDraft>; paths: Record<string, string[]>; reasons: Record<string, string>; pending?: { input: PageWorkPrepareInput; operationId?: string } };
const emptyDraft = (): Persisted => ({ assignments: {}, paths: {}, reasons: {} });
function restore(key: string): Persisted {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null') as Persisted | null;
    if (value && value.assignments && value.paths && value.reasons) return value;
  } catch { /* Use an in-memory draft when storage is unavailable. */ }
  return emptyDraft();
}
const message = (reason: unknown) => reason instanceof Error ? reason.message : '操作未完成，请查询最新状态后重试。';

export function WorkInbox({ visible, control, seats, seatId, workspaces, tasks, activities, maxFiles, createSession, openSession, refreshActivity, adoptSession, embedded = false, selectedId, select, changed, refreshKey, placeholder }: {
  refreshKey?: string; embedded?: boolean; selectedId?: string; select?: (id: string) => void; changed?: () => void; placeholder?: ReactNode; tasks?: TaskSpace[];
  visible: boolean; control: Ref<WorkInboxHandle>; seats: TestSeat[]; seatId: string; workspaces: Workspace[]; activities: SessionActivity[]; maxFiles: number;
  createSession: (workspaceId: string, workItemId?: string) => Promise<string | null>;
  openSession: (id: string) => void; refreshActivity: () => Promise<void>; adoptSession: (snapshot: SessionSnapshot) => void;
}) {
  const { api, storageKey, domId } = useApi();
  const key = storageKey('axon.handoff-drafts');
  const [drafts, setDrafts] = useState(() => restore(key));
  const draftsRef = useRef(drafts);
  const updateDrafts = useCallback((change: (current: Persisted) => Persisted) => {
    const next = change(draftsRef.current); draftsRef.current = next; setDrafts(next);
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* Preserve drafts in memory. */ }
  }, [key]);
  const [items, setItems] = useState<WorkItem[]>([]);
  const [filter, setFilter] = useState<'mine' | 'review' | 'sent' | 'all'>('mine');
  const [localSelected, setSelected] = useState('');
  const selected = selectedId ?? localSelected;
  const [loadedDetail, setDetail] = useState<WorkDetail>();
  const detail = loadedDetail?.id === selected ? loadedDetail : undefined;
  const [assignWorkspaceId, setAssignWorkspaceId] = useState('');
  const [assignOpen, setAssignOpen] = useState(false);
  const assignTrigger = useRef<HTMLButtonElement>(null);
  const [action, setAction] = useState<WorkAction>();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [needsQuery, setNeedsQuery] = useState(Boolean(drafts.pending));
  const [queriedMissing, setQueriedMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sessionChoice, setSessionChoice] = useState('');
  const [returnOpen, setReturnOpen] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [previousSelected, setPreviousSelected] = useState(selected);
  if (previousSelected !== selected) { setPreviousSelected(selected); setSessionChoice(''); setReturnOpen(false); setSubmitOpen(false); setError(''); setNotice(''); }
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const loadedId = detail?.id;
  useEffect(() => { if (visible && loadedId) detailHeading.current?.focus(); }, [visible, loadedId]);
  const refreshToken = useRef(0);
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  const navigation = useRef(0);
  const seatName = (id: string) => seats.find(seat => seat.id === id)?.name || id;
  const refresh = useCallback(async () => {
    const token = ++refreshToken.current; setLoading(true);
    try {
      const result = await api<WorkItem[]>('/api/work-items');
      if (token === refreshToken.current) { setItems(result); setError(''); }
    } catch (reason) { if (token === refreshToken.current) setError(message(reason)); }
    finally { if (token === refreshToken.current) setLoading(false); }
  }, [api]);
  const readDetail = useCallback(async (id: string) => api<WorkDetail>(`/api/work-items/${encodeURIComponent(id)}`), [api]);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    api<WorkItem[]>('/api/work-items').then(result => { if (current) setItems(result); }).catch((reason: unknown) => { if (current) setError(message(reason)); });
    const focus = () => { void refresh(); };
    window.addEventListener('focus', focus);
    return () => { current = false; window.removeEventListener('focus', focus); };
  }, [visible, refresh, api]);
  useImperativeHandle(control, () => ({ open: (id, owner) => {
    navigation.current++;
    setSelected(id || ''); setDetail(undefined); setError(''); setNotice('');
    setReturnOpen(false); setSubmitOpen(false); setSessionChoice('');
    if (owner) { setAssignWorkspaceId(owner); setAssignOpen(true); }
  }, assign: trigger => {
    assignTrigger.current = trigger;
    setAssignOpen(true);
  } }), []);
  useEffect(() => { navigation.current++; }, [selectedId]);
  useEffect(() => {
    if (!selected || !visible) return;
    let current = true;
    readDetail(selected).then(value => { if (current) setDetail(value); }).catch((reason: unknown) => { if (current) { if (reason instanceof ApiFailure && [401, 403, 404].includes(reason.status)) setDetail(undefined); setError(message(reason)); } });
    return () => { current = false; };
  }, [selected, visible, items, readDetail, refreshKey]);
  async function showReceipt(receipt: WorkReceipt, capturedNavigation: number) {
    if (capturedNavigation !== navigation.current || !visibleRef.current) { await refresh(); return; }
    setSelected(receipt.workItemId); select?.(receipt.workItemId); changed?.(); setNotice(`操作已完成：${workStateLabel[receipt.state]}。`);
    setAssignOpen(false); setSubmitOpen(false); setReturnOpen(false);
    await refreshActivity().catch(() => {}); await refresh();
    const value = await readDetail(receipt.workItemId);
    if (capturedNavigation === navigation.current && visibleRef.current) setDetail(value);
  }
  async function queryAction() {
    const pending = draftsRef.current.pending;
    if (!pending || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    const capturedNavigation = navigation.current;
    try {
      const result = await api<WorkAction>(pending.operationId ? `/api/work-actions/${encodeURIComponent(pending.operationId)}` : `/api/work-actions?${new URLSearchParams({ clientActionId: pending.input.clientActionId })}`);
      setAction(result); updateDrafts(current => ({ ...current, pending: { ...pending, operationId: result.operationId } }));
      setNeedsQuery(false); setQueriedMissing(false); setAssignOpen(false); setConfirmOpen(true);
      if (result.receipt) await showReceipt(result.receipt, capturedNavigation);
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.status === 404 && !pending.operationId) { setQueriedMissing(true); setNeedsQuery(false); setNotice('未找到本次准备结果，可以用原内容重试准备。'); }
      else { setNeedsQuery(true); setError(`查询未完成，原内容已保留。${message(reason)}`); }
    } finally { lock.current = false; setBusy(false); }
  }
  async function prepare(input: WorkPrepareInput, retry?: PageWorkPrepareInput) {
    if (lock.current) return;
    if (draftsRef.current.pending && !retry) { setError('还有一项操作需要核对，请先继续确认或取消本次操作。'); return; }
    const request: PageWorkPrepareInput = retry || { ...input, clientActionId: randomUUID() };
    updateDrafts(current => ({ ...current, pending: { input: request } }));
    lock.current = true; setBusy(true); setError(''); setNotice(''); setAction(undefined);
    try {
      const result = await api<WorkAction>('/api/work-items/prepare', request);
      setAction(result); updateDrafts(current => ({ ...current, pending: { input: request, operationId: result.operationId } }));
      setConfirmOpen(true); setNeedsQuery(false); setQueriedMissing(false); setAssignOpen(false);
    } catch (reason) { setNeedsQuery(true); setError(`准备结果需要核对，表单已保留。${message(reason)}`); }
    finally { lock.current = false; setBusy(false); }
  }
  async function finishAction(cancel = false) {
    if (!action || lock.current || needsQuery || action.status !== 'prepared') return;
    lock.current = true; setBusy(true); setError('');
    const capturedNavigation = navigation.current;
    try {
      if (cancel) {
        const result = await api<WorkAction>(`/api/work-actions/${encodeURIComponent(action.operationId)}/cancel`, {});
        setAction(result);
        if (result.receipt) await showReceipt(result.receipt, capturedNavigation);
        else { updateDrafts(current => ({ ...current, pending: undefined })); setConfirmOpen(false); setAction(undefined); setNotice('本次操作已取消，表单内容保留。'); }
      } else {
        const receipt = await api<WorkReceipt>(`/api/work-actions/${encodeURIComponent(action.operationId)}/commit`, { confirm: true });
        setAction({ ...action, status: 'committed', receipt });
        await showReceipt(receipt, capturedNavigation);
      }
    } catch (reason) { setNeedsQuery(true); setError(`结果尚未确认，请先查询结果。${message(reason)}`); }
    finally { lock.current = false; setBusy(false); }
  }
  function dismissCompleted() { updateDrafts(current => ({ ...current, pending: undefined })); setAction(undefined); setConfirmOpen(false); setNeedsQuery(false); }
  const workspace = workspaces.find(item => item.taskSpaceId === detail?.taskSpaceId);
  const assignWorkspace = workspaces.find(item => item.id === assignWorkspaceId);
  const assignment = drafts.assignments[assignWorkspaceId] || { title: '', goal: '', assigneeSeatId: seats.find(seat => seat.id !== seatId)?.id || '', paths: [] };
  const changeAssignment = (value: Partial<AssignmentDraft>) => updateDrafts(current => ({ ...current, assignments: { ...current.assignments, [assignWorkspaceId]: { ...assignment, ...value } } }));
  const eligibleSessions = activities.filter(item => item.workspaceId === workspace?.id && (!item.workItemId || item.workItemId === detail?.id));
  async function beginConversation() {
    if (!detail || !workspace || lock.current) return;
    navigation.current++;
    lock.current = true; setBusy(true); setError('');
    const capturedNavigation = navigation.current;
    try {
      let id: string | null;
      if (sessionChoice) {
        const bound = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(sessionChoice)}/work-item`, { workItemId: detail.id });
        adoptSession(bound); id = bound.id;
      } else id = await createSession(workspace.id, detail.id);
      if (!id) throw new Error('会话创建未完成，请刷新会话列表后核对。');
      await refreshActivity();
      if (capturedNavigation === navigation.current && visibleRef.current) openSession(id);
    } catch (reason) { setError(message(reason)); }
    finally { lock.current = false; setBusy(false); }
  }
  function selectWork(id: string) { select?.(id); navigation.current++; setSelected(id); setDetail(undefined); setSessionChoice(''); setReturnOpen(false); setSubmitOpen(false); setError(''); setNotice(''); }
  const filtered = items.filter(item => filter === 'all' ? true : filter === 'sent' ? item.creatorSeatId === seatId : filter === 'review' ? item.creatorSeatId === seatId && item.state === 'submitted' : item.assigneeSeatId === seatId && ['assigned', 'working', 'returned'].includes(item.state));
  const currentSubmission = detail?.submissions.find(item => item.id === detail.latestSubmissionId);
  const canClaim = Boolean(detail && !detail.readOnly && detail.assigneeSeatId === seatId && detail.state === 'assigned');
  const canWork = !detail?.readOnly && detail?.assigneeSeatId === seatId && (detail.state === 'working' || detail.state === 'returned');
  const canReview = !detail?.readOnly && detail?.creatorSeatId === seatId && detail.state === 'submitted' && currentSubmission;
  const detailTaskTitle = detail ? (tasks?.find(item => item.id === detail.taskSpaceId)?.title || workspace?.name) : undefined;
  const detailStatus = detail ? (!detail.readOnly && (detail.creatorSeatId === seatId || detail.assigneeSeatId === seatId)
    ? (() => {
      const perspective = workPerspective(detail, seatId);
      const tone: WorkStateTone = perspective.bucket === 'actionable' ? 'action' : perspective.bucket === 'following' ? 'wait' : 'done';
      return { label: perspective.label, tone };
    })()
    : { label: `${workStateLabel[detail.state]}${detail.readOnly ? ' · 只读' : ''}`, tone: workStateTone(detail.state) })
    : undefined;
  const showColumns = !embedded || Boolean(selected) || placeholder !== null;
  return <section id={domId('work-inbox')} tabIndex={-1} className={`work-inbox${embedded ? ' work-embedded' : ''}`} hidden={!visible} aria-label="工作待办">
    {!embedded && <header className="work-inbox-header"><h1>工作待办</h1><div className="workbench-actions"><button className="icon-button" aria-label="刷新待办" title="刷新待办" disabled={loading} onClick={() => void refresh()}><RefreshCw size={16} aria-hidden="true" /></button><button ref={assignTrigger} className="primary-action" onClick={() => setAssignOpen(true)} aria-haspopup="dialog"><Plus size={16} aria-hidden="true" />分派工作</button></div></header>}
    {error && <p className="resource-error" role="alert">{error}</p>}{notice && <p className="resource-success" role="status">{notice}</p>}
    {drafts.pending && <div className="work-pending" role="status"><span>{needsQuery ? '有一项操作需要查询结果。' : '有一项操作尚待核对。'}</span><button disabled={busy} onClick={() => void queryAction()}>查询结果</button>{action && <button onClick={() => setConfirmOpen(true)}>继续确认</button>}{queriedMissing && <><button disabled={busy} onClick={() => void prepare(drafts.pending!.input, drafts.pending!.input)}>重试原准备请求</button><button disabled={busy} onClick={dismissCompleted}>放弃未成功的准备</button></>}</div>}
    {showColumns && <div className={`work-columns${selected ? ' has-selection' : ''}`}>
      {!embedded && <div className="work-list-pane"><div className="work-filters" aria-label="待办分类">{([['mine', '待我办理'], ['review', '待我验收'], ['sent', '我发起的'], ['all', '全部']] as const).map(([id, label]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<span>{items.filter(item => id === 'all' ? true : id === 'sent' ? item.creatorSeatId === seatId : id === 'review' ? item.creatorSeatId === seatId && item.state === 'submitted' : item.assigneeSeatId === seatId && ['assigned', 'working', 'returned'].includes(item.state)).length}</span></button>)}</div><ul className="work-list">{filtered.map(item => <li key={item.id}><button aria-current={selected === item.id ? 'true' : undefined} onClick={() => selectWork(item.id)}><strong>{item.title}</strong><span>{workStateLabel[item.state]}</span><small>{workspaces.find(workspace => workspace.taskSpaceId === item.taskSpaceId)?.name || '项目'} · {seatName(item.creatorSeatId)} → {seatName(item.assigneeSeatId)}</small></button></li>)}</ul>{!loading && !filtered.length && <p className="work-empty"><Inbox size={24} aria-hidden="true" />暂时没有这类工作。</p>}</div>}
      <div className="work-detail-pane">{!selected ? (placeholder ?? <div className="work-empty work-detail-placeholder"><Inbox size={28} aria-hidden="true" /><p>选择事项查看详情</p></div>) : !detail ? !error && <LoadingIndicator label="正在读取工作详情…" /> : <div className="detail-shell">
        <header className="detail-header">
          <div className="detail-header-bar">
            <button className="work-back text-action" onClick={() => selectWork('')}><ArrowLeft size={15} aria-hidden="true" />返回列表</button>
            <span className="detail-kind-badge"><ArrowRightLeft size={13} aria-hidden="true" />工作交接</span>
            {detailStatus && <span className={`work-state tone-${detailStatus.tone}`}>{detailStatus.label}</span>}
          </div>
          <div className="detail-header-main">
            <h2 ref={detailHeading} tabIndex={-1}>{detail.title}</h2>
            {(canClaim || (canWork && workspace) || canReview) && <div className={`detail-actions${canReview ? ' work-review-actions' : ''}`}>
              {canClaim && <button className="primary-action" disabled={busy} onClick={() => void prepare({ kind: 'claim', workItemId: detail.id, expectedRevision: detail.revision, payload: {} })}>开始办理</button>}
              {canWork && workspace && <button className="primary-action" disabled={busy} onClick={() => setSubmitOpen(value => !value)} aria-expanded={submitOpen}>提交文件</button>}
              {canReview && <>
                <button className="primary-action" disabled={busy} onClick={() => void prepare({ kind: 'review', workItemId: detail.id, expectedRevision: detail.revision, payload: { submissionId: currentSubmission.id, decision: 'accept' } })}>验收通过</button>
                <button disabled={busy} onClick={() => setReturnOpen(value => !value)} aria-expanded={returnOpen}>退回修改</button>
              </>}
            </div>}
          </div>
        </header>
        <div className="detail-body">
          {canWork && workspace && submitOpen && <section className="detail-section detail-action-panel"><h3>选择提交文件</h3><form className="work-form" onSubmit={event => { event.preventDefault(); const path = drafts.paths[detail.id]?.[0]; if (path) void prepare({ kind: 'submit', workItemId: detail.id, expectedRevision: detail.revision, payload: { workspaceId: workspace.id, path } }); }}><WorkFilePicker key={detail.id} workspaceId={workspace.id} selected={drafts.paths[detail.id] || []} onChange={paths => updateDrafts(current => ({ ...current, paths: { ...current.paths, [detail.id]: paths } }))} /><div className="detail-inline-actions"><button className="primary-action" type="submit" disabled={busy || !drafts.paths[detail.id]?.length}>预览提交内容</button><button type="button" onClick={() => setSubmitOpen(false)}>收起</button></div></form></section>}
          {canReview && returnOpen && <section className="detail-section detail-action-panel"><h3>退回修改意见</h3><form className="work-form" onSubmit={event => { event.preventDefault(); const reason = drafts.reasons[detail.id]?.trim(); if (reason) void prepare({ kind: 'review', workItemId: detail.id, expectedRevision: detail.revision, payload: { submissionId: currentSubmission.id, decision: 'return', reason } }); }}><label>退回意见<textarea required maxLength={4000} value={drafts.reasons[detail.id] || ''} onChange={event => updateDrafts(current => ({ ...current, reasons: { ...current.reasons, [detail.id]: event.target.value } }))} /></label><div className="detail-inline-actions"><button className="primary-action" type="submit" disabled={busy || !drafts.reasons[detail.id]?.trim()}>核对退回意见</button><button type="button" onClick={() => setReturnOpen(false)}>取消</button></div></form></section>}
          <dl className="detail-meta">
            <div className="detail-meta-item"><dt>交接流向</dt><dd>{seatName(detail.creatorSeatId)} → {seatName(detail.assigneeSeatId)}</dd></div>
            {detailTaskTitle && <div className="detail-meta-item"><dt>关联任务</dt><dd>{detailTaskTitle}</dd></div>}
            <div className="detail-meta-item"><dt>更新时间</dt><dd>{informationTime(detail.updatedAt)}</dd></div>
            {detail.submissions.length > 0 && <div className="detail-meta-item"><dt>提交记录</dt><dd>共 {detail.submissions.length} 次</dd></div>}
          </dl>
          <section className="detail-section"><h3>工作目标</h3><p className="work-goal">{detail.goal}</p></section>
          <section className="detail-section"><h3>输入资料（{detail.inputFiles.length} 个）</h3>{detail.inputFiles.length > 0 ? <HandoffFiles files={detail.inputFiles} workspaceId={detail.readOnly ? undefined : workspace?.id} /> : <p className="resource-help">本次分派未附文件</p>}</section>
          {!detail.readOnly && detail.state !== 'assigned' && workspace && <section className="detail-section work-conversation"><h3>办理对话</h3><label>选择对话<select value={sessionChoice} onChange={event => setSessionChoice(event.target.value)}><option value="">新建关联对话</option>{eligibleSessions.map(item => <option key={item.id} value={item.id} disabled={Boolean(item.active)}>{item.title}{item.active ? '（正在处理）' : detail.sessionIds.includes(item.id) ? '（已关联）' : '（关联此对话）'}</option>)}</select></label><button disabled={busy} onClick={() => void beginConversation()}>{sessionChoice ? '进入对话' : '新建对话办理'}</button></section>}
          {detail.submissions.length > 0 && <section className="detail-section"><h3>提交记录</h3>{detail.submissions.map(submission => <article className="work-submission" key={submission.id}><div className="work-submission-head"><h4>第 {submission.attempt} 次提交{submission.id === detail.latestSubmissionId ? ' · 当前版本' : ''}</h4><time dateTime={submission.createdAt}>{informationTime(submission.createdAt)}</time></div><HandoffFiles files={[submission.file]} workspaceId={detail.readOnly ? undefined : workspace?.id} />{submission.review && <div className={`work-review ${submission.review.decision === 'accept' ? 'is-accepted' : 'is-returned'}`}><strong>{submission.review.decision === 'accept' ? '验收通过' : '已退回'}</strong>{submission.review.reason && <p>{submission.review.reason}</p>}</div>}</article>)}</section>}
        </div>
      </div>}</div>
    </div>}
    {visible && assignOpen && <Panel title="分派工作" className="work-assignment-panel" close={() => { setAssignOpen(false); requestAnimationFrame(() => assignTrigger.current?.focus()); }}><div className="work-form"><label>选择项目<select value={assignWorkspace?.id || ''} disabled={busy || !workspaces.length} onChange={event => setAssignWorkspaceId(event.target.value)}><option value="">请选择项目</option>{workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{!workspaces.length && <p className="resource-help" role="status">暂无可分派的项目，请先进入一个进行中的任务空间。</p>}{assignWorkspace && <form key={assignWorkspace.id} className="work-form" onSubmit={event => { event.preventDefault(); if (assignWorkspace.taskSpaceId) void prepare({ kind: 'assign', taskSpaceId: assignWorkspace.taskSpaceId, payload: { workspaceId: assignWorkspace.id, title: assignment.title.trim(), goal: assignment.goal.trim(), assigneeSeatId: assignment.assigneeSeatId, inputPaths: assignment.paths } }); }}><label>工作标题<input required maxLength={120} value={assignment.title} onChange={event => changeAssignment({ title: event.target.value })} /></label><label>工作目标<textarea required maxLength={12000} rows={5} value={assignment.goal} onChange={event => changeAssignment({ goal: event.target.value })} /></label><label>接收席位<select value={assignment.assigneeSeatId} onChange={event => changeAssignment({ assigneeSeatId: event.target.value })}>{seats.filter(seat => seat.id !== seatId).map(seat => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label><WorkFilePicker key={assignWorkspace.id} workspaceId={assignWorkspace.id} selected={assignment.paths} onChange={paths => changeAssignment({ paths })} multiple maxFiles={maxFiles} />{error && <p className="resource-error" role="alert">{error}</p>}{drafts.pending && <button type="button" disabled={busy} onClick={() => void queryAction()}>查询结果</button>}<button type="submit" className="primary-action" disabled={busy || !assignment.title.trim() || !assignment.goal.trim() || !assignWorkspace.taskSpaceId || Boolean(drafts.pending)}>核对分派内容</button></form>}</div></Panel>}
    {visible && confirmOpen && action && <Panel title={action.status === 'committed' ? '操作已完成' : '确认交接内容'} close={() => setConfirmOpen(false)}><div className="work-confirmation"><h3>{action.title}</h3>{action.kind === 'assign' && <AssignmentAttachments files={action.files} />}<p>{action.description}</p><p>{seatName(action.creatorSeatId)} → {seatName(action.assigneeSeatId)}</p>{action.kind !== 'assign' && <HandoffFiles files={action.files} />}{action.files.length > 0 && <p className="resource-help">这里展示的是已保存的副本。原文件后续修改不会改变本次内容。</p>}{error && <p className="resource-error" role="alert">{error}</p>}{action.receipt ? <><p role="status">已完成：{workStateLabel[action.receipt.state]}</p><button className="primary-action" onClick={dismissCompleted}>查看工作</button></> : needsQuery ? <button disabled={busy} onClick={() => void queryAction()}>查询结果</button> : action.status !== 'prepared' ? <><p role="status">{action.status === 'expired' ? '本次准备已失效，请重新准备并确认。' : '本次准备已取消。'}</p><button onClick={dismissCompleted}>返回编辑</button></> : <div className="resource-actions"><button disabled={busy} onClick={() => void finishAction(true)}>取消本次操作</button><button disabled={busy} className="primary-action" onClick={() => void finishAction()}>{busy ? '处理中…' : '确认执行交接'}</button></div>}</div></Panel>}
  </section>;
}

export function LinkedWork({ id, open }: { id: string; open: () => void }) {
  const { api } = useApi();
  const [title, setTitle] = useState('关联工作');
  useEffect(() => {
    let current = true;
    api<WorkItem>(`/api/work-items/${encodeURIComponent(id)}`).then(item => { if (current) setTitle(item.title); }).catch(() => {});
    return () => { current = false; };
  }, [api, id]);
  return <button className="linked-work" aria-label="查看关联工作" onClick={open}>{title}</button>;
}
