import { ConnectorLibrary } from './ConnectorLibrary';
import type { ConnectorSummary } from '../contracts/connectors';
import { CreationMethodDialog } from './CreationMethodDialog';
import type { AuthoringIntent } from '../contracts/authoring';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, CircleAlert, Clock, Layers, Link, Plus, RefreshCw, Search, Settings2, Sparkles } from 'lucide-react';
import type { ExpertDetail, ExpertSummary, SessionExpert, ExpertSessionSelection } from '../contracts/capabilities';
import type { Workspace } from '../contracts/index';
import { useApi } from './api';
import { LoadingIndicator } from './LoadingIndicator';
import { Panel } from './Resources';
import './capabilities.css';
import { SkillLibrary } from './SkillLibrary';
import type { SkillInfo } from '../contracts/index';
import { ExpertModeBadge } from './ExpertDelegation';
import { CapabilityManagement, ExpertCreation, SeatExpertDefaultPanel, type ExpertTab } from './CapabilityManagement';
import type { ManagedExpertSummary } from '../contracts/capability-management';

const errorMessage = (error: unknown) => error instanceof Error ? error.message : '能力信息暂时无法读取，请重试。';

export function SessionExpertIdentity({ expert, source }: { expert: SessionExpert; source?: 'explicit' | 'task' | 'personal' | 'seat' | 'general' }) {
  const origin = source === 'task' ? '任务默认' : source === 'personal' ? '个人默认' : source === 'seat' ? '席位默认' : '';
  return <div className="session-expert-identity" aria-label="当前专家" title={`${expert.name}${origin ? ` · ${origin}` : ''}`}><Layers size={15} aria-hidden="true" /><span>{expert.name}</span>{origin && <small className="expert-default-origin">{origin}</small>}</div>;
}

export function SessionExpertNotice({ expert, openCurrent }: { expert: SessionExpert; openCurrent: () => void }) {
  if (expert.availability.available && !expert.updateAvailable) return null;
  return <div className="session-expert-notice">
    {!expert.availability.available && <p role="status" className="expert-unavailable"><CircleAlert size={15} aria-hidden="true" />{expert.availability.reason || '当前专家不可用，历史内容仍可查看。'}</p>}
    {expert.updateAvailable && <div className="expert-update"><span>专家已更新，此对话保持原有配置。</span><button type="button" onClick={openCurrent}>与更新后的专家协作</button></div>}
  </div>;
}

type LibraryTab = 'experts' | 'skills' | 'connectors';
type ExpertStatusFilter = 'all' | 'published' | 'draft' | 'disabled' | 'archived';
type ExpertSourceFilter = 'all' | 'organization' | 'builtin';
type ExpertSort = 'updated_desc' | 'created_desc' | 'created_asc' | 'name_asc';

const libraryTabs = [{ id: 'experts', name: '专家', icon: Layers }, { id: 'skills', name: '技能', icon: Sparkles }, { id: 'connectors', name: '连接器', icon: Link }] as const;
const statusFilters: ReadonlyArray<{ id: ExpertStatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'published', label: '已发布' },
  { id: 'draft', label: '草稿' },
  { id: 'disabled', label: '已停用' },
  { id: 'archived', label: '已归档' },
];

const managedState = (expert: ManagedExpertSummary) => expert.archived ? '已归档' : expert.state === 'disabled' ? '已停用' : expert.state === 'banned' ? '受限制' : expert.currentRevisionId ? '已发布' : '草稿';
const managedTone = (expert: ManagedExpertSummary) => expert.archived ? 'archived' : expert.state === 'disabled' ? 'disabled' : expert.state === 'banned' ? 'banned' : expert.currentRevisionId ? 'published' : 'draft';
const expertBucket = (expert: ManagedExpertSummary): Exclude<ExpertStatusFilter, 'all'> => expert.archived ? 'archived' : expert.state === 'disabled' || expert.state === 'banned' ? 'disabled' : expert.currentRevisionId ? 'published' : 'draft';

const pad2 = (value: number) => String(value).padStart(2, '0');
function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const nowYear = new Date().getFullYear();
  const datePart = date.getFullYear() === nowYear
    ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    : `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return `${datePart} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
function formatFullTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
function expertTimeMeta(expert: ManagedExpertSummary, sort: ExpertSort): { label: string; title: string; isTimestamp: boolean } {
  if (expert.source === 'builtin') {
    const version = expert.releaseVersion ? ` · v${expert.releaseVersion}` : '';
    return { label: `系统内置${version}`, title: `系统内置配置${version}`, isTimestamp: false };
  }
  const created = expert.createdAt || null;
  const updated = expert.updatedAt || null;
  let label = '组织专家';
  let isTimestamp = false;
  if (sort === 'created_desc' || sort === 'created_asc') {
    if (created) { label = `创建于 ${formatShortTime(created)}`; isTimestamp = true; }
  } else if (updated && (!created || updated !== created)) {
    label = `更新于 ${formatShortTime(updated)}`; isTimestamp = true;
  } else if (created) {
    label = `创建于 ${formatShortTime(created)}`; isTimestamp = true;
  }
  const titleParts: string[] = [];
  if (created) titleParts.push(`创建于 ${formatFullTime(created)}`);
  if (updated && updated !== created) titleParts.push(`更新于 ${formatFullTime(updated)}`);
  if (expert.releaseVersion) titleParts.push(`版本 ${expert.releaseVersion}`);
  return { label, title: titleParts.join(' · ') || '组织专家', isTimestamp };
}
function compareIso(a: string | null | undefined, b: string | null | undefined, direction: 'desc' | 'asc'): number {
  if (a && !b) return -1;
  if (!a && b) return 1;
  if (a && b && a !== b) {
    return direction === 'desc' ? (a > b ? -1 : 1) : (a < b ? -1 : 1);
  }
  return 0;
}
function compareManagedExperts(a: ManagedExpertSummary, b: ManagedExpertSummary, sort: ExpertSort): number {
  if (sort === 'name_asc') {
    return (a.name || '未命名专家').localeCompare(b.name || '未命名专家', 'zh-CN') || a.expertId.localeCompare(b.expertId);
  }
  const primary = sort === 'updated_desc'
    ? compareIso(a.updatedAt, b.updatedAt, 'desc')
    : sort === 'created_desc'
      ? compareIso(a.createdAt, b.createdAt, 'desc')
      : compareIso(a.createdAt, b.createdAt, 'asc');
  if (primary !== 0) return primary;
  const secondary = compareIso(a.updatedAt, b.updatedAt, 'desc') || compareIso(a.createdAt, b.createdAt, 'desc');
  if (secondary !== 0) return secondary;
  return (a.name || '未命名专家').localeCompare(b.name || '未命名专家', 'zh-CN') || a.expertId.localeCompare(b.expertId);
}

export function CapabilityCenter({ workspaces, fixedWorkspaceId, initialExpertId, create, applySkill, applyConnector, domId, canCollaborate = true, administration = false, authoring }: {
  workspaces: Workspace[]; fixedWorkspaceId?: string; initialExpertId?: string; authoring?: (intent: AuthoringIntent) => void;
  create: (workspaceId: string, selection: Required<Pick<ExpertSessionSelection, 'expertRef' | 'expectedDigest'>>) => Promise<void>;
  applySkill?: (workspaceId: string, skill: SkillInfo) => Promise<void>;
  applyConnector?: (workspaceId: string, connector: ConnectorSummary) => Promise<void>;
  domId: (id: string) => string; canCollaborate?: boolean; administration?: boolean;
}) {
  const { api } = useApi();
  const [tab, setTab] = useState<LibraryTab>('experts');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ExpertStatusFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<ExpertSourceFilter>('all');
  const [sort, setSort] = useState<ExpertSort>('updated_desc');
  const [experts, setExperts] = useState<ExpertSummary[]>();
  const [managed, setManaged] = useState<ManagedExpertSummary[]>();
  const [selected, setSelected] = useState(initialExpertId || '');
  const [loadedDetail, setLoadedDetail] = useState<{ id: string; reload: number; value?: ExpertDetail; error?: string }>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [collaborating, setCollaborating] = useState(false);
  const [administrator, setAdministrator] = useState(administration);
  const [managedOpen, setManagedOpen] = useState<{ id: string; tab?: ExpertTab }>();
  const [seatDefaultsOpen, setSeatDefaultsOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createChoice, setCreateChoice] = useState(false);
  const detail = loadedDetail?.id === selected && loadedDetail.reload === reload ? loadedDetail.value : undefined;
  const detailError = loadedDetail?.id === selected && loadedDetail.reload === reload ? loadedDetail.error : undefined;

  useEffect(() => {
    let current = true;
    api<{ administrator: boolean }>(administration ? '/api/admin/access' : '/api/capabilities/access')
      .then(value => { if (current) setAdministrator(value.administrator); })
      .catch(() => { if (current) setAdministrator(false); });
    return () => { current = false; };
  }, [api, reload, administration]);

  useEffect(() => {
    let current = true;
    const requests: Array<Promise<unknown>> = [];
    if (administrator) {
      requests.push(api<ManagedExpertSummary[]>('/api/admin/capabilities/experts').then(value => {
        if (current) setManaged(value.filter(expert => expert.expertId !== 'axon-general'));
      }));
    }
    if (!administration) {
      requests.push(api<ExpertSummary[]>('/api/capabilities/experts').then(value => {
        if (current) setExperts(value);
      }));
    }
    Promise.all(requests)
      .then(() => { if (current) setError(''); })
      .catch(err => { if (current) setError(errorMessage(err)); });
    return () => { current = false; };
  }, [api, reload, administration, administrator]);

  useEffect(() => {
    if (!selected || administration) return;
    let current = true;
    api<ExpertDetail>(`/api/capabilities/experts/${encodeURIComponent(selected)}`)
      .then(value => { if (current) setLoadedDetail({ id: selected, reload, value }); })
      .catch(err => { if (current) setLoadedDetail({ id: selected, reload, error: errorMessage(err) }); });
    return () => { current = false; };
  }, [api, selected, reload, administration]);

  function chooseTab(next: LibraryTab) { setTab(next); setQuery(''); }
  function resetFilters() { setQuery(''); setStatusFilter('all'); setSourceFilter('all'); }
  const search = query.trim().toLocaleLowerCase();
  const eligibleIds = useMemo(() => new Set(experts?.map(item => item.expertId)), [experts]);
  const visibleExperts = useMemo(() => experts?.filter(expert => `${expert.name} ${expert.description || ''}`.toLocaleLowerCase().includes(search)), [experts, search]);

  const { statusCounts, filteredManaged } = useMemo(() => {
    const counts: Record<ExpertStatusFilter, number> = { all: 0, published: 0, draft: 0, disabled: 0, archived: 0 };
    if (!managed) return { statusCounts: counts, filteredManaged: undefined };
    const scoped = managed.filter(expert =>
      `${expert.name} ${expert.description || ''}`.toLocaleLowerCase().includes(search) &&
      (sourceFilter === 'all' || expert.source === sourceFilter),
    );
    for (const item of scoped) {
      const bucket = expertBucket(item);
      counts[bucket] += 1;
      if (!item.archived) counts.all += 1;
    }
    const list = scoped
      .filter(item => statusFilter === 'all' ? !item.archived : expertBucket(item) === statusFilter)
      .sort((a, b) => compareManagedExperts(a, b, sort));
    return { statusCounts: counts, filteredManaged: list };
  }, [managed, search, sourceFilter, statusFilter, sort]);

  const loadingExperts = administrator ? !managed && !error : !experts && !error;
  const count = tab === 'experts' ? (administrator ? filteredManaged?.length : visibleExperts?.length) : undefined;
  const hasActiveFilter = Boolean(search || (administrator && (statusFilter !== 'all' || sourceFilter !== 'all')));

  const managedCard = (expert: ManagedExpertSummary) => {
    const timeMeta = expertTimeMeta(expert, sort);
    return <article className={`expert-card${expert.archived ? ' is-archived' : ''}`} key={expert.expertId}>
      <div className="expert-card-heading">
        <span className="expert-card-icon"><BookOpen size={23} aria-hidden="true" /></span>
        <h3>{expert.name || '未命名专家'}</h3>
        <span className={`expert-card-status expert-state-pill state-${managedTone(expert)}`}>{managedState(expert)}</span>
      </div>
      {expert.description && <p>{expert.description}</p>}
      <div className="expert-card-time" title={timeMeta.title}>
        {timeMeta.isTimestamp && <Clock size={12} aria-hidden="true" />}
        <span>{timeMeta.label}</span>
      </div>
      <div className="expert-card-footer">
        <span className="expert-card-meta"><ExpertModeBadge modes={expert.modes} />{expert.source === 'builtin' ? '系统内置' : '组织专家'}</span>
        <div className="expert-card-actions">
          {!administration && canCollaborate && eligibleIds.has(expert.expertId) && <button type="button" aria-label={`查看${expert.name}`} onClick={() => setSelected(expert.expertId)}>查看与协作</button>}
          <button type="button" aria-label={`配置${expert.name || '未命名专家'}`} onClick={() => setManagedOpen({ id: expert.expertId, tab: 'edit' })}>配置专家<ArrowRight size={15} aria-hidden="true" /></button>
        </div>
      </div>
    </article>;
  };

  return <section id={domId('capability-center')} className="capability-center" tabIndex={-1} aria-labelledby={domId('capability-title')}>
    <header className="capability-heading"><h1 id={domId('capability-title')}>能力中心</h1></header>
    <div className="capability-toolbar">
      <div className="capability-tabs" role="tablist" aria-label="能力分类">{libraryTabs.map(({ id, name, icon: Icon }, index) => <button key={id} id={domId(`capability-tab-${id}`)} type="button" role="tab" aria-selected={tab === id} aria-controls={domId('capability-tabpanel')} tabIndex={tab === id ? 0 : -1} onClick={() => chooseTab(id)} onKeyDown={event => {
        const next = event.key === 'ArrowRight' ? (index + 1) % libraryTabs.length : event.key === 'ArrowLeft' ? (index + libraryTabs.length - 1) % libraryTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? libraryTabs.length - 1 : -1;
        if (next < 0) return; event.preventDefault(); chooseTab(libraryTabs[next].id); document.getElementById(domId(`capability-tab-${libraryTabs[next].id}`))?.focus();
      }}><Icon size={18} aria-hidden="true" />{name}</button>)}</div>
      <div className="capability-toolbar-actions"><label className="capability-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label={`搜索${libraryTabs.find(item => item.id === tab)!.name}`} placeholder={`搜索${libraryTabs.find(item => item.id === tab)!.name}名称或描述`} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button type="button" className="icon-button" onClick={() => setReload(value => value + 1)} aria-label="刷新能力目录" title="刷新能力目录"><RefreshCw size={17} aria-hidden="true" /></button>
      </div>
    </div>
    <div id={domId('capability-tabpanel')} role="tabpanel" aria-labelledby={domId(`capability-tab-${tab}`)} className="capability-tabpanel">
      {tab === 'experts' && <div className="capability-section-label">
        <h2>专业专家</h2>
        {count !== undefined && <span>{count} 位专家</span>}
        {administrator && <div className="capability-section-actions">
          <button type="button" onClick={() => setSeatDefaultsOpen(true)}><Settings2 size={16} aria-hidden="true" />席位默认</button>
          <button type="button" className="primary-action" onClick={() => setCreateChoice(true)}><Plus size={16} aria-hidden="true" />创建专家</button>
        </div>}
      </div>}
      {tab === 'experts' && administrator && managed && <div className="expert-filter-bar">
        <div className="expert-status-filters" role="group" aria-label="专家状态筛选">
          {statusFilters.map(item => <button key={item.id} type="button" aria-pressed={statusFilter === item.id} onClick={() => setStatusFilter(item.id)}>
            <span>{item.label}</span>
            <small>{statusCounts[item.id]}</small>
          </button>)}
        </div>
        <div className="expert-filter-controls">
          <label className="expert-filter-select"><span>来源</span>
            <select aria-label="来源筛选" value={sourceFilter} onChange={event => setSourceFilter(event.target.value as ExpertSourceFilter)}>
              <option value="all">全部来源</option>
              <option value="organization">组织专家</option>
              <option value="builtin">系统内置</option>
            </select>
          </label>
          <label className="expert-filter-select"><span>排序</span>
            <select aria-label="排序方式" value={sort} onChange={event => setSort(event.target.value as ExpertSort)}>
              <option value="updated_desc">最近更新优先</option>
              <option value="created_desc">创建时间：最新优先</option>
              <option value="created_asc">创建时间：最早优先</option>
              <option value="name_asc">名称 A→Z</option>
            </select>
          </label>
        </div>
      </div>}
      {tab === 'experts' && <>
        {error && <p className="resource-error" role="alert">{error}<button onClick={() => setReload(value => value + 1)}>重新读取</button></p>}
        {loadingExperts && <LoadingIndicator label="正在读取专家目录…" />}
        {count === 0 && <LibraryEmpty icon={Layers} title={hasActiveFilter ? '没有找到相关专家' : '暂无可选的专业专家'} text={hasActiveFilter ? '试试切换筛选条件或更换关键词。' : undefined} action={hasActiveFilter ? <button type="button" onClick={resetFilters}>重置筛选</button> : undefined} />}
        <nav className="capability-grid expert-list" aria-label="专业专家列表">
          {administrator ? filteredManaged?.map(managedCard)
            : visibleExperts?.map(expert => <article className="expert-card" key={expert.expertId}><button type="button" className="expert-card-open" aria-label={`查看${expert.name}`} onClick={() => setSelected(expert.expertId)}><span className="expert-card-heading"><span className="expert-card-icon"><BookOpen size={23} aria-hidden="true" /></span><h3>{expert.name}</h3></span><span className="expert-card-description">{expert.description}</span></button><div className="expert-card-footer"><span className="expert-card-meta"><ExpertModeBadge modes={expert.modes} />{expert.availability.available ? '可协作' : '暂不可用'}</span><button type="button" onClick={() => setSelected(expert.expertId)}>查看详情<ArrowRight size={15} aria-hidden="true" /></button></div></article>)}
        </nav>
      </>}
      {tab === 'skills' && <SkillLibrary authoring={authoring} administrator={administrator} query={query} refresh={reload} workspaces={workspaces.filter(workspace => !workspace.id.startsWith('task:'))} applySkill={applySkill} />}
      {tab === 'connectors' && <ConnectorLibrary administrator={administrator} query={query} refresh={reload} workspaces={workspaces.filter(workspace => !workspace.id.startsWith('task:'))} fixedWorkspaceId={fixedWorkspaceId} applyConnector={applyConnector} />}
    </div>
    {selected && !administration && <Panel title={detail?.name || '专家详情'} className="expert-detail-panel" close={() => { setSelected(''); setCollaborating(false); }}><div className="expert-detail" aria-label="专家详情" aria-busy={!detail && !detailError}>{detailError ? <p className="resource-error" role="alert">{detailError}<button onClick={() => setReload(value => value + 1)}>重新读取详情</button></p> : !detail ? <LoadingIndicator label="正在读取专家详情…" /> : <>
      <div className="expert-detail-heading"><div><h2>{detail.name}</h2></div><span className="expert-availability">{detail.availability.available ? '可协作' : '暂不可用'}</span></div>
      <p className="expert-description">{detail.description}</p><section><h3>专业方法</h3><p className="expert-instructions">{detail.instructions}</p></section><section><h3>使用的技能</h3>{detail.dependencies.length ? <ul className="expert-dependencies">{detail.dependencies.map(skill => <li key={`${skill.id}:${skill.revisionId}`}><BookOpen size={16} aria-hidden="true" /><span>{skill.name}</span></li>)}</ul> : <p>无需额外技能。</p>}</section>
      {!detail.availability.available && <p className="resource-error" role="status">{detail.availability.reason || '当前专家不可用，请稍后重新读取状态。'}</p>}
      <div className="expert-detail-action"><button type="button" className="primary-action" disabled={!canCollaborate || !detail.availability.available || !workspaces.length} onClick={() => setCollaborating(true)}>与专家协作<ArrowRight size={16} aria-hidden="true" /></button>{!canCollaborate ? <span>当前账号没有业务协作权限。</span> : !workspaces.length && <span>暂无可用工作空间，请先创建任务或个人空间。</span>}</div>
    </>}</div></Panel>}
    {collaborating && detail && <ExpertCollaboration expert={detail} workspaces={workspaces} fixedWorkspaceId={fixedWorkspaceId} create={create} close={() => setCollaborating(false)} refresh={() => { setCollaborating(false); setReload(value => value + 1); }} />}

    {createChoice && <CreationMethodDialog kind="expert" close={() => setCreateChoice(false)} manual={() => { setCreateChoice(false); setCreating(true); }} assisted={authoring ? () => { setCreateChoice(false); authoring({ kind: 'expert' }); } : undefined} />}
    {creating && <ExpertCreation close={() => setCreating(false)} created={value => { setCreating(false); if (statusFilter !== 'all' && statusFilter !== 'draft') setStatusFilter('all'); if (sourceFilter === 'builtin') setSourceFilter('all'); setManagedOpen({ id: value.expert.expertId, tab: 'edit' }); setReload(n => n + 1); }} />}
    {seatDefaultsOpen && <SeatExpertDefaultPanel close={() => setSeatDefaultsOpen(false)} />}
    {managedOpen && <CapabilityManagement authoring={authoring} key={managedOpen.id} expertId={managedOpen.id} initialTab={managedOpen.tab} openExpert={id => setManagedOpen({ id, tab: 'edit' })} close={() => setManagedOpen(undefined)} changed={() => setReload(value => value + 1)} />}
  </section>;
}

function LibraryEmpty({ icon: Icon, title, text, action }: { icon: typeof Layers; title: string; text?: string; action?: ReactNode }) {
  return <div className="capability-empty"><Icon size={32} aria-hidden="true" /><h3>{title}</h3>{text && <p>{text}</p>}{action && <div className="capability-empty-action">{action}</div>}</div>;
}

function ExpertCollaboration({ expert, workspaces, fixedWorkspaceId, create, close, refresh }: {
  expert: ExpertDetail; workspaces: Workspace[]; fixedWorkspaceId?: string;
  create: (workspaceId: string, selection: Required<Pick<ExpertSessionSelection, 'expertRef' | 'expectedDigest'>>) => Promise<void>;
  close: () => void; refresh: () => void;
}) {
  const fixed = workspaces.find(workspace => workspace.id === fixedWorkspaceId);
  const [workspaceId, setWorkspaceId] = useState(fixed?.id || '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function submit() {
    if (!workspaceId || pending.current) return;
    pending.current = true; setWorking(true); setError('');
    try {
      // The parent persists the action together with its exact parameters before POST.
      await create(workspaceId, { expertRef: { expertId: expert.expertId, revisionId: expert.revisionId }, expectedDigest: expert.digest });
      close();
    } catch (err) { setError(errorMessage(err)); }
    finally { pending.current = false; setWorking(false); }
  }
  return <Panel title={`与${expert.name}协作`} close={() => { if (!pending.current) close(); }} className="expert-collaboration-panel"><form className="workspace-form" onSubmit={event => { event.preventDefault(); void submit(); }}><label htmlFor="expert-workspace">工作空间</label>{fixed ? <p id="expert-workspace" className="expert-fixed-workspace">{fixed.name}</p> : <select id="expert-workspace" value={workspaceId} onChange={event => setWorkspaceId(event.target.value)} disabled={working} required><option value="">选择任务空间或个人空间</option>{workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select>}{error && <div className="resource-error" role="alert"><p>{error}</p><button type="button" onClick={refresh} disabled={working}>重新读取专家</button></div>}<div className="dialog-actions"><button type="button" onClick={close} disabled={working}>取消</button><button type="submit" className="primary-action" disabled={!workspaceId || working}>{working ? '创建中…' : '创建专家会话'}</button></div></form></Panel>;
}
