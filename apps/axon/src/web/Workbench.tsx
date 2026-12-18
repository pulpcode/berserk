import { LoadingIndicator } from './LoadingIndicator';
import { randomUUID } from './random-uuid';
import { useEffect, useImperativeHandle, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { Activity, ArrowRightLeft, BellRing, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Inbox as InboxIcon, Plus, Radio, RefreshCw, Search, ShieldCheck, Undo2, X } from 'lucide-react';
import type { Identity, TaskSpace } from '../contracts/access';
import type { Workspace } from '../contracts/index';
import type { WorkItem } from '../contracts/collaboration';
import { workPerspective, type WorkbenchBucket, type WorkbenchItem, type WorkbenchPage } from '../contracts/workbench';
import { WorkInbox, type WorkInboxHandle } from './WorkInbox';
import { ContinuousNotification } from './ContinuousAssessments';
import { Inbox } from './Inbox';
import { DeliveryReviews } from './DeliveryReviews';
import type { InboxHandlingResult, InformationCapabilities } from '../contracts/background';
import { activityStatus } from './WorkspaceNavigation';
import { InformationPagination, informationTime, relativeTime, useInformationQuery } from './information-ui';
import { useApi } from './api';

type ItemKind = WorkbenchItem['kind'];
type Route = {
  bucket: 'actionable' | 'following' | 'done' | 'all';
  kind: '' | ItemKind;
  itemKind: '' | ItemKind;
  mode: '' | 'triage';
  id: string;
  jobId: string;
  taskId: string;
  search: string;
  offset: number;
};

function parseKind(value: string | null): '' | ItemKind {
  return value === 'work' || value === 'information' || value === 'delivery_review' || value === 'continuous' ? value : '';
}

function readRoute(): Route {
  const query = new URLSearchParams(location.pathname === '/work' ? location.search : '');
  const bucket = query.get('bucket');
  return {
    bucket: bucket === 'following' || bucket === 'done' || bucket === 'all' ? bucket : 'actionable',
    kind: parseKind(query.get('kind')),
    itemKind: parseKind(query.get('itemKind')),
    mode: query.get('mode') === 'triage' ? 'triage' : '',
    id: query.get('id') || '',
    jobId: query.get('jobId') || '',
    taskId: query.get('taskId') || '',
    search: query.get('search') || '',
    offset: Math.max(0, Number(query.get('offset')) || 0),
  };
}

function routeUrl(route: Route) {
  return `/work?${new URLSearchParams(Object.entries(route).filter(([, value]) => value !== '' && value !== 0).map(([key, value]) => [key, String(value)]))}`;
}

const kindMeta: Record<ItemKind, { label: string; Icon: typeof ArrowRightLeft }> = {
  work: { label: '工作交接', Icon: ArrowRightLeft },
  information: { label: '外部信息', Icon: Radio },
  delivery_review: { label: '补充投递审批', Icon: ShieldCheck },
  continuous: { label: '重要研判提醒', Icon: Activity },
};

const groupOrder: ReadonlyArray<{ bucket: WorkbenchBucket; label: string }> = [
  { bucket: 'actionable', label: '需要我处理' },
  { bucket: 'following', label: '跟进中' },
  { bucket: 'done', label: '已办' },
  { bucket: 'legacy', label: '历史记录' },
];

function itemTaskText(item: WorkbenchItem) {
  if (item.kind === 'delivery_review') return '';
  return item.tasks.map(task => task.title).filter(Boolean).join('、');
}

function WorkbenchRow({ item, id, selected, routeKind, onSelect }: {
  item: WorkbenchItem;
  id: string;
  selected: boolean;
  routeKind: Route['kind'];
  onSelect: () => void;
}) {
  const { label: kindLabel, Icon } = kindMeta[item.kind];
  const taskText = itemTaskText(item);
  const statusClass = `work-item-status work-item-status-${item.bucket}${item.kind === 'continuous' && item.bucket === 'actionable' ? ' work-item-status-urgent' : ''}`;
  return <li className={`workbench-row-item${selected ? ' is-selected' : ''}`}>
    <button id={id} className="work-row" data-kind={item.kind} aria-current={selected ? 'true' : undefined} onClick={onSelect}>
      <span className="work-item-heading">
        <span className={`work-item-icon kind-${item.kind}`} title={kindLabel} aria-hidden="true"><Icon size={14} /></span>
        <strong title={item.title}>{item.title}</strong>
      </span>
      <span className="work-item-source" title={item.source || undefined}>{item.source}</span>
      <span className="work-item-task" title={taskText || undefined}>
        {taskText ? <span className="work-task-pill">{taskText}</span> : <span className="work-empty-dash" aria-hidden="true">—</span>}
      </span>
      <span className="work-item-meta">
        {routeKind !== item.kind && <span className="sr-only">{kindLabel}</span>}
        <span className={statusClass}>{item.label}</span>
      </span>
      <time className="work-item-time" dateTime={item.updatedAt} title={informationTime(item.updatedAt)}>{relativeTime(item.updatedAt)}</time>
    </button>
  </li>;
}

type UndoBanner = { id: string; title: string; revision: number };
type Props = ComponentProps<typeof WorkInbox> & {
  capabilities?: InformationCapabilities;
  identity?: Identity;
  activityWorkspaces: Workspace[];
  tasks: TaskSpace[];
  information: Omit<ComponentProps<typeof Inbox>, 'visible' | 'identity' | 'selectedId' | 'selectItem' | 'changed'>;
};

export function Workbench({ capabilities, identity, tasks, activityWorkspaces, information, ...work }: Props) {
  const { api, domId } = useApi();
  const [route, setRoute] = useState(readRoute);
  const selectedKind: '' | ItemKind = route.id ? (route.itemKind || route.kind || 'work') : '';
  const isTriage = route.mode === 'triage';

  const workControl = useRef<WorkInboxHandle>(null);
  const assignButton = useRef<HTMLButtonElement>(null);
  const listElement = useRef<HTMLDivElement>(null);
  const listPosition = useRef(0);
  const selectionOrigin = useRef<string>('');

  const [triageCursor, setTriageCursor] = useState(0);
  const [triageBaseline, setTriageBaseline] = useState<number | null>(null);
  const [undoBanner, setUndoBanner] = useState<UndoBanner | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState('');

  const effectiveBucket = isTriage ? 'actionable' : route.bucket;
  const pageLimit = effectiveBucket === 'all' ? 100 : isTriage ? 50 : 25;
  const query = new URLSearchParams({
    bucket: effectiveBucket,
    offset: String(isTriage ? 0 : route.offset),
    limit: String(pageLimit),
    ...(route.kind ? { kind: route.kind } : {}),
    ...(route.taskId ? { taskId: route.taskId } : {}),
    ...(route.search ? { search: route.search } : {}),
  });
  const list = useInformationQuery<WorkbenchPage>(`/api/workbench/items?${query}`, work.visible && !!identity, 10000);
  const legacy = useInformationQuery<WorkItem[]>('/api/work-items', work.visible && !identity, 10000);
  const [retained, setRetained] = useState<{ scope: string; items: WorkbenchItem[] }>();
  const scope = query.toString();
  const [lastData, setLastData] = useState<WorkbenchPage>();
  if (list.data && list.data !== lastData) {
    const data = list.data;
    setLastData(data);
    setRetained(previous => ({
      scope,
      items: [...data.items, ...(previous?.scope === scope ? previous.items.filter(item => data.sections[item.kind] === 'error' && !data.items.some(next => next.key === item.key)) : [])],
    }));
  }

  useEffect(() => {
    const pop = () => { if (location.pathname === '/work') setRoute(readRoute()); };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  function navigate(change: Partial<Route>, replace = false, restoreFocus = true) {
    const next = { ...route, ...change };
    if (!next.id && !selectionOrigin.current && selectedKind && route.id) selectionOrigin.current = `${selectedKind}:${route.id}`;
    if (listElement.current) listPosition.current = listElement.current.scrollTop;
    setRoute(next);
    history[replace ? 'replaceState' : 'pushState'](null, '', routeUrl(next));
    if (restoreFocus && !next.id && next.mode !== 'triage') {
      requestAnimationFrame(() => {
        if (document.querySelector('dialog[open]')) return;
        if (listElement.current) listElement.current.scrollTop = listPosition.current;
        document.getElementById(domId(`work-row-${selectionOrigin.current}`))?.focus();
      });
    }
  }

  const routeRef = useRef(route);
  useEffect(() => { routeRef.current = route; }, [route]);

  useEffect(() => {
    if (!work.visible) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const current = routeRef.current;
      if (current.mode === 'triage') {
        event.preventDefault();
        setTriageBaseline(null);
        const next: Route = { ...current, mode: '', itemKind: '', id: '', jobId: '' };
        setRoute(next);
        history.pushState(null, '', routeUrl(next));
      } else if (current.id) {
        event.preventDefault();
        const originKind = current.itemKind || current.kind || 'work';
        if (!selectionOrigin.current) selectionOrigin.current = `${originKind}:${current.id}`;
        const next: Route = { ...current, itemKind: '', id: '', jobId: '' };
        setRoute(next);
        history.pushState(null, '', routeUrl(next));
        requestAnimationFrame(() => {
          if (listElement.current) listElement.current.scrollTop = listPosition.current;
          document.getElementById(domId(`work-row-${selectionOrigin.current}`))?.focus();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [work.visible, domId]);

  const legacyItems: WorkbenchItem[] = (legacy.data || []).map(item => ({
    key: `work:${item.id}`,
    id: item.id,
    kind: 'work' as const,
    title: item.title,
    state: item.state,
    ...workPerspective(item, work.seatId),
    source: `${work.seats.find(seat => seat.id === item.creatorSeatId)?.name || item.creatorSeatId} → ${work.seats.find(seat => seat.id === item.assigneeSeatId)?.name || item.assigneeSeatId}`,
    tasks: [{ id: item.taskSpaceId, title: work.workspaces.find(workspace => workspace.taskSpaceId === item.taskSpaceId)?.name || '项目' }],
    updatedAt: item.updatedAt,
  })).filter(item => (!route.taskId || item.tasks.some(task => task.id === route.taskId)) && (!route.search || item.title.includes(route.search)));

  const counts = identity ? list.data?.counts : {
    actionable: legacyItems.filter(item => item.bucket === 'actionable').length,
    following: legacyItems.filter(item => item.bucket === 'following').length,
    done: legacyItems.filter(item => item.bucket === 'done').length,
    all: legacyItems.length,
  };
  const items = identity ? list.denied ? [] : retained?.scope === scope ? retained.items : list.data?.items || [] : legacyItems.filter(item => effectiveBucket === 'all' || item.bucket === effectiveBucket);
  const partial = Boolean(list.data && Object.values(list.data.sections).includes('error'));
  const paginatedAll = Boolean(list.data && (list.data.total > list.data.items.length || list.data.offset > 0)) || partial;
  const grouped = !isTriage && route.bucket === 'all'
    ? groupOrder.map(group => ({ ...group, items: items.filter(item => item.bucket === group.bucket) })).filter(group => group.items.length > 0)
    : [];

  const triageItems = items.filter(item => item.bucket === 'actionable');
  const activeTriageItem = isTriage
    ? (triageItems.find(item => item.id === route.id && (!selectedKind || item.kind === selectedKind)) || triageItems[Math.min(triageCursor, Math.max(0, triageItems.length - 1))])
    : undefined;
  const activeTriageIndex = activeTriageItem ? triageItems.findIndex(item => item.key === activeTriageItem.key) : -1;
  const triageTotal = triageBaseline !== null ? Math.max(triageBaseline, triageItems.length) : triageItems.length;
  const triageCleared = Math.max(0, triageTotal - triageItems.length);

  const detailId = isTriage ? (activeTriageItem?.id || '') : route.id;
  const detailKind: '' | ItemKind = isTriage ? (activeTriageItem?.kind || '') : selectedKind;
  const selectedContinuous = detailKind === 'continuous' && detailId ? items.find(item => item.id === detailId && item.kind === 'continuous') : undefined;
  const detailJobId = isTriage ? (activeTriageItem?.jobId || '') : (route.jobId || selectedContinuous?.jobId || '');

  const [informationId, setInformationId] = useState(detailKind === 'information' ? detailId : '');
  if (detailKind === 'information' && detailId && informationId !== detailId) setInformationId(detailId);
  const [reviewId, setReviewId] = useState(detailKind === 'delivery_review' ? detailId : '');
  if (detailKind === 'delivery_review' && detailId && reviewId !== detailId) setReviewId(detailId);

  function selectItem(item: WorkbenchItem) {
    selectionOrigin.current = item.key;
    navigate({ itemKind: item.kind, id: item.id, jobId: item.jobId || '' });
  }

  function enterTriage() {
    const actionableCount = counts?.actionable ?? triageItems.length;
    setTriageBaseline(actionableCount);
    setTriageCursor(0);
    const first = items.find(item => item.bucket === 'actionable');
    navigate({
      mode: 'triage',
      bucket: 'actionable',
      offset: 0,
      itemKind: first ? first.kind : '',
      id: first ? first.id : '',
      jobId: first?.jobId || '',
    });
  }

  function exitTriage() {
    setTriageBaseline(null);
    navigate({ mode: '', itemKind: '', id: '', jobId: '' });
  }

  function selectTriageItem(item: WorkbenchItem, index: number) {
    setTriageCursor(index);
    navigate({ itemKind: item.kind, id: item.id, jobId: item.jobId || '' }, true);
  }

  function stepTriage(delta: number) {
    if (triageItems.length <= 1) return;
    const nextIndex = (Math.max(0, activeTriageIndex) + delta + triageItems.length) % triageItems.length;
    const nextItem = triageItems[nextIndex];
    if (nextItem) selectTriageItem(nextItem, nextIndex);
  }

  function assign(trigger: HTMLButtonElement) {
    if (route.id || route.jobId || route.mode === 'triage') navigate({ mode: '', itemKind: '', id: '', jobId: '' }, false, false);
    workControl.current?.assign(trigger);
  }

  useImperativeHandle(work.control, () => ({
    assign,
    open: (id, owner) => {
      const next: Route = { ...readRoute(), mode: '', itemKind: id ? 'work' : '', id: id || '', jobId: '' };
      setRoute(next);
      history.pushState(null, '', routeUrl(next));
      workControl.current?.open(id, owner);
      if (owner && assignButton.current) workControl.current?.assign(assignButton.current);
    },
  }));

  function changed() { window.dispatchEvent(new Event('focus')); }

  async function undoCompleted() {
    if (!undoBanner || undoBusy) return;
    setUndoBusy(true);
    setUndoError('');
    try {
      await api<InboxHandlingResult>(`/api/inbox/${encodeURIComponent(undoBanner.id)}/handling`, {
        state: 'pending',
        revision: undoBanner.revision,
        clientActionId: randomUUID(),
      }, 'PUT');
      setUndoBanner(null);
      changed();
    } catch (reason) {
      setUndoError(reason instanceof Error ? reason.message : '撤销未完成，请前往已办列表中重新列入待处理。');
    } finally {
      setUndoBusy(false);
    }
  }

  function handleInboxHandled(info: { id: string; state: 'pending' | 'completed'; revision: number }) {
    if (info.state === 'completed') {
      const matched = items.find(item => item.id === info.id);
      setUndoBanner({ id: info.id, title: matched?.title || '该事项', revision: info.revision });
    } else if (undoBanner?.id === info.id) {
      setUndoBanner(null);
    }
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select')) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = Array.from(listElement.current?.querySelectorAll<HTMLButtonElement>('button.work-row') || []);
    if (!rows.length) return;
    const current = rows.indexOf(document.activeElement as HTMLButtonElement);
    const target = event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
      : event.key === 'ArrowDown' ? (current < 0 ? 0 : Math.min(rows.length - 1, current + 1))
      : (current < 0 ? rows.length - 1 : Math.max(0, current - 1));
    event.preventDefault();
    rows[target]?.focus();
    rows[target]?.scrollIntoView({ block: 'nearest' });
  }

  const hasFilters = Boolean(route.kind || route.taskId || route.search);
  const reminders = work.activities.filter(session => {
    const taskId = activityWorkspaces.find(workspace => workspace.id === session.workspaceId)?.taskSpaceId;
    return (!route.taskId || route.taskId === taskId) && ((session.active?.status !== 'stopping' && (session.active?.phase === 'waiting_answer' || session.active?.phase === 'waiting_confirmation')) || (!session.active && !session.backgroundJob && (session.recoveryWarning || session.lastResult?.status === 'failed' || session.lastResult?.status === 'interrupted')));
  });
  const waiting = reminders.filter(session => session.active).length;

  const detailClose = () => {
    if (isTriage) { exitTriage(); return; }
    navigate({ itemKind: '', id: '', jobId: '' });
  };

  const detailContent = <>
    {detailKind === 'continuous' && detailId && detailJobId && <ContinuousNotification key={detailId} deliveryId={detailId} jobId={detailJobId} item={selectedContinuous} visible={work.visible} discussion={information} close={detailClose} changed={changed} onHandled={handleInboxHandled} />}
    <WorkInbox
      {...work}
      tasks={tasks}
      refreshKey={list.data?.generatedAt}
      control={workControl}
      embedded
      visible={work.visible && (!detailId || detailKind === 'work')}
      selectedId={detailKind === 'work' ? detailId : ''}
      select={id => {
        if (!id) { detailClose(); return; }
        navigate({ itemKind: 'work', id, jobId: '' });
      }}
      changed={changed}
      placeholder={null}
    />
    {identity && <Inbox
      {...information}
      identity={identity}
      visible={work.visible && detailKind === 'information' && !!detailId && detailId === informationId}
      selectedId={informationId}
      selectItem={id => {
        if (!id) { detailClose(); return; }
        navigate({ itemKind: 'information', id, jobId: '' });
      }}
      changed={changed}
      onHandled={handleInboxHandled}
    />}
    {identity && capabilities && reviewId && <DeliveryReviews
      embedded
      visible={work.visible && detailKind === 'delivery_review' && !!detailId && detailId === reviewId}
      selectedId={reviewId}
      status=""
      offset={0}
      capabilities={capabilities}
      select={id => {
        if (!id) { detailClose(); return; }
        navigate({ itemKind: 'delivery_review', id, jobId: '' });
      }}
      filter={() => {}}
      page={() => {}}
      changed={changed}
    />}
  </>;

  const hasInspector = !isTriage && Boolean(route.id);

  return <section id={domId('workbench')} className="workbench" hidden={!work.visible} tabIndex={-1} aria-label="工作待办">
    <header className="work-inbox-header work-page-header">
      <div className="workbench-header-main">
        <h1>工作待办</h1>
        <div className="work-filters" aria-label="待办分类">
          {([['actionable', '待我处理'], ['following', '跟进中'], ['done', '已办'], ['all', '全部']] as const).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={!isTriage && route.bucket === id}
              onClick={() => {
                setTriageBaseline(null);
                navigate({ bucket: id, mode: '', offset: 0, itemKind: '', id: '', jobId: '' });
              }}
            >{label}<span>{counts?.[id] ?? '—'}</span></button>
          ))}
        </div>
      </div>
      <div className="workbench-actions">
        <div className="workbench-mode-switch" role="group" aria-label="工作视图模式">
          <button type="button" aria-pressed={!isTriage} onClick={() => { if (isTriage) exitTriage(); }}>队列视图</button>
          <button type="button" aria-pressed={isTriage} onClick={enterTriage}>逐条处置</button>
        </div>
        <button className="icon-button" aria-label="刷新待办" title="刷新待办" onClick={changed}><RefreshCw size={16} aria-hidden="true" /></button>
        <button ref={assignButton} className="primary-action" onClick={event => assign(event.currentTarget)} aria-haspopup="dialog"><Plus size={16} aria-hidden="true" />分派工作</button>
      </div>
    </header>

    {!isTriage && <div className="information-toolbar workbench-toolbar">
      {identity && <label>事项类型<select value={route.kind} onChange={event => navigate({ kind: event.target.value as Route['kind'], itemKind: '', offset: 0, id: '', jobId: '' }, true)}><option value="">全部类型</option><option value="work">工作交接</option><option value="information">外部信息</option><option value="continuous">重要研判提醒</option>{(capabilities?.canReviewDeliveries || list.data?.sections.delivery_review === 'available' || route.kind === 'delivery_review') && <option value="delivery_review">补充投递审批</option>}</select></label>}
      <label>关联任务<select value={route.taskId} onChange={event => navigate({ taskId: event.target.value, itemKind: '', offset: 0, id: '', jobId: '' }, true)}><option value="">全部任务</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
      <label className="workbench-search-field">搜索事项<span className="toolbar-search-box"><Search size={14} aria-hidden="true" /><input type="search" placeholder="按标题搜索…" value={route.search} onChange={event => navigate({ search: event.target.value, itemKind: '', offset: 0, id: '', jobId: '' }, true)} /></span></label>
      {hasFilters && <button type="button" className="text-action workbench-clear-filters" onClick={() => navigate({ kind: '', taskId: '', search: '', itemKind: '', offset: 0, id: '', jobId: '' }, true)}>重置筛选</button>}
    </div>}

    {reminders.length > 0 && <details className="workbench-reminders"><summary><BellRing size={15} aria-hidden="true" /><span>对话提醒：待回应 {waiting} 个 · 异常 {reminders.length - waiting} 个</span><ChevronDown size={15} className="workbench-reminders-chevron" aria-hidden="true" /></summary><ul>{reminders.map(session => <li key={session.id}><button onClick={() => work.openSession(session.id)}><span>{session.title}</span><span>{activityStatus(session)} · {session.active ? '去回应' : '查看对话'}</span></button></li>)}</ul></details>}

    {undoBanner && <div className="workbench-undo-banner" role="status">
      <span className="workbench-undo-copy"><CheckCircle2 size={15} aria-hidden="true" /><span>已标记已处理：{undoBanner.title}</span></span>
      <div className="workbench-undo-actions">
        <button type="button" className="workbench-undo-button" disabled={undoBusy} onClick={() => void undoCompleted()}><Undo2 size={14} aria-hidden="true" />{undoBusy ? '撤销中…' : '撤销'}</button>
        <button type="button" className="icon-button workbench-undo-dismiss" aria-label="关闭撤销提示" onClick={() => setUndoBanner(null)}><X size={14} aria-hidden="true" /></button>
      </div>
    </div>}

    {undoError && <p className="resource-error" role="alert">{undoError}</p>}

    {(list.error || legacy.error || partial) && <p className="resource-error" role="alert">{list.error || legacy.error || `${Object.entries(list.data?.sections || {}).filter(([, status]) => status === 'error').map(([kind]) => kind === 'work' ? '工作交接' : kind === 'information' ? '外部信息' : kind === 'continuous' ? '重要研判提醒' : '投递审批').join('、')}读取失败，已保留上次结果，数量暂不完整。`}<button onClick={changed}>重新读取</button></p>}

    {!isTriage ? <div className={`workbench-columns${hasInspector ? ' has-selection' : ''}`}>
      <div className="workbench-list" ref={listElement} onKeyDown={handleListKeyDown}>
        {items.length > 0 && <div className="workbench-queue-head" aria-hidden="true">
          <span>事项</span>
          <span>来源 / 流向</span>
          <span>关联任务</span>
          <span>状态</span>
          <span className="workbench-queue-head-time">更新</span>
        </div>}
        {route.bucket === 'all' ? grouped.map(group => <section className="workbench-group" key={group.bucket} data-bucket={group.bucket}>
          <h3 className="workbench-group-heading"><span className={`workbench-group-dot bucket-${group.bucket}`} aria-hidden="true" /><span>{group.label}</span><span className="workbench-group-count">{paginatedAll ? `本页 ${group.items.length} 条` : `${group.items.length} 条`}</span></h3>
          <ul className="work-list">{group.items.map(item => <WorkbenchRow key={item.key} item={item} id={domId(`work-row-${item.key}`)} selected={route.id === item.id && selectedKind === item.kind} routeKind={route.kind} onSelect={() => selectItem(item)} />)}</ul>
        </section>) : <ul className="work-list">{items.map(item => <WorkbenchRow key={item.key} item={item} id={domId(`work-row-${item.key}`)} selected={route.id === item.id && selectedKind === item.kind} routeKind={route.kind} onSelect={() => selectItem(item)} />)}</ul>}
        {!items.length && (!list.data && !legacy.data && !list.error && !legacy.error ? <LoadingIndicator label="正在读取事项…" /> : <p className="work-empty"><InboxIcon size={24} aria-hidden="true" />暂无符合条件的事项。</p>)}
        {!partial && !list.error && <InformationPagination page={list.data} change={offset => navigate({ offset, itemKind: '', id: '', jobId: '' })} />}
      </div>
      <div className={`workbench-detail${hasInspector ? ' is-open' : ' is-collapsed'}`} aria-label={hasInspector ? '事项详情面板' : undefined}>
        {detailContent}
      </div>
    </div> : <div className="workbench-triage" aria-label="逐条处置模式">
      <aside className="workbench-triage-rail" aria-label="待我处理队列">
        <div className="workbench-triage-rail-head">
          <div className="workbench-triage-rail-summary">
            <strong>待我处理队列</strong>
            <span>{triageCleared > 0 ? `已清 ${triageCleared} / ${triageTotal}` : `共 ${triageItems.length} 项`}</span>
          </div>
          <div className="workbench-triage-progress" aria-hidden="true">
            <div className="workbench-triage-progress-fill" style={{ width: `${triageTotal > 0 ? Math.round((triageCleared / triageTotal) * 100) : 100}%` }} />
          </div>
        </div>
        <ul className="workbench-triage-list">
          {triageItems.map((item, index) => {
            const { label: kindLabel, Icon } = kindMeta[item.kind];
            const active = activeTriageItem?.key === item.key;
            return <li key={item.key}>
              <button type="button" className="workbench-triage-item" aria-current={active ? 'true' : undefined} onClick={() => selectTriageItem(item, index)}>
                <span className="workbench-triage-item-top">
                  <span className={`work-item-icon kind-${item.kind}`} title={kindLabel} aria-hidden="true"><Icon size={13} /></span>
                  <strong title={item.title}>{item.title}</strong>
                </span>
                <span className="workbench-triage-item-sub">
                  <span>{item.label}</span>
                  <time dateTime={item.updatedAt}>{relativeTime(item.updatedAt)}</time>
                </span>
              </button>
            </li>;
          })}
        </ul>
      </aside>
      <div className="workbench-triage-stage">
        {activeTriageItem ? <>
          <div className="workbench-triage-bar">
            <span className="workbench-triage-counter">第 {activeTriageIndex + 1} / {triageItems.length} 项待处置</span>
            <div className="workbench-triage-controls">
              <button type="button" disabled={triageItems.length <= 1} onClick={() => stepTriage(-1)}><ChevronLeft size={15} aria-hidden="true" />上一条</button>
              <button type="button" disabled={triageItems.length <= 1} onClick={() => stepTriage(1)}>暂缓跳过<ChevronRight size={15} aria-hidden="true" /></button>
              <button type="button" className="text-action" onClick={exitTriage}>退出逐条处置</button>
            </div>
          </div>
          <div className="workbench-triage-card">
            {detailContent}
          </div>
        </> : <>
          {!list.data && !legacy.data && !list.error && !legacy.error ? <LoadingIndicator label="正在读取待办队列…" /> : <div className="workbench-triage-zero">
            <CheckCircle2 size={32} aria-hidden="true" />
            <h2>本席位待办已全部清零</h2>
            <p>{triageCleared > 0 ? `本次已处理 ${triageCleared} 项待办事项，当前队列为空。` : '当前筛选条件下没有需要立即处理的事项。'}</p>
            <button type="button" className="primary-action" onClick={exitTriage}>返回队列视图</button>
          </div>}
          <div className="workbench-detail is-collapsed">{detailContent}</div>
        </>}
      </div>
    </div>}
  </section>;
}
