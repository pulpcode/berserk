import { LoadingIndicator } from './LoadingIndicator';
import { useEffect, useImperativeHandle, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { Activity, ArrowRightLeft, Inbox as InboxIcon, Plus, Radio, RefreshCw, ShieldCheck, type LucideIcon } from 'lucide-react';
import type { Identity, TaskSpace } from '../contracts/access';
import type { Workspace } from '../contracts/index';
import type { WorkItem } from '../contracts/collaboration';
import { workPerspective, type WorkbenchItem, type WorkbenchPage } from '../contracts/workbench';
import { WorkInbox, type WorkInboxHandle } from './WorkInbox';
import { ContinuousNotification } from './ContinuousAssessments';
import { Inbox } from './Inbox';
import { DeliveryReviews } from './DeliveryReviews';
import type { InformationCapabilities } from '../contracts/background';
import { activityStatus } from './WorkspaceNavigation';
import { InformationPagination, informationTime, relativeTime, useInformationQuery } from './information-ui';
import { useApi } from './api';

type Route = { bucket: 'actionable' | 'following' | 'done' | 'all'; kind: '' | 'work' | 'information' | 'delivery_review' | 'continuous'; id: string; jobId: string; taskId: string; search: string; offset: number };
function readRoute(): Route {
  const query = new URLSearchParams(location.pathname === '/work' ? location.search : '');
  const bucket = query.get('bucket'); const kind = query.get('kind');
  return { bucket: bucket === 'following' || bucket === 'done' || bucket === 'all' ? bucket : 'actionable', kind: kind === 'work' || kind === 'information' || kind === 'delivery_review' || kind === 'continuous' ? kind : '', id: query.get('id') || '', jobId: query.get('jobId') || '', taskId: query.get('taskId') || '', search: query.get('search') || '', offset: Math.max(0, Number(query.get('offset')) || 0) };
}
const kindLabels: Record<WorkbenchItem['kind'], string> = { work: '工作交接', information: '外部信息', continuous: '重要研判提醒', delivery_review: '补充投递审批' };
const kindIcons: Record<WorkbenchItem['kind'], LucideIcon> = { work: ArrowRightLeft, information: Radio, continuous: Activity, delivery_review: ShieldCheck };
const bucketLabels: Record<WorkbenchItem['bucket'], string> = { actionable: '需要我处理', following: '跟进中', done: '已办', legacy: '历史记录' };
/** One row shape for every item kind: title + time, then status badge + source/tasks. Analysis time and versions live in details. */
function WorkbenchRow({ item, id, current, showKind, open }: { item: WorkbenchItem; id: string; current: boolean; showKind: boolean; open: () => void }) {
  const Icon = kindIcons[item.kind];
  const context = [item.source, item.tasks.map(task => task.title).join('、')].filter(Boolean).join(' · ');
  return <button id={id} className="work-row" aria-current={current ? 'true' : undefined} onClick={open}>
    <span className="work-row-title"><Icon className="work-row-kind" size={15} aria-hidden="true" /><strong title={item.title}>{item.title}</strong><time dateTime={item.updatedAt} title={informationTime(item.updatedAt)}>{relativeTime(item.updatedAt)}</time></span>
    <span className="work-row-meta"><span className="work-item-meta">{showKind && <span className="work-item-kind">{kindLabels[item.kind]}</span>}<span className={`work-item-status work-item-status-${item.bucket}`}>{item.label}</span></span>{context && <small title={context}>{context}</small>}</span>
  </button>;
}
function routeUrl(route: Route) { return `/work?${new URLSearchParams(Object.entries(route).filter(([, value]) => value !== '' && value !== 0).map(([key, value]) => [key, String(value)]))}`; }
type Props = ComponentProps<typeof WorkInbox> & { capabilities?: InformationCapabilities; identity?: Identity; activityWorkspaces: Workspace[]; tasks: TaskSpace[]; information: Omit<ComponentProps<typeof Inbox>, 'visible' | 'identity' | 'selectedId' | 'selectItem' | 'changed'> };
export function Workbench({ capabilities, identity, tasks, activityWorkspaces, information, ...work }: Props) {
  const { domId } = useApi();
  const [route, setRoute] = useState(readRoute);
  const [informationId, setInformationId] = useState(route.kind === 'information' ? route.id : '');
  if (route.kind === 'information' && route.id && informationId !== route.id) setInformationId(route.id);
  const [reviewId, setReviewId] = useState(route.kind === 'delivery_review' ? route.id : '');
  if (route.kind === 'delivery_review' && route.id && reviewId !== route.id) setReviewId(route.id);
  const workControl = useRef<WorkInboxHandle>(null);
  const assignButton = useRef<HTMLButtonElement>(null);
  const listElement = useRef<HTMLDivElement>(null);
  const listPosition = useRef(0);
  const selectionOrigin = useRef<string>('');
  const query = new URLSearchParams({ bucket: route.bucket, offset: String(route.offset), limit: route.bucket === 'all' ? '100' : '25', ...(route.kind ? { kind: route.kind } : {}), ...(route.taskId ? { taskId: route.taskId } : {}), ...(route.search ? { search: route.search } : {}) });
  const list = useInformationQuery<WorkbenchPage>(`/api/workbench/items?${query}`, work.visible && !!identity, 10000);
  const legacy = useInformationQuery<WorkItem[]>('/api/work-items', work.visible && !identity, 10000);
  const [retained, setRetained] = useState<{ scope: string; items: WorkbenchItem[] }>();
  const scope = query.toString();
  const [lastData, setLastData] = useState<WorkbenchPage>();
  if (list.data && list.data !== lastData) {
    const data = list.data; setLastData(data);
    setRetained(previous => ({ scope, items: [...data.items, ...(previous?.scope === scope ? previous.items.filter(item => data.sections[item.kind] === 'error' && !data.items.some(next => next.key === item.key)) : [])] }));
  }
  useEffect(() => { const pop = () => { if (location.pathname === '/work') setRoute(readRoute()); }; window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);
  function navigate(change: Partial<Route>, replace = false) {
    const next = { ...route, ...change };
    if (listElement.current) listPosition.current = listElement.current.scrollTop;
    setRoute(next); history[replace ? 'replaceState' : 'pushState'](null, '', routeUrl(next));
    if (!next.id) requestAnimationFrame(() => { if (listElement.current) listElement.current.scrollTop = listPosition.current; document.getElementById(domId(`work-row-${selectionOrigin.current}`))?.focus(); });
  }
  function assign(trigger: HTMLButtonElement) {
    if (route.id || route.jobId) navigate({ id: '', jobId: '' });
    workControl.current?.assign(trigger);
  }
  useImperativeHandle(work.control, () => ({ assign, open: (id, owner) => {
    const next: Route = { ...readRoute(), kind: id || owner ? 'work' : '', id: id || '' };
    setRoute(next); history.pushState(null, '', routeUrl(next)); workControl.current?.open(id, owner);
    if (owner && assignButton.current) workControl.current?.assign(assignButton.current);
  } }));
  function changed() { window.dispatchEvent(new Event('focus')); }
  const legacyItems: WorkbenchItem[] = (legacy.data || []).map(item => ({ key: `work:${item.id}`, id: item.id, kind: 'work' as const, title: item.title, state: item.state, ...workPerspective(item, work.seatId), source: `${work.seats.find(seat => seat.id === item.creatorSeatId)?.name || item.creatorSeatId} → ${work.seats.find(seat => seat.id === item.assigneeSeatId)?.name || item.assigneeSeatId}`, tasks: [{ id: item.taskSpaceId, title: work.workspaces.find(workspace => workspace.taskSpaceId === item.taskSpaceId)?.name || '项目' }], updatedAt: item.updatedAt })).filter(item => (!route.taskId || item.tasks.some(task => task.id === route.taskId)) && (!route.search || item.title.includes(route.search)));
  const counts = identity ? list.data?.counts : { actionable: legacyItems.filter(item => item.bucket === 'actionable').length, following: legacyItems.filter(item => item.bucket === 'following').length, done: legacyItems.filter(item => item.bucket === 'done').length, all: legacyItems.length };
  const items = identity ? list.denied ? [] : retained?.scope === scope ? retained.items : list.data?.items || [] : legacyItems.filter(item => route.bucket === 'all' || item.bucket === route.bucket);
  const partial = Boolean(list.data && Object.values(list.data.sections).includes('error'));
  const reminders = work.activities.filter(session => {
    const taskId = activityWorkspaces.find(workspace => workspace.id === session.workspaceId)?.taskSpaceId;
    return (!route.taskId || route.taskId === taskId) && ((session.active?.status !== 'stopping' && (session.active?.phase === 'waiting_answer' || session.active?.phase === 'waiting_confirmation')) || (!session.active && !session.backgroundJob && (session.recoveryWarning || session.lastResult?.status === 'failed' || session.lastResult?.status === 'interrupted')));
  });
  const waiting = reminders.filter(session => session.active).length;
  const openItem = (item: WorkbenchItem) => { selectionOrigin.current = item.key; navigate({ kind: item.kind, id: item.id, jobId: item.jobId || '' }); };
  const groups = route.bucket === 'all' ? (['actionable', 'following', 'done', 'legacy'] as const).map(bucket => ({ bucket, items: items.filter(item => item.bucket === bucket) })).filter(group => group.items.length) : [{ bucket: undefined, items }];
  const paged = Boolean(list.data && list.data.total > list.data.items.length);
  function listKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = Array.from(listElement.current?.querySelectorAll<HTMLButtonElement>('button.work-row') || []);
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)));
    rows[next].focus(); rows[next].scrollIntoView({ block: 'nearest' });
  }
  const firstActionable = items.find(item => item.bucket === 'actionable');
  const summary = <div className="work-summary">
    <h2>待办概况</h2>
    <div className="work-summary-counts">{(['actionable', 'following', 'done'] as const).map(bucket => <button key={bucket} className={`work-summary-count work-summary-${bucket}`} onClick={() => navigate({ bucket, offset: 0, id: '' })}><strong>{counts?.[bucket] ?? '—'}</strong><span>{bucket === 'actionable' ? '待我处理' : bucketLabels[bucket]}</span></button>)}</div>
    {firstActionable && <button className="primary-action" onClick={() => openItem(firstActionable)}>处理第一项</button>}
    <p className="work-summary-hint">选择左侧事项查看详情；列表中可用 ↑ ↓ 切换，Enter 打开。</p>
  </div>;
  return <section id={domId('workbench')} className="workbench" hidden={!work.visible} tabIndex={-1} aria-label="工作待办">
    <header className="work-inbox-header work-page-header"><h1>工作待办</h1><div className="workbench-actions"><button className="icon-button" onClick={changed} aria-label="刷新待办" title="刷新待办"><RefreshCw size={17} aria-hidden="true" /></button><button ref={assignButton} className="primary-action" onClick={event => assign(event.currentTarget)} aria-haspopup="dialog"><Plus size={16} aria-hidden="true" />分派工作</button></div></header>
    <div className="workbench-toolbar"><div className="work-filters" aria-label="待办分类">{([['actionable', '待我处理'], ['following', '跟进中'], ['done', '已办'], ['all', '全部']] as const).map(([id, label]) => <button key={id} aria-pressed={route.bucket === id} onClick={() => navigate({ bucket: id, offset: 0, id: '' })}>{label}<span>{counts?.[id] ?? '—'}</span></button>)}</div>
    <div className="information-toolbar">{identity && <label>事项类型<select value={route.kind} onChange={event => navigate({ kind: event.target.value as Route['kind'], offset: 0, id: '' }, true)}><option value="">全部类型</option><option value="work">工作交接</option><option value="information">外部信息</option><option value="continuous">重要研判提醒</option>{(capabilities?.canReviewDeliveries || list.data?.sections.delivery_review === 'available' || route.kind === 'delivery_review') && <option value="delivery_review">补充投递审批</option>}</select></label>}<label>关联任务<select value={route.taskId} onChange={event => navigate({ taskId: event.target.value, offset: 0, id: '' }, true)}><option value="">全部任务</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></label><label>搜索事项<input type="search" placeholder="标题或来源" value={route.search} onChange={event => navigate({ search: event.target.value, offset: 0, id: '' }, true)} /></label></div></div>
    {reminders.length > 0 && <details className="workbench-reminders" open><summary>对话提醒：待回应 {waiting} 个 · 异常 {reminders.length - waiting} 个</summary><ul>{reminders.map(session => <li key={session.id}><button onClick={() => work.openSession(session.id)}><span>{session.title}</span><span>{activityStatus(session)} · {session.active ? '去回应' : '查看对话'}</span></button></li>)}</ul></details>}
    {(list.error || legacy.error || partial) && <p className="resource-error" role="alert">{list.error || legacy.error || `${Object.entries(list.data?.sections || {}).filter(([, status]) => status === 'error').map(([kind]) => kind === 'work' ? '工作交接' : kind === 'information' ? '外部信息' : kind === 'continuous' ? '重要研判提醒' : '投递审批').join('、')}读取失败，已保留上次结果，数量暂不完整。`}<button onClick={changed}>重新读取</button></p>}
    <div className={`workbench-columns${route.id ? ' has-selection' : ''}`}><div className="workbench-list" ref={listElement} onKeyDown={listKeys}>{groups.map(group => <div key={group.bucket || 'flat'} className="work-group">{group.bucket && <h3 className="work-group-title">{bucketLabels[group.bucket]}<span>{paged ? '本页 ' : ''}{group.items.length} 条</span></h3>}<ul className="work-list">{group.items.map(item => <li key={item.key}><WorkbenchRow item={item} id={domId(`work-row-${item.key}`)} current={route.id === item.id && route.kind === item.kind} showKind={route.kind !== item.kind} open={() => openItem(item)} /></li>)}</ul></div>)}{!items.length && (!list.data && !legacy.data && !list.error && !legacy.error ? <LoadingIndicator label="正在读取事项…" /> : <p className="work-empty"><InboxIcon size={24} aria-hidden="true" />暂无符合条件的事项。</p>)}{!partial && !list.error && <InformationPagination page={list.data} change={offset => navigate({ offset, id: '' })} />}</div>
    <div className="workbench-detail">{route.kind === 'continuous' && route.id && (route.jobId || items.find(item => item.id === route.id)?.jobId) && <ContinuousNotification key={route.id} deliveryId={route.id} jobId={route.jobId || items.find(item => item.id === route.id)!.jobId!} visible={work.visible} discussion={information} close={() => navigate({ id: '' })} changed={changed} />}<WorkInbox {...work} emptyDetail={summary} refreshKey={list.data?.generatedAt} control={workControl} embedded visible={work.visible && (!route.id || route.kind === 'work' || !route.kind)} selectedId={route.kind === 'work' ? route.id : ''} select={id => navigate({ kind: 'work', id })} changed={changed} />{identity && <Inbox {...information} identity={identity} visible={work.visible && route.kind === 'information' && !!route.id && route.id === informationId} selectedId={informationId} selectItem={id => navigate({ id })} changed={changed} />}{identity && capabilities && reviewId && <DeliveryReviews embedded visible={work.visible && route.kind === 'delivery_review' && !!route.id && route.id === reviewId} selectedId={reviewId} status="" offset={0} capabilities={capabilities} select={id => navigate({ id })} filter={() => {}} page={() => {}} changed={changed} />}</div></div>
  </section>;
}
